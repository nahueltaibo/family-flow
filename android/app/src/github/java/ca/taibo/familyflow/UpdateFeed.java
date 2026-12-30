package ca.taibo.familyflow;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads GitHub's "latest release" answer for the public releases repo. Plain Java
 * apart from org.json, so its rules run in unit tests on the computer.
 */
final class UpdateFeed {
    private static final Pattern TAG = Pattern.compile("v?(\\d+)\\.(\\d+)\\.(\\d+)");

    /** One release the app could install. */
    static final class Release {
        final String tag;
        final long versionCode;
        final String apkName;
        final String apkUrl;
        final long apkSize;

        Release(String tag, long versionCode, String apkName, String apkUrl, long apkSize) {
            this.tag = tag;
            this.versionCode = versionCode;
            this.apkName = apkName;
            this.apkUrl = apkUrl;
            this.apkSize = apkSize;
        }

        /** "0.1.80", for people. */
        String version() {
            return tag.startsWith("v") ? tag.substring(1) : tag;
        }
    }

    private UpdateFeed() {
    }

    /**
     * The versionCode CI gives the build of a tag. It must match the Version step in
     * .github/workflows/android.yml: v0.1.79 is 1001079. Returns -1 for any other shape.
     */
    static long versionCodeOf(String tag) {
        if (tag == null) return -1;
        Matcher m = TAG.matcher(tag);
        if (!m.matches()) return -1;
        try {
            long major = Long.parseLong(m.group(1));
            long minor = Long.parseLong(m.group(2));
            long patch = Long.parseLong(m.group(3));
            if (minor > 999 || patch > 999) return -1;
            return major * 1_000_000 + minor * 1_000 + patch + 1_000_000;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    /** True for a build CI made from a release tag; others (local, PR artifacts) only update by hand. */
    static boolean isReleaseBuild(long versionCode) {
        return versionCode >= 1_000_000;
    }

    /**
     * The release in GitHub's answer, or null when it's a draft, a prerelease, has a tag
     * we can't read, or carries no APK. Throws when the answer isn't a release at all.
     */
    static Release parse(String json, boolean is64Bit) throws JSONException {
        JSONObject release = new JSONObject(json);
        if (release.optBoolean("draft") || release.optBoolean("prerelease")) return null;
        String tag = release.getString("tag_name");
        long code = versionCodeOf(tag);
        if (code < 0) return null;
        JSONObject asset = pickApk(release.optJSONArray("assets"), is64Bit);
        if (asset == null) return null;
        String url = asset.optString("browser_download_url", "");
        if (url.isEmpty()) return null;
        return new Release(tag, code, asset.getString("name"), url, asset.optLong("size", -1));
    }

    /**
     * The APK for this device: one ending in -32bit.apk on a 32-bit device when there
     * is one, otherwise any other APK. Today CI makes a single APK that runs on both.
     */
    static JSONObject pickApk(JSONArray assets, boolean is64Bit) throws JSONException {
        if (assets == null) return null;
        JSONObject plain = null;
        JSONObject bit32 = null;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.getJSONObject(i);
            String name = asset.optString("name", "");
            if (!name.endsWith(".apk")) continue;
            if (name.endsWith("-32bit.apk")) {
                if (bit32 == null) bit32 = asset;
            } else if (plain == null) {
                plain = asset;
            }
        }
        if (!is64Bit && bit32 != null) return bit32;
        return plain != null ? plain : bit32;
    }

    static boolean isNewer(Release release, long installedVersionCode) {
        return release != null && release.versionCode > installedVersionCode;
    }
}
