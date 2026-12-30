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
- **Locks a kid's tablet** until they earn minutes: see [Tablet lock](#tablet-lock).
- **Updates itself** when it came from GitHub: see [Updates](#updates). A copy from Google Play is updated by Google Play: see [Google Play](#google-play).

## Tablet lock

A parent turns it on per kid in Rewards › Tablets. The server decides the rules (`src/tablets.js`): today's stars, the daily limit, bedtime and a parent's Lock now. The app carries them out.

- **Locked** means a full-screen window (`LockView`) over every app but Family Flow. It says why, shows the bar, and has **Use my minutes** when there are some. It takes audio focus, so a video underneath pauses. Android hides it while its own settings are open, so the app then goes to the home screen, where the lock shows again. To change a setting on a locked tablet, unlock it first.
- **Open** means it counts, once a second, while the screen is on, unlocked, and showing something other than Family Flow. `LockRules` holds the count and the rules, with no Android in it, so unit tests cover it.
- **It checks in** every 20 seconds while the screen is on, and at every change, as the device and not as whoever is signed in. Signing out doesn't lift the lock.
- **With no network** it goes on with the last rules: minutes run out, bedtime starts and midnight ends the day as usual.
- **`LockService`** keeps it running, with a quiet notification that says the time left. `BootReceiver` puts it back after a restart or an update, and an alarm checks every 2 minutes or so in case Android killed it. After a restart the tablet is open until Android tells the app: about 6 seconds of the home screen on a 2018 Fire HD 8.
- **Two things to allow on the tablet,** asked for in Rewards there: running in the background, and **Display over other apps**. From Android 13 it also asks to show the notification, which the lock works without.

It is a lock for a family, not a safe. A kid who has minutes left can open Android’s settings and stop it. After a Force stop it stays off until Family Flow is opened. Parents get a notice when the permission is turned off, or when a tablet that was on says nothing for 5 minutes. Family Link still does what it did: approving apps, and keeping the kid's account.

To try a change on a device that has the real app, `-PappIdSuffix=.test` builds one that installs beside it. With a server on the computer: `adb reverse tcp:8071 tcp:8071` and `-PfamilyFlowUrl=http://localhost:8071`.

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

## Build it

You need JDK 17 and the Android SDK (platform 36).

```bash
cd android
./gradlew assembleGithubDebug
```

There are two versions of the one app, with the same package name, version and key. `github` is the APK, which updates itself. `play` is the Google Play bundle, which doesn't. What only the APK has lives in `src/github`; everything else is shared.

The APK lands in `app/build/outputs/apk/github/debug/`. Point it somewhere else with `-PfamilyFlowUrl=http://homelab-p1:8071`. On the emulator, `-PfamilyFlowUrl=http://10.0.2.2:8071` reaches the computer's own server.

The [Android workflow](../.github/workflows/android.yml) builds it on every PR that touches `android/` or `web/icons/`, and uploads the APK as the `family-flow-android` artifact. Set the repository variable `FAMILY_FLOW_URL` to change the address it bakes in.

Every release that [CI](../.github/workflows/ci.yml) makes on main also carries the APK as `family-flow.apk` and the Google Play bundle as `family-flow-play.aab`. A release that doesn't touch `android/` or `web/icons/` copies the previous release's files instead of building one, so it keeps that version. After changing `FAMILY_FLOW_URL` or the signing secrets, run the Android workflow by hand with the newest tag. The newest one is always at `https://github.com/nahueltaibo/family-flow/releases/latest/download/family-flow.apk`.

## Updates

The app checks for a new version 15 seconds after it starts and every 6 hours while it runs. When there is one, it shows a notification and a strip above the page with **Update**. Update downloads the APK and hands it to Android's installer.

- **Where it looks:** the latest release of the public repo [`nahueltaibo/family-flow-releases`](https://github.com/nahueltaibo/family-flow-releases). It holds only release-signed APKs, each newer than the last. This repo's own releases often carry an older APK, copied, which the app would offer and then refuse.
- **Which version is newer:** a release's tag gives its versionCode the same way the [Android workflow](../.github/workflows/android.yml) does (v0.1.79 is 1001079). Builds that didn't come from a tag, like a PR artifact or a local build, don't check.
- **What it refuses:** before installing, the app checks the download is Family Flow and newer than itself. Android then checks it's signed with the same key.
- **The first time,** Android asks to allow Family Flow to "Install unknown apps". The app opens that setting and carries on when you come back. Android 11 and older also ask to confirm every update. On 12 and later, after the first one, updates install without asking. Play Protect may ask to scan the APK.
- **On a kid's supervised device,** Family Link may not let the app install apps. Then updates go through `adb install -r` as before.

### Set up the releases repo (once)

1. Create the public repo `family-flow-releases` with a README, so it has a branch to tag.
2. Make a fine-grained personal access token with access to that repo only, and the **Contents: Read and write** permission.
3. Save it as the repository secret `RELEASES_TOKEN` in this repo.

From then on, each release that builds the APK with the release key also publishes it there as `family-flow.apk`. A release that reuses the last APK publishes nothing, so the latest release there is always the newest build. Without the secret, that step is skipped. To publish the current version right away, run the Android workflow by hand with the newest tag.

### Try an update without publishing

A debug build reads its feed address from `files/update-feed` when that file exists, and `file://` addresses work. So a test feed can live on the device:

```bash
# Three builds that differ only in versionCode (each over 1000000, like a release).
for n in 0 1 2; do ./gradlew assembleGithubDebug -PversionCode=200000$n -PversionName=test-$n && cp app/build/outputs/apk/github/debug/app-github-debug.apk ff-$n.apk; done
adb install ff-0.apk
dir=/sdcard/Android/data/ca.taibo.familyflow/files/update
adb shell mkdir -p $dir
adb push ff-1.apk $dir/
echo '{"tag_name":"v1.0.1","assets":[{"name":"ff-1.apk","size":'$(stat -c%s ff-1.apk)',"browser_download_url":"file://'$dir'/ff-1.apk"}]}' > latest.json
adb push latest.json $dir/
adb shell run-as ca.taibo.familyflow sh -c "'echo file://$dir/latest.json > files/update-feed'"
```

Restart the app and the banner shows within 15 seconds. Tag `v1.0.1` reads as 2001001, so it's newer than 2000000. Repeat with `ff-2.apk` and `v1.0.2` for a second update. `adb shell screenrecord /sdcard/update.mp4` records it.

## Sign it

Android only installs an update signed with the same key as the app already there. CI's debug key is new on every run, so a debug APK can't update itself: you'd uninstall first. Make one release key and keep it:

```bash
keytool -genkeypair -v -keystore family-flow.jks -alias family-flow -keyalg RSA -keysize 4096 -validity 10000
```

Keep `family-flow.jks` and its passwords in your password manager, never in the repo. Lose them and every device has to uninstall and reinstall. Then add these repository secrets (Settings, Secrets and variables, Actions):

- `ANDROID_KEYSTORE_BASE64`: the output of `base64 -w0 family-flow.jks`
- `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_PASSWORD`: the passwords you chose
- `ANDROID_KEY_ALIAS`: `family-flow`

With those set, CI signs the APK and the Google Play bundle with your key instead of the debug one. Then [`check-release.sh`](check-release.sh) stops the build if either is signed with any other key than the one whose certificate is in the [Android workflow](../.github/workflows/android.yml). A fork with its own key sets the repository variable `ANDROID_CERT_SHA256` to its certificate's SHA-256, from `keytool -list -v -keystore family-flow.jks`.

## Google Play

A phone can go from the GitHub APK to Google Play, or back, without uninstalling, as long as both are signed with the same key. **By default Google Play signs with a key Google makes, and then they aren't.** So Play has to be given this one:

1. In the [Play Console](https://play.google.com/console), create the app and upload `family-flow-play.aab` from the [latest release](https://github.com/nahueltaibo/family-flow/releases/latest) to a new internal testing release. Don't roll it out yet. This fixes the package name `ca.taibo.familyflow` for good.
2. Open the **Play app signing** page and choose **Change key**. Pick the option to provide a copy of your own key, and follow the steps there with `family-flow.jks`.
3. Check that the page shows this SHA-256 for the **app signing key**: `2B:A6:87:05:9D:52:1B:77:56:15:6A:77:A7:A7:C2:5C:52:A7:CA:BF:DB:09:B7:81:91:69:22:20:F4:44:E0:BB`.
4. Only then roll it out.

[Google allows the change](https://support.google.com/googleplay/android-developer/answer/9842756?hl=en) only until the first open testing or production release. Anyone who installed a test version signed with Google's key has to uninstall it once.

- **Later versions:** upload the newest release's `family-flow-play.aab`. Nothing uploads it by itself. Play refuses a version it already has, so there's nothing to upload when a release only copied the last one.
- **Switching to Google Play** replaces the APK with the Play version, which has no updater. From then on Google Play updates it.
- **Play asks about some permissions** before it publishes: the tablet lock's foreground service, and asking to run in the background. Its review can turn those down.

## Put it on a kid's device

A sideload over USB with `adb` is the free route. It skips the Play Store and the "unknown sources" switch, but nobody has tried it on a supervised device yet. If `adb install` fails with `INSTALL_FAILED_USER_RESTRICTED`, [Google Play](#google-play) internal testing is the fallback: it costs a one-time $25 developer account, and the app reaches the kid through the Play Store like any other.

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

After that the app updates itself, if Family Link lets it install apps. If not, an update is the same `adb install -r family-flow.apk`, signed with the same key.

## Put it on your own phone

No `adb` needed. Download [`family-flow.apk`](https://github.com/nahueltaibo/family-flow-releases/releases/latest/download/family-flow.apk) from the public releases repo on the phone, and open it. Android asks once to let the browser install apps. After that the app updates itself.
