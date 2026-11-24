package ca.taibo.familyflow;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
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

import java.util.Objects;

/**
 * Family Flow in its own app, so Family Link can give it limits apart from Chrome's.
 * Pages on the server's origin, and its Cloudflare Access sign-in, load here.
 * Every other link opens outside the app.
 */
public class MainActivity extends Activity {
    private static final String OFFLINE_URL = "about:blank#offline";

    private final Uri home = Uri.parse(BuildConfig.FAMILY_FLOW_URL);
    private WebView web;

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

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(home.toString());
        }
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
