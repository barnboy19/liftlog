// Small animations. All of them only add to a change that has already happened, so nothing waits for them,
// and all are skipped when the phone asks for less motion.
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const OUT = 'cubic-bezier(.2, .8, .2, 1)';
const SPRING = 'cubic-bezier(.3, 1.5, .5, 1)'; // goes a little past its end

export function play(el, frames, duration, easing = OUT) {
  if (!el || calm() || document.hidden) return null;
  return el.animate(frames, { duration, easing });
}

// A new page: it comes from the side you're heading to. dir = 1 (forward, or a tab further right), -1 or 0.
export const pageIn = (el, dir) => play(el, [{ opacity: 0, transform: `translateX(${dir * 28}px)` }, { opacity: 1, transform: 'none' }], 260);
export const fadeIn = (el) => play(el, [{ opacity: 0 }, { opacity: 1 }], 220);
// Something opened inside a page, such as the next exercise.
export const dropIn = (el) => play(el, [{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }], 240);
export const pop = (el) => play(el, [{ transform: 'scale(.8)' }, { transform: 'none' }], 320, SPRING);

// Weight, reps and times roll like a counter: only the digits that change move, up for more and down for less.
export function rollNumber(input, before, dir) {
  const box = input.parentElement;
  box.querySelector('.roll')?.remove();
  input.classList.remove('rolling');
  const after = input.value;
  if (calm() || before === after || !before || !after) return;
  const layer = document.createElement('div');
  layer.className = 'roll';
  layer.setAttribute('aria-hidden', 'true');
  const n = after.length;
  const moves = [];
  [...after].forEach((ch, i) => {
    const old = before[before.length - n + i] ?? ''; // lined up from the right
    const cell = document.createElement('span');
    const now = cell.appendChild(document.createElement('b'));
    now.textContent = ch;
    if (old !== ch) {
      const was = cell.appendChild(document.createElement('i'));
      was.textContent = old;
      moves.push([now, [{ transform: `translateY(${dir * 70}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }]],
        [was, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${-dir * 70}%)`, opacity: 0 }]]);
    }
    layer.append(cell);
  });
  box.append(layer);
  input.classList.add('rolling'); // hides its own text meanwhile
  const done = () => { if (layer.isConnected) { layer.remove(); input.classList.remove('rolling'); } };
  const all = moves.map(([el, frames]) => el.animate(frames, { duration: 200, easing: OUT, fill: 'both' }).finished);
  Promise.all(all).then(done, done);
}

// Lets a sheet slide away after it's closed. What's left is only a picture: it can't be tapped, and its ids and
// actions are gone, so the app can already open the next one.
export function slideAway(root) {
  const nodes = [...root.children];
  if (!nodes.length || calm()) { root.innerHTML = ''; return; }
  const scrolled = nodes.flatMap((n) => [n, ...n.querySelectorAll('*')]).filter((n) => n.scrollTop).map((n) => [n, n.scrollTop]);
  const ghost = document.createElement('div');
  ghost.className = 'leaving';
  ghost.inert = true;
  ghost.append(...nodes);
  ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  ghost.querySelectorAll('[data-action]').forEach((n) => n.removeAttribute('data-action'));
  root.before(ghost);
  scrolled.forEach(([n, top]) => { n.scrollTop = top; });
  const end = { duration: 220, easing: 'cubic-bezier(.4, 0, .9, .6)', fill: 'forwards' };
  const all = nodes.map((n) => n.animate(n.matches('.sheet') ? { transform: ['none', 'translateY(100%)'] } : { opacity: [1, 0] }, end).finished);
  const done = () => ghost.remove();
  Promise.all(all).then(done, done);
}
