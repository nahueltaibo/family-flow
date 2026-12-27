package ca.taibo.familyflow;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Puts the tablet lock back after a restart, an update of the app, or Android killing it. */
public class BootReceiver extends BroadcastReceiver {
    static final String ACTION_CHECK = "ca.taibo.familyflow.CHECK_LOCK";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || ACTION_CHECK.equals(action)) TabletLock.get(context).start();
    }
}
