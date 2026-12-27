package com.mobdeck.app;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.provider.Settings;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.FrameLayout;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;

/**
 * MobDeck: shows the deck/trackpad served by the PC, fullscreen and locked to landscape.
 *
 * Connection modes (Connection screen: tap the dot in the top bar):
 *   auto   = USB cable first, then Wi-Fi
 *   usb    = USB cable only: http://localhost:PORT (the PC sets up "adb reverse" when plugged in)
 *   wifi   = Wi-Fi only: the PC's address, learned from its UDP broadcast "MOBDECK <port> <id>" on 8766
 *   manual = Wi-Fi to an address the user typed
 * Pairing: the PC starts this app over USB once with ?t=TOKEN. The token is saved and used for
 * all modes. Broadcasts carry only a hash of the token, so the app only joins the PC it was paired with.
 */
public class MainActivity extends Activity {
    private static final int PICK_IMAGE = 41;
    private ValueCallback<Uri[]> fileCallback;

    // The phone switched dark mode on or off: let the page follow it (Theme "Auto").
    @Override
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        if (web != null) web.evaluateJavascript("window.onSystemTheme && window.onSystemTheme()", null);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_IMAGE || fileCallback == null) return;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        fileCallback.onReceiveValue(uri != null ? new Uri[] { uri } : null);
        fileCallback = null;
    }

    private static final int DISCOVERY_PORT = 8766;
    private static final int LOAD_TIMEOUT_MS = 5000;  // page must connect to the PC within this
    private static final int LINK_LOST_MS = 4000;     // connection gone this long: try other addresses

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable retry = new Runnable() { public void run() { probeThenConnect(); } };
    private final Runnable loadTimeout = new Runnable() { public void run() { tryNext(); } };
    private final Runnable linkLost = new Runnable() { public void run() { connect(); } };

    private SharedPreferences prefs;
    private WebView web;
    private String token, pcId, wifiHost, manualHost;
    private String mode = "auto";
    private int port = 8765;
    private String[] candidates = new String[0];
    private int attempt;
    private boolean offline, loading;
    private String shownMessage;
    private boolean probing;             // a background check for the PC is running         // offline screen currently shown (avoid reloading it)
    private boolean paused;              // user tapped Disconnect: stay offline until Connect
    private volatile boolean linkUp;     // the page reports a live connection to the PC

    private static final String ACTION_INSTALL_STATUS = "com.mobdeck.app.INSTALL_STATUS";
    private volatile boolean updating;

    private volatile boolean listening;
    private Thread discoveryThread;
    private WifiManager.MulticastLock multicastLock;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("mobdeck", Context.MODE_PRIVATE);
        token = prefs.getString("token", null);
        port = prefs.getInt("port", 8765);
        wifiHost = prefs.getString("wifiHost", null);
        manualHost = prefs.getString("manualHost", null);
        mode = prefs.getString("mode", "auto");
        pcId = token != null ? idFor(token) : null;

        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        w.setStatusBarColor(Color.BLACK);
        w.setNavigationBarColor(Color.BLACK);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }

        // Lets the PC inspect the page over adb (chrome://inspect). Not reachable over the network.
        WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " MobDeckApp/1.4");
        // "Choose image" (wallpaper): open the phone's gallery / files picker.
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("image/*");
                try {
                    startActivityForResult(Intent.createChooser(pick, "Choose wallpaper"), PICK_IMAGE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView v, String url, Bitmap icon) {
                if (url != null && url.startsWith("http")) offline = false;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) tryNext();
            }
        });
        web.addJavascriptInterface(new Bridge(), "MobDeckApp");
        // Fullscreen apps are not resized when the keyboard opens, so the keyboard would cover
        // text fields. Shrink the page above the keyboard ourselves.
        final FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    v.setPadding(0, 0, 0, insets.getInsets(WindowInsets.Type.ime()).bottom);
                    return insets;
                }
            });
        }
        setContentView(root);

        IntentFilter f = new IntentFilter(ACTION_INSTALL_STATUS);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(installStatus, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(installStatus, f);
        if (Build.VERSION.SDK_INT >= 30) w.setDecorFitsSystemWindows(false);

        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            multicastLock = wifi.createMulticastLock("mobdeck");
            multicastLock.setReferenceCounted(false);
        }

        readIntent(getIntent());
        hideSystemBars();
    }

    /** Called from the page's JavaScript (on a background thread). */
    private class Bridge {
        /** The page's live connection (WebSocket) to the PC. That, not "page loaded", decides
         *  whether an address works: pages can load from cache while the PC is gone. */
        @JavascriptInterface
        public void status(final boolean connected) {
            linkUp = connected;
            ui.post(new Runnable() { public void run() { onLinkStatus(connected); } });
        }

        /** Current settings, for the Connection screen. */
        @JavascriptInterface
        public String info() {
            try {
                JSONObject o = new JSONObject();
                o.put("mode", mode);
                o.put("port", port);
                o.put("wifiHost", wifiHost == null ? "" : wifiHost);
                o.put("manualHost", manualHost == null ? "" : manualHost);
                o.put("connected", linkUp);
                o.put("paired", token != null);
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        /** Save settings and reconnect. Returns an error message, or "" when OK. */
        @JavascriptInterface
        public String apply(String newMode, String host, String portText) {
            return applySettings(newMode, host, portText);
        }

        /** Version of this app, for the Updates screen. */
        @JavascriptInterface
        public String appVersion() {
            try {
                PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
                JSONObject o = new JSONObject();
                o.put("code", p.versionCode);
                o.put("name", p.versionName);
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        /** Download the new app from the PC and ask Android to install it. "" = started,
         *  "permission" = the user must first allow MobDeck to install apps (Settings opened). */
        @JavascriptInterface
        public String installUpdate() {
            return startUpdate();
        }

        /** Theme "Auto": is the phone in dark mode? */
        @JavascriptInterface
        public boolean isNight() {
            return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        }

        /** Light theme: match the area behind the page (shown while loading). */
        @JavascriptInterface
        public void setLight(final boolean light) {
            ui.post(new Runnable() {
                public void run() { web.setBackgroundColor(light ? Color.rgb(242, 242, 240) : Color.BLACK); }
            });
        }

        /** About link: open web links in the phone's browser (only http/https). */
        @JavascriptInterface
        public void openLink(String url) {
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return;
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception ignored) { }
        }

        /** Clock screensaver: dim the screen while it shows, back to normal brightness after. */
        @JavascriptInterface
        public void dim(final boolean on) {
            ui.post(new Runnable() {
                public void run() {
                    WindowManager.LayoutParams lp = getWindow().getAttributes();
                    lp.screenBrightness = on ? 0.03f : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                    getWindow().setAttributes(lp);
                }
            });
        }

        @JavascriptInterface
        public void disconnect() {
            ui.post(new Runnable() { public void run() { paused = true; linkUp = false; connect(); } });
        }

        @JavascriptInterface
        public void reconnect() {
            ui.post(new Runnable() { public void run() { paused = false; connect(); } });
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readIntent(intent);
    }

    /** The PC passes "url" (http://localhost:PORT/?t=TOKEN) when it opens the app over USB. */
    private void readIntent(Intent intent) {
        String u = intent != null ? intent.getStringExtra("url") : null;
        if (u != null) {
            Uri uri = Uri.parse(u);
            String t = uri.getQueryParameter("t");
            if (t != null && !t.isEmpty()) {
                token = t;
                pcId = idFor(t);
                if (uri.getPort() > 0) port = uri.getPort();
                prefs.edit().putString("token", token).putInt("port", port).apply();
            }
        }
        connect();
    }

    // ------------------------------------------------------------ connecting
    private void connect() {
        ui.removeCallbacks(retry);
        ui.removeCallbacks(linkLost);
        ui.removeCallbacks(loadTimeout);
        if (token == null) { showMessage("Not paired yet", "Plug the phone into your PC once with USB, with MobDeck running."); return; }
        if (paused) { showMessage("Disconnected", "MobDeck is not controlling your PC. Tap Connect to start again."); return; }
        candidates = buildCandidates();
        attempt = -1;
        tryNext();
    }

    /** Addresses to try, in order, for the current mode. */
    private String[] buildCandidates() {
        ArrayList<String> c = new ArrayList<String>();
        if ("auto".equals(mode) || "usb".equals(mode)) c.add("localhost");
        if (("auto".equals(mode) || "wifi".equals(mode)) && wifiHost != null) c.add(wifiHost);
        if ("manual".equals(mode) && manualHost != null) c.add(manualHost);
        return c.toArray(new String[0]);
    }

    /** While offline: check quietly in the background whether the PC answers, and only then load
     *  it. Reloading the offline screen every few seconds would wipe what the user is typing. */
    private void probeThenConnect() {
        if (paused || token == null || probing) return;
        probing = true;
        final String[] hosts = buildCandidates();
        final int p = port;
        new Thread(new Runnable() {
            public void run() {
                boolean up = false;
                for (String h : hosts) {
                    try {
                        HttpURLConnection c = (HttpURLConnection) new URL("http://" + h + ":" + p + "/manifest.json").openConnection();
                        c.setConnectTimeout(1500);
                        c.setReadTimeout(1500);
                        up = c.getResponseCode() == 200;
                        c.disconnect();
                    } catch (Exception ignored) {
                    }
                    if (up) break;
                }
                final boolean found = up;
                ui.post(new Runnable() {
                    public void run() {
                        probing = false;
                        if (!offline || paused) return;
                        if (found) connect(); else ui.postDelayed(retry, 3000);
                    }
                });
            }
        }, "mobdeck-probe").start();
    }

    private void tryNext() {
        ui.removeCallbacks(loadTimeout);
        attempt++;
        if (attempt >= candidates.length) {
            loading = false;
            showMessage("Looking for your PC…", lookingHint());
            ui.postDelayed(retry, 3000);
            return;
        }
        loading = true;
        shownMessage = null;
        web.loadUrl("http://" + candidates[attempt] + ":" + port + "/?t=" + Uri.encode(token));
        ui.postDelayed(loadTimeout, LOAD_TIMEOUT_MS);
    }

    /** Called by the page. Connected: stop trying other addresses. Lost: switch address if it stays lost. */
    private void onLinkStatus(boolean connected) {
        if (paused) return;
        if (connected) {
            loading = false;
            ui.removeCallbacks(loadTimeout);
            ui.removeCallbacks(linkLost);
        } else if (!loading) {
            ui.removeCallbacks(linkLost);
            ui.postDelayed(linkLost, LINK_LOST_MS);
        }
    }

    private String lookingHint() {
        if ("usb".equals(mode)) return "Mode: USB cable only. Plug in the cable, with MobDeck running on the PC.";
        if ("wifi".equals(mode)) return "Mode: Wi-Fi only. Start MobDeck on the PC; the phone must be on the same Wi-Fi.";
        if ("manual".equals(mode)) return "Mode: fixed address " + manualHost + ":" + port + ". Is MobDeck running there?";
        return "Start MobDeck on the PC. Connect with the USB cable, or use the same Wi-Fi.";
    }

    // --------------------------------------------------------- app updates
    private String startUpdate() {
        if (updating) return "busy";
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            ui.post(new Runnable() {
                public void run() {
                    startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())));
                }
            });
            return "permission";
        }
        if (attempt < 0 || attempt >= candidates.length || token == null) return "Not connected to the PC";
        final String url = "http://" + candidates[attempt] + ":" + port + "/app/mobdeck.apk?t=" + Uri.encode(token);
        updating = true;
        new Thread(new Runnable() {
            public void run() {
                try {
                    downloadAndInstall(url);
                } catch (Exception e) {
                    updating = false;
                    updateStatus("Update failed: " + e.getMessage());
                }
            }
        }, "mobdeck-update").start();
        return "";
    }

    /** Streams the APK from the PC into an Android install session, then asks the user to confirm. */
    private void downloadAndInstall(String url) throws Exception {
        updateStatus("Downloading the update from your PC…");
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        int id = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(id);
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(5000);
            c.setReadTimeout(15000);
            if (c.getResponseCode() != 200) throw new Exception("the PC answered " + c.getResponseCode());
            long len = c.getContentLengthLong();
            InputStream in = c.getInputStream();
            OutputStream out = session.openWrite("mobdeck.apk", 0, len > 0 ? len : -1);
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            session.fsync(out);
            out.close();
            in.close();
            c.disconnect();
            Intent done = new Intent(ACTION_INSTALL_STATUS).setPackage(getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(this, id, done, flags).getIntentSender());
            updateStatus("Confirm the update in the Android window.");
        } catch (Exception e) {
            session.abandon();
            throw e;
        } finally {
            session.close();
        }
    }

    /** Android reports install progress here: ask the user to confirm, or show the result. */
    private final BroadcastReceiver installStatus = new BroadcastReceiver() {
        @Override
        public void onReceive(Context ctx, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(confirm);
                }
                return;
            }
            updating = false;
            if (status == PackageInstaller.STATUS_SUCCESS) updateStatus("Updated. Open MobDeck again.");
            else updateStatus("Update not installed: " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
    };

    /** Shows update progress on the Updates screen. */
    private void updateStatus(final String text) {
        ui.post(new Runnable() {
            public void run() {
                web.evaluateJavascript("window.onAppUpdateStatus && onAppUpdateStatus(" + JSONObject.quote(text) + ")", null);
            }
        });
    }

    // ------------------------------------------------------------- settings
    private static boolean validHost(String h) {
        return h != null && h.matches("[A-Za-z0-9.-]{1,253}");
    }

    /** Validate now (caller's thread), apply on the UI thread. */
    private String applySettings(final String newMode, String host, String portText) {
        if (!"auto".equals(newMode) && !"usb".equals(newMode) && !"wifi".equals(newMode) && !"manual".equals(newMode)) {
            return "Unknown connection mode";
        }
        final int p;
        try { p = Integer.parseInt(portText.trim()); } catch (Exception e) { return "Port must be a number"; }
        if (p < 1 || p > 65535) return "Port must be between 1 and 65535";
        final String h = host == null ? "" : host.trim();
        if ("manual".equals(newMode) && !validHost(h)) return "Enter the PC address, for example 192.168.1.3";
        ui.post(new Runnable() {
            public void run() {
                mode = newMode;
                port = p;
                SharedPreferences.Editor e = prefs.edit().putString("mode", mode).putInt("port", port);
                if ("manual".equals(mode)) { manualHost = h; e.putString("manualHost", h); }
                e.apply();
                paused = false;
                connect();
            }
        });
        return "";
    }

    private static String esc(String s) {
        return s == null ? "" : s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    private static String opt(String value, String label, String current) {
        return "<option value=\"" + value + "\"" + (value.equals(current) ? " selected" : "") + ">" + label + "</option>";
    }

    /** Offline screen: what is happening, plus the connection settings (they must work without the PC). */
    private void showMessage(String title, String detail) {
        offline = true;
        String key = title + "|" + detail + "|" + paused + "|" + mode;
        if (key.equals(shownMessage)) return; // already showing it: keep what the user typed
        shownMessage = key;
        String host = manualHost != null ? manualHost : (wifiHost != null ? wifiHost : "");
        StringBuilder b = new StringBuilder();
        b.append("<html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>")
         .append("body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;")
         .append("background:#000;color:#8a8a8a;font-family:sans-serif;text-align:center;padding:0 24px;box-sizing:border-box}")
         .append("h1{color:#f5f5f5;font-size:18px;font-weight:500;margin:0 0 8px}p{font-size:13px;margin:0 0 22px}")
         .append(".row{display:flex;gap:10px;align-items:flex-end;justify-content:center;flex-wrap:wrap}")
         .append("label{display:flex;flex-direction:column;gap:6px;font-size:11px;text-align:left}")
         .append("select,input{height:42px;background:#141414;border:1px solid #262626;border-radius:8px;color:#e5e5e5;")
         .append("padding:0 10px;font-size:14px;box-sizing:border-box}")
         .append("button{height:42px;padding:0 20px;border-radius:8px;border:0;background:#e5e5e5;color:#000;font-size:14px;font-weight:600}")
         .append("#err{color:#8a8a8a;font-size:12px;margin-top:12px;min-height:14px}")
         .append("</style></head><body><h1>").append(esc(title)).append("</h1><p>").append(esc(detail)).append("</p>");
        if (token != null && paused) {
            b.append("<button onclick=\"MobDeckApp.reconnect()\">Connect</button>");
        } else if (token != null) {
            b.append("<div class=\"row\"><label>Connect using<select id=\"m\" onchange=\"upd()\">")
             .append(opt("auto", "Automatic: USB, else Wi-Fi", mode))
             .append(opt("usb", "USB cable only", mode))
             .append(opt("wifi", "Wi-Fi only", mode))
             .append(opt("manual", "Wi-Fi, fixed address", mode))
             .append("</select></label>")
             .append("<label id=\"hf\">PC address<input id=\"h\" size=\"14\" inputmode=\"decimal\" value=\"").append(esc(host)).append("\"></label>")
             .append("<label>Port<input id=\"p\" type=\"number\" style=\"width:90px\" value=\"").append(port).append("\"></label>")
             .append("<button onclick=\"save()\">Save &amp; connect</button></div><div id=\"err\"></div>")
             .append("<script>function q(i){return document.getElementById(i)}")
             .append("function upd(){q('hf').style.display=q('m').value=='manual'?'':'none'}upd();")
             .append("function save(){var e=MobDeckApp.apply(q('m').value,q('h').value,q('p').value);q('err').textContent=e||'Connecting…'}</script>");
        }
        b.append("</body></html>");
        web.loadDataWithBaseURL(null, b.toString(), "text/html", "utf-8", null);
    }

    // ------------------------------------------------------------- discovery
    private void startDiscovery() {
        if (listening) return;
        listening = true;
        if (multicastLock != null) multicastLock.acquire();
        discoveryThread = new Thread(new Runnable() {
            public void run() {
                DatagramSocket sock = null;
                try {
                    sock = new DatagramSocket(null);
                    sock.setReuseAddress(true);
                    sock.setBroadcast(true);
                    sock.bind(new InetSocketAddress(DISCOVERY_PORT));
                    sock.setSoTimeout(1000);
                    byte[] buf = new byte[256];
                    while (listening) {
                        DatagramPacket p = new DatagramPacket(buf, buf.length);
                        try { sock.receive(p); } catch (SocketTimeoutException e) { continue; }
                        String[] parts = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8).trim().split(" ");
                        if (parts.length < 3 || !"MOBDECK".equals(parts[0]) || pcId == null || !pcId.equals(parts[2])) continue;
                        final String host = p.getAddress().getHostAddress();
                        final int pcPort;
                        try { pcPort = Integer.parseInt(parts[1]); } catch (NumberFormatException e) { continue; }
                        ui.post(new Runnable() { public void run() { onBeacon(host, pcPort); } });
                    }
                } catch (Exception ignored) {
                } finally {
                    if (sock != null) sock.close();
                }
            }
        }, "mobdeck-discovery");
        discoveryThread.start();
    }

    private void stopDiscovery() {
        listening = false;
        if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
    }

    private void onBeacon(String host, int pcPort) {
        if (!host.equals(wifiHost)) {
            wifiHost = host;
            prefs.edit().putString("wifiHost", host).apply();
        }
        boolean follow = "auto".equals(mode) || "wifi".equals(mode); // fixed modes ignore the broadcast
        if (follow && pcPort != port) {
            port = pcPort;
            prefs.edit().putInt("port", pcPort).apply();
        }
        if (follow && offline && !paused) { ui.removeCallbacks(retry); probeThenConnect(); } // PC announced itself: check now
    }

    private static String idFor(String token) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 6; i++) sb.append(String.format("%02x", d[i]));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    // ------------------------------------------------------------ fullscreen
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        hideSystemBars();
        startDiscovery();
        if (offline && !paused) connect();
    }

    @Override
    protected void onPause() {
        stopDiscovery();
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        try { unregisterReceiver(installStatus); } catch (Exception ignored) { }
        stopDiscovery();
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        moveTaskToBack(true); // don't close the deck by accident
    }
}
