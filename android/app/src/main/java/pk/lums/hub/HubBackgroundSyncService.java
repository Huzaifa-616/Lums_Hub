package pk.lums.hub;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationCompat;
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
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Ultra-lightweight native Android JobService (~0% idle battery, <3 MB RAM, zero WebView):
 * Wakes on Android's JobScheduler window when "Background running & auto-sync" is enabled,
 * checks Sakai LMS REST JSON over HttpURLConnection (without mutating global CookieHandler),
 * writes a snapshot file (`bg-lms-sync.json`) for instant UI hydration, and posts OS notifications
 * for upcoming deadlines, deadline extensions/shifts, and new course announcements.
 */
public class HubBackgroundSyncService extends JobService {
    public static final int JOB_ID = 7101;
    public static final int JOB_IMMEDIATE_ID = 7103;
    public static final String PREFS_NAME = "lums_hub_bg_sync";
    public static final String SNAPSHOT_FILE = "bg-lms-sync.json";
    private static final String CHANNEL_ID = "lums_hub_deadlines";
    private static final String LMS_BASE = "https://lms.lums.edu.pk";

    private static final Object CHECK_LOCK = new Object();
    private volatile Thread workerThread = null;

    public static void updateSchedule(
        Context ctx,
        boolean enabled,
        int intervalMin,
        String lmsUser,
        String lmsPass,
        String notifyHoursCsv,
        boolean runSoon
    ) {
        if (ctx == null) return;
        try {
            Context appCtx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
            SharedPreferences sp = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor ed = sp.edit();
            ed.putBoolean("enabled", enabled);
            ed.putInt("intervalMin", Math.max(5, intervalMin));
            if (lmsUser != null && !lmsUser.isEmpty()) ed.putString("lmsUser", lmsUser);
            if (lmsPass != null && !lmsPass.isEmpty()) ed.putString("lmsPass", lmsPass);
            if (notifyHoursCsv != null && !notifyHoursCsv.isEmpty()) ed.putString("notifyHours", notifyHoursCsv);
            ed.apply();

            String savedUser = sp.getString("lmsUser", "");
            String savedPass = sp.getString("lmsPass", "");
            boolean hasCreds = savedUser != null && !savedUser.isEmpty() && savedPass != null && !savedPass.isEmpty();

            ensureNotificationChannel(appCtx);
            HubKeepAliveService.startOrStop(appCtx, enabled && hasCreds);

            JobScheduler scheduler = (JobScheduler) appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler == null) return;

            if (!enabled) {
                try {
                    scheduler.cancel(JOB_ID);
                    scheduler.cancel(JOB_IMMEDIATE_ID);
                } catch (Throwable ignored) {}
                return;
            }

            long periodMs = Math.max(15L, intervalMin) * 60_000L;
            ComponentName comp = new ComponentName(appCtx, HubBackgroundSyncService.class);

            try {
                JobInfo periodic = new JobInfo.Builder(JOB_ID, comp)
                    .setPeriodic(periodMs)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .build();
                scheduler.schedule(periodic);
            } catch (Throwable persistErr) {
                // Fallback on OEM ROMs that restrict setPersisted(true)
                try {
                    JobInfo nonPersisted = new JobInfo.Builder(JOB_ID, comp)
                        .setPeriodic(periodMs)
                        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                        .setPersisted(false)
                        .build();
                    scheduler.schedule(nonPersisted);
                } catch (Throwable ignored) {}
            }

            if (runSoon) {
                try {
                    JobInfo immediate = new JobInfo.Builder(JOB_IMMEDIATE_ID, comp)
                        .setMinimumLatency(4_000L)
                        .setOverrideDeadline(25_000L)
                        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                        .build();
                    scheduler.schedule(immediate);
                } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {
            // Never propagate exceptions to Capacitor plugin thread
        }
    }

    public static void ensureNotificationChannel(Context ctx) {
        if (ctx == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "LUMS Hub Deadlines & Updates",
                    NotificationManager.IMPORTANCE_DEFAULT
                );
                ch.setDescription("Upcoming assignment reminders, deadline extensions, and course announcements");
                nm.createNotificationChannel(ch);
            }
        } catch (Throwable ignored) {}
    }

    public static boolean performCheckNow(Context ctx) {
        if (ctx == null) return false;
        synchronized (CHECK_LOCK) {
            try {
                Context appCtx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
                SharedPreferences sp = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                if (!sp.getBoolean("enabled", false)) return false;
                String user = sp.getString("lmsUser", "");
                String pass = sp.getString("lmsPass", "");
                if (user == null || user.isEmpty() || pass == null || pass.isEmpty()) return false;
                return runLightweightCheck(appCtx, sp, user, pass);
            } catch (Throwable ignored) {
                return false;
            }
        }
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        try {
            final SharedPreferences sp = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (!sp.getBoolean("enabled", false)) {
                return false;
            }
            final String user = sp.getString("lmsUser", "");
            final String pass = sp.getString("lmsPass", "");
            if (user == null || user.isEmpty() || pass == null || pass.isEmpty()) {
                return false;
            }

            workerThread = new Thread(() -> {
                try {
                    performCheckNow(getApplicationContext());
                } catch (Throwable ignored) {
                    // Silent fail on transient network loss; JobScheduler will retry next window
                } finally {
                    try {
                        jobFinished(params, false);
                    } catch (Throwable ignored) {}
                }
            }, "LumsHubBgCheck");
            workerThread.start();
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        Thread t = workerThread;
        if (t != null) t.interrupt();
        return true;
    }

    private static void captureCookies(HttpURLConnection conn, Map<String, String> jar) {
        Map<String, List<String>> hdrs = conn.getHeaderFields();
        if (hdrs == null) return;
        for (Map.Entry<String, List<String>> e : hdrs.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase("Set-Cookie") && e.getValue() != null) {
                for (String raw : e.getValue()) {
                    int semi = raw.indexOf(';');
                    String pair = semi > 0 ? raw.substring(0, semi).trim() : raw.trim();
                    int eq = pair.indexOf('=');
                    if (eq > 0) {
                        jar.put(pair.substring(0, eq).trim(), pair.substring(eq + 1).trim());
                    }
                }
            }
        }
    }

    private static String buildCookieHeader(Map<String, String> jar) {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : jar.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append("=").append(e.getValue());
        }
        return sb.toString();
    }

    private static String getJsonWithJar(String urlStr, Map<String, String> jar) throws Exception {
        String currentUrl = urlStr;
        for (int hop = 0; hop < 4; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(12_000);
            conn.setRequestProperty("Accept", "application/json");
            String ck = buildCookieHeader(jar);
            if (!ck.isEmpty()) conn.setRequestProperty("Cookie", ck);
            int code = conn.getResponseCode();
            captureCookies(conn, jar);
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) return null;
                currentUrl = new URL(new URL(currentUrl), loc).toString();
                continue;
            }
            if (code != 200) {
                conn.disconnect();
                return null;
            }
            StringBuilder sb = new StringBuilder();
            try (InputStream is = conn.getInputStream();
                 BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            conn.disconnect();
            return sb.toString();
        }
        return null;
    }

    private static void postFormWithJar(String urlStr, String formBody, Map<String, String> jar) {
        try {
            String currentUrl = urlStr;
            String method = "POST";
            for (int hop = 0; hop < 4; hop++) {
                HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(10_000);
                conn.setReadTimeout(10_000);
                conn.setRequestMethod(method);
                String ck = buildCookieHeader(jar);
                if (!ck.isEmpty()) conn.setRequestProperty("Cookie", ck);
                if ("POST".equals(method)) {
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(formBody.getBytes(StandardCharsets.UTF_8));
                    }
                }
                int code = conn.getResponseCode();
                captureCookies(conn, jar);
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (code >= 300 && code < 400 && loc != null && !loc.isEmpty()) {
                    currentUrl = new URL(new URL(currentUrl), loc).toString();
                    method = "GET";
                    continue;
                }
                break;
            }
        } catch (Throwable ignored) {}
    }

    private static boolean isSessionAuthenticated(Map<String, String> jar) {
        try {
            String sesRaw = getJsonWithJar(LMS_BASE + "/direct/session/current.json", jar);
            if (sesRaw == null || sesRaw.isEmpty()) return false;
            JSONObject ses = new JSONObject(sesRaw);
            String uid = ses.optString("userEid", ses.optString("userId", ""));
            return uid != null && !uid.isEmpty() && !"anonymous".equalsIgnoreCase(uid);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean runLightweightCheck(Context ctx, SharedPreferences sp, String user, String pass) throws Exception {
        Map<String, String> jar = new HashMap<>();
        String cleanUser = user.contains("@") ? user.substring(0, user.indexOf('@')).trim() : user.trim();

        // 1) Initialize Sakai session cookie via /portal/login, then POST /portal/relogin (with /portal/xlogin fallback)
        try {
            getJsonWithJar(LMS_BASE + "/portal/login", jar);
        } catch (Throwable ignored) {}

        String reloginBody =
            "eid=" + URLEncoder.encode(cleanUser, "UTF-8") +
            "&pw=" + URLEncoder.encode(pass, "UTF-8") +
            "&submit=Log+in";
        postFormWithJar(LMS_BASE + "/portal/relogin", reloginBody, jar);

        if (!isSessionAuthenticated(jar)) {
            String xloginBody =
                "eid=" + URLEncoder.encode(cleanUser, "UTF-8") +
                "&pw=" + URLEncoder.encode(pass, "UTF-8") +
                "&submit=Log+In";
            postFormWithJar(LMS_BASE + "/portal/xlogin", xloginBody, jar);
            if (!isSessionAuthenticated(jar)) {
                return false;
            }
        }

        // 2) Fetch /direct/assignment/my.json (~200ms)
        String assignRaw = getJsonWithJar(LMS_BASE + "/direct/assignment/my.json", jar);
        if (assignRaw == null || assignRaw.isEmpty()) return false;

        JSONObject root = new JSONObject(assignRaw);
        JSONArray list = root.optJSONArray("assignment_collection");
        if (list == null) return false;

        // 3) Also fetch recent announcements (/direct/announcement/user.json?n=25&d=14)
        String annRaw = null;
        try {
            annRaw = getJsonWithJar(LMS_BASE + "/direct/announcement/user.json?n=25&d=14", jar);
        } catch (Throwable ignored) {}

        JSONObject knownDues;
        try {
            knownDues = new JSONObject(sp.getString("knownDuesJson", "{}"));
        } catch (Exception e) {
            knownDues = new JSONObject();
        }
        JSONObject knownAnns;
        try {
            knownAnns = new JSONObject(sp.getString("knownAnnsJson", "{}"));
        } catch (Exception e) {
            knownAnns = new JSONObject();
        }
        JSONObject notifiedKeys;
        try {
            notifiedKeys = new JSONObject(sp.getString("notifiedJson", "{}"));
        } catch (Exception e) {
            notifiedKeys = new JSONObject();
        }

        String hoursCsv = sp.getString("notifyHours", "24,3");
        String[] hParts = (hoursCsv != null ? hoursCsv : "24,3").split(",");
        long now = System.currentTimeMillis();
        SimpleDateFormat fmt = new SimpleDateFormat("EEE d MMM, h:mm a", Locale.US);
        boolean hadPrevSnapshot = knownDues.length() > 0;
        boolean hadPrevAnns = knownAnns.length() > 0;

        for (int i = 0; i < list.length(); i++) {
            JSONObject a = list.optJSONObject(i);
            if (a == null) continue;
            String id = a.optString("id", "");
            String title = a.optString("title", "Assignment").trim();
            JSONObject dueObj = a.optJSONObject("dueTime");
            long dueMs = dueObj != null ? dueObj.optLong("epochSecond", 0L) * 1000L : 0L;
            if (id.isEmpty() || dueMs <= 0L) continue;

            boolean submitted = false;
            JSONArray subs = a.optJSONArray("submissions");
            if (subs != null && subs.length() > 0) {
                JSONObject s0 = subs.optJSONObject(0);
                if (s0 != null && s0.optBoolean("submitted", false) && s0.optLong("dateSubmittedEpochSeconds", 0L) > 0L) {
                    submitted = true;
                }
            }

            // 1) Deadline shift / extension notification (#4)
            long prevDue = knownDues.optLong(id, 0L);
            if (hadPrevSnapshot && prevDue > 0L && Math.abs(dueMs - prevDue) >= 15 * 60_000L) {
                String chgKey = "chg:" + id + ":" + dueMs;
                if (!notifiedKeys.optBoolean(chgKey, false)) {
                    notifiedKeys.put(chgKey, true);
                    boolean extended = dueMs > prevDue;
                    postNotification(
                        ctx,
                        (id + ":chg").hashCode(),
                        extended ? ("Deadline Extended · " + title) : ("Deadline Moved · " + title),
                        "New due time: " + fmt.format(new Date(dueMs))
                    );
                }
            }
            knownDues.put(id, dueMs);

            // 2) Upcoming reminder notifications
            if (!submitted && dueMs > now) {
                long remMs = dueMs - now;
                for (String hp : hParts) {
                    try {
                        int h = Integer.parseInt(hp.trim());
                        if (h > 0 && remMs <= h * 3600_000L) {
                            String rKey = id + ":" + h;
                            if (!notifiedKeys.optBoolean(rKey, false)) {
                                notifiedKeys.put(rKey, true);
                                long hrsLeft = Math.max(1L, Math.round(remMs / 3600_000.0));
                                postNotification(
                                    ctx,
                                    rKey.hashCode(),
                                    title,
                                    "Due in ~" + hrsLeft + "h (" + fmt.format(new Date(dueMs)) + ")"
                                );
                            }
                        }
                    } catch (Exception ignored) {}
                }
            }
        }

        // 3) New Announcement notifications
        JSONArray annCollection = null;
        if (annRaw != null && !annRaw.isEmpty()) {
            try {
                JSONObject annRoot = new JSONObject(annRaw);
                annCollection = annRoot.optJSONArray("announcement_collection");
                if (annCollection != null) {
                    for (int j = 0; j < annCollection.length(); j++) {
                        JSONObject an = annCollection.optJSONObject(j);
                        if (an == null) continue;
                        String aid = an.optString("id", an.optString("announcementId", ""));
                        if (aid.isEmpty()) continue;
                        if (hadPrevAnns && !knownAnns.optBoolean(aid, false) && j < 3) {
                            String aTitle = an.optString("title", "New Announcement").trim();
                            String siteTitle = an.optString("siteTitle", "").trim();
                            postNotification(
                                ctx,
                                ("ann:" + aid).hashCode(),
                                siteTitle.isEmpty() ? aTitle : (siteTitle + " · " + aTitle),
                                "New course announcement posted on LMS"
                            );
                        }
                        knownAnns.put(aid, true);
                    }
                }
            } catch (Throwable ignored) {}
        }

        // 4) Persist snapshot file (with true UTC ISO timestamp!) so UI immediately hydrates background-synced items on open/resume!
        try {
            SimpleDateFormat isoUtc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            isoUtc.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
            JSONObject snap = new JSONObject();
            snap.put("syncedAt", isoUtc.format(new Date()));
            snap.put("assignments", list);
            if (annCollection != null) snap.put("announcements", annCollection);
            File f = new File(ctx.getFilesDir(), SNAPSHOT_FILE);
            Files.write(f.toPath(), snap.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable ignored) {}

        sp.edit()
            .putString("knownDuesJson", knownDues.toString())
            .putString("knownAnnsJson", knownAnns.toString())
            .putString("notifiedJson", notifiedKeys.toString())
            .apply();

        checkGitHubAppUpdateIfDue(ctx, sp);
        return true;
    }

    private static boolean isVersionNewer(String latest, String current) {
        String[] a = latest.replaceFirst("^[vV]", "").split("[.-]");
        String[] b = current.replaceFirst("^[vV]", "").split("[.-]");
        int len = Math.max(Math.max(a.length, b.length), 3);
        for (int i = 0; i < len; i++) {
            int av = 0;
            int bv = 0;
            try { if (i < a.length) av = Integer.parseInt(a[i]); } catch (Exception ignored) {}
            try { if (i < b.length) bv = Integer.parseInt(b[i]); } catch (Exception ignored) {}
            if (av > bv) return true;
            if (av < bv) return false;
        }
        return false;
    }

    private static void checkGitHubAppUpdateIfDue(Context ctx, SharedPreferences sp) {
        try {
            long now = System.currentTimeMillis();
            long lastCheck = sp.getLong("lastAppUpdateCheckMs", 0L);
            if (now - lastCheck < 6 * 3600_000L) return;
            sp.edit().putLong("lastAppUpdateCheckMs", now).apply();

            HttpURLConnection conn = (HttpURLConnection) new URL(
                "https://api.github.com/repos/Huzaifa-616/Lums_Hub/releases/latest"
            ).openConnection();
            conn.setConnectTimeout(8_000);
            conn.setReadTimeout(8_000);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "LUMS-Hub-Android");
            if (conn.getResponseCode() != 200) {
                conn.disconnect();
                return;
            }
            StringBuilder sb = new StringBuilder();
            try (InputStream is = conn.getInputStream();
                 BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            conn.disconnect();

            JSONObject rel = new JSONObject(sb.toString());
            String tag = rel.optString("tag_name", "").replaceFirst("^[vV]", "").trim();
            if (tag.isEmpty()) return;

            String curVer = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
            if (curVer != null && isVersionNewer(tag, curVer)) {
                String notifiedVer = sp.getString("lastNotifiedAppUpdate", "");
                if (!tag.equals(notifiedVer)) {
                    sp.edit().putString("lastNotifiedAppUpdate", tag).apply();
                    postNotification(
                        ctx,
                        7199,
                        "Update Available · LUMS Hub v" + tag,
                        "Open LUMS Hub and tap Update — all your courses & accounts stay saved."
                    );
                }
            }
        } catch (Throwable ignored) {}
    }

    private static void postNotification(Context ctx, int notifId, String title, String body) {
        try {
            ensureNotificationChannel(ctx);
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent intent = new Intent(ctx, MainActivity.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent pi = PendingIntent.getActivity(ctx, notifId, intent, flags);

            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(pi)
                .setAutoCancel(true);

            nm.notify(notifId, b.build());
        } catch (Throwable ignored) {}
    }
}
