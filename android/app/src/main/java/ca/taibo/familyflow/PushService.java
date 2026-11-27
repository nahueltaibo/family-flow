package ca.taibo.familyflow;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Shows each notice the server pushes. The server sends data only, so the app
 * always builds the notification itself, with its group and where a tap goes.
 * A new token needs nothing here: the page asks for it on each load and tells the server.
 */
public class PushService extends FirebaseMessagingService {
    private static final AtomicInteger NEXT_ID = new AtomicInteger((int) (System.currentTimeMillis() / 1000));

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        String title = data.get("title");
        if (title == null) return;
        String channel = data.get("channel");
        if (!FamilyFlowApp.CHANNEL_NEEDS.equals(channel) && !FamilyFlowApp.CHANNEL_TASKS.equals(channel)) {
            channel = FamilyFlowApp.CHANNEL_OTHER;
        }

        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_OPEN, data.get("open"));
        int id = NEXT_ID.incrementAndGet();
        PendingIntent tap = PendingIntent.getActivity(this, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Notification.Builder builder = new Notification.Builder(this, channel)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(getColor(R.color.theme))
                .setContentTitle(title)
                .setContentIntent(tap)
                .setAutoCancel(true);
        String body = data.get("body");
        if (body != null) builder.setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body));
        getSystemService(NotificationManager.class).notify(id, builder.build());
    }
}
