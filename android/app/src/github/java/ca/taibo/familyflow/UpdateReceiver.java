package ca.taibo.familyflow;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Hears how an update install went. Not exported: only our own PendingIntent reaches it. */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (Updates.ACTION_INSTALL_STATUS.equals(intent.getAction())) Updates.get(context).installStatus(intent);
    }
}
