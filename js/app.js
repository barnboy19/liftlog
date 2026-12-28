import { db, copyOldData } from './db.js';
import {
  CATEGORIES, settings, ensureSeed, loadSettings, saveSettings, weightStep, uid, nowIso,
  convert, dispW, fmtNum, fmtW, fmtSet, fmtSetsCompact, fmtDate, fmtDay, fmtTime, fmtDuration, fmtClock,
  isToday, dayKey, e1rm, exercisesMap, workoutSets, allWorkouts, exerciseSessions, recentExerciseIds,
  deleteWorkout, deleteExercise, exportJson, importJson, exportCsv, eraseAll,
  TYPES, exType, guessType, isTimed, distUnit, dispDist, fmtDur, parseDur, setScore, EFFORT_LABELS, FEELINGS,
  isWarmup, MEASUREMENTS, loadProfile, saveProfile, bodyEntries, lenUnit, dispLen, dispBodyW, fmtHeight, bmi, bmiLabel, personalRecords,
} from './data.js';
import { MUSCLES, musclesById } from './muscles.js';
import { WORDMARK } from './brand.js';
import { appReady } from './intro.js';
import { dropIn, fadeIn, pageIn, pop, rollNumber, slideAway } from './motion.js';
import { isNative, haptic, statusBar, shareFile, setRestAlert, setLiveActivity, healthAccess, setWatchWorkout, watchStatus, onWatch } from './native.js';
import { watchOn, turnOnWatch, markWatched, endOnWatch, deleteOnWatch, takeWatchSummaries, takeWatchSets, giveUpOnWatch } from './watch.js';
import { healthOn, syncToHealth, removeFromHealth, turnOnHealth, pastForHealth, addPastToHealth } from './health.js';
import { restoreIfCleared, startAutoBackup, eraseAutoBackup } from './autobackup.js';

// ---------- tiny helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = () => $('#view');
const buzz = (p = 18) => { if (haptic(p)) return; try { navigator.vibrate?.(p); } catch { /* unsupported */ } };
const unit = () => settings.unit;
const parseNum = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const roundTo = (n, step) => Math.round(n / step) * step;
const ss = {
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* private mode */ } },
};

const state = {
  activeId: ss.get('activeWorkoutId'), // workout currently being logged (this app session)
  focusEx: null,                       // exercise card showing the logger
  focus: null,                         // { ex, at }: when focusEx last changed (ms), so the Apple Watch can tell which came last
  drafts: {},                          // exerciseId -> { w, r } or { d, dist } pending values in the logger
  timer: null,                         // { exId, start } stopwatch for a timed exercise
  warmup: new Set(),                   // exercise ids whose logger is in warm-up mode
  swapFor: null,                       // exercise being swapped while the picker is open
  historyFilter: '',
  mwOffset: 0,                         // Progress → sets per muscle: 0 = this week, -1 = last week
  strView: 'all',                      // Progress → strength: 'all', 'cat:Chest' or 'ex:<exerciseId>'
  calMonth: null,                      // 'YYYY-MM' shown in the History calendar; null = this month
  exFilter: '',
  progTab: ss.get('progTab') || 'training', // Progress sub-tab: 'training', 'body' or 'records'
  live: null,                          // { id, hr, kcal, at } latest heart rate from the Apple Watch
  restSkip: null,                      // id of the set whose rest timer was skipped
  restExtra: {},                       // set id -> seconds added with "+30s"
  restBuzzed: null,                    // id of the set whose rest already buzzed when it ran out
  rest: null,                          // { set, next, own }: last set, next one and the last exercise's own rest, for the iPhone notification and Live Activity
  watchPlan: null,                     // every exercise with its next set, for logging on the Apple Watch
};
const setActive = (id) => { state.activeId = id; ss.set('activeWorkoutId', id); };
// Settings left the tab bar (four labeled tabs fit better); this gear opens it from Home and the workout header.
const GEAR_LINK = `<a class="icon-btn gear" href="#/settings" aria-label="Settings"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg></a>`;

// ---------- toast ----------
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button data-action="toast-act">${esc(action.label)}</button>` : ''}`;
  el.classList.add('show');
  toast.action = action?.fn;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5000 : 2200);
}

// ---------- sheets ----------
function openSheet(html, { tall = false } = {}) {
  const swap = $('#sheet-root .sheet') ? 'swap' : ''; // one is open already: only its content changes
  $('#sheet-root').innerHTML =
    `<div class="backdrop ${swap}" data-action="close-sheet"></div><div class="sheet ${swap} ${tall ? 'tall' : ''}" role="dialog" aria-modal="true"><div class="grabber"></div>${html}</div>`;
  return $('#sheet-root .sheet');
}
const closeSheet = () => slideAway($('#sheet-root'));
function confirmSheet({ title, body = '', ok = 'OK', danger = false, cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    openSheet(`<h2>${esc(title)}</h2>${body ? `<p class="muted">${body}</p>` : ''}
      <div class="stack"><button class="btn block ${danger ? 'danger' : 'primary'}" data-action="confirm-yes">${esc(ok)}</button>
      <button class="btn block ghost" data-action="close-sheet">${esc(cancel)}</button></div>`);
    confirmSheet.resolve = resolve;
  });
}

// ---------- router ----------
function route() {
  const [, name = 'workout', id] = (location.hash || '#/workout').split('/');
  return { name, id: id && decodeURIComponent(id) };
}
const TAB_FOR = {
  workout: 'workout', history: 'history', w: 'history', body: 'body',
  progress: 'progress', exercises: 'progress', e: 'progress', settings: 'workout', split: 'progress',
};

const TABS = ['workout', 'history', 'body', 'progress'];
const DEPTH = { settings: 1, w: 1, exercises: 1, split: 1, e: 2 }; // pages below a tab's first one
let shown = null; // the page on screen: { key, tab, depth }
// Animates the change to another page; the same page drawn again stays still.
function pageChanged(r) {
  const working = r.name === 'workout' && state.activeId;
  const now = { key: `${r.name}/${r.id || ''}/${working || ''}`, tab: TABS.indexOf(TAB_FOR[r.name] || 'workout'), depth: working ? 1 : DEPTH[r.name] || 0 };
  const was = shown;
  shown = now;
  if (!was || was.key === now.key) return;
  if (r.name === 'body') fadeIn(view()); // moving the 3D view stutters
  else pageIn(view(), Math.sign(now.tab - was.tab || now.depth - was.depth));
  if (now.tab !== was.tab) pop($('.tabbar a.on svg'));
}

let renderSeq = 0;
let body3d = null; // live 3D viewer while on the Body tab
async function render() {
  const seq = ++renderSeq;
  const r = route();
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === TAB_FOR[r.name]));
  const views = {
    workout: viewWorkout, history: viewHistory, w: viewWorkoutDetail, body: viewBody, progress: viewProgress,
    exercises: viewExercises, e: viewExercise, settings: viewSettings, split: viewSplitDay,
  };
  const html = await (views[r.name] || viewWorkout)(r.id);
  if (seq !== renderSeq) return; // a newer render started
  if (body3d && r.name !== 'body') { body3d.dispose(); body3d = null; }
  if (r.name === 'body' && body3d) return; // keep the running 3D scene; nothing to re-render
  view().classList.toggle('fill', r.name === 'body');
  keepPlace(() => { view().innerHTML = html; });
  afterRender[r.name]?.();
  pageChanged(r);
  tick();
  syncRest();
}
// The rest timer makes the fixed workout header taller or shorter. Scroll by the difference, so the
// exercises (and the button under your thumb) stay where they are.
function keepPlace(change) {
  const height = () => $('.wo-top')?.offsetHeight;
  const before = height();
  change();
  const after = height();
  if (before && after && before !== after) view().scrollTop += after - before;
}
const afterRender = {};

// ======================================================================
// WORKOUT
// ======================================================================
async function viewWorkout() {
  const workouts = await allWorkouts();
  const open = workouts.filter((w) => !w.endedAt);
  const active = open.find((w) => w.id === state.activeId);
  if (active) return viewActive(active);
  if (state.activeId) setActive(null);

  const today = open.find((w) => isToday(w.startedAt));
  const stale = open.filter((w) => !isToday(w.startedAt));
  const last = workouts.find((w) => w.endedAt && !isActivity(w));
  const now = new Date().toISOString();

  let main;
  if (today) {
    const sets = await workoutSets(today.id);
    const exCount = new Set([...(today.exerciseOrder || []), ...sets.map((s) => s.exerciseId)]).size;
    main = `<div class="card inprogress stack">
        <div><span class="pill">In progress</span></div>
        <div class="card-title">Started ${fmtTime(today.startedAt)}</div>
        <div class="muted">${exCount} exercise${exCount === 1 ? '' : 's'} · ${sets.length} set${sets.length === 1 ? '' : 's'}</div>
        <button class="btn primary xl block" data-action="continue" data-id="${today.id}">Continue Workout</button>
        <button class="btn block" data-action="finish-other" data-id="${today.id}">Finish it</button>
      </div>`;
  } else if (split()) {
    main = await splitHomeHtml();
  } else {
    main = `<button class="btn primary xl block" data-action="start">Start Workout</button>
      <button class="btn block" data-action="act-new">＋ Log other activity</button>
      <div class="card">
        <div class="card-title">Plan your split</div>
        <div class="muted small">Set a rotation like Chest → Legs → Arms → Back → Shoulders to see what's next and plan days ahead.</div>
        <button class="btn block" data-action="split-edit" style="margin-top:12px">Set up split</button>
      </div>`;
  }

  const staleHtml = stale.map((w) => `<div class="card row">
      <div class="grow"><div><b>Unfinished workout</b></div><div class="muted small">${fmtDay(w.startedAt)} · ${fmtTime(w.startedAt)}</div></div>
      <button class="btn" data-action="finish-other" data-id="${w.id}">Finish</button></div>`).join('');

  let lastHtml = '';
  if (last) {
    const [sets, ex] = await Promise.all([workoutSets(last.id), exercisesMap()]);
    const names = [...new Set(sets.map((s) => ex.get(s.exerciseId)?.name).filter(Boolean))];
    const sum = summarizeSets(sets, musclesForExercises(ex));
    const look = splitDay(last.splitDay) ? { name: `${splitDay(last.splitDay).name} day`, color: splitColor(last.splitDay) } : sum.kind;
    const vol = workVolume(sets);
    const gc = await ghostCompare(last, sets, ex);
    lastHtml = `<div class="sec-head"><h3>Last workout</h3><a href="#/history">History</a></div>
      <a class="card last-card" href="#/w/${last.id}" style="--c:${look.color}">
        <div class="row"><i class="week-dot" style="background:${look.color}"></i><div class="grow"><div class="card-title">${esc(look.name)}</div>
          <div class="muted small">${fmtDay(last.startedAt)} · ${fmtTime(last.startedAt)}</div></div><span class="chev">›</span></div>
        <div class="lc-stats">
          <span><b>${fmtDuration(new Date(last.endedAt) - new Date(last.startedAt))}</b>time</span>
          <span><b>${sets.filter((s) => !s.warmup).length}</b>sets</span>
          ${vol ? `<span><b>${Math.round(vol).toLocaleString()}</b>${unit()}</span>` : ''}
        </div>
        <div class="small lc-names">${esc(names.join(' · ') || 'No sets')}</div>
        ${gc ? `<div class="small lc-ghost">${ghostMarkHtml(gc.beat ? 'beat' : gc.match ? 'match' : 'short')}<span>${ghostHeadline(gc)}</span></div>` : ''}
        ${ratingLine(last) ? `<div class="small muted" style="margin-top:4px">${ratingLine(last)}</div>` : ''}
      </a>`;
  }

  const hour = new Date().getHours();
  const greeting = today ? 'Welcome back' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const [week, st] = await Promise.all([split() ? weekHtml() : '', weekStats()]);
  // Home, top to bottom: your streak and this week, today's workout, the week's plan, then your last workout.
  return `<div class="brand-bar">${WORDMARK}${GEAR_LINK}</div>
    <section class="home-hero">
      <div class="date">${new Date(now).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</div>
      <h1>${greeting}</h1>
    </section>
    ${streakHeroHtml(st)}
    <div class="sec-head"><h3>Today</h3></div>
    <div class="stack">${main}${staleHtml}</div>${week}${lastHtml}`;
}

async function viewActive(w) {
  const [sets, ex] = await Promise.all([workoutSets(w.id), exercisesMap()]);
  const order = [...(w.exerciseOrder || [])];
  sets.forEach((s) => { if (!order.includes(s.exerciseId)) order.push(s.exerciseId); });
  if (!state.focusEx || !order.includes(state.focusEx)) state.focusEx = order[order.length - 1] || null;

  const histories = Object.fromEntries(await Promise.all(order.map(async (id) => [id, await exerciseSessions(id)])));
  const manualPrs = await db.all('prs');
  const lastSet = sets.reduce((a, s) => (!a || s.loggedAt > a.loggedAt ? s : a), null);
  const lastSetAt = lastSet?.loggedAt || null;
  let upNext = null; // the focused exercise's next set, for the rest bar
  const plan = [];   // the same for every exercise, for the Apple Watch

  const groups = ssGroups(w);
  const cards = order.map((exId, oi) => {
    const e = ex.get(exId) || { name: 'Unknown exercise' };
    const g = groups.find((x) => x.includes(exId));
    const gi = groups.indexOf(g);
    const ssCls = g ? ` ss${g.includes(order[oi + 1]) ? ' ss-next' : ''}${g.includes(order[oi - 1]) ? ' ss-prev' : ''}` : '';
    const ssLine = g ? `<div class="ss-label" style="color:${SS_COLORS[gi % SS_COLORS.length]}">Superset ${String.fromCharCode(65 + gi)}
        <span class="muted">· with ${esc(g.filter((x) => x !== exId).map((x) => ex.get(x)?.name || '?').join(', '))}</span></div>` : '';
    const swappedFrom = w.swaps?.[exId] && ex.get(w.swaps[exId]);
    const mine = sets.filter((s) => s.exerciseId === exId);
    const prior = histories[exId].filter((h) => h.workoutId !== w.id);
    const prev = prior[0];
    const entered = manualPrs.filter((p) => p.exerciseId === exId);
    const priorBest = Math.max(0, ...prior.flatMap((h) => h.sets.map(setScore)), ...entered.map(setScore));
    // Flag the best set today if it beats everything before today (logged or entered by hand).
    let prId = null;
    if (prior.length || entered.length) {
      let best = priorBest;
      mine.forEach((s) => { if (s.warmup) return; const v = setScore(s); if (v > best + 0.01) { best = v; prId = s.id; } });
    }
    const focused = state.focusEx === exId;
    const type = exType(e);
    const d = draftFor(exId, mine, prev, type);
    // Last time's numbers stay quiet and gray; the ghost comparison waits for the recap.
    const lastLine = prev
      ? `Last time · ${fmtDate(prev.date)}: ${esc(fmtSetsCompact(prev.sets))}`
      : 'First time doing this one';

    const rows = numbered(mine).map(([s, n]) => setRow(s, n, { pr: s.id === prId })).join('');
    const nWork = mine.filter((s) => !s.warmup).length;
    const lastMine = mine[mine.length - 1];
    const repeatLabel = lastMine ? (lastMine.warmup ? 'Same as warm-up' : `Same as set ${nWork}`) : prev ? 'Same as last time' : null;
    if (focused) upNext = { name: e.name, n: nWork + 1, warm: state.warmup.has(exId), text: draftText(type, d) };
    plan.push({
      id: exId, name: e.name, kind: type, n: nWork + 1, warm: state.warmup.has(exId), rest: restGoal(e.restSec), ...planValues(d),
      ...(g ? { next: g[(g.indexOf(exId) + 1) % g.length] } : {}),
    });
    const logger = focused
      ? loggerHtml(exId, type, d, nWork, repeatLabel)
      : `<div class="collapsed-hint">${mine.length ? '' : 'No sets yet · '}Tap to log</div>`;

    return `<article class="ex-card ${focused ? 'focused' : ''}${ssCls}" ${g ? `style="--ssc:${SS_COLORS[gi % SS_COLORS.length]}"` : ''} data-ex="${exId}" ${focused ? '' : 'data-action="focus"'}>
        ${ssLine}
        <div class="ex-head">
          <a class="ex-name linkish" href="#/e/${exId}">${esc(e.name)} <span class="chev">›</span></a>
          <span class="muted small">${nWork} set${nWork === 1 ? '' : 's'}</span>
          <button class="icon-btn" aria-label="Options for ${esc(e.name)}" data-action="ex-menu" data-ex="${exId}">⋯</button>
        </div>
        <div class="last quiet">${lastLine}${swappedFrom ? `<div class="muted small">Swapped in for ${esc(swappedFrom.name)} today</div>` : ''}</div>
        ${rows ? `<ol class="sets">${rows}</ol>` : ''}
        ${logger}
      </article>`;
  }).join('');

  noteFocus();
  state.workoutName = healthName(w);
  const got = w.watchSets || [];
  // The watch announces the end of a rest it started; the iPhone announces the others.
  state.rest = { set: lastSet, next: upNext, own: ex.get(lastSet?.exerciseId)?.restSec, onWatch: got.includes(lastSet?.id) };
  state.watchPlan = { focus: state.focusEx || '', focusAt: state.focus.at / 1000, lastSet: lastSet?.id || '', exercises: plan, got };
  return `<header class="wo-top"><div class="wo-head">
      <div class="grow" style="flex:1">
        <div class="timer" id="timer" data-start="${w.startedAt}">${fmtClock(Date.now() - new Date(w.startedAt))}</div>
        <div class="meta">${splitDay(w.splitDay) ? `<b style="color:${splitColor(w.splitDay)}">${esc(splitDay(w.splitDay).name)} day</b> · ` : ''}Started ${fmtTime(w.startedAt)}</div>
        <div class="meta">${sets.length} set${sets.length === 1 ? '' : 's'}<span id="since" data-last="${lastSetAt || ''}">${sinceText(lastSetAt)}</span></div>
        <div class="meta live-hr" id="live-hr" hidden></div>
      </div>
      ${GEAR_LINK}
      <button class="btn" data-action="finish">Finish</button>
    </div>${restBarHtml(lastSet, upNext, state.rest.own)}</header>
    ${cards || `<div class="empty">Add your first exercise to get going.</div>`}
    <button class="btn block ${order.length ? '' : 'primary xl'}" style="${order.length ? 'min-height:60px' : ''}" data-action="add-ex">＋ Add exercise</button>`;
}

// ---------- rest timer ----------
// How long to rest after an exercise: its own rest period (Edit exercise → Rest period), else the one in Settings. 0 = off.
const restGoal = (own) => own ?? settings.restSec ?? 0;
const restLabel = (sec) => (sec ? fmtDur(sec) : 'Off');
// Counts down from the last logged set. It's part of the fixed
// header, under the workout timer, with the next set so you know what's coming.
function restBarHtml(last, next, own) {
  const goal = restGoal(own);
  if (!goal || !last || state.restSkip === last.id) return '';
  const total = goal + (state.restExtra[last.id] || 0);
  if (Date.now() - new Date(last.loggedAt) > (total + 600) * 1000) return ''; // a long break: stop nagging
  return `<section class="rest-bar" id="rest" data-from="${last.loggedAt}" data-goal="${total}" data-set="${last.id}" aria-label="Rest timer">
      <div class="rest-top">
        <div class="grow"><div class="rest-k">Rest · <span id="rest-of">of ${fmtDur(total)}</span></div>
          <div class="rest-v" id="rest-left">${fmtDur(total)}</div></div>
        <button class="btn" data-action="rest-add" aria-label="Add 30 seconds">+30s</button>
        <button class="btn" data-action="rest-skip">Skip rest</button>
      </div>
      <div class="rest-track" aria-hidden="true"><i id="rest-fill"></i></div>
      ${next ? `<button class="rest-next" data-action="rest-next">Up next: <b>${esc(next.name)}</b> · ${next.warm ? 'warm-up' : `set ${next.n}`}${next.text ? ` · ${esc(next.text)}` : ''}</button>` : ''}
    </section>`;
}
// iPhone app: hand the rest and the next set to iOS, since the page is paused while the phone is locked.
// The notification announces the end of the rest; the Live Activity shows both on the Lock Screen and Apple Watch.
function syncRest() {
  const { set, next, own, onWatch: watchBuzzes } = (state.activeId && state.rest) || {};
  const goal = restGoal(own);
  const resting = set && goal && state.restSkip !== set.id;
  const start = resting && new Date(set.loggedAt).getTime();
  const end = resting && start + (goal + (state.restExtra[set.id] || 0)) * 1000;
  setRestAlert(resting && !watchBuzzes ? {
    at: end,
    body: next ? `Up next: ${next.name} · ${next.warm ? 'warm-up' : `set ${next.n}`}${next.text ? ` · ${next.text}` : ''}` : 'Time for your next set.',
  } : null);
  const nextSet = next && {
    exercise: next.name, setLabel: next.warm ? 'Warm-up' : `Set ${next.n}`, target: next.text || '',
    ...(resting ? { restStart: start / 1000, restEnd: end / 1000 } : {}),
  };
  setLiveActivity(nextSet || null);
  if (watchOn()) setWatchWorkout(state.activeId ? {
    id: state.activeId, name: state.workoutName || 'Workout', visible: !document.hidden, ...nextSet, ...state.watchPlan,
    buzz: !!(resting && watchBuzzes), unit: unit(), distUnit: distUnit(), step: weightStep(),
  } : null);
}
// A logger draft as plain numbers. No empty values: WatchConnectivity refuses the whole message over one.
const planValues = (d) => ({ w: d.w || 0, r: d.r || 0, d: d.d || 0, dist: d.dist || 0 });
// The weight or reps for the next set were changed. Waits for a pause, so holding + doesn't flood iOS.
let nextSetTimer;
function nextSetChanged(scope) {
  if (!isNative || !state.rest?.next || scope.dataset.scope !== state.focusEx) return;
  const d = readScope(scope);
  state.rest.next.text = draftText(scope.dataset.kind, d);
  Object.assign(state.watchPlan.exercises.find((x) => x.id === state.focusEx) || {}, planValues(d));
  clearTimeout(nextSetTimer);
  nextSetTimer = setTimeout(syncRest, 400);
}
function tickRest() {
  const r = $('#rest');
  if (!r) return;
  const goal = Number(r.dataset.goal);
  const gone = (Date.now() - new Date(r.dataset.from)) / 1000;
  const left = goal - gone;
  const done = left <= 0;
  $('#rest-left').textContent = done ? 'Time’s up' : fmtDur(Math.ceil(left));
  $('#rest-of').textContent = done ? `rested ${fmtDur(gone)}` : `of ${fmtDur(goal)}`;
  $('#rest-fill').style.width = `${Math.min(100, (gone / goal) * 100)}%`;
  r.classList.toggle('done', done);
  if (done && state.restBuzzed !== r.dataset.set) {
    state.restBuzzed = r.dataset.set;
    if (gone - goal < 3) buzz([200, 100, 200]); // only right as it runs out, not when reopening the app later
  }
}

// [set, number] pairs: work sets are numbered 1, 2, 3…; warm-ups show as "W".
function numbered(sets) {
  let n = 0;
  return sets.map((s) => [s, s.warmup ? 'W' : ++n]);
}
function setRow(s, n, { pr = false, showTime = true } = {}) {
  const diffUnit = s.unit !== unit() && s.weight ? ` <small>(${fmtNum(s.weight)} ${s.unit})</small>` : '';
  return `<li class="set-wrap"><div class="set-row ${pr ? 'pr' : ''} ${s.warmup ? 'warm' : ''}" data-action="edit-set" data-set="${s.id}">
      <span class="n" ${s.warmup ? 'aria-label="Warm-up"' : ''}>${n}</span><span class="wr">${fmtSet(s)}${diffUnit}</span>${showTime ? `<span class="t">${fmtTime(s.loggedAt)}</span>` : '<span></span>'}
    </div></li>`;
}

// ---------- ghost mode ----------
// Your ghost is the last time you did each lift. Nothing is scored while you lift: each exercise just shows
// last time's numbers in gray. When you finish, the recap compares each lift as a whole (total volume, or
// total reps / time / distance, plus the best single set), so doing sets in another order or splitting them
// differently doesn't count against you. Settings → Ghost mode turns the comparison off.
const ghostOn = () => settings.ghost !== false;
const GHOST_MARKS = { beat: ['★', 'Beat it'], match: ['✓', 'Matched'], short: ['○', 'Short'] };
const round2 = (n) => Math.round(n * 100) / 100;
// One lift today against the same lift last time. null when they can't be compared (e.g. its type changed).
function liftRace(mine, ghost) {
  if (!mine.length || !ghost?.length || isTimed(mine[0]) !== isTimed(ghost[0])) return null;
  const all = [...mine, ...ghost];
  const kind = !isTimed(mine[0]) ? (all.some((s) => dispW(s) > 0) ? 'vol' : 'reps')
    : all.some((s) => dispDist(s)) ? 'dist' : all.some((s) => s.weight > 0) ? 'hold' : 'time';
  const part = { vol: (s) => dispW(s) * s.reps, reps: (s) => s.reps, dist: dispDist, hold: (s) => s.duration, time: (s) => s.duration }[kind];
  const total = (ss) => round2(ss.reduce((a, s) => a + part(s), 0));
  const best = (ss) => ss.reduce((a, s) => (setScore(s) > setScore(a) ? s : a));
  const now = { total: total(mine), best: best(mine) }, then = { total: total(ghost), best: best(ghost) };
  const sign = (d) => (Math.abs(d) < 1e-6 ? 0 : Math.sign(d));
  const totalCmp = sign(now.total - then.total);
  // Distance work compares distance only (a "best" cardio set mixes distance and time).
  const bestCmp = kind === 'dist' ? 0 : sign(setScore(now.best) - setScore(then.best));
  const res = totalCmp > 0 || bestCmp > 0 ? 'beat' : totalCmp === 0 && bestCmp === 0 ? 'match' : 'short';
  return { kind, now, then, totalCmp, bestCmp, res };
}
function raceTotalText(kind, v) {
  if (kind === 'vol') return `${Math.round(v).toLocaleString()} ${unit()}`;
  if (kind === 'reps') return `${fmtNum(v)} rep${v === 1 ? '' : 's'}`;
  if (kind === 'dist') return `${fmtNum(v)} ${distUnit()}`;
  return fmtDur(v);
}
const RACE_WHAT = { vol: 'volume', reps: 'total reps', dist: 'distance', hold: 'time held', time: 'total time' };
// Every lift in a workout that has a ghost (an earlier session of the same exercise).
async function ghostCompare(wo, sets, ex) {
  if (!ghostOn()) return null;
  const lifts = [];
  for (const id of new Set(sets.filter((s) => !s.warmup).map((s) => s.exerciseId))) {
    const prev = (await exerciseSessions(id)).find((x) => x.workoutId !== wo.id && x.date < wo.startedAt);
    if (!prev) continue;
    const mine = sets.filter((s) => s.exerciseId === id && !s.warmup);
    const r = liftRace(mine, prev.sets);
    if (r) lifts.push({ id, name: ex.get(id)?.name || 'Unknown exercise', mine, ghost: prev.sets, date: prev.date, ...r });
  }
  if (!lifts.length) return null;
  const count = (res) => lifts.filter((l) => l.res === res).length;
  return { lifts, n: lifts.length, beat: count('beat'), match: count('match'), short: count('short') };
}
function ghostMarkHtml(res) {
  const [mark, label] = GHOST_MARKS[res];
  return `<span class="gh gh-${res}" role="img" aria-label="${label}">${mark}</span>`;
}
function ghostHeadline(gc) {
  if (gc.beat) return `You beat your ghost on ${gc.beat} of ${gc.n} lift${gc.n === 1 ? '' : 's'}`;
  if (gc.match) return `You matched your ghost on ${gc.match} of ${gc.n} lift${gc.n === 1 ? '' : 's'}`;
  return 'Your ghost got you this time';
}
const ghostSubline = (gc) => [gc.beat && gc.match ? `${gc.match} matched` : '', gc.short ? `${gc.short} short` : ''].filter(Boolean).join(' · ');
// The small card on the normal recap that opens the ghost view.
function ghostTeaserHtml(gc) {
  const sub = ghostSubline(gc);
  return `<button class="card ghost-teaser" data-action="recap-tab" data-t="ghost">
      <span class="gt-num">${gc.beat}<small>/${gc.n}</small></span>
      <span class="grow"><b>${ghostHeadline(gc)}</b><span class="muted small">${sub ? `${sub} · ` : ''}See each lift</span></span>
      <span class="chev" aria-hidden="true">›</span></button>`;
}
// The ghost view: each lift today against last time.
function ghostPaneHtml(gc) {
  const rows = gc.lifts.map((l) => {
    const d = l.now.total - l.then.total;
    const bits = [];
    if (l.totalCmp) bits.push(`<span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${raceTotalText(l.kind, Math.abs(round2(d)))} ${RACE_WHAT[l.kind]}</span>`);
    else bits.push(`Same ${RACE_WHAT[l.kind]}`);
    if (l.bestCmp > 0) bits.push(`<span class="up">better best set</span> (${esc(fmtSet(l.now.best))}, was ${esc(fmtSet(l.then.best))})`);
    else if (l.bestCmp < 0) bits.push(`best set ${esc(fmtSet(l.now.best))}, was ${esc(fmtSet(l.then.best))}`);
    return `<div class="gl-row">
        <div class="gl-head"><b class="grow">${esc(l.name)}</b>${ghostMarkHtml(l.res)}<span class="gl-res gl-${l.res}">${GHOST_MARKS[l.res][1]}</span></div>
        <div class="gl-line"><span class="gl-k">Today</span><span class="grow">${esc(fmtSetsCompact(l.mine))}</span><b>${raceTotalText(l.kind, l.now.total)}</b></div>
        <div class="gl-line gl-then"><span class="gl-k">${fmtDate(l.date)}</span><span class="grow">${esc(fmtSetsCompact(l.ghost))}</span><span>${raceTotalText(l.kind, l.then.total)}</span></div>
        <div class="gl-delta small">${bits.join(' · ')}</div>
      </div>`;
  }).join('');
  return `<div class="card scorecard">
      <div class="row"><div class="sc-num">${gc.beat}<small>/${gc.n}</small></div>
        <div class="grow"><b>lifts beat</b><div class="muted small">${ghostSubline(gc) || 'Each lift against the last time you did it'}</div></div></div>
      <div class="gl-rows">${rows}</div>
      <div class="muted small sc-key">★ beat it: more total work or a better best set · ✓ matched · ○ short. The order of your sets doesn't matter.</div>
    </div>`;
}

function stepperHtml(field, text, label, mode, placeholder = '', step = '') {
  const st = step ? ` data-step="${step}"` : '';
  return `<div class="stepper">
      <button data-action="step" data-field="${field}" data-dir="-1"${st} aria-label="Decrease ${label}">−</button>
      <div class="field"><label>${label}</label>
        <input data-field="${field}" inputmode="${mode}" enterkeyhint="done" autocomplete="off" value="${esc(text)}" placeholder="${placeholder}" aria-label="${label}"></div>
      <button data-action="step" data-field="${field}" data-dir="1"${st} aria-label="Increase ${label}">+</button>
    </div>`;
}
// Logger scopes that hold an in-progress set for the active workout (vs. edit/entry forms).
const isDraftScope = (s) => s && s !== 'edit' && s !== 'form';

// Input fields for one set, by exercise type. `kind` drives parsing and step sizes.
function fieldsHtml(type, d) {
  if (type === 'weight') return stepperHtml('w', fmtNum(d.w), `Weight · ${unit()}`, 'decimal') + stepperHtml('r', fmtNum(d.r), 'Reps', 'numeric');
  if (type === 'hold') return stepperHtml('w', fmtNum(d.w || 0), `Weight · ${unit()}`, 'decimal') + stepperHtml('d', fmtDur(d.d), 'Time · m:ss', 'decimal');
  return stepperHtml('d', fmtDur(d.d), 'Time · m:ss', 'decimal')
    + (type === 'cardio' ? stepperHtml('dist', d.dist ? fmtNum(d.dist) : '', `Distance · ${distUnit()}`, 'decimal', 'optional') : '');
}

// "185 × 8", "25 × 0:30", "1:30 · 2 mi": the values the logger would save, for its button and the rest bar.
function draftText(type, d) {
  if (type === 'weight') return d.r ? `${fmtW(d.w)} × ${d.r}` : '';
  if (!d.d) return '';
  if (type === 'hold' && d.w > 0) return `${fmtNum(d.w)} × ${fmtDur(d.d)}`;
  return type === 'cardio' && d.dist ? `${fmtDur(d.d)} · ${fmtNum(d.dist)} ${distUnit()}` : fmtDur(d.d);
}
function logLabel(scope) {
  const btn = $('.log-btn', scope);
  if (!btn) return '';
  const head = btn.dataset.warm ? 'Log warm-up' : `Log set ${btn.dataset.n}`;
  const text = draftText(scope.dataset.kind, readScope(scope));
  return text ? `${head} · ${text}` : head;
}
// Keep the Log button's "· 185 × 8" in step with the steppers and typed values.
const refreshLogLabel = (scope) => { const l = $('.log-btn .lbl', scope); if (l) l.textContent = logLabel(scope); };

function loggerHtml(exId, type, d, nSets, repeatLabel) {
  const running = state.timer?.exId === exId;
  const warm = state.warmup.has(exId);
  const timerBtn = type === 'weight' ? '' : `<button class="btn block timer-btn ${running ? 'running' : ''}" data-action="timer" data-ex="${exId}">
      ${running ? `■ ${type === 'cardio' ? 'Stop' : 'Stop &amp; log'} <span id="sw">${fmtDur((Date.now() - state.timer.start) / 1000)}</span>` : '▶ Start timer'}</button>`;
  return `<div class="logger" data-scope="${exId}" data-kind="${type}">
      ${fieldsHtml(type, d)}
      ${timerBtn}
      <div class="actions">
        <button class="btn toggle-row warm-toggle ${warm ? 'on' : ''}" role="switch" aria-checked="${warm}" data-action="warmup-mode" data-ex="${exId}">
          <span class="grow">Warm-up</span><span class="switch" aria-hidden="true"></span></button>
        <button class="btn" data-action="repeat" data-ex="${exId}" ${repeatLabel ? '' : 'disabled'}>↻ ${esc(repeatLabel || 'Repeat')}</button>
      </div>
      <button class="btn primary block log-btn" data-action="log" data-ex="${exId}" data-n="${nSets + 1}" ${warm ? 'data-warm="1"' : ''}>
        <span class="lbl">${(() => { const h = warm ? 'Log warm-up' : `Log set ${nSets + 1}`, t = draftText(type, d); return t ? `${h} · ${esc(t)}` : h; })()}</span></button>
    </div>`;
}

// Prefill: last set this workout → first set of the last session → defaults.
function draftFor(exId, mine, prev, type) {
  if (state.drafts[exId]) return state.drafts[exId];
  const work = mine.filter((s) => !s.warmup);
  const src = work[work.length - 1] || prev?.sets[0] || mine[mine.length - 1];
  let d;
  if (type === 'weight') d = src && !isTimed(src) ? { w: roundTo(dispW(src), unit() === 'kg' ? 0.25 : 0.5), r: src.reps } : { w: 0, r: 8 };
  else if (type === 'hold') d = src && isTimed(src) ? { w: roundTo(src.weight > 0 ? dispW(src) : 0, unit() === 'kg' ? 0.25 : 0.5), d: src.duration } : { w: 0, d: 30 };
  else d = src && isTimed(src) ? { d: src.duration, dist: dispDist(src) } : { d: type === 'time' ? 60 : 20 * 60, dist: 0 };
  state.drafts[exId] = d;
  return d;
}

function readScope(scopeEl) {
  const val = (f) => $(`input[data-field="${f}"]`, scopeEl)?.value;
  if (val('d') != null) {
    return {
      d: parseDur(val('d'), scopeEl.dataset.kind === 'cardio'),
      dist: Math.max(0, Math.round(parseNum(val('dist') ?? 0) * 100) / 100),
      ...(val('w') != null ? { w: Math.max(0, parseNum(val('w'))) } : {}), // weighted hold
    };
  }
  return { w: Math.max(0, parseNum(val('w'))), r: Math.max(0, Math.round(parseNum(val('r')))) };
}

const setFromSource = (src) => (isTimed(src)
  ? { d: src.duration, dist: dispDist(src), ...(src.weight > 0 ? { w: dispW(src) } : {}) }
  : { w: dispW(src), r: src.reps });

async function logSet(exId, vals) {
  const timed = 'd' in vals;
  if (timed ? !vals.d : !vals.r) { toast(timed ? 'Enter a time first' : 'Enter reps first'); return; }
  const wo = await db.get('workouts', state.activeId);
  if (!wo) return;
  const sets = await workoutSets(wo.id);
  const order = sets.filter((s) => s.exerciseId === exId).length;
  const base = { id: uid(), workoutId: wo.id, exerciseId: exId, unit: unit(), loggedAt: nowIso(), order };
  if (state.warmup.has(exId)) base.warmup = true;
  const set = timed
    ? { ...base, weight: vals.w || 0, reps: 0, duration: vals.d, distance: vals.dist || null, distUnit: distUnit() }
    : { ...base, weight: vals.w, reps: vals.r };
  await db.put('sets', set);
  state.drafts[exId] = vals;
  buzz(20);
  const next = focusAfter(wo, set);
  if (next !== exId) state.focusEx = next;
  await render();
  const row = $(`.set-row[data-set="${set.id}"]`);
  row?.classList.add('fresh');
  dropIn(row?.parentElement);
  if (next !== exId) $(`.ex-card[data-ex="${next}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  // keep the Log button under the thumb as the set list grows
  else $('[data-action="log"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Superset: move on to the next exercise in the group (warm-ups stay put).
function focusAfter(wo, set) {
  const g = !set.warmup && ssGroups(wo).find((x) => x.includes(set.exerciseId));
  return g ? g[(g.indexOf(set.exerciseId) + 1) % g.length] : set.exerciseId;
}

// Remember when the exercise on screen changed. The first one after a launch wasn't picked by anyone, so it counts as old.
function noteFocus() {
  if (state.focus?.ex !== state.focusEx) state.focus = { ex: state.focusEx, at: state.focus ? Date.now() : 0 };
}

// A set logged or undone on the Apple Watch (see takeWatchSets in js/watch.js). The page may be in the
// background, or on another screen.
async function storeWatchSet(wo, op, watchSets) {
  // The set may have been logged before you moved on here. Then this screen stays where it is.
  const follow = (exId) => { noteFocus(); if (op.at * 1000 >= state.focus.at) { state.focusEx = exId; state.focus = { ex: exId, at: op.at * 1000 }; } };
  wo.watchSets = watchSets;
  if (!state.activeId && !wo.endedAt && isToday(wo.startedAt)) setActive(wo.id); // Strenlo was closed since
  const live = wo.id === state.activeId;
  if (op.type === 'undo') {
    const s = await db.get('sets', op.set);
    if (s) await dropSet(s);
    await db.put('workouts', wo);
    if (live && s) follow(s.exerciseId);
    return;
  }
  const order = (await workoutSets(wo.id)).filter((s) => s.exerciseId === op.ex).length;
  const set = {
    id: op.key, workoutId: wo.id, exerciseId: op.ex, unit: op.unit, loggedAt: new Date(op.at * 1000).toISOString(), order,
    ...(op.warm ? { warmup: true } : {}), weight: op.w || 0,
    ...(op.kind === 'weight' ? { reps: op.r } : { reps: 0, duration: op.d, distance: op.dist || null, distUnit: op.distUnit }),
  };
  await db.txn(['sets', 'workouts'], (t) => { t.sets.put(set); t.workouts.put(wo); });
  if (!live) return;
  state.drafts[op.ex] = setFromSource(set);
  if (op.warm) state.warmup.add(op.ex); else state.warmup.delete(op.ex);
  follow(focusAfter(wo, set));
}

// ---------- supersets & swapping ----------
// workout.supersets: [[exId, exId, …], …] — logging a set moves on to the next exercise in its group.
// workout.swaps: { newExId: plannedExId } — a swap only applies to that workout; the next time that split
// day starts, it loads the planned exercise again.
const SS_COLORS = ['#3987e5', '#a46ee8', '#26a69a', '#e0a030', '#d6457a'];
const ssGroups = (w) => (w.supersets || []).filter((g) => g.length > 1);
function tidySupersets(w) {
  const order = w.exerciseOrder || [];
  w.supersets = (w.supersets || []).map((g) => [...new Set(g)].filter((id) => order.includes(id))).filter((g) => g.length > 1);
}

async function openExMenu(exId) {
  const [w, ex] = await Promise.all([db.get('workouts', state.activeId), exercisesMap()]);
  if (!w) return;
  const sets = (await workoutSets(w.id)).filter((s) => s.exerciseId === exId);
  const order = [...(w.exerciseOrder || [])];
  (await workoutSets(w.id)).forEach((s) => { if (!order.includes(s.exerciseId)) order.push(s.exerciseId); });
  const next = order[order.indexOf(exId) + 1];
  const g = ssGroups(w).find((x) => x.includes(exId));
  const name = ex.get(exId)?.name || 'Exercise';
  const item = (action, label, sub = '', extra = '') => `<button class="list-item" data-action="${action}" data-ex="${exId}" ${extra}>
      <span class="grow"><b>${label}</b>${sub ? `<div class="sub">${sub}</div>` : ''}</span></button>`;
  openSheet(`
    <div class="row"><h2 class="grow" style="margin:0">${esc(name)}</h2><button class="btn ghost" data-action="close-sheet">Close</button></div>
    <div class="list" style="margin-top:12px">
      ${next && !(g && g.includes(next)) ? item('ss-link', `Superset with ${esc(ex.get(next)?.name || 'next')}`, 'Alternate sets between them') : ''}
      ${g ? item('ss-unlink', 'Remove from superset') : ''}
      ${sets.length ? item('noop', 'Swap exercise', 'Only before you log a set. Delete its sets to swap.', 'disabled') : item('ex-swap', 'Swap exercise', 'For today only. Your split keeps the original.')}
      ${item('edit-ex', 'Rest period', `${restLabel(restGoal(ex.get(exId)?.restSec))}${ex.get(exId)?.restSec == null ? ' · your default' : ''} · tap to change`, `data-id="${exId}"`)}
      ${sets.length ? '' : item('remove-ex', 'Remove from workout')}
    </div>`);
}

async function swapInWorkout(oldId, newId) {
  const w = await db.get('workouts', state.activeId);
  if (!w) return;
  const order = w.exerciseOrder || (w.exerciseOrder = []);
  const i = order.indexOf(oldId);
  if (oldId === newId) { closeSheet(); return; }
  if (order.includes(newId)) order.splice(i, 1); else if (i >= 0) order[i] = newId; else order.push(newId);
  const swaps = { ...(w.swaps || {}) };
  const planned = swaps[oldId] || oldId;
  delete swaps[oldId];
  if (newId !== planned) swaps[newId] = planned;
  w.swaps = swaps;
  w.supersets = (w.supersets || []).map((g) => g.map((x) => (x === oldId ? newId : x)));
  tidySupersets(w);
  await db.put('workouts', w);
  delete state.drafts[oldId];
  state.swapFor = null;
  state.focusEx = newId;
  closeSheet();
  await render();
  const ex = await exercisesMap();
  toast(`Swapped for today${splitDay(w.splitDay) ? `. Next ${splitDay(w.splitDay).name} day loads ${ex.get(planned)?.name}` : ''}`);
}

// ---------- exercise picker ----------
async function openPicker({ focus = true, swapFor = null } = {}) {
  state.swapFor = swapFor;
  // Open + focus synchronously inside the tap so iOS shows the keyboard, then load data.
  const sheet = openSheet(`
      <div class="row"><h2 class="grow" style="margin:0">${swapFor ? 'Swap for…' : 'Add exercise'}</h2><button class="btn ghost" data-action="close-sheet">Close</button></div>
      <input class="search" id="pick-q" type="search" placeholder="Search or type a new name" autocomplete="off" enterkeyhint="go" style="margin-top:12px">
      <div class="scroll" id="pick-results"></div>`, { tall: true });
  const q = $('#pick-q', sheet);
  if (focus) q.focus();
  const [ex, recent, wo] = await Promise.all([exercisesMap(), recentExerciseIds(8), db.get('workouts', state.activeId)]);
  const inWorkout = new Set(wo?.exerciseOrder || []);
  const results = $('#pick-results', sheet);
  const all = [...ex.values()].sort((a, b) => a.name.localeCompare(b.name));
  const item = (e) => `<button class="list-item" data-action="pick" data-ex="${e.id}">
      <span class="grow"><b>${esc(e.name)}</b></span>${inWorkout.has(e.id) ? '<span class="tag">added</span>' : `<span class="tag">${esc(e.category || 'Other')}</span>`}</button>`;
  const draw = () => {
    const term = q.value.trim().toLowerCase();
    if (!term) {
      const rec = recent.map((id) => ex.get(id)).filter(Boolean);
      const byCat = CATEGORIES.map((c) => [c, all.filter((e) => (e.category || 'Other') === c)]).filter(([, l]) => l.length);
      results.innerHTML =
        (rec.length ? `<h3>Recent</h3><div class="list">${rec.map(item).join('')}</div>` : '') +
        byCat.map(([c, l]) => `<h3>${esc(c)}</h3><div class="list">${l.map(item).join('')}</div>`).join('');
      return;
    }
    const score = (e) => {
      const n = e.name.toLowerCase();
      if (n === term) return 0;
      if (n.startsWith(term)) return 1;
      if (n.split(/[\s-]+/).some((w) => w.startsWith(term))) return 2;
      if (n.includes(term)) return 3;
      // every typed word appears somewhere ("row dumb" → "Dumbbell Row")
      return term.split(/\s+/).every((w) => n.includes(w)) ? 4 : 9;
    };
    const hits = all.map((e) => [score(e), e]).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).map(([, e]) => e);
    const exact = hits.some((e) => e.name.toLowerCase() === term);
    const guess = guessType(q.value);
    const create = exact ? '' : `<div class="create-box">
        <div class="small muted">＋ Create “<b style="color:var(--text)">${esc(q.value.trim())}</b>” as…</div>
        <div class="type-pick">${Object.entries(TYPES).map(([t, label]) =>
          `<button class="btn ${t === guess ? 'primary' : ''}" data-action="create-ex" data-type="${t}">${label}</button>`).join('')}</div>
      </div>`;
    results.innerHTML = hits.length ? `<div class="list" style="margin-top:12px">${hits.map(item).join('')}</div>${create}` : create;
  };
  q.addEventListener('input', draw);
  q.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    ($('#pick-results [data-action="pick"]', sheet) || $('#pick-results [data-action="create-ex"].primary', sheet))?.click();
  });
  draw();
}

async function addToWorkout(exId) {
  const wo = await db.get('workouts', state.activeId);
  if (!wo) return;
  wo.exerciseOrder = wo.exerciseOrder || [];
  if (!wo.exerciseOrder.includes(exId)) wo.exerciseOrder.push(exId);
  await db.put('workouts', wo);
  state.focusEx = exId;
  closeSheet();
  await render();
  $(`.ex-card[data-ex="${exId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---------- edit set ----------
async function openEditSet(setId) {
  const s = await db.get('sets', setId);
  if (!s) return;
  const ex = await db.get('exercises', s.exerciseId);
  openSheet(`
    <h2>${esc(ex?.name || 'Set')}</h2>
    <div class="muted small" style="margin-bottom:12px">Logged ${fmtDay(s.loggedAt)} at ${fmtTime(s.loggedAt)}</div>
    ${(() => {
      const kind = !isTimed(s) ? 'weight' : s.distance || exType(ex) === 'cardio' ? 'cardio' : s.weight > 0 || exType(ex) === 'hold' ? 'hold' : 'time';
      const d = isTimed(s) ? { d: s.duration, dist: dispDist(s), w: s.weight > 0 ? dispW(s) : 0 } : { w: dispW(s), r: s.reps };
      return `<div class="logger" data-scope="edit" data-kind="${kind}" style="border-radius:14px">${fieldsHtml(kind, d)}</div>`;
    })()}
    <button class="btn block toggle-row ${s.warmup ? 'on' : ''}" data-action="toggle-warm" aria-pressed="${!!s.warmup}" style="margin-top:10px">
      <span class="grow" style="text-align:left">Warm-up set</span><span class="switch" aria-hidden="true"></span></button>
    <div class="muted small" style="margin-top:6px">Warm-ups don't count toward PRs, volume, "last time" or weekly sets.</div>
    <div class="stack" style="margin-top:12px">
      <button class="btn primary block" data-action="save-set" data-set="${s.id}">Save</button>
      <button class="btn danger block" data-action="delete-set" data-set="${s.id}">Delete set</button>
      <button class="btn ghost block" data-action="close-sheet">Cancel</button>
    </div>`);
}

async function dropSet(s) {
  await db.del('sets', s.id);
  // keep "order" contiguous for that exercise in that workout
  const rest = (await workoutSets(s.workoutId)).filter((x) => x.exerciseId === s.exerciseId);
  await db.putMany('sets', rest.map((x, i) => ({ ...x, order: i })));
}
async function removeSet(setId) {
  const s = await db.get('sets', setId);
  if (!s) return;
  await dropSet(s);
  buzz(10);
  closeSheet();
  await render();
  toast('Set deleted', { label: 'Undo', fn: async () => { await db.put('sets', s); await render(); } });
}

// ---------- Apple Health (iPhone app) ----------
const healthName = (w) => { const d = splitDay(w.splitDay)?.name; return d && !/day$|body$/i.test(d) ? `${d} day` : d; };
const healthFailed = (err) => { console.warn('health', err); toast('Apple Health didn’t update. Check Settings → Apple Health.'); };
// In the background: logging never waits for Health.
const healthUpdate = (w) => { syncToHealth(w, healthName(w)).catch(healthFailed); };
const healthRemove = (id) => { removeFromHealth(id).catch(healthFailed); };
// ---------- Apple Watch (iPhone app) ----------
const watchFailed = (err) => console.warn('watch', err);
// Heart rate and calories for the recap and the workout's page. The summary can arrive a little after Finish.
function heartTilesHtml(w) {
  const tile = (k, v, u) => `<div class="stat"><div class="k">${k}</div><div class="v">${v} <small>${u}</small></div></div>`;
  let html = '';
  if (w.hr) html = tile('Avg heart rate', w.hr.avg, 'bpm') + tile('Max heart rate', w.hr.max, 'bpm');
  if (w.kcal) html += `<div class="stat" style="grid-column:span 2"><div class="k">Active calories</div><div class="v">${w.kcal} <small>kcal</small></div></div>`;
  if (!html && w.watch?.pending) html = '<div class="stat" style="grid-column:span 2"><div class="k">Heart rate</div><div class="muted small">Waiting for your watch…</div></div>';
  return html;
}
const heartHtml = (w) => `<div class="heart" data-heart="${w.id}">${heartTilesHtml(w)}</div>`;
async function checkWatchSets() {
  try {
    if (!await takeWatchSets(storeWatchSet)) return;
    if (route().name === 'workout') await render();
    else { await viewWorkout(); syncRest(); } // another screen is open: only work out the next set and the rest
  } catch (err) { watchFailed(err); }
}
async function checkWatch() {
  try {
    await checkWatchSets();
    for (const id of await takeWatchSummaries(healthUpdate)) {
      const html = heartTilesHtml(await db.get('workouts', id));
      document.querySelectorAll(`[data-heart="${id}"]`).forEach((el) => { el.innerHTML = html; });
    }
    await giveUpOnWatch(healthUpdate);
  } catch (err) { watchFailed(err); }
}
onWatch('live', (l) => { state.live = { ...l, at: Date.now() }; tickLive(); });
onWatch('summary', checkWatch);
onWatch('set', checkWatchSets);

async function offerPastWorkouts() {
  const n = (await pastForHealth()).length;
  if (!n) return toast('Nothing to add yet');
  const ok = await confirmSheet({ title: `Add ${n} past workout${n === 1 ? '' : 's'} to Health?`, ok: 'Add to Health', cancel: 'Not now',
    body: 'Skip this if you also recorded them with an Apple Watch or another app, or they’ll show up twice.' });
  if (!ok) return;
  toast('Adding to Apple Health…');
  let saved, failed;
  try { ({ saved, failed } = await addPastToHealth(healthName)); } catch (err) { return healthFailed(err); }
  if (!saved) return healthFailed(new Error('none of the past workouts were saved'));
  toast(`Added ${saved} workout${saved === 1 ? '' : 's'} to Apple Health${failed ? `. ${failed} couldn’t be added` : ''}`);
}

// ---------- finishing ----------
async function finishWorkout(id) {
  await checkWatchSets();
  const wo = await db.get('workouts', id);
  if (!wo) return;
  let sets = await workoutSets(id);
  if (!sets.length) {
    const ok = await confirmSheet({ title: 'No sets logged', body: 'Discard this empty workout?', ok: 'Discard workout', danger: true });
    if (!ok) return;
    await deleteWorkout(id);
    endOnWatch(id, { discard: true }).catch(watchFailed);
    if (state.activeId === id) setActive(null);
    return render();
  }
  const exCount = new Set(sets.map((s) => s.exerciseId)).size;
  // An old unfinished workout ends at its last set, not "now".
  const endedAt = isToday(wo.startedAt) ? nowIso() : sets[sets.length - 1].loggedAt;
  const dur = fmtDuration(new Date(endedAt) - new Date(wo.startedAt));
  const ok = await confirmSheet({ title: 'Finish workout?', body: `${exCount} exercises · ${sets.length} sets · ${dur}`, ok: 'Finish workout', cancel: 'Keep going' });
  if (!ok) return;
  // A set can come in from the watch while the question is open.
  const { watchSets } = await db.get('workouts', id);
  if (watchSets) wo.watchSets = watchSets;
  sets = await workoutSets(id);
  wo.endedAt = endedAt;
  await markWatched(wo);
  await db.put('workouts', wo);
  endOnWatch(id).catch(watchFailed);
  if (state.activeId === id) setActive(null);
  state.drafts = {};
  buzz([20, 60, 20]);
  const work = sets.filter((s) => !s.warmup);
  const nWarm = sets.length - work.length;
  const [prs, st, ex] = await Promise.all([workoutPrs(wo, sets), weekStats(), exercisesMap()]);
  const gc = await ghostCompare(wo, sets, ex);
  const sum = summarizeSets(sets, musclesForExercises(ex));
  const dayName = splitDay(wo.splitDay)?.name || (sum.kind === MIXED.other ? '' : sum.kind.name);
  healthUpdate(wo);
  // Two screens: the normal recap, and (when any lift has a ghost) the ghost view. A toggle switches them.
  openSheet(`
    <div class="done-hero">
      <div class="trophy" aria-hidden="true">🏆</div>
      <h2>Workout complete!</h2>
      <div class="muted">Great job. ${dayName ? `${esc(dayName)} ${/day$|body$/i.test(dayName) ? '' : 'day '}done.` : 'Another one done.'}</div>
    </div>
    <div class="recap">
    ${gc ? `<div class="seg recap-seg" role="tablist">
        <button class="on" role="tab" aria-selected="true" data-action="recap-tab" data-t="recap">Recap</button>
        <button role="tab" aria-selected="false" data-action="recap-tab" data-t="ghost">Ghost</button></div>` : ''}
    <div class="recap-pane" data-pane="recap">
      ${gc ? ghostTeaserHtml(gc) : ''}
      <div class="stats">
        <div class="stat"><div class="k">Duration</div><div class="v">${dur}</div></div>
        <div class="stat"><div class="k">Work sets</div><div class="v">${work.length}</div>${nWarm ? `<div class="muted small">+ ${nWarm} warm-up${nWarm === 1 ? '' : 's'}</div>` : ''}</div>
        <div class="stat"><div class="k">Exercises</div><div class="v">${exCount}</div></div>
        <div class="stat"><div class="k">PRs</div><div class="v">${prs.length}</div></div>
        ${totalsHtml(sets)}
        ${heartHtml(wo)}
      </div>
      ${prs.length ? `<h3>New personal records</h3><div class="list">${prs.map((s) => `<div class="list-item"><span class="pr-badge">PR</span>
        <span class="grow"><b>${esc(ex.get(s.exerciseId)?.name || '?')}</b><div class="sub">${esc(fmtSet(s))}</div></span></div>`).join('')}</div>` : ''}
      ${liftsListHtml(sets, ex)}
      <h3>Your week</h3>
      ${goalCardHtml(st)}
      ${ratingHtml(wo)}
    </div>
    ${gc ? `<div class="recap-pane" data-pane="ghost" hidden>
      <p class="muted small" style="margin:12px 0 0">Each lift against the last time you did it.</p>
      ${ghostPaneHtml(gc)}</div>` : ''}
    </div>
    <div class="stack" style="margin-top:20px">
      <button class="btn primary block" data-action="close-sheet">Back to home</button>
      <a class="btn block ghost" href="#/w/${id}" data-action="close-sheet">View details</a>
    </div>`, { tall: true }).classList.add('muscle-sheet');
  await render();
}

// Volume for lifts, total time for timed sets — whichever the workout has.
function totalsHtml(sets) {
  const volume = sets.reduce((a, s) => a + (isTimed(s) || s.warmup ? 0 : dispW(s) * s.reps), 0);
  const secs = sets.reduce((a, s) => a + (isTimed(s) ? s.duration : 0), 0);
  const dist = sets.reduce((a, s) => a + (isTimed(s) ? dispDist(s) : 0), 0);
  const tiles = [];
  if (volume) tiles.push(`<div class="stat"><div class="k">Volume</div><div class="v">${Math.round(volume).toLocaleString()} <small>${unit()}</small></div></div>`);
  if (secs) tiles.push(`<div class="stat"><div class="k">Timed work</div><div class="v">${fmtDur(secs)}${dist ? ` <small>${fmtNum(Math.round(dist * 100) / 100)} ${distUnit()}</small>` : ''}</div></div>`);
  if (tiles.length === 1) tiles[0] = tiles[0].replace('class="stat"', 'class="stat" style="grid-column:span 2"');
  return tiles.join('');
}

// The recap's list of lifts: each exercise's work sets and its volume (or time).
function liftsListHtml(sets, ex) {
  const ids = [...new Set(sets.filter((s) => !s.warmup).map((s) => s.exerciseId))];
  if (!ids.length) return '';
  return `<h3>Exercises</h3><div class="list">${ids.map((id) => {
    const mine = sets.filter((s) => s.exerciseId === id && !s.warmup);
    const vol = mine.reduce((a, s) => a + (isTimed(s) ? 0 : dispW(s) * s.reps), 0);
    const secs = mine.reduce((a, s) => a + (isTimed(s) ? s.duration : 0), 0);
    const right = vol ? `${Math.round(vol).toLocaleString()} <small>${unit()}</small>` : secs ? fmtDur(secs) : '';
    return `<div class="list-item"><span class="grow"><b>${esc(ex.get(id)?.name || 'Unknown exercise')}</b>
      <div class="sub">${mine.length} set${mine.length === 1 ? '' : 's'} · ${esc(fmtSetsCompact(mine))}</div></span>${right ? `<span class="lift-vol">${right}</span>` : ''}</div>`;
  }).join('')}</div>`;
}

// ---------- effort & feeling ratings ----------
const effortCaption = (n) => (n ? `${n}/10 · ${EFFORT_LABELS[n]}` : '1 = very easy · 10 = all-out');
function ratingHtml(w) {
  return `<div class="rating" data-wid="${w.id}">
      <h3>Effort</h3>
      <div class="rate-grid">${Array.from({ length: 10 }, (_, i) => i + 1).map((n) =>
        `<button class="${w.effort === n ? 'on' : ''}" data-action="rate" data-k="effort" data-v="${n}" aria-label="Effort ${n} of 10">${n}</button>`).join('')}</div>
      <div class="rate-caption" data-cap="effort">${effortCaption(w.effort)}</div>
      <h3>How did you feel?</h3>
      <div class="feel-grid">${FEELINGS.map((f, i) =>
        `<button class="${w.feeling === i + 1 ? 'on' : ''}" data-action="rate" data-k="feeling" data-v="${i + 1}"><span class="emo">${f.emoji}</span>${f.label}</button>`).join('')}</div>
    </div>`;
}
function ratingLine(w) {
  const bits = [];
  if (w.effort) bits.push(`Effort ${w.effort}/10`);
  if (w.feeling) bits.push(`${FEELINGS[w.feeling - 1].emoji} ${FEELINGS[w.feeling - 1].label}`);
  return bits.join(' · ');
}

// ======================================================================
// HISTORY
// ======================================================================
async function viewHistory() {
  const mode = histMode();
  return `<h1>History</h1>
    <div class="seg" style="margin-bottom:12px">
      <button class="${mode === 'list' ? 'on' : ''}" data-action="hist-mode" data-m="list">List</button>
      <button class="${mode === 'calendar' ? 'on' : ''}" data-action="hist-mode" data-m="calendar">Calendar</button>
    </div>
    ${mode === 'calendar' ? '<div id="cal"></div>' : `
    <input class="search" id="hist-q" type="search" placeholder="Filter by exercise or activity" value="${esc(state.historyFilter)}" autocomplete="off">
    <div id="hist-list"></div>`}`;
}
afterRender.history = () => {
  if (histMode() === 'calendar') return drawCalendar();
  const q = $('#hist-q');
  q.addEventListener('input', () => { state.historyFilter = q.value; drawHistory(); });
  drawHistory();
};
const histMode = () => (ls.get('historyMode') === 'calendar' ? 'calendar' : 'list');

// ---------- calendar ----------
// Each workout day is labelled by the muscles it trained most. A set counts for every
// muscle its exercise works (same exercise-to-muscle mapping as the Body tab).
const GROUPS = [
  { id: 'push', name: 'Push', color: '#ff8a3d', muscles: ['chest', 'shoulders', 'triceps'] },
  { id: 'pull', name: 'Pull', color: '#3987e5', muscles: ['lats', 'upperback', 'biceps', 'traps', 'forearms', 'lowerback'] },
  { id: 'legs', name: 'Legs', color: '#b07cff', muscles: ['quads', 'hamstrings', 'glutes', 'calves', 'adductors', 'hipflexors'] },
  { id: 'core', name: 'Core', color: '#2ec4b6', muscles: ['abs', 'obliques', 'deepcore'] },
];
const GROUP_OF = Object.fromEntries(GROUPS.flatMap((g) => g.muscles.map((m) => [m, g])));
const MIXED = { upper: { name: 'Upper body', color: '#e5c339' }, full: { name: 'Full body', color: '#d6457a' }, other: { name: 'Workout', color: '#8a94a3' } };
const localDay = (iso) => new Date(iso).toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

// The muscles an exercise works. Your own choice (Edit exercise → Muscles worked) wins; otherwise built-ins
// use the list in muscles.js and your own exercises are matched by name. A secondary muscle counts as half a set.
const SECONDARY_WEIGHT = 0.5;
function defaultMuscles(e) {
  return MUSCLES.filter((m) => (e.builtin ? m.exercises.includes(e.id) : m.match?.test(e.name) && !m.exclude?.test(e.name))).map((m) => m.id);
}
function exerciseMuscles(e) { // { primary: [muscleId], secondary: [muscleId], custom }
  const c = e?.muscles;
  if (c && (c.primary?.length || c.secondary?.length)) {
    const ok = (ids) => (ids || []).filter((id) => musclesById[id]);
    return { primary: ok(c.primary), secondary: ok(c.secondary).filter((id) => !c.primary?.includes(id)), custom: true };
  }
  return { primary: e ? defaultMuscles(e) : [], secondary: [], custom: false };
}
function musclesForExercises(ex) { // exerciseId -> [{ id: muscleId, w: 1 or SECONDARY_WEIGHT }]
  const idx = new Map();
  for (const e of ex.values()) {
    const { primary, secondary } = exerciseMuscles(e);
    const list = [...primary.map((id) => ({ id, w: 1 })), ...secondary.map((id) => ({ id, w: SECONDARY_WEIGHT }))];
    if (list.length) idx.set(e.id, list);
  }
  return idx;
}

// Summarise a list of sets: muscle scores, the day's label and its colour.
function summarizeSets(sets, idx) {
  const score = new Map();
  for (const s of sets) {
    if (s.warmup) continue;
    const ms = idx.get(s.exerciseId);
    if (!ms?.length) continue;
    ms.forEach(({ id, w }) => score.set(id, (score.get(id) || 0) + w));
  }
  const total = [...score.values()].reduce((a, b) => a + b, 0);
  const muscles = [...score].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, name: musclesById[id].name, n, share: n / total }));
  if (!total) return { muscles, total, kind: MIXED.other, top: null };
  const byGroup = new Map();
  muscles.forEach((m) => { const g = GROUP_OF[m.id]; byGroup.set(g, (byGroup.get(g) || 0) + m.n); });
  const [[topGroup, topN]] = [...byGroup].sort((a, b) => b[1] - a[1]);
  let kind = topGroup;
  if (topN / total < 0.6) {
    const upper = (byGroup.get(GROUPS[0]) || 0) + (byGroup.get(GROUPS[1]) || 0);
    kind = upper / total >= 0.75 ? MIXED.upper : MIXED.full;
  }
  return { muscles, total, kind, top: muscles[0] };
}

async function calendarData() {
  const [workouts, ex, sets] = await Promise.all([allWorkouts(), exercisesMap(), db.all('sets')]);
  const idx = musclesForExercises(ex);
  const wDay = new Map(workouts.map((w) => [w.id, localDay(w.startedAt)]));
  const days = new Map(); // YYYY-MM-DD -> { workouts: [], sets: [] }
  const day = (k) => { if (!days.has(k)) days.set(k, { workouts: [], sets: [] }); return days.get(k); };
  workouts.forEach((w) => day(wDay.get(w.id)).workouts.push(w));
  sets.forEach((s) => { const k = wDay.get(s.workoutId); if (k) day(k).sets.push(s); });
  return { days, idx, ex };
}

// What a calendar day shows: its split day if a workout was tagged with one,
// otherwise the workout type worked out from the muscles it hit.
function dayLook(info, sum) {
  const acts = info.workouts.filter(isActivity);
  if (acts.length && acts.length === info.workouts.length) {
    return { name: acts.map((a) => a.activity).join(' + '), emoji: activityEmoji(acts[0].activity), color: ACTIVITY_COLOR, activity: true, acts };
  }
  const look = liftLook(info, sum);
  return acts.length ? { ...look, acts } : look;
}
function liftLook(info, sum) {
  const tagged = info.workouts.map((w) => splitDay(w.splitDay)).find(Boolean) || inferSplitDay(sum);
  return tagged ? { name: tagged.name, color: splitColor(tagged.id), split: tagged } : { name: sum.kind.name, color: sum.kind.color };
}

async function drawCalendar() {
  const now = new Date();
  const thisMonth = now.toLocaleDateString('en-CA').slice(0, 7);
  const ym = state.calMonth || thisMonth;
  const [y, mo] = ym.split('-').map(Number);
  const [{ days, idx }, h] = await Promise.all([calendarData(), splitHistory()]);
  const plan = planAhead(h);
  const lastPlanned = [...plan.keys()].pop();
  const maxMonth = lastPlanned && lastPlanned.slice(0, 7) > thisMonth ? lastPlanned.slice(0, 7) : thisMonth;
  const first = new Date(y, mo - 1, 1);
  const nDays = new Date(y, mo, 0).getDate();
  const today = localDay(now.toISOString());
  const monthName = first.toLocaleDateString(undefined, { month: 'long' });
  const weekdays = [...Array(7)].map((_, i) => new Date(2024, 0, 7 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));

  let cells = '';
  for (let i = 0; i < first.getDay(); i++) cells += '<div class="cal-cell empty"></div>';
  const monthSets = [];
  const used = new Map();
  let nWorkoutDays = 0, nPlanned = 0, nActDays = 0;
  for (let d = 1; d <= nDays; d++) {
    const key = `${ym}-${String(d).padStart(2, '0')}`;
    const info = days.get(key);
    const cls = `cal-cell${key === today ? ' today' : ''}`;
    if (info) {
      monthSets.push(...info.sets);
      const sum = summarizeSets(info.sets, idx);
      const look = dayLook(info, sum);
      if (look.activity) nActDays++; else nWorkoutDays++;
      used.set(look.activity ? 'Activity' : look.name, look.color);
      const mostly = sum.top ? `, mostly ${sum.muscles.slice(0, 2).map((m) => m.name).join(' and ')}` : '';
      const also = look.acts && !look.activity ? `, plus ${look.acts.map((a) => a.activity).join(', ')}` : '';
      const tag = look.name.replace(' body', '');
      cells += `<button class="${cls} done" style="--c:${look.color}" data-action="cal-day" data-d="${key}"
          aria-label="${esc(monthName)} ${d}: ${esc(look.name)}${esc(mostly)}${esc(also)}">
          ${look.acts ? `<span class="cal-plus" aria-hidden="true">${activityEmoji(look.acts[0].activity)}</span>` : ''}
          <span class="cal-num">${d}</span><span class="cal-tag">${esc(tag)}</span></button>`;
    } else if (plan.has(key)) {
      nPlanned++;
      const p = plan.get(key);
      used.set(p.name, splitColor(p.id));
      cells += `<button class="${cls} plan" style="--c:${splitColor(p.id)}" data-action="cal-plan" data-d="${key}"
          aria-label="${esc(monthName)} ${d}: planned ${esc(p.name)}">
          <span class="cal-num">${d}</span><span class="cal-tag">${esc(p.name)}</span></button>`;
    } else if (key <= today) {
      cells += `<button class="${cls} open-day" data-action="cal-empty" data-d="${key}" aria-label="${esc(monthName)} ${d}: nothing logged. Log an activity">
          <span class="cal-num">${d}</span></button>`;
    } else cells += `<div class="${cls}"><span class="cal-num">${d}</span></div>`;
  }

  const month = summarizeSets(monthSets, idx);
  const legend = [...used].map(([n, c]) => `<span class="cal-key"><i style="background:${c}"></i>${esc(n)}</span>`).join('');

  $('#cal').innerHTML = `
    <div class="row cal-head">
      <button class="btn ghost" data-action="cal-move" data-step="-1" aria-label="Previous month">‹</button>
      <div class="grow cal-title">${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</div>
      <button class="btn ghost" data-action="cal-move" data-step="1" aria-label="Next month" ${ym >= maxMonth ? 'disabled' : ''}>›</button>
    </div>
    <div class="cal-grid">${weekdays.map((w) => `<div class="cal-wd">${w}</div>`).join('')}${cells}</div>
    ${legend ? `<div class="cal-legend">${legend}${nPlanned ? '<span class="cal-key"><i class="dash"></i>Planned</span>' : ''}</div>` : ''}
    <div class="card" style="margin-top:12px">
      ${nWorkoutDays || nActDays
        ? `<div class="card-title">${[nWorkoutDays ? `${nWorkoutDays} lifting day${nWorkoutDays === 1 ? '' : 's'}` : '', nActDays ? `${nActDays} activity day${nActDays === 1 ? '' : 's'}` : '', nPlanned ? `${nPlanned} planned` : ''].filter(Boolean).join(' · ')}</div>
           ${month.muscles.length ? `<div class="muted small">Most trained: ${month.muscles.slice(0, 3).map((m) => esc(m.name)).join(', ')}</div>
           ${muscleBars(month.muscles.slice(0, 6))}` : ''}`
        : nPlanned ? `<div class="card-title">${nPlanned} day${nPlanned === 1 ? '' : 's'} planned</div>
           <div class="muted small">Dates move if you miss a day: your next workout is always the next day in your split.</div>`
        : `<div class="muted">No workouts this month.</div>${split() ? '' : '<button class="btn block" data-action="split-edit" style="margin-top:10px">Set up your split to plan ahead</button>'}`}
    </div>
    <button class="btn block" data-action="act-new" style="margin-top:12px">＋ Log other activity</button>
    <p class="muted small" style="text-align:center">Tap any past day to log pickleball, sprints and other non-gym days.</p>
    ${ym !== thisMonth ? '<button class="btn block" data-action="cal-move" data-step="0" style="margin-top:12px">Back to this month</button>' : ''}`;
}

function muscleBars(muscles) {
  const max = muscles[0]?.n || 1;
  return `<div class="cal-bars">${muscles.map((m) => `
    <div class="cal-bar"><span>${esc(m.name)}</span>
      <div class="cal-track"><i style="width:${Math.round((m.n / max) * 100)}%;background:${GROUP_OF[m.id].color}"></i></div>
      <b>${fmtNum(m.n)}</b></div>`).join('')}</div>`;
}

async function openCalendarDay(key) {
  const { days, idx, ex } = await calendarData();
  const info = days.get(key);
  if (!info) return;
  const sum = summarizeSets(info.sets, idx);
  const look = dayLook(info, sum);
  const date = new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const cards = info.workouts.map((w) => {
    if (isActivity(w)) return activityCardHtml(w, true);
    const ws = info.sets.filter((s) => s.workoutId === w.id);
    const names = [...new Set(ws.map((s) => ex.get(s.exerciseId)?.name).filter(Boolean))];
    return `<a class="card" href="#/w/${w.id}" data-action="close-sheet">
      <div class="card-title">${fmtTime(w.startedAt)}${w.endedAt ? ` – ${fmtTime(w.endedAt)}` : ''}</div>
      <div class="muted small">${ws.length} set${ws.length === 1 ? '' : 's'} · ${names.map(esc).join(', ') || 'No sets'}</div></a>`;
  }).join('');
  openSheet(`
    <div class="row"><h2 class="grow" style="margin:0">${esc(date)}</h2><button class="btn ghost" data-action="close-sheet">Close</button></div>
    <div style="margin-top:6px"><span class="pill" style="background:${look.color}">${esc(look.activity ? `${look.emoji} ${look.name}` : look.split ? `${look.name} day` : look.name)}</span>
      ${sum.muscles.length ? `<span class="muted small">&nbsp;mostly ${sum.muscles.slice(0, 3).map((m) => esc(m.name)).join(', ')}</span>` : ''}</div>
    ${sum.muscles.length ? `<h3>Sets per muscle</h3>${muscleBars(sum.muscles)}` : look.activity ? '' : '<p class="muted small">None of these exercises map to a muscle group yet.</p>'}
    <h3>${look.activity ? 'Activity' : look.acts ? 'Workouts and activities' : 'Workouts'}</h3>${cards}
    <button class="btn block" data-action="act-new" data-d="${key}" style="margin-top:12px">＋ Log another activity</button>`, { tall: true });
}

// ======================================================================
// OTHER ACTIVITIES (pickleball, sprints, runs…)
// ======================================================================
// Stored in the workouts store with kind: 'activity' and no sets:
// { id, kind, activity, startedAt, endedAt, durationMin, intensity (1–3), notes }.
// They fill the day on the calendar and count toward the weekly goal, but don't move the split.
const ACTIVITY_COLOR = '#8cbf26';
const ACTIVITY_PRESETS = [
  ['Pickleball', '🏓'], ['Sprints', '⚡'], ['Run', '🏃'], ['Walk', '🚶'], ['Bike', '🚴'], ['Swim', '🏊'],
  ['Basketball', '🏀'], ['Soccer', '⚽'], ['Tennis', '🎾'], ['Golf', '⛳'], ['Hike', '🥾'], ['Yoga', '🧘'],
];
const INTENSITY = ['', 'Easy', 'Moderate', 'Hard'];
const isActivity = (w) => w?.kind === 'activity';
const activityEmoji = (name) => ACTIVITY_PRESETS.find(([n]) => n.toLowerCase() === String(name).toLowerCase())?.[1] || '🏅';
const activityLabel = (w) => `${activityEmoji(w.activity)} ${w.activity}`;
const activityMeta = (w) => [w.durationMin ? fmtDuration(w.durationMin * 60000) : '', INTENSITY[w.intensity] || ''].filter(Boolean).join(' · ');

async function openActivitySheet({ id = null, date = null } = {}) {
  const w = id ? await db.get('workouts', id) : null;
  // Names used before that aren't presets, newest first, so your own activities are one tap away.
  const mine = [...new Set((await allWorkouts()).filter(isActivity).map((x) => x.activity))]
    .filter((n) => !ACTIVITY_PRESETS.some(([p]) => p.toLowerCase() === n.toLowerCase())).slice(0, 6);
  const picked = w?.activity || '';
  const chip = (name) => `<button class="chip ${name.toLowerCase() === picked.toLowerCase() ? 'on' : ''}" data-action="act-pick" data-n="${esc(name)}">${activityEmoji(name)} ${esc(name)}</button>`;
  const day = w ? new Date(w.startedAt).toLocaleDateString('en-CA') : date || todayKey();
  openSheet(`
    <div class="row"><h2 class="grow" style="margin:0">${w ? 'Edit activity' : 'Log an activity'}</h2><button class="btn ghost" data-action="close-sheet">Cancel</button></div>
    <p class="muted small">For days you train outside the gym. It shows on your calendar and counts toward your weekly goal, without changing your split.</p>
    <div class="act-chips">${[...mine, ...ACTIVITY_PRESETS.map(([n]) => n)].map(chip).join('')}</div>
    <input class="text" id="act-name" placeholder="Or type one: Climbing, Boxing…" value="${esc(picked)}" maxlength="30" autocomplete="off" style="margin-top:10px">
    <div class="act-grid">
      <label><span>Date</span><input class="text" type="date" id="act-date" value="${day}" max="${todayKey()}"></label>
      <label><span>Minutes</span><input class="text" id="act-min" inputmode="numeric" placeholder="optional" value="${w?.durationMin || ''}"></label>
    </div>
    <h3>How hard?</h3>
    <div class="seg" id="act-int">${[1, 2, 3].map((n) => `<button class="${w?.intensity === n ? 'on' : ''}" data-action="act-int" data-v="${n}">${INTENSITY[n]}</button>`).join('')}</div>
    <textarea class="notes" id="act-notes" placeholder="Notes (optional)" style="margin-top:12px;min-height:64px">${esc(w?.notes || '')}</textarea>
    <div class="stack" style="margin-top:14px">
      <button class="btn primary block" data-action="act-save" data-id="${w?.id || ''}">${w ? 'Save' : 'Log activity'}</button>
      ${w ? `<button class="btn danger block" data-action="act-delete" data-id="${w.id}">Delete activity</button>` : ''}
    </div>`, { tall: true }).classList.add('muscle-sheet');
}

function activityCardHtml(w, inSheet = false) {
  const meta = activityMeta(w);
  return `<button class="card act-card" data-action="act-edit" data-id="${w.id}" style="width:100%;text-align:left">
      <div class="row"><span class="act-emoji" aria-hidden="true">${activityEmoji(w.activity)}</span>
        <div class="grow"><div class="card-title">${esc(w.activity)}</div>
          <div class="muted small">${inSheet ? '' : `${fmtTime(w.startedAt)} · `}${meta || 'Activity'}</div></div>
        <span class="pill act-pill">Activity</span></div>
      ${w.notes ? `<div class="small" style="margin-top:6px;color:var(--text-2)">${esc(w.notes)}</div>` : ''}
    </button>`;
}

async function saveActivity(id) {
  const name = $('#act-name').value.trim().replace(/\s+/g, ' ');
  if (!name) return toast('Pick or type an activity');
  const mins = Math.max(0, Math.round(parseNum($('#act-min').value || '0')));
  const intensity = Number($('#act-int .on')?.dataset.v) || null;
  const prev = id ? await db.get('workouts', id) : null;
  const startedAt = dateInputToIso($('#act-date').value, prev?.startedAt);
  const w = {
    ...(prev || { id: uid(), exerciseOrder: [] }),
    kind: 'activity', activity: name[0].toUpperCase() + name.slice(1), startedAt,
    endedAt: new Date(+new Date(startedAt) + mins * 60000).toISOString(),
    durationMin: mins || null, intensity, notes: $('#act-notes').value.trim(),
  };
  await db.put('workouts', w);
  closeSheet(); buzz(15);
  toast(`${activityLabel(w)} logged`);
  healthUpdate(w);
  render();
}

// ======================================================================
// SPLIT (training plan)
// ======================================================================
// settings.split = { days: [{ id, name }], trainDays: [0–6, 0 = Sunday], skipTo?: { dayId, at } }
// A workout started from the plan stores its day id in workout.splitDay. "Up next" is the
// day after the most recent tagged workout, so a missed day never skips a muscle group;
// trainDays are only used to project dates onto the calendar.
const SPLIT_COLORS = ['#e8705a', '#3987e5', '#a46ee8', '#26a69a', '#e0a030', '#d6457a', '#5a9e4b', '#8d6e63'];
const DEFAULT_SPLIT = ['Chest', 'Legs', 'Arms', 'Back', 'Shoulders'];
const split = () => (settings.split?.days?.length ? settings.split : null);
const splitDay = (id) => (id ? split()?.days.find((d) => d.id === id) : null);
function splitColor(id) {
  const i = split()?.days.findIndex((d) => d.id === id) ?? -1;
  return i >= 0 ? SPLIT_COLORS[i % SPLIT_COLORS.length] : MIXED.other.color;
}

// Words in a split day's name -> the muscles that day is for. Used to match workouts that
// weren't started from the plan (e.g. logged before the split was set up) to a split day.
const G = Object.fromEntries(GROUPS.map((g) => [g.id, g.muscles]));
const NAME_MUSCLES = [
  [/chest|pec/i, ['chest']], [/\blegs?\b|lower/i, G.legs], [/quad/i, ['quads']], [/ham/i, ['hamstrings']],
  [/glute|booty/i, ['glutes']], [/calf|calves/i, ['calves']], [/\barms?\b/i, ['biceps', 'triceps', 'forearms']],
  [/bicep|bis\b/i, ['biceps']], [/tricep|tris\b/i, ['triceps']], [/back|\blats?\b/i, ['lats', 'upperback', 'traps', 'lowerback']],
  [/shoulder|delt/i, ['shoulders', 'traps']], [/push/i, G.push], [/pull/i, G.pull], [/core|\babs?\b/i, G.core],
  [/upper/i, [...G.push, ...G.pull]], [/full/i, MUSCLES.map((m) => m.id)],
];
function splitTargets(name) {
  const t = new Set();
  NAME_MUSCLES.forEach(([re, ms]) => { if (re.test(name)) ms.forEach((m) => t.add(m)); });
  return t;
}
// The split day whose muscles got the biggest share of this workout's sets (at least 40%).
function inferSplitDay(sum) {
  const sp = split();
  if (!sp || !sum.total) return null;
  const all = sum.muscles.reduce((a, m) => a + m.n, 0);
  let best = null, bestShare = 0.4;
  for (const d of sp.days) {
    const t = splitTargets(d.name);
    const share = sum.muscles.reduce((a, m) => a + (t.has(m.id) ? m.n : 0), 0) / all;
    if (share > bestShare) { best = d; bestShare = share; }
  }
  return best;
}

// Every workout (newest first) and the split day each one counts as: its tag, else the best match.
async function splitHistory() {
  const [all, ex, sets] = await Promise.all([allWorkouts(), exercisesMap(), db.all('sets')]);
  const workouts = all.filter((w) => w.kind !== 'activity'); // pickleball etc. never move the split
  const eff = new Map();
  if (split()) {
    const idx = musclesForExercises(ex);
    const byW = new Map();
    sets.forEach((s) => { if (!byW.has(s.workoutId)) byW.set(s.workoutId, []); byW.get(s.workoutId).push(s); });
    for (const w of workouts) {
      const d = splitDay(w.splitDay) || inferSplitDay(summarizeSets(byW.get(w.id) || [], idx));
      if (d) eff.set(w.id, d.id);
    }
  }
  return { workouts, eff, all };
}

function nextSplitDay(h) {
  const sp = split();
  if (!sp) return null;
  const last = h.workouts.find((w) => h.eff.has(w.id));
  let i = last ? (sp.days.findIndex((d) => d.id === h.eff.get(last.id)) + 1) % sp.days.length : 0;
  if (sp.skipTo && (!last || sp.skipTo.at > last.startedAt)) {
    const j = sp.days.findIndex((d) => d.id === sp.skipTo.dayId);
    if (j >= 0) i = j;
  }
  return sp.days[i];
}

// Planned split day for each upcoming training date: YYYY-MM-DD -> day.
function planAhead(h, nDays = 92) {
  const plan = new Map();
  const sp = split();
  if (!sp?.trainDays?.length) return plan;
  let i = sp.days.indexOf(nextSplitDay(h));
  const d = new Date(); d.setHours(12, 0, 0, 0);
  if ((h.all || h.workouts).some((w) => isToday(w.startedAt))) d.setDate(d.getDate() + 1); // today is already done (lift or activity)
  for (let n = 0; n < nDays; n++, d.setDate(d.getDate() + 1)) {
    if (!sp.trainDays.includes(d.getDay())) continue;
    plan.set(localDay(d.toISOString()), sp.days[i]);
    i = (i + 1) % sp.days.length;
  }
  return plan;
}

// The exercises of a past workout, in the order they were done. asPlanned: undo that day's swaps.
async function workoutExercises(w, ex, { asPlanned = false } = {}) {
  const order = [...(w.exerciseOrder || [])];
  (await workoutSets(w.id)).forEach((s) => { if (!order.includes(s.exerciseId)) order.push(s.exerciseId); });
  const ids = asPlanned ? order.map((id) => w.swaps?.[id] || id) : order;
  return [...new Set(ids)].filter((id) => ex.has(id));
}
const lastOfDay = (h, dayId) => h.workouts.find((w) => h.eff.get(w.id) === dayId);

async function startWorkout(dayId) {
  closeSheet();
  const w = { id: uid(), startedAt: nowIso(), endedAt: null, notes: '', exerciseOrder: [] };
  if (splitDay(dayId)) {
    w.splitDay = dayId;
    const prev = lastOfDay(await splitHistory(), dayId);
    if (prev) {
      w.exerciseOrder = await workoutExercises(prev, await exercisesMap(), { asPlanned: true });
      w.supersets = (prev.supersets || []).map((g) => g.map((id) => prev.swaps?.[id] || id));
      tidySupersets(w);
    }
  }
  await db.put('workouts', w);
  setActive(w.id);
  state.focusEx = w.exerciseOrder[0] || null; state.drafts = {};
  buzz(15);
  if (location.hash !== '#/workout' && route().name !== 'workout') location.hash = '#/workout';
  await render();
  // After an await the keyboard can't be summoned on iOS anyway; Recent is right there to tap.
  if (!w.exerciseOrder.length) openPicker({ focus: !matchMedia('(pointer: coarse)').matches });
}

const WEEKDAYS = [...Array(7)].map((_, i) => new Date(2024, 0, 7 + i)); // Sun..Sat
function fmtTrainDays(days) {
  const s = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); // Monday first
  if (s.join() === '1,2,3,4,5') return 'Mon–Fri';
  if (s.length === 7) return 'Every day';
  return s.map((d) => WEEKDAYS[d].toLocaleDateString(undefined, { weekday: 'short' })).join(', ') || 'No days picked';
}

function openSplitSheet() {
  const sp = split();
  state.splitDraft = {
    days: sp ? sp.days.map((d) => ({ ...d })) : DEFAULT_SPLIT.map((name) => ({ id: uid(), name })),
    trainDays: sp ? [...(sp.trainDays || [])] : [1, 2, 3, 4, 5],
  };
  openSheet(`
    <div class="row"><h2 class="grow" style="margin:0">Your split</h2><button class="btn ghost" data-action="close-sheet">Cancel</button></div>
    <p class="muted small">Days run in this order and repeat. Your next workout is always the next day in the list, so a missed day never skips a muscle group.</p>
    <div id="split-ed"></div>`, { tall: true });
  drawSplitEditor();
}
function readSplitInputs() {
  document.querySelectorAll('#split-ed [data-split-name]').forEach((inp) => {
    const d = state.splitDraft.days.find((x) => x.id === inp.dataset.splitName);
    if (d) d.name = inp.value;
  });
}
function drawSplitEditor() {
  const { days, trainDays } = state.splitDraft;
  $('#split-ed').innerHTML = `
    <div class="list">${days.map((d, i) => `
      <div class="list-item split-row">
        <i class="split-dot" style="background:${SPLIT_COLORS[i % SPLIT_COLORS.length]}"></i>
        <input class="text grow" data-split-name="${d.id}" value="${esc(d.name)}" placeholder="Day ${i + 1}" aria-label="Day ${i + 1} name" maxlength="24">
        <button class="icon-btn" data-action="split-up" data-id="${d.id}" aria-label="Move up" ${i ? '' : 'disabled'}>↑</button>
        <button class="icon-btn" data-action="split-del" data-id="${d.id}" aria-label="Remove ${esc(d.name)}">✕</button>
      </div>`).join('')}</div>
    <button class="btn block" data-action="split-add" style="margin-top:10px" ${days.length >= 8 ? 'disabled' : ''}>＋ Add day</button>
    <h3>Days you usually train</h3>
    <div class="wd-pick">${[1, 2, 3, 4, 5, 6, 0].map((wd) => `<button class="${trainDays.includes(wd) ? 'on' : ''}" data-action="split-wd" data-wd="${wd}"
        aria-pressed="${trainDays.includes(wd)}" aria-label="${WEEKDAYS[wd].toLocaleDateString(undefined, { weekday: 'long' })}">${WEEKDAYS[wd].toLocaleDateString(undefined, { weekday: 'narrow' })}</button>`).join('')}</div>
    <p class="muted small">Used to show planned days on the calendar. Training on another day is fine.</p>
    <div class="stack" style="margin-top:16px">
      <button class="btn primary block" data-action="split-save">Save split</button>
      ${split() ? '<button class="btn danger block" data-action="split-clear">Turn off split</button>' : ''}
    </div>`;
}

// Home: "Up next" card plus this week's days.
async function splitHomeHtml() {
  const [ex, h] = await Promise.all([exercisesMap(), splitHistory()]);
  const next = nextSplitDay(h);
  const prev = lastOfDay(h, next.id);
  const names = prev ? (await workoutExercises(prev, ex, { asPlanned: true })).map((id) => ex.get(id).name) : [];
  const others = split().days.filter((d) => d.id !== next.id);
  return `<div class="card up-next" style="--c:${splitColor(next.id)}">
      <div class="row"><span class="pill soft">Up next</span><span class="grow"></span>
        <button class="linkish muted small" data-action="split-skip">Skip ›</button></div>
      <div class="up-name">${esc(next.name)} day</div>
      <div class="muted small">${prev ? `Last time ${fmtDay(prev.startedAt)} · ${names.length} exercise${names.length === 1 ? '' : 's'}` : 'First one: pick exercises as you go and they load next time.'}</div>
      ${names.length ? `<div class="small up-ex">${names.map(esc).join(' · ')}</div>` : ''}
      <button class="btn primary xl block" data-action="start" data-day="${next.id}" style="margin-top:14px">▶ Start ${esc(next.name)} day</button>
      <button class="btn block" data-action="act-new" style="margin-top:8px">＋ Log other activity</button>
    </div>
    <div class="chips-row">${others.map((d) => `<button class="chip" data-action="start" data-day="${d.id}"><i class="split-dot" style="background:${splitColor(d.id)}"></i>${esc(d.name)}</button>`).join('')}
      <button class="chip" data-action="start">Empty workout</button></div>`;
}

async function weekHtml() {
  const plan = planAhead(await splitHistory());
  const { days, idx } = await calendarData();
  const start = new Date(); start.setHours(12, 0, 0, 0); start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // Monday
  const todayKey = localDay(new Date().toISOString());
  let rows = '';
  for (let i = 0; i < 7; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const key = localDay(d.toISOString());
    const info = days.get(key);
    const label = d.toLocaleDateString(undefined, { weekday: 'long' });
    let name, color, right = '', sub = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), action;
    if (info) {
      const look = dayLook(info, summarizeSets(info.sets, idx));
      ({ name, color } = look);
      const nw = info.sets.filter((s) => !s.warmup).length;
      if (look.activity) { name = `${look.emoji} ${look.name}`; const m = activityMeta(look.acts[0]); if (m) sub += ` · ${m}`; }
      else {
        sub += ` · ${nw} set${nw === 1 ? '' : 's'}`;
        if (look.acts) sub += ` · + ${look.acts.map((a) => a.activity).join(', ')}`;
      }
      const open = info.workouts.some((w) => !w.endedAt);
      right = open ? '<span class="pill soft">In progress</span>' : '<span class="check" aria-label="Done">✓</span>';
      action = `data-action="cal-day" data-d="${key}"`;
    } else if (plan.has(key)) {
      const p = plan.get(key);
      name = p.name; color = splitColor(p.id);
      right = key === todayKey ? '<span class="pill">Today</span>' : key < todayKey ? '<span class="muted small">Missed</span>' : '';
      action = `data-action="cal-plan" data-d="${key}"`;
    } else if (key <= todayKey) {
      name = key < todayKey ? 'No workout' : 'Rest'; color = 'var(--line)';
      right = '<span class="log-act">＋ Activity</span>';
      action = `data-action="act-new" data-d="${key}"`;
    } else {
      name = 'Rest'; color = 'var(--line)';
    }
    rows += `<${action ? 'button' : 'div'} class="list-item week-row${key === todayKey ? ' is-today' : ''}" ${action || ''}>
        <i class="week-dot" style="background:${color}"></i>
        <div class="grow"><div class="week-name">${esc(name)}</div><div class="sub">${esc(label)} · ${esc(sub)}</div></div>${right}
      </${action ? 'button' : 'div'}>`;
  }
  const st = await weekStats();
  return `<div class="sec-head"><h3>This week <span class="week-goal">${st.thisWeek} of ${st.goal} days</span></h3>
      <a href="#/history" data-action="hist-cal">Calendar</a></div><div class="list">${rows}</div>`;
}

async function openPlannedDay(key) {
  const h = await splitHistory();
  const p = planAhead(h).get(key);
  if (!p) return;
  const ex = await exercisesMap();
  const prev = lastOfDay(h, p.id);
  let body = '<p class="muted small">You haven\'t done this day yet. Exercises you log will load here next time.</p>';
  if (prev) {
    const sets = await workoutSets(prev.id);
    const ids = await workoutExercises(prev, ex);
    body = `<h3>Last ${esc(p.name)} day · ${esc(fmtDay(prev.startedAt))}</h3><div class="list">${ids.map((id) => {
      const mine = sets.filter((s) => s.exerciseId === id && !s.warmup);
      return `<div class="list-item"><div class="grow"><div>${esc(ex.get(id).name)}</div>
        <div class="sub">${mine.length ? esc(fmtSetsCompact(mine)) : 'No sets logged'}</div></div></div>`;
    }).join('')}</div>`;
  }
  const isTodayKey = key === localDay(new Date().toISOString());
  const date = new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  openSheet(`
    <div class="row"><h2 class="grow" style="margin:0">${esc(date)}</h2><button class="btn ghost" data-action="close-sheet">Close</button></div>
    <div style="margin-top:6px"><span class="pill" style="background:${splitColor(p.id)}">Planned · ${esc(p.name)}</span></div>
    ${body}
    ${isTodayKey ? `<button class="btn primary block" data-action="start" data-day="${p.id}" style="margin-top:16px">▶ Start ${esc(p.name)} day</button>` : '<p class="muted small" style="margin-top:14px">If you miss a day, the plan shifts so nothing is skipped.</p>'}`);
}
// One card per month; each workout is a row with its day's colour, type, time and lifts.
async function drawHistory() {
  const [workouts, ex, sets] = await Promise.all([allWorkouts(), exercisesMap(), db.all('sets')]);
  const idx = musclesForExercises(ex);
  const byW = new Map();
  sets.forEach((s) => { if (!byW.has(s.workoutId)) byW.set(s.workoutId, []); byW.get(s.workoutId).push(s); });
  const term = state.historyFilter.trim().toLowerCase();
  const months = []; // [{ key, label, rows: [] }]
  const rowsFor = (iso) => {
    const d = new Date(iso), key = `${d.getFullYear()}-${d.getMonth()}`;
    if (months.at(-1)?.key !== key) months.push({ key, label: d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }), rows: [] });
    return months.at(-1).rows;
  };
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const row = (tag, attrs, color, title, label, meta, extra) => `<${tag} class="hist-row" ${attrs}>
      <i class="hist-dot" style="background:${color}"></i>
      <span class="hist-body"><span class="hist-top"><b>${title}</b>${label}</span>
        <span class="hist-meta">${meta}</span>${extra}</span></${tag}>`;
  for (const w of workouts) {
    if (isActivity(w)) {
      if (term && !w.activity.toLowerCase().includes(term)) continue;
      const meta = activityMeta(w);
      rowsFor(w.startedAt).push(row('button', `data-action="act-edit" data-id="${w.id}"`, ACTIVITY_COLOR, day(w.startedAt),
        `<span class="hist-kind" style="color:${ACTIVITY_COLOR}">${activityEmoji(w.activity)} ${esc(w.activity)}</span>`,
        `${fmtTime(w.startedAt)}${meta ? ` · ${meta}` : ''}`, w.notes ? `<span class="hist-lifts">${esc(w.notes)}</span>` : ''));
      continue;
    }
    const ws = (byW.get(w.id) || []).sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
    const names = [];
    ws.forEach((s) => { const n = ex.get(s.exerciseId)?.name; if (n && !names.includes(n)) names.push(n); });
    if (term && !names.some((n) => n.toLowerCase().includes(term))) continue;
    const sum = summarizeSets(ws, idx);
    const kind = splitDay(w.splitDay)?.name || (sum.kind === MIXED.other ? '' : sum.kind.name);
    const dur = w.endedAt ? fmtDuration(new Date(w.endedAt) - new Date(w.startedAt)) : 'in progress';
    const shownNames = term ? names.map((n) => (n.toLowerCase().includes(term) ? `<b>${esc(n)}</b>` : esc(n))) : names.map(esc);
    const rating = ratingLine(w);
    rowsFor(w.startedAt).push(row('a', `href="#/w/${w.id}"`, sum.kind.color, day(w.startedAt),
      w.endedAt ? (kind ? `<span class="hist-kind" style="color:${sum.kind.color}">${esc(kind)}</span>` : '') : '<span class="pill">Open</span>',
      `${fmtTime(w.startedAt)} · ${dur} · ${ws.length} set${ws.length === 1 ? '' : 's'}${rating ? ` · ${rating}` : ''}`,
      `<span class="hist-lifts">${shownNames.join(', ') || 'No sets'}</span>`));
  }
  $('#hist-list').innerHTML = months.length
    ? months.map((m) => `<h3>${m.label}</h3><div class="hist-group">${m.rows.join('')}</div>`).join('')
    : `<div class="empty">${term ? 'No workouts with that exercise.' : 'No workouts yet. Start one from the Workout tab.'}</div>`;
}

async function viewWorkoutDetail(id) {
  const w = await db.get('workouts', id);
  if (!w) return `<p class="empty">Workout not found.</p><a class="btn block" href="#/history">Back to history</a>`;
  if (isActivity(w)) {
    return `<button class="btn ghost" data-action="back" data-fallback="#/history" style="margin-left:-12px">‹ History</button>
      <h1>${new Date(w.startedAt).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h1>${activityCardHtml(w)}`;
  }
  const [sets, ex] = await Promise.all([workoutSets(id), exercisesMap()]);
  const groups = [];
  sets.forEach((s) => {
    let g = groups.find((x) => x.exId === s.exerciseId);
    if (!g) groups.push((g = { exId: s.exerciseId, sets: [] }));
    g.sets.push(s);
  });
  const dur = w.endedAt ? fmtDuration(new Date(w.endedAt) - new Date(w.startedAt)) : '—';
  const gc = w.endedAt ? await ghostCompare(w, sets, ex) : null;
  return `<button class="btn ghost" data-action="back" data-fallback="#/history" style="margin-left:-12px">‹ History</button>
    <h1>${new Date(w.startedAt).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h1>
    <div class="muted">${fmtTime(w.startedAt)}${w.endedAt ? ` – ${fmtTime(w.endedAt)}` : ' · in progress'}</div>
    ${split() ? `<div class="chips-row" aria-label="Split day">${split().days.map((d) => `<button class="chip ${w.splitDay === d.id ? 'on' : ''}" data-action="tag-split" data-id="${w.id}" data-day="${d.id}"
        aria-pressed="${w.splitDay === d.id}"><i class="split-dot" style="background:${splitColor(d.id)}"></i>${esc(d.name)}</button>`).join('')}</div>` : ''}
    <div class="stats">
      <div class="stat"><div class="k">Duration</div><div class="v">${dur}</div></div>
      <div class="stat"><div class="k">Sets</div><div class="v">${sets.length}</div></div>
      ${totalsHtml(sets)}
      ${heartHtml(w)}
    </div>
    ${w.endedAt ? '' : `<button class="btn primary block" data-action="continue" data-id="${w.id}" style="margin-bottom:12px">Continue this workout</button>`}
    ${gc ? `<details class="ghost-details"><summary><span class="grow">${ghostHeadline(gc)}</span><span class="chev" aria-hidden="true">›</span></summary>${ghostPaneHtml(gc)}</details>` : ''}
    ${groups.map((g) => `<div class="ex-card">
        <div class="ex-head"><a class="ex-name linkish" href="#/e/${g.exId}">${esc(ex.get(g.exId)?.name || 'Unknown')} <span class="chev">›</span></a></div>
        <ol class="sets">${numbered(g.sets).map(([s, n]) => setRow(s, n)).join('')}</ol></div>`).join('') || '<div class="empty">No sets in this workout.</div>'}
    ${w.endedAt ? ratingHtml(w) : ''}
    <h3>Notes</h3>
    <textarea class="notes" id="wo-notes" data-id="${w.id}" placeholder="How did it feel?">${esc(w.notes || '')}</textarea>
    <button class="btn danger block" data-action="delete-workout" data-id="${w.id}" style="margin-top:20px">Delete workout</button>`;
}
afterRender.w = () => {
  const t = $('#wo-notes');
  t?.addEventListener('change', async () => {
    const w = await db.get('workouts', t.dataset.id);
    if (w) { w.notes = t.value; await db.put('workouts', w); toast('Notes saved'); }
  });
};

// ======================================================================
// EXERCISES
// ======================================================================
async function viewExercises() {
  return `<button class="btn ghost" data-action="back" data-fallback="#/progress" style="margin-left:-12px">‹ Progress</button>
    <div class="row"><h1 class="grow">Exercises</h1><button class="btn" data-action="new-ex">＋ New</button></div>
    <input class="search" id="ex-q" type="search" placeholder="Search exercises" value="${esc(state.exFilter)}" autocomplete="off">
    <div id="ex-list"></div>`;
}
afterRender.exercises = () => {
  const q = $('#ex-q');
  q.addEventListener('input', () => { state.exFilter = q.value; drawExercises(); });
  drawExercises();
};
async function drawExercises() {
  const [ex, sets] = await Promise.all([exercisesMap(), db.all('sets')]);
  const stats = new Map();
  sets.forEach((s) => {
    const st = stats.get(s.exerciseId) || { n: 0, last: '' };
    st.n++; if (s.loggedAt > st.last) st.last = s.loggedAt;
    stats.set(s.exerciseId, st);
  });
  const term = state.exFilter.trim().toLowerCase();
  const all = [...ex.values()].filter((e) => !term || e.name.toLowerCase().includes(term)).sort((a, b) => a.name.localeCompare(b.name));
  const html = CATEGORIES.map((c) => {
    const l = all.filter((e) => (e.category || 'Other') === c);
    if (!l.length) return '';
    return `<h3>${esc(c)}</h3><div class="list">${l.map((e) => {
      const st = stats.get(e.id);
      return `<a class="list-item" href="#/e/${e.id}"><span class="grow"><b>${esc(e.name)}</b>
        <div class="sub">${st ? `${st.n} sets · last ${fmtDate(st.last)}` : 'Not logged yet'}</div></span><span class="chev">›</span></a>`;
    }).join('')}</div>`;
  }).join('');
  $('#ex-list').innerHTML = html || `<div class="empty">No match.<br><br><button class="btn primary" data-action="new-ex">＋ Create “${esc(state.exFilter.trim())}”</button></div>`;
}

// Muscle picker: tap a muscle once for primary, again for secondary, a third time to clear it.
const MUSCLE_ROLE = { p: 'Primary', s: 'Secondary' };
function musclePickerHtml(em) {
  const roleOf = (id) => (em.primary.includes(id) ? 'p' : em.secondary.includes(id) ? 's' : '');
  return `<div class="mp" id="exf-muscles">${GROUPS.map((g) => `<div class="mp-group">${g.name}</div>
      <div class="mp-chips">${g.muscles.map((id) => { const r = roleOf(id); return `<button class="mp-chip ${r ? `r-${r}` : ''}" data-action="pick-muscle" data-m="${id}" data-r="${r}"
        aria-label="${esc(musclesById[id].name)}: ${r ? MUSCLE_ROLE[r] : 'not worked'}" style="--gc:${g.color}">${esc(musclesById[id].name)}${r ? `<small>${r === 'p' ? '1st' : '2nd'}</small>` : ''}</button>`; }).join('')}</div>`).join('')}
    </div>`;
}
function readMusclePicker() {
  const pick = (r) => [...document.querySelectorAll(`#exf-muscles .mp-chip[data-r="${r}"]`)].map((b) => b.dataset.m);
  return { primary: pick('p'), secondary: pick('s') };
}
// own = seconds, 0 for no rest timer, or undefined to follow Settings.
const REST_STEP = 15, REST_MAX = 600;
function restPickerHtml(own) {
  const sec = restGoal(own);
  return `<div class="grow"><b>Rest period</b>
      <div class="small muted">${own == null ? 'Your default from Settings' : 'Just for this exercise · <button class="linkish rest-default" data-action="rest-own" data-v="">Use default</button>'}</div></div>
    <button class="icon-btn goal-step" data-action="rest-own" data-dir="-1" aria-label="Shorter rest" ${sec <= 0 ? 'disabled' : ''}>−</button>
    <b class="rest-own-v" aria-live="polite">${restLabel(sec)}</b>
    <button class="icon-btn goal-step" data-action="rest-own" data-dir="1" aria-label="Longer rest" ${sec >= REST_MAX ? 'disabled' : ''}>+</button>`;
}
const readRestPicker = () => { const v = $('#exf-rest')?.dataset.v; return v === '' || v == null ? undefined : Number(v); };
function withRest(e, sec) {
  const out = { ...e, restSec: sec };
  if (sec === undefined) delete out.restSec; // follow Settings
  return out;
}
function openExerciseForm(e = null, presetName = '') {
  const em = exerciseMuscles(e || (presetName ? { name: presetName } : null));
  openSheet(`<h2>${e ? 'Edit exercise' : 'New exercise'}</h2>
    <div class="stack">
      <input class="text" id="exf-name" placeholder="Name" value="${esc(e?.name || presetName)}" autocomplete="off">
      <select class="text" id="exf-cat">${CATEGORIES.map((c) => `<option ${((e?.category || 'Other') === c) ? 'selected' : ''}>${c}</option>`).join('')}</select>
      <div class="small muted">How is a set recorded?</div>
      <div class="seg" id="exf-type">${Object.entries(TYPES).map(([t, label]) =>
        `<button class="${(e ? exType(e) : guessType(presetName)) === t ? 'on' : ''}" data-action="pick-type" data-type="${t}">${label}</button>`).join('')}</div>
      <div class="row" id="exf-rest" data-v="${e?.restSec ?? ''}" style="margin-top:6px">${restPickerHtml(e?.restSec)}</div>
      <div class="row" style="margin-top:6px"><b class="grow">Muscles worked</b>
        ${em.custom ? '<button class="linkish muted small" data-action="muscles-reset">Reset to suggested</button>' : ''}</div>
      <div class="small muted" style="margin-top:-6px">Tap once for <b class="mp-key-p">primary</b>, twice for <b class="mp-key-s">secondary</b> (counts as half a set), again to clear.${em.custom ? '' : ' Left alone, Strenlo guesses from the name.'}</div>
      ${musclePickerHtml(em)}
      <button class="btn primary block" data-action="save-ex" data-id="${e?.id || ''}">Save</button>
      ${e ? `<button class="btn danger block" data-action="delete-ex" data-id="${e.id}">Delete exercise</button>` : ''}
      <button class="btn ghost block" data-action="close-sheet">Cancel</button>
    </div>`);
  $('#exf-name').focus();
}

async function createExercise(name, category = 'Other', type = 'weight') {
  name = name.trim().replace(/\s+/g, ' ');
  if (!name) return null;
  const existing = (await db.all('exercises')).find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing;
  const e = { id: uid(), name, category, type, createdAt: nowIso() };
  await db.put('exercises', e);
  return e;
}

// Store the picked muscles only when they differ from what Strenlo would suggest anyway, so a plain
// rename keeps following the suggestions. Picking nothing at all also falls back to the suggestion.
function withMuscles(e, picked) {
  const out = { ...e };
  delete out.muscles;
  const def = exerciseMuscles(out);
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  const empty = !picked.primary.length && !picked.secondary.length;
  if (!empty && !(same(picked.primary, def.primary) && same(picked.secondary, def.secondary))) out.muscles = picked;
  return out;
}

async function viewExercise(id) {
  const e = await db.get('exercises', id);
  if (!e) return `<p class="empty">Exercise not found.</p><a class="btn block" href="#/exercises">All exercises</a>`;
  const sessions = await exerciseSessions(id);
  const type = exType(e);
  const timedMode = type !== 'weight';
  // Only the sets that match how this exercise is recorded (in case its type was changed later).
  const sess = sessions.map((s) => ({ ...s, sets: s.sets.filter((x) => isTimed(x) === timedMode) })).filter((s) => s.sets.length);
  const allSets = sess.flatMap((s) => s.sets);
  const chrono = sess.slice().reverse();
  const round2 = (n) => Math.round(n * 100) / 100;
  let tiles, note = '', title, chart;

  if (!timedMode) {
    let best = null, bestE = null;
    allSets.forEach((s) => {
      const w = dispW(s), v = e1rm(w, s.reps);
      if (!best || w > dispW(best) || (w === dispW(best) && s.reps > best.reps)) best = s;
      if (!bestE || v > bestE.v) bestE = { v, s };
    });
    tiles = [
      ['Best set', best ? esc(fmtSet(best)) : '—'],
      ['Est. 1RM', bestE ? `${fmtNum(Math.round(bestE.v))} <small>${unit()}</small>` : '—'],
    ];
    if (bestE) note = `Est. 1RM uses Epley (weight × (1 + reps/30)), from ${esc(fmtSet(bestE.s))} on ${fmtDate(bestE.s.loggedAt)}.`;
    title = 'Weight over time';
    chart = {
      series: [{ k: 'v1', label: 'Top set' }, { k: 'v2', label: 'Est. 1RM' }],
      fmt: (v) => fmtNum(Math.round(v)),
      points: chrono.map((ses) => {
        const top = ses.sets.reduce((a, s) => (dispW(s) > dispW(a) || (dispW(s) === dispW(a) && s.reps > a.reps) ? s : a));
        const est = Math.max(...ses.sets.map((s) => e1rm(dispW(s), s.reps)));
        return { t: +new Date(ses.date), date: ses.date, v1: dispW(top), v2: est, tip: `Top set ${esc(fmtSet(top))}<br>Est. 1RM ${fmtNum(Math.round(est))} ${unit()}` };
      }),
    };
  } else if (allSets.some((s) => s.weight > 0)) {
    // Weighted holds (e.g. a Pallof press): heaviest weight first, then the longest time at it.
    const best = allSets.reduce((a, s) => (setScore(s) > setScore(a) ? s : a));
    const totalSec = allSets.reduce((a, s) => a + s.duration, 0);
    tiles = [
      ['Best hold', `${fmtNum(dispW(best))} <small>${unit()} × ${fmtDur(best.duration)}</small>`],
      ['Total time', fmtDur(totalSec)],
    ];
    title = `Heaviest hold per session (${unit()})`;
    chart = {
      series: [{ k: 'v1', label: 'Heaviest' }],
      fmt: (v) => fmtNum(Math.round(v * 10) / 10),
      points: chrono.map((ses) => ({
        t: +new Date(ses.date), date: ses.date,
        v1: Math.max(...ses.sets.map((x) => (x.weight > 0 ? dispW(x) : 0))),
        tip: esc(fmtSetsCompact(ses.sets)),
      })),
    };
  } else {
    const hasDist = allSets.some((s) => s.distance);
    const totalSec = allSets.reduce((a, s) => a + s.duration, 0);
    if (hasDist) {
      const far = allSets.reduce((a, s) => (dispDist(s) > dispDist(a) ? s : a));
      const totalDist = allSets.reduce((a, s) => a + dispDist(s), 0);
      tiles = [
        ['Longest', `${fmtNum(dispDist(far))} <small>${distUnit()} · ${fmtDur(far.duration)}</small>`],
        ['Total', `${fmtNum(round2(totalDist))} <small>${distUnit()} · ${fmtDur(totalSec)}</small>`],
      ];
    } else {
      const longest = allSets.reduce((a, s) => (!a || s.duration > a.duration ? s : a), null);
      tiles = [['Longest', longest ? fmtDur(longest.duration) : '—'], ['Total time', allSets.length ? fmtDur(totalSec) : '—']];
    }
    title = hasDist ? `Distance per session (${distUnit()})` : 'Longest time per session';
    chart = {
      series: [{ k: 'v1', label: hasDist ? 'Distance' : 'Longest' }],
      fmt: hasDist ? (v) => fmtNum(Math.round(v * 10) / 10) : (v) => fmtDur(v * 60),
      points: chrono.map((ses) => ({
        t: +new Date(ses.date), date: ses.date,
        v1: hasDist ? Math.max(...ses.sets.map(dispDist)) : Math.max(...ses.sets.map((s) => s.duration)) / 60,
        tip: esc(fmtSetsCompact(ses.sets)),
      })),
    };
  }
  chartState = chart;
  const manual = (await db.byIndex('prs', 'exerciseId', id)).sort((a, b) => setScore(b) - setScore(a));
  const manualHtml = `<div class="row" style="margin-top:8px"><h3 class="grow" style="margin:8px 0">Entered PRs</h3>
      <button class="btn" data-action="add-pr" data-ex="${id}">＋ Add PR</button></div>
    ${manual.length ? `<div class="list">${manual.map((p) => `<div class="list-item"><span class="grow"><b>${esc(fmtSet(p))}</b>
        <div class="sub">${fmtDate(p.loggedAt)}${p.note ? ` · ${esc(p.note)}` : ''}</div></span>
        <button class="icon-btn" data-action="delete-pr" data-id="${p.id}" aria-label="Remove PR">×</button></div>`).join('')}</div>`
      : '<div class="muted small">Add records from before you used the app; they count toward your PRs.</div>'}`;

  const stat = ([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`;
  return `<button class="btn ghost" data-action="back" data-fallback="#/exercises" style="margin-left:-12px">‹ Back</button>
    <div class="row"><h1 class="grow">${esc(e.name)}</h1><button class="btn ghost" data-action="edit-ex" data-id="${e.id}">Edit</button></div>
    <div class="muted">${esc(e.category || 'Other')} · ${TYPES[type]}</div>
    ${(() => {
      const em = exerciseMuscles(e);
      const names = (ids) => ids.map((m) => esc(musclesById[m].name)).join(', ');
      return `<button class="ex-muscles" data-action="edit-ex" data-id="${e.id}">${em.primary.length || em.secondary.length
        ? `${em.primary.length ? `<span><b>Primary</b> ${names(em.primary)}</span>` : ''}${em.secondary.length ? `<span><b>Secondary</b> ${names(em.secondary)}</span>` : ''}`
        : '<span>No muscles set yet · tap to choose</span>'}</button>`;
    })()}
    <div class="stats">
      ${tiles.map(stat).join('')}
      ${stat(['Sessions', sess.length])}
      <div class="stat"><div class="k">Last done</div><div class="v" style="font-size:20px">${sess[0] ? fmtDate(sess[0].date) : '—'}</div></div>
    </div>
    ${note ? `<div class="muted small" style="margin:-4px 0 8px">${note}</div>` : ''}
    ${manualHtml}
    <h3>${title}</h3>
    ${chart.points.length >= 2 ? chartHtml(chart) : `<div class="card muted small">Log this exercise in at least two workouts to see a chart.</div>`}
    <h3>Every session</h3>
    ${sessions.length ? `<div class="list">${sessions.map((ses) => `<a class="list-item" href="#/w/${ses.workoutId}">
        <span class="grow"><b>${fmtDay(ses.date)}</b> <span class="muted small">${fmtTime(ses.date)}</span>
        <div class="sub" style="color:var(--text-2)">${esc(fmtSetsCompact(ses.sets))}</div></span><span class="chev">›</span></a>`).join('')}</div>`
      : `<div class="empty">Not logged yet.</div>`}`;
}

// ---------- chart (inline SVG; one axis; one or two series) ----------
let chartState = null;
const CH = { w: 340, h: 190, l: 40, r: 46, t: 12, b: 24 };
function niceTicks(min, max, count = 4) {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}
function chartScales({ points, series }) {
  const ys = points.flatMap((p) => series.map((s) => p[s.k]));
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const x = (t) => CH.l + ((t - t0) / (t1 - t0 || 1)) * (CH.w - CH.l - CH.r);
  const y = (v) => CH.t + (1 - (v - y0) / (y1 - y0 || 1)) * (CH.h - CH.t - CH.b);
  return { x, y, ticks };
}
function chartHtml(ch, id = 'chart') {
  const { points, series, fmt } = ch;
  const { x, y, ticks } = chartScales(ch);
  const path = (k) => points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const last = points[points.length - 1];
  const showDots = points.length <= 24;
  // End labels, nudged apart if two series finish close together.
  const ly = series.map((s) => y(last[s.k]));
  if (ly.length === 2 && Math.abs(ly[0] - ly[1]) < 14) { const mid = (ly[0] + ly[1]) / 2; const up = ly[1] < ly[0] ? 1 : 0; ly[up] = mid - 7; ly[1 - up] = mid + 7; }
  const drawOrder = series.map((s, i) => ({ ...s, n: i + 1 })).reverse(); // series 1 on top
  return `<div class="chart" id="${id}">
    ${series.length > 1 ? `<div class="legend">${series.map((s, i) => `<span><i style="background:var(--series-${i + 1})"></i>${s.label}</span>`).join('')}</div>` : ''}
    <svg viewBox="0 0 ${CH.w} ${CH.h}" role="img" aria-label="${series.map((s) => s.label).join(' and ')} per session">
      <g class="grid">${ticks.map((v) => `<line x1="${CH.l}" x2="${CH.w - CH.r}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>
      <g class="axis">${ticks.map((v) => `<text x="${CH.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`).join('')}
        <text x="${CH.l}" y="${CH.h - 4}">${fmtDate(points[0].date)}</text>
        <text x="${CH.w - CH.r}" y="${CH.h - 4}" text-anchor="end">${fmtDate(last.date)}</text></g>
      <line id="${id}-x" y1="${CH.t}" y2="${CH.h - CH.b}" stroke="var(--muted)" stroke-width="1" style="display:none"/>
      ${drawOrder.map((s) => `<path class="s${s.n}" d="${path(s.k)}" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}
      ${showDots ? points.map((p) => drawOrder.map((s) => `<circle class="dot${s.n}" cx="${x(p.t)}" cy="${y(p[s.k])}" r="4"/>`).join('')).join('') : ''}
      ${series.map((s, i) => `<text class="lbl" x="${CH.w - CH.r + 6}" y="${ly[i] + 4}">${fmt(last[s.k])}</text>`).join('')}
      <rect id="ch-hit" x="0" y="0" width="${CH.w}" height="${CH.h}" fill="transparent"/>
    </svg>
    <div class="tip" id="${id}-tip"></div>
  </div>`;
}
// Hover/tap read-out for a chart drawn by chartHtml(ch, id).
function bindChart(id, ch) {
  const box = $(`#${id}`);
  if (!box || !ch) return;
  const svg = $('svg', box), tip = $(`#${id}-tip`), cross = $(`#${id}-x`);
  const { points, series } = ch;
  const { x, y } = chartScales(ch);
  const show = (ev) => {
    const r = svg.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * CH.w;
    const p = points.reduce((a, b) => (Math.abs(x(b.t) - sx) < Math.abs(x(a.t) - sx) ? b : a));
    cross.setAttribute('x1', x(p.t)); cross.setAttribute('x2', x(p.t)); cross.style.display = '';
    tip.innerHTML = `<b>${fmtDay(p.date)}</b>${p.tip}`;
    const scale = r.width / CH.w;
    tip.style.left = `${Math.min(Math.max(x(p.t) * scale + 8, 70), r.width - 62)}px`;
    tip.style.top = `${Math.min(...series.map((s) => y(p[s.k]))) * scale + 30}px`;
    tip.style.display = 'block';
  };
  const hide = () => { tip.style.display = 'none'; cross.style.display = 'none'; };
  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', hide);
}
afterRender.e = () => bindChart('chart', chartState);

// ======================================================================
// STRENGTH OVER TIME (Progress tab)
// ======================================================================
// A lift's strength in a workout is its best estimated 1RM that day (Epley, work sets only).
// "Overall" and the body-part views average how far each lift has moved since the first
// workout it was logged in, so a curl and a squat count the same however different their weights.
// Each lift keeps its latest value between sessions, so a split that trains it once a week
// still draws a steady line. Only lifts done in at least two workouts are included.
let strChart = null;
const fmtPct = (v) => { const r = Math.abs(v) < 10 ? Math.round(v * 10) / 10 : Math.round(v); return `${r > 0 ? '+' : ''}${fmtNum(r)}%`; };

async function strengthLifts() {
  const [ex, sets] = await Promise.all([exercisesMap(), db.all('sets')]);
  const byEx = new Map(); // exerciseId -> Map(workoutId -> { date, v, top })
  for (const s of sets) {
    if (s.warmup || isTimed(s) || !(s.weight > 0) || !(s.reps > 0)) continue;
    const e = ex.get(s.exerciseId);
    if (!e || exType(e) !== 'weight') continue;
    const v = e1rm(dispW(s), s.reps);
    if (!byEx.has(e.id)) byEx.set(e.id, new Map());
    const m = byEx.get(e.id), cur = m.get(s.workoutId);
    if (!cur) { m.set(s.workoutId, { date: s.loggedAt, v, top: s }); continue; }
    if (s.loggedAt < cur.date) cur.date = s.loggedAt;
    if (v > cur.v) cur.v = v;
    if (dispW(s) > dispW(cur.top) || (dispW(s) === dispW(cur.top) && s.reps > cur.top.reps)) cur.top = s;
  }
  return [...byEx].map(([id, m]) => {
    const sessions = [...m.values()].sort((a, b) => a.date.localeCompare(b.date));
    const first = sessions[0].v, last = sessions[sessions.length - 1].v;
    return { e: ex.get(id), sessions, first, last, change: (last / first - 1) * 100 };
  }).filter((l) => l.sessions.length >= 2);
}

// One point per week: the average of each lift's latest change so far.
function strengthIndex(lifts) {
  const events = lifts.flatMap((l, i) => l.sessions.map((s) => ({ t: +new Date(s.date), date: s.date, i, pct: (s.v / l.first - 1) * 100 })))
    .sort((a, b) => a.t - b.t);
  const latest = new Map(), pts = [];
  for (const ev of events) {
    latest.set(ev.i, ev.pct);
    const wk = +weekStart(ev.date);
    const avg = [...latest.values()].reduce((a, b) => a + b, 0) / latest.size;
    const p = { t: ev.t, date: ev.date, wk, v1: avg, tip: `${fmtPct(avg)} vs. your first sessions<br>${latest.size} lift${latest.size === 1 ? '' : 's'}` };
    if (pts.length && pts[pts.length - 1].wk === wk) pts[pts.length - 1] = p; else pts.push(p);
  }
  return pts;
}

async function strengthHtml() {
  const lifts = await strengthLifts();
  const head = '<div class="sec-head"><h3>Strength over time</h3></div>';
  strChart = null;
  if (!lifts.length) {
    return `${head}<div class="card muted small">Log the same lift in two workouts and your strength graph starts here.</div>`;
  }
  const cats = CATEGORIES.filter((c) => lifts.some((l) => (l.e.category || 'Other') === c));
  let v = state.strView || 'all';
  const [kind, key] = v.includes(':') ? v.split(/:(.*)/) : [v, ''];
  const lift = kind === 'ex' ? lifts.find((l) => l.e.id === key) : null;
  if ((kind === 'cat' && !cats.includes(key)) || (kind === 'ex' && !lift)) v = 'all';
  const shown = v === 'all' ? lifts : kind === 'cat' ? lifts.filter((l) => (l.e.category || 'Other') === key) : [lift];

  const chip = (val, label) => `<button class="chip${v === val ? ' on' : ''}" data-action="str-view" data-v="${esc(val)}">${esc(label)}</button>`;
  const picker = `<select class="text" id="str-lift" aria-label="Show one lift" style="margin:4px 0 12px">
      <option value="">One lift…</option>
      ${lifts.slice().sort((a, b) => a.e.name.localeCompare(b.e.name)).map((l) => `<option value="${esc(l.e.id)}"${lift && v !== 'all' && l === lift ? ' selected' : ''}>${esc(l.e.name)}</option>`).join('')}
    </select>`;
  const controls = `<div class="chips-row" style="margin-top:0">${chip('all', 'Overall')}${cats.map((c) => chip(`cat:${c}`, c)).join('')}</div>${picker}`;
  const stat = (k, val, sub = '') => `<div class="stat"><div class="k">${k}</div><div class="v">${val}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;

  let tiles, note, title;
  if (kind === 'ex' && v !== 'all') {
    const l = lift, firstS = l.sessions[0];
    tiles = stat('Est. 1RM', `${fmtNum(Math.round(l.last))} <small>${unit()}</small>`, fmtDate(l.sessions[l.sessions.length - 1].date))
      + stat('Change', fmtPct(l.change), `from ${fmtNum(Math.round(l.first))} ${unit()} on ${fmtDate(firstS.date)}`);
    title = `${esc(l.e.name)}: weight over time`;
    strChart = {
      series: [{ k: 'v1', label: 'Top set' }, { k: 'v2', label: 'Est. 1RM' }],
      fmt: (n) => fmtNum(Math.round(n)),
      points: l.sessions.map((s) => ({ t: +new Date(s.date), date: s.date, v1: dispW(s.top), v2: s.v,
        tip: `Top set ${esc(fmtSet(s.top))}<br>Est. 1RM ${fmtNum(Math.round(s.v))} ${unit()}` })),
    };
    note = `<a class="list-item list" href="#/e/${l.e.id}"><span class="grow"><b>Every ${esc(l.e.name)} session</b><div class="sub">${l.sessions.length} workouts · PRs and full history</div></span><span class="chev">›</span></a>`;
  } else {
    const pts = strengthIndex(shown);
    const best = shown.reduce((a, b) => (b.change > a.change ? b : a));
    const now = pts[pts.length - 1].v1;
    tiles = stat('Change', fmtPct(now), `across ${shown.length} lift${shown.length === 1 ? '' : 's'}`)
      + stat('Most improved', fmtPct(best.change), esc(best.e.name));
    title = v === 'all' ? 'Overall strength' : `${esc(key)} strength`;
    strChart = { series: [{ k: 'v1', label: 'Strength' }], fmt: fmtPct, points: pts };
    const rows = shown.slice().sort((a, b) => b.change - a.change).slice(0, v === 'all' ? 8 : 50).map((l) => `<a class="list-item" href="#/e/${l.e.id}">
        <span class="grow"><b>${esc(l.e.name)}</b><div class="sub">Est. 1RM ${fmtNum(Math.round(l.first))} → ${fmtNum(Math.round(l.last))} ${unit()} · ${l.sessions.length} workouts</div></span>
        ${deltaHtml(pctChange(l.last, l.first))}<span class="chev">›</span></a>`).join('');
    note = `<div class="muted small" style="margin:8px 0">How much stronger each lift is than the first workout you logged it in, using estimated 1RM, averaged across lifts.</div>
      <div class="list">${rows}</div>${v === 'all' && shown.length > 8 ? '<div class="muted small" style="margin-top:6px">Your 8 biggest gains. Pick a body part to see the rest.</div>' : ''}`;
  }
  const chart = strChart.points.length >= 2 ? `<h4 class="str-title">${title}</h4>${chartHtml(strChart, 'str-chart')}`
    : '<div class="card muted small">Log these lifts in another week to see a line.</div>';
  return `${head}${controls}<div class="stats">${tiles}</div>${chart}${note}`;
}

async function drawStrength() {
  const box = $('#str-box');
  if (!box) return;
  const left = $('.chips-row', box)?.scrollLeft || 0;
  box.innerHTML = await strengthHtml();
  const row = $('.chips-row', box);
  if (row) row.scrollLeft = left;
  bindChart('str-chart', strChart);
}

// ======================================================================
// WEEKLY GOAL, STREAK, SETS PER MUSCLE
// ======================================================================
const weekStart = (date) => { const d = new Date(date); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };
const weeklyGoal = () => settings.weeklyGoal || split()?.trainDays?.length || 4;

// Training days per week (days with at least one work set) and the run of weeks that hit the goal.
// Streak passes: 3 a month, back to 3 on the 1st. When a finished week falls short of the goal, each missed
// workout uses one of that month's passes (the month the week ends in) and the streak carries on. If there
// aren't enough passes left, the streak resets. It's all worked out from history, so nothing is stored.
const PASSES_PER_MONTH = 3;
const monthKey = (d) => `${d.getFullYear()}-${d.getMonth()}`;
async function weekStats() {
  const [workouts, sets] = await Promise.all([allWorkouts(), db.all('sets')]);
  const worked = new Set(sets.filter((s) => !s.warmup).map((s) => s.workoutId));
  workouts.forEach((w) => { if (isActivity(w)) worked.add(w.id); }); // non-gym days count too
  const byWeek = new Map(); // Monday YYYY-MM-DD -> Set of YYYY-MM-DD
  for (const w of workouts) {
    if (!worked.has(w.id)) continue;
    const k = localDay(weekStart(w.startedAt).toISOString());
    if (!byWeek.has(k)) byWeek.set(k, new Set());
    byWeek.get(k).add(localDay(w.startedAt));
  }
  const goal = weeklyGoal();
  const count = (d) => byWeek.get(localDay(d.toISOString()))?.size || 0;
  const thisWk = weekStart(new Date());
  const earliest = workouts.length ? weekStart(workouts[workouts.length - 1].startedAt) : thisWk;
  const used = new Map(); // month -> passes used
  let streak = 0;
  let lastCovered = 0; // missed workouts a pass covered last week
  for (const d = new Date(earliest); d < thisWk; d.setDate(d.getDate() + 7)) {
    const short = goal - count(d);
    if (short <= 0) { streak++; lastCovered = 0; continue; }
    const end = new Date(d); end.setDate(end.getDate() + 6);
    const mk = monthKey(end);
    const left = PASSES_PER_MONTH - (used.get(mk) || 0);
    if (streak && short <= left) { used.set(mk, (used.get(mk) || 0) + short); streak++; lastCovered = short; }
    else { streak = 0; lastCovered = 0; }
  }
  if (count(thisWk) >= goal) streak++;
  const prev = new Date(thisWk); prev.setDate(prev.getDate() - 7);
  const days = byWeek.get(localDay(thisWk.toISOString())) || new Set();
  const trained = [...Array(7)].map((_, i) => { const x = new Date(thisWk); x.setDate(x.getDate() + i); return days.has(localDay(x.toISOString())); });
  const now = new Date();
  const passesLeft = PASSES_PER_MONTH - (used.get(monthKey(now)) || 0);
  return { goal, thisWeek: count(thisWk), lastWeek: count(prev), streak, trained, passesLeft, lastCovered };
}
const streakText = (n) => (n ? `🔥 ${n}-week streak` : 'Hit your goal this week to start a streak');

// A single progress ring (the goal card and anywhere else a share of a total reads better as a ring).
function ringSvg(frac, { size = 64, w = 9, color = 'var(--accent)' } = {}) {
  const r = (size - w) / 2, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac));
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="color-mix(in srgb, ${color} 24%, transparent)" stroke-width="${w}"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"
        stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - f)).toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}

// Days-a-week goal, picked from the home screen's streak card (also in Settings → Weekly goal).
function openGoalSheet() {
  const g = weeklyGoal();
  openSheet(`<h2>How many days a week?</h2>
    <p class="muted small" style="margin-top:-4px">Any day with a logged workout or activity counts. Hit the goal each week to keep your streak going.
      If you fall short, a streak pass covers each missed day (${PASSES_PER_MONTH} a month).</p>
    <div class="goal-pick">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<button class="${n === g ? 'on' : ''}" data-action="goal-set" data-v="${n}" aria-label="${n} day${n === 1 ? '' : 's'} a week">${n}</button>`).join('')}</div>
    <button class="btn ghost block" data-action="close-sheet" style="margin-top:12px">Cancel</button>`);
}
// Home hero: the streak number, this week against the goal, and what it takes to keep the streak.
function streakHeroHtml(st) {
  const left = Math.max(0, st.goal - st.thisWeek);
  const dayIdx = (new Date().getDay() + 6) % 7; // Monday = 0
  const daysLeft = 7 - dayIdx - (st.trained[dayIdx] ? 1 : 0); // days still open this week
  let status;
  if (!left) status = st.streak ? 'Goal hit. Your streak is safe this week.' : 'Goal hit. Your streak has started.';
  else if (left <= daysLeft) status = `${left} more day${left === 1 ? '' : 's'} this week to ${st.streak ? 'keep your streak' : 'start a streak'}.`;
  else status = st.streak && left - daysLeft <= st.passesLeft
    ? `${left} more day${left === 1 ? '' : 's'} to go. Passes will cover the days you can't make.`
    : `${left} more day${left === 1 ? '' : 's'} to go this week.`;
  const labels = [...Array(7)].map((_, i) => new Date(2024, 0, 8 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));
  return `<section class="card streak-hero" aria-label="Streak and this week">
      <div class="row">
        <div class="grow">
          <div class="sh-label">Streak</div>
          <div class="sh-num">${st.streak ? '🔥' : ''}${st.streak}<small>week${st.streak === 1 ? '' : 's'}</small></div>
        </div>
        <div class="sh-ring" role="img" aria-label="${st.thisWeek} of ${st.goal} days this week">${ringSvg(st.thisWeek / st.goal, { size: 84, w: 11 })}
          <span><b>${st.thisWeek}</b>/${st.goal}</span></div>
      </div>
      <div class="goal-days">${st.trained.map((t, i) => `<span class="${t ? 'on' : ''}${i === dayIdx ? ' today' : ''}"><i></i>${labels[i]}</span>`).join('')}</div>
      <div class="sh-status">${status}</div>
      <div class="sh-foot">
        <span class="pass-dots" role="img" aria-label="${st.passesLeft} of ${PASSES_PER_MONTH} streak passes left this month">${[...Array(PASSES_PER_MONTH)].map((_, i) => `<i class="${i < st.passesLeft ? 'on' : ''}"></i>`).join('')}</span>
        <span class="grow muted small">${st.passesLeft} pass${st.passesLeft === 1 ? '' : 'es'} left</span>
        <button class="sh-goal" data-action="goal-sheet">Goal: ${st.goal} day${st.goal === 1 ? '' : 's'} a week <span aria-hidden="true">›</span></button>
      </div>
    </section>`;
}

function goalCardHtml(st) {
  const pct = Math.min(100, Math.round((st.thisWeek / st.goal) * 100));
  const labels = [...Array(7)].map((_, i) => new Date(2024, 0, 8 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));
  const month = new Date().toLocaleDateString(undefined, { month: 'long' });
  const nextMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<div class="card goal-card">
      <div class="row"><div class="goal-ring" role="img" aria-label="${pct}% of this week's goal">${ringSvg(st.thisWeek / st.goal)}</div>
        <div class="grow"><div class="muted small">Active days this week</div>
        <div class="goal-num">${st.thisWeek} <small>of ${st.goal} goal</small></div></div>
        ${st.thisWeek >= st.goal ? '<span class="pill">Goal hit</span>' : st.lastWeek ? `<span class="pill soft">Last week ${st.lastWeek}</span>` : ''}</div>
      <div class="goal-days">${st.trained.map((t, i) => `<span class="${t ? 'on' : ''}"><i></i>${labels[i]}</span>`).join('')}</div>
      <div class="streak-line">${streakText(st.streak)}</div>
      <div class="passes">
        <span class="pass-dots" role="img" aria-label="${st.passesLeft} of ${PASSES_PER_MONTH} streak passes left">${[...Array(PASSES_PER_MONTH)].map((_, i) => `<i class="${i < st.passesLeft ? 'on' : ''}"></i>`).join('')}</span>
        <div class="grow"><b>${st.passesLeft} streak pass${st.passesLeft === 1 ? '' : 'es'} left in ${month}</b>
          <div class="muted small">${st.lastCovered ? `Last week ${st.lastCovered === 1 ? 'a pass' : 'passes'} covered ${st.lastCovered} missed day${st.lastCovered === 1 ? '' : 's'}. ` : ''}Each day you miss uses one automatically. ${PASSES_PER_MONTH} new passes on ${nextMonth}.</div></div>
      </div>
    </div>`;
}

// Weekly reps: every rep of every work set (warm-ups and timed sets left out), this week and the 7 before.
async function repsWeekHtml() {
  const sets = (await db.all('sets')).filter((s) => !s.warmup && !isTimed(s) && s.reps > 0);
  if (!sets.length) return '';
  const thisWk = weekStart(new Date());
  const weeks = [...Array(8)].map((_, i) => { const d = new Date(thisWk); d.setDate(d.getDate() - 7 * (7 - i)); return d; });
  const tot = new Map(weeks.map((d) => [localDay(d.toISOString()), 0]));
  for (const s of sets) {
    const k = localDay(weekStart(s.loggedAt).toISOString());
    if (tot.has(k)) tot.set(k, tot.get(k) + s.reps);
  }
  const vals = [...tot.values()];
  const now = vals[7], last = vals[6], max = Math.max(1, ...vals);
  const diff = now - last;
  const day = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<h3>Weekly reps</h3>
    <div class="card reps-card">
      <div class="row"><div class="grow"><div class="reps-num">${now.toLocaleString()} <small>reps this week</small></div>
        <div class="small ${diff > 0 ? 'up' : 'muted'}">${last ? `${diff > 0 ? '+' : diff < 0 ? '−' : ''}${Math.abs(diff).toLocaleString()} vs last week (${last.toLocaleString()})` : 'Nothing logged last week'}</div></div></div>
      <div class="reps-bars" role="img" aria-label="Reps per week, oldest first: ${vals.join(', ')}">
        ${vals.map((v, i) => `<span class="${i === 7 ? 'now' : ''}"><i style="height:${Math.max(v ? 4 : 0, Math.round((v / max) * 100))}%"></i></span>`).join('')}</div>
      <div class="reps-axis"><span>${day(weeks[0])}</span><span>This week</span></div>
      <div class="muted small">Counts work sets only. Warm-ups stay out.</div>
    </div>`;
}

// Work sets per muscle in a Monday–Sunday week (offset 0 = this week). A set counts for every muscle it works.
async function muscleWeek(offset = 0) {
  const start = weekStart(new Date()); start.setDate(start.getDate() + offset * 7);
  const end = new Date(start); end.setDate(end.getDate() + 7);
  const [ex, sets] = await Promise.all([exercisesMap(), db.all('sets')]);
  const idx = musclesForExercises(ex);
  const counts = new Map(MUSCLES.map((m) => [m.id, 0]));
  for (const s of sets) {
    if (s.warmup) continue;
    const t = new Date(s.loggedAt);
    if (t < start || t >= end) continue;
    (idx.get(s.exerciseId) || []).forEach(({ id, w }) => counts.set(id, counts.get(id) + w));
  }
  return { start, counts };
}
const SET_TARGET = [10, 20]; // a common weekly range of hard sets per muscle
const TRACK_MAX = 25;

async function muscleWeekHtml() {
  const off = state.mwOffset || 0;
  const { counts } = await muscleWeek(off);
  const rows = GROUPS.map((g) => `<div class="mw-group">${g.name}</div>${g.muscles.map((id) => {
    const n = counts.get(id);
    const cls = n < SET_TARGET[0] ? 'low' : n > SET_TARGET[1] ? 'high' : 'ok';
    return `<div class="mw-row ${cls}"><span>${esc(musclesById[id].name)}</span>
      <div class="mw-track"><b></b><i style="width:${(Math.min(n, TRACK_MAX) / TRACK_MAX) * 100}%;background:${g.color}"></i></div><em>${fmtNum(n)}</em></div>`;
  }).join('')}`).join('');
  const low = MUSCLES.filter((m) => counts.get(m.id) < SET_TARGET[0] && GROUP_OF[m.id] !== GROUPS[3] && !['adductors', 'hipflexors', 'forearms'].includes(m.id));
  return `<div class="sec-head"><h3>Sets per muscle</h3></div>
    <div class="seg" style="margin-bottom:12px">
      <button class="${off === 0 ? 'on' : ''}" data-action="mw-week" data-o="0">This week</button>
      <button class="${off === -1 ? 'on' : ''}" data-action="mw-week" data-o="-1">Last week</button>
    </div>
    <div class="card" id="mw-card">
      <div class="mw-key"><span><i class="band"></i>${SET_TARGET[0]}–${SET_TARGET[1]} sets: a common weekly target</span></div>
      ${rows}
    </div>
    ${low.length ? `<p class="muted small">${off === 0 ? 'Under 10 sets so far' : 'Under 10 sets'}: ${low.map((m) => esc(m.name)).join(', ')}.</p>` : ''}`;
}

// ======================================================================
// SPLIT DAY PAGE (#/split/:dayId) — compare sessions of one split day
// ======================================================================
const workVolume = (sets) => sets.reduce((a, s) => a + (isTimed(s) || s.warmup ? 0 : dispW(s) * s.reps), 0);
const pctChange = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const deltaHtml = (p) => (p == null ? '' : `<span class="delta ${p > 0 ? 'up' : p < 0 ? 'down' : ''}">${p > 0 ? '↑' : p < 0 ? '↓' : '='} ${Math.abs(p)}%</span>`);

async function viewSplitDay(id) {
  const d = splitDay(id);
  if (!d) return `<button class="btn ghost" data-action="back" data-fallback="#/progress" style="margin-left:-12px">‹ Progress</button><p class="empty">That split day no longer exists.</p>`;
  const [h, ex, allSets] = await Promise.all([splitHistory(), exercisesMap(), db.all('sets')]);
  const byW = new Map();
  allSets.forEach((s) => { if (!byW.has(s.workoutId)) byW.set(s.workoutId, []); byW.get(s.workoutId).push(s); });
  const sessions = h.workouts.filter((w) => h.eff.get(w.id) === id && (byW.get(w.id) || []).some((s) => !s.warmup))
    .map((w) => {
      const sets = (byW.get(w.id) || []).filter((s) => !s.warmup).sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
      return { w, sets, vol: workVolume(sets), ms: w.endedAt ? new Date(w.endedAt) - new Date(w.startedAt) : 0 };
    }); // newest first

  const color = splitColor(id);
  const head = `<button class="btn ghost" data-action="back" data-fallback="#/progress" style="margin-left:-12px">‹ Progress</button>
    <h1><i class="split-dot big" style="background:${color}"></i>${esc(d.name)} day</h1>`;
  if (!sessions.length) {
    chartState = null;
    return `${head}<div class="card muted">No ${esc(d.name)} days yet. Start one from the Workout tab and it'll show up here.</div>`;
  }

  const [last, prev] = sessions;
  const timed = sessions.filter((s) => s.ms);
  const avgMs = timed.length ? timed.reduce((a, s) => a + s.ms, 0) / timed.length : 0;
  const stat = (k, v, sub = '') => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="small">${sub}</div>` : ''}</div>`;
  const stats = `<div class="stats">
      ${stat('Sessions', sessions.length, `<span class="muted">since ${fmtDate(sessions[sessions.length - 1].w.startedAt)}</span>`)}
      ${stat('Last volume', last.vol ? `${Math.round(last.vol).toLocaleString()} <small>${unit()}</small>` : '—', prev?.vol ? `${deltaHtml(pctChange(last.vol, prev.vol))} <span class="muted">vs previous</span>` : '')}
      ${stat('Work sets', last.sets.length, prev ? `<span class="muted">previous ${prev.sets.length}</span>` : '')}
      ${stat('Avg time', avgMs ? fmtDuration(avgMs) : '—')}
    </div>`;

  const pts = sessions.filter((s) => s.vol).slice().reverse().map((s) => ({
    t: +new Date(s.w.startedAt), date: s.w.startedAt, v1: Math.round(s.vol),
    tip: `${Math.round(s.vol).toLocaleString()} ${unit()} · ${s.sets.length} sets`,
  }));
  chartState = pts.length >= 2 ? { series: [{ k: 'v1', label: 'Volume' }], fmt: (v) => (v >= 10000 ? `${Math.round(v / 1000)}k` : Math.round(v).toLocaleString()), points: pts } : null;

  // Each exercise from the last session: best set now vs the last time it was done on this day.
  const best = (sets) => sets.reduce((a, s) => (setScore(s) > setScore(a) ? s : a));
  const exIds = [...new Set(last.sets.map((s) => s.exerciseId))];
  const exRows = exIds.map((eid) => {
    const now = best(last.sets.filter((s) => s.exerciseId === eid));
    const before = sessions.slice(1).find((s) => s.sets.some((x) => x.exerciseId === eid));
    const then = before && best(before.sets.filter((s) => s.exerciseId === eid));
    const diff = then ? setScore(now) - setScore(then) : null;
    const arrow = diff == null ? '<span class="tag">new</span>' : `<span class="delta ${diff > 0.01 ? 'up' : diff < -0.01 ? 'down' : ''}">${diff > 0.01 ? '↑' : diff < -0.01 ? '↓' : '='}</span>`;
    return `<a class="list-item" href="#/e/${eid}"><span class="grow"><b>${esc(ex.get(eid)?.name || '?')}</b>
      <div class="sub">${then ? `${esc(fmtSet(then))} → ` : ''}<b style="color:var(--text)">${esc(fmtSet(now))}</b></div></span>${arrow}</a>`;
  }).join('');

  const sessRows = sessions.map((s, i) => {
    const older = sessions[i + 1];
    return `<a class="list-item" href="#/w/${s.w.id}"><span class="grow"><b>${fmtDay(s.w.startedAt)}</b>
      <div class="sub">${s.sets.length} sets${s.vol ? ` · ${Math.round(s.vol).toLocaleString()} ${unit()}` : ''}${s.ms ? ` · ${fmtDuration(s.ms)}` : ''}</div></span>
      ${older?.vol && s.vol ? deltaHtml(pctChange(s.vol, older.vol)) : ''}<span class="chev">›</span></a>`;
  }).join('');

  return `${head}${stats}
    ${chartState ? `<h3>Volume per session</h3>${chartHtml(chartState)}` : ''}
    <h3>Last session vs the time before</h3><div class="list">${exRows}</div>
    <h3>All ${esc(d.name)} days</h3><div class="list">${sessRows}</div>`;
}
afterRender.split = () => afterRender.e();

// ---------- workout summary ----------
// Sets in this workout that beat every earlier session (and hand-entered PRs) for that exercise.
async function workoutPrs(w, sets) {
  const manual = await db.all('prs');
  const out = [];
  for (const id of new Set(sets.filter((s) => !s.warmup).map((s) => s.exerciseId))) {
    const prior = (await exerciseSessions(id)).filter((x) => x.workoutId !== w.id && x.date < w.startedAt);
    const entered = manual.filter((p) => p.exerciseId === id);
    if (!prior.length && !entered.length) continue;
    const priorBest = Math.max(0, ...prior.flatMap((x) => x.sets.map(setScore)), ...entered.map(setScore));
    const top = sets.filter((s) => s.exerciseId === id && !s.warmup).reduce((a, s) => (setScore(s) > setScore(a) ? s : a));
    if (setScore(top) > priorBest + 0.01) out.push(top);
  }
  return out;
}

// ======================================================================
// PROGRESS (body stats + personal records)
// ======================================================================
const todayKey = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
// Date input value → ISO. Today keeps the current time; other days get noon so time zones can't shift the date.
function dateInputToIso(v, keepIso) {
  if (!v) return nowIso();
  if (keepIso && new Date(keepIso).toLocaleDateString('en-CA') === v) return keepIso;
  if (v === todayKey()) return nowIso();
  const [y, m, d] = v.split('-').map(Number);
  return new Date(y, m - 1, d, 12).toISOString();
}

async function viewProgress() {
  const [entries, profile, recs, ex] = await Promise.all([bodyEntries(), loadProfile(), personalRecords(), exercisesMap()]);
  const withW = entries.filter((e) => e.weight);
  const cur = withW[0];
  const bf = entries.find((e) => e.bodyFat);
  const b = bmi(cur, profile);
  const change = withW.length > 1 ? Math.round((dispBodyW(withW[0]) - dispBodyW(withW[withW.length - 1])) * 10) / 10 : null;
  const pts = withW.slice().reverse().map((e) => ({
    t: +new Date(e.date), date: e.date, v1: dispBodyW(e),
    tip: `${fmtNum(dispBodyW(e))} ${unit()}${e.bodyFat ? ` · ${fmtNum(e.bodyFat)}% fat` : ''}`,
  }));
  chartState = { series: [{ k: 'v1', label: 'Weight' }], fmt: (v) => fmtNum(Math.round(v * 10) / 10), points: pts };

  const stat = (k, v, sub = '') => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;
  const statsHtml = `<div class="stats">
      ${stat('Weight', cur ? `${fmtNum(dispBodyW(cur))} <small>${unit()}</small>` : '—',
        change != null ? `${change > 0 ? '+' : ''}${fmtNum(change)} ${unit()} since ${fmtDate(withW[withW.length - 1].date)}` : (cur ? fmtDate(cur.date) : ''))}
      ${stat('Height', fmtHeight(profile.heightCm))}
      ${stat('BMI', b ?? '—', bmiLabel(b))}
      ${stat('Body fat', bf ? `${fmtNum(bf.bodyFat)}<small>%</small>` : '—', bf ? fmtDate(bf.date) : '')}
    </div>`;

  const entryRows = entries.slice(0, 8).map((e) => {
    const bits = [];
    if (e.weight) bits.push(`${fmtNum(dispBodyW(e))} ${unit()}`);
    if (e.bodyFat) bits.push(`${fmtNum(e.bodyFat)}% fat`);
    MEASUREMENTS.forEach(([k, label]) => { if (e[k]) bits.push(`${label.toLowerCase()} ${fmtNum(dispLen(e[k], e.lenUnit))}`); });
    return `<button class="list-item" data-action="edit-body" data-id="${e.id}"><span class="grow"><b>${fmtDay(e.date)}</b>
      <div class="sub">${esc(bits.join(' · ') || '—')}</div></span><span class="chev">›</span></button>`;
  }).join('');

  const records = [...recs.entries()].map(([id, s]) => ({ e: ex.get(id), s })).filter((r) => r.e)
    .sort((a, b2) => b2.s.loggedAt.localeCompare(a.s.loggedAt));
  const recRows = records.map(({ e, s }) => {
    const extra = isTimed(s) ? '' : s.reps > 1 ? ` · est. 1RM ${fmtNum(Math.round(e1rm(dispW(s), s.reps)))}` : '';
    return `<a class="list-item" href="#/e/${e.id}"><span class="grow"><b>${esc(e.name)}</b>
      <div class="sub" style="color:var(--text-2)">${esc(fmtSet(s))}${extra}</div></span>
      <span class="muted small" style="text-align:right">${fmtDate(s.loggedAt)}${s.manual ? '<br><span class="tag">entered</span>' : ''}</span></a>`;
  }).join('');

  const exCount = ex.size;
  const [st, mw, h, str, reps] = await Promise.all([weekStats(), muscleWeekHtml(), split() ? splitHistory() : null, strengthHtml(), repsWeekHtml()]);
  const splitRows = split() ? split().days.map((d) => {
    const ws = h.workouts.filter((w) => h.eff.get(w.id) === d.id);
    return `<a class="list-item" href="#/split/${d.id}"><i class="split-dot" style="background:${splitColor(d.id)}"></i>
      <span class="grow"><b>${esc(d.name)} day</b><div class="sub">${ws.length ? `${ws.length} session${ws.length === 1 ? '' : 's'} · last ${fmtDate(ws[0].startedAt)}` : 'Not done yet'}</div></span><span class="chev">›</span></a>`;
  }).join('') : '';
  // Three sub-tabs instead of one long scroll. The choice is kept for this app session.
  const tab = PROG_TABS[state.progTab] ? state.progTab : 'training';
  const panes = {
    training: `${goalCardHtml(st)}
      ${reps}
      <div id="str-box">${str}</div>
      <div id="mw-box">${mw}</div>
      ${splitRows ? `<h3>Split days</h3><div class="list">${splitRows}</div>` : ''}`,
    body: `<div class="row"><h3 class="grow" style="margin:8px 0">Body stats</h3><button class="btn" data-action="log-body">＋ Log stats</button></div>
      ${statsHtml}
      ${pts.length >= 2 ? `<h3>Weight over time</h3>${chartHtml(chartState)}` : ''}
      ${entryRows ? `<h3>Recent entries</h3><div class="list">${entryRows}</div>` : '<div class="card muted small">Log your weight, height and body fat to track them over time.</div>'}`,
    records: `<a class="list-item list" href="#/exercises" style="margin-top:4px"><span class="grow"><b>All exercises</b><div class="sub">${exCount} exercises · history, charts, edit</div></span><span class="chev">›</span></a>
      <div class="row" style="margin-top:12px"><h3 class="grow" style="margin:8px 0">Personal records</h3><button class="btn" data-action="add-pr">＋ Add PR</button></div>
      ${recRows ? `<div class="list">${recRows}</div>` : '<div class="card muted small">Your best set for each exercise shows up here automatically. Add PRs from before you used the app with “Add PR”.</div>'}`,
  };
  return `<h1>Progress</h1>
    <div class="seg prog-tabs" role="tablist" aria-label="Progress sections">${Object.entries(PROG_TABS).map(([k, label]) =>
      `<button role="tab" id="pt-${k}" aria-selected="${k === tab}" aria-controls="prog-pane" class="${k === tab ? 'on' : ''}" data-action="prog-tab" data-t="${k}">${label}</button>`).join('')}</div>
    <div id="prog-pane" role="tabpanel" aria-labelledby="pt-${tab}">${panes[tab]}</div>`;
}
const PROG_TABS = { training: 'Training', body: 'Body', records: 'Records' };
afterRender.progress = () => { afterRender.e(); bindChart('str-chart', strChart); };

// ---------- body stats sheet ----------
async function openBodySheet(id) {
  const [e, profile, entries] = await Promise.all([id ? db.get('body', id) : null, loadProfile(), bodyEntries()]);
  const last = entries.find((x) => x.weight);
  const w = e ? dispBodyW(e) : last ? dispBodyW(last) : '';
  const lu = lenUnit();
  const inches = profile.heightCm ? Math.round(profile.heightCm / 2.54) : null;
  const heightFields = unit() === 'kg'
    ? `<input class="text" id="bf-hcm" inputmode="decimal" placeholder="cm" value="${profile.heightCm ? Math.round(profile.heightCm) : ''}">`
    : `<div class="row"><input class="text grow" id="bf-hft" inputmode="numeric" placeholder="ft" value="${inches ? Math.floor(inches / 12) : ''}">
       <input class="text grow" id="bf-hin" inputmode="numeric" placeholder="in" value="${inches ? inches % 12 : ''}"></div>`;
  const hasMeas = e && MEASUREMENTS.some(([k]) => e[k]);
  openSheet(`
    <h2>${e ? 'Edit' : 'Log'} body stats</h2>
    <div class="stack">
      <input class="text" type="date" id="bf-date" value="${e ? new Date(e.date).toLocaleDateString('en-CA') : todayKey()}" max="${todayKey()}">
      <div class="logger" data-scope="form" style="border-radius:14px">
        ${stepperHtml('bw', w === '' ? '' : fmtNum(w), `Weight · ${unit()}`, 'decimal', 'optional', unit() === 'kg' ? 0.1 : 0.2)}
        ${stepperHtml('bfp', e?.bodyFat ? fmtNum(e.bodyFat) : '', 'Body fat · %', 'decimal', 'optional', 0.5)}
      </div>
      <div class="small muted">Height</div>
      ${heightFields}
      <details class="meas" ${hasMeas ? 'open' : ''}><summary>Measurements (${lu}, optional)</summary>
        <div class="meas-grid">${MEASUREMENTS.map(([k, label]) => `<label><span>${label}</span>
          <input class="text" inputmode="decimal" data-meas="${k}" value="${e?.[k] ? fmtNum(dispLen(e[k], e.lenUnit)) : ''}"></label>`).join('')}</div>
      </details>
      <button class="btn primary block" data-action="save-body" data-id="${e?.id || ''}">Save</button>
      ${e ? `<button class="btn danger block" data-action="delete-body" data-id="${e.id}">Delete entry</button>` : ''}
      <button class="btn ghost block" data-action="close-sheet">Cancel</button>
    </div>`);
}

async function saveBody(id) {
  const scope = $('[data-scope="form"]');
  const num = (v) => { const n = parseNum(v); return n > 0 ? Math.round(n * 10) / 10 : null; };
  const weight = num($('input[data-field="bw"]', scope).value);
  const bodyFat = num($('input[data-field="bfp"]', scope).value);
  const meas = Object.fromEntries(MEASUREMENTS.map(([k]) => [k, num($(`[data-meas="${k}"]`).value)]));
  // height → profile
  let heightCm = null;
  if (unit() === 'kg') heightCm = num($('#bf-hcm').value);
  else {
    const ft = parseNum($('#bf-hft').value), inch = parseNum($('#bf-hin').value);
    if (ft || inch) heightCm = Math.round((ft * 12 + inch) * 2.54 * 10) / 10;
  }
  const profile = await loadProfile();
  if (heightCm && heightCm !== profile.heightCm) await saveProfile({ ...profile, heightCm });

  const hasEntry = weight || bodyFat || Object.values(meas).some(Boolean);
  if (!hasEntry && !heightCm) return toast('Enter at least one value');
  const old = id ? await db.get('body', id) : null;
  if (hasEntry) {
    await db.put('body', {
      id: id || uid(), date: dateInputToIso($('#bf-date').value, old?.date),
      weight, unit: unit(), bodyFat, lenUnit: lenUnit(), ...meas, note: old?.note || '',
    });
  } else if (id) await db.del('body', id);
  closeSheet(); buzz(15); toast('Saved'); render();
}

// ---------- manual PR sheet ----------
async function openPrSheet(presetExId = '') {
  const ex = [...(await exercisesMap()).values()].sort((a, b) => a.name.localeCompare(b.name));
  const groups = CATEGORIES.map((c) => [c, ex.filter((e) => (e.category || 'Other') === c)]).filter(([, l]) => l.length);
  openSheet(`
    <h2>Add a personal record</h2>
    <div class="stack">
      <select class="text" id="pr-ex">
        <option value="">Choose exercise…</option>
        ${groups.map(([c, l]) => `<optgroup label="${esc(c)}">${l.map((e) =>
          `<option value="${e.id}" data-type="${exType(e)}" ${e.id === presetExId ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</optgroup>`).join('')}
      </select>
      <div id="pr-fields"></div>
      <input class="text" type="date" id="pr-date" value="${todayKey()}" max="${todayKey()}">
      <input class="text" id="pr-note" placeholder="Note (optional)" autocomplete="off">
      <button class="btn primary block" data-action="save-pr">Save PR</button>
      <button class="btn ghost block" data-action="close-sheet">Cancel</button>
    </div>`);
  drawPrFields();
}
function drawPrFields() {
  const sel = $('#pr-ex'), box = $('#pr-fields');
  if (!sel || !box) return;
  const type = sel.selectedOptions[0]?.dataset.type;
  if (!type) { box.innerHTML = ''; return; }
  const d = type === 'weight' ? { w: 0, r: 1 } : type === 'hold' ? { w: 0, d: 30 } : { d: type === 'time' ? 60 : 20 * 60, dist: 0 };
  box.innerHTML = `<div class="logger" data-scope="form" data-kind="${type}" style="border-radius:14px">${fieldsHtml(type, d)}</div>`;
}
async function savePr() {
  const exId = $('#pr-ex').value;
  if (!exId) return toast('Choose an exercise');
  const vals = readScope($('#pr-fields [data-scope="form"]'));
  const timed = 'd' in vals;
  if (timed ? !vals.d : !vals.r) return toast(timed ? 'Enter a time' : 'Enter reps'); // weight 0 = bodyweight
  const base = { id: uid(), exerciseId: exId, manual: true, loggedAt: dateInputToIso($('#pr-date').value), note: $('#pr-note').value.trim(), unit: unit(), order: 0 };
  await db.put('prs', timed
    ? { ...base, weight: vals.w || 0, reps: 0, duration: vals.d, distance: vals.dist || null, distUnit: distUnit() }
    : { ...base, weight: vals.w, reps: vals.r });
  closeSheet(); buzz(15); toast('PR saved'); render();
}

// ======================================================================
// BODY (3D muscle map)
// ======================================================================
// Recovery colours: hours since a muscle's last work set.
const RECOVERY = [
  { h: 24, c: '#e5533d', label: 'Under 24 h' },
  { h: 48, c: '#f28c38', label: '1–2 days' },
  { h: 72, c: '#f2c94c', label: '2–3 days' },
  { h: 24 * 14, c: '#43a86b', label: 'Recovered' },
  { h: Infinity, c: '#a6a29c', label: 'Not in 2 weeks' },
];
const recoveryBand = (iso) => { const hrs = iso ? (Date.now() - new Date(iso)) / 36e5 : Infinity; return RECOVERY.find((b) => hrs < b.h) || RECOVERY[RECOVERY.length - 1]; };
const bodyMode = () => (ls.get('bodyMode') === 'anatomy' ? 'anatomy' : 'recovery');
async function lastTrained() { // muscle id -> ISO time of its last work set
  const [ex, sets] = await Promise.all([exercisesMap(), db.all('sets')]);
  const idx = musclesForExercises(ex);
  const last = new Map();
  for (const s of sets) {
    if (s.warmup) continue;
    (idx.get(s.exerciseId) || []).forEach(({ id }) => { if ((last.get(id) || '') < s.loggedAt) last.set(id, s.loggedAt); });
  }
  return last;
}
function agoText(iso) {
  if (!iso) return 'Not trained yet';
  const hrs = (Date.now() - new Date(iso)) / 36e5;
  if (hrs < 1) return 'Trained just now';
  if (hrs < 24) return `Trained ${Math.round(hrs)} h ago`;
  const days = Math.floor(hrs / 24);
  return `Trained ${days} day${days === 1 ? '' : 's'} ago`;
}

async function viewBody() {
  const rec = bodyMode() === 'recovery';
  const last = rec ? await lastTrained() : new Map();
  return `<div class="body3d">
      <div class="body-canvas" id="body-canvas"></div>
      <div class="body-top">
        <h1>Muscles</h1>
        <div class="muted small">${rec ? 'Coloured by how recently you trained each muscle' : 'Drag to spin · pinch or scroll to zoom · two fingers to move · tap a muscle'}</div>
        ${rec ? `<div class="rec-legend">${RECOVERY.map((b) => `<span><i style="background:${b.c}"></i>${b.label}</span>`).join('')}</div>` : ''}
      </div>
      <div class="body-ctrls">
        <button class="btn ${rec ? 'on' : ''}" data-action="body-mode" aria-pressed="${rec}">Recovery</button>
        <button class="btn" data-action="body-view" data-v="front">Front</button>
        <button class="btn" data-action="body-view" data-v="back">Back</button>
        <button class="btn" data-action="body-view" data-v="reset">Reset</button>
      </div>
      <div class="body-loading" id="body-loading">Loading 3D model…</div>
      <div class="body-chips">${MUSCLES.map((m) => `<button class="chip" data-action="muscle" data-m="${m.id}">${rec ? `<i class="split-dot" style="background:${recoveryBand(last.get(m.id)).c}"></i>` : ''}${esc(m.name)}</button>`).join('')}</div>
    </div>`;
}
afterRender.body = async () => {
  const el = $('#body-canvas');
  try {
    const mod = await import('./body3d.js');
    if (route().name !== 'body' || !el.isConnected) return;
    const loading = $('#body-loading');
    body3d = mod.mount(el, {
      onSelect: (id) => openMuscle(id),
      onProgress: (f) => { if (loading) loading.textContent = `Loading 3D model… ${Math.round(f * 100)}%`; },
      onReady: () => loading?.remove(),
      onError: () => { if (loading) loading.innerHTML = 'Couldn’t load the 3D model. It needs an internet connection the first time.<br>You can still pick a muscle below.'; },
    });
    applyRecoveryTint();
  } catch (err) {
    const l = $('#body-loading');
    if (l) l.innerHTML = 'The 3D model needs an internet connection the first time it loads.<br>You can still pick a muscle below.';
  }
};

async function applyRecoveryTint() {
  if (!body3d) return;
  if (bodyMode() !== 'recovery') return body3d.tint({});
  const last = await lastTrained();
  body3d?.tint(Object.fromEntries(MUSCLES.map((m) => [m.id, recoveryBand(last.get(m.id)).c])));
}

async function openMuscle(id) {
  const m = musclesById[id];
  if (!m) return;
  body3d?.select(id);
  document.querySelectorAll('.body-chips .chip').forEach((c) => c.classList.toggle('on', c.dataset.m === id));
  const trainedAt = (await lastTrained()).get(id);
  const [ex, sets] = await Promise.all([exercisesMap(), db.all('sets')]);
  const lastDone = new Map();
  sets.forEach((s) => { if ((lastDone.get(s.exerciseId) || '') < s.loggedAt) lastDone.set(s.exerciseId, s.loggedAt); });
  // Every exercise that works this muscle (your own muscle choices included), most recently done first.
  const role = new Map();
  for (const e of ex.values()) {
    const em = exerciseMuscles(e);
    if (em.primary.includes(id)) role.set(e.id, 'primary'); else if (em.secondary.includes(id)) role.set(e.id, 'secondary');
  }
  const list = [...role.keys()].map((x) => ex.get(x)).sort((a, b) => (lastDone.get(b.id) || '').localeCompare(lastDone.get(a.id) || ''));
  const canAdd = !!state.activeId;
  openSheet(`
    <div class="row"><h2 class="grow" style="margin:0">${esc(m.name)}</h2><button class="btn ghost" data-action="close-sheet">Close</button></div>
    <div class="muted small">${esc(m.about)}</div>
    <div class="rec-line"><i style="background:${recoveryBand(trainedAt).c}"></i>${agoText(trainedAt)} · ${recoveryBand(trainedAt).label.toLowerCase()}</div>
    <h3>Exercises</h3>
    <div class="list">${list.map((e) => `<div class="list-item">
        <a class="grow linkish" href="#/e/${e.id}" data-action="close-sheet" style="text-decoration:none"><b>${esc(e.name)}</b>
          <div class="sub">${lastDone.get(e.id) ? `Last done ${fmtDate(lastDone.get(e.id))}` : 'Not logged yet'}${role.get(e.id) === 'secondary' ? ' · secondary' : ''}${e.builtin ? '' : ' · yours'}</div></a>
        ${canAdd ? `<button class="btn" data-action="muscle-add" data-ex="${e.id}" aria-label="Add ${esc(e.name)} to workout">＋</button>` : ''}
      </div>`).join('')}</div>
    ${canAdd ? '' : '<div class="muted small" style="margin-top:6px">Start a workout to add these with one tap.</div>'}
    <h3>Stretches</h3>
    ${m.stretches.map((s) => `<div class="card stretch"><div class="row"><b class="grow">${esc(s.name)}</b><span class="tag">${esc(s.hold)}</span></div>
      <div class="small" style="color:var(--text-2);margin-top:4px">${esc(s.how)}</div></div>`).join('')}
  `, { tall: true });
  $('#sheet-root .sheet').classList.add('muscle-sheet');
}

// ======================================================================
// SETTINGS
// ======================================================================
async function viewSettings() {
  const [workouts, sets] = await Promise.all([db.all('workouts'), db.all('sets')]);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const health = isNative ? await healthAccess().catch(() => 'unavailable') : 'unavailable';
  const watch = isNative ? await watchStatus().catch(() => null) : null;
  const stepOpts = unit() === 'kg' ? [1, 1.25, 2.5, 5] : [2.5, 5, 10];
  const step = weightStep();
  const sp = split();
  const restOpts = [[0, 'Off'], [60, '1:00'], [90, '1:30'], [120, '2:00'], [180, '3:00']];
  return `<button class="btn ghost" data-action="back" data-fallback="#/workout" style="margin-left:-12px">‹ Back</button>
    <h1>Settings</h1>
    <h3>Training split</h3>
    <div class="card">
      ${sp ? `<div class="split-chain">${sp.days.map((d) => `<span><i class="split-dot" style="background:${splitColor(d.id)}"></i>${esc(d.name)}</span>`).join('<b>→</b>')}</div>
        <div class="muted small" style="margin-top:6px">Repeats · usually ${esc(fmtTrainDays(sp.trainDays || []))}</div>`
        : '<div class="muted small">Plan a rotation like Chest → Legs → Arms → Back → Shoulders. The app shows what\'s up next, loads last time\'s exercises and plans days on the calendar.</div>'}
      <button class="btn block ${sp ? '' : 'primary'}" data-action="split-edit" style="margin-top:12px">${sp ? 'Edit split' : 'Set up split'}</button>
    </div>
    <h3>Weekly goal</h3>
    <div class="card row">
      <div class="grow"><b>${weeklyGoal()} day${weeklyGoal() === 1 ? '' : 's'} a week</b>
        <div class="muted small">${settings.weeklyGoal ? 'Set by you' : sp ? 'Matches your usual training days' : 'Default'} · your streak counts the weeks you hit it</div></div>
      <button class="icon-btn goal-step" data-action="goal-step" data-dir="-1" aria-label="Lower goal" ${weeklyGoal() <= 1 ? 'disabled' : ''}>−</button>
      <button class="icon-btn goal-step" data-action="goal-step" data-dir="1" aria-label="Raise goal" ${weeklyGoal() >= 7 ? 'disabled' : ''}>+</button>
    </div>
    <h3>Ghost mode</h3>
    <div class="seg">${[[true, 'On'], [false, 'Off']].map(([v, label]) => `<button class="${ghostOn() === v ? 'on' : ''}" data-action="ghost-mode" data-v="${v}">${label}</button>`).join('')}</div>
    <p class="muted small">While you lift, each exercise shows last time's numbers in gray. When you finish, the recap has a Ghost view that compares each lift with last time as a whole, so the order of your sets doesn't matter.</p>
    ${health === 'unavailable' ? '' : `<h3>Apple Health</h3>
    <div class="seg">${[[true, 'On'], [false, 'Off']].map(([v, label]) => `<button class="${healthOn() === v ? 'on' : ''}" data-action="health" data-v="${v}">${label}</button>`).join('')}</div>
    <p class="muted small">Saves each workout you finish, and activities with a length, to Apple Health. Deleting one here removes it there too. Strenlo doesn't read your health data for this.</p>
    ${healthOn() && health === 'denied' ? '<p class="small">Health access is off, so nothing is being saved. Turn it on in the Health app: your picture → Apps → Strenlo.</p>' : ''}
    ${healthOn() && health !== 'denied' ? '<button class="btn block" data-action="health-past">Add past workouts…</button>' : ''}`}
    ${watch?.installed || watchOn() ? `<h3>Apple Watch</h3>
    <div class="seg">${[[true, 'On'], [false, 'Off']].map(([v, label]) => `<button class="${watchOn() === v ? 'on' : ''}" data-action="watch" data-v="${v}">${label}</button>`).join('')}</div>
    <p class="muted small">Starting a workout opens Strenlo on your watch, with your next set, rest timer, heart rate and calories. Turn the crown to change the weight or reps, and tap to log the set. The watch saves the workout to Apple Health. Strenlo reads heart rate and calories only for these workouts, and they stay on your devices.</p>
    ${watchOn() && watch && !watch.installed ? '<p class="small">Strenlo isn’t on your watch yet. Install it from the Watch app on this iPhone.</p>' : ''}` : ''}
    <h3>Units</h3>
    <div class="seg">${['lb', 'kg'].map((u) => `<button class="${unit() === u ? 'on' : ''}" data-action="unit" data-u="${u}">${u === 'lb' ? 'Pounds (lb)' : 'Kilograms (kg)'}</button>`).join('')}</div>
    <p class="muted small">Past sets keep the unit they were logged in and are converted for display.</p>
    <h3>Rest timer</h3>
    <div class="seg">${restOpts.map(([v, label]) => `<button class="${(settings.restSec || 0) === v ? 'on' : ''}" data-action="rest-len" data-v="${v}">${label}</button>`).join('')}</div>
    <p class="muted small">Counts down after each set you log, at the top of the workout screen. To give an exercise its own rest, open it and tap Edit. Tap +30s or Skip rest any time.${isNative ? ' If your phone is locked, a notification tells you when it’s time, and your Lock Screen and Apple Watch show the countdown and your next set. You can turn these off in iPhone Settings → Apps → Strenlo.' : ''}</p>
    <h3>Weight +/− step</h3>
    <div class="seg">${stepOpts.map((v) => `<button class="${v === step ? 'on' : ''}" data-action="step-size" data-v="${v}">${v} ${unit()}</button>`).join('')}</div>
    <h3>Backup</h3>
    <div class="stack">
      <button class="btn block primary" data-action="export-json">Export backup (JSON)</button>
      <button class="btn block" data-action="import-json">Import backup…</button>
      <button class="btn block" data-action="export-csv">Export CSV (spreadsheet)</button>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
    </div>
    <p class="muted small">Your data lives only on this device. Export a backup regularly and keep it somewhere safe (Files, iCloud Drive, Google Drive, email to yourself). Importing merges with what's here; nothing is overwritten except entries with the same id.</p>
    <h3>Storage</h3>
    <div class="card small">
      <div>${workouts.length} workouts · ${sets.length} sets</div>
      <div class="muted">${isNative ? 'A safety copy is saved on this iPhone after every change, and it’s included when your iPhone backs up. Deleting the app deletes both.' : persisted ? 'Persistent storage granted — the browser won’t clear it to save space.' : 'Storage may be cleared by the browser under pressure.'}</div>
      ${isNative || persisted ? '' : '<button class="btn block" data-action="persist" style="margin-top:10px">Ask to keep data permanently</button>'}
    </div>
    <h3>Theme</h3>
    <div class="seg">${Object.entries(THEMES).map(([t, label]) =>
      `<button class="${(ls.get('theme') || 'fitness') === t ? 'on' : ''}" data-action="theme" data-t="${t}">${label}</button>`).join('')}</div>
    <p class="muted small">Fitness is the black look with bold cards. Auto matches your phone's light or dark mode.</p>
    ${isNative ? '' : `<h3>Screen fit</h3>
    <div class="card small stack">
      <div>Leave this on Auto. The other options are workarounds kept for troubleshooting; they change right away.</div>
      <div class="seg fit-seg">${Object.entries(FIT_MODES).map(([m, label]) =>
        `<button class="${(ls.get('fitMode') || 'auto') === m ? 'on' : ''}" data-action="fit-mode" data-m="${m}">${label}</button>`).join('')}</div>
      <div class="muted" id="display-info">${displayInfoText()}</div>
    </div>`}
    <h3>Danger zone</h3>
    <button class="btn danger block" data-action="erase">Erase all data</button>
    <div class="about">${WORDMARK}<p class="muted small">${APP_VERSION} · works offline · no account, no tracking</p></div>`;
}
function displayInfoText() {
  const i = displayInfo();
  return `App ${i.version} · ${i.mode}<br>Screen ${i.screen} · viewport ${i.viewport} · visual ${i.visual}<br>Safe area ${i.safe} · bar ends at ${i.navBottom}`;
}

function download(filename, text, type) {
  if (isNative) return shareFile(filename, text).catch((err) => toast(err?.message || 'Export failed'));
  const blob = new Blob([text], { type });
  const file = new File([blob], filename, { type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    return navigator.share({ files: [file], title: filename }).catch(() => {});
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const stamp = () => new Date().toLocaleDateString('en-CA');

// ======================================================================
// ACTIONS (one delegated click handler)
// ======================================================================
const actions = {
  'str-view': (el) => { state.strView = el.dataset.v; drawStrength(); },
  'mw-week': async (el) => { state.mwOffset = Number(el.dataset.o); const card = await muscleWeekHtml(); const box = $('#mw-box'); if (box) box.innerHTML = card; },
  'goal-sheet': () => openGoalSheet(),
  'goal-set': async (el) => { await saveSettings({ weeklyGoal: Number(el.dataset.v) }); buzz(8); closeSheet(); toast(`Goal: ${el.dataset.v} day${el.dataset.v === '1' ? '' : 's'} a week`); render(); },
  'goal-step': async (el) => { await saveSettings({ weeklyGoal: Math.min(7, Math.max(1, weeklyGoal() + Number(el.dataset.dir))) }); render(); },
  theme: (el) => { ls.set('theme', el.dataset.t); applyTheme(); render(); },
  // history
  'hist-mode': (el) => { ls.set('historyMode', el.dataset.m); render(); },
  'cal-move': (el) => {
    const step = Number(el.dataset.step);
    if (!step) state.calMonth = null;
    else {
      const [y, m] = (state.calMonth || new Date().toLocaleDateString('en-CA').slice(0, 7)).split('-').map(Number);
      state.calMonth = new Date(y, m - 1 + step, 1).toLocaleDateString('en-CA').slice(0, 7);
    }
    drawCalendar();
  },
  'cal-day': (el) => openCalendarDay(el.dataset.d),
  'cal-plan': (el) => openPlannedDay(el.dataset.d),
  'hist-cal': () => { ls.set('historyMode', 'calendar'); state.calMonth = null; location.hash = '#/history'; },
  // split
  'split-edit': () => openSplitSheet(),
  'split-add': () => { readSplitInputs(); state.splitDraft.days.push({ id: uid(), name: '' }); drawSplitEditor(); $('#split-ed input[data-split-name]:last-of-type')?.focus(); },
  'split-del': (el) => { readSplitInputs(); state.splitDraft.days = state.splitDraft.days.filter((d) => d.id !== el.dataset.id); drawSplitEditor(); },
  'split-up': (el) => {
    readSplitInputs();
    const ds = state.splitDraft.days, i = ds.findIndex((d) => d.id === el.dataset.id);
    if (i > 0) [ds[i - 1], ds[i]] = [ds[i], ds[i - 1]];
    drawSplitEditor();
  },
  'split-wd': (el) => {
    readSplitInputs();
    const wd = Number(el.dataset.wd), t = state.splitDraft.trainDays;
    state.splitDraft.trainDays = t.includes(wd) ? t.filter((x) => x !== wd) : [...t, wd];
    drawSplitEditor();
  },
  'split-save': async () => {
    readSplitInputs();
    const days = state.splitDraft.days.map((d) => ({ ...d, name: d.name.trim() })).filter((d) => d.name);
    if (!days.length) return toast('Add at least one day');
    await saveSettings({ split: { days, trainDays: state.splitDraft.trainDays } });
    closeSheet(); toast('Split saved'); render();
  },
  'split-clear': async () => {
    if (!(await confirmSheet({ title: 'Turn off your split?', body: 'Past workouts keep their day labels in the backup, but the plan and Up next card go away.', ok: 'Turn off', danger: true }))) return;
    await saveSettings({ split: null }); toast('Split turned off'); render();
  },
  'split-skip': async () => {
    const sp = split(), cur = nextSplitDay(await splitHistory());
    const after = sp.days[(sp.days.indexOf(cur) + 1) % sp.days.length];
    await saveSettings({ split: { ...sp, skipTo: { dayId: after.id, at: nowIso() } } });
    toast(`Skipped ${cur.name}. Next up: ${after.name}`, { label: 'Undo', fn: async () => { await saveSettings({ split: { ...sp } }); render(); } });
    render();
  },
  'cal-empty': (el) => openActivitySheet({ date: el.dataset.d }),
  'act-new': (el) => openActivitySheet({ date: el.dataset.d || null }),
  'act-edit': (el) => openActivitySheet({ id: el.dataset.id }),
  'act-pick': (el) => {
    document.querySelectorAll('.act-chips .chip').forEach((c) => c.classList.toggle('on', c === el));
    $('#act-name').value = el.dataset.n;
  },
  'act-int': (el) => { el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el && !b.classList.contains('on'))); },
  'act-save': (el) => saveActivity(el.dataset.id || null),
  'act-delete': async (el) => {
    const w = await db.get('workouts', el.dataset.id);
    if (!w) return;
    await db.del('workouts', w.id);
    healthRemove(w.id);
    closeSheet(); render();
    toast('Activity deleted', { label: 'Undo', fn: async () => { await db.put('workouts', w); healthUpdate(w); render(); } });
  },
  'tag-split': async (el) => {
    const w = await db.get('workouts', el.dataset.id);
    w.splitDay = w.splitDay === el.dataset.day ? null : el.dataset.day;
    await db.put('workouts', w); healthUpdate(w); render();
  },
  // progress
  'log-body': () => openBodySheet(),
  'edit-body': (el) => openBodySheet(el.dataset.id),
  'save-body': (el) => saveBody(el.dataset.id),
  'delete-body': async (el) => {
    const e = await db.get('body', el.dataset.id);
    await db.del('body', el.dataset.id);
    closeSheet(); render();
    toast('Entry deleted', { label: 'Undo', fn: async () => { await db.put('body', e); render(); } });
  },
  'add-pr': (el) => openPrSheet(el.dataset.ex || ''),
  'save-pr': () => savePr(),
  'delete-pr': async (el) => {
    const p = await db.get('prs', el.dataset.id);
    await db.del('prs', el.dataset.id);
    render();
    toast('PR removed', { label: 'Undo', fn: async () => { await db.put('prs', p); render(); } });
  },
  // body map
  muscle: (el) => openMuscle(el.dataset.m),
  'body-view': (el) => body3d?.view(el.dataset.v),
  'body-mode': () => {
    ls.set('bodyMode', bodyMode() === 'recovery' ? 'anatomy' : 'recovery');
    body3d?.dispose(); body3d = null; // rebuild the page; the cached model reloads quickly
    render();
  },
  'muscle-add': async (el) => {
    const wo = await db.get('workouts', state.activeId);
    if (!wo) return toast('Start a workout first');
    wo.exerciseOrder = wo.exerciseOrder || [];
    if (!wo.exerciseOrder.includes(el.dataset.ex)) wo.exerciseOrder.push(el.dataset.ex);
    await db.put('workouts', wo);
    state.focusEx = el.dataset.ex;
    el.textContent = '✓'; el.disabled = true; buzz(12);
    toast('Added to your workout');
  },
  'fit-mode': (el) => {
    ls.set('fitMode', el.dataset.m);
    fitScreen();
    el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
    requestAnimationFrame(() => { const d = $('#display-info'); if (d) d.innerHTML = displayInfoText(); });
  },
  'close-sheet': () => { closeSheet(); confirmSheet.resolve?.(false); confirmSheet.resolve = null; },
  'confirm-yes': () => { const r = confirmSheet.resolve; confirmSheet.resolve = null; closeSheet(); r?.(true); },
  'toast-act': () => { $('#toast').classList.remove('show'); toast.action?.(); },
  back: (el) => { if (history.length > 1) history.back(); else location.hash = el.dataset.fallback; },

  start: (el) => startWorkout(el.dataset.day),
  continue: async (el) => { setActive(el.dataset.id); if (route().name !== 'workout') location.hash = '#/workout'; else render(); },
  finish: () => finishWorkout(state.activeId),
  'finish-other': (el) => finishWorkout(el.dataset.id),
  'add-ex': () => openPicker(),
  pick: (el) => (state.swapFor ? swapInWorkout(state.swapFor, el.dataset.ex) : addToWorkout(el.dataset.ex)),
  'create-ex': async (el) => {
    const name = $('#pick-q').value, type = el.dataset.type || 'weight';
    const e = await createExercise(name, guessType(name) === 'cardio' ? 'Cardio' : 'Other', type);
    if (e) { toast(`Added “${e.name}”`); if (state.swapFor) swapInWorkout(state.swapFor, e.id); else addToWorkout(e.id); }
  },
  focus: async (el) => { state.focusEx = el.dataset.ex; await render(); dropIn($('.ex-card.focused .logger')); },
  'remove-ex': async (el, ev) => {
    ev.stopPropagation();
    const wo = await db.get('workouts', state.activeId);
    wo.exerciseOrder = (wo.exerciseOrder || []).filter((x) => x !== el.dataset.ex);
    tidySupersets(wo);
    await db.put('workouts', wo);
    closeSheet(); render();
  },
  'ex-menu': (el, ev) => { ev.stopPropagation(); openExMenu(el.dataset.ex); },
  'ex-swap': (el) => openPicker({ swapFor: el.dataset.ex }),
  'ss-link': async (el) => {
    const w = await db.get('workouts', state.activeId);
    const order = [...(w.exerciseOrder || [])];
    (await workoutSets(w.id)).forEach((s) => { if (!order.includes(s.exerciseId)) order.push(s.exerciseId); });
    if (order.length !== (w.exerciseOrder || []).length) w.exerciseOrder = order;
    const a = el.dataset.ex, b = order[order.indexOf(a) + 1];
    if (!b) return;
    const groups = w.supersets || [];
    const ga = groups.find((g) => g.includes(a)), gb = groups.find((g) => g.includes(b));
    const merged = [...new Set([...(ga || [a]), ...(gb || [b])])].sort((x, y) => order.indexOf(x) - order.indexOf(y));
    w.supersets = [...groups.filter((g) => g !== ga && g !== gb), merged];
    tidySupersets(w);
    await db.put('workouts', w);
    closeSheet(); buzz(10); render();
  },
  'ss-unlink': async (el) => {
    const w = await db.get('workouts', state.activeId);
    w.supersets = (w.supersets || []).map((g) => g.filter((x) => x !== el.dataset.ex));
    tidySupersets(w);
    await db.put('workouts', w);
    closeSheet(); render();
  },
  step: (el) => {
    const scope = el.closest('[data-scope]');
    const f = el.dataset.field, dir = Number(el.dataset.dir);
    const input = $(`input[data-field="${f}"]`, scope);
    const before = input.value;
    if (f === 'd') {
      const stepS = scope.dataset.kind === 'cardio' ? 60 : scope.dataset.kind === 'hold' ? 5 : 15;
      const cur = parseDur(input.value, scope.dataset.kind === 'cardio');
      input.value = fmtDur(Math.max(0, roundTo(cur, stepS) + dir * stepS));
    } else {
      const stepV = el.dataset.step ? Number(el.dataset.step) : f === 'w' ? weightStep() : f === 'dist' ? 0.1 : 1;
      const next = Math.max(0, parseNum(input.value) + dir * stepV);
      input.value = fmtNum(Math.round(next * 100) / 100);
    }
    rollNumber(input, before, dir);
    if (isDraftScope(scope.dataset.scope)) { state.drafts[scope.dataset.scope] = readScope(scope); refreshLogLabel(scope); nextSetChanged(scope); }
    buzz(5);
  },
  log: (el) => logSet(el.dataset.ex, readScope(el.closest('[data-scope]'))),
  repeat: async (el) => {
    const exId = el.dataset.ex;
    const mine = (await workoutSets(state.activeId)).filter((s) => s.exerciseId === exId);
    const src = mine[mine.length - 1] || (await exerciseSessions(exId)).find((h) => h.workoutId !== state.activeId)?.sets[0];
    if (src) logSet(exId, setFromSource(src));
  },
  timer: async (el) => {
    const exId = el.dataset.ex;
    if (state.timer?.exId === exId) {
      const secs = Math.round((Date.now() - state.timer.start) / 1000);
      state.timer = null;
      const scope = el.closest('[data-scope]');
      if (scope.dataset.kind === 'time' && secs >= 1) { await logSet(exId, { d: secs, dist: 0 }); return; }
      if (scope.dataset.kind === 'hold' && secs >= 1) { await logSet(exId, { ...readScope(scope), d: secs, dist: 0 }); return; }
      state.drafts[exId] = { ...readScope(scope), d: secs }; // cardio: fill time, then add distance and log
      buzz(15);
      return render();
    }
    state.timer = { exId, start: Date.now() };
    buzz(15);
    render();
  },
  rate: async (el) => {
    const box = el.closest('.rating');
    const w = await db.get('workouts', box.dataset.wid);
    if (!w) return;
    const k = el.dataset.k, v = Number(el.dataset.v);
    w[k] = w[k] === v ? null : v; // tap again to clear
    await db.put('workouts', w);
    box.querySelectorAll(`[data-k="${k}"]`).forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === w[k]));
    if (k === 'effort') $('[data-cap="effort"]', box).textContent = effortCaption(w.effort);
    buzz(8);
    if (box.closest('.sheet')) render(); // refresh cards behind the summary sheet
  },
  'pick-muscle': (el) => { // none → primary → secondary → none
    const r = { '': 'p', p: 's', s: '' }[el.dataset.r || ''];
    el.dataset.r = r;
    el.className = `mp-chip ${r ? `r-${r}` : ''}`;
    el.innerHTML = `${esc(musclesById[el.dataset.m].name)}${r ? `<small>${r === 'p' ? '1st' : '2nd'}</small>` : ''}`;
    el.setAttribute('aria-label', `${musclesById[el.dataset.m].name}: ${r ? MUSCLE_ROLE[r] : 'not worked'}`);
    buzz(6);
  },
  'muscles-reset': (el) => { // back to the suggested muscles (from the list or the name)
    const name = $('#exf-name').value.trim();
    const id = $('#sheet-root [data-action="save-ex"]')?.dataset.id;
    const builtin = id && id.startsWith('ex_');
    $('#exf-muscles').outerHTML = musclePickerHtml(exerciseMuscles({ id, name, builtin }));
    el.remove();
  },
  'pick-type': (el) => el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el)),
  'edit-set': (el) => { if (!swipe.suppressClick) openEditSet(el.dataset.set); },
  'save-set': async (el) => {
    const s = await db.get('sets', el.dataset.set);
    const d = readScope($('[data-scope="edit"]'));
    if (isTimed(s)) {
      if (!d.d) return toast('Time must be more than 0');
      s.duration = d.d;
      if (d.w != null && Math.abs(d.w - (s.weight > 0 ? dispW(s) : 0)) > 0.001) { s.weight = d.w; s.unit = unit(); }
      // Store distance in the current unit only if it changed (avoid rounding drift).
      if (Math.abs(d.dist - dispDist(s)) > 0.001) { s.distance = d.dist || null; s.distUnit = distUnit(); }
    } else {
      if (!d.r) return toast('Reps must be at least 1');
      if (Math.abs(d.w - dispW(s)) > 0.001) { s.weight = d.w; s.unit = unit(); }
      s.reps = d.r;
    }
    const warm = $('.sheet [data-action="toggle-warm"]')?.classList.contains('on');
    if (warm) s.warmup = true; else delete s.warmup;
    await db.put('sets', s);
    if (s.workoutId === state.activeId && !s.warmup) state.drafts[s.exerciseId] = setFromSource(s);
    closeSheet(); buzz(10); render();
  },
  'delete-set': (el) => removeSet(el.dataset.set),
  'toggle-warm': (el) => { el.classList.toggle('on'); el.setAttribute('aria-pressed', el.classList.contains('on')); },
  'rest-add': () => {
    const r = $('#rest');
    if (!r) return;
    state.restExtra[r.dataset.set] = (state.restExtra[r.dataset.set] || 0) + 30;
    r.dataset.goal = Number(r.dataset.goal) + 30;
    buzz(8); tickRest(); syncRest();
  },
  'rest-skip': () => { const r = $('#rest'); if (r) { state.restSkip = r.dataset.set; keepPlace(() => r.remove()); buzz(8); syncRest(); } },
  'rest-next': () => $('.log-btn')?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
  'warmup-mode': (el) => {
    const id = el.dataset.ex;
    if (state.warmup.has(id)) state.warmup.delete(id); else state.warmup.add(id);
    buzz(8); render();
  },
  'delete-workout': async (el) => {
    const ok = await confirmSheet({ title: 'Delete this workout?', body: 'All its sets will be removed. This can’t be undone (unless you have a backup).', ok: 'Delete workout', danger: true });
    if (!ok) return;
    const gone = await db.get('workouts', el.dataset.id);
    await deleteWorkout(el.dataset.id);
    if (!gone?.watch) healthRemove(el.dataset.id);
    deleteOnWatch(gone).catch(watchFailed);
    if (gone && !gone.endedAt) endOnWatch(gone.id, { discard: true }).catch(watchFailed);
    if (state.activeId === el.dataset.id) setActive(null);
    location.hash = '#/history';
    toast('Workout deleted');
  },

  'new-ex': () => openExerciseForm(null, state.exFilter.trim()),
  'edit-ex': async (el) => openExerciseForm(await db.get('exercises', el.dataset.id)),
  'save-ex': async (el) => {
    const name = $('#exf-name').value.trim(), category = $('#exf-cat').value;
    const type = $('#exf-type .on')?.dataset.type || 'weight';
    const picked = readMusclePicker(), rest = readRestPicker();
    if (!name) return toast('Give it a name');
    if (el.dataset.id) {
      const e = await db.get('exercises', el.dataset.id);
      await db.put('exercises', withMuscles(withRest({ ...e, name, category, type }, rest), picked));
      delete state.drafts[e.id];
    } else {
      const made = await createExercise(name, category, type);
      const choseMuscles = picked.primary.length || picked.secondary.length;
      if (made && (choseMuscles || rest !== undefined)) {
        const full = rest === undefined ? made : withRest(made, rest);
        await db.put('exercises', choseMuscles ? withMuscles(full, picked) : full);
      }
      state.exFilter = '';
    }
    closeSheet(); toast('Saved'); render();
  },
  'delete-ex': async (el) => {
    const n = (await db.byIndex('sets', 'exerciseId', el.dataset.id)).length;
    const ok = await confirmSheet({ title: 'Delete exercise?', body: n ? `This also deletes the ${n} set${n === 1 ? '' : 's'} logged for it.` : '', ok: 'Delete', danger: true });
    if (!ok) return;
    await deleteExercise(el.dataset.id);
    location.hash = '#/exercises';
  },

  'prog-tab': (el) => { state.progTab = el.dataset.t; ss.set('progTab', el.dataset.t); buzz(5); render().then(() => { view().scrollTop = 0; }); },
  watch: async (el) => {
    buzz(8);
    if (el.dataset.v !== 'true') { await saveSettings({ watch: false }); return render(); }
    try {
      const access = await turnOnWatch();
      await render();
      toast(access === 'granted' ? 'On. Your next workout opens Strenlo on your watch.' : 'Allow Strenlo to save workouts in the Health app: your picture → Apps → Strenlo.');
    } catch (err) { watchFailed(err); toast('Couldn’t turn this on. Try again.'); }
  },
  health: async (el) => {
    buzz(8);
    if (el.dataset.v !== 'true') { await saveSettings({ health: false }); return render(); }
    try {
      const access = await turnOnHealth();
      await render();
      if (access === 'granted') return offerPastWorkouts();
      toast('Health access is off. Turn it on in the Health app: your picture → Apps → Strenlo.');
    } catch (err) { healthFailed(err); }
  },
  'health-past': () => offerPastWorkouts(),
  'ghost-mode': async (el) => { await saveSettings({ ghost: el.dataset.v === 'true' }); buzz(8); render(); },
  'recap-tab': (el) => { // Recap ↔ Ghost on the end-of-workout screens
    const root = el.closest('.sheet') || view();
    root.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== el.dataset.t; });
    root.querySelectorAll('.recap-seg button').forEach((b) => { const on = b.dataset.t === el.dataset.t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    buzz(8);
    root.querySelector('.recap-seg')?.scrollIntoView({ block: 'nearest' });
  },
  'rest-own': (el) => {
    const box = $('#exf-rest');
    const now = restGoal(readRestPicker()), dir = Number(el.dataset.dir);
    // Land on whole steps, so 2:10 goes to 2:15 or 2:00.
    const next = dir > 0 ? Math.floor(now / REST_STEP + 1) * REST_STEP : Math.ceil(now / REST_STEP - 1) * REST_STEP;
    box.dataset.v = dir ? Math.min(REST_MAX, Math.max(0, next)) : '';
    box.innerHTML = restPickerHtml(readRestPicker());
    buzz(8);
  },
  'rest-len': async (el) => { await saveSettings({ restSec: Number(el.dataset.v) }); buzz(8); render(); },
  unit: async (el) => { await saveSettings({ unit: el.dataset.u }); state.drafts = {}; render(); },
  'step-size': async (el) => { await saveSettings(unit() === 'kg' ? { stepKg: +el.dataset.v } : { stepLb: +el.dataset.v }); render(); },
  'export-json': async () => download(`strenlo-backup-${stamp()}.json`, JSON.stringify(await exportJson(), null, 1), 'application/json'),
  'export-csv': async () => download(`strenlo-sets-${stamp()}.csv`, await exportCsv(), 'text/csv'),
  'import-json': () => $('#import-file').click(),
  persist: async () => {
    const ok = await navigator.storage?.persist?.();
    toast(ok ? 'Storage will be kept' : 'Browser declined — install the app to the home screen and try again');
    render();
  },
  erase: async () => {
    const ok = await confirmSheet({ title: 'Erase everything?', body: `Deletes every workout, set and custom exercise on this device. Export a backup first if you might want it.${healthOn() ? ' Workouts already in Apple Health stay there.' : ''}`, ok: 'Erase all data', danger: true });
    if (!ok) return;
    await eraseAll();
    const copyLeft = await eraseAutoBackup().then(() => false, (err) => { console.warn('erase', err); return true; });
    await ensureSeed(); await loadSettings();
    setActive(null); state.drafts = {};
    toast(copyLeft ? 'Data erased, but its safety copy couldn’t be deleted. Try erasing again.' : 'All data erased'); render();
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  const link = ev.target.closest('a[href]');
  if (link && link !== el && el.contains(link)) return; // a link inside an actionable card wins
  if (el.tagName === 'A' && el.dataset.action === 'close-sheet') { closeSheet(); return; } // let the link navigate
  ev.preventDefault();
  fn(el, ev);
});

// Keep the logger draft in sync with typed values; select-all on focus for fast overwrite.
document.addEventListener('input', (ev) => {
  const scope = ev.target.closest?.('.logger[data-scope]');
  if (scope && isDraftScope(scope.dataset.scope)) { state.drafts[scope.dataset.scope] = readScope(scope); refreshLogLabel(scope); nextSetChanged(scope); }
});
document.addEventListener('focusin', (ev) => { if (ev.target.matches?.('.field input')) setTimeout(() => ev.target.select(), 0); });
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.target.matches?.('.logger input')) {
    ev.target.blur();
    $('[data-action="log"], [data-action="save-set"]', ev.target.closest('.logger').parentElement)?.click();
  }
  if (ev.key === 'Escape') actions['close-sheet']();
});
document.addEventListener('change', async (ev) => {
  if (ev.target.id === 'pr-ex') return drawPrFields();
  if (ev.target.id === 'str-lift') { state.strView = ev.target.value ? `ex:${ev.target.value}` : 'all'; return drawStrength(); }
  if (ev.target.id !== 'import-file') return;
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const res = await importJson(JSON.parse(await file.text()));
    toast(`Imported ${res.workouts} workouts, ${res.sets} sets`);
    render();
  } catch (err) {
    toast(err.message || 'Import failed');
  }
});

// ---------- swipe left on a set row to delete ----------
const swipe = { row: null, x: 0, y: 0, dx: 0, active: false, suppressClick: false };
document.addEventListener('pointerdown', (ev) => {
  const row = ev.target.closest('.set-row');
  if (!row || ev.button > 0) return;
  Object.assign(swipe, { row, x: ev.clientX, y: ev.clientY, dx: 0, active: false, suppressClick: false });
});
document.addEventListener('pointermove', (ev) => {
  if (!swipe.row) return;
  const dx = ev.clientX - swipe.x, dy = ev.clientY - swipe.y;
  if (!swipe.active) {
    if (Math.abs(dy) > 10) { swipe.row = null; return; }
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { swipe.active = true; swipe.row.classList.add('dragging'); }
  }
  if (swipe.active) { swipe.dx = Math.min(0, dx); swipe.row.style.transform = `translateX(${swipe.dx}px)`; }
});
const endSwipe = () => {
  const { row, active, dx } = swipe;
  swipe.row = null;
  if (!row || !active) return;
  swipe.suppressClick = true;
  setTimeout(() => { swipe.suppressClick = false; }, 50);
  row.classList.remove('dragging');
  if (dx < -Math.min(110, row.offsetWidth * 0.3)) {
    row.style.transform = 'translateX(-100%)';
    setTimeout(() => removeSet(row.dataset.set), 150);
  } else row.style.transform = '';
};
document.addEventListener('pointerup', endSwipe);
document.addEventListener('pointercancel', endSwipe);

// ---------- live timers ----------
// The header's "last set … ago" line. Rendered and ticked with the same text so its size never jumps.
function sinceText(iso) { return iso ? ` · last set ${fmtClock(Date.now() - new Date(iso))} ago` : ''; }
function tick() {
  const t = $('#timer');
  if (t) t.textContent = fmtClock(Date.now() - new Date(t.dataset.start));
  const s = $('#since');
  if (s?.dataset.last) s.textContent = sinceText(s.dataset.last);
  const sw = $('#sw');
  if (sw && state.timer) sw.textContent = fmtDur((Date.now() - state.timer.start) / 1000);
  tickRest();
  tickLive();
}
// Live heart rate from the watch. It goes away if the watch stops sending.
function tickLive() {
  const el = $('#live-hr'), l = state.live;
  if (!el) return;
  const hide = !l || l.id !== state.activeId || Date.now() - l.at > 20000;
  if (el.hidden !== hide) keepPlace(() => { el.hidden = hide; });
  if (!el.hidden) el.innerHTML = `<b>♥ ${l.hr}</b> bpm${l.kcal ? ` · ${l.kcal} kcal` : ''}`;
}
setInterval(tick, 1000);
// Leaving: send a last-second weight change before iOS pauses the page. Coming back: notifications may
// have just been allowed in iPhone Settings.
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); checkWatch(); } syncRest(); });

// ---------- boot ----------
window.addEventListener('hashchange', () => { closeSheet(); render(); view().scrollTop = 0; });

// ---------- bottom-bar fit (see Settings → Display) ----------
// iOS home-screen apps can under-report the viewport height by the status bar,
// leaving a gap under the nav. The user can pick which workaround looks right.
export const APP_VERSION = 'v30';
const FIT_MODES = { auto: 'Auto', standard: 'Off', screen: 'Stretch A', inset: 'Stretch B', fill: 'Fill' };
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
// ---------- theme ----------
// 'fitness' (the default) is the black, high-contrast look; it is a dark theme with data-look="fitness" on top.
// 'auto' follows the phone's light/dark setting. index.html runs the same check before first paint.
const THEMES = { fitness: 'Fitness', auto: 'Auto', light: 'Light', dark: 'Dark' };
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const pref = ls.get('theme') || 'fitness';
  const fit = pref === 'fitness';
  const dark = fit || pref === 'dark' || (pref !== 'light' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (fit) document.documentElement.dataset.look = 'fitness'; else delete document.documentElement.dataset.look;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', fit ? '#000000' : dark ? '#121110' : '#f2f1ef');
  statusBar(dark);
}
// v15 introduced the Fitness look: switch everyone to it once. Settings → Theme switches back.
if (!ls.get('fitnessLook')) { ls.set('fitnessLook', '1'); ls.set('theme', 'fitness'); }
darkQuery.addEventListener?.('change', applyTheme);

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function fitScreen() {
  const root = document.documentElement;
  root.style.setProperty('--screen-h', `${screen.height}px`);
  let mode = ls.get('fitMode') || 'auto';
  // Auto = no workaround: with the solid status bar the app's window already reaches the bottom edge.
  if (mode === 'auto') mode = 'standard';
  Object.keys(FIT_MODES).forEach((m) => root.classList.toggle(`fit-${m}`, m === mode));
}
function displayInfo() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const info = {
    version: APP_VERSION,
    mode: isStandalone() ? 'home screen' : 'browser',
    screen: `${screen.width}×${screen.height}`,
    viewport: `${innerWidth}×${innerHeight}`,
    visual: window.visualViewport ? `${Math.round(visualViewport.height)}` : '—',
    safe: `top ${parseFloat(cs.paddingTop)} · bottom ${parseFloat(cs.paddingBottom)}`,
    navBottom: Math.round($('.tabbar').getBoundingClientRect().bottom),
  };
  probe.remove();
  return info;
}
fitScreen();
window.addEventListener('resize', fitScreen);

async function boot() {
  applyTheme();
  await copyOldData();
  const restored = await restoreIfCleared().catch((err) => { console.warn('restore', err); return null; });
  await ensureSeed();
  await loadSettings();
  await startAutoBackup();
  // First launch from the home screen: ask the browser to keep our data.
  if (matchMedia('(display-mode: standalone)').matches) navigator.storage?.persist?.().catch(() => {});
  await render();
  appReady();
  // Summaries that came in while the app was closed. The delay gives one that's on its way time to arrive.
  checkWatch();
  if (isNative) setTimeout(checkWatch, 20000);
  if (restored) toast(`Restored ${restored.workouts} workout${restored.workouts === 1 ? '' : 's'} from this iPhone’s safety copy`);
}
// iOS shows :active on buttons only when the page listens for touches.
document.addEventListener('touchstart', () => {}, { passive: true });

boot().catch((err) => {
  appReady();
  view().innerHTML = `<div class="empty">Couldn't open the database.<br><small>${esc(err?.message || err)}</small></div>`;
});

if (!isNative && 'serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller; // false on the very first install
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'activated' && hadController)
            toast('App updated', { label: 'Reload', fn: () => location.reload() });
        });
      });
    }).catch(() => {});
  });
}

// expose for debugging in the console
window.strenlo = { db, render, state, convert, get body3d() { return body3d; } };
