package ca.taibo.familyflow;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.Html;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.widget.FrameLayout;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Family Flow in its own app, so Family Link can give it limits apart from Chrome's.
 * Pages on the server's origin, and its Cloudflare Access sign-in, load here.
 * Every other link opens outside the app. The page asks the app for its push
 * token through FamilyFlowApp, which only Family Flow's own address gets.
 */
public class MainActivity extends Activity {
    private static final String OFFLINE_URL = "about:blank#offline";
    /** The section a tapped notification opens, like "today". */
    static final String EXTRA_OPEN = "open";
    private static final Pattern SECTION = Pattern.compile("[a-z]+(/[a-z-]+)?");
    private static final int ASK_NOTIFICATIONS = 1;

    private final Uri home = Uri.parse(BuildConfig.FAMILY_FLOW_URL);
    private WebView web;
    // The page's "enable" waits here while Android asks the person.
    private JavaScriptReplyProxy askingReply;
    private int askingId;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        setContentView(root);
        fitSystemBars(root);

        CookieManager.getInstance().setAcceptCookie(true);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " FamilyFlowAndroid/" + BuildConfig.VERSION_NAME);

        web.setWebViewClient(new Client());
        // Without a chrome client, alert(), confirm() and prompt() do nothing.
        web.setWebChromeClient(new WebChromeClient());

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }

        listenToPage();

        String open = sectionToOpen(getIntent());
        if (open != null) web.loadUrl(home.buildUpon().fragment(open).build().toString());
        else if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(home.toString());
        }
    }

    // A tap on a notification while the app is open: go to its section without reloading.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String open = sectionToOpen(intent);
        if (open != null) web.loadUrl(home.buildUpon().fragment(open).build().toString());
    }

    private static String sectionToOpen(Intent intent) {
        String open = intent == null ? null : intent.getStringExtra(EXTRA_OPEN);
        return open != null && SECTION.matcher(open).matches() ? open : null;
    }

    /** Answers the page's questions about notifications: "status" and "enable". */
    private void listenToPage() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        String origin = home.getScheme() + "://" + home.getHost() + (home.getPort() == -1 ? "" : ":" + home.getPort());
        WebViewCompat.addWebMessageListener(web, "FamilyFlowApp", Set.of(origin), (view, message, sourceOrigin, isMainFrame, reply) -> {
            if (!isMainFrame || message.getData() == null) return;
            int id;
            String op;
            try {
                JSONObject ask = new JSONObject(message.getData());
                id = ask.getInt("id");
                op = ask.getString("op");
            } catch (JSONException e) {
                return;
            }
            if (!FamilyFlowApp.pushBuiltIn()) {
                answer(reply, id, "This build of the app has no notifications.", null);
            } else if ("status".equals(op)) {
                sendStatus(reply, id);
            } else if ("enable".equals(op)) {
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    askingReply = reply;
                    askingId = id;
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFICATIONS);
                } else {
                    sendStatus(reply, id);
                }
            } else {
                answer(reply, id, "Unknown question: " + op, null);
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != ASK_NOTIFICATIONS || askingReply == null) return;
        sendStatus(askingReply, askingId);
        askingReply = null;
    }

    private boolean notificationsAllowed() {
        boolean granted = Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        return granted && getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    /** Whether notifications are allowed, and this phone's token, which Firebase may take a moment to give. */
    private void sendStatus(JavaScriptReplyProxy reply, int id) {
        String permission = notificationsAllowed() ? "granted" : "denied";
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful()) {
                answer(reply, id, "Couldn’t reach Google’s notification service. Check the phone is online.", null);
                return;
            }
            JSONObject status = new JSONObject();
            try {
                status.put("permission", permission).put("token", task.getResult());
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
            answer(reply, id, null, status);
        });
    }

    private void answer(JavaScriptReplyProxy reply, int id, String error, JSONObject body) {
        JSONObject out = body == null ? new JSONObject() : body;
        try {
            out.put("id", id);
            if (error != null) out.put("error", error);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        reply.postMessage(out.toString());
    }

    // From Android 15, apps draw under the system bars. A WebView ignores its own padding, so pad a parent.
    private void fitSystemBars(FrameLayout root) {
        if (Build.VERSION.SDK_INT < 35) return;
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        root.setBackgroundColor(getColor(R.color.theme));
    }

    private void goBack() {
        if (web.canGoBack()) web.goBack();
        else finish();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    // The device approval lives in a cookie; write it to disk before Android can kill the app.
    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    private boolean isHome(Uri uri) {
        return Objects.equals(uri.getScheme(), home.getScheme())
                && Objects.equals(uri.getHost(), home.getHost())
                && uri.getPort() == home.getPort();
    }

    // Its cookie must land in the WebView, or the app loops back to the sign-in.
    private static boolean isAccessSignIn(Uri uri) {
        String host = uri.getHost();
        return "https".equals(uri.getScheme()) && host != null && host.endsWith(".cloudflareaccess.com");
    }

    private void openOutside(Uri uri) {
        Intent intent;
        try {
            intent = "intent".equals(uri.getScheme())
                    ? Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                    : new Intent(Intent.ACTION_VIEW, uri);
        } catch (java.net.URISyntaxException e) {
            return;
        }
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException ignored) {
            // Nothing on the device opens this kind of link.
        }
    }

    private void showOffline() {
        String where = Html.escapeHtml(home.getHost());
        String page = "<!doctype html><meta name=viewport content='width=device-width'>"
                + "<style>body{font:16px system-ui,sans-serif;margin:2rem;color:#1d2a2c;background:#f5f6f3}"
                + "@media(prefers-color-scheme:dark){body{color:#e6ecec;background:#141a1b}}"
                + "button{font:inherit;padding:.7rem 1.4rem;border:0;border-radius:.6rem;background:#23707f;color:#fff}</style>"
                + "<h1>Can’t reach Family Flow</h1>"
                + "<p>This device can’t reach " + where + " right now. Check that it’s online.</p>"
                + "<button onclick=\"location.href='" + home + "'\">Try again</button>";
        web.loadDataWithBaseURL(OFFLINE_URL, page, "text/html", "utf-8", null);
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isHome(uri) || isAccessSignIn(uri)) return false;
            openOutside(uri);
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showOffline();
        }
    }
}
