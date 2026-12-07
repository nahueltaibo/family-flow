package ca.taibo.familyflow.update;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.Settings;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.Executors;

import ca.taibo.familyflow.BuildConfig;
import ca.taibo.familyflow.MainActivity;
import ca.taibo.familyflow.R;

/**
 * Android's side of updates from GitHub releases: the feed and download over
 * HTTP, PackageInstaller, the "Install unknown apps" switch, the periodic check
 * and the "update ready" notification. The logic lives in Updater.
 */
public final class AppUpdates {
    public static final String CHANNEL = "updates";
    /** MainActivity extra: start the update, from the notification's Update button. */
    public static final String EXTRA_UPDATE = "update";

    private static final String INSTALL_RESULT = BuildConfig.APPLICATION_ID + ".INSTALL_RESULT";
    private static final long FIRST_CHECK_MS = 15_000;
    private static final long EVERY_MS = 6 * 60 * 60 * 1000L;
    private static final int NOTIFICATION_ID = 0x0be7a;
    private static final String PREFS = "updates";
    private static final String NOTIFIED_TAG = "notifiedTag";

    private static AppUpdates instance;

    private final Context app;
    private final Updater updater;
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean scheduled;

    public static synchronized AppUpdates get(Context context) {
        if (instance == null) instance = new AppUpdates(context.getApplicationContext());
        return instance;
    }

    private AppUpdates(Context app) {
        this.app = app;
        File dir = new File(app.getCacheDir(), "updates");
        updater = new Updater(BuildConfig.VERSION_CODE, Process.is64Bit(), this::fetchFeed, AppUpdates::download,
                new AndroidInstaller(), dir, Executors.newSingleThreadExecutor());
        NotificationChannel channel = new NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("A new version of Family Flow is ready to install");
        app.getSystemService(NotificationManager.class).createNotificationChannel(channel);
        updater.addListener(state -> main.post(() -> notifyIfNew(state)));

        IntentFilter filter = new IntentFilter(INSTALL_RESULT);
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(new InstallResult(), filter, Context.RECEIVER_NOT_EXPORTED);
        else app.registerReceiver(new InstallResult(), filter);
    }

    public Updater updater() {
        return updater;
    }

    /**
     * Checks 15 seconds after the app opens and every 6 hours while it runs.
     * Builds that didn't come from a release tag only check when asked.
     */
    public void startChecking() {
        if (scheduled || !BuildConfig.UPDATE_AUTO) return;
        scheduled = true;
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                updater.check();
                main.postDelayed(this, EVERY_MS);
            }
        }, FIRST_CHECK_MS);
    }

    // --- Feed and download --------------------------------------------------

    /** Debug builds can read another feed from files/update-feed, for testing with file:// URLs. */
    private String feedUrl() {
        if (BuildConfig.DEBUG) {
            File override = new File(app.getFilesDir(), "update-feed");
            try {
                if (override.isFile()) {
                    String url = new String(Files.readAllBytes(override.toPath()), StandardCharsets.UTF_8).trim();
                    if (!url.isEmpty()) return url;
                }
            } catch (IOException ignored) {
                // Fall back to the real feed.
            }
        }
        return BuildConfig.UPDATE_FEED;
    }

    private String fetchFeed() throws IOException {
        URLConnection connection = open(feedUrl());
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            copy(in, out, null, -1);
            return out.toString("UTF-8");
        }
    }

    private static void download(String url, File to, Updater.Progress progress) throws IOException {
        URLConnection connection = open(url);
        long total = connection.getContentLengthLong();
        try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(to)) {
            copy(in, out, progress, total);
        }
    }

    private static URLConnection open(String url) throws IOException {
        URLConnection connection = URI.create(url).toURL().openConnection();
        connection.setConnectTimeout(20_000);
        connection.setReadTimeout(60_000);
        connection.setRequestProperty("User-Agent", "FamilyFlowAndroid/" + BuildConfig.VERSION_NAME);
        if (connection instanceof HttpURLConnection) {
            HttpURLConnection http = (HttpURLConnection) connection;
            int code = http.getResponseCode();
            if (code / 100 != 2) {
                http.disconnect();
                throw new IOException(code == 404 ? "no release found" : "GitHub answered " + code);
            }
        }
        return connection;
    }

    private static void copy(InputStream in, OutputStream out, Updater.Progress progress, long total) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long done = 0;
        int n;
        while ((n = in.read(buffer)) != -1) {
            out.write(buffer, 0, n);
            done += n;
            if (progress != null) progress.onProgress(done, total);
        }
    }

    // --- Install ------------------------------------------------------------

    private final class AndroidInstaller implements Updater.Installer {
        @Override
        public boolean canInstall() {
            return app.getPackageManager().canRequestPackageInstalls();
        }

        @Override
        public void askPermission() {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            main.post(() -> app.startActivity(intent));
        }

        @Override
        public void install(File apk) throws IOException {
            PackageInstaller installer = app.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(app.getPackageName());
            params.setSize(apk.length());
            if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("family-flow.apk", 0, apk.length())) {
                    copy(in, out, null, -1);
                    session.fsync(out);
                }
                Intent result = new Intent(INSTALL_RESULT).setPackage(app.getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                session.commit(PendingIntent.getBroadcast(app, id, result, flags).getIntentSender());
            } catch (IOException | RuntimeException e) {
                installer.abandonSession(id);
                throw e;
            }
        }
    }

    /** Android's answer to the install. Success is rarely heard: the new version replaces this process. */
    private final class InstallResult extends BroadcastReceiver {
        @SuppressWarnings("deprecation")
        @Override
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = Build.VERSION.SDK_INT >= 33
                        ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                        : intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                updater.installCancelled();
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                updater.installFailed(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
            }
        }
    }

    // --- Notification -------------------------------------------------------

    /** One notification per new release: tap opens the app, Update starts it. */
    private void notifyIfNew(Updater.State state) {
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        if (!state.hasUpdate()) {
            manager.cancel(NOTIFICATION_ID);
            return;
        }
        if (state.status != Updater.Status.AVAILABLE) return;
        String tag = state.release.tag;
        android.content.SharedPreferences prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (tag.equals(prefs.getString(NOTIFIED_TAG, null))) return;
        if (Build.VERSION.SDK_INT >= 33 && app.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        prefs.edit().putString(NOTIFIED_TAG, tag).apply();

        Intent open = new Intent(app, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Intent update = new Intent(open).putExtra(EXTRA_UPDATE, true);
        PendingIntent tap = PendingIntent.getActivity(app, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent go = PendingIntent.getActivity(app, 2, update, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(app, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(app.getColor(R.color.theme))
                .setContentTitle("Family Flow " + state.release.version() + " is ready")
                .setContentText("Tap Update to install it.")
                .setContentIntent(tap)
                .addAction(new Notification.Action.Builder(null, "Update", go).build())
                .setAutoCancel(true)
                .build();
        manager.notify(NOTIFICATION_ID, notification);
    }
}
