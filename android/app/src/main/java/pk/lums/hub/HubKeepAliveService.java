package pk.lums.hub;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.core.app.NotificationCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Persistent, crash-safe Foreground Data-Sync Service driven by hardware-clock
 * AlarmManager (ELAPSED_REALTIME_WAKEUP + setAndAllowWhileIdle) so background sync
 * actually fires on schedule even when the phone screen is locked and CPU is in Doze!
 */
public class HubKeepAliveService extends Service {
    public static final int NOTIF_ID = 7105;
    private static final int ALARM_REQ_CODE = 7108;
    public static final String CHANNEL_BG_ID = "lums_hub_bg_status";
    public static final String ACTION_SYNC_NOW = "pk.lums.hub.ACTION_BG_SYNC_NOW";
    public static final String ACTION_ALARM_TICK = "pk.lums.hub.ACTION_BG_ALARM_TICK";
    public static final String ACTION_STOP = "pk.lums.hub.ACTION_BG_STOP";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean running = false;
    private volatile long lastCheckAtElapsed = 0L;
    private String lastSyncLabel = "Starting…";

    // Fallback in-memory timer while screen is on; AlarmManager handles deep sleep / screen-off wakeups
    private final Runnable screenOnFallbackTick = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            long minGapMs = Math.max(4, currentIntervalMinutes() - 1) * 60_000L;
            if (SystemClock.elapsedRealtime() - lastCheckAtElapsed >= minGapMs) {
                triggerCheckAsync();
            }
            scheduleNextWakeup();
        }
    };

    public static void startOrStop(Context ctx, boolean shouldRun) {
        if (ctx == null) return;
        try {
            Context appCtx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
            Intent intent = new Intent(appCtx, HubKeepAliveService.class);
            if (shouldRun) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    appCtx.startForegroundService(intent);
                } else {
                    appCtx.startService(intent);
                }
            } else {
                cancelWakeAlarm(appCtx);
                appCtx.stopService(intent);
            }
        } catch (Throwable ignored) {
            // Android 12+ may block starting foreground service from background; JobScheduler & onResume cover it
        }
    }

    private static PendingIntent buildAlarmPendingIntent(Context ctx) {
        int immFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        Intent tickIntent = new Intent(ctx, HubKeepAliveService.class);
        tickIntent.setAction(ACTION_ALARM_TICK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return PendingIntent.getForegroundService(
                ctx,
                ALARM_REQ_CODE,
                tickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | immFlag
            );
        }
        return PendingIntent.getService(
            ctx,
            ALARM_REQ_CODE,
            tickIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | immFlag
        );
    }

    private static void cancelWakeAlarm(Context ctx) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.cancel(buildAlarmPendingIntent(ctx));
            }
        } catch (Throwable ignored) {}
    }

    private void ensureStatusChannel() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_BG_ID,
                    "LUMS Hub Background Sync",
                    NotificationManager.IMPORTANCE_LOW
                );
                ch.setDescription("Keeps LUMS Hub auto-syncing deadlines, grades, and announcements in the background");
                ch.setShowBadge(false);
                ch.enableVibration(false);
                ch.setSound(null, null);
                nm.createNotificationChannel(ch);
            }
        } catch (Throwable ignored) {}
    }

    private Notification buildStatusNotification(String subtitle) {
        ensureStatusChannel();
        int immFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            this,
            7106,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | immFlag
        );

        Intent syncIntent = new Intent(this, HubKeepAliveService.class);
        syncIntent.setAction(ACTION_SYNC_NOW);
        PendingIntent syncPi = PendingIntent.getService(
            this,
            7107,
            syncIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | immFlag
        );

        return new NotificationCompat.Builder(this, CHANNEL_BG_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle("LUMS Hub · Background sync active")
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openPi)
            .addAction(0, "Sync now", syncPi)
            .build();
    }

    private void updateNotificationText(String subtitle) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && running) {
                nm.notify(NOTIF_ID, buildStatusNotification(subtitle));
            }
        } catch (Throwable ignored) {}
    }

    private int currentIntervalMinutes() {
        try {
            SharedPreferences sp = getSharedPreferences(HubBackgroundSyncService.PREFS_NAME, Context.MODE_PRIVATE);
            return Math.max(5, sp.getInt("intervalMin", 15));
        } catch (Throwable ignored) {
            return 15;
        }
    }

    private boolean isStillEnabledWithCreds() {
        try {
            SharedPreferences sp = getSharedPreferences(HubBackgroundSyncService.PREFS_NAME, Context.MODE_PRIVATE);
            if (!sp.getBoolean("enabled", false)) return false;
            String u = sp.getString("lmsUser", "");
            String p = sp.getString("lmsPass", "");
            return u != null && !u.isEmpty() && p != null && !p.isEmpty();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void scheduleNextWakeup() {
        mainHandler.removeCallbacks(screenOnFallbackTick);
        if (!running) return;
        long delayMs = currentIntervalMinutes() * 60_000L;
        mainHandler.postDelayed(screenOnFallbackTick, delayMs);

        // Hardware RTC wakeup alarm so Doze / screen-off CPU sleep NEVER freezes background sync!
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                long triggerAt = SystemClock.elapsedRealtime() + delayMs;
                PendingIntent pi = buildAlarmPendingIntent(getApplicationContext());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi);
                } else {
                    am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi);
                }
            }
        } catch (Throwable ignored) {}
    }

    private void triggerCheckAsync() {
        lastCheckAtElapsed = SystemClock.elapsedRealtime();
        worker.execute(() -> {
            PowerManager.WakeLock wl = null;
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lumshub:bgsync");
                    wl.setReferenceCounted(false);
                    wl.acquire(45_000L);
                }
                // 1) Pure-Java lightweight LMS check + notifications + UTC snapshot file (works even if UI activity was swiped away)
                boolean ok = HubBackgroundSyncService.performCheckNow(getApplicationContext());
                int mins = currentIntervalMinutes();
                String timeStr = new SimpleDateFormat("h:mm a", Locale.US).format(new Date());
                if (ok) {
                    lastSyncLabel = "Synced " + timeStr + " · Every " + mins + "m";
                } else {
                    lastSyncLabel = "Checked " + timeStr + " · Every " + mins + "m";
                }

                // 2) If MainActivity WebView is alive in memory, hold a dedicated 42s partial WakeLock
                //    and temporarily unfreeze WebView timers so the COMPLETE 5-source sync
                //    (LMS Grades & Files, Piazza, Slack, Outlook, Zambeel) finishes while screen is off!
                final PowerManager.WakeLock webWl;
                if (pm != null) {
                    PowerManager.WakeLock tmpWl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lumshub:bgwebsync");
                    tmpWl.setReferenceCounted(false);
                    tmpWl.acquire(42_000L);
                    webWl = tmpWl;
                } else {
                    webWl = null;
                }
                mainHandler.post(() -> {
                    updateNotificationText(lastSyncLabel);
                    MainActivity act = MainActivity.getActiveInstance();
                    if (act != null && act.getBridge() != null && act.getBridge().getWebView() != null) {
                        try {
                            final WebView wv = act.getBridge().getWebView();
                            wv.onResume();
                            wv.resumeTimers();
                            wv.evaluateJavascript(
                                "if (window.__lumsRunBackgroundFullSync) { window.__lumsRunBackgroundFullSync(); } else { window.dispatchEvent(new Event('lumshub:bgtick')); }",
                                null
                            );
                            // Re-pause WebView timers after 38s if app is still in background so idle battery stays ~0%
                            mainHandler.postDelayed(() -> {
                                try {
                                    MainActivity curAct = MainActivity.getActiveInstance();
                                    if (curAct != null && !curAct.isInForeground() && curAct.getBridge() != null && curAct.getBridge().getWebView() != null) {
                                        curAct.getBridge().getWebView().pauseTimers();
                                    }
                                } catch (Throwable ignored) {
                                } finally {
                                    if (webWl != null) {
                                        try {
                                            if (webWl.isHeld()) webWl.release();
                                        } catch (Throwable ignored) {}
                                    }
                                }
                            }, 38_000L);
                            return;
                        } catch (Throwable ignored) {}
                    }
                    if (webWl != null) {
                        try {
                            if (webWl.isHeld()) webWl.release();
                        } catch (Throwable ignored) {}
                    }
                });
            } catch (Throwable ignored) {
                // Never crash background worker
            } finally {
                if (wl != null) {
                    try {
                        if (wl.isHeld()) wl.release();
                    } catch (Throwable ignored) {}
                }
            }
        });
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            running = false;
            mainHandler.removeCallbacks(screenOnFallbackTick);
            cancelWakeAlarm(getApplicationContext());
            stopSelf();
            return START_NOT_STICKY;
        }

        // MUST call startForeground immediately on entry to satisfy Android 8..15 strict 5s contract
        try {
            int mins = currentIntervalMinutes();
            String sub = running && lastSyncLabel != null ? lastSyncLabel : ("Auto-syncing every " + mins + "m");
            Notification notif = buildStatusNotification(sub);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Throwable startErr) {
            running = false;
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!isStillEnabledWithCreds()) {
            running = false;
            mainHandler.removeCallbacks(screenOnFallbackTick);
            cancelWakeAlarm(getApplicationContext());
            try {
                stopForeground(true);
            } catch (Throwable ignored) {}
            stopSelf();
            return START_NOT_STICKY;
        }

        boolean wasRunning = running;
        running = true;
        if (!wasRunning || ACTION_SYNC_NOW.equals(action) || ACTION_ALARM_TICK.equals(action)) {
            triggerCheckAsync();
        }
        scheduleNextWakeup();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        mainHandler.removeCallbacks(screenOnFallbackTick);
        cancelWakeAlarm(getApplicationContext());
        worker.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
