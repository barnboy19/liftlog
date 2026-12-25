# LiftLog for iPhone

The iPhone app is the same web app inside a native shell ([Capacitor](https://capacitorjs.com)), plus native features the browser can't offer. `index.html`, `css/` and `js/` are shared, so a change ships to both.

| Native feature | Where |
|---|---|
| "Rest is over" notification while the phone is locked | `setRestAlert` in js/native.js, `syncRest` in js/app.js |
| Next set and rest countdown on the Lock Screen, in the Dynamic Island and on Apple Watch (iOS 18, watchOS 11) | `setLiveActivity` in js/native.js, `syncRest` in js/app.js, ios/App/App/LiveActivityPlugin.swift, ios/App/LiftLogWidgets/ |
| Haptics | `haptic` in js/native.js |
| Finished workouts and activities saved to Apple Health | js/health.js, ios/App/App/HealthPlugin.swift |
| Backups and CSV through the share sheet | `shareFile` in js/native.js |
| Safety copy of all data, restored if iOS clears the web view's storage | js/autobackup.js |
| 3D body map available offline from the first launch | tools/build-www.mjs |

## Set up your Mac (once)

1. Install **Xcode 26 or later** from the Mac App Store and open it once so it installs its components.
2. Install **Node 24 or later** from https://nodejs.org.
3. In the project folder, run `npm install`.

## Run it on your iPhone

```bash
npm run ios:open
```

This bundles the web app into the Xcode project and opens Xcode. Then:

1. Plug in your iPhone and tap **Trust**. On the phone, turn on **Settings → Privacy & Security → Developer Mode**.
2. In Xcode, select the **App** project → **App** target → **Signing & Capabilities**. Tick **Automatically manage signing** and pick your Apple ID under **Team**. A free Apple ID works for your own phone.
3. Pick your iPhone at the top of the window and press **▶**.
4. The first time, the phone asks you to trust the developer: **Settings → General → VPN & Device Management**.

If Xcode says your free Apple ID can't sign the **HealthKit** capability, remove HealthKit under **Signing & Capabilities** for now. Everything else still works; put it back once you've joined the developer program.

With a free Apple ID the app stops opening after 7 days. Press ▶ again to renew it; your data stays.

After changing the web files, run `npm run ios:sync` (or `ios:open`) before pressing ▶, or Xcode runs the old copy.

## Test it in the simulator

Pick any iPhone simulator at the top of the Xcode window and press **▶**. No account or phone is needed. Haptics can't be felt there, so check those on a real phone. To check Apple Health:

1. In LiftLog, open **Settings → Apple Health → On** and allow workouts.
2. Log a set, finish the workout, then open the **Health** app → **Browse → Activity → Workouts**.
3. Delete the workout in LiftLog and check that it leaves Health too.

## Move your workouts over

The iPhone app and the home-screen web app keep separate data. In the web app: **Settings → Export backup (JSON)** → **Save to Files**. In the iPhone app: **Settings → Import backup…** and pick that file. Keep the web app until you've checked everything arrived.

## Before the App Store

- [ ] **Pick a store name.** Several apps are already called LiftLog, and store names must be unique. The name under the icon (`CFBundleDisplayName` in `ios/App/App/Info.plist`) can stay LiftLog.
- [ ] **Settle the bundle ID.** It's `io.github.barnboy19.liftlog`, and it can't change after the first upload. To change it, edit `capacitor.config.json`, the `PRODUCT_BUNDLE_IDENTIFIER` lines of both targets in the Xcode project (the widget's must start with the app's), and `.github/workflows/ios.yml`.
- [ ] **Clear the 3D muscle model.** `models/muscles.glb` is CC BY-SA 4.0. That license doesn't allow adding technical measures that restrict what people can do with the file, and the App Store wraps apps in Apple's copy protection. Get permission from the authors, replace the model, or get advice before release.
- [ ] **Keep adding native features.** Apple rejects apps that amount to a repackaged website (guideline 4.2). Rest alerts, haptics, Apple Health and a Live Activity are in.
- [ ] **Mention Apple Health** in the App Store description, since the app uses it.
- [ ] **Publish a privacy policy** and a support page (both need a URL). The app collects nothing, so the privacy label is "Data Not Collected".
- [ ] **Join the Apple Developer Program** ($99 a year) at https://developer.apple.com/programs/.
- [ ] **Test on a real phone,** then with other people through TestFlight.
- [ ] **Make the listing:** screenshots, description, keywords, age rating.

## Releasing a build

1. Bump `VERSION` in sw.js and `APP_VERSION` in js/app.js as usual.
2. In Xcode's **General** tab, raise **Version** for a new release. Raise **Build** for every upload. Use the same numbers for the **App** and **LiftLogWidgets** targets.
3. Run `npm run ios:sync`, choose **Any iOS Device** as the destination, then **Product → Archive → Distribute App**.

The **iOS build** GitHub Action compiles the app on every push that touches it and opens it in a simulator. It doesn't sign or upload anything.
