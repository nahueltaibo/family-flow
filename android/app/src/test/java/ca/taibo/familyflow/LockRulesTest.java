package ca.taibo.familyflow;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

public class LockRulesTest {
    private static final long NOW = 1_800_000_000_000L;
    private static final long HOUR = 3_600_000L;

    private static JSONObject answer(int granted, int used) throws JSONException {
        return new JSONObject().put("on", true).put("name", "Robin").put("now", NOW).put("date", "2027-01-15")
                .put("dayEndsAt", NOW + 6 * HOUR).put("bedtime", JSONObject.NULL).put("parentLocked", false)
                .put("grantedSeconds", granted).put("usedSeconds", used).put("limit", 60).put("claimed", granted / 60).put("claimable", 0);
    }

    private static LockRules rules(JSONObject answer) throws JSONException {
        return LockRules.fromServer(answer, NOW, LockRules.OFF);
    }

    @Test
    public void offNeverLocks() throws JSONException {
        assertEquals(LockRules.Why.OPEN, LockRules.OFF.why(NOW));
        assertFalse(rules(new JSONObject().put("on", false)).on);
    }

    @Test
    public void locksWhenTheMinutesRunOut() throws JSONException {
        LockRules r = rules(answer(60, 0));
        assertEquals(LockRules.Why.OPEN, r.why(NOW));
        r.use(59_000, NOW);
        assertEquals(LockRules.Why.OPEN, r.why(NOW));
        r.use(1000, NOW);
        assertEquals(LockRules.Why.EMPTY, r.why(NOW));
        assertEquals(60, r.usedSeconds());
    }

    @Test
    public void keepsItsOwnCountWhenTheServerIsBehind() throws JSONException {
        LockRules r = rules(answer(600, 0));
        r.use(90_000, NOW);
        assertEquals(90, LockRules.fromServer(answer(1200, 60), NOW, r).usedSeconds());
        assertEquals(300, LockRules.fromServer(answer(1200, 300), NOW, r).usedSeconds());
        // Another day starts from what the server says.
        assertEquals(0, LockRules.fromServer(answer(600, 0).put("date", "2027-01-16"), NOW, r).usedSeconds());
    }

    @Test
    public void unusedMinutesEndAtMidnightWithNoNetwork() throws JSONException {
        LockRules r = rules(answer(600, 0).put("claimable", 5));
        assertEquals(LockRules.Why.OPEN, r.why(NOW + 6 * HOUR - 1));
        assertEquals(LockRules.Why.EMPTY, r.why(NOW + 6 * HOUR));
        assertNull(r.date);
        assertEquals(0, r.claimable);
    }

    @Test
    public void bedtimeWinsOverMinutesLeftAndAParentsLock() throws JSONException {
        JSONObject bed = new JSONObject().put("from", NOW + HOUR).put("to", NOW + 3 * HOUR);
        LockRules r = rules(answer(6000, 0).put("bedtime", bed));
        assertEquals(LockRules.Why.OPEN, r.why(NOW));
        assertEquals(LockRules.Why.BEDTIME, r.why(NOW + HOUR));
        assertEquals(LockRules.Why.OPEN, r.why(NOW + 3 * HOUR));
        LockRules locked = rules(answer(6000, 0).put("bedtime", bed).put("parentLocked", true));
        assertEquals(LockRules.Why.PARENT, locked.why(NOW));
        assertEquals(LockRules.Why.BEDTIME, locked.why(NOW + HOUR));
    }

    @Test
    public void goesByTheServersClock() throws JSONException {
        JSONObject bed = new JSONObject().put("from", NOW + HOUR).put("to", NOW + 3 * HOUR);
        // This tablet's clock is two hours behind.
        LockRules r = LockRules.fromServer(answer(6000, 0).put("bedtime", bed), NOW - 2 * HOUR, LockRules.OFF);
        assertEquals(LockRules.Why.OPEN, r.why(NOW - 2 * HOUR));
        assertEquals(LockRules.Why.BEDTIME, r.why(NOW - HOUR));
        assertEquals(NOW + HOUR, r.bedEndsAt());
        // Or half a second behind.
        LockRules close = LockRules.fromServer(answer(6000, 0).put("bedtime", bed), NOW - 500, LockRules.OFF);
        assertEquals(NOW + 3 * HOUR, close.bedEndsAt());
    }

    @Test
    public void survivesARestart() throws JSONException {
        LockRules r = rules(answer(600, 60).put("claimable", 20).put("parentLocked", true));
        r.use(30_000, NOW);
        LockRules back = LockRules.restore(r.save());
        assertTrue(back.on);
        assertEquals("Robin", back.name);
        assertEquals(90, back.usedSeconds());
        assertEquals(20, back.claimable);
        assertEquals(LockRules.Why.PARENT, back.why(NOW));
        // Once the day has ended there is no date to keep.
        r.leftMs(NOW + 7 * HOUR);
        assertNull(LockRules.restore(r.save()).date);
        assertFalse(LockRules.restore(null).on);
        assertFalse(LockRules.restore("not json").on);
    }

    @Test
    public void theBarNeverShowsMoreUsedThanEarned() throws JSONException {
        LockRules r = rules(answer(900, 0).put("claimable", 15));
        assertEquals(0.5f, r.fullShare(), 0.001f);
        r.use(45 * 60_000, NOW);
        assertEquals(0.5f, r.usedShare(), 0.001f);
    }
}
