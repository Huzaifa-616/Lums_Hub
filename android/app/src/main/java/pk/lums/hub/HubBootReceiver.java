package pk.lums.hub;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

public class HubBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        try {
            SharedPreferences sp = context.getSharedPreferences(HubBackgroundSyncService.PREFS_NAME, Context.MODE_PRIVATE);
            if (sp.getBoolean("enabled", false)) {
                HubBackgroundSyncService.updateSchedule(
                    context.getApplicationContext(),
                    true,
                    sp.getInt("intervalMin", 15),
                    sp.getString("lmsUser", ""),
                    sp.getString("lmsPass", ""),
                    sp.getString("notifyHours", "24,3"),
                    false
                );
            }
        } catch (Throwable ignored) {
            // Never crash on boot broadcast
        }
    }
}
