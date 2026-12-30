package ca.taibo.familyflow;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.view.View;

/**
 * The Play bundle's stand-in for the updater in src/github: Google Play updates this
 * build, and its rules don't let an app from Play update itself any other way.
 */
final class UpdateStrip {
    private final View view;

    static void start(Context context) {
    }

    UpdateStrip(Activity activity) {
        view = new View(activity);
        view.setVisibility(View.GONE);
    }

    View view() {
        return view;
    }

    boolean open(Intent intent) {
        return false;
    }

    void resumed() {
    }

    void destroyed() {
    }
}
