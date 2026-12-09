package pk.lums.hub;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.File;
import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {
    private static final String PREFS_UI = "lums_hub_ui_theme";
    private static WeakReference<MainActivity> activeInstanceRef = new WeakReference<>(null);
    private static volatile File pendingApkFile = null;
    private volatile boolean inForeground = false;
    private Boolean lastImeOpen = null;

    @Nullable
    public static MainActivity getActiveInstance() {
        return activeInstanceRef.get();
    }

    public boolean isInForeground() {
        return inForeground;
    }

    public static void installOrRequestApk(Activity activity, File apkFile) {
        if (activity == null || apkFile == null || !apkFile.exists()) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
                pendingApkFile = apkFile;
                Intent permIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())
                );
                activity.startActivity(permIntent);
                return;
            }
            launchApkViewer(activity, apkFile);
        } catch (Throwable ignored) {}
    }

    private static void launchApkViewer(Activity activity, File apkFile) {
        try {
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apkFile);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Throwable ignored) {}
    }

    /**
     * Paints the top status-bar inset area with `topColor` (--bg) and the bottom navigation-bar
     * inset area with `bottomColor` (--panel), plus sets Window bar colors & icon contrast.
     * Works seamlessly across Android 8..15+ (both 3-button and gesture navigation, zero white bars).
     */
    public static void applyThemeBars(Activity activity, String topHex, String bottomHex, boolean isDark, boolean persist) {
        if (activity == null) return;
        int topColor;
        int bottomColor;
        try {
            topColor = Color.parseColor(topHex);
        } catch (Exception e) {
            topColor = isDark ? Color.parseColor("#0a0a0c") : Color.parseColor("#fafafa");
        }
        try {
            bottomColor = Color.parseColor(bottomHex);
        } catch (Exception e) {
            bottomColor = isDark ? Color.parseColor("#131418") : Color.parseColor("#ffffff");
        }

        if (persist) {
            SharedPreferences sp = activity.getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE);
            sp.edit()
                .putString("topHex", topHex)
                .putString("bottomHex", bottomHex)
                .putBoolean("isDark", isDark)
                .putBoolean("hasSaved", true)
                .apply();
        }

        final int fTop = topColor;
        final int fBottom = bottomColor;
        Window window = activity.getWindow();
        View decor = window.getDecorView();

        window.setStatusBarColor(fTop);
        window.setNavigationBarColor(fBottom);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.setNavigationBarDividerColor(fBottom);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }

        WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, decor);
        controller.setAppearanceLightStatusBars(!isDark);
        controller.setAppearanceLightNavigationBars(!isDark);

        // Two-band background on DecorView so even on Android 15+ (where status/nav bars are forced transparent),
        // the top status-bar padding shows exact --bg and the bottom nav-bar padding shows exact --panel!
        decor.setBackground(new Drawable() {
            private final Paint paint = new Paint();

            @Override
            public void draw(@NonNull Canvas canvas) {
                int w = getBounds().width();
                int h = getBounds().height();
                int mid = h / 2;
                paint.setColor(fTop);
                canvas.drawRect(0, 0, w, mid, paint);
                paint.setColor(fBottom);
                canvas.drawRect(0, mid, w, h, paint);
            }

            @Override
            public void setAlpha(int alpha) {}

            @Override
            public void setColorFilter(@Nullable ColorFilter colorFilter) {}

            @Override
            @SuppressWarnings("deprecation")
            public int getOpacity() {
                return PixelFormat.OPAQUE;
            }
        });

        View content = activity.findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(fTop);
        }
        if (activity instanceof BridgeActivity) {
            BridgeActivity ba = (BridgeActivity) activity;
            if (ba.getBridge() != null && ba.getBridge().getWebView() != null) {
                ba.getBridge().getWebView().setBackgroundColor(fTop);
            }
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        activeInstanceRef = new WeakReference<>(this);
        registerPlugin(WebSessionPlugin.class);
        super.onCreate(savedInstanceState);

        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);

        // Restore saved theme colors immediately on frame 0 so there is zero white flash on cold start
        SharedPreferences sp = getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE);
        boolean sysNight =
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        boolean initDark = sp.getBoolean("hasSaved", false) ? sp.getBoolean("isDark", sysNight) : sysNight;
        String initTop = sp.getString("topHex", initDark ? "#0a0a0c" : "#fafafa");
        String initBottom = sp.getString("bottomHex", initDark ? "#131418" : "#ffffff");
        applyThemeBars(this, initTop, initBottom, initDark, false);

        View decor = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
            Insets sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets imeBars = insets.getInsets(WindowInsetsCompat.Type.ime());
            boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime()) && imeBars.bottom > sysBars.bottom;
            int bottom = imeVisible ? Math.max(sysBars.bottom, imeBars.bottom) : sysBars.bottom;

            v.setPadding(sysBars.left, sysBars.top, sysBars.right, bottom);

            // Notify React WebView whenever the software keyboard opens OR closes (e.g. Back/Down chevron)
            // so the bottom navigation bar immediately restores even when the <input> keeps DOM focus!
            if (lastImeOpen == null || lastImeOpen != imeVisible) {
                lastImeOpen = imeVisible;
                final boolean openFlag = imeVisible;
                v.post(() -> {
                    if (getBridge() != null && getBridge().getWebView() != null) {
                        WebView wv = getBridge().getWebView();
                        wv.evaluateJavascript(
                            "window.__lumsImeOpen = " + openFlag + ";" +
                            "window.dispatchEvent(new CustomEvent('lumshub:ime', { detail: { open: " + openFlag + " } }));",
                            null
                        );
                    }
                });
            }

            // Clear systemBars & IME insets downstream so neither CoordinatorLayout nor Chromium 139+ shrinks a second time
            return new WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setVisible(WindowInsetsCompat.Type.ime(), false)
                .build();
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        inForeground = true;
        activeInstanceRef = new WeakReference<>(this);
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView wv = getBridge().getWebView();
                wv.onResume();
                wv.resumeTimers();
                wv.evaluateJavascript("window.dispatchEvent(new Event('lumshub:resume'));", null);
            }
            File pending = pendingApkFile;
            if (pending != null && pending.exists()) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                    pendingApkFile = null;
                    launchApkViewer(this, pending);
                }
            }
            SharedPreferences bgSp = getSharedPreferences(HubBackgroundSyncService.PREFS_NAME, Context.MODE_PRIVATE);
            boolean enabled = bgSp.getBoolean("enabled", false);
            String u = bgSp.getString("lmsUser", "");
            String p = bgSp.getString("lmsPass", "");
            if (enabled && u != null && !u.isEmpty() && p != null && !p.isEmpty()) {
                HubKeepAliveService.startOrStop(getApplicationContext(), true);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onPause() {
        inForeground = false;
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (activeInstanceRef.get() == this) {
            activeInstanceRef = new WeakReference<>(null);
        }
        super.onDestroy();
    }
}
