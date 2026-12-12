package pk.lums.hub;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "WebSession")
public class WebSessionPlugin extends Plugin {
    private static final String MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static final String DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final String OUTLOOK_URL = "https://outlook.cloud.microsoft/mail/";
    private static final String SLACK_SIGNIN_URL = "https://slack.com/signin";
    private static final String SLACK_WORKSPACE_SIGNIN_URL = "https://slack.com/workspace-signin";
    private static final String SLACK_APP_URL = "https://app.slack.com/";
    private static final String PIAZZA_LOGIN_URL = "https://piazza.com/login";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService ioPool = Executors.newCachedThreadPool();
    private static volatile boolean backgroundSyncEnabled = false;
    private WebView hiddenOutlookWebView = null;
    private WebView hiddenSlackWebView = null;
    private Runnable hiddenCleanupRunnable = null;

    public static boolean isBackgroundSyncEnabled() {
        return backgroundSyncEnabled;
    }

    @PluginMethod
    public void setBackgroundMode(PluginCall call) {
        try {
            backgroundSyncEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
            Integer ivObj = call.getInt("intervalMin", 15);
            final int intervalMin = ivObj != null ? ivObj : 15;
            final String lmsUser = call.getString("lmsUser", null);
            final String lmsPass = call.getString("lmsPass", null);
            final String notifyHours = call.getString("notifyHours", "24,3");
            final boolean promptPerms = Boolean.TRUE.equals(call.getBoolean("promptPermissions", false));

            final android.content.Context ctx = getContext();
            final Activity activity = getActivity();
            final android.content.Context appCtx =
                ctx != null ? ctx.getApplicationContext() : (activity != null ? activity.getApplicationContext() : null);

            if (appCtx != null) {
                HubBackgroundSyncService.updateSchedule(
                    appCtx,
                    backgroundSyncEnabled,
                    intervalMin,
                    lmsUser,
                    lmsPass,
                    notifyHours,
                    promptPerms
                );
            }

            if (backgroundSyncEnabled && promptPerms && activity != null) {
                mainHandler.post(() -> {
                    try {
                        if (activity.isFinishing() || activity.isDestroyed()) return;
                        if (android.os.Build.VERSION.SDK_INT >= 33) {
                            if (androidx.core.content.ContextCompat.checkSelfPermission(
                                    activity,
                                    "android.permission.POST_NOTIFICATIONS"
                                ) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                                activity.requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 7102);
                            }
                        }
                        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M) {
                            android.os.PowerManager pm =
                                (android.os.PowerManager) activity.getSystemService(android.content.Context.POWER_SERVICE);
                            String pkg = activity.getPackageName();
                            if (pm != null && pkg != null && !pm.isIgnoringBatteryOptimizations(pkg)) {
                                android.content.Intent bi = new android.content.Intent(
                                    android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                    android.net.Uri.parse("package:" + pkg)
                                );
                                activity.startActivity(bi);
                            }
                        }
                    } catch (Throwable ignored) {
                        // Never crash on permission / battery exemption prompts
                    }
                });
            }
        } catch (Throwable ignored) {
            // Never allow setBackgroundMode to crash Capacitor's plugin thread
        }

        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("enabled", backgroundSyncEnabled);
        call.resolve(out);
    }

    @PluginMethod
    public void consumeBgSyncSnapshot(PluginCall call) {
        JSObject out = new JSObject();
        try {
            android.content.Context ctx = getContext();
            if (ctx != null) {
                File f = new File(ctx.getFilesDir(), HubBackgroundSyncService.SNAPSHOT_FILE);
                if (f.exists() && f.length() > 2) {
                    String content = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                    f.delete();
                    out.put("found", true);
                    out.put("payload", content);
                    call.resolve(out);
                    return;
                }
            }
        } catch (Throwable ignored) {}
        out.put("found", false);
        call.resolve(out);
    }

    private void configureWebView(WebView wv, boolean desktopMode) {
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        if (desktopMode) {
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(true);
            s.setUserAgentString(DESKTOP_UA);
        } else {
            // Crisp native 1:1 mobile sizing so login inputs are huge and easy to type into
            s.setUseWideViewPort(false);
            s.setLoadWithOverviewMode(false);
            s.setTextZoom(100);
            s.setUserAgentString(MOBILE_UA);
        }
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(wv, true);
    }

    private WebViewClient createSafeWebClient() {
        return new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl() != null ? request.getUrl().toString() : "";
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    if (url.contains("play.google.com/store") || url.contains("slack.com/downloads")) {
                        return true;
                    }
                    return false;
                }
                // Block custom app intents (slack://, ms-outlook://, intent://) so login stays inside WebView
                return true;
            }
        };
    }

    private Dialog createAuthDialog(
        Activity activity,
        String title,
        String subtitleBanner,
        WebView webView,
        Runnable onDone,
        Runnable onCancel
    ) {
        Dialog dialog = new Dialog(activity, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        Window win = dialog.getWindow();
        if (win != null) {
            win.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }

        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        float dp = activity.getResources().getDisplayMetrics().density;
        LinearLayout bar = new LinearLayout(activity);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#FAFAFA"));
        bar.setPadding((int) (16 * dp), (int) (10 * dp), (int) (10 * dp), (int) (10 * dp));

        TextView titleView = new TextView(activity);
        titleView.setText(title);
        titleView.setTextColor(Color.parseColor("#111215"));
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setTextSize(15f);
        bar.addView(titleView, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (onDone != null) {
            Button doneBtn = new Button(activity);
            doneBtn.setText("Done");
            doneBtn.setAllCaps(false);
            doneBtn.setOnClickListener(v -> onDone.run());
            bar.addView(doneBtn);
        }

        Button cancelBtn = new Button(activity);
        cancelBtn.setText("Close");
        cancelBtn.setAllCaps(false);
        cancelBtn.setOnClickListener(v -> {
            dialog.dismiss();
            onCancel.run();
        });
        bar.addView(cancelBtn);

        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        if (subtitleBanner != null && !subtitleBanner.isEmpty()) {
            TextView sub = new TextView(activity);
            sub.setText(subtitleBanner);
            sub.setTextColor(Color.parseColor("#3F3F46"));
            sub.setBackgroundColor(Color.parseColor("#F4F4F5"));
            sub.setTextSize(12f);
            sub.setPadding((int) (16 * dp), (int) (8 * dp), (int) (16 * dp), (int) (8 * dp));
            root.addView(sub, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }

        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dialog.setContentView(root);
        dialog.setCancelable(true);
        dialog.setOnCancelListener(d -> onCancel.run());
        return dialog;
    }

    private static String unquoteJsResult(String raw) {
        if (raw == null || raw.equals("null") || raw.equals("undefined")) return null;
        try {
            if (raw.startsWith("\"") && raw.endsWith("\"")) {
                return new JSONArray("[" + raw + "]").getString(0);
            }
            return raw;
        } catch (Exception e) {
            return raw;
        }
    }

    private static String getMergedSlackCookieHeader(String extraUrl) {
        CookieManager cm = CookieManager.getInstance();
        String c1 = cm.getCookie("https://slack.com");
        String c2 = cm.getCookie("https://app.slack.com");
        String c3 = cm.getCookie("https://my.slack.com");
        String c4 = (extraUrl != null && extraUrl.contains("slack.com")) ? cm.getCookie(extraUrl) : null;
        Map<String, String> map = new HashMap<>();
        for (String src : new String[] { c1, c2, c3, c4 }) {
            if (src == null) continue;
            for (String part : src.split(";")) {
                String t = part.trim();
                int eq = t.indexOf('=');
                if (eq > 0) {
                    map.put(t.substring(0, eq).trim(), t.substring(eq + 1).trim());
                }
            }
        }
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : map.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append("=").append(e.getValue());
        }
        return sb.toString();
    }

    private static String getMergedSlackCookieHeader() {
        return getMergedSlackCookieHeader(null);
    }

    private static boolean isValidSlackDCookieValue(String v) {
        if (v == null || v.isEmpty()) return false;
        if (v.contains("xoxd-")) return true;
        try {
            return java.net.URLDecoder.decode(v, "UTF-8").contains("xoxd-");
        } catch (Exception e) {
            return false;
        }
    }

    private static String extractSlackDCookie(String extraUrl) {
        String header = getMergedSlackCookieHeader(extraUrl);
        for (String part : header.split(";")) {
            String t = part.trim();
            if (t.startsWith("d=")) {
                String v = t.substring(2).trim();
                if (isValidSlackDCookieValue(v)) return v;
            }
        }
        return null;
    }

    private static String extractSlackDCookie() {
        return extractSlackDCookie(null);
    }

    private static boolean hasSlackAuthCookie() {
        return extractSlackDCookie() != null;
    }

    private static final String SLACK_EXTRACT_TEAMS_JS =
        "(function() {" +
        "  try {" +
        "    var teams = [];" +
        "    var raw = localStorage.getItem('localConfig_v2') || localStorage.getItem('localConfig_v3');" +
        "    if (raw) {" +
        "      try {" +
        "        var cfg = JSON.parse(raw);" +
        "        var tobj = (cfg && cfg.teams) ? cfg.teams : {};" +
        "        Object.keys(tobj).forEach(function(k) {" +
        "          var t = tobj[k];" +
        "          if (t && t.token && String(t.token).indexOf('xox') === 0) {" +
        "            teams.push({ id: t.id || k, name: t.name || t.team_name || 'Slack', token: t.token, userId: t.user_id || '' });" +
        "          }" +
        "        });" +
        "      } catch(e) {}" +
        "    }" +
        "    if (teams.length === 0 && window.boot_data && window.boot_data.api_token && String(window.boot_data.api_token).indexOf('xox') === 0) {" +
        "      teams.push({ id: window.boot_data.team_id || 'T0', name: (window.boot_data.team_name || document.title || 'Slack').replace(/\\s*-\\s*Slack$/i, ''), token: window.boot_data.api_token, userId: window.boot_data.user_id || '' });" +
        "    }" +
        "    var ssbLinks = Array.prototype.slice.call(document.querySelectorAll('a[href]')).map(function(a){ return a.href; }).filter(function(h){ return /\\.slack\\.com\\/(ssb\\/redirect|messages|client)/i.test(h); });" +
        "    return JSON.stringify({ teams: teams, ssbLinks: ssbLinks.slice(0, 10) });" +
        "  } catch(e) { return JSON.stringify({ teams: [], ssbLinks: [] }); }" +
        "})()";

    private static void applySlackDCookie(String dValue) {
        if (dValue == null || dValue.trim().isEmpty()) return;
        String clean = dValue.trim();
        if (clean.startsWith("d=")) clean = clean.substring(2).trim();
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        String cookieLine = "d=" + clean + "; Domain=.slack.com; Path=/; Secure; HttpOnly; Max-Age=31536000";
        cm.setCookie("https://slack.com", cookieLine);
        cm.setCookie("https://app.slack.com", cookieLine);
        cm.flush();
    }

    private static String getPiazzaSessionCookie() {
        String c = CookieManager.getInstance().getCookie("https://piazza.com");
        if (c == null) return null;
        for (String part : c.split(";")) {
            String trimmed = part.trim();
            if (trimmed.startsWith("session_id=")) {
                String v = trimmed.substring("session_id=".length()).trim();
                if (!v.isEmpty()) return v;
            }
        }
        return null;
    }

    private static boolean hasOutlookSessionCookie() {
        CookieManager cm = CookieManager.getInstance();
        String c1 = cm.getCookie("https://outlook.cloud.microsoft");
        String c2 = cm.getCookie("https://outlook.office.com");
        String c3 = cm.getCookie("https://outlook.office365.com");
        String merged = (c1 != null ? c1 : "") + ";" + (c2 != null ? c2 : "") + ";" + (c3 != null ? c3 : "");
        return merged.contains("DefaultAnchorMailbox=") || merged.contains("OWAAppIdType=") || merged.contains("OpenIdConnect");
    }

    private static final String OUTLOOK_SCRAPE_JS =
        "(function() {" +
        "  try {" +
        "    var u = window.location.href || '';" +
        "    if (/login\\.microsoftonline\\.com|login\\.live\\.com/i.test(u)) return JSON.stringify({ ready: false, loginPage: true });" +
        "    var accountName = null; var emailAddr = null; var graphToken = null;" +
        "    var tm = (document.title || '').match(/^Mail\\s*-\\s*(.+?)\\s*-\\s*Outlook/i);" +
        "    var titleName = tm ? tm[1].trim() : null;" +
        "    var stores = [window.localStorage, window.sessionStorage];" +
        "    for (var s = 0; s < stores.length; s++) {" +
        "      try {" +
        "        for (var i = 0; i < stores[s].length; i++) {" +
        "          var k = stores[s].key(i) || '';" +
        "          var v = stores[s].getItem(k) || '';" +
        "          var km = k.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);" +
        "          if (km && !emailAddr) emailAddr = km[1];" +
        "          if (v && v[0] === '{') {" +
        "            try {" +
        "              var obj = JSON.parse(v);" +
        "              if (obj && obj.credentialType === 'AccessToken' && obj.secret) {" +
        "                var tgt = String(obj.target || '').toLowerCase();" +
        "                if (tgt.indexOf('graph.microsoft.com') >= 0 && (tgt.indexOf('mail') >= 0 || tgt.indexOf('calendars') >= 0)) {" +
        "                  graphToken = obj.secret;" +
        "                }" +
        "              }" +
        "              if (obj && obj.username && obj.username.indexOf('@') >= 0) {" +
        "                emailAddr = obj.username;" +
        "                accountName = obj.name ? (obj.name + ' (' + obj.username + ')') : obj.username;" +
        "              }" +
        "            } catch(e) {}" +
        "          }" +
        "        }" +
        "      } catch(e) {}" +
        "    }" +
        "    if (!accountName) accountName = (titleName && emailAddr) ? (titleName + ' (' + emailAddr + ')') : (titleName || emailAddr);" +
        "    if (graphToken && !window.__lumsGraphTried) {" +
        "      if (!window.__lumsGraphPending) {" +
        "        window.__lumsGraphPending = true;" +
        "        fetch('https://graph.microsoft.com/v1.0/me/messages?$top=60&$select=id,subject,bodyPreview,body,from,receivedDateTime,webLink,importance,isRead', {" +
        "          headers: { Authorization: 'Bearer ' + graphToken }" +
        "        }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){" +
        "          if (j && Array.isArray(j.value) && j.value.length > 0) window.__lumsGraphResult = j.value;" +
        "          window.__lumsGraphTried = true; window.__lumsGraphPending = false;" +
        "        }).catch(function(){ window.__lumsGraphTried = true; window.__lumsGraphPending = false; });" +
        "      }" +
        "      if (window.__lumsGraphPending) return JSON.stringify({ ready: false, collecting: true });" +
        "    }" +
        "    if (window.__lumsGraphResult && window.__lumsGraphResult.length > 0) {" +
        "      var gMsgs = window.__lumsGraphResult;" +
        "      window.__lumsGraphResult = null; window.__lumsGraphTried = false;" +
        "      return JSON.stringify({ ready: true, mode: 'graph', accountName: accountName || 'Outlook', messages: gMsgs });" +
        "    }" +
        "    var sels = ['[data-convid]', '[role=\"listbox\"] [role=\"option\"]', '[role=\"grid\"] [role=\"row\"][aria-label]', 'div[draggable=\"true\"][aria-label]'];" +
        "    var rows = [];" +
        "    for (var si = 0; si < sels.length; si++) {" +
        "      var found = Array.prototype.slice.call(document.querySelectorAll(sels[si])).filter(function(el){ return (el.innerText||'').trim().length >= 12; });" +
        "      if (found.length > 0) { rows = found; break; }" +
        "    }" +
        "    if (rows.length === 0) return JSON.stringify({ ready: false });" +
        "    window.__lumsHydrateTicks = (window.__lumsHydrateTicks || 0) + 1;" +
        "    if (rows.length <= 4 && window.__lumsHydrateTicks < 3) {" +
        "      return JSON.stringify({ ready: false, collecting: true });" +
        "    }" +
        "    window.__lumsMailSeen = window.__lumsMailSeen || {};" +
        "    window.__lumsMailList = window.__lumsMailList || [];" +
        "    window.__lumsScrollStep = window.__lumsScrollStep || 0;" +
        "    window.__lumsTabPhase = window.__lumsTabPhase || 'focused';" +
        "    for (var ri = 0; ri < rows.length; ri++) {" +
        "      var el = rows[ri];" +
        "      var txt = (el.innerText || '').trim();" +
        "      if (txt.length < 12) continue;" +
        "      var aria = el.getAttribute('aria-label') || '';" +
        "      var cid = el.getAttribute('data-convid') || el.getAttribute('id') || '';" +
        "      var key = cid || (aria ? aria.slice(0, 120) : txt.slice(0, 120));" +
        "      if (!window.__lumsMailSeen[key]) {" +
        "        window.__lumsMailSeen[key] = true;" +
        "        window.__lumsMailList.push({ id: cid || ('dom-' + window.__lumsMailList.length), aria: aria, text: txt });" +
        "      }" +
        "    }" +
        "    function findScroller(startEl) {" +
        "      var cur = startEl ? startEl.parentElement : null;" +
        "      while (cur && cur !== document.body && cur !== document.documentElement) {" +
        "        var st = window.getComputedStyle(cur);" +
        "        if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) return cur;" +
        "        cur = cur.parentElement;" +
        "      }" +
        "      cur = startEl ? startEl.parentElement : null;" +
        "      while (cur && cur !== document.body && cur !== document.documentElement) {" +
        "        if (cur.scrollHeight > cur.clientHeight + 40 && cur.clientHeight > 80) return cur;" +
        "        cur = cur.parentElement;" +
        "      }" +
        "      return null;" +
        "    }" +
        "    var sc = findScroller(rows[0]);" +
        "    var maxSteps = window.__lumsTabPhase === 'other' ? 6 : 10;" +
        "    if (sc && window.__lumsScrollStep < maxSteps && window.__lumsMailList.length < 65) {" +
        "      var maxTop = sc.scrollHeight - sc.clientHeight;" +
        "      if (maxTop > 10 && sc.scrollTop < maxTop - 8) {" +
        "        var prevTop = sc.scrollTop;" +
        "        window.__lumsScrollStep++;" +
        "        sc.scrollTop = Math.min(maxTop, prevTop + Math.max(480, Math.floor(sc.clientHeight * 0.85)));" +
        "        sc.dispatchEvent(new Event('scroll', { bubbles: true }));" +
        "        if (sc.scrollTop !== prevTop) {" +
        "          return JSON.stringify({ ready: false, collecting: true, count: window.__lumsMailList.length });" +
        "        }" +
        "      }" +
        "    }" +
        "    if (sc) sc.scrollTop = 0;" +
        "    var focusedTab = document.querySelector('button[name=\"Focused\"], [role=\"tab\"][aria-label*=\"Focused\" i], button[aria-label*=\"Focused\" i]');" +
        "    var otherTab = document.querySelector('button[name=\"Other\"], [role=\"tab\"][aria-label*=\"Other\" i], button[aria-label*=\"Other\" i]');" +
        "    if (window.__lumsTabPhase === 'focused' && otherTab && window.__lumsMailList.length < 65) {" +
        "      window.__lumsTabPhase = 'other';" +
        "      window.__lumsScrollStep = 0;" +
        "      otherTab.click();" +
        "      return JSON.stringify({ ready: false, collecting: true, count: window.__lumsMailList.length });" +
        "    }" +
        "    if (window.__lumsTabPhase === 'other' && focusedTab) {" +
        "      try { focusedTab.click(); } catch(e) {}" +
        "    }" +
        "    var outList = window.__lumsMailList.slice(0, 65);" +
        "    window.__lumsMailSeen = {}; window.__lumsMailList = []; window.__lumsScrollStep = 0; window.__lumsTabPhase = 'focused'; window.__lumsHydrateTicks = 0; window.__lumsGraphTried = false;" +
        "    return JSON.stringify({ ready: true, mode: 'dom', accountName: accountName || 'Outlook', domMessages: outList });" +
        "  } catch(e) { return JSON.stringify({ ready: false }); }" +
        "})()";

    // ==================== ZAMBEEL STRUCTURED SCRAPER & AUTO-SYNC ====================
    private static final String ZAMBEEL_DOC_EXTRACTOR_JS =
        "(function() {" +
        "  function extractFromDoc(doc) {" +
        "    if (!doc || !doc.body) return '';" +
        "    var out = [];" +
        "    function clean(s) { return String(s || '').replace(/\\u00A0/g, ' ').replace(/\\s+/g, ' ').trim(); }" +
        "    var banners = doc.querySelectorAll(\"[id*='DERIVED_REGFRM1_SSR_STDNTKEY_DESCR'], [id*='STDNTKEY_DESCR'], [id*='TERM_DESCR'], [id*='DERIVED_SSR_FL'], [id*='DERIVED_CLS_DTL'], [id*='DERIVED_LAM'], [id*='SSR_STDNTGRADES'], [id*='CLASS_TBL_VW'], .PAPAGETITLE, .PSSRCHSUBTITLE, h1, h2\");" +
        "    for (var b = 0; b < banners.length; b++) {" +
        "      var bt = clean(banners[b].innerText || banners[b].textContent);" +
        "      if (bt && bt.length >= 4 && bt.length <= 160) out.push('__PS_BANNER__\\t' + bt);" +
        "    }" +
        "    var tg = doc.querySelector(\"[id*='GPA_TERM'], [id*='STATS_ENRL'], [id*='TERM_GPA']\");" +
        "    if (tg && /^[0-4]\\.\\d{1,3}$/.test(clean(tg.textContent))) out.push('Term GPA: ' + clean(tg.textContent));" +
        "    var cg = doc.querySelector(\"[id*='GPA_CUM'], [id*='STATS_CUMS'], [id*='CUM_GPA']\");" +
        "    if (cg && /^[0-4]\\.\\d{1,3}$/.test(clean(cg.textContent))) out.push('Cumulative GPA: ' + clean(cg.textContent));" +
        "    var tables = doc.querySelectorAll('table');" +
        "    for (var ti = 0; ti < tables.length; ti++) {" +
        "      var rows = tables[ti].rows || [];" +
        "      var emittedHdr = false;" +
        "      for (var ri = 0; ri < rows.length; ri++) {" +
        "        var tr = rows[ri];" +
        "        if (tr.querySelector('table')) continue;" +
        "        var ths = tr.querySelectorAll(':scope > th');" +
        "        if (ths.length >= 2) {" +
        "          var hc = []; var anyH = false;" +
        "          for (var hi = 0; hi < ths.length; hi++) { var hv = clean(ths[hi].innerText || ths[hi].textContent); if (hv) anyH = true; hc.push(hv); }" +
        "          if (anyH) { out.push('__PS_HDR__\\t' + hc.join('\\t')); emittedHdr = true; }" +
        "          continue;" +
        "        }" +
        "        var tds = tr.querySelectorAll(':scope > td');" +
        "        if (tds.length >= 1) {" +
        "          var cc = []; var nonEmpty = 0; var looksHdr = false; var firstVal = '';" +
        "          for (var ci = 0; ci < tds.length; ci++) {" +
        "            var cv = clean(tds[ci].innerText || tds[ci].textContent);" +
        "            if (cv) { nonEmpty++; if (!firstVal) firstVal = cv; }" +
        "            if (/^(class|course|begin\\s*date|due\\s*date|assignment|exam\\s*date|units|grading|grade|out\\s*of|schedule|statistics)$/i.test(cv)) looksHdr = true;" +
        "            cc.push(cv);" +
        "          }" +
        "          if (nonEmpty === 1 && /\\b[A-Za-z]{2,5}\\s*[-–]?\\s*\\d{3,4}[A-Za-z]?\\b/.test(firstVal)) {" +
        "            out.push('__PS_BANNER__\\t' + firstVal);" +
        "          } else if (tds.length >= 2 && nonEmpty >= 2) {" +
        "            if (!emittedHdr && looksHdr) { out.push('__PS_HDR__\\t' + cc.join('\\t')); emittedHdr = true; }" +
        "            else out.push('__PS_ROW__\\t' + cc.join('\\t'));" +
        "          }" +
        "        }" +
        "      }" +
        "    }" +
        "    var btAll = (doc.body.innerText || '').trim();" +
        "    if (btAll) out.push(btAll);" +
        "    return out.join('\\n');" +
        "  }" +
        "  try {" +
        "    var parts = [extractFromDoc(document)];" +
        "    var iframes = document.querySelectorAll('iframe');" +
        "    for (var i = 0; i < iframes.length; i++) {" +
        "      try {" +
        "        var d = iframes[i].contentDocument || (iframes[i].contentWindow && iframes[i].contentWindow.document);" +
        "        if (d) parts.push(extractFromDoc(d));" +
        "      } catch(e) {}" +
        "    }" +
        "    return parts.filter(Boolean).join('\\n\\n');" +
        "  } catch(e) { return ''; }" +
        "})()";

    private static String buildSelectTermJs(String desiredRole) {
        return "(function() {" +
            "  function classifyTerm(txt) {" +
            "    var m = String(txt || '').match(/\\b(Fall|Spring|Summer|Winter)(?:\\s+Semester)?\\s+(20\\d{2})(?:\\s*[-\\u2013\\/]\\s*(\\d{2,4}))?\\b/i);" +
            "    if (!m) return { label: '', role: 'unknown' };" +
            "    var s = m[1].toLowerCase(); var y1 = parseInt(m[2], 10);" +
            "    var y2 = m[3] ? (m[3].length === 2 ? Math.floor(y1 / 100) * 100 + parseInt(m[3], 10) : parseInt(m[3], 10)) : y1;" +
            "    var st, en;" +
            "    if (s === 'fall') { st = new Date(y1, 7, 4); en = new Date(y1, 11, 27); }" +
            "    else if (s === 'spring') { st = new Date(y2, 0, 1); en = new Date(y2, 4, 29); }" +
            "    else if (s === 'summer') { st = new Date(y2, 4, 20); en = new Date(y2, 7, 18); }" +
            "    else { st = new Date(y2 - 1, 11, 20); en = new Date(y2, 0, 14); }" +
            "    var now = new Date();" +
            "    var role = now > en ? 'past' : (now < st ? 'future' : 'current');" +
            "    return { label: m[0].replace(/\\s+/g, ' ').trim(), role: role };" +
            "  }" +
            "  function tryDoc(doc) {" +
            "    if (!doc) return '';" +
            "    var radios = doc.querySelectorAll(\"input[type='radio'][id*='SSR_DUMMY_RECV1'], input[type='radio'][name*='SSR_DUMMY_RECV1']\");" +
            "    var goBtn = doc.querySelector(\"input[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='PB_GO'], input[value='Continue']\");" +
            "    if (!radios.length || !goBtn) return '';" +
            "    var target = null; var chosenLabel = ''; var fallback = null; var fbLabel = '';" +
            "    for (var i = 0; i < radios.length; i++) {" +
            "      var r = radios[i]; var tr = r.closest('tr');" +
            "      var info = classifyTerm(tr ? tr.innerText : '');" +
            "      if (!fallback && '" + desiredRole + "' === 'current' && info.role !== 'future') { fallback = r; fbLabel = info.label; }" +
            "      if (info.role === '" + desiredRole + "') { target = r; chosenLabel = info.label; break; }" +
            "    }" +
            "    if (!target && '" + desiredRole + "' === 'current') { target = fallback || radios[0]; chosenLabel = fbLabel; }" +
            "    if (!target) return 'NONE';" +
            "    target.checked = true; target.click(); goBtn.click();" +
            "    return 'CLICKED:' + chosenLabel;" +
            "  }" +
            "  var r0 = tryDoc(document); if (r0) return r0;" +
            "  var ifs = document.querySelectorAll('iframe');" +
            "  for (var j = 0; j < ifs.length; j++) { try { var rj = tryDoc(ifs[j].contentDocument); if (rj) return rj; } catch(e){} }" +
            "  return 'NO_SELECTOR';" +
            "})()";
    }

    private static final String ZAMBEEL_ADVANCE_TERM_JS = buildSelectTermJs("current");

    private static final String ZAMBEEL_LIST_VIEW_JS =
        "(function() {" +
        "  function tryDoc(doc) {" +
        "    if (!doc) return false;" +
        "    var lr = doc.querySelector(\"input[type='radio'][id*='DERIVED_REGFRM1_SSR_SCHED_FORMAT'][value='L']\");" +
        "    if (lr && !lr.checked) { lr.click(); return true; }" +
        "    return false;" +
        "  }" +
        "  if (tryDoc(document)) return 'SWITCHED';" +
        "  var ifs = document.querySelectorAll('iframe');" +
        "  for (var j = 0; j < ifs.length; j++) { try { if (tryDoc(ifs[j].contentDocument)) return 'SWITCHED'; } catch(e){} }" +
        "  return 'NO';" +
        "})()";

    private static final String ZAMBEEL_CHANGE_TERM_JS =
        "(function() {" +
        "  function tryDoc(doc) {" +
        "    if (!doc) return false;" +
        "    var el = doc.querySelector(\"input[id*='DERIVED_SSS_SCT_SSS_TERM_LINK'], a[id*='DERIVED_SSS_SCT_SSS_TERM_LINK'], a[id*='TERM_LINK'], input[id*='TERM_LINK']\");" +
        "    if (el) { el.click(); return true; }" +
        "    return false;" +
        "  }" +
        "  if (tryDoc(document)) return 'CLICKED';" +
        "  var ifs = document.querySelectorAll('iframe');" +
        "  for (var j = 0; j < ifs.length; j++) { try { if (tryDoc(ifs[j].contentDocument)) return 'CLICKED'; } catch(e){} }" +
        "  return 'NO';" +
        "})()";

    @PluginMethod
    public void connectZambeel(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        mainHandler.post(() -> {
            final boolean[] settled = {false};
            final Set<String> capturedPages = new LinkedHashSet<>();
            WebView wv = new WebView(activity);
            configureWebView(wv, false);
            wv.setWebViewClient(createSafeWebClient());
            wv.setWebChromeClient(new WebChromeClient());

            final Runnable[] pollHolder = new Runnable[1];
            final Dialog[] dialogHolder = new Dialog[1];

            Runnable finishAndResolve = () -> {
                if (settled[0]) return;
                settled[0] = true;
                if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                wv.evaluateJavascript(ZAMBEEL_DOC_EXTRACTOR_JS, raw -> {
                    String extra = unquoteJsResult(raw);
                    if (extra != null && extra.length() > 30) capturedPages.add(extra);
                    CookieManager.getInstance().flush();
                    dialogHolder[0].dismiss();
                    wv.destroy();
                    String joined = String.join("\n\n", capturedPages);
                    JSObject out = new JSObject();
                    out.put("ok", !joined.isEmpty());
                    out.put("text", joined);
                    call.resolve(out);
                });
            };

            dialogHolder[0] = createAuthDialog(
                activity,
                "Zambeel Sync",
                "Sign in — once signed in, tap Done (or browse Schedule / Assignments / Grades / Exams).",
                wv,
                finishAndResolve,
                () -> {
                    if (!settled[0]) {
                        finishAndResolve.run();
                    }
                }
            );

            pollHolder[0] = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    wv.evaluateJavascript(ZAMBEEL_DOC_EXTRACTOR_JS, raw -> {
                        String txt = unquoteJsResult(raw);
                        if (txt != null && txt.length() > 30) capturedPages.add(txt);
                    });
                    if (!settled[0]) mainHandler.postDelayed(this, 1800);
                }
            };

            dialogHolder[0].show();
            wv.loadUrl("https://zambeel.lums.edu.pk/psp/ps/?cmd=login&languageCd=ENG");
            mainHandler.postDelayed(pollHolder[0], 2000);
        });
    }

    @PluginMethod
    public void syncZambeel(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        final String username = call.getString("username", "");
        final String password = call.getString("password", "");

        mainHandler.post(() -> {
            final boolean[] settled = {false};
            final List<String> chunks = new ArrayList<>();
            final WebView wv = new WebView(activity);
            configureWebView(wv, false);
            wv.setWebViewClient(createSafeWebClient());
            wv.setWebChromeClient(new WebChromeClient());

            final String pscBase = "https://zambeel.lums.edu.pk/psc/ps/EMPLOYEE/SA/c/";
            final String[] urls = new String[] {
                pscBase + "SA_LEARNER_SERVICES.SSR_SSENRL_LIST.GBL",
                pscBase + "SA_LEARNER_SERVICES.SSR_SSENRL_EXAM_L.GBL",
                pscBase + "SA_LEARNER_SERVICES.SSR_SSENRL_GRADE.GBL",
                pscBase + "SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL"
            };
            final String[] banners = new String[] {
                "My Class Schedule",
                "My Exam Schedule",
                "View My Grades",
                "Student Center"
            };

            final Runnable finishOk = () -> {
                if (settled[0]) return;
                settled[0] = true;
                CookieManager.getInstance().flush();
                wv.destroy();
                JSObject out = new JSObject();
                String joined = String.join("\n\n", chunks);
                out.put("ok", !joined.isEmpty());
                out.put("text", joined);
                call.resolve(out);
            };

            final Runnable[] finishErr = new Runnable[1];
            finishErr[0] = () -> {
                if (settled[0]) return;
                settled[0] = true;
                wv.destroy();
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("expired", true);
                call.resolve(out);
            };

            // Step through each GRADEBOOK$ button on SSS_STUDENT_CENTER ("Assignment Grades")
            final Runnable[] crawlSubjects = new Runnable[1];
            final int[] subjIdx = {0};
            final int[] subjTotal = {-1};

            crawlSubjects[0] = () -> {
                if (settled[0]) return;
                if (subjTotal[0] == -1) {
                    wv.evaluateJavascript(
                        "(function(){" +
                        "  var as = Array.prototype.slice.call(document.getElementsByTagName('a'))" +
                        "    .filter(function(a){ return a.id && a.id.indexOf('GRADEBOOK') === 0; });" +
                        "  return String(Math.min(as.length, 10));" +
                        "})()",
                        cntRaw -> {
                            int n = 0;
                            try { n = Integer.parseInt(unquoteJsResult(cntRaw)); } catch (Exception ignored) {}
                            subjTotal[0] = n;
                            if (n <= 0) { finishOk.run(); return; }
                            crawlSubjects[0].run();
                        }
                    );
                    return;
                }
                if (subjIdx[0] >= subjTotal[0]) {
                    finishOk.run();
                    return;
                }
                final int cur = subjIdx[0]++;
                Runnable clickSubject = () -> wv.evaluateJavascript(
                    "(function(){" +
                    "  var as = Array.prototype.slice.call(document.getElementsByTagName('a'))" +
                    "    .filter(function(a){ return a.id && a.id.indexOf('GRADEBOOK') === 0; });" +
                    "  var el = as[" + cur + "];" +
                    "  if (!el) return '';" +
                    "  var lbl = ((el.closest('tr')||el.parentElement||el).innerText||'').replace(/\\s+/g,' ').trim().slice(0,120);" +
                    "  el.click(); return lbl;" +
                    "})()",
                    lblRaw -> {
                        final String lbl = unquoteJsResult(lblRaw);
                        mainHandler.postDelayed(() -> {
                            wv.evaluateJavascript(ZAMBEEL_DOC_EXTRACTOR_JS, pageRaw -> {
                                String txt = unquoteJsResult(pageRaw);
                                if (txt != null && txt.length() > 20) {
                                    chunks.add("__PS_BANNER__\tView My Assignments - " + (lbl != null ? lbl : "") + "\n" + txt);
                                }
                                crawlSubjects[0].run();
                            });
                        }, 2400);
                    }
                );

                if (cur == 0) {
                    clickSubject.run();
                } else {
                    wv.loadUrl(urls[3]);
                    mainHandler.postDelayed(() -> {
                        wv.evaluateJavascript(ZAMBEEL_ADVANCE_TERM_JS, advRaw -> {
                            String advStr = unquoteJsResult(advRaw);
                            boolean adv = advStr != null && advStr.startsWith("CLICKED:");
                            mainHandler.postDelayed(clickSubject, adv ? 2200 : 300);
                        });
                    }, 2200);
                }
            };

            // Step through the 4 main PeopleSoft URLs (crawling both current AND upcoming term for Schedule & Exams!)
            final int[] urlStep = {0};
            final Runnable[] nextUrl = new Runnable[1];
            nextUrl[0] = () -> {
                if (settled[0]) return;
                if (urlStep[0] >= urls.length) {
                    crawlSubjects[0].run();
                    return;
                }
                final int idx = urlStep[0]++;
                wv.loadUrl(urls[idx]);
                mainHandler.postDelayed(() -> {
                    if (settled[0]) return;
                    wv.evaluateJavascript(
                        "!!(document.getElementById('userid') || location.href.indexOf('cmd=login') >= 0)",
                        onLoginRaw -> {
                            if ("true".equals(unquoteJsResult(onLoginRaw))) {
                                finishErr[0].run();
                                return;
                            }
                            wv.evaluateJavascript(ZAMBEEL_ADVANCE_TERM_JS, advRaw -> {
                                final String advRes = unquoteJsResult(advRaw);
                                final boolean clicked = advRes != null && advRes.startsWith("CLICKED:");
                                final String curTermLbl = clicked ? advRes.substring("CLICKED:".length()).trim() : "";

                                Runnable checkUpcomingOrContinue = () -> {
                                    if (idx != 0 && idx != 1) {
                                        nextUrl[0].run();
                                        return;
                                    }
                                    // Check if student also has an upcoming semester (e.g. Spring) enrolled on Schedule / Exams!
                                    wv.evaluateJavascript(ZAMBEEL_CHANGE_TERM_JS, chgRaw -> {
                                        boolean openedChange = "CLICKED".equals(unquoteJsResult(chgRaw));
                                        if (!openedChange) {
                                            nextUrl[0].run();
                                            return;
                                        }
                                        mainHandler.postDelayed(() -> {
                                            wv.evaluateJavascript(buildSelectTermJs("future"), futRaw -> {
                                                String futRes = unquoteJsResult(futRaw);
                                                if (futRes == null || !futRes.startsWith("CLICKED:")) {
                                                    nextUrl[0].run();
                                                    return;
                                                }
                                                final String futTermLbl = futRes.substring("CLICKED:".length()).trim();
                                                mainHandler.postDelayed(() -> {
                                                    Runnable grabFuture = () -> wv.evaluateJavascript(ZAMBEEL_DOC_EXTRACTOR_JS, fTxtRaw -> {
                                                        String fTxt = unquoteJsResult(fTxtRaw);
                                                        if (fTxt != null && fTxt.length() > 20) {
                                                            String prefix = (!futTermLbl.isEmpty() ? "__PS_TERM__\t" + futTermLbl + "\n" : "")
                                                                + "__PS_BANNER__\t" + banners[idx] + "\n";
                                                            chunks.add(prefix + fTxt);
                                                        }
                                                        nextUrl[0].run();
                                                    });
                                                    if (idx == 0) {
                                                        wv.evaluateJavascript(ZAMBEEL_LIST_VIEW_JS, lvRaw -> {
                                                            boolean sw = "SWITCHED".equals(unquoteJsResult(lvRaw));
                                                            mainHandler.postDelayed(grabFuture, sw ? 1800 : 200);
                                                        });
                                                    } else {
                                                        grabFuture.run();
                                                    }
                                                }, 2300);
                                            });
                                        }, 1800);
                                    });
                                };

                                mainHandler.postDelayed(() -> {
                                    Runnable grabCurrent = () -> wv.evaluateJavascript(ZAMBEEL_DOC_EXTRACTOR_JS, txtRaw -> {
                                        String txt = unquoteJsResult(txtRaw);
                                        if (txt != null && txt.length() > 20) {
                                            String prefix = (!curTermLbl.isEmpty() ? "__PS_TERM__\t" + curTermLbl + "\n" : "")
                                                + "__PS_BANNER__\t" + banners[idx] + "\n";
                                            chunks.add(prefix + txt);
                                        }
                                        checkUpcomingOrContinue.run();
                                    });
                                    if (idx == 0) {
                                        wv.evaluateJavascript(ZAMBEEL_LIST_VIEW_JS, lvRaw -> {
                                            boolean sw = "SWITCHED".equals(unquoteJsResult(lvRaw));
                                            mainHandler.postDelayed(grabCurrent, sw ? 1800 : 200);
                                        });
                                    } else {
                                        grabCurrent.run();
                                    }
                                }, clicked ? 2400 : 400);
                            });
                        }
                    );
                }, 2600);
            };

            // Safety timeout (55s max)
            mainHandler.postDelayed(() -> {
                if (!settled[0]) finishOk.run();
            }, 55000);

            if (username != null && !username.isEmpty() && password != null && !password.isEmpty()) {
                wv.loadUrl("https://zambeel.lums.edu.pk/psp/ps/?cmd=login&languageCd=ENG");
                mainHandler.postDelayed(() -> {
                    if (settled[0]) return;
                    String uJson = JSONObject.quote(username);
                    String pJson = JSONObject.quote(password);
                    wv.evaluateJavascript(
                        "(function(){" +
                        "  var u = document.getElementById('userid') || document.querySelector(\"input[name='userid']\");" +
                        "  var p = document.getElementById('pwd') || document.querySelector(\"input[name='pwd']\");" +
                        "  if (!u || !p) return location.href.indexOf('cmd=login') < 0 ? 'ALREADY' : 'NO_FORM';" +
                        "  u.value = " + uJson + "; p.value = " + pJson + ";" +
                        "  var btn = document.querySelector(\"input[name='Submit'], button[type='submit'], .ps-button\");" +
                        "  if (btn) btn.click(); else if (u.form) u.form.submit();" +
                        "  return 'SUBMITTED';" +
                        "})()",
                        subRaw -> {
                            final int[] loginTries = {0};
                            final Runnable[] pollLogin = new Runnable[1];
                            pollLogin[0] = () -> {
                                if (settled[0]) return;
                                loginTries[0]++;
                                wv.evaluateJavascript(
                                    "(function(){" +
                                    "  var err = document.getElementById('login_error') || document.getElementById('discovery_error');" +
                                    "  if (err && (err.innerText||'').trim().length > 3) return 'INVALID';" +
                                    "  if (/your\\s+user\\s+id\\s+and\\/or\\s+password\\s+are\\s+invalid/i.test((document.body&&document.body.innerText)||'')) return 'INVALID';" +
                                    "  var u = document.getElementById('userid');" +
                                    "  if (!u && /\\/(psp|psc)\\/ps\\//i.test(location.href) && location.href.indexOf('cmd=login') < 0) return 'OK';" +
                                    "  return 'WAIT';" +
                                    "})()",
                                    chkRaw -> {
                                        String st = unquoteJsResult(chkRaw);
                                        if ("OK".equals(st)) {
                                            CookieManager.getInstance().flush();
                                            nextUrl[0].run();
                                        } else if ("INVALID".equals(st)) {
                                            settled[0] = true;
                                            wv.destroy();
                                            call.reject("Zambeel sign-in failed — check your Roll Number / User ID and Password.");
                                        } else if (loginTries[0] >= 12) {
                                            // Timed out on slow network — do not falsely claim invalid password
                                            settled[0] = true;
                                            wv.destroy();
                                            JSObject out = new JSObject();
                                            out.put("ok", false);
                                            call.resolve(out);
                                        } else {
                                            mainHandler.postDelayed(pollLogin[0], 750);
                                        }
                                    }
                                );
                            };
                            mainHandler.postDelayed(pollLogin[0], 900);
                        }
                    );
                }, 2600);
            } else {
                nextUrl[0].run();
            }
        });
    }

    // ==================== PIAZZA BROWSER SIGN-IN ====================
    @PluginMethod
    public void connectPiazza(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        mainHandler.post(() -> {
            final boolean[] settled = {false};
            WebView wv = new WebView(activity);
            configureWebView(wv, false);
            wv.setWebViewClient(createSafeWebClient());
            wv.setWebChromeClient(new WebChromeClient());

            final Runnable[] pollHolder = new Runnable[1];
            final Dialog[] dialogHolder = new Dialog[1];

            Runnable finishIfAuthed = () -> {
                if (settled[0]) return;
                String sid = getPiazzaSessionCookie();
                String url = wv.getUrl() != null ? wv.getUrl() : "";
                if (sid != null && !url.contains("/login") && !url.contains("/signup")) {
                    settled[0] = true;
                    if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                    CookieManager.getInstance().flush();
                    dialogHolder[0].dismiss();
                    wv.destroy();
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("sessionId", sid);
                    call.resolve(out);
                }
            };

            dialogHolder[0] = createAuthDialog(activity, "Sign in to Piazza", null, wv, finishIfAuthed, () -> {
                if (!settled[0]) {
                    settled[0] = true;
                    if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                    wv.destroy();
                    JSObject res = new JSObject();
                    res.put("ok", false);
                    res.put("cancelled", true);
                    call.resolve(res);
                }
            });

            pollHolder[0] = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    finishIfAuthed.run();
                    if (!settled[0]) mainHandler.postDelayed(this, 1200);
                }
            };

            dialogHolder[0].show();
            wv.loadUrl(PIAZZA_LOGIN_URL);
            mainHandler.postDelayed(pollHolder[0], 1500);
        });
    }

    @PluginMethod
    public void getPiazzaCookie(PluginCall call) {
        String sid = getPiazzaSessionCookie();
        String full = CookieManager.getInstance().getCookie("https://piazza.com");
        JSObject out = new JSObject();
        out.put("sessionId", sid != null ? sid : "");
        out.put("cookie", full != null ? full : "");
        call.resolve(out);
    }

    // ==================== OUTLOOK SIGN-IN & SYNC ====================
    @PluginMethod
    public void connectOutlook(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        mainHandler.post(() -> {
            final boolean[] settled = {false};
            WebView wv = new WebView(activity);
            configureWebView(wv, false);
            wv.setWebViewClient(createSafeWebClient());
            wv.setWebChromeClient(new WebChromeClient());

            final Runnable[] pollHolder = new Runnable[1];
            final Dialog[] dialogHolder = new Dialog[1];

            Runnable checkDone = () -> {
                if (settled[0]) return;
                String url = wv.getUrl() != null ? wv.getUrl() : "";
                if (url.contains("login.microsoftonline.com") || url.contains("login.live.com")) {
                    wv.evaluateJavascript(
                        "(function(){var k=document.getElementById('KmsiCheckboxField');if(k&&!k.checked)k.click();var y=document.getElementById('idSIButton9');if(y&&(document.body.innerText||'').indexOf('Stay signed in')>=0)y.click();})()",
                        null
                    );
                }
                boolean onMail = url.contains("outlook.cloud.microsoft/mail") || url.contains("outlook.office.com/mail") || url.contains("outlook.office365.com/mail");
                if (onMail && hasOutlookSessionCookie()) {
                    settled[0] = true;
                    if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                    CookieManager.getInstance().flush();
                    dialogHolder[0].dismiss();
                    wv.destroy();
                    syncOutlook(call);
                }
            };

            dialogHolder[0] = createAuthDialog(activity, "Sign in to LUMS Outlook", null, wv, checkDone, () -> {
                if (!settled[0]) {
                    settled[0] = true;
                    if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                    wv.destroy();
                    JSObject res = new JSObject();
                    res.put("ok", false);
                    res.put("cancelled", true);
                    call.resolve(res);
                }
            });

            pollHolder[0] = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    checkDone.run();
                    if (!settled[0]) mainHandler.postDelayed(this, 1400);
                }
            };

            dialogHolder[0].show();
            wv.loadUrl(OUTLOOK_URL);
            mainHandler.postDelayed(pollHolder[0], 2000);
        });
    }

    @PluginMethod
    public void syncOutlook(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        mainHandler.post(() -> {
            final boolean[] settled = {false};
            WebView wv = ensureHiddenOutlookWebView(activity);
            wv.loadUrl(OUTLOOK_URL);

            final int[] attempts = {0};
            Runnable poll = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    attempts[0]++;
                    wv.evaluateJavascript(
                        "(function(){" +
                        "  var k=document.getElementById('KmsiCheckboxField'); if(k&&!k.checked)k.click();" +
                        "  var y=document.getElementById('idSIButton9'); if(y&&(document.body.innerText||'').indexOf('Stay signed in')>=0){y.click();return;}" +
                        "  var pw=document.querySelector(\"input[name='passwd']:not([type='hidden'])\");" +
                        "  if(!pw || pw.offsetParent === null) {" +
                        "    var tile=document.querySelector(\"[data-test-id*='@lums.edu.pk'], [data-test-id*='@']\");" +
                        "    if(tile) tile.click();" +
                        "  }" +
                        "})()",
                        null
                    );
                    wv.evaluateJavascript(OUTLOOK_SCRAPE_JS, raw -> {
                        if (settled[0]) return;
                        boolean collecting = false;
                        try {
                            String jsonStr = unquoteJsResult(raw);
                            if (jsonStr != null) {
                                JSONObject obj = new JSONObject(jsonStr);
                                collecting = obj.optBoolean("collecting", false);
                                if (obj.optBoolean("ready", false)) {
                                    settled[0] = true;
                                    CookieManager.getInstance().flush();
                                    scheduleHiddenCleanup();
                                    JSObject out = JSObject.fromJSONObject(obj);
                                    out.put("ok", true);
                                    call.resolve(out);
                                    return;
                                }
                                if (obj.optBoolean("loginPage", false) && attempts[0] >= 7) {
                                    settled[0] = true;
                                    JSObject out = new JSObject();
                                    out.put("ok", false);
                                    out.put("expired", true);
                                    call.resolve(out);
                                    return;
                                }
                            }
                        } catch (Exception ignored) {}

                        if (attempts[0] >= 36) {
                            settled[0] = true;
                            JSObject out = new JSObject();
                            out.put("ok", hasOutlookSessionCookie());
                            out.put("accountName", "Outlook");
                            out.put("domMessages", new JSONArray());
                            call.resolve(out);
                        } else {
                            mainHandler.postDelayed(this, collecting ? 420 : 1200);
                        }
                    });
                }
            };
            mainHandler.postDelayed(poll, 2000);
        });
    }

    @PluginMethod
    public void fetchOutlookEmail(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        String convId = call.getString("convId", "");
        String subject = call.getString("subject", "").toLowerCase().trim();
        String sender = call.getString("sender", "").toLowerCase().trim();

        mainHandler.post(() -> {
            final boolean[] settled = {false};
            WebView wv = ensureHiddenOutlookWebView(activity);
            String curUrl = wv.getUrl();
            boolean needLoad = curUrl == null || !curUrl.contains("outlook.");
            if (needLoad) wv.loadUrl(OUTLOOK_URL);

            final int[] waitRows = {0};
            final Runnable clickAndRead = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    String clickJs =
                        "(function() {" +
                        "  var convId = " + JSONObject.quote(convId) + ";" +
                        "  var subj = " + JSONObject.quote(subject) + ";" +
                        "  var sender = " + JSONObject.quote(sender) + ";" +
                        "  var sels = ['[data-convid]', '[role=\"listbox\"] [role=\"option\"]', '[role=\"grid\"] [role=\"row\"][aria-label]', 'div[draggable=\"true\"][aria-label]'];" +
                        "  var rows = [];" +
                        "  for (var si = 0; si < sels.length; si++) {" +
                        "    var found = Array.prototype.slice.call(document.querySelectorAll(sels[si])).filter(function(el){ return (el.innerText||'').trim().length >= 12; });" +
                        "    if (found.length > 0) { rows = found; break; }" +
                        "  }" +
                        "  if (rows.length === 0) return 'WAIT';" +
                        "  var row = convId ? rows.find(function(r){ return (r.getAttribute('data-convid') || r.getAttribute('id')) === convId; }) : null;" +
                        "  if (!row) row = rows.find(function(r){ var t=(r.innerText||'').toLowerCase(); return t.indexOf(subj.slice(0,30))>=0; });" +
                        "  if (!row && sender) row = rows.find(function(r){ var t=(r.innerText||'').toLowerCase(); return t.indexOf(sender)>=0 && t.indexOf(subj.slice(0,12))>=0; });" +
                        "  if (!row && rows.length > 0) {" +
                        "    var sc = rows[0].parentElement;" +
                        "    while (sc && sc !== document.body && sc.scrollHeight <= sc.clientHeight + 20) sc = sc.parentElement;" +
                        "    if (sc && sc !== document.body && sc.scrollTop + sc.clientHeight + 10 < sc.scrollHeight) {" +
                        "      sc.scrollTop = Math.min(sc.scrollHeight - sc.clientHeight, sc.scrollTop + Math.max(480, Math.floor(sc.clientHeight * 0.85)));" +
                        "      sc.dispatchEvent(new Event('scroll', { bubbles: true }));" +
                        "      return 'SCROLLING';" +
                        "    }" +
                        "  }" +
                        "  if (!row) return 'NOT_FOUND';" +
                        "  row.scrollIntoView({block:'center'});" +
                        "  row.click();" +
                        "  return 'CLICKED';" +
                        "})()";

                    wv.evaluateJavascript(clickJs, raw -> {
                        if (settled[0]) return;
                        String status = unquoteJsResult(raw);
                        if (("WAIT".equals(status) || "SCROLLING".equals(status)) && waitRows[0] < 14) {
                            waitRows[0]++;
                            mainHandler.postDelayed(this, "SCROLLING".equals(status) ? 320 : 900);
                            return;
                        }
                        if (!"CLICKED".equals(status)) {
                            settled[0] = true;
                            JSObject res = new JSObject();
                            res.put("ok", false);
                            call.resolve(res);
                            return;
                        }

                        final int[] readAttempts = {0};
                        Runnable readPane = new Runnable() {
                            @Override
                            public void run() {
                                if (settled[0]) return;
                                readAttempts[0]++;
                                String readJs =
                                    "(function() {" +
                                    "  var cands = Array.prototype.slice.call(document.querySelectorAll('[aria-label=\"Message body\"], [id*=\"UniqueMessageBody\"], [data-test-id=\"mailMessageBodyContainer\"], #ReadingPaneContainerId [role=\"document\"], [role=\"main\"] [role=\"document\"], [role=\"region\"][aria-label*=\"reading\" i]'));" +
                                    "  var pane = cands.find(function(el){ return (el.innerText||'').trim().length > 15; });" +
                                    "  if (!pane) return JSON.stringify({ ready: false });" +
                                    "  var text = (pane.innerText || '').replace(/\\u00A0/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();" +
                                    "  var links = Array.prototype.slice.call(pane.querySelectorAll('a[href]')).map(function(a){ return { label: (a.innerText||a.getAttribute('title')||'').replace(/\\s+/g,' ').trim(), url: a.href }; });" +
                                    "  return JSON.stringify({ ready: true, text: text, links: links });" +
                                    "})()";

                                wv.evaluateJavascript(readJs, rRaw -> {
                                    if (settled[0]) return;
                                    try {
                                        String s = unquoteJsResult(rRaw);
                                        if (s != null) {
                                            JSONObject obj = new JSONObject(s);
                                            if (obj.optBoolean("ready", false)) {
                                                settled[0] = true;
                                                scheduleHiddenCleanup();
                                                JSObject out = JSObject.fromJSONObject(obj);
                                                out.put("ok", true);
                                                call.resolve(out);
                                                return;
                                            }
                                        }
                                    } catch (Exception ignored) {}
                                    if (readAttempts[0] >= 12) {
                                        settled[0] = true;
                                        JSObject out = new JSObject();
                                        out.put("ok", false);
                                        call.resolve(out);
                                    } else {
                                        mainHandler.postDelayed(this, 400);
                                    }
                                });
                            }
                        };
                        mainHandler.postDelayed(readPane, 700);
                    });
                }
            };
            mainHandler.postDelayed(clickAndRead, needLoad ? 2200 : 200);
        });
    }

    // ==================== SLACK SIGN-IN, COOKIE BRIDGE & FAST SYNC ====================
    @PluginMethod
    public void setSlackCookie(PluginCall call) {
        String dCookie = call.getString("dCookie", "");
        applySlackDCookie(dCookie);
        JSObject out = new JSObject();
        out.put("ok", hasSlackAuthCookie());
        call.resolve(out);
    }

    @PluginMethod
    public void getSlackCookie(PluginCall call) {
        String d = extractSlackDCookie();
        JSObject out = new JSObject();
        out.put("dCookie", d != null ? d : "");
        out.put("cookieHeader", getMergedSlackCookieHeader());
        call.resolve(out);
    }

    @PluginMethod
    public void connectSlack(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        String mode = call.getString("mode", "email");
        String targetUrl = "workspace".equalsIgnoreCase(mode) ? SLACK_WORKSPACE_SIGNIN_URL : SLACK_SIGNIN_URL;

        mainHandler.post(() -> {
            final boolean[] settled = {false};
            // Save any existing d=xoxd-... cookie in case user cancels, then clear it so we detect fresh sign-in immediately
            final String previousDCookie = extractSlackDCookie();
            CookieManager cm = CookieManager.getInstance();
            cm.setCookie("https://slack.com", "d=; Domain=.slack.com; Path=/; Max-Age=0");
            cm.setCookie("https://app.slack.com", "d=; Domain=.slack.com; Path=/; Max-Age=0");
            cm.flush();

            WebView wv = new WebView(activity);
            WebSettings s = wv.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setDatabaseEnabled(true);
            // Intercept window.open / target="_blank" inside THIS WebView so Android NEVER bounces login out to Chrome!
            s.setSupportMultipleWindows(true);
            s.setJavaScriptCanOpenWindowsAutomatically(true);
            s.setUseWideViewPort(false);
            s.setLoadWithOverviewMode(false);
            s.setTextZoom(100);
            s.setUserAgentString(DESKTOP_UA);
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(wv, true);

            final Runnable[] pollHolder = new Runnable[1];
            final Dialog[] dialogHolder = new Dialog[1];
            final int[] postCookieTicks = {0};
            final boolean[] navigatedToAppAfterCookie = {false};

            final Runnable checkSlackAuthed = () -> {
                if (settled[0]) return;
                String curUrl = wv.getUrl() != null ? wv.getUrl() : "";
                String foundD = extractSlackDCookie(curUrl);
                if (foundD != null) {
                    applySlackDCookie(foundD);
                }
                wv.evaluateJavascript(SLACK_EXTRACT_TEAMS_JS, raw -> {
                    if (settled[0]) return;
                    JSONArray liveTeams = new JSONArray();
                    JSONArray liveLinks = new JSONArray();
                    try {
                        String jsStr = unquoteJsResult(raw);
                        if (jsStr != null && jsStr.startsWith("{")) {
                            JSONObject parsed = new JSONObject(jsStr);
                            if (parsed.optJSONArray("teams") != null) liveTeams = parsed.optJSONArray("teams");
                            if (parsed.optJSONArray("ssbLinks") != null) liveLinks = parsed.optJSONArray("ssbLinks");
                        }
                    } catch (Exception ignored) {}

                    boolean hasTeams = liveTeams != null && liveTeams.length() > 0;
                    boolean hasLinks = liveLinks != null && liveLinks.length() > 0;
                    boolean hasD = hasSlackAuthCookie();

                    if (hasD && !hasTeams && !hasLinks) {
                        postCookieTicks[0]++;
                        if (!navigatedToAppAfterCookie[0] && postCookieTicks[0] >= 3 && (curUrl.contains("/signin") || curUrl.contains("checkcookie"))) {
                            navigatedToAppAfterCookie[0] = true;
                            wv.loadUrl(SLACK_APP_URL);
                            return;
                        }
                        if (postCookieTicks[0] < 8) {
                            return;
                        }
                    }

                    if (hasTeams || (hasD && (hasLinks || postCookieTicks[0] >= 8))) {
                        settled[0] = true;
                        if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                        CookieManager.getInstance().flush();
                        final JSONArray finalTeams = liveTeams;
                        final JSONArray finalLinks = liveLinks;
                        final String cookieHdr = getMergedSlackCookieHeader(curUrl);
                        dialogHolder[0].dismiss();
                        wv.destroy();

                        if (hasTeams) {
                            ioPool.execute(() -> {
                                JSObject direct = runSlackSyncWithTeams(finalTeams, cookieHdr);
                                if (direct != null) {
                                    call.resolve(direct);
                                } else {
                                    syncSlack(call);
                                }
                            });
                        } else if (hasLinks) {
                            ioPool.execute(() -> {
                                List<String> urls = new ArrayList<>();
                                for (int i = 0; i < finalLinks.length(); i++) {
                                    String u = finalLinks.optString(i, "");
                                    if (!u.isEmpty()) urls.add(u);
                                }
                                List<JSONObject> resolved = resolveSlackSsbUrlsHttp(urls, cookieHdr);
                                if (!resolved.isEmpty()) {
                                    JSONArray arr = new JSONArray();
                                    for (JSONObject o : resolved) arr.put(o);
                                    JSObject res = runSlackSyncWithTeams(arr, cookieHdr);
                                    if (res != null) {
                                        call.resolve(res);
                                        return;
                                    }
                                }
                                syncSlack(call);
                            });
                        } else {
                            syncSlack(call);
                        }
                    }
                });
            };

            wv.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    String url = request.getUrl() != null ? request.getUrl().toString() : "";
                    if (url.contains("accounts.google.com") || url.contains("appleid.apple.com")) {
                        Toast.makeText(
                            activity,
                            "Enter your email in Slack's Email box below — Slack sends a 6-digit code!",
                            Toast.LENGTH_LONG
                        ).show();
                        return true;
                    }
                    if (url.startsWith("http://") || url.startsWith("https://")) {
                        if (url.contains("play.google.com/store") || url.contains("slack.com/downloads")) {
                            mainHandler.postDelayed(checkSlackAuthed, 200);
                            return true;
                        }
                        return false;
                    }
                    // Block slack:// and intent:// external app/browser redirects and keep session inside WebView!
                    mainHandler.postDelayed(checkSlackAuthed, 200);
                    return true;
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    checkSlackAuthed.run();
                    if (settled[0]) return;
                    // Force all window.open / target="_blank" workspace buttons to navigate inside THIS WebView (never Chrome!)
                    String helperJs =
                        "(function() {" +
                        "  try {" +
                        "    window.open = function(u) { if (u && typeof u === 'string' && /^https?:/i.test(u)) { window.location.href = u; } return window; };" +
                        "    Array.prototype.slice.call(document.querySelectorAll('a[target=\"_blank\"]')).forEach(function(a){ a.removeAttribute('target'); });" +
                        "    if (!window.__lumsBlankHook) {" +
                        "      window.__lumsBlankHook = true;" +
                        "      document.addEventListener('click', function(e) {" +
                        "        var a = e.target && e.target.closest ? e.target.closest('a[target=\"_blank\"]') : null;" +
                        "        if (a && a.href && /^https?:/i.test(a.href)) { a.removeAttribute('target'); }" +
                        "      }, true);" +
                        "    }" +
                        "    var st = document.getElementById('__lums_slack_css');" +
                        "    if (!st) {" +
                        "      st = document.createElement('style');" +
                        "      st.id = '__lums_slack_css';" +
                        "      st.textContent = '#google_login_button, [data-qa=\"google_login_button\"], #apple_login_button, [data-qa=\"apple_login_button\"], .c-google_login, .c-apple_login, .c-horizontal_content_rule, [data-qa=\"ssb_redirect_open_in_app\"] { display: none !important; } body { padding-top: 4px !important; }';" +
                        "      document.head.appendChild(st);" +
                        "    }" +
                        "    var inp = document.querySelector('input[type=\"email\"], input[data-qa=\"signin_email_input\"], input[data-qa=\"signin_domain_input\"], input[name=\"domain\"]');" +
                        "    if (inp && !window.__lumsFocused) { window.__lumsFocused = true; inp.focus(); }" +
                        "  } catch(e) {}" +
                        "})()";
                    view.evaluateJavascript(helperJs, null);
                }
            });
            wv.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
                    WebView child = new WebView(activity);
                    child.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                            String u = req.getUrl() != null ? req.getUrl().toString() : "";
                            if (u.startsWith("http://") || u.startsWith("https://")) {
                                wv.loadUrl(u);
                            }
                            v.destroy();
                            return true;
                        }
                    });
                    WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                    transport.setWebView(child);
                    resultMsg.sendToTarget();
                    return true;
                }
            });

            String banner = "workspace".equalsIgnoreCase(mode)
                ? "Enter your workspace domain (e.g. cs200-fall26), then sign in with email & password."
                : "Enter your email (works for Google & LUMS emails too) — Slack sends a 6-digit code.";

            dialogHolder[0] = createAuthDialog(activity, "Sign in to Slack", banner, wv, checkSlackAuthed, () -> {
                if (!settled[0]) {
                    settled[0] = true;
                    if (pollHolder[0] != null) mainHandler.removeCallbacks(pollHolder[0]);
                    wv.destroy();
                    if (previousDCookie != null && !hasSlackAuthCookie()) {
                        applySlackDCookie(previousDCookie);
                    }
                    JSObject res = new JSObject();
                    res.put("ok", false);
                    res.put("cancelled", true);
                    call.resolve(res);
                }
            });

            pollHolder[0] = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    checkSlackAuthed.run();
                    if (!settled[0]) mainHandler.postDelayed(this, 800);
                }
            };

            dialogHolder[0].show();
            wv.loadUrl(targetUrl);
            mainHandler.postDelayed(pollHolder[0], 1000);
        });
    }

    private static String httpGetWithCookies(String urlStr, String cookieHeader) throws Exception {
        String curUrl = urlStr;
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(curUrl).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(12_000);
            conn.setReadTimeout(12_000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", DESKTOP_UA);
            conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json,*/*");
            String mergedCookies = getMergedSlackCookieHeader();
            if (mergedCookies.isEmpty() && cookieHeader != null) mergedCookies = cookieHeader;
            if (!mergedCookies.isEmpty()) conn.setRequestProperty("Cookie", mergedCookies);

            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) break;
                if (loc.startsWith("slack://") || loc.startsWith("intent://")) break;
                curUrl = loc.startsWith("http") ? loc : new URL(new URL(curUrl), loc).toString();
                continue;
            }
            InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
            if (is == null) {
                conn.disconnect();
                return "";
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line).append('\n');
                }
            } finally {
                conn.disconnect();
            }
            return sb.toString();
        }
        return "";
    }

    private static JSONObject slackApiPost(String token, String method, Map<String, String> params, String cookieHeader) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL("https://slack.com/api/" + method).openConnection();
        conn.setConnectTimeout(12_000);
        conn.setReadTimeout(12_000);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("User-Agent", DESKTOP_UA);
        conn.setRequestProperty("Origin", "https://app.slack.com");
        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        String mergedCookies = getMergedSlackCookieHeader();
        if (mergedCookies.isEmpty() && cookieHeader != null) mergedCookies = cookieHeader;
        if (!mergedCookies.isEmpty()) conn.setRequestProperty("Cookie", mergedCookies);

        StringBuilder body = new StringBuilder();
        body.append("token=").append(URLEncoder.encode(token, "UTF-8"));
        if (params != null) {
            for (Map.Entry<String, String> e : params.entrySet()) {
                body.append("&")
                    .append(URLEncoder.encode(e.getKey(), "UTF-8"))
                    .append("=")
                    .append(URLEncoder.encode(e.getValue(), "UTF-8"));
            }
        }
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(bytes);
        }

        InputStream is = (conn.getResponseCode() >= 200 && conn.getResponseCode() < 400)
            ? conn.getInputStream()
            : conn.getErrorStream();
        if (is == null) {
            conn.disconnect();
            return new JSONObject();
        }
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
        } finally {
            conn.disconnect();
        }
        return new JSONObject(sb.toString());
    }

    private static List<JSONObject> resolveSlackSsbUrlsHttp(List<String> ssbUrls, String cookieHeader) {
        List<JSONObject> teams = new ArrayList<>();
        Set<String> seenIds = new LinkedHashSet<>();
        Pattern tokPat = Pattern.compile("xoxc-[0-9a-zA-Z-]+");
        Pattern teamIdPat = Pattern.compile("\"team_id\"\\s*:\\s*\"(T[A-Z0-9]+)\"|/client/(T[A-Z0-9]+)", Pattern.CASE_INSENSITIVE);
        Pattern teamNamePat = Pattern.compile("\"team_name\"\\s*:\\s*\"([^\"]+)\"");
        Pattern userIdPat = Pattern.compile("\"user_id\"\\s*:\\s*\"(U[A-Z0-9]+)\"");
        Pattern domainPat = Pattern.compile("https?://([a-zA-Z0-9-]+)\\.slack\\.com", Pattern.CASE_INSENSITIVE);

        List<String> orderedLinks = new ArrayList<>();
        for (String u : ssbUrls) {
            if (u.matches("(?i).*(26|27|fall|spring).*")) orderedLinks.add(u);
        }
        for (String u : ssbUrls) {
            if (!orderedLinks.contains(u)) orderedLinks.add(u);
        }

        for (int i = 0; i < Math.min(orderedLinks.size(), 6); i++) {
            String href = orderedLinks.get(i);
            try {
                String html = httpGetWithCookies(href, cookieHeader);
                Matcher tm = tokPat.matcher(html);
                Matcher idm = teamIdPat.matcher(html);
                if (!tm.find() || !idm.find()) continue;
                String tid = idm.group(1) != null ? idm.group(1) : idm.group(2);
                if (tid == null || seenIds.contains(tid)) continue;
                seenIds.add(tid);

                Matcher nm = teamNamePat.matcher(html);
                Matcher um = userIdPat.matcher(html);
                Matcher dm = domainPat.matcher(href);
                String domain = dm.find() ? dm.group(1) : "Slack";
                String name = nm.find() ? nm.group(1) : domain;

                JSONObject t = new JSONObject();
                t.put("id", tid);
                t.put("name", name);
                t.put("domain", domain);
                t.put("token", tm.group(0));
                t.put("userId", um.find() ? um.group(1) : "");
                teams.add(t);
            } catch (Exception ignored) {}
        }
        return teams;
    }

    private static List<JSONObject> discoverSlackTeamsHttp(String cookieHeader) {
        List<JSONObject> teams = new ArrayList<>();
        Set<String> seenIds = new LinkedHashSet<>();
        Set<String> ssbUrls = new LinkedHashSet<>();

        Pattern ssbPat = Pattern.compile("https://[a-zA-Z0-9-]+\\.slack\\.com/ssb/redirect[^\"'\\s<>]*", Pattern.CASE_INSENSITIVE);
        Pattern tokPat = Pattern.compile("xoxc-[0-9a-zA-Z-]+");
        Pattern teamIdPat = Pattern.compile("\"team_id\"\\s*:\\s*\"(T[A-Z0-9]+)\"|/client/(T[A-Z0-9]+)", Pattern.CASE_INSENSITIVE);
        Pattern teamNamePat = Pattern.compile("\"team_name\"\\s*:\\s*\"([^\"]+)\"");
        Pattern userIdPat = Pattern.compile("\"user_id\"\\s*:\\s*\"(U[A-Z0-9]+)\"");

        String[] discoveryPages = new String[] {
            "https://slack.com/signin",
            "https://my.slack.com/ssb/signin_redirect",
            "https://app.slack.com/"
        };

        for (String pageUrl : discoveryPages) {
            try {
                String html = httpGetWithCookies(pageUrl, cookieHeader);
                if (html.isEmpty()) continue;

                Matcher directTok = tokPat.matcher(html);
                Matcher directTid = teamIdPat.matcher(html);
                if (directTok.find() && directTid.find()) {
                    String tid = directTid.group(1) != null ? directTid.group(1) : directTid.group(2);
                    if (tid != null && !seenIds.contains(tid)) {
                        seenIds.add(tid);
                        Matcher nm = teamNamePat.matcher(html);
                        Matcher um = userIdPat.matcher(html);
                        JSONObject t = new JSONObject();
                        t.put("id", tid);
                        t.put("name", nm.find() ? nm.group(1) : "Slack");
                        t.put("token", directTok.group(0));
                        t.put("userId", um.find() ? um.group(1) : "");
                        teams.add(t);
                    }
                }

                Matcher m = ssbPat.matcher(html);
                while (m.find()) {
                    String link = m.group(0).replace("&amp;", "&");
                    ssbUrls.add(link);
                }
                if (!ssbUrls.isEmpty()) break;
            } catch (Exception ignored) {}
        }

        teams.addAll(resolveSlackSsbUrlsHttp(new ArrayList<>(ssbUrls), cookieHeader));
        return teams;
    }

    /**
     * Fast, zero-CORS native Java Slack sync using CookieManager's HttpOnly `d=xoxd-...` cookie,
     * with automatic hidden WebView fallback if needed.
     */
    @PluginMethod
    public void syncSlack(PluginCall call) {
        String passedDCookie = call.getString("dCookie", "");
        if (passedDCookie != null && !passedDCookie.isEmpty() && !hasSlackAuthCookie()) {
            applySlackDCookie(passedDCookie);
        }

        if (!hasSlackAuthCookie()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("expired", true);
            call.resolve(out);
            return;
        }

        final String cookieHeader = getMergedSlackCookieHeader();
        final String savedTeamsJson = call.getString("teamsJson", "");

        ioPool.execute(() -> {
            try {
                List<JSONObject> teams = new ArrayList<>();
                if (savedTeamsJson != null && savedTeamsJson.startsWith("[")) {
                    try {
                        JSONArray arr = new JSONArray(savedTeamsJson);
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject o = arr.optJSONObject(i);
                            if (o != null && o.optString("token", "").startsWith("xox")) {
                                teams.add(o);
                            }
                        }
                    } catch (Exception ignored) {}
                }

                if (teams.isEmpty()) {
                    teams = discoverSlackTeamsHttp(cookieHeader);
                }

                JSONArray allMsgs = new JSONArray();
                JSONArray validTeamsArr = new JSONArray();
                List<String> workspaceNames = new ArrayList<>();

                for (int ti = 0; ti < Math.min(teams.size(), 5); ti++) {
                    JSONObject team = teams.get(ti);
                    String token = team.optString("token", "");
                    String teamId = team.optString("id", "T0");
                    String teamName = team.optString("name", "Slack");
                    String myUserId = team.optString("userId", "");

                    Map<String, String> convParams = new HashMap<>();
                    convParams.put("types", "public_channel,private_channel,im");
                    convParams.put("exclude_archived", "true");
                    convParams.put("limit", "45");
                    JSONObject conv = slackApiPost(token, "users.conversations", convParams, cookieHeader);
                    if (!conv.optBoolean("ok", false)) continue;

                    validTeamsArr.put(team);
                    workspaceNames.add(teamName);

                    Map<String, String> userCache = new HashMap<>();
                    JSONArray chs = conv.optJSONArray("channels");
                    if (chs == null) continue;

                    int chLimit = Math.min(chs.length(), 12);
                    for (int ci = 0; ci < chLimit; ci++) {
                        JSONObject ch = chs.optJSONObject(ci);
                        if (ch == null) continue;
                        String chId = ch.optString("id", "");
                        String chName = ch.optString("name", "channel");
                        boolean isIm = ch.optBoolean("is_im", false);

                        Map<String, String> histParams = new HashMap<>();
                        histParams.put("channel", chId);
                        histParams.put("limit", "8");
                        JSONObject hist = slackApiPost(token, "conversations.history", histParams, cookieHeader);
                        if (!hist.optBoolean("ok", false)) continue;

                        JSONArray msgs = hist.optJSONArray("messages");
                        if (msgs == null) continue;
                        for (int mi = 0; mi < msgs.length(); mi++) {
                            JSONObject m = msgs.optJSONObject(mi);
                            if (m == null) continue;
                            String subtype = m.optString("subtype", "");
                            if (!subtype.isEmpty() && !"bot_message".equals(subtype) && !"thread_broadcast".equals(subtype)) {
                                continue;
                            }
                            String txt = m.optString("text", "").trim();
                            if (txt.isEmpty()) continue;

                            String author = m.optString("username", "");
                            if (author.isEmpty()) {
                                String uid = m.optString("user", "");
                                if (uid.isEmpty()) {
                                    author = "Slack";
                                } else if (userCache.containsKey(uid)) {
                                    author = userCache.get(uid);
                                } else {
                                    try {
                                        Map<String, String> uParams = new HashMap<>();
                                        uParams.put("user", uid);
                                        JSONObject uRes = slackApiPost(token, "users.info", uParams, cookieHeader);
                                        JSONObject uObj = uRes.optJSONObject("user");
                                        JSONObject prof = uObj != null ? uObj.optJSONObject("profile") : null;
                                        String resolved = (prof != null && !prof.optString("real_name", "").isEmpty())
                                            ? prof.optString("real_name")
                                            : (prof != null && !prof.optString("display_name", "").isEmpty())
                                                ? prof.optString("display_name")
                                                : (uObj != null && !uObj.optString("real_name", "").isEmpty())
                                                    ? uObj.optString("real_name")
                                                    : uid;
                                        userCache.put(uid, resolved);
                                        author = resolved;
                                    } catch (Exception e) {
                                        author = uid;
                                    }
                                }
                            }

                            JSONObject row = new JSONObject();
                            row.put("teamId", teamId);
                            row.put("workspace", teamName);
                            row.put("userId", myUserId);
                            row.put("channelId", chId);
                            row.put("channelName", chName);
                            row.put("isIm", isIm);
                            row.put("author", author);
                            row.put("text", txt);
                            row.put("ts", m.optString("ts", ""));
                            row.put("replyCount", m.optInt("reply_count", 0));
                            allMsgs.put(row);
                        }
                    }
                }

                // If saved tokens were stale, retry once with fresh workspace discovery
                if (validTeamsArr.length() == 0 && savedTeamsJson != null && !savedTeamsJson.isEmpty()) {
                    List<JSONObject> fresh = discoverSlackTeamsHttp(cookieHeader);
                    if (!fresh.isEmpty()) {
                        JSONArray freshArr = new JSONArray();
                        for (JSONObject f : fresh) freshArr.put(f);
                        JSObject retryOut = runSlackSyncWithTeams(freshArr, cookieHeader);
                        if (retryOut != null) {
                            call.resolve(retryOut);
                            return;
                        }
                    }
                }

                if (validTeamsArr.length() > 0) {
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("account", String.join(", ", workspaceNames));
                    out.put("dCookie", extractSlackDCookie());
                    out.put("teams", validTeamsArr);
                    out.put("messages", allMsgs);
                    call.resolve(out);
                    return;
                }

                // Fallback: boot hidden app.slack.com WebView if HTTP discovery found 0 workspaces (e.g. Enterprise Grid)
                syncSlackViaHiddenWebView(call, cookieHeader);
            } catch (Exception e) {
                syncSlackViaHiddenWebView(call, cookieHeader);
            }
        });
    }

    private JSObject runSlackSyncWithTeams(JSONArray teamsArr, String cookieHeader) {
        try {
            JSONArray allMsgs = new JSONArray();
            JSONArray validTeams = new JSONArray();
            List<String> names = new ArrayList<>();
            for (int ti = 0; ti < Math.min(teamsArr.length(), 5); ti++) {
                JSONObject team = teamsArr.optJSONObject(ti);
                if (team == null) continue;
                String token = team.optString("token", "");
                Map<String, String> p = new HashMap<>();
                p.put("types", "public_channel,private_channel,im");
                p.put("exclude_archived", "true");
                p.put("limit", "35");
                JSONObject conv = slackApiPost(token, "users.conversations", p, cookieHeader);
                if (!conv.optBoolean("ok", false)) continue;
                validTeams.put(team);
                names.add(team.optString("name", "Slack"));
                JSONArray chs = conv.optJSONArray("channels");
                if (chs == null) continue;
                for (int ci = 0; ci < Math.min(chs.length(), 10); ci++) {
                    JSONObject ch = chs.optJSONObject(ci);
                    if (ch == null) continue;
                    Map<String, String> hp = new HashMap<>();
                    hp.put("channel", ch.optString("id", ""));
                    hp.put("limit", "8");
                    JSONObject hist = slackApiPost(token, "conversations.history", hp, cookieHeader);
                    JSONArray msgs = hist.optJSONArray("messages");
                    if (msgs == null) continue;
                    for (int mi = 0; mi < msgs.length(); mi++) {
                        JSONObject m = msgs.optJSONObject(mi);
                        if (m == null || m.optString("text", "").trim().isEmpty()) continue;
                        JSONObject row = new JSONObject();
                        row.put("teamId", team.optString("id", "T0"));
                        row.put("workspace", team.optString("name", "Slack"));
                        row.put("userId", team.optString("userId", ""));
                        row.put("channelId", ch.optString("id", ""));
                        row.put("channelName", ch.optString("name", "channel"));
                        row.put("isIm", ch.optBoolean("is_im", false));
                        row.put("author", m.optString("username", m.optString("user", "Slack")));
                        row.put("text", m.optString("text", "").trim());
                        row.put("ts", m.optString("ts", ""));
                        row.put("replyCount", m.optInt("reply_count", 0));
                        allMsgs.put(row);
                    }
                }
            }
            if (validTeams.length() == 0) return null;
            JSObject out = new JSObject();
            out.put("ok", true);
            out.put("account", String.join(", ", names));
            out.put("dCookie", extractSlackDCookie());
            out.put("teams", validTeams);
            out.put("messages", allMsgs);
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    private void syncSlackViaHiddenWebView(PluginCall call, String cookieHeader) {
        Activity activity = getActivity();
        if (activity == null) {
            JSObject out = new JSObject();
            out.put("ok", false);
            call.resolve(out);
            return;
        }
        mainHandler.post(() -> {
            final boolean[] settled = {false};
            WebView wv = ensureHiddenSlackWebView(activity);
            wv.loadUrl(SLACK_APP_URL);

            final int[] attempts = {0};
            final boolean[] jumpedWorkspace = {false};
            Runnable poll = new Runnable() {
                @Override
                public void run() {
                    if (settled[0]) return;
                    attempts[0]++;
                    wv.evaluateJavascript(SLACK_EXTRACT_TEAMS_JS, raw -> {
                        if (settled[0]) return;
                        JSONArray liveTeams = null;
                        JSONArray liveLinks = null;
                        try {
                            String val = unquoteJsResult(raw);
                            if (val != null && val.startsWith("{")) {
                                JSONObject parsed = new JSONObject(val);
                                liveTeams = parsed.optJSONArray("teams");
                                liveLinks = parsed.optJSONArray("ssbLinks");
                            }
                        } catch (Exception ignored) {}

                        if (liveTeams != null && liveTeams.length() > 0) {
                            settled[0] = true;
                            scheduleHiddenCleanup();
                            final JSONArray arr = liveTeams;
                            ioPool.execute(() -> {
                                JSObject res = runSlackSyncWithTeams(arr, cookieHeader);
                                if (res != null) {
                                    call.resolve(res);
                                } else {
                                    JSObject out = new JSObject();
                                    out.put("ok", false);
                                    call.resolve(out);
                                }
                            });
                            return;
                        }

                        if (liveLinks != null && liveLinks.length() > 0) {
                            if (!jumpedWorkspace[0]) {
                                jumpedWorkspace[0] = true;
                                List<String> urls = new ArrayList<>();
                                for (int i = 0; i < liveLinks.length(); i++) {
                                    String u = liveLinks.optString(i, "");
                                    if (!u.isEmpty()) urls.add(u);
                                }
                                final String firstLink = urls.get(0);
                                ioPool.execute(() -> {
                                    List<JSONObject> resolved = resolveSlackSsbUrlsHttp(urls, cookieHeader);
                                    if (!resolved.isEmpty() && !settled[0]) {
                                        JSONArray arr = new JSONArray();
                                        for (JSONObject o : resolved) arr.put(o);
                                        JSObject res = runSlackSyncWithTeams(arr, cookieHeader);
                                        if (res != null && !settled[0]) {
                                            settled[0] = true;
                                            mainHandler.post(WebSessionPlugin.this::scheduleHiddenCleanup);
                                            call.resolve(res);
                                            return;
                                        }
                                    }
                                    // Navigate hidden WebView directly into first workspace so localConfig_v2 populates!
                                    if (!settled[0]) {
                                        mainHandler.post(() -> {
                                            if (!settled[0]) wv.loadUrl(firstLink);
                                        });
                                    }
                                });
                            }
                        }

                        if (attempts[0] >= 15) {
                            settled[0] = true;
                            scheduleHiddenCleanup();
                            JSObject out = new JSObject();
                            out.put("ok", false);
                            call.resolve(out);
                        } else {
                            mainHandler.postDelayed(this, 1200);
                        }
                    });
                }
            };
            mainHandler.postDelayed(poll, 2000);
        });
    }

    @PluginMethod
    public void fetchSlackThread(PluginCall call) {
        final String token = call.getString("token", "");
        final String channelId = call.getString("channelId", "");
        final String ts = call.getString("ts", "");
        if (token.isEmpty() || channelId.isEmpty() || ts.isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            call.resolve(out);
            return;
        }
        final String cookieHeader = getMergedSlackCookieHeader();
        ioPool.execute(() -> {
            try {
                Map<String, String> p = new HashMap<>();
                p.put("channel", channelId);
                p.put("ts", ts);
                p.put("limit", "30");
                JSONObject rep = slackApiPost(token, "conversations.replies", p, cookieHeader);
                if (!rep.optBoolean("ok", false)) {
                    JSObject out = new JSObject();
                    out.put("ok", false);
                    call.resolve(out);
                    return;
                }
                JSONArray msgs = rep.optJSONArray("messages");
                JSONArray replies = new JSONArray();
                Map<String, String> userCache = new HashMap<>();
                if (msgs != null && msgs.length() > 1) {
                    for (int i = 1; i < msgs.length(); i++) {
                        JSONObject r = msgs.optJSONObject(i);
                        if (r == null) continue;
                        String rTxt = r.optString("text", "").trim();
                        if (rTxt.isEmpty()) continue;
                        String author = r.optString("username", "");
                        if (author.isEmpty()) {
                            String uid = r.optString("user", "");
                            if (userCache.containsKey(uid)) {
                                author = userCache.get(uid);
                            } else if (!uid.isEmpty()) {
                                try {
                                    Map<String, String> up = new HashMap<>();
                                    up.put("user", uid);
                                    JSONObject uRes = slackApiPost(token, "users.info", up, cookieHeader);
                                    JSONObject uObj = uRes.optJSONObject("user");
                                    JSONObject prof = uObj != null ? uObj.optJSONObject("profile") : null;
                                    author = (prof != null && !prof.optString("real_name", "").isEmpty())
                                        ? prof.optString("real_name")
                                        : (uObj != null ? uObj.optString("real_name", uid) : uid);
                                    userCache.put(uid, author);
                                } catch (Exception e) {
                                    author = uid;
                                }
                            } else {
                                author = "Slack";
                            }
                        }
                        JSONObject item = new JSONObject();
                        item.put("author", author);
                        item.put("text", rTxt);
                        item.put("ts", r.optString("ts", ""));
                        replies.put(item);
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("replies", replies);
                call.resolve(out);
            } catch (Exception e) {
                JSObject out = new JSObject();
                out.put("ok", false);
                call.resolve(out);
            }
        });
    }

    // ==================== WIRED USB IMPORT RECEIVER ====================
    @PluginMethod
    public void checkUsbImport(PluginCall call) {
        Activity activity = getActivity();
        JSObject out = new JSObject();
        if (activity == null) {
            out.put("found", false);
            call.resolve(out);
            return;
        }
        try {
            File dir = activity.getExternalFilesDir(null);
            if (dir != null) {
                File f = new File(dir, "usb-sync.json");
                if (f.exists() && f.length() > 2) {
                    String content = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                    f.delete();
                    out.put("found", true);
                    out.put("payload", content);
                    call.resolve(out);
                    return;
                }
            }
        } catch (Exception ignored) {}
        out.put("found", false);
        call.resolve(out);
    }

    @PluginMethod
    public void disconnectWeb(PluginCall call) {
        String service = call.getString("service", "");
        mainHandler.post(() -> {
            CookieManager cm = CookieManager.getInstance();
            if ("slack".equalsIgnoreCase(service)) {
                cm.setCookie("https://slack.com", "d=; Domain=.slack.com; Path=/; Max-Age=0");
                cm.setCookie("https://app.slack.com", "d=; Domain=.slack.com; Path=/; Max-Age=0");
            } else if ("piazza".equalsIgnoreCase(service)) {
                cm.setCookie("https://piazza.com", "session_id=; Path=/; Max-Age=0");
            } else if ("outlook".equalsIgnoreCase(service)) {
                destroyHiddenWebViews();
            } else {
                destroyHiddenWebViews();
                cm.removeAllCookies(null);
            }
            cm.flush();
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        });
    }

    private WebView ensureHiddenOutlookWebView(Activity activity) {
        if (hiddenOutlookWebView != null) {
            scheduleHiddenCleanup();
            return hiddenOutlookWebView;
        }
        WebView wv = new WebView(activity);
        configureWebView(wv, true);
        wv.setWebViewClient(createSafeWebClient());
        wv.setWebChromeClient(new WebChromeClient());
        ViewGroup decor = (ViewGroup) activity.getWindow().getDecorView();
        float dp = Math.max(1f, activity.getResources().getDisplayMetrics().density);
        int wPx = Math.round(1280 * dp);
        int hPx = Math.round(2200 * dp);
        wv.setAlpha(0f);
        wv.setTranslationX(-6000f);
        decor.addView(wv, new FrameLayout.LayoutParams(wPx, hPx));
        hiddenOutlookWebView = wv;
        scheduleHiddenCleanup();
        return wv;
    }

    private WebView ensureHiddenSlackWebView(Activity activity) {
        if (hiddenSlackWebView != null) {
            scheduleHiddenCleanup();
            return hiddenSlackWebView;
        }
        WebView wv = new WebView(activity);
        configureWebView(wv, true);
        wv.setWebViewClient(createSafeWebClient());
        wv.setWebChromeClient(new WebChromeClient());
        ViewGroup decor = (ViewGroup) activity.getWindow().getDecorView();
        wv.setAlpha(0f);
        wv.setTranslationX(-4000f);
        decor.addView(wv, new FrameLayout.LayoutParams(1280, 900));
        hiddenSlackWebView = wv;
        scheduleHiddenCleanup();
        return wv;
    }

    private void scheduleHiddenCleanup() {
        if (hiddenCleanupRunnable != null) mainHandler.removeCallbacks(hiddenCleanupRunnable);
        hiddenCleanupRunnable = this::destroyHiddenWebViews;
        mainHandler.postDelayed(hiddenCleanupRunnable, 90_000);
    }

    @PluginMethod
    public void installApkUpdate(PluginCall call) {
        final String apkUrl = call.getString("url", "");
        final Activity activity = getActivity();
        final android.content.Context ctx = getContext();
        if (apkUrl == null || apkUrl.isEmpty() || activity == null || ctx == null) {
            call.reject("Missing update URL or activity");
            return;
        }

        ioPool.execute(() -> {
            try {
                String currentUrl = apkUrl;
                HttpURLConnection conn = null;
                for (int hop = 0; hop < 6; hop++) {
                    conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15_000);
                    conn.setReadTimeout(30_000);
                    conn.setRequestProperty("User-Agent", "LUMS-Hub-Updater");
                    int code = conn.getResponseCode();
                    if (code >= 300 && code < 400) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null || loc.isEmpty()) throw new Exception("Empty redirect");
                        currentUrl = new URL(new URL(currentUrl), loc).toString();
                        continue;
                    }
                    if (code != 200) {
                        conn.disconnect();
                        throw new Exception("Download HTTP " + code);
                    }
                    break;
                }
                if (conn == null) throw new Exception("Connection failed");

                long total = conn.getContentLengthLong();
                File outFile = new File(ctx.getCacheDir(), "LUMS-Hub-update.apk");
                try (InputStream is = conn.getInputStream();
                     java.io.FileOutputStream fos = new java.io.FileOutputStream(outFile)) {
                    byte[] buf = new byte[16 * 1024];
                    long readTotal = 0L;
                    int lastPct = -1;
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        readTotal += n;
                        if (total > 0) {
                            int pct = (int) Math.min(99L, Math.round((readTotal * 100.0) / total));
                            if (pct != lastPct) {
                                lastPct = pct;
                                final int reportPct = pct;
                                mainHandler.post(() -> {
                                    try {
                                        if (getBridge() != null && getBridge().getWebView() != null) {
                                            getBridge().getWebView().evaluateJavascript(
                                                "window.dispatchEvent(new CustomEvent('lumshub:update-progress', { detail: { percent: "
                                                    + reportPct + ", stage: 'Downloading update… " + reportPct + "%' } }));",
                                                null
                                            );
                                        }
                                    } catch (Throwable ignored) {}
                                });
                            }
                        }
                    }
                    fos.flush();
                } finally {
                    conn.disconnect();
                }

                mainHandler.post(() -> {
                    try {
                        if (getBridge() != null && getBridge().getWebView() != null) {
                            getBridge().getWebView().evaluateJavascript(
                                "window.dispatchEvent(new CustomEvent('lumshub:update-progress', { detail: { percent: 100, stage: 'Tap Update to finish!' } }));",
                                null
                            );
                        }
                        MainActivity.installOrRequestApk(activity, outFile);
                    } catch (Throwable ignored) {}
                });

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("message", "Tap 'Update' in the Android prompt — all your accounts & courses stay saved!");
                call.resolve(out);
            } catch (Throwable err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "APK download failed");
            }
        });
    }

    @PluginMethod
    public void setSystemBarTheme(PluginCall call) {
        final String topColor = call.getString("topColor", "#fafafa");
        final String bottomColor = call.getString("bottomColor", "#ffffff");
        final Boolean isDarkObj = call.getBoolean("isDark", false);
        final boolean isDark = isDarkObj != null && isDarkObj;
        Activity activity = getActivity();
        if (activity != null) {
            mainHandler.post(() -> MainActivity.applyThemeBars(activity, topColor, bottomColor, isDark, true));
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    private void destroyHiddenWebViews() {
        if (hiddenCleanupRunnable != null) {
            mainHandler.removeCallbacks(hiddenCleanupRunnable);
            hiddenCleanupRunnable = null;
        }
        if (hiddenOutlookWebView != null) {
            try {
                ViewGroup p = (ViewGroup) hiddenOutlookWebView.getParent();
                if (p != null) p.removeView(hiddenOutlookWebView);
                hiddenOutlookWebView.destroy();
            } catch (Exception ignored) {}
            hiddenOutlookWebView = null;
        }
        if (hiddenSlackWebView != null) {
            try {
                ViewGroup p = (ViewGroup) hiddenSlackWebView.getParent();
                if (p != null) p.removeView(hiddenSlackWebView);
                hiddenSlackWebView.destroy();
            } catch (Exception ignored) {}
            hiddenSlackWebView = null;
        }
    }
}
