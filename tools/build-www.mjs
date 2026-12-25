// Collects the web app into www/ for the iPhone app (npm run build:www).
// The files are copied as they are. The one change: Three.js comes from node_modules instead of
// the CDN, because App Store apps have to ship their code and the Body tab should work offline
// from the first launch.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
const three = join(root, 'node_modules/three');

await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const p of ['css', 'js', 'icons', 'models', 'manifest.webmanifest']) await cp(join(root, p), join(out, p), { recursive: true });

const { version } = JSON.parse(await readFile(join(three, 'package.json'), 'utf8'));
const cdn = `https://cdn.jsdelivr.net/npm/three@${version}/`;
const html = await readFile(join(root, 'index.html'), 'utf8');
if (!html.includes(cdn)) throw new Error(`index.html doesn't load three@${version}. Keep its import map and package.json on the same version.`);
await writeFile(join(out, 'index.html'), html.replaceAll(cdn, './vendor/three/'));

// The same files sw.js caches for the web app, plus the license.
for (const f of ['LICENSE', 'build/three.module.min.js', 'examples/jsm/controls/OrbitControls.js',
  'examples/jsm/loaders/GLTFLoader.js', 'examples/jsm/utils/BufferGeometryUtils.js']) {
  await cp(join(three, f), join(out, 'vendor/three', f));
}
console.log(`www/ is ready (three@${version})`);
