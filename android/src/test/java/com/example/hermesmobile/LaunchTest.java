package com.example.hermesmobile;

import android.content.Intent;
import android.content.ComponentName;
import android.net.Uri;
import android.os.Bundle;
import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsSessionToken;
import org.robolectric.RuntimeEnvironment;
import android.os.Looper;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class LaunchTest {
    public static class Browser extends CustomTabsService {
        protected boolean warmup(long flags) { return true; }
        protected boolean newSession(CustomTabsSessionToken t) { return true; }
        protected boolean mayLaunchUrl(CustomTabsSessionToken t, Uri u, Bundle b, java.util.List<Bundle> l) { return false; }
        protected Bundle extraCommand(String c, Bundle b) { return null; }
        protected boolean updateVisuals(CustomTabsSessionToken t, Bundle b) { return false; }
        protected boolean requestPostMessageChannel(CustomTabsSessionToken t, Uri u) { return false; }
        protected int postMessage(CustomTabsSessionToken t, String m, Bundle b) { return 0; }
        protected boolean validateRelationship(CustomTabsSessionToken t, int r, Uri u, Bundle b) { return false; }
        protected boolean receiveFile(CustomTabsSessionToken t, Uri u, int p, Bundle b) { return false; }
    }

    @Test public void chromeSessionOpensTrustedActivity() {
        Browser browser = Robolectric.setupService(Browser.class);
        Shadows.shadowOf(RuntimeEnvironment.getApplication()).setComponentNameAndServiceForBindService(
            new ComponentName("com.android.chrome", "CustomTabsService"), browser.onBind(new Intent(CustomTabsService.ACTION_CUSTOM_TABS_CONNECTION)));
        Intent next = launch();
        assertEquals("com.android.chrome", next.getPackage());
        assertBars(next, 2, 0xff0c0c0c, 0xff1a1a1a);
        assertBars(next, 1, 0xffffffff, 0xffffffff);
        assertTrue(next.getBooleanExtra("android.support.customtabs.extra.LAUNCH_AS_TRUSTED_WEB_ACTIVITY", false));
    }

    @Test public void launcherOpensHermesWithoutService() {
        assertEquals(Intent.ACTION_VIEW, launch().getAction());
    }

    private void assertBars(Intent intent, int scheme, int header, int expected) {
        androidx.browser.customtabs.CustomTabColorSchemeParams colors =
            androidx.browser.customtabs.CustomTabsIntent.getColorSchemeParams(intent, scheme);
        assertEquals(Integer.valueOf(header), colors.toolbarColor);
        assertEquals(Integer.valueOf(expected), colors.navigationBarColor);
        assertEquals(Integer.valueOf(expected), colors.navigationBarDividerColor);
    }

    private Intent launch() {
        Intent intent = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        LaunchActivity activity = Robolectric.buildActivity(LaunchActivity.class, intent).setup().get();
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(5));
        Intent next = Shadows.shadowOf(activity).getNextStartedActivity();
        assertNotNull("No browser handoff", next);
        assertEquals(activity.getString(R.string.launch_url), next.getDataString());
        assertNull(Shadows.shadowOf(activity).getNextStartedActivity());
        return next;
    }
}
