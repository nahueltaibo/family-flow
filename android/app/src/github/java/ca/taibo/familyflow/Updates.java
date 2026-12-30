package ca.taibo.familyflow;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.Settings;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The app updating itself from the public releases repo: a check 15 seconds after
 * launch and every 6 hours while it runs, a notification and a banner when there's
 * a new version, and the install through Android's PackageInstaller.
 * Builds that didn't come from a release tag only check when a debug feed is set.
 */
final class Updates {
    static final String ACTION_UPDATE = "ca.taibo.familyflow.UPDATE";
    static final String ACTION_INSTALL_STATUS = "ca.taibo.familyflow.INSTALL_STATUS";
    private static final long FIRST_CHECK_MS = 15_000;
    private static final long CHECK_EVERY_MS = 6 * 60 * 60 * 1000L;
    private static final int NOTIFICATION_ID = 2;
    private static final String CHANNEL = "updates";
    private static final int TIMEOUT_MS = 30_000;

    private static Updates instance;

    private final Context context;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final UpdateFlow flow;
    private final String feedUrl;
    private String notifiedTag;

    private Updates(Context context) {
        this.context = context.getApplicationContext();
        this.feedUrl = feedUrl(this.context);
        this.flow = new UpdateFlow(BuildConfig.VERSION_CODE, Process.is64Bit(),
                new File(this.context.getCacheDir(), "updates"),
                this::fetchFeed, Updates::download, new AndroidInstaller(), work, handler::post);
        flow.addListener(this::notifyIfNew);
    }

    static synchronized Updates get(Context context) {
        if (instance == null) instance = new Updates(context);
        return instance;
    }

    UpdateFlow flow() {
        return flow;
    }

    /** Starts the checks. Called once, when the app starts. */
    void start() {
        NotificationChannel channel = new NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("A new version of the app is ready to install");
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
        if (!UpdateFeed.isReleaseBuild(BuildConfig.VERSION_CODE) && !debugFeedSet(context)) return;
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                flow.check();
                handler.postDelayed(this, CHECK_EVERY_MS);
            }
        }, FIRST_CHECK_MS);
    }

    /**
     * Where to ask. A debug build can point at another feed, even a file:// one, by
     * writing its address to files/update-feed:
     * adb shell run-as ca.taibo.familyflow sh -c 'echo URL > files/update-feed'
     */
    private static String feedUrl(Context context) {
        if (BuildConfig.DEBUG) {
            File override = new File(context.getFilesDir(), "update-feed");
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

    private static boolean debugFeedSet(Context context) {
        return BuildConfig.DEBUG && new File(context.getFilesDir(), "update-feed").isFile();
    }

    private String fetchFeed() throws IOException {
        URLConnection connection = open(feedUrl);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        if (connection instanceof HttpURLConnection) {
            int status = ((HttpURLConnection) connection).getResponseCode();
            if (status == 404) throw new IOException("no releases yet");
            if (status != 200) throw new IOException("GitHub answered " + status);
        }
        try (InputStream in = connection.getInputStream()) {
            return new String(readAll(in), StandardCharsets.UTF_8);
        }
    }

    private static void download(String url, File to, UpdateFlow.Progress progress) throws IOException {
        URLConnection connection = open(url);
        if (connection instanceof HttpURLConnection) {
            int status = ((HttpURLConnection) connection).getResponseCode();
            if (status != 200) throw new IOException("GitHub answered " + status);
        }
        long total = connection.getContentLengthLong();
        long done = 0;
        byte[] buffer = new byte[64 * 1024];
        try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(to)) {
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                done += read;
                progress.at(done, total);
            }
        }
        if (total > 0 && done != total) throw new IOException("got " + done + " of " + total + " bytes");
    }

    private static URLConnection open(String url) throws IOException {
        URLConnection connection = new URL(url).openConnection();
        connection.setConnectTimeout(TIMEOUT_MS);
        connection.setReadTimeout(TIMEOUT_MS);
        connection.setRequestProperty("User-Agent", "FamilyFlowAndroid/" + BuildConfig.VERSION_NAME);
        return connection;
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
        return out.toByteArray();
    }

    /** One notification per new version; it goes away once that version is installing or gone. */
    private void notifyIfNew(UpdateFlow f) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        UpdateFeed.Release release = f.release();
        UpdateFlow.State state = f.state();
        if (release == null || state == UpdateFlow.State.INSTALLING) {
            manager.cancel(NOTIFICATION_ID);
            return;
        }
        if (state != UpdateFlow.State.AVAILABLE || release.tag.equals(notifiedTag)) return;
        notifiedTag = release.tag;

        Intent open = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Intent update = new Intent(open).setAction(ACTION_UPDATE);
        Notification notification = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(context.getColor(R.color.theme))
                .setContentTitle("Family Flow " + release.version() + " is ready")
                .setContentText("Tap Update to install it.")
                .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .addAction(new Notification.Action.Builder(null, "Update",
                        PendingIntent.getActivity(context, 1, update, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)).build())
                .setAutoCancel(true)
                .build();
        manager.notify(NOTIFICATION_ID, notification);
    }

    /** What Android said about an install, from UpdateReceiver. */
    void installStatus(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // Android 11 and older, or the first self-update: Android asks the person to confirm.
            Intent confirm = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : legacyIntentExtra(intent);
            if (confirm == null) {
                flow.installFailed("Android didn’t ask to confirm it.");
                return;
            }
            // Not the person leaving the app, or a locked tablet's lock would cover the question.
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
            context.startActivity(confirm);
        } else if (status == PackageInstaller.STATUS_SUCCESS) {
            // Rarely heard: Android replaces this process as it installs.
            context.getSystemService(NotificationManager.class).cancel(NOTIFICATION_ID);
        } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            flow.installFailed("it was cancelled.");
        } else {
            flow.installFailed(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
    }

    @SuppressWarnings("deprecation")
    private static Intent legacyIntentExtra(Intent intent) {
        return intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    private final class AndroidInstaller implements UpdateFlow.Installer {
        @Override
        public boolean allowed() {
            return context.getPackageManager().canRequestPackageInstalls();
        }

        @Override
        public void askToAllow() {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                context.startActivity(settings);
            } catch (android.content.ActivityNotFoundException e) {
                flow.installFailed("this device has no setting to allow it.");
            }
        }

        @Override
        public void install(File apk) throws IOException {
            check(apk);
            PackageInstaller installer = context.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(context.getPackageName());
            params.setSize(apk.length());
            if (Build.VERSION.SDK_INT >= 31) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            }
            int id = installer.createSession(params);
            PackageInstaller.Session session = installer.openSession(id);
            try {
                try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                    session.fsync(out);
                }
                // Explicit, so it may be mutable: PackageInstaller fills in the status.
                Intent status = new Intent(ACTION_INSTALL_STATUS).setClass(context, UpdateReceiver.class);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                session.commit(PendingIntent.getBroadcast(context, id, status, flags).getIntentSender());
            } catch (IOException | RuntimeException e) {
                session.abandon();
                throw e;
            } finally {
                session.close();
            }
        }

        /** Refuses anything but a newer Family Flow, before Android sees it. */
        @SuppressWarnings("deprecation")
        private void check(File apk) throws IOException {
            PackageInfo info = context.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
            if (info == null) throw new IOException("the download isn’t an app");
            if (!context.getPackageName().equals(info.packageName)) throw new IOException("the download is a different app");
            long code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            if (code <= BuildConfig.VERSION_CODE) throw new IOException("the download isn’t newer than this version");
        }
    }
}
