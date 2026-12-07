package ca.taibo.familyflow.update;

/** One published build: its tag, the versionCode it was built with, and where its APK is. */
public final class Release {
    public final String tag;
    public final int versionCode;
    public final String apkUrl;
    public final long apkSize;

    public Release(String tag, int versionCode, String apkUrl, long apkSize) {
        this.tag = tag;
        this.versionCode = versionCode;
        this.apkUrl = apkUrl;
        this.apkSize = apkSize;
    }

    /** "0.1.80" for tag "v0.1.80". */
    public String version() {
        return tag.startsWith("v") ? tag.substring(1) : tag;
    }

    /** A name for the downloaded file that only this release uses. */
    public String fileName() {
        return "family-flow-" + version().replaceAll("[^0-9A-Za-z.-]", "_") + ".apk";
    }
}
