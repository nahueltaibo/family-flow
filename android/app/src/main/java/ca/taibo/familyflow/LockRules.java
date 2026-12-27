package ca.taibo.familyflow;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the server last said about this tablet, and the time used since. It decides on
 * its own whether the tablet is locked, so the lock keeps working with no network.
 * Plain Java with no Android in it, so unit tests can drive it with their own clock.
 */
final class LockRules {
    enum Why { OPEN, BEDTIME, PARENT, EMPTY }

    static final LockRules OFF = new LockRules();

    boolean on;
    String name = "";
    /** The family's date the count is for. Null once that day ended, until the server answers again. */
    String date;
    int limit;
    int claimed;
    /** Minutes earned and not asked for yet. */
    int claimable;
    private long dayEndsAt;
    private long bedFrom;
    private long bedTo;
    boolean parentLocked;
    private long grantedMs;
    private long usedMs;
    /** The server's clock minus this device's, so changing the tablet's time doesn't move bedtime. */
    private long clockOffset;

    private LockRules() {}

    /** Reads the server's answer. Keeps the higher count when it's for the same day: it may be behind. */
    static LockRules fromServer(JSONObject json, long deviceNow, LockRules before) throws JSONException {
        if (!json.getBoolean("on")) return OFF;
        LockRules r = new LockRules();
        r.on = true;
        r.name = json.getString("name");
        r.date = json.getString("date");
        r.limit = json.getInt("limit");
        r.claimed = json.getInt("claimed");
        r.claimable = json.getInt("claimable");
        r.dayEndsAt = json.getLong("dayEndsAt");
        JSONObject bed = json.optJSONObject("bedtime");
        if (bed != null) {
            r.bedFrom = bed.getLong("from");
            r.bedTo = bed.getLong("to");
        }
        r.parentLocked = json.getBoolean("parentLocked");
        r.grantedMs = json.getLong("grantedSeconds") * 1000;
        r.usedMs = json.getLong("usedSeconds") * 1000;
        if (r.date.equals(before.date)) r.usedMs = Math.max(r.usedMs, before.usedMs);
        r.clockOffset = json.getLong("now") - deviceNow;
        return r;
    }

    Why why(long deviceNow) {
        if (!on) return Why.OPEN;
        long now = deviceNow + clockOffset;
        if (bedTo > 0 && now >= bedFrom && now < bedTo) return Why.BEDTIME;
        if (parentLocked) return Why.PARENT;
        return leftMs(deviceNow) > 0 ? Why.OPEN : Why.EMPTY;
    }

    /** Milliseconds left today. Unused minutes end at midnight. */
    long leftMs(long deviceNow) {
        endDay(deviceNow);
        return Math.max(0, grantedMs - usedMs);
    }

    void use(long ms, long deviceNow) {
        endDay(deviceNow);
        if (date != null) usedMs += ms;
    }

    int usedSeconds() {
        return (int) (usedMs / 1000);
    }

    int usedMinutes() {
        return Math.round(usedMs / 60_000f);
    }

    /** The device clock's time when bedtime ends, to the minute: a clock half a second off would say 6:29 for 6:30. */
    long bedEndsAt() {
        return Math.round((bedTo - clockOffset) / 60_000.0) * 60_000;
    }

    /** Minutes the bar holds: asked for, plus ready to ask for. */
    int barMinutes() {
        return claimed + claimable;
    }

    /** The bar's used part and full length, from 0 to 1. */
    float usedShare() {
        return Math.min(fullShare(), limit == 0 ? 0 : usedMs / 60_000f / limit);
    }

    float fullShare() {
        return limit == 0 ? 0 : Math.min(1, (float) barMinutes() / limit);
    }

    private void endDay(long deviceNow) {
        if (date == null || deviceNow + clockOffset < dayEndsAt) return;
        date = null;
        grantedMs = 0;
        usedMs = 0;
        claimed = 0;
        claimable = 0;
    }

    /** For keeping across restarts. */
    String save() {
        try {
            JSONObject json = new JSONObject().put("on", on);
            if (!on) return json.toString();
            return json.put("name", name).put("date", date).put("limit", limit).put("claimed", claimed).put("claimable", claimable)
                    .put("dayEndsAt", dayEndsAt).put("bedFrom", bedFrom).put("bedTo", bedTo).put("parentLocked", parentLocked)
                    .put("grantedMs", grantedMs).put("usedMs", usedMs).put("clockOffset", clockOffset).toString();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    static LockRules restore(String saved) {
        if (saved == null) return OFF;
        try {
            JSONObject json = new JSONObject(saved);
            if (!json.getBoolean("on")) return OFF;
            LockRules r = new LockRules();
            r.on = true;
            r.name = json.getString("name");
            r.date = json.has("date") ? json.getString("date") : null;
            r.limit = json.getInt("limit");
            r.claimed = json.getInt("claimed");
            r.claimable = json.getInt("claimable");
            r.dayEndsAt = json.getLong("dayEndsAt");
            r.bedFrom = json.getLong("bedFrom");
            r.bedTo = json.getLong("bedTo");
            r.parentLocked = json.getBoolean("parentLocked");
            r.grantedMs = json.getLong("grantedMs");
            r.usedMs = json.getLong("usedMs");
            r.clockOffset = json.getLong("clockOffset");
            return r;
        } catch (JSONException e) {
            return OFF;
        }
    }
}
