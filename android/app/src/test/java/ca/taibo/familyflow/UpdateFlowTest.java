package ca.taibo.familyflow;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;

public class UpdateFlowTest {
    private static final long INSTALLED = 1_001_079;

    private File dir;
    private String feedAnswer;
    private IOException feedError;
    private IOException downloadError;
    private int downloads;
    private boolean allowed = true;
    private int askedToAllow;
    private final List<File> installed = new ArrayList<>();
    private IOException installError;
    private UpdateFlow flow;
    private final List<UpdateFlow.State> seen = new ArrayList<>();

    @Before
    public void setUp() throws IOException {
        dir = Files.createTempDirectory("updates").toFile();
        flow = new UpdateFlow(INSTALLED, true, dir,
                () -> {
                    if (feedError != null) throw feedError;
                    return feedAnswer;
                },
                (url, to, progress) -> {
                    downloads++;
                    if (downloadError != null) throw downloadError;
                    try (FileOutputStream out = new FileOutputStream(to)) {
                        out.write(new byte[1234]);
                    }
                    progress.at(617, 1234);
                    progress.at(1234, 1234);
                },
                new UpdateFlow.Installer() {
                    @Override
                    public boolean allowed() {
                        return allowed;
                    }

                    @Override
                    public void askToAllow() {
                        askedToAllow++;
                    }

                    @Override
                    public void install(File apk) throws IOException {
                        if (installError != null) throw installError;
                        installed.add(apk);
                    }
                },
                Runnable::run, Runnable::run);
        flow.addListener(f -> seen.add(f.state()));
    }

    @After
    public void tearDown() {
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) f.delete();
        dir.delete();
    }

    @Test
    public void findsANewerRelease() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        assertEquals(UpdateFlow.State.AVAILABLE, flow.state());
        assertEquals("v0.1.80", flow.release().tag);
        assertTrue(seen.contains(UpdateFlow.State.CHECKING));
    }

    @Test
    public void upToDateWhenTheLatestIsThisVersionOrOlder() throws IOException {
        new File(dir, "family-flow-v0.1.79.apk").createNewFile();
        feedAnswer = UpdateFeedTest.release("v0.1.79", "family-flow.apk");
        flow.check();
        assertEquals(UpdateFlow.State.UP_TO_DATE, flow.state());
        assertNull(flow.release());
        assertEquals("old downloads are cleared", 0, dir.listFiles().length);

        feedAnswer = UpdateFeedTest.release("v0.1.70", "family-flow.apk");
        flow.check();
        assertEquals(UpdateFlow.State.UP_TO_DATE, flow.state());
    }

    @Test
    public void aFailedCheckSaysWhy() {
        feedError = new IOException("no releases yet");
        flow.check();
        assertEquals(UpdateFlow.State.FAILED, flow.state());
        assertNull(flow.release());
        assertTrue(flow.error().contains("no releases yet"));

        feedError = null;
        feedAnswer = "not json";
        flow.check();
        assertEquals(UpdateFlow.State.FAILED, flow.state());
    }

    @Test
    public void aFailedCheckKeepsAReleaseAlreadyFound() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        feedError = new IOException("offline");
        flow.check();
        assertEquals(UpdateFlow.State.AVAILABLE, flow.state());
        assertEquals("v0.1.80", flow.release().tag);
    }

    @Test
    public void aNewerReleaseReplacesTheOneFound() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        feedAnswer = UpdateFeedTest.release("v0.1.81", "family-flow.apk");
        flow.check();
        assertEquals("v0.1.81", flow.release().tag);
    }

    @Test
    public void downloadsThenInstalls() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        flow.update();
        assertEquals(UpdateFlow.State.INSTALLING, flow.state());
        assertEquals(1, installed.size());
        assertEquals("family-flow-v0.1.80.apk", installed.get(0).getName());
        assertEquals(1234, installed.get(0).length());
        assertFalse("no .part left", new File(dir, "family-flow-v0.1.80.apk.part").exists());
        assertTrue(seen.contains(UpdateFlow.State.DOWNLOADING));
        assertEquals(100, flow.percent());
    }

    @Test
    public void updateDoesNothingWithoutARelease() {
        flow.update();
        assertEquals(UpdateFlow.State.IDLE, flow.state());
        assertEquals(0, downloads);
    }

    @Test
    public void aFailedDownloadCanBeRetried() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        downloadError = new IOException("connection reset");
        flow.update();
        assertEquals(UpdateFlow.State.FAILED, flow.state());
        assertTrue(flow.error().contains("connection reset"));
        assertEquals("the release is kept for Try again", "v0.1.80", flow.release().tag);
        assertEquals(0, dir.listFiles().length);

        downloadError = null;
        flow.update();
        assertEquals(UpdateFlow.State.INSTALLING, flow.state());
        assertEquals(1, installed.size());
    }

    @Test
    public void aRetryAfterAFailedInstallOnlyInstalls() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        flow.update();
        flow.installFailed("INSTALL_FAILED_UPDATE_INCOMPATIBLE");
        assertEquals(UpdateFlow.State.FAILED, flow.state());
        assertTrue(flow.error().contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE"));

        flow.update();
        assertEquals(1, downloads);
        assertEquals(2, installed.size());
    }

    @Test
    public void aRefusedApkIsDeletedSoTheRetryDownloadsAgain() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        installError = new IOException("the download is a different app");
        flow.update();
        assertEquals(UpdateFlow.State.FAILED, flow.state());
        assertTrue(flow.error().contains("different app"));
        assertFalse(new File(dir, "family-flow-v0.1.80.apk").exists());

        installError = null;
        flow.update();
        assertEquals(2, downloads);
        assertEquals(1, installed.size());
    }

    @Test
    public void asksToAllowInstallsThenCarriesOnWhenTheAppComesBack() {
        allowed = false;
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        flow.update();
        assertEquals(1, askedToAllow);
        assertTrue(flow.waitingForPermission());
        assertEquals(UpdateFlow.State.AVAILABLE, flow.state());
        assertTrue(installed.isEmpty());

        flow.resumed();
        assertTrue("still not allowed: keeps waiting", flow.waitingForPermission());
        assertTrue(installed.isEmpty());

        allowed = true;
        flow.resumed();
        assertFalse(flow.waitingForPermission());
        assertEquals(1, installed.size());
        assertEquals("the download is reused", 1, downloads);

        flow.resumed();
        assertEquals("resuming again does nothing", 1, installed.size());
    }

    @Test
    public void updateNowChecksFirstWhenNothingIsKnownYet() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.checkAndUpdate();
        assertEquals(UpdateFlow.State.INSTALLING, flow.state());
        assertEquals(1, installed.size());
    }

    @Test
    public void updateNowDoesNothingMoreWhenAlreadyUpToDate() {
        feedAnswer = UpdateFeedTest.release("v0.1.79", "family-flow.apk");
        flow.checkAndUpdate();
        assertEquals(UpdateFlow.State.UP_TO_DATE, flow.state());
        assertEquals(0, downloads);

        // A later background check that finds one doesn't start a download by itself.
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        assertEquals(UpdateFlow.State.AVAILABLE, flow.state());
        assertEquals(0, downloads);
    }

    @Test
    public void updateNowUsesTheReleaseAlreadyFound() {
        feedAnswer = UpdateFeedTest.release("v0.1.80", "family-flow.apk");
        flow.check();
        feedError = new IOException("offline");
        flow.checkAndUpdate();
        assertEquals(1, installed.size());
    }
}
