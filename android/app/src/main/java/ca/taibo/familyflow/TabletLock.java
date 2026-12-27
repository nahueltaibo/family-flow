package ca.taibo.familyflow;

import android.app.AlarmManager;
import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Locks a kid's tablet until they earn minutes. While the tablet is locked, a full-screen
 * window covers every app but Family Flow. While it's open, it counts the time the screen
 * is on outside Family Flow. The server decides the rules (src/tablets.js); this keeps them
 * between check-ins. LockService keeps the process alive. Everything here runs on the main
 * thread but the network calls.
 */
final class TabletLock {
    interface Done {
        void done(String error);
    }

    private static final String TAG = "TabletLock";
    private static final long TICK_MS = 1000;
    private static final long SYNC_MS = 20_000;
    private static final long SAVE_MS = 10_000;
    // A longer gap between ticks means the process was frozen, not that someone was watching.
    private static final long MAX_STEP_MS = 5000;
    private static final long FORWARD_MS = 900;
    private static final long WATCH_MS = 2 * 60_000;
    private static final int TIMEOUT_MS = 10_000;
    private static final int[] WARN_MINUTES = {5, 1};

    private static TabletLock instance;

    private final Context context;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final SharedPreferences store;
    private final PowerManager power;
    private final KeyguardManager keyguard;
    private final WindowManager windows;
    private final AudioManager audio;
    private final AudioFocusRequest quiet = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()).build();

    private LockRules rules;
    private LockView view;
    private LockRules.Why lastWhy;
    private Runnable onChange;
    private boolean ticking;
    private boolean appVisible;
    private boolean batteryAsked;
    private boolean noticeAsked;
    private long lastTick;
    private long lastForward;
    private long lastSync = -SYNC_MS;
    private long lastSave;
    private boolean syncing;
    private boolean syncAgain;
    private final List<Done> waiting = new ArrayList<>();

    private TabletLock(Context context) {
        this.context = context.getApplicationContext();
        store = this.context.getSharedPreferences("tablet-lock", Context.MODE_PRIVATE);
        power = this.context.getSystemService(PowerManager.class);
        keyguard = this.context.getSystemService(KeyguardManager.class);
        windows = this.context.getSystemService(WindowManager.class);
        audio = this.context.getSystemService(AudioManager.class);
        rules = LockRules.restore(store.getString("rules", null));
    }

    static synchronized TabletLock get(Context context) {
        if (instance == null) instance = new TabletLock(context);
        return instance;
    }

    /** Starts the service that keeps this running, when the lock is on. Harmless to call again. */
    void start() {
        if (!rules.on) return;
        watch(true);
        try {
            context.startForegroundService(new Intent(context, LockService.class));
        } catch (IllegalStateException e) {
            // Android refuses it from the background without "Display over other apps". Opening the app starts it.
            Log.w(TAG, "can't start the lock from the background", e);
        }
    }

    /**
     * Short of memory, Android kills even this service, and can put off its restart by most of an
     * hour. The alarm outlives the process and starts it again. It waits while the tablet sleeps.
     */
    private void watch(boolean on) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent check = PendingIntent.getBroadcast(context, 0,
                new Intent(context, BootReceiver.class).setAction(BootReceiver.ACTION_CHECK),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        if (on) alarms.setRepeating(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + WATCH_MS, WATCH_MS, check);
        else alarms.cancel(check);
    }

    LockRules rules() {
        return rules;
    }

    LockRules.Why why() {
        return rules.why(System.currentTimeMillis());
    }

    /** Told whenever the notification may need new words. */
    void setOnChange(Runnable listener) {
        onChange = listener;
    }

    /** The service is up, or the screen came on or went off. */
    void screenChanged() {
        handler.removeCallbacks(tick);
        ticking = false;
        apply();
        sync(null);
        if (rules.on && power.isInteractive()) {
            ticking = true;
            lastTick = SystemClock.elapsedRealtime();
            handler.postDelayed(tick, TICK_MS);
        }
    }

    void stopTicking() {
        handler.removeCallbacks(tick);
        ticking = false;
        save();
        hide();
    }

    /** Family Flow itself is on the screen, by itself: it's always open and costs no minutes. */
    void setAppVisible(boolean visible) {
        if (appVisible == visible) return;
        appVisible = visible;
        apply();
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!ticking) return;
            long at = SystemClock.elapsedRealtime();
            long step = Math.min(at - lastTick, MAX_STEP_MS);
            lastTick = at;
            long now = System.currentTimeMillis();
            if (counting()) {
                long before = rules.leftMs(now);
                rules.use(step, now);
                warn(before, rules.leftMs(now));
            }
            apply();
            if (at - lastForward > FORWARD_MS) comeForward();
            if (at - lastSave > SAVE_MS) save();
            if (at - lastSync > SYNC_MS) sync(null);
            if (ticking) handler.postDelayed(this, TICK_MS);
        }
    };

    private boolean counting() {
        return rules.on && why() == LockRules.Why.OPEN && !appVisible && power.isInteractive() && !keyguard.isKeyguardLocked();
    }

    private void warn(long before, long after) {
        for (int minutes : WARN_MINUTES) {
            long mark = minutes * 60_000L;
            if (before > mark && after <= mark) {
                Toast.makeText(context, minutes == 1 ? "1 minute left" : minutes + " minutes left", Toast.LENGTH_LONG).show();
            }
        }
    }

    /** Shows or hides the lock to match the rules. */
    private void apply() {
        LockRules.Why why = why();
        boolean changed = why != lastWhy;
        lastWhy = why;
        if (why == LockRules.Why.OPEN || appVisible) hide();
        else show(why);
        if (onChange != null) onChange.run();
        // The server and the parents' page hear about time running out now, not at the next check-in.
        if (changed && rules.on) sync(null);
    }

    /**
     * Android hides this window while its own settings are open, and those can stop the lock. The
     * settings then have the focus and not the lock, so go to the home screen, where it shows again.
     * At once, and not at the next tick: turning the lock off there takes a quick kid a second.
     */
    private void comeForward() {
        if (view == null || view.hasWindowFocus() || view.opening() || !power.isInteractive() || keyguard.isKeyguardLocked()) return;
        lastForward = SystemClock.elapsedRealtime();
        context.startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private void show(LockRules.Why why) {
        if (view != null) {
            view.paint(rules, why);
            return;
        }
        if (!Settings.canDrawOverlays(context)) return;
        LockView made = new LockView(context, this::claim, this::openApp, () -> handler.post(this::comeForward));
        made.paint(rules, why);
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                android.graphics.PixelFormat.OPAQUE);
        if (Build.VERSION.SDK_INT >= 30) {
            params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            // Without this it stops at the navigation bar, and the app underneath shows there.
            params.setFitInsetsTypes(0);
        }
        params.setTitle("Family Flow lock");
        try {
            windows.addView(made, params);
        } catch (WindowManager.BadTokenException | SecurityException e) {
            Log.w(TAG, "can't draw the lock", e);
            return;
        }
        view = made;
        // It gets the focus a moment from now.
        lastForward = SystemClock.elapsedRealtime();
        // Pauses a video or music playing underneath.
        audio.requestAudioFocus(quiet);
    }

    private void hide() {
        if (view == null) return;
        windows.removeView(view);
        view = null;
        audio.abandonAudioFocusRequest(quiet);
    }

    private void openApp(String section) {
        context.startActivity(new Intent(context, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_OPEN, section));
    }

    // --- Permissions -------------------------------------------------------------

    /** For the page: whether the lock is on here, whether it can work, and what's still to allow. */
    JSONObject status() throws JSONException {
        boolean battery = power.isIgnoringBatteryOptimizations(context.getPackageName()) || batteryAsked;
        boolean overlay = Settings.canDrawOverlays(context);
        return new JSONObject().put("on", rules.on).put("canLock", battery && overlay)
                .put("next", !battery ? "First, let it run in the background."
                        : wantsNotice() ? "Next, allow the notification that says the minutes left."
                        : !overlay ? "Find Family Flow in the list, and turn on “Display over other apps”." : "");
    }

    /** Android 13 asks before an app may show a notification. The lock works without it, so it's asked once. */
    private boolean wantsNotice() {
        return Build.VERSION.SDK_INT >= 33 && !noticeAsked && !context.getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    /** True when the notification is what to ask for now. Counts as asked from here on. */
    boolean askForNotice() {
        boolean battery = power.isIgnoringBatteryOptimizations(context.getPackageName()) || batteryAsked;
        if (!battery || !wantsNotice()) return false;
        noticeAsked = true;
        return true;
    }

    /** The Android setting to open next, or null when there's nothing left to allow. */
    @android.annotation.SuppressLint("BatteryLife")
    Intent nextSetting() {
        Uri self = Uri.parse("package:" + context.getPackageName());
        if (!power.isIgnoringBatteryOptimizations(context.getPackageName()) && !batteryAsked) {
            batteryAsked = true;
            return new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, self);
        }
        if (!Settings.canDrawOverlays(context)) return new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, self);
        return null;
    }

    // --- The server --------------------------------------------------------------

    /** Checks in with the server. `done` hears once an answer that includes this moment is in. */
    void sync(Done done) {
        if (done != null) waiting.add(done);
        if (syncing) {
            syncAgain = true;
            return;
        }
        syncing = true;
        lastSync = SystemClock.elapsedRealtime();
        List<Done> asked = new ArrayList<>(waiting);
        waiting.clear();
        JSONObject report = new JSONObject();
        try {
            report.put("date", rules.date == null ? JSONObject.NULL : rules.date).put("usedSeconds", Math.min(86_400, rules.usedSeconds()))
                    .put("screenOn", power.isInteractive()).put("counting", counting()).put("canLock", Settings.canDrawOverlays(context));
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        call("/api/v1/tablets/device", report, error -> {
            syncing = false;
            for (Done d : asked) d.done(error);
            if (syncAgain) {
                syncAgain = false;
                sync(null);
            }
        });
    }

    /** The lock screen's own "Use my minutes". */
    private void claim(Done done) {
        call("/api/v1/tablets/device/claim", new JSONObject(), done);
    }

    private void call(String path, JSONObject body, Done done) {
        // The device approval lives in the WebView's cookies.
        String cookies = CookieManager.getInstance().getCookie(BuildConfig.FAMILY_FLOW_URL);
        if (cookies == null) {
            handler.post(() -> done.done("Open Family Flow first."));
            return;
        }
        work.execute(() -> {
            String error = null;
            JSONObject answer = null;
            try {
                HttpURLConnection connection = (HttpURLConnection) new URL(BuildConfig.FAMILY_FLOW_URL + path).openConnection();
                try {
                    connection.setConnectTimeout(TIMEOUT_MS);
                    connection.setReadTimeout(TIMEOUT_MS);
                    // A sign-in page in front of the server answers with a redirect: that's no answer.
                    connection.setInstanceFollowRedirects(false);
                    connection.setRequestMethod("POST");
                    connection.setDoOutput(true);
                    connection.setRequestProperty("Content-Type", "application/json");
                    connection.setRequestProperty("Cookie", cookies);
                    try (OutputStream out = connection.getOutputStream()) {
                        out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                    }
                    int status = connection.getResponseCode();
                    JSONObject json = new JSONObject(read(status < 400 ? connection.getInputStream() : connection.getErrorStream()));
                    if (status == 200) answer = json;
                    // An admin removed this device from the family: there are no rules for it any more.
                    else if (status == 401) answer = new JSONObject().put("on", false);
                    else error = json.optString("error", "Something went wrong.");
                } finally {
                    connection.disconnect();
                }
            } catch (IOException | JSONException e) {
                error = "Can’t reach Family Flow. Check that the tablet is online.";
            }
            JSONObject got = answer;
            String failed = error;
            handler.post(() -> {
                String result = failed;
                if (got != null) {
                    try {
                        take(LockRules.fromServer(got, System.currentTimeMillis(), rules));
                    } catch (JSONException e) {
                        result = "Family Flow answered something this app doesn’t know. Update the app.";
                    }
                }
                done.done(result);
            });
        });
    }

    private void take(LockRules next) {
        boolean turnedOn = next.on && !rules.on;
        boolean turnedOff = !next.on && rules.on;
        rules = next;
        save();
        if (turnedOff) {
            watch(false);
            context.stopService(new Intent(context, LockService.class));
            stopTicking();
            return;
        }
        if (turnedOn) start();
        apply();
    }

    private void save() {
        lastSave = SystemClock.elapsedRealtime();
        store.edit().putString("rules", rules.save()).apply();
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) return "";
        try (InputStream from = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int n;
            while ((n = from.read(buffer)) != -1) out.write(buffer, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
