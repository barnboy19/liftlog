// The opening animation, while the app loads behind it: a ring rolls in and uncovers the name, lands, and grows
// its handle to become the kettlebell. Then the wordmark moves to its place on Home.
//
// index.html decides whether it plays (<html data-intro>) and covers the page from the first paint. app.js calls
// appReady() when the first screen is there. If that takes longer than the animation, the kettlebell bobs.
import { LETTERS, WORDMARK_BOX } from './brand.js';

const html = document.documentElement;
const cover = document.getElementById('intro');
const [, , W, H] = WORDMARK_BOX.split(' ').map(Number);

let ready;
const loaded = new Promise((resolve) => { ready = resolve; });
export const appReady = () => ready();

// The kettlebell of the master artwork, taken apart. Its body is a circle around (500, 433) with a flat base.
const RING = 'M695.51 195.309C764.078 251.782 807.8 337.322 807.8 433C807.8 550.568 741.742 652.828 644.75 704.659C643.102 705.537 641.262 705.996 639.395 705.996L360.605 706C358.737 706.001 356.896 705.543 355.246 704.666C258.258 652.828 192.2 550.568 192.2 433C192.2 337.322 235.808 251.782 304.376 195.309A307.8 307.8 0 0 1 695.51 195.309Z'
  + 'M392.462 586.871C394.347 588.15 396.573 588.834 398.852 588.834L601.148 588.853C603.431 588.853 605.661 588.169 607.55 586.888C657.137 552.859 689.667 495.99 689.667 431.63C689.667 327.604 604.68 243.148 500 243.148C395.32 243.148 310.332 327.604 310.332 431.63C310.332 495.99 342.863 552.859 392.462 586.871Z';
const HANDLE = 'M304.376 195.309L255.809 117.745L255.359 116.704C203.334 28.408 312.378 -74.786 400.234 -74.786L599.766 -74.786C687.622 -74.786 796.666 28.408 744.641 116.704L744.191 117.745L695.51 195.309Z'
  + 'M377.244 139.3C379.854 144.584 386.062 147.008 391.562 144.89C425.291 132.159 461.839 125.2 500 125.2C538.16 125.2 574.707 132.159 608.441 144.877C613.934 146.992 620.134 144.57 622.738 139.291C632.028 120.503 651.957 80.11 651.957 80.11C662.902 55.608 633.672 24.852 599.766 24.852L400.234 24.852C366.328 24.852 337.093 55.624 348.065 80.165C348.065 80.165 367.976 120.516 377.244 139.3Z';
const GLINT = 'M266 345A250 250 0 0 1 385 211'; // light on the ring, so you see it turn

// Where the kettlebell sits in the wordmark: scale and offset of the artwork above.
const K = 0.175439, KX = 461.181, KY = 13.14;
const R = 307.8 * K;
const cx = KX + 500 * K, cy = KY + 433 * K, base = KY + 706 * K, neck = KY + 195.309 * K;
const ROLL = 508;                               // how far it rolls, in units of the wordmark
const TURN = (ROLL / (2 * Math.PI * R)) * 360;  // without slipping
const TIME = 1120;

const at = (x, y, w, h) => `left:${x / W * 100}%;top:${y / H * 100}%;width:${w / W * 100}%;height:${h / H * 100}%`;
const art = (path, x, y, w, h, extra = '') => `<svg viewBox="${x} ${y} ${w} ${h}" aria-hidden="true"><path fill="#ff702f" fill-rule="evenodd" d="${path}"/>${extra}</svg>`;
const D = 615.6;

function build() {
  cover.insertAdjacentHTML('beforeend', `<div class="in-stage" style="aspect-ratio:${W}/${H}">
      <svg class="in-letters" viewBox="${WORDMARK_BOX}" aria-hidden="true"><path fill="currentColor" d="${LETTERS}"/></svg>
      <div class="in-mask" style="${at(cx - R - 9, -20, W * 1.6, H + 40)}"></div>
      <div class="in-roll" style="${at(cx - R, cy - R, 2 * R, 2 * R)}">
        <div class="in-squash" style="transform-origin:50% ${(base - cy + R) / (2 * R) * 100}%">
          <div class="in-handle" style="left:${(240 - 192.2) / D * 100}%;top:${(-76 - 125.2) / D * 100}%;width:${520 / D * 100}%;height:${(195.309 + 76) / D * 100}%">${art(HANDLE, 240, -76, 520, 271.309)}</div>
          <div class="in-spin">${art(RING, 192.2, 125.2, D, D, `<path class="in-glint" d="${GLINT}"/>`)}</div>
        </div>
      </div>
    </div>`);
}

async function run() {
  build();
  const $ = (s) => cover.querySelector(s);
  const stage = $('.in-stage');
  const u = stage.offsetWidth / W; // px per unit
  // Each step: from, to (ms), keyframes, easing.
  const go = (el, from, to, frames, easing = 'linear') => el.animate(frames, { delay: from, duration: to - from, easing, fill: 'both' });
  const rolling = 'cubic-bezier(.42, 0, .6, 1)';
  const roll = [{ transform: `translateX(${-ROLL * u}px)` }, { transform: 'none' }];
  const steps = [
    go(stage, 60, 830, [{ transform: `translateX(${73 * u}px)` }, { transform: 'none' }], rolling),
    go($('.in-roll'), 40, 800, roll, rolling),
    go($('.in-mask'), 40, 800, roll, rolling),
    go($('.in-spin'), 40, 800, [{ transform: `rotate(${-TURN}deg)` }, { transform: 'none' }], rolling),
    // It rolls on its round edge, then drops onto the flat base.
    go($('.in-spin'), 690, 770, [{ translate: `0 ${(base - cy - R) * u}px` }, { translate: '0 0' }], 'ease-in'),
    go($('.in-roll'), 0, 130, [{ opacity: 0 }, { opacity: 1 }]),
    go($('.in-letters'), 150, 300, [{ opacity: 0 }, { opacity: 1 }]),
    go($('.in-glint'), 640, 760, [{ opacity: 1 }, { opacity: 0 }]),
    go($('.in-squash'), 0, 140, [{ transform: 'scale(.6)' }, { transform: 'none' }], 'ease-out'),
    go($('.in-handle'), 800, 1000, [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1.11)' }], 'cubic-bezier(.3, .2, .3, 1)'),
  ];
  // These two follow an earlier step on the same part, so they only take over when they start.
  const later = (el, from, to, frames, easing) => { const a = el.animate(frames, { delay: from, duration: to - from, easing }); steps.push(a); return a; };
  later($('.in-squash'), 715, 960, [{ transform: 'none' }, { transform: 'scale(1.05, .86)', offset: 0.35 }, { transform: 'scale(1.05, .86)', offset: 0.5 }, { transform: 'none' }], 'ease-in-out');
  steps.push($('.in-handle').animate([{ transform: 'scaleY(1.11)' }, { transform: 'none' }], { delay: 1000, duration: TIME - 1000, easing: 'ease-in-out', fill: 'forwards' }));
  $('.in-handle').style.transformOrigin = '50% 100%';

  let skip;
  const skipped = new Promise((resolve) => { skip = resolve; });
  cover.addEventListener('pointerdown', skip, { once: true }); // a tap opens the app right away
  await Promise.race([Promise.allSettled(steps.map((a) => a.finished)), skipped]);
  steps.forEach((a) => a.finish());
  $('.in-mask').remove();

  const bob = setTimeout(() => $('.in-roll')?.animate([{ transform: 'none' }, { transform: `translateY(${-10 * u}px)` }], { duration: 540, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' }), 150);
  await loaded;
  clearTimeout(bob);
  await open(stage);
}

// The app opens: on Home the wordmark moves up to its place, anywhere else it fades.
async function open(stage) {
  cover.classList.add('opening'); // taps go to the app from here
  const target = document.querySelector('.brand-bar .wordmark');
  const time = { duration: 380, easing: 'cubic-bezier(.4, 0, .1, 1)', fill: 'forwards' };
  const moves = [cover.querySelector('.in-back').animate({ opacity: [1, 0] }, { ...time, delay: 80, duration: 300 })];
  document.getElementById('view')?.animate({ opacity: [0, 1] }, { delay: 160, duration: 260, easing: 'ease-out', fill: 'backwards' }); // after the logo has passed
  if (target) {
    const a = stage.getBoundingClientRect(), b = target.getBoundingClientRect();
    target.style.visibility = 'hidden';
    stage.style.transformOrigin = '0 0';
    moves.push(stage.animate({ transform: ['none', `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width})`] }, time));
  } else moves.push(stage.animate({ opacity: [1, 0], transform: ['none', 'scale(1.06)'] }, { ...time, duration: 240 }));
  await Promise.allSettled(moves.map((m) => m.finished));
  if (target) target.style.visibility = '';
}

const finish = () => { delete html.dataset.intro; cover?.remove(); };
if (html.dataset.intro && cover) run().catch((err) => console.warn('intro', err)).then(finish);
else finish();
