package pk.lums.hub;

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
import android.webkit.WebView;
import androidx.core.app.NotificationCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Persistent, crash-safe Foreground Data-Sync Service so LUMS Hub stays alive and syncing
 * in the background on Android phones (Samsung, Xiaomi, Oppo/Realme, Vivo, Pixel) just like
 * the Windows/macOS System Tray — without Doze throttling or OEM process kills.
 */
public class HubKeepAliveService extends Service {
    public static final int NOTIF_ID = 7105;
    public static final String CHANNEL_BG_ID = "lums_hub_bg_status";
    public static final String ACTION_SYNC_NOW = "pk.lums.hub.ACTION_BG_SYNC_NOW";
    public static final String ACTION_STOP = "pk.lums.hub.ACTION_BG_STOP";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean running = false;
    private String lastSyncLabel = "Starting…";

    private final Runnable periodicTick = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            triggerCheckAsync();
            scheduleNextTick();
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
                appCtx.stopService(intent);
            }
        } catch (Throwable ignored) {
            // Android 12+ may disallow starting a foreground service while already backgrounded;
            // JobScheduler still runs and MainActivity.onResume starts this service next open.
        }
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

    private void scheduleNextTick() {
        mainHandler.removeCallbacks(periodicTick);
        if (!running) return;
        long delayMs = currentIntervalMinutes() * 60_000L;
        mainHandler.postDelayed(periodicTick, delayMs);
    }

    private void triggerCheckAsync() {
        worker.execute(() -> {
            PowerManager.WakeLock wl = null;
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lumshub:bgsync");
                    wl.setReferenceCounted(false);
                    wl.acquire(25_000L);
                }
                boolean ok = HubBackgroundSyncService.performCheckNow(getApplicationContext());
                int mins = currentIntervalMinutes();
                if (ok) {
                    lastSyncLabel = "Last checked " + new SimpleDateFormat("h:mm a", Locale.US).format(new Date())
                        + " · Every " + mins + "m";
                } else {
                    lastSyncLabel = "Waiting for network · Every " + mins + "m";
                }
                mainHandler.post(() -> {
                    updateNotificationText(lastSyncLabel);
                    MainActivity act = MainActivity.getActiveInstance();
                    if (act != null && act.getBridge() != null && act.getBridge().getWebView() != null) {
                        try {
                            WebView wv = act.getBridge().getWebView();
                            wv.evaluateJavascript("window.dispatchEvent(new Event('lumshub:bgtick'));", null);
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
            mainHandler.removeCallbacks(periodicTick);
            stopSelf();
            return START_NOT_STICKY;
        }

        // MUST call startForeground immediately on entry to satisfy Android 8..15 strict 5s contract
        try {
            int mins = currentIntervalMinutes();
            Notification notif = buildStatusNotification("Auto-syncing every " + mins + "m");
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
            mainHandler.removeCallbacks(periodicTick);
            try {
                stopForeground(true);
            } catch (Throwable ignored) {}
            stopSelf();
            return START_NOT_STICKY;
        }

        boolean wasRunning = running;
        running = true;
        if (!wasRunning || ACTION_SYNC_NOW.equals(action)) {
            triggerCheckAsync();
        }
        scheduleNextTick();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        mainHandler.removeCallbacks(periodicTick);
        worker.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
