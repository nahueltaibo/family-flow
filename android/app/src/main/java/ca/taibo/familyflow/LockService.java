package ca.taibo.familyflow;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps TabletLock running while the lock is on, with a quiet notification that says the time left. */
public class LockService extends Service {
    private static final int NOTIFICATION_ID = 3;

    private TabletLock lock;
    private String shown;
    // The screen going on and off is only told to a receiver registered while running.
    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            lock.screenChanged();
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        lock = TabletLock.get(this);
        shown = text();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification(shown), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notification(shown));
        }
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        registerReceiver(screen, filter);
        lock.setOnChange(this::refresh);
        lock.screenChanged();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (lock.rules().on) {
            getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, notification(shown));
            return START_STICKY;
        }
        stopSelf();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        lock.setOnChange(null);
        lock.stopTicking();
        unregisterReceiver(screen);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void refresh() {
        String text = text();
        if (text.equals(shown)) return;
        shown = text;
        getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, notification(text));
    }

    private String text() {
        switch (lock.why()) {
            case BEDTIME: return "Bedtime";
            case PARENT: return "Locked by a parent";
            case EMPTY: return "Locked until more minutes are earned";
            default: return (lock.rules().leftMs(System.currentTimeMillis()) + 59_999) / 60_000 + " min left";
        }
    }

    private Notification notification(String text) {
        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_OPEN, "rewards");
        return new Notification.Builder(this, FamilyFlowApp.CHANNEL_TABLET)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(getColor(R.color.theme))
                .setContentTitle("Tablet time")
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build();
    }
}
