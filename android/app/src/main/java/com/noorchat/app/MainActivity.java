package com.noorchat.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.net.http.SslError;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.os.Build;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;

public final class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 12;
    private static final int AUDIO_PERMISSION_REQUEST = 13;
    private static final String START_URL = "https://noor-chat-80n1.onrender.com/";

    private WebView webView;
    private ValueCallback<Uri[]> fileSelection;
    private PermissionRequest pendingAudioRequest;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(0xFF090D2A);
        getWindow().setNavigationBarColor(0xFF090D2A);
        webView = new WebView(this);
        webView.setBackgroundColor(0xFF090D2A);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }
        settings.setMediaPlaybackRequiresUserGesture(true);
        webView.setWebViewClient(new SecureWebViewClient());
        webView.setWebChromeClient(new SecureWebChromeClient());
        setContentView(webView);
        if (savedInstanceState == null) {
            webView.loadUrl(START_URL);
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        webView.saveState(state);
        super.onSaveInstanceState(state);
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST || fileSelection == null) return;
        Uri[] selected = resultCode == RESULT_OK && data != null
                ? WebChromeClient.FileChooserParams.parseResult(resultCode, data)
                : null;
        fileSelection.onReceiveValue(selected);
        fileSelection = null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != AUDIO_PERMISSION_REQUEST) return;
        PermissionRequest request = pendingAudioRequest;
        pendingAudioRequest = null;
        if (request == null) return;
        boolean audioGranted = false;
        for (int index = 0; index < permissions.length; index++) {
            if (Manifest.permission.RECORD_AUDIO.equals(permissions[index])
                    && results[index] == PackageManager.PERMISSION_GRANTED) {
                audioGranted = true;
                break;
            }
        }
        if (audioGranted) {
            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            request.deny();
        }
    }

    @Override
    protected void onDestroy() {
        if (pendingAudioRequest != null) {
            pendingAudioRequest.deny();
            pendingAudioRequest = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private final class SecureWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if ("https".equals(uri.getScheme()) && "noor-chat-80n1.onrender.com".equals(uri.getHost())) {
                return false;
            }
            if ("https".equals(uri.getScheme()) || "mailto".equals(uri.getScheme())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception error) {
                    android.util.Log.w("NoorChat", "Could not open external URL", error);
                }
            }
            return true;
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                showOfflinePage();
            }
        }
    }

    private final class SecureWebChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(
                WebView view,
                ValueCallback<Uri[]> callback,
                FileChooserParams params
        ) {
            if (fileSelection != null) fileSelection.onReceiveValue(null);
            fileSelection = callback;
            try {
                startActivityForResult(params.createIntent(), FILE_CHOOSER_REQUEST);
                return true;
            } catch (Exception error) {
                fileSelection = null;
                callback.onReceiveValue(null);
                return false;
            }
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            Uri origin = Uri.parse(request.getOrigin().toString());
            String[] resources = request.getResources();
            boolean audioOnly = resources.length == 1
                    && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]);
            if (!audioOnly || !"https".equals(origin.getScheme())
                    || !"noor-chat-80n1.onrender.com".equals(origin.getHost())) {
                request.deny();
                return;
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(resources);
                return;
            }
            if (pendingAudioRequest != null) {
                request.deny();
                return;
            }
            pendingAudioRequest = request;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, AUDIO_PERMISSION_REQUEST);
        }
    }

    private void showOfflinePage() {
        String iconData = "";
        try (InputStream input = getAssets().open("app-icon-192.png");
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            iconData = Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } catch (Exception error) {
            android.util.Log.w("NoorChat", "Could not load offline app icon", error);
        }
        String html = "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<meta name='theme-color' content='#090d2a'><title>Noor Chat · Offline</title>"
                + "<style>body{min-height:100vh;display:grid;place-items:center;margin:0;padding:24px;"
                + "box-sizing:border-box;background:#090d2a;color:white;font:16px system-ui;text-align:center}"
                + "main{max-width:340px}img{width:84px;height:84px;border-radius:22px}p{color:#b8c1dc;line-height:1.65}"
                + "a{display:inline-block;margin-top:14px;padding:12px 18px;border-radius:12px;color:white;"
                + "background:#426dff;text-decoration:none}</style></head><body><main><img alt='' src='data:image/png;base64,"
                + iconData + "'><h1>You're offline</h1><p>Connect to the internet to sign in, load conversations,"
                + " or send messages. Private chats are not stored offline.</p><a href='" + START_URL
                + "'>Try again</a></main></body></html>";
        webView.loadDataWithBaseURL(START_URL, html, "text/html", "UTF-8", START_URL);
    }
}
