# Family Flow for Android

A small Android app that shows Family Flow in a WebView. It exists for one reason: Google Family Link sets screen time per app. A browser tab or a home-screen shortcut counts as Chrome, so it locks with everything else. This app is its own package, so a parent can set it to **Always allowed** and leave the rest of the device locked.

## Why a WebView and not a TWA

| | WebView app (this) | Trusted Web Activity | Capacitor |
| --- | --- | --- | --- |
| Whose app Family Link sees | Ours: every screen is our activity | Chrome's: the page runs in Chrome's activity, so time can land on Chrome and Chrome's limits can block it | Ours (it's a WebView too) |
| Works over `http://homelab-p1:8071` | Yes | No: needs HTTPS and `/.well-known/assetlinks.json` | Yes |
| Works over `family.taibo.ca` today | Yes, after the Cloudflare Access sign-in | No: Cloudflare Access hides `assetlinks.json` behind its sign-in too | Yes |
| Web push | No: WebView has no Push API, so it uses Firebase instead | Yes | Only through Firebase |
| Build | One Java file, no libraries | Bubblewrap, Node and a manifest | npm, a native project, plugins |

Capacitor is the same WebView with a toolchain on top, and nothing here needs its plugins: push is one Firebase service and a small bridge. A TWA would bring push back, but it only helps if Family Link counts it apart from Chrome, which nobody documents. That's the one thing this app must get right.

## What it does

- **Loads one address,** baked in at build time: `https://family.taibo.ca` by default, so it works on any network without Tailscale.
- **Keeps the Cloudflare Access sign-in in the app.** The first open asks for an allowed email and its one-time code, and the app keeps that cookie.
- **Keeps the device approval:** cookies live in the WebView's store, which survives restarts, and the app writes them to disk whenever it goes to the background.
- **Opens other links outside,** like Google Maps directions.
- **Back** goes back a page, then closes the app. Family Flow's tabs aren't pages, so back from any tab closes it, same as the PWA.
- **Shows a "Can't reach Family Flow" page** with Try again when the server's away.
- **Follows the system's light or dark mode.**
- **Notifications through Firebase:** see below.
- **Updates itself** from GitHub releases: see [Updates](#updates).

## Notifications

The WebView has no Web Push, so the server sends the app's notices through Firebase Cloud Messaging.

- **The page asks the app** through `FamilyFlowApp`, a message listener only Family Flow's own address gets (`web/bridge.js`). It can ask for `status` (is Android allowing notifications, and this phone's token) and `enable` (asks the person on Android 13 and later, then answers the same).
- **The server keeps the token** for whoever turned them on, in `fcm_tokens`. The page checks the token on each load and sends a new one when Firebase changes it.
- **Data-only messages:** the app builds each notification itself (`PushService`), in one of three channels (Needs you, Tasks, Other), and a tap opens the section the server named, like `#today`.
- **Summaries:** a `summary` message replaces its group's one notification (tag `summary-needs` or `summary-tasks`), buzzing only when its `alert` is 1, and a `clear` message removes it. Both carry a collapse key, so a phone that was off gets only the latest.
- **No `google-services.json`, no push:** the build reads Firebase's settings from `app/google-services.json` when it's there (CI writes it from a secret). Without it the app builds as before and says it has no notifications.

### Set up Firebase (once)

Done for family.taibo.ca: Firebase lives in the `family-calendar-512905` Google Cloud project, the app's config is in `ANDROID_GOOGLE_SERVICES_JSON` (its key only reaches the Firebase Installations and FCM Registration APIs), and the server sends as `family-flow-push@family-calendar-512905.iam.gserviceaccount.com`, which only has the Firebase Cloud Messaging Admin role. To set it up somewhere else:

1. In the [Firebase console](https://console.firebase.google.com/), add a project (Google Analytics isn't needed).
2. Add an Android app with the package name `ca.taibo.familyflow`. Download `google-services.json`. It holds an API key, which the repo's credential check refuses, so it never goes in git: save it as the repository secret `ANDROID_GOOGLE_SERVICES_JSON`, which the [Android workflow](../.github/workflows/android.yml) writes to `app/google-services.json` before building. For a local build, put the file there yourself; git ignores it. Restrict its API key to the Firebase Installations and FCM Registration APIs.
3. In Project settings, Service accounts, choose **Generate new private key**. Keep the file in your password manager, never in the repo.
4. Give it to the server: `fly secrets set FF_FCM_SERVICE_ACCOUNT="$(cat the-key.json)"`. That restarts the app with push on.

## Updates

The app installs its own new versions, so after the first install nobody needs `adb` or a download again.

- **Where it looks:** `https://api.github.com/repos/nahueltaibo/family-flow-releases/releases/latest`, with no sign-in. The source repo is private, so its releases need a token; `family-flow-releases` is a public repo that only holds the release-signed APKs.
- **When:** 15 seconds after the app opens and every 6 hours while it runs, for a build made from a release tag. Other builds only check when asked.
- **Newer means a higher versionCode.** A tag `vX.Y.Z` maps to `X*1000000 + Y*1000 + Z + 1000000`, the same sum the [Android workflow](../.github/workflows/android.yml) builds with. Drafts and prereleases are skipped.
- **What it shows:** a bar above the page ("Family Flow 0.1.80 is ready." with Update and ✕), a notification with an Update button, and an **App updates** panel in the Notifications tab with the version and a Check for updates button. The page asks the app through the same `FamilyFlowApp` listener as notifications: `app`, `update-check` and `update-install` (`web/app-updates.js`).
- **Install:** the APK downloads to the app's cache, then goes to Android's `PackageInstaller`. The first time, Android sends the person to **Install unknown apps** to allow Family Flow, and the app carries on when they come back. A failed install keeps the download, so Try again only installs.
- **Android 12 and later** install the next updates without asking, once the app installed its own update. Android 11 and older confirm every install. Play Protect may ask to scan the APK.
- **Kids' phones:** Family Link usually blocks **Install unknown apps** on a supervised account, so a kid's phone shows the bar but can't install. Keep updating those with `adb install -r`.

The code is in `app/src/main/java/ca/taibo/familyflow/update/`: `ReleaseFeed` reads GitHub's answer, `Updater` is the state machine (unit-tested in `app/src/test/`), and `AppUpdates` is Android's side. Run the tests with `./gradlew testDebugUnitTest`.

### Set up the releases repo (once)

1. Create a **public** repo `nahueltaibo/family-flow-releases` with a README, so it has a commit to tag.
2. Make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with access to that one repo only and **Contents: Read and write**.
3. Save it in this repo as the Actions secret `RELEASES_TOKEN`.

From then on, each release that builds a release-signed APK also publishes it there as `family-flow.apk`. A release that reuses the last APK publishes nothing, so the app never sees a "new" version that is really the old one. Without the token, the workflow warns and skips the step. To use another repo, set the repository variable `RELEASES_REPO`.

### Try an update without publishing

A debug build reads another feed from its `files/update-feed`, and `file://` works:

```bash
./gradlew assembleDebug -PversionCode=1001000 -PversionName=0.1.0   # install this one
./gradlew assembleDebug -PversionCode=1001001 -PversionName=0.1.1   # the "update"
adb push app/build/outputs/apk/debug/app-debug.apk /sdcard/Android/data/ca.taibo.familyflow/files/update/family-flow.apk
adb push latest.json /sdcard/Android/data/ca.taibo.familyflow/files/update/latest.json
adb shell run-as ca.taibo.familyflow sh -c 'echo file:///sdcard/Android/data/ca.taibo.familyflow/files/update/latest.json > files/update-feed'
```

`latest.json` is a release as GitHub sends it, with `"tag_name": "v0.1.1"` and an asset named `family-flow.apk` whose `browser_download_url` is the `file://` path of the APK. Then use Check for updates in the Notifications tab. Both builds must be signed with the same key (two local debug builds are).

## Build it

You need JDK 17 and the Android SDK (platform 36).

```bash
cd android
./gradlew assembleDebug
```

The APK lands in `app/build/outputs/apk/debug/`. Point it somewhere else with `-PfamilyFlowUrl=http://homelab-p1:8071`. On the emulator, `-PfamilyFlowUrl=http://10.0.2.2:8071` reaches the computer's own server.

The [Android workflow](../.github/workflows/android.yml) builds it on every PR that touches `android/` or `web/icons/`, and uploads the APK as the `family-flow-android` artifact. Set the repository variable `FAMILY_FLOW_URL` to change the address it bakes in.

Every release that [CI](../.github/workflows/ci.yml) makes on main also carries the APK as `family-flow.apk`. A release that doesn't touch `android/` or `web/icons/` copies the previous release's APK instead of building one, so it keeps that version. After changing `FAMILY_FLOW_URL` or the signing secrets, run the Android workflow by hand with the newest tag. The newest one is always at `https://github.com/nahueltaibo/family-flow/releases/latest/download/family-flow.apk`. The repo is private, so a phone needs to be signed in to GitHub to download it.

## Sign it

Android only installs an update signed with the same key as the app already there. CI's debug key is new on every run, so a debug APK can't update itself: you'd uninstall first. Make one release key and keep it:

```bash
keytool -genkeypair -v -keystore family-flow.jks -alias family-flow -keyalg RSA -keysize 4096 -validity 10000
```

Keep `family-flow.jks` and its passwords in your password manager, never in the repo. Lose them and every device has to uninstall and reinstall. Then add these repository secrets (Settings, Secrets and variables, Actions):

- `ANDROID_KEYSTORE_BASE64`: the output of `base64 -w0 family-flow.jks`
- `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_PASSWORD`: the passwords you chose
- `ANDROID_KEY_ALIAS`: `family-flow`

With those set, CI builds `app-release.apk` signed with your key instead of the debug one.

## Put it on a kid's device

A sideload over USB with `adb` is the free route. It skips the Play Store and the "unknown sources" switch, but nobody has tried it on a supervised device yet. If `adb install` fails with `INSTALL_FAILED_USER_RESTRICTED`, Play Console internal testing is the fallback: it costs a one-time $25 developer account, and the app reaches the kid through the Play Store like any other.

On your phone, in Family Link:

1. Open the kid, then their device, then its settings, and turn on **Developer options**.

On the kid's device:

2. Settings, About phone, tap **Build number** seven times.
3. Settings, System, Developer options, turn on **USB debugging**.
4. Plug it into the computer and allow the computer when the device asks.

On the computer, with `family-flow.apk` from the latest release:

```bash
adb install family-flow.apk
```

Then tidy up:

5. Turn **Developer options** back off in Family Link.
6. Open Family Flow on the device. Sign in to Cloudflare Access with an allowed email and its code. Then it shows "Who are you?". Pick the kid, and approve the device from an admin's Family Flow.

Last, in Family Link: open the kid, then **Screen time**, then **App limits**, find **Family Flow**, and pick **Always allowed**.

An update is the same `adb install -r family-flow.apk`, signed with the same key.

## Put it on your own phone

No `adb` needed. Open the latest release on the phone, download `family-flow.apk`, and open it. Android asks once to let the browser install apps. After that the app updates itself: see [Updates](#updates). The newest APK is also at `https://github.com/nahueltaibo/family-flow-releases/releases/latest/download/family-flow.apk`, with no GitHub sign-in.
