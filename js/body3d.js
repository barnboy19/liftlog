// Interactive 3D anatomy figure for the Body tab (Three.js, via the import map in index.html).
// Loads models/body.glb, LiftLog's own figure (sculpted by tools/make_body.py), colours it like an
// anatomy chart and makes each muscle group tappable.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL_URL = 'models/body.glb';

// Parts of the model are named "<muscle id>_<part>" with the ids from js/muscles.js, or "ctx_<material>"
// for everything that isn't a muscle group (skin, bone, tendon; the neck and deep layer are ctx_muscle).
const partOf = (name) => { const [id, kind] = name.split('_'); return id === 'ctx' ? { context: kind } : { muscle: id }; };

// Anatomy-chart palette: red muscle, pale tendon and bone, skin on the head, hands and feet.
const COLORS = {
  muscle: 0xd0503f,
  bone: 0xf0e4d4,
  tendon: 0xf3e8dc,
  skin: 0xe6b092,
  lips: 0xcb8170,
  selected: 0x38b6ff, // bright blue: stands out against both the red anatomy colours and the recovery colours
};

// Fine light and dark streaks, drawn along every muscle's fibres. One small tile, repeated.
const FIBRE_TILE = { across: 0.05, along: 0.16 }; // metres
function fibreTexture() {
  const W = 256, H = 256, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d'), img = ctx.createImageData(W, H);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // Smooth noise that wraps at the edges: many cells across, few along.
  const layer = (nx, ny) => {
    const g = Array.from({ length: nx * ny }, rnd), f = (t) => t * t * (3 - 2 * t);
    return (x, y) => {
      const a = x * nx, b = y * ny, i = Math.floor(a), j = Math.floor(b), u = f(a - i), v = f(b - j);
      const at = (p, q) => g[((q % ny) * nx) + (p % nx)];
      return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
    };
  };
  const fine = layer(64, 4), mid = layer(26, 3), broad = layer(9, 2);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = 255 * (fine(x / W, y / H) * 0.5 + mid(x / W, y / H) * 0.32 + broad(x / W, y / H) * 0.18);
    img.data.set([v, v, v, 255], (y * W + x) * 4);
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / FIBRE_TILE.across, 1 / FIBRE_TILE.along);
  t.anisotropy = 8;
  return t;
}

export function mount(container, { onSelect, onProgress, onReady, onError } = {}) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 30);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#121110'), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  renderer.domElement.style.touchAction = 'none';

  // Studio lighting: soft sky/ground fill, a key light that follows the camera, a cool rim from behind.
  scene.add(new THREE.HemisphereLight(0xfff4ec, 0x2a2224, 1.25));
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(1.2, 1.6, 2.5);
  camera.add(key);
  const rim = new THREE.DirectionalLight(0xbcd4ff, 0.9);
  rim.position.set(-2, 2, -3);
  scene.add(rim, camera);

  const disposables = [];
  const fibre = fibreTexture();
  const tendonColor = { value: new THREE.Color(COLORS.tendon) };
  disposables.push(fibre);
  // Vertex colour: red = crease shading, alpha = how much is tendon. Tendon stays white whatever the
  // muscle's colour is, and its edge follows the fibres.
  const fibrous = (m) => {
    m.bumpMap = fibre; m.bumpScale = 1.2;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.tendonColor = tendonColor;
      shader.fragmentShader = shader.fragmentShader.replace('void main() {', 'uniform vec3 tendonColor;\nvoid main() {')
        .replace('#include <color_fragment>', `
          float streak = texture2D(bumpMap, vBumpMapUv).r;
          float tendon = smoothstep(0.30, 0.62, vColor.a + (streak - 0.5) * 0.75 * step(0.004, vColor.a));
          vec3 flesh = diffuseColor.rgb * mix(0.62, 1.42, smoothstep(0.22, 0.80, streak)) + vec3(0.055) * smoothstep(0.62, 0.85, streak);
          vec3 sinew = tendonColor * mix(0.74, 1.04, smoothstep(0.2, 0.75, streak));
          diffuseColor.rgb = mix(flesh, sinew, tendon) * vColor.r;`);
    };
    return m;
  };
  // On skin, the vertex colour's alpha marks the lips.
  const withLips = (m) => {
    m.onBeforeCompile = (shader) => {
      shader.uniforms.lipColor = { value: new THREE.Color(COLORS.lips) };
      shader.fragmentShader = shader.fragmentShader.replace('void main() {', 'uniform vec3 lipColor;\nvoid main() {')
        .replace('#include <color_fragment>', 'diffuseColor.rgb = mix(diffuseColor.rgb, lipColor, vColor.a) * vColor.r;');
    };
    return m;
  };
  const mat = (color, extra = {}) => {
    // DoubleSide: the surfaces are open where they run under a neighbour.
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.0, vertexColors: true, side: THREE.DoubleSide, ...extra });
    disposables.push(m);
    return m;
  };
  const muscleMat = fibrous(mat(COLORS.muscle));
  const contextMats = {
    bone: mat(COLORS.bone, { roughness: 0.7 }),
    tendon: fibrous(mat(COLORS.tendon, { roughness: 0.55 })),
    skin: withLips(mat(COLORS.skin, { roughness: 0.62 })),
  };
  const groupMats = new Map(); // muscle id → its own material, so one group can be highlighted or tinted
  const tints = new Map(); // muscle id → CSS colour from tint(); others use the anatomy red
  const baseColor = (m, id) => (tints.has(id) ? m.color.set(tints.get(id)) : m.color.setHex(COLORS.muscle));
  const groupMat = (id) => {
    if (!groupMats.has(id)) { const m = fibrous(mat(COLORS.muscle)); baseColor(m, id); groupMats.set(id, m); }
    return groupMats.get(id);
  };

  const figure = new THREE.Group();
  scene.add(figure);

  // soft floor shadow
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = shadowCanvas.height = 128;
  const sctx = shadowCanvas.getContext('2d');
  const sg = sctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  sg.addColorStop(0, 'rgba(0,0,0,0.55)'); sg.addColorStop(1, 'rgba(0,0,0,0)');
  sctx.fillStyle = sg; sctx.fillRect(0, 0, 128, 128);
  const shadowTex = new THREE.CanvasTexture(shadowCanvas);
  const shadowGeo = new THREE.PlaneGeometry(0.9, 0.9);
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false });
  disposables.push(shadowTex, shadowGeo, shadowMat);
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.001;
  scene.add(shadow);

  // ---------- load the model ----------
  const meshesByMuscle = new Map();
  let disposed = false;
  new GLTFLoader().load(MODEL_URL, (gltf) => {
    if (disposed) return;
    const root = gltf.scene;
    // ~1.8 m tall; stand it on the floor.
    const box = new THREE.Box3().setFromObject(root);
    root.position.y -= box.min.y;
    root.traverse((obj) => {
      if (!obj.isMesh) return;
      const { muscle, context } = partOf(obj.name);
      disposables.push(obj.geometry);
      if (muscle) {
        obj.material = groupMat(muscle);
        obj.userData.muscle = muscle;
        if (!meshesByMuscle.has(muscle)) meshesByMuscle.set(muscle, []);
        meshesByMuscle.get(muscle).push(obj);
      } else {
        obj.material = contextMats[context] || muscleMat; // neck and deep layer: muscle colour, not tappable
      }
    });
    figure.add(root);
    if (selected) select(selected);
    onReady?.();
  }, (ev) => {
    if (ev.lengthComputable) onProgress?.(ev.loaded / ev.total);
  }, (err) => onError?.(err));

  // ---------- camera & controls ----------
  const TARGET = new THREE.Vector3(0, 0.92, 0);
  const HOME = new THREE.Vector3(1.1, 1.25, 4.4);
  camera.position.copy(HOME);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = true;           // two-finger drag (or right-drag) moves the figure
  controls.screenSpacePanning = true;
  controls.minDistance = 0.6;
  controls.maxDistance = 6;
  controls.autoRotate = true;          // gentle spin until the first touch
  controls.autoRotateSpeed = 1.0;
  controls.addEventListener('start', () => { controls.autoRotate = false; });
  controls.update();

  // ---------- tapping a muscle ----------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  const el = renderer.domElement;
  const onDown = (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; };
  const onUp = (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const quick = performance.now() - down.t < 500;
    down = null;
    if (moved > 8 || !quick) return; // that was a drag, not a tap
    const r = el.getBoundingClientRect();
    // Try the exact point, then a few nearby ones, so a tap on a seam between muscles still counts.
    for (const [dx, dy] of [[0, 0], [7, 0], [-7, 0], [0, 7], [0, -7], [12, 0], [-12, 0]]) {
      ndc.set(((e.clientX + dx - r.left) / r.width) * 2 - 1, -((e.clientY + dy - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const id = raycaster.intersectObject(figure, true)[0]?.object.userData.muscle; // first surface hit
      if (id) { onSelect?.(id); return; }
    }
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointerup', onUp);

  let selected = null;
  const accent = new THREE.Color(COLORS.selected);
  function select(id) {
    if (selected && groupMats.has(selected)) {
      const m = groupMats.get(selected);
      baseColor(m, selected); m.emissive.setHex(0x000000);
    }
    selected = id;
    if (id && groupMats.has(id)) {
      const m = groupMats.get(id);
      m.color.copy(accent); m.emissive.setHex(0x0a2a3a);
    }
  }

  // Animate the camera to look at the front, back, or the starting view.
  let anim = null;
  function view(which) {
    controls.autoRotate = false;
    const dist = camera.position.distanceTo(controls.target);
    const to = which === 'reset' ? HOME.clone() : new THREE.Vector3(0, TARGET.y + 0.15, which === 'back' ? -dist : dist);
    anim = { from: camera.position.clone(), to, tFrom: controls.target.clone(), tTo: TARGET.clone(), start: performance.now(), dur: 450 };
  }

  // ---------- sizing & loop ----------
  const resize = () => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  let raf = 0;
  const loop = (now) => {
    raf = requestAnimationFrame(loop);
    if (document.hidden) return;
    if (anim) {
      const k = Math.min(1, (now - anim.start) / anim.dur);
      const e = 1 - (1 - k) ** 3;
      camera.position.lerpVectors(anim.from, anim.to, e);
      controls.target.lerpVectors(anim.tFrom, anim.tTo, e);
      if (k === 1) anim = null;
    }
    controls.update();
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(loop);

  // Colour muscle groups, e.g. by recovery: { chest: '#e5533d', … }. Pass {} for the anatomy colours.
  function tint(colors) {
    tints.clear();
    Object.entries(colors || {}).forEach(([id, c]) => tints.set(id, c));
    for (const [id, m] of groupMats) if (id !== selected) baseColor(m, id);
    // The neck and deep layer aren't muscle groups: keep them neutral while tinted so red only means "trained".
    muscleMat.color.setHex(tints.size ? 0xcbbcae : COLORS.muscle);
  }

  return {
    select,
    view,
    tint,
    // Debug helpers: which muscle groups the model provides; render one frame as a PNG data URL.
    muscleIds: () => [...meshesByMuscle.keys()],
    shot(deg, height, dist, x = 0) { // from an angle: 0 = front, 180 = back
      const a = (deg * Math.PI) / 180;
      controls.autoRotate = false; controls.enableDamping = false;
      camera.position.set(x + Math.sin(a) * dist, height, Math.cos(a) * dist); controls.target.set(x, height, 0); controls.update();
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    },
    snapshot() { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
