package ca.taibo.familyflow;

import static org.junit.Assert.assertThrows;

import org.junit.Test;

/** Google Play refuses an app that updates itself, so none of the updater may reach its bundle. */
public class NoUpdaterTest {
    @Test
    public void theUpdaterIsNotInThePlayBuild() {
        for (String name : new String[]{"Updates", "UpdateFlow", "UpdateFeed", "UpdateReceiver"}) {
            assertThrows(name, ClassNotFoundException.class, () -> Class.forName("ca.taibo.familyflow." + name));
        }
    }

    @Test
    public void thePlayBuildHasNoFeedAddress() {
        assertThrows(NoSuchFieldException.class, () -> BuildConfig.class.getField("UPDATE_FEED"));
    }
}
