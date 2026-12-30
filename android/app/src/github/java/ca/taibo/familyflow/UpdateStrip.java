package ca.taibo.familyflow;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * What the rest of the app knows about updates. This is the GitHub APK's: it updates
 * itself. The Play bundle has its own copy in src/play that does nothing.
 */
final class UpdateStrip {
    private final Activity activity;
    private final View view;
    private LinearLayout banner;
    private TextView bannerText;
    private Button bannerButton;
    // The version whose banner the person closed; a newer one shows again.
    private String dismissedTag;
    private final UpdateFlow.Listener showUpdate = flow -> showUpdate();

    /** Starts the checks. Called once, when the app starts. */
    static void start(Context context) {
        Updates.get(context).start();
    }

    UpdateStrip(Activity activity) {
        this.activity = activity;
        view = makeBanner();
        Updates.get(activity).flow().addListener(showUpdate);
        showUpdate();
    }

    View view() {
        return view;
    }

    /** True when the app was opened by the notification's Update, which starts it. */
    boolean open(Intent intent) {
        if (!Updates.ACTION_UPDATE.equals(intent.getAction())) return false;
        Updates.get(activity).flow().checkAndUpdate();
        return true;
    }

    /** Back in front, maybe from the "Install unknown apps" setting: carry on with the update. */
    void resumed() {
        Updates.get(activity).flow().resumed();
    }

    void destroyed() {
        Updates.get(activity).flow().removeListener(showUpdate);
    }

    /**
     * A strip above the page while there's a new version: Update and close. It sits
     * above the WebView, not over it, so it never hides the page's own header or tabs.
     */
    private View makeBanner() {
        float dp = activity.getResources().getDisplayMetrics().density;
        banner = new LinearLayout(activity);
        banner.setOrientation(LinearLayout.HORIZONTAL);
        banner.setGravity(Gravity.CENTER_VERTICAL);
        banner.setBackgroundColor(activity.getColor(R.color.theme));
        banner.setPadding((int) (16 * dp), (int) (4 * dp), (int) (4 * dp), (int) (4 * dp));
        banner.setVisibility(View.GONE);

        bannerText = new TextView(activity);
        bannerText.setTextColor(0xffffffff);
        bannerText.setTextSize(15);
        banner.addView(bannerText, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));

        bannerButton = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        bannerButton.setTextColor(0xffffffff);
        bannerButton.setOnClickListener(v -> Updates.get(activity).flow().update());
        banner.addView(bannerButton);

        Button close = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        close.setText("✕");
        close.setTextColor(0xffffffff);
        close.setContentDescription("Close");
        close.setMinWidth(0);
        close.setMinimumWidth((int) (48 * dp));
        close.setOnClickListener(v -> {
            UpdateFeed.Release release = Updates.get(activity).flow().release();
            dismissedTag = release == null ? null : release.tag;
            banner.setVisibility(View.GONE);
        });
        banner.addView(close);
        return banner;
    }

    private void showUpdate() {
        UpdateFlow flow = Updates.get(activity).flow();
        UpdateFeed.Release release = flow.release();
        UpdateFlow.State state = flow.state();
        boolean show = release != null && !release.tag.equals(dismissedTag) && state != UpdateFlow.State.CHECKING;
        banner.setVisibility(show ? View.VISIBLE : View.GONE);
        if (!show) return;
        String version = "Family Flow " + release.version();
        String text;
        String button = null;
        switch (state) {
            case DOWNLOADING:
                int percent = flow.percent();
                text = "Downloading " + version + (percent >= 0 ? "… " + percent + "%" : "…");
                break;
            case INSTALLING:
                text = "Installing " + version + "…";
                break;
            case FAILED:
                text = flow.error();
                button = "Try again";
                break;
            default:
                text = flow.waitingForPermission()
                        ? "Allow Family Flow to install apps, then come back to update."
                        : version + " is ready.";
                button = "Update";
        }
        bannerText.setText(text);
        bannerButton.setVisibility(button == null ? View.GONE : View.VISIBLE);
        if (button != null) bannerButton.setText(button);
    }
}
