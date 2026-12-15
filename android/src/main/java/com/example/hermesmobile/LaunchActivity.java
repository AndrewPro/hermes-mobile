package com.example.hermesmobile;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

/** Opens the web app as a Trusted Web Activity. The launcher entry is the `.MainActivity` alias in the manifest. */
public final class LaunchActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private static CustomTabColorSchemeParams bars(int header, int background) {
        return new CustomTabColorSchemeParams.Builder()
            .setToolbarColor(header)
            .setNavigationBarColor(background)
            .setNavigationBarDividerColor(background)
            .build();
    }

    private boolean bound;
    private Uri url;
    private final CustomTabsServiceConnection connection = new CustomTabsServiceConnection() {
        @Override public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
            if (isFinishing() || isDestroyed()) return;
            try {
                CustomTabsSession session = client.newSession(null);
                if (session != null) {
                    new TrustedWebActivityIntentBuilder(url)
                        .setDefaultColorSchemeParams(bars(getColor(R.color.background), getColor(R.color.conversation)))
                        .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_LIGHT, bars(android.graphics.Color.WHITE, android.graphics.Color.WHITE))
                        .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_DARK, bars(getColor(R.color.background), getColor(R.color.conversation)))
                        .build(session).launchTrustedWebActivity(LaunchActivity.this);
                    finish();
                    return;
                }
            } catch (RuntimeException unavailable) {
                // The browser service can disappear between binding and launch.
            }
            openBrowser();
        }
        @Override public void onServiceDisconnected(ComponentName name) { openBrowser(); }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        url = Uri.parse(getString(R.string.launch_url));
        try {
            bound = CustomTabsClient.bindCustomTabsService(this, "com.android.chrome", connection);
        } catch (SecurityException denied) {
            bound = false;
        }
        if (bound) handler.postDelayed(this::openBrowser, 2500);
        else openBrowser();
    }

    private void openBrowser() {
        if (isFinishing() || isDestroyed()) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (android.content.ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, "Enable Chrome or another browser to open Hermes Mobile", Toast.LENGTH_LONG).show();
        }
        finish();
    }

    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (bound) unbindService(connection);
        super.onDestroy();
    }
}
