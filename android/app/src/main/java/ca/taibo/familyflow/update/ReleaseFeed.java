package ca.taibo.familyflow.update;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads GitHub's "latest release" answer. A release's versionCode comes from its
 * tag the same way the Android workflow computes it, so vX.Y.Z is newer exactly
 * when its code beats the installed one.
 */
public final class ReleaseFeed {
    /** The one APK every release carries. */
    public static final String APK_NAME = "family-flow.apk";
    /** A 32-bit build, if a release ever carries one. */
    public static final String APK_32BIT_NAME = "family-flow-32bit.apk";

    private static final Pattern TAG = Pattern.compile("v?(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})");

    private ReleaseFeed() {
    }

    /** vX.Y.Z → X*1000000 + Y*1000 + Z + 1000000, as in android.yml. -1 for any other tag. */
    public static int versionCode(String tag) {
        if (tag == null) return -1;
        Matcher m = TAG.matcher(tag.trim());
        if (!m.matches()) return -1;
        int major = Integer.parseInt(m.group(1));
        int minor = Integer.parseInt(m.group(2));
        int patch = Integer.parseInt(m.group(3));
        return major * 1_000_000 + minor * 1_000 + patch + 1_000_000;
    }

    /**
     * The release in GitHub's JSON, or null when it's a draft, a prerelease,
     * has a tag that isn't vX.Y.Z, or carries no APK for this phone.
     */
    public static Release parse(String json, boolean is64Bit) throws JSONException {
        JSONObject release = new JSONObject(json);
        if (release.optBoolean("draft") || release.optBoolean("prerelease")) return null;
        String tag = release.optString("tag_name", "");
        int code = versionCode(tag);
        if (code < 0) return null;
        JSONObject asset = pickAsset(release.optJSONArray("assets"), is64Bit);
        if (asset == null) return null;
        String url = asset.optString("browser_download_url", "");
        if (url.isEmpty()) return null;
        return new Release(tag.trim(), code, url, asset.optLong("size", -1));
    }

    /** The 32-bit APK on a 32-bit phone when there is one, else the plain one. */
    static JSONObject pickAsset(JSONArray assets, boolean is64Bit) {
        if (assets == null) return null;
        JSONObject plain = null;
        JSONObject bits32 = null;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset == null) continue;
            String name = asset.optString("name", "");
            if (name.equals(APK_32BIT_NAME)) bits32 = asset;
            else if (name.equals(APK_NAME)) plain = asset;
        }
        return !is64Bit && bits32 != null ? bits32 : plain;
    }
}
