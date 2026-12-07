package ca.taibo.familyflow;

import java.io.File;
import java.io.IOException;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executor;

/**
 * Checking for, downloading and installing a new release, with no Android in it:
 * the feed, the download and the installer come in from outside, so tests can fake them.
 * Every change of state reaches the listeners on the main executor.
 */
final class UpdateFlow {
    enum State { IDLE, CHECKING, UP_TO_DATE, AVAILABLE, DOWNLOADING, INSTALLING, FAILED }

    interface Feed {
        /** GitHub's answer for the latest release, as text. */
        String latest() throws IOException;
    }

    interface Progress {
        void at(long done, long total);
    }

    interface Downloader {
        void download(String url, File to, Progress progress) throws IOException;
    }

    interface Installer {
        /** Whether Android lets this app install others ("Install unknown apps"). */
        boolean allowed();

        /** Opens the setting for it. The flow retries when the app comes back. */
        void askToAllow();

        /** Hands the APK to Android. Throws when it isn't a newer Family Flow. */
        void install(File apk) throws IOException;
    }

    interface Listener {
        void changed(UpdateFlow flow);
    }

    private final long installedVersionCode;
    private final boolean is64Bit;
    private final File dir;
    private final Feed feed;
    private final Downloader downloader;
    private final Installer installer;
    private final Executor work;
    private final Executor main;
    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();

    private State state = State.IDLE;
    private UpdateFeed.Release release;
    private int percent = -1;
    private String error;
    private boolean waitingForPermission;
    private boolean updateWhenFound;

    UpdateFlow(long installedVersionCode, boolean is64Bit, File dir, Feed feed, Downloader downloader,
               Installer installer, Executor work, Executor main) {
        this.installedVersionCode = installedVersionCode;
        this.is64Bit = is64Bit;
        this.dir = dir;
        this.feed = feed;
        this.downloader = downloader;
        this.installer = installer;
        this.work = work;
        this.main = main;
    }

    synchronized State state() {
        return state;
    }

    /** The newer release, once a check found one. */
    synchronized UpdateFeed.Release release() {
        return release;
    }

    /** Download progress, 0 to 100, or -1 when the size isn't known. */
    synchronized int percent() {
        return percent;
    }

    synchronized String error() {
        return error;
    }

    synchronized boolean waitingForPermission() {
        return waitingForPermission;
    }

    void addListener(Listener listener) {
        listeners.add(listener);
    }

    void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    private synchronized boolean busy() {
        return state == State.CHECKING || state == State.DOWNLOADING || state == State.INSTALLING;
    }

    /**
     * Asks the feed for the latest release. Does nothing while busy. When a release is
     * already known, a failed check keeps it, and a newer one replaces it.
     */
    void check() {
        State before;
        UpdateFeed.Release known;
        synchronized (this) {
            if (busy()) return;
            before = state;
            known = release;
            state = State.CHECKING;
            if (known == null) error = null;
        }
        notifyListeners();
        work.execute(() -> {
            UpdateFeed.Release found;
            try {
                found = UpdateFeed.parse(feed.latest(), is64Bit);
            } catch (Exception e) {
                takeUpdateWhenFound();
                if (known != null) set(before, known, error());
                else set(State.FAILED, null, "Couldn’t check for updates: " + describe(e));
                return;
            }
            if (UpdateFeed.isNewer(found, installedVersionCode)) {
                if (known != null && known.versionCode >= found.versionCode) set(before, known, error());
                else set(State.AVAILABLE, found, null);
                if (takeUpdateWhenFound()) main.execute(this::update);
            } else {
                takeUpdateWhenFound();
                clearDownloads(null);
                set(State.UP_TO_DATE, null, null);
            }
        });
    }

    /**
     * Update now, from the notification's Update: installs the release already found,
     * or checks first when the app started fresh and hasn't found one yet.
     */
    void checkAndUpdate() {
        synchronized (this) {
            if (release == null) {
                updateWhenFound = true;
            }
        }
        if (updateWhenFound()) check();
        else update();
    }

    private synchronized boolean updateWhenFound() {
        return updateWhenFound;
    }

    /** Downloads the release when it isn't here yet, then installs it. */
    void update() {
        UpdateFeed.Release target;
        synchronized (this) {
            if (busy() || release == null) return;
            target = release;
        }
        File apk = apkFile(target);
        if (apk.isFile() && (target.apkSize < 0 || apk.length() == target.apkSize)) {
            install(apk);
            return;
        }
        synchronized (this) {
            state = State.DOWNLOADING;
            percent = target.apkSize > 0 ? 0 : -1;
            error = null;
        }
        notifyListeners();
        work.execute(() -> {
            clearDownloads(apk);
            File part = new File(dir, apk.getName() + ".part");
            try {
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("can’t make " + dir);
                downloader.download(target.apkUrl, part, this::progress);
                if (!part.renameTo(apk)) throw new IOException("can’t save the download");
            } catch (Exception e) {
                part.delete();
                set(State.FAILED, target, "The download didn’t finish: " + describe(e));
                return;
            }
            main.execute(() -> install(apk));
        });
    }

    /** Called when the app comes back to the front, maybe from the "Install unknown apps" setting. */
    void resumed() {
        UpdateFeed.Release target;
        synchronized (this) {
            if (!waitingForPermission || release == null) return;
            if (!installer.allowed()) return;
            waitingForPermission = false;
            target = release;
        }
        File apk = apkFile(target);
        if (apk.isFile()) install(apk);
        else update();
    }

    /** Android said the install failed. The download stays, so a retry only installs. */
    void installFailed(String message) {
        UpdateFeed.Release target;
        synchronized (this) {
            target = release;
        }
        set(State.FAILED, target, message == null || message.isEmpty() ? "The update didn’t install." : "The update didn’t install: " + message);
    }

    private void install(File apk) {
        UpdateFeed.Release target;
        synchronized (this) {
            target = release;
            if (!installer.allowed()) {
                waitingForPermission = true;
                state = State.AVAILABLE;
                error = null;
            } else {
                waitingForPermission = false;
                state = State.INSTALLING;
            }
        }
        notifyListeners();
        if (waitingForPermission()) {
            installer.askToAllow();
            return;
        }
        work.execute(() -> {
            try {
                installer.install(apk);
            } catch (Exception e) {
                apk.delete();
                set(State.FAILED, target, "The update didn’t install: " + describe(e));
            }
        });
    }

    private synchronized boolean takeUpdateWhenFound() {
        boolean was = updateWhenFound;
        updateWhenFound = false;
        return was;
    }

    private void progress(long done, long total) {
        int next = total > 0 ? (int) Math.min(100, done * 100 / total) : -1;
        synchronized (this) {
            if (next == percent) return;
            percent = next;
        }
        notifyListeners();
    }

    private void set(State next, UpdateFeed.Release found, String message) {
        synchronized (this) {
            state = next;
            release = found;
            error = message;
        }
        notifyListeners();
    }

    private void notifyListeners() {
        main.execute(() -> {
            for (Listener listener : listeners) listener.changed(this);
        });
    }

    File apkFile(UpdateFeed.Release target) {
        return new File(dir, "family-flow-" + target.tag + ".apk");
    }

    /** Removes old downloads, keeping one file when given. */
    private void clearDownloads(File keep) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (keep == null || !file.getName().equals(keep.getName())) file.delete();
        }
    }

    private static String describe(Exception e) {
        String message = e.getMessage();
        return message == null || message.isEmpty() ? e.getClass().getSimpleName() : message;
    }
}
