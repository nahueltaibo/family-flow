package ca.taibo.familyflow;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.junit.Test;

public class UpdateFeedTest {
    static String release(String tag, String... assetNames) {
        StringBuilder assets = new StringBuilder();
        for (String name : assetNames) {
            if (assets.length() > 0) assets.append(',');
            assets.append("{\"name\":\"").append(name).append("\",\"size\":1234,")
                    .append("\"browser_download_url\":\"https://example.test/").append(tag).append('/').append(name).append("\"}");
        }
        return "{\"tag_name\":\"" + tag + "\",\"draft\":false,\"prerelease\":false,\"assets\":[" + assets + "]}";
    }

    @Test
    public void versionCodeMatchesTheAndroidWorkflow() {
        assertEquals(1_001_079, UpdateFeed.versionCodeOf("v0.1.79"));
        assertEquals(1_001_079, UpdateFeed.versionCodeOf("0.1.79"));
        assertEquals(2_002_000, UpdateFeed.versionCodeOf("v1.2.0"));
    }

    @Test
    public void versionCodeRefusesOtherTags() {
        assertEquals(-1, UpdateFeed.versionCodeOf(null));
        assertEquals(-1, UpdateFeed.versionCodeOf("latest"));
        assertEquals(-1, UpdateFeed.versionCodeOf("v0.1"));
        assertEquals(-1, UpdateFeed.versionCodeOf("v0.1.79-beta"));
        assertEquals(-1, UpdateFeed.versionCodeOf("v0.1.1000"));
    }

    @Test
    public void onlyTagBuildsAreReleaseBuilds() {
        assertTrue(UpdateFeed.isReleaseBuild(1_001_079));
        assertFalse(UpdateFeed.isReleaseBuild(1));
        assertFalse(UpdateFeed.isReleaseBuild(412));
    }

    @Test
    public void parsesTheReleaseAndItsApk() throws JSONException {
        UpdateFeed.Release r = UpdateFeed.parse(release("v0.1.80", "family-flow.apk"), true);
        assertEquals("v0.1.80", r.tag);
        assertEquals("0.1.80", r.version());
        assertEquals(1_001_080, r.versionCode);
        assertEquals("family-flow.apk", r.apkName);
        assertEquals("https://example.test/v0.1.80/family-flow.apk", r.apkUrl);
        assertEquals(1234, r.apkSize);
    }

    @Test
    public void picksThe32BitApkOnlyOn32BitDevices() throws JSONException {
        String json = release("v0.1.80", "notes.txt", "family-flow-v0.1.80-32bit.apk", "family-flow-v0.1.80.apk");
        assertEquals("family-flow-v0.1.80.apk", UpdateFeed.parse(json, true).apkName);
        assertEquals("family-flow-v0.1.80-32bit.apk", UpdateFeed.parse(json, false).apkName);
        // With one APK, every device gets it.
        assertEquals("family-flow.apk", UpdateFeed.parse(release("v0.1.80", "family-flow.apk"), false).apkName);
        assertEquals("x-32bit.apk", UpdateFeed.parse(release("v0.1.80", "x-32bit.apk"), true).apkName);
    }

    @Test
    public void skipsDraftsPrereleasesOddTagsAndReleasesWithoutAnApk() throws JSONException {
        assertNull(UpdateFeed.parse(release("v0.1.80", "family-flow.apk").replace("\"draft\":false", "\"draft\":true"), true));
        assertNull(UpdateFeed.parse(release("v0.1.80", "family-flow.apk").replace("\"prerelease\":false", "\"prerelease\":true"), true));
        assertNull(UpdateFeed.parse(release("nightly", "family-flow.apk"), true));
        assertNull(UpdateFeed.parse(release("v0.1.80", "notes.txt"), true));
        assertNull(UpdateFeed.parse("{\"tag_name\":\"v0.1.80\"}", true));
    }

    @Test(expected = JSONException.class)
    public void failsOnAnAnswerThatIsNotARelease() throws JSONException {
        UpdateFeed.parse("{\"message\":\"Not Found\"}", true);
    }

    @Test
    public void newerOnlyWhenTheCodeIsHigher() throws JSONException {
        UpdateFeed.Release r = UpdateFeed.parse(release("v0.1.80", "family-flow.apk"), true);
        assertTrue(UpdateFeed.isNewer(r, 1_001_079));
        assertFalse(UpdateFeed.isNewer(r, 1_001_080));
        assertFalse(UpdateFeed.isNewer(r, 1_001_081));
        assertFalse(UpdateFeed.isNewer(null, 1));
    }
}
