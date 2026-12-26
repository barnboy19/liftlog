# LiftLog

A fast, offline workout tracker that installs to your phone's home screen. You log exercises as sets of weight × reps, and every set is timestamped. All data stays on your device in IndexedDB. There's no account and no server.

Plain HTML/CSS/JS with no build step for the web app. The one dependency is [Three.js](https://threejs.org) for the 3D body map, loaded from a pinned CDN URL the first time you open the Body tab and cached for offline use after that.

```
index.html            app shell + bottom nav
manifest.webmanifest  PWA manifest (standalone, dark)
sw.js                 offline service worker
css/app.css           styles
js/db.js              tiny IndexedDB wrapper
js/data.js            seed exercises, queries, formatting, backup
js/app.js             screens and interactions
js/body3d.js          3D anatomy viewer (Three.js)
models/muscles.glb    sculpted 3D muscle model (CC BY-SA 4.0, see models/LICENSE.md)
js/muscles.js         muscle groups: exercises and stretches
js/native.js          iPhone app features (does nothing in a browser)
js/autobackup.js      iPhone app: safety copy of your data
js/health.js          iPhone app: saves workouts to Apple Health
ios/                  Xcode project for the iPhone app
icons/                app icons (regenerate: python3 tools/make_icons.py)
tools/serve.py        local dev server with caching turned off
```

## Run it locally

From this folder:

```bash
python3 tools/serve.py
```

It's a static file server that turns off browser caching, so your edits show up when you reload. Plain `python3 -m http.server` also works, but the browser may keep serving old JavaScript files.

Then open http://localhost:5173. Service workers only run on `localhost` or HTTPS, so opening `index.html` as a file won't work.

**While developing:** the service worker serves files from its cache, so your edits won't show up on reload. In Chrome DevTools → Application → Service Workers, tick **Update on reload**, or bump `VERSION` in `sw.js`.

## iPhone app

The same code also builds as a native iPhone app. See [docs/IOS.md](docs/IOS.md) for running it on your phone and what's left before the App Store.

## Deploy (free, HTTPS)

Your phone needs an HTTPS URL to install the app. Pick one:

### Netlify (easiest, no git needed)
1. Go to https://app.netlify.com/drop and sign in.
2. Drag this whole folder onto the page.
3. You get a URL like `https://something.netlify.app`. Rename it under **Site configuration → Change site name**.
4. To update later, open your site → **Deploys** → drag the folder in again.

### GitHub Pages
1. Create a new repository on GitHub, e.g. `liftlog`.
2. Push this folder to it:
   ```bash
   git init && git add . && git commit -m "LiftLog"
   git branch -M main
   git remote add origin https://github.com/<you>/liftlog.git
   git push -u origin main
   ```
3. In the repo go to **Settings → Pages → Build and deployment**. Set Source to **Deploy from a branch**, Branch `main`, folder `/ (root)`, then **Save**.
4. After a minute the app is live at `https://<you>.github.io/liftlog/`. All paths are relative, so the subfolder works.

### Shipping an update
1. Change the files.
2. **Bump `VERSION` in `sw.js`** (e.g. `v1` → `v2`). Without this, installed phones keep the old cached version.
3. Deploy again. Next time the app opens, it fetches the new version and shows an "App updated · Reload" banner.

## Install on your phone

Open the deployed URL once while online. After that the app works fully offline.

**iPhone (Safari only; other iOS browsers can't install PWAs on older iOS):**
1. Open the URL in **Safari**.
2. Tap the **Share** button (square with an up arrow).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Launch it from the home screen icon. It opens full-screen without Safari's address bar.

**Android (Chrome):**
1. Open the URL in **Chrome**.
2. Tap **Install app** in the banner, or **⋮ → Add to Home screen / Install app**.
3. Launch it from the home screen or app drawer.

### If the bottom bar doesn't reach the bottom of the screen (iPhone)

The app uses a solid black status bar, because with a see-through one, iOS gives home-screen apps a window shorter than the screen and leaves a gap under the bottom bar. iPhone may keep the setting from when you first added the app. If the gap is still there after updating, re-add the app:

1. **Settings → Export backup (JSON)** and save the file. Removing the app from the home screen also deletes its data.
2. Press and hold the LiftLog icon → **Remove App** → **Delete**.
3. Open the site in Safari → Share → **Add to Home Screen**.
4. Open it → **Settings → Import backup…** → choose the file you saved.

## Back up your data (important)

Your workouts exist **only on that phone**. Deleting the app, clearing Safari or Chrome website data, or losing the phone erases them. So:

- **Settings → Export backup (JSON)** saves everything (exercises, workouts, sets, settings). On a phone this opens the share sheet. Save it to Files or iCloud Drive or Google Drive, or email it to yourself. Do this every week or two.
- **Settings → Import backup…** loads a backup file. Importing *merges* with what's already there: entries with the same id are updated and nothing else is touched. You can also use this to move your data to a new phone.
- **Settings → Export CSV** gives you one row per set (date, time, exercise, weight, unit, reps, estimated 1RM) for Excel or Google Sheets. It's a read-only export and can't be imported back. Use JSON for backups.
- On first launch from the home screen, the app asks the browser for **persistent storage** so the data isn't evicted to free space. Settings shows whether that was granted. On iPhone, apps added to the home screen are exempt from Safari's 7-day storage cleanup. That's one more reason to install the app rather than use it in a browser tab.

## How it works

- **Start Workout** creates a workout stamped with the current time. If you open the app while today's workout is still open, it offers **Continue Workout**. An unfinished workout from an earlier day can be finished from the home screen, and its end time is set to its last set.
- **Logging:** the weight and reps prefill from your last set of that exercise today, or from the first set of your last session. Use the big **−/+** buttons (weight step is set in Settings) or tap a number to type it. The big **Log set** button shows exactly what it will save ("Log set 3 · 185 × 8"). **Same as set 2** (or **Same as last time**) logs the previous set again with one tap. Your phone vibrates on Android; iOS doesn't support web vibration.
- **Timed exercises** (planks, running, Stairmaster…): each exercise is recorded as *Weight × reps*, *Time*, *Time + distance*, or *Weight × time*. When you create a new exercise in the picker, choose the type (the app guesses one from the name); change it later under **Exercises → (exercise) → Edit**. Type a time as `1:30`, or a bare number (seconds for Time exercises, minutes for Time + distance). **▶ Start timer** runs a stopwatch: for Time exercises, stopping it logs the set; for Time + distance it fills in the time so you can add the distance. Distance is in miles when units are lb, and kilometers when units are kg.
- **Weighted holds** (Pallof press, farmer's carry, weighted plank…): use the *Weight × time* type to log a weight and how long you held it, shown as `25 × 0:10`. The timer logs the set with the weight you entered. To switch an exercise you already have, open it and choose **Edit → Weight × time**; sets you logged before keep their old form. Holds get their own best-hold PR and chart, and stay out of est. 1RM, volume and the strength graph.
- **Training split:** Settings → **Training split** (or the card on the Workout tab) sets a rotation such as Chest → Legs → Arms → Back → Shoulders and the weekdays you usually train. The Workout tab shows **Up next** (always the next day in the rotation, so a missed day never skips one), and starting it loads the exercises from the last time you did that day. **Skip** moves to the following day. Workouts logged without the plan are matched to the closest split day by the muscles they hit; you can set or change a workout's day on its detail page.
- **Planned days:** the History calendar and the Workout tab's **This week** list show upcoming split days on your usual training days. Dates shift if you miss one.
- **Warm-up sets:** turn on the **Warm-up** switch above Log to log warm-ups. They show as "W", and don't count toward PRs, volume, "last time", weekly sets or recovery. Tap any set to switch it between warm-up and work set.
- **Supersets:** an exercise's **⋯** menu → **Superset with …** links it to the next exercise. Logging a set then jumps to the next exercise in the group. Supersets carry over the next time that split day starts.
- **Swap an exercise:** **⋯** → **Swap exercise** (before logging a set) replaces it for today only. The next time that split day starts, it loads the original again.
- **Rest timer:** after each set, the top of the workout screen, under the workout timer, counts down your rest and shows what's up next (exercise, set number, weight and reps). **+30s** adds time and **Skip rest** hides it until your next set. Set the length (or turn it off) in Settings → **Rest timer**; it defaults to 2:00. An exercise can have its own rest, such as 4:00 for squats: open it and tap **Edit → Rest period**, or use its **⋯** menu during a workout.
- **Workout complete:** finishing opens two screens with a **Recap / Ghost** toggle. **Recap** shows duration, work sets, volume, any new PRs, each exercise with its sets and volume, and your week's progress toward your goal and streak. When any lift has a ghost, a card on the recap ("You beat your ghost on 4 of 6 lifts") opens the **Ghost** view.
- **Weekly goal and streak:** the top of Home shows your streak (weeks in a row that hit your goal), this week's days against the goal, and what it takes to keep the streak. The goal is a number of days a week (any day with a workout or activity counts). It defaults to your usual training days; tap **Goal** on Home or use Settings → **Weekly goal** to change it. You get **3 streak passes a month**: a week that falls short uses one pass per missed day automatically, so one off week doesn't reset the streak. Passes come back on the 1st and only protect a streak that's already going.
- **Ghost mode:** your ghost is the last time you did each lift. While you log, each exercise just shows last time's sets in gray, with no scoring. When you finish, the **Ghost** view compares each lift as a whole: total volume (or total reps, time or distance) and the best single set. More of either beats it (★), the same matches it (✓), less is short (○). The order of your sets, or how you split them, doesn't matter. A workout's detail page has the same comparison. Turn it off under Settings → **Ghost mode**.
- **Weekly reps:** Progress → Training shows total reps of work sets this week against last week, with the last 8 weeks as bars.
- **Strength over time:** Progress shows a strength graph. **Overall** and each body part (Chest, Back, Legs and so on) average how much stronger each lift is than the first workout you logged it in, using estimated 1RM, so light and heavy lifts count the same. **One lift…** shows a single lift's top set and est. 1RM. Lifts count once you've done them in two workouts; warm-ups, bodyweight-only and timed sets are left out.
- **Sets per muscle:** Progress shows this week's or last week's work sets for each muscle against a 10–20 set guide range. A muscle an exercise works as secondary counts as half a set.
- **Muscles per exercise:** an exercise's page lists the muscles it works; tap it (or **Edit**) to change them. Tap a muscle once for primary, twice for secondary, again to clear. Core is split into Abs, Obliques and Deep core. Left alone, built-ins use the list in js/muscles.js and your own exercises are matched by name; **Reset to suggested** goes back to that.
- **Split day pages:** Progress → **Split days** opens a page per day with volume per session, last session vs the one before for each exercise, and every session of that day.
- **Other activities:** log non-gym days like pickleball, sprints or a run with **＋ Log other activity** (Home, under Start or the Up next card), the **＋ Activity** button on an empty day in This week, or by tapping a past day on the calendar. Add minutes, how hard it was and notes. They show in lime on the calendar and in History, count toward your weekly goal and streak, and never move your split. They're also in backups and the CSV export.
- **Recovery:** the Body tab colours each muscle by how long ago you trained it (red under 24 h through green when recovered, grey if not in 2 weeks). Tap **Recovery** to switch back to the anatomy colours.
- **Theme:** the **Fitness** look by default: true black, bold cards, coral, lime and gold. Settings → **Theme** to choose Fitness, Light, Dark or Auto (follows your phone).
- **Calendar:** History → **Calendar** shows each month with your workout days coloured by type (Push, Pull, Legs, Core, Upper body or Full body), worked out from the muscles your sets hit most. Tap a day for sets per muscle and links to that day's workouts.
- **Rate the workout:** after **Finish**, tap an effort level (1–10) and how you felt (Awful → Great). Both save as soon as you tap, show on the History card, can be changed later on the workout's detail page, and are included in the CSV export.
- **Body tab:** a sculpted 3D anatomy model, coloured like an anatomy chart, that you can spin (drag), zoom (pinch or scroll) and move (two-finger drag). The model (about 2 MB) downloads the first time you open the tab and is cached for offline use after that. Tap a muscle, or a name in the row along the bottom, to see exercises that work it and two stretches. The exercise list includes your own exercises whose names match (e.g. "Tricep Push Down Triangle" under Triceps). During a workout, **＋** adds an exercise to it.
- **Progress tab:** split into **Training** (weekly goal, strength, sets per muscle, split days), **Body** and **Records**. **Log stats** records weight, body fat and optional measurements (waist, chest, arms, thighs, hips), plus your height. It shows BMI, the change since your first entry, and a weight chart. **Personal records** lists your best set for every exercise, worked out from your logs. **Add PR** lets you enter records from before you used the app; they count toward PR badges and show on that exercise's page. **All exercises** (the old Exercises tab) is at the top of Records.
- **Tabs and Settings:** the four tabs (Workout, History, Body, Progress) always show their names. Settings opens from the gear at the top of the Workout tab, and from the workout header while you're logging.
- **Settings → Display:** shows the app version and your screen measurements, which helps with troubleshooting. Leave it on **Auto**; the other options are workarounds kept for troubleshooting.
- **Edit or delete a set:** tap it to edit, or swipe it left to delete (with Undo).
- **"Last time: 185 × 8, 8, 6 (Nov 18)"** under each exercise shows what to beat. A **PR** badge appears when a set beats your best estimated 1RM from before today.
- **Estimated 1RM** uses Epley: `weight × (1 + reps / 30)`. A single rep counts as its own 1RM.
- **Units:** each set stores the unit it was logged in. Switching between lb and kg converts what's displayed and never rewrites your data.

## Credits

The 3D muscle model (`models/muscles.glb`) is adapted from [Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy) by Gauthier Kervyn, based on [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/desc.html) (© The Database Center for Life Science), via [gymmetry-muscle-model](https://github.com/kalibismail/gymmetry-muscle-model). It's licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) and is not covered by this project's other terms; see [models/LICENSE.md](models/LICENSE.md). The app shows the same credit at the bottom of Settings.

## Data model (IndexedDB `liftlog`)

| store | fields |
|---|---|
| `exercises` | id, name, category, type (weight / time / cardio / hold), createdAt, builtin?, muscles? ({ primary: [muscleId], secondary: [muscleId] }, only when you changed them), restSec? (seconds, only when it has its own rest period; 0 = off) |
| `workouts` | id, startedAt, endedAt, notes, effort (1–10), feeling (1–5), exerciseOrder[] |
| `sets` | id, workoutId, exerciseId, weight, reps, unit, loggedAt, order; timed sets add duration (sec), distance, distUnit (weighted holds keep their weight, with reps 0) |
| `body` | id, date, weight, unit, bodyFat, lenUnit, waist, chest, arms, thighs, hips |
| `prs` | hand-entered records: same fields as a set, plus manual: true and note |
| `meta` | settings, profile (heightCm), seeded flag |

Timestamps are ISO-8601 strings. Built-in exercises have stable ids (`ex_bench-press`), so backups from different devices merge without creating duplicates.
