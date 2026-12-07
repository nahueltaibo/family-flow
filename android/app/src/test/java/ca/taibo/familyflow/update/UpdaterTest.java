package ca.taibo.familyflow.update;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

public class UpdaterTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final int INSTALLED = ReleaseFeed.versionCode("v0.1.79");

    private String feedJson;
    private IOException feedError;
    private int downloads;
    private IOException downloadError;
    private boolean allowed = true;
    private int permissionAsks;
    private final List<File> installed = new ArrayList<>();
    private IOException installError;
    private final List<Updater.Status> seen = new ArrayList<>();
    private File dir;
    private Updater updater;

    @Before
    public void setUp() {
        dir = new File(tmp.getRoot(), "updates");
        Updater.Feed feed = () -> {
            if (feedError != null) throw feedError;
            return feedJson;
        };
        Updater.Downloader downloader = (url, to, progress) -> {
            downloads++;
            if (downloadError != null) throw downloadError;
            try (FileOutputStream out = new FileOutputStream(to)) {
                out.write(new byte[600]);
                progress.onProgress(600, 1234);
                out.write(new byte[634]);
                progress.onProgress(1234, 1234);
            }
        };
        Updater.Installer installer = new Updater.Installer() {
            @Override
            public boolean canInstall() {
                return allowed;
            }

            @Override
            public void askPermission() {
                permissionAsks++;
            }

            @Override
            public void install(File apk) throws IOException {
                if (installError != null) throw installError;
                installed.add(apk);
            }
        };
        // Runs "background" work right away, so each call finishes before it returns.
        updater = new Updater(INSTALLED, true, feed, downloader, installer, dir, Runnable::run);
        updater.addListener(s -> seen.add(s.status));
    }

    private void publish(String tag) {
        feedJson = ReleaseFeedTest.release(tag, "", "family-flow.apk");
    }

    @Test
    public void aNewerReleaseIsAvailable() {
        publish("v0.1.80");
        updater.check();
        assertEquals(Updater.Status.AVAILABLE, updater.state().status);
        assertEquals("v0.1.80", updater.state().release.tag);
        assertEquals(List.of(Updater.Status.CHECKING, Updater.Status.AVAILABLE), seen);
    }

    @Test
    public void theSameOrAnOlderReleaseIsUpToDate() {
        publish("v0.1.79");
        updater.check();
        assertEquals(Updater.Status.UP_TO_DATE, updater.state().status);
        assertFalse(updater.state().hasUpdate());

        publish("v0.1.12");
        updater.check();
        assertEquals(Updater.Status.UP_TO_DATE, updater.state().status);
    }

    @Test
    public void aReleaseWithoutAnApkIsUpToDate() {
        feedJson = ReleaseFeedTest.release("v0.1.80", "");
        updater.check();
        assertEquals(Updater.Status.UP_TO_DATE, updater.state().status);
    }

    @Test
    public void aFailedCheckSaysWhy() {
        feedError = new IOException("HTTP 403");
        updater.check();
        assertEquals(Updater.Status.FAILED, updater.state().status);
        assertEquals("Couldn’t check for updates: HTTP 403", updater.state().error);

        feedError = null;
        feedJson = "not json";
        updater.check();
        assertEquals(Updater.Status.FAILED, updater.state().status);
    }

    @Test
    public void updateDownloadsThenInstalls() {
        publish("v0.1.80");
        updater.check();
        seen.clear();
        updater.update();
        assertEquals(Updater.Status.INSTALLING, updater.state().status);
        assertEquals(List.of(new File(dir, "family-flow-0.1.80.apk")), installed);
        assertTrue(installed.get(0).isFile());
        assertEquals(1234, installed.get(0).length());
        assertFalse(new File(dir, "family-flow-0.1.80.apk.part").exists());
        assertEquals(Updater.Status.DOWNLOADING, seen.get(0));
        assertEquals(Updater.Status.INSTALLING, seen.get(seen.size() - 1));
    }

    @Test
    public void updateWithNothingNewDoesNothing() {
        updater.update();
        publish("v0.1.79");
        updater.check();
        updater.update();
        assertEquals(0, downloads);
        assertTrue(installed.isEmpty());
    }

    @Test
    public void asksForTheInstallPermissionAndCarriesOnOnceAllowed() {
        allowed = false;
        publish("v0.1.80");
        updater.check();
        updater.update();
        assertEquals(1, permissionAsks);
        assertEquals(0, downloads);
        assertTrue(updater.state().waitingForPermission);
        assertEquals(Updater.Status.AVAILABLE, updater.state().status);

        // Back without allowing it: still waiting, nothing else happens.
        updater.onResume();
        assertEquals(0, downloads);
        assertTrue(updater.state().waitingForPermission);

        // A periodic check of the same release keeps the wait.
        updater.check();
        assertTrue(updater.state().waitingForPermission);

        allowed = true;
        updater.onResume();
        assertEquals(1, downloads);
        assertEquals(1, installed.size());
        assertFalse(updater.state().waitingForPermission);
    }

    @Test
    public void onResumeWithoutAWaitDoesNothing() {
        publish("v0.1.80");
        updater.check();
        updater.onResume();
        assertEquals(0, downloads);
        assertEquals(Updater.Status.AVAILABLE, updater.state().status);
    }

    @Test
    public void aFailedDownloadCanBeRetried() {
        publish("v0.1.80");
        updater.check();
        downloadError = new IOException("connection reset");
        updater.update();
        assertEquals(Updater.Status.FAILED, updater.state().status);
        assertEquals("The update failed: connection reset", updater.state().error);
        assertNotNull(updater.state().release);

        downloadError = null;
        updater.update();
        assertEquals(Updater.Status.INSTALLING, updater.state().status);
        assertEquals(1, installed.size());
    }

    @Test
    public void aShortDownloadIsThrownAway() {
        feedJson = ReleaseFeedTest.release("v0.1.80", "", "family-flow.apk").replace("\"size\":1234", "\"size\":99999");
        updater.check();
        updater.update();
        assertEquals(Updater.Status.FAILED, updater.state().status);
        assertEquals("The update failed: the download was cut short", updater.state().error);
        assertArrayEquals(new String[0], dir.list());
    }

    @Test
    public void aFailedInstallKeepsTheApkSoRetryOnlyInstalls() {
        publish("v0.1.80");
        updater.check();
        updater.update();
        updater.installFailed("INSTALL_FAILED_UPDATE_INCOMPATIBLE");
        assertEquals(Updater.Status.FAILED, updater.state().status);
        assertEquals("Android didn’t install the update: INSTALL_FAILED_UPDATE_INCOMPATIBLE", updater.state().error);

        updater.update();
        assertEquals(1, downloads);
        assertEquals(2, installed.size());
    }

    @Test
    public void anInstallThatThrowsFails() {
        publish("v0.1.80");
        updater.check();
        installError = new IOException("session closed");
        updater.update();
        assertEquals(Updater.Status.FAILED, updater.state().status);
        assertEquals("The update failed: session closed", updater.state().error);
    }

    @Test
    public void saidNoOnAndroidsScreenGoesBackToAvailable() {
        publish("v0.1.80");
        updater.check();
        updater.update();
        updater.installCancelled();
        assertEquals(Updater.Status.AVAILABLE, updater.state().status);
        assertNull(updater.state().error);
    }

    @Test
    public void anOlderDownloadIsDeletedWhenANewerReleaseShowsUp() throws IOException {
        publish("v0.1.80");
        updater.check();
        updater.update();
        updater.installFailed(null);
        assertTrue(new File(dir, "family-flow-0.1.80.apk").exists());

        publish("v0.1.81");
        updater.check();
        assertEquals("v0.1.81", updater.state().release.tag);
        assertFalse(new File(dir, "family-flow-0.1.80.apk").exists());
    }

    @Test
    public void upToDateClearsOldDownloads() throws IOException {
        assertTrue(dir.mkdirs());
        assertTrue(new File(dir, "family-flow-0.1.79.apk").createNewFile());
        publish("v0.1.79");
        updater.check();
        assertArrayEquals(new String[0], dir.list());
    }

    @Test
    public void reportsDownloadProgress() {
        List<Float> progress = new ArrayList<>();
        updater.addListener(s -> {
            if (s.status == Updater.Status.DOWNLOADING) progress.add(s.progress);
        });
        publish("v0.1.80");
        updater.check();
        updater.update();
        assertEquals(List.of(0f, 600f / 1234, 1f), progress);
    }
}
