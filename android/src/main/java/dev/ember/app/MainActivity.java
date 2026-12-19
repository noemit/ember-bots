package dev.ember.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

public final class MainActivity extends Activity {
    private static final String HOST = "origin";
    private static final int PICK_FILE = 1;
    private static final boolean PREVIEW = BuildConfig.APPLICATION_ID.endsWith(".preview");
    private SharedPreferences preferences;
    private View setup;
    private FrameLayout workspace;
    private EditText address;
    private TextView status;
    private Button connect;
    private WebView page;
    private ValueCallback<Uri[]> fileResult;
    private final Runnable timeout = () -> fail(R.string.unreachable);

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.main);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            findViewById(R.id.window).setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime()
                        | WindowInsets.Type.displayCutout());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        setup = findViewById(R.id.setup);
        workspace = findViewById(R.id.workspace);
        address = findViewById(R.id.address);
        status = findViewById(R.id.status);
        connect = findViewById(R.id.connect);
        connect.setOnClickListener(view -> connect());
        address.setOnEditorActionListener((view, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            connect();
            return true;
        });
        preferences = getPreferences(MODE_PRIVATE);
        String saved = preferences.getString(HOST, "");
        if (!saved.isEmpty()) {
            address.setText(saved);
            connect();
        }
    }

    private void connect() {
        if (!connect.isEnabled()) return;
        String origin = EmberAddress.origin(address.getText().toString(), PREVIEW);
        if (origin == null) {
            status.setText(R.string.invalid);
            return;
        }
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
        address.setText(origin);
        address.setEnabled(false);
        connect.setEnabled(false);
        status.setText(getString(R.string.waiting, Uri.parse(origin).getAuthority()));
        if (origin.equals(preferences.getString(HOST, ""))) {
            open(origin);
        } else {
            // Cookies are shared across ports. Never carry a previous computer's login to a new one.
            clearSession(() -> open(origin));
        }
    }

    private void clearSession(Runnable done) {
        preferences.edit().remove(HOST).apply();
        WebStorage.getInstance().deleteAllData();
        CookieManager.getInstance().removeAllCookies(removed -> {
            if (!isFinishing() && !isDestroyed()) done.run();
        });
    }

    // The desktop serves a React app. Never expose a JavaScript interface to its pages.
    @SuppressLint("SetJavaScriptEnabled")
    private void open(String origin) {
        page = new WebView(this);
        page.setSaveEnabled(false);
        WebSettings settings = page.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " EmberAndroid/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false);
        page.setWebViewClient(new DesktopClient(origin));
        page.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (view != page || fileResult != null) return false;
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try {
                    startActivityForResult(picker, PICK_FILE);
                    fileResult = result;
                    return true;
                } catch (ActivityNotFoundException missing) {
                    return false;
                }
            }
        });
        workspace.addView(page);
        setup.postDelayed(timeout, 20000);
        page.loadUrl(origin + "/");
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILE || fileResult == null) return;
        Uri file = result == RESULT_OK && data != null ? data.getData() : null;
        fileResult.onReceiveValue(file != null && "content".equals(file.getScheme()) ? new Uri[]{file} : null);
        fileResult = null;
    }

    private final class DesktopClient extends WebViewClient {
        private final String origin;

        DesktopClient(String origin) { this.origin = origin; }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!EmberAddress.allowsResource(origin, request.getUrl().toString())) {
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null, null);
            }
            return null;
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (view != page || !request.isForMainFrame()) return true;
            if (origin.equals(EmberAddress.origin(url.toString(), PREVIEW))) return false;
            if (request.hasGesture() && !request.isRedirect() && url.getHost() != null
                    && ("https".equals(url.getScheme()) || "http".equals(url.getScheme()))) {
                new AlertDialog.Builder(MainActivity.this).setTitle(R.string.external).setMessage(url.toString())
                        .setNegativeButton(android.R.string.cancel, null)
                        .setPositiveButton(R.string.open, (dialog, which) -> {
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
                            } catch (ActivityNotFoundException missing) {
                                Toast.makeText(MainActivity.this, R.string.no_browser, Toast.LENGTH_LONG).show();
                            }
                        }).show();
            } else if (setup.isShown()) fail(R.string.wrong_host);
            return true;
        }

        @Override public void onPageFinished(WebView view, String url) {
            if (view != page || !url.equals(view.getUrl())) return;
            if (!origin.equals(EmberAddress.origin(url, PREVIEW))) {
                fail(R.string.wrong_host);
                return;
            }
            // Distinguish the desktop login/workspace from a bare Kiln API or proxy landing page.
            view.evaluateJavascript("!!(document.querySelector('form input[type=password]') && document.title === 'Ember login'"
                    + " || document.getElementById('root') && document.title === 'Ember')", recognized -> {
                if (view != page || !url.equals(view.getUrl())) return;
                if (!"true".equals(recognized)) {
                    fail(R.string.wrong_host);
                    return;
                }
                setup.removeCallbacks(timeout);
                preferences.edit().putString(HOST, origin).apply();
                setup.setVisibility(View.GONE);
                view.clearHistory();
                view.requestFocus();
            });
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (view == page && request.isForMainFrame()) {
                fail(error.getErrorCode() == ERROR_FAILED_SSL_HANDSHAKE ? R.string.untrusted : R.string.unreachable);
            }
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (view == page && request.isForMainFrame()) fail(R.string.wrong_host);
        }

        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == page) fail(R.string.interrupted);
            return true;
        }
    }

    private void fail(int message) {
        closePage();
        status.setText(getString(message, Uri.parse(address.getText().toString()).getAuthority()));
        setup.setVisibility(View.VISIBLE);
        address.setEnabled(true);
        connect.setEnabled(true);
    }

    private void closePage() {
        setup.removeCallbacks(timeout);
        if (fileResult != null) fileResult.onReceiveValue(null);
        fileResult = null;
        if (page != null) {
            WebView old = page;
            page = null;
            workspace.removeView(old);
            old.destroy();
        }
    }

    private void back() {
        if (setup.isShown()) {
            finish();
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle(Uri.parse(address.getText().toString()).getAuthority())
                .setMessage(R.string.leave)
                .setNegativeButton(R.string.stay, null)
                .setNeutralButton(R.string.background, (dialog, which) -> moveTaskToBack(true))
                .setPositiveButton(R.string.change, (dialog, which) -> {
                    closePage();
                    clearSession(() -> {
                        address.setText("");
                        fail(R.string.hint);
                    });
                }).show();
    }

    // API 33+ uses the OnBackInvokedDispatcher registered in onCreate.
    @SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed() { back(); }

    @Override protected void onPause() {
        if (page != null) {
            page.onPause();
            CookieManager.getInstance().flush();
        }
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (page != null) page.onResume();
    }

    @Override protected void onDestroy() {
        closePage();
        super.onDestroy();
    }
}
