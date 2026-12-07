package ca.taibo.familyflow.update;

import java.io.File;
import java.io.IOException;
import java.util.Objects;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executor;

/**
 * The update's state machine, with no Android in it so it can be unit-tested.
 * Idle → Checking → UpToDate or Available → Downloading → Installing.
 * Any step can end in Failed. A failed install keeps the downloaded APK, so
 * Try again only installs.
 */
public final class Updater {
    public enum Status { IDLE, CHECKING, UP_TO_DATE, AVAILABLE, DOWNLOADING, INSTALLING, FAILED }

    /** A snapshot of where the update is. */
    public static final class State {
        public final Status status;
        /** The newer release, when there is one. */
        public final Release release;
        /** 0 to 1 while downloading, or -1 when the size isn't known. */
        public final float progress;
        public final String error;
        /** Android must allow this app to install apps first; the app retries when it's back. */
        public final boolean waitingForPermission;

        State(Status status, Release release, float progress, String error, boolean waitingForPermission) {
            this.status = status;
            this.release = release;
            this.progress = progress;
            this.error = error;
            this.waitingForPermission = waitingForPermission;
        }

        /** True when there's a newer release to install, whatever is happening to it. */
        public boolean hasUpdate() {
            return release != null;
        }

        @Override
        public boolean equals(Object o) {
            if (!(o instanceof State)) return false;
            State s = (State) o;
            return status == s.status && release == s.release && progress == s.progress
                    && Objects.equals(error, s.error) && waitingForPermission == s.waitingForPermission;
        }

        @Override
        public int hashCode() {
            return Objects.hash(status, release, progress, error, waitingForPermission);
        }
    }

    /** Fetches the latest release's JSON. */
    public interface Feed {
        String fetch() throws IOException;
    }

    public interface Progress {
        /** done bytes of total, which is -1 when unknown. */
        void onProgress(long done, long total);
    }

    /** Downloads a URL into a file, reporting progress. */
    public interface Downloader {
        void download(String url, File to, Progress progress) throws IOException;
    }

    /** Android's side: the install permission and PackageInstaller. */
    public interface Installer {
        boolean canInstall();

        /** Sends the person to the "Install unknown apps" switch for this app. */
        void askPermission();

        /** Hands the APK to Android. The result comes back through installFailed or installCancelled. */
        void install(File apk) throws IOException;
    }

    public interface Listener {
        void onChange(State state);
    }

    private final int installedCode;
    private final boolean is64Bit;
    private final Feed feed;
    private final Downloader downloader;
    private final Installer installer;
    private final File dir;
    private final Executor background;
    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private State state = new State(Status.IDLE, null, 0, null, false);

    public Updater(int installedCode, boolean is64Bit, Feed feed, Downloader downloader, Installer installer, File dir, Executor background) {
        this.installedCode = installedCode;
        this.is64Bit = is64Bit;
        this.feed = feed;
        this.downloader = downloader;
        this.installer = installer;
        this.dir = dir;
        this.background = background;
    }

    public synchronized State state() {
        return state;
    }

    public void addListener(Listener listener) {
        listeners.add(listener);
    }

    public void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    private boolean busy(State s) {
        return s.status == Status.CHECKING || s.status == Status.DOWNLOADING || s.status == Status.INSTALLING;
    }

    /** Asks GitHub for the latest release. Does nothing while something else is running. */
    public void check() {
        synchronized (this) {
            if (busy(state)) return;
            set(new State(Status.CHECKING, state.release, 0, null, state.waitingForPermission));
        }
        background.execute(() -> {
            Release latest;
            try {
                latest = ReleaseFeed.parse(feed.fetch(), is64Bit);
            } catch (Exception e) {
                synchronized (this) {
                    set(new State(Status.FAILED, state.release, 0, "Couldn’t check for updates: " + message(e), state.waitingForPermission));
                }
                return;
            }
            synchronized (this) {
                if (latest == null || latest.versionCode <= installedCode) {
                    set(new State(Status.UP_TO_DATE, null, 0, null, false));
                    cleanUp(null);
                } else {
                    // Same release as before: keep it, so a waiting permission still applies.
                    boolean same = state.release != null && state.release.tag.equals(latest.tag);
                    set(new State(Status.AVAILABLE, latest, 0, null, same && state.waitingForPermission));
                    cleanUp(latest);
                }
            }
        });
    }

    /** Downloads and installs the newer release, asking for the install permission first when needed. */
    public void update() {
        Release release;
        synchronized (this) {
            if (busy(state) || state.release == null) return;
            release = state.release;
            if (!installer.canInstall()) {
                set(new State(Status.AVAILABLE, release, 0, null, true));
                installer.askPermission();
                return;
            }
            set(new State(Status.DOWNLOADING, release, apk(release).exists() ? 1 : 0, null, false));
        }
        background.execute(() -> {
            File apk = apk(release);
            try {
                if (!apk.exists()) download(release, apk);
                synchronized (this) {
                    set(new State(Status.INSTALLING, release, 1, null, false));
                }
                installer.install(apk);
            } catch (Exception e) {
                synchronized (this) {
                    if (state.release == release) set(new State(Status.FAILED, release, 0, "The update failed: " + message(e), false));
                }
            }
        });
    }

    /** Back in the app: if the person just allowed installs, carry on. */
    public void onResume() {
        boolean go;
        synchronized (this) {
            go = state.waitingForPermission && state.status == Status.AVAILABLE && installer.canInstall();
        }
        if (go) update();
    }

    /** Android didn't install it. The APK stays, so trying again skips the download. */
    public synchronized void installFailed(String why) {
        if (state.release == null) return;
        set(new State(Status.FAILED, state.release, 0, "Android didn’t install the update" + (why == null || why.isEmpty() ? "." : ": " + why), false));
    }

    /** The person said no on Android's install screen. */
    public synchronized void installCancelled() {
        if (state.release == null) return;
        set(new State(Status.AVAILABLE, state.release, 0, null, false));
    }

    File apk(Release release) {
        return new File(dir, release.fileName());
    }

    private void download(Release release, File apk) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("can’t write to " + dir);
        File part = new File(dir, apk.getName() + ".part");
        //noinspection ResultOfMethodCallIgnored
        part.delete();
        long[] lastPercent = {-1};
        downloader.download(release.apkUrl, part, (done, total) -> {
            long size = total > 0 ? total : release.apkSize;
            float progress = size > 0 ? Math.min(1f, (float) done / size) : -1;
            long percent = progress < 0 ? -1 : (long) (progress * 100);
            if (percent == lastPercent[0] && percent >= 0) return;
            lastPercent[0] = percent;
            synchronized (this) {
                if (state.status == Status.DOWNLOADING) set(new State(Status.DOWNLOADING, release, progress, null, false));
            }
        });
        if (release.apkSize > 0 && part.length() != release.apkSize) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("the download was cut short");
        }
        if (!part.renameTo(apk)) throw new IOException("can’t save the download");
    }

    /** Deletes APKs and partial downloads of every release but this one. */
    private void cleanUp(Release keep) {
        File[] files = dir.listFiles();
        if (files == null) return;
        String keepName = keep == null ? null : keep.fileName();
        for (File f : files) {
            if (!f.getName().equals(keepName)) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private void set(State next) {
        if (next.equals(state)) return;
        state = next;
        for (Listener l : listeners) l.onChange(next);
    }

    private static String message(Exception e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }
}
