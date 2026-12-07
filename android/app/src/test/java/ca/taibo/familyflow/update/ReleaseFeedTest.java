package ca.taibo.familyflow.update;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import org.json.JSONException;
import org.junit.Test;

public class ReleaseFeedTest {
    static String release(String tag, String extra, String... assetNames) {
        StringBuilder assets = new StringBuilder();
        for (String name : assetNames) {
            if (assets.length() > 0) assets.append(',');
            assets.append("{\"name\":\"").append(name).append("\",\"size\":1234,")
                    .append("\"browser_download_url\":\"https://github.com/o/r/releases/download/").append(tag).append('/').append(name).append("\"}");
        }
        return "{\"tag_name\":\"" + tag + "\"" + extra + ",\"assets\":[" + assets + "]}";
    }

    @Test
    public void versionCodeMatchesTheAndroidWorkflow() {
        // android.yml: major * 1000000 + minor * 1000 + patch + 1000000
        assertEquals(1_001_040, ReleaseFeed.versionCode("v0.1.40"));
        assertEquals(1_001_079, ReleaseFeed.versionCode("v0.1.79"));
        assertEquals(1_002_000, ReleaseFeed.versionCode("v0.2.0"));
        assertEquals(2_000_000, ReleaseFeed.versionCode("v1.0.0"));
        assertEquals(1_001_040, ReleaseFeed.versionCode("0.1.40"));
    }

    @Test
    public void otherTagsHaveNoVersionCode() {
        assertEquals(-1, ReleaseFeed.versionCode(null));
        assertEquals(-1, ReleaseFeed.versionCode(""));
        assertEquals(-1, ReleaseFeed.versionCode("latest"));
        assertEquals(-1, ReleaseFeed.versionCode("v0.1"));
        assertEquals(-1, ReleaseFeed.versionCode("v0.1.40-beta"));
        assertEquals(-1, ReleaseFeed.versionCode("v0.1.4000"));
    }

    @Test
    public void readsTheTagAndTheApk() throws JSONException {
        Release r = ReleaseFeed.parse(release("v0.1.80", "", "family-flow.apk"), true);
        assertNotNull(r);
        assertEquals("v0.1.80", r.tag);
        assertEquals("0.1.80", r.version());
        assertEquals(1_001_080, r.versionCode);
        assertEquals("https://github.com/o/r/releases/download/v0.1.80/family-flow.apk", r.apkUrl);
        assertEquals(1234, r.apkSize);
        assertEquals("family-flow-0.1.80.apk", r.fileName());
    }

    @Test
    public void skipsDraftsPrereleasesAndOddTags() throws JSONException {
        assertNull(ReleaseFeed.parse(release("v0.1.80", ",\"draft\":true", "family-flow.apk"), true));
        assertNull(ReleaseFeed.parse(release("v0.1.80", ",\"prerelease\":true", "family-flow.apk"), true));
        assertNull(ReleaseFeed.parse(release("nightly", "", "family-flow.apk"), true));
    }

    @Test
    public void needsAnApk() throws JSONException {
        assertNull(ReleaseFeed.parse(release("v0.1.80", ""), true));
        assertNull(ReleaseFeed.parse(release("v0.1.80", "", "notes.txt", "family-flow.aab"), true));
        assertNull(ReleaseFeed.parse("{\"tag_name\":\"v0.1.80\"}", true));
    }

    @Test
    public void picksThe32BitApkOnlyOnA32BitPhone() throws JSONException {
        String both = release("v0.1.80", "", "family-flow-32bit.apk", "family-flow.apk");
        assertEquals("https://github.com/o/r/releases/download/v0.1.80/family-flow.apk", ReleaseFeed.parse(both, true).apkUrl);
        assertEquals("https://github.com/o/r/releases/download/v0.1.80/family-flow-32bit.apk", ReleaseFeed.parse(both, false).apkUrl);
        // No 32-bit build: the plain one works everywhere.
        assertEquals("https://github.com/o/r/releases/download/v0.1.80/family-flow.apk",
                ReleaseFeed.parse(release("v0.1.80", "", "family-flow.apk"), false).apkUrl);
    }

    @Test
    public void refusesSomethingThatIsntJson() {
        assertThrows(JSONException.class, () -> ReleaseFeed.parse("<html>rate limited</html>", true));
    }
}
