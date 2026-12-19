package dev.ember.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class EmberAddressTest {
    @Test public void acceptsTheDesktopOriginAndItsSignInRedirect() {
        assertEquals("https://studio.ts.net", EmberAddress.origin(" HTTPS://Studio.TS.NET:443/ ", false));
        assertEquals("https://studio.ts.net:8443", EmberAddress.origin("https://studio.ts.net:8443/remote/login", false));
        assertEquals("https://[fd00::1]:8443", EmberAddress.origin("https://[fd00::1]:8443", false));
    }

    @Test public void refusesCredentialsPathsAndNonWebTargets() {
        for (String value : new String[] {
                "https://user:pass@studio", "https://studio@other", "https://studio:65536",
                "https://studio:0", "https://studio:", "https://studio/remote/login?token=a",
                "https://studio/#something", "https://studio/path", "https://studio\\@other",
                "https://studio/%2f", "https:studio", "//studio", "intent://studio", "file:///data",
                "http://studio:57821", "http://127.0.0.1.example.org", "javascript:alert(1)", ""
        }) assertNull(value, EmberAddress.origin(value, true));
    }

    @Test public void onlyPreviewAllowsTheLocalEmulatorFixture() {
        String loopback = "http://127.0.0.1:57823";
        assertEquals(loopback, EmberAddress.origin(loopback, true));
        assertNull(EmberAddress.origin(loopback, false));
    }
}
