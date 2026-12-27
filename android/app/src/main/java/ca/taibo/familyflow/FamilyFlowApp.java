package ca.taibo.familyflow;

import android.app.Application;
import android.app.NotificationChannel;
import android.app.NotificationManager;

import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;

/**
 * Starts Firebase from the config baked in at build time, and makes the
 * notification groups people can mute one by one in Android's settings,
 * and starts checking for new versions of the app.
 */
public class FamilyFlowApp extends Application {
    public static final String CHANNEL_NEEDS = "needs";
    public static final String CHANNEL_TASKS = "tasks";
    public static final String CHANNEL_OTHER = "other";
    public static final String CHANNEL_UPDATES = "updates";
    public static final String CHANNEL_TABLET = "tablet";

    @Override
    public void onCreate() {
        super.onCreate();
        if (pushBuiltIn() && FirebaseApp.getApps(this).isEmpty()) {
            FirebaseApp.initializeApp(this, new FirebaseOptions.Builder()
                    .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
                    .setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID)
                    .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                    .setApiKey(BuildConfig.FIREBASE_API_KEY)
                    .build());
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(channel(CHANNEL_NEEDS, "Needs you", "Tasks to check, rewards to OK, devices asking to join", NotificationManager.IMPORTANCE_HIGH));
        manager.createNotificationChannel(channel(CHANNEL_TASKS, "Tasks", "New tasks, and how the ones you did went", NotificationManager.IMPORTANCE_HIGH));
        manager.createNotificationChannel(channel(CHANNEL_OTHER, "Other", "Rewards, summaries and everything else", NotificationManager.IMPORTANCE_DEFAULT));
        manager.createNotificationChannel(channel(CHANNEL_UPDATES, "App updates", "A new version of the app is ready to install", NotificationManager.IMPORTANCE_LOW));
        manager.createNotificationChannel(channel(CHANNEL_TABLET, "Tablet time", "The minutes left on a kid’s tablet", NotificationManager.IMPORTANCE_LOW));
        Updates.get(this).start();
        TabletLock.get(this).start();
    }

    /** False for a build made without google-services.json: no push at all. */
    public static boolean pushBuiltIn() {
        return !BuildConfig.FIREBASE_PROJECT_ID.isEmpty();
    }

    private static NotificationChannel channel(String id, String name, String description, int importance) {
        NotificationChannel channel = new NotificationChannel(id, name, importance);
        channel.setDescription(description);
        return channel;
    }
}
