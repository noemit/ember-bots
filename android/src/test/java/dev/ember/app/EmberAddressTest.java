package dev.ember.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.util.HashMap;
import java.util.Map;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.Test;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

public class EmberAddressTest {
    @Test public void acceptsTheDesktopOriginAndItsSignInRedirect() {
        assertEquals("https://studio.ts.net", EmberAddress.origin(" HTTPS://Studio.TS.NET:443/ ", false));
        assertEquals("https://studio.ts.net:8443", EmberAddress.origin("https://studio.ts.net:8443/remote/login", false));
        assertEquals("https://[fd00::1]:8443", EmberAddress.origin("https://[fd00::1]:8443", false));
    }

    @Test public void acceptsDirectTailscaleHttpAndTheLoginRedirectInBothBuilds() {
        for (boolean preview : new boolean[]{false, true}) {
            for (String host : new String[]{"100.64.0.0", "100.84.12.34", "100.127.255.255"}) {
                String origin = "http://" + host + ":57821";
                assertEquals(origin, EmberAddress.origin(origin, preview));
                assertEquals(origin, EmberAddress.origin(" HTTP://" + host + ":57821/remote/login ", preview));
            }
        }
    }

    @Test public void rejectsHttpOutsideTheDirectListenerAndAmbiguousAddresses() {
        for (String value : new String[]{
                "http://100.63.255.255:57821", "http://100.128.0.0:57821", "http://192.168.1.2:57821",
                "http://studio.ts.net:57821", "http://100.64.0.1.example.org:57821", "http://100.64.0.1:3002",
                "http://100.64.0.1", "http://100.064.0.1:57821", "http://100.64.0.256:57821",
                "http://100.64.1:57821", "http://100.64.0.1.:57821", "http://user@100.64.0.1:57821",
                "http://100.64.0.1:57821/remote/login?token=a", "http://100.64.0.1:57821/#password",
                "http://100.64.0.1:57821/remote/settings", "ftp://100.64.0.1:57821"
        }) assertNull(value, EmberAddress.origin(value, true));
    }

    @Test public void cleartextResourcesStayOnTheChosenHttpOrigin() {
        String origin = "http://100.84.12.34:57821";
        assertTrue(EmberAddress.allowsResource(origin, origin + "/remote/events"));
        assertTrue(EmberAddress.allowsResource(origin, "https://example.org/image.png"));
        assertFalse(EmberAddress.allowsResource("https://studio.ts.net", origin + "/"));
        assertFalse(EmberAddress.allowsResource(origin, "http://100.84.12.35:57821/"));
        assertFalse(EmberAddress.allowsResource(origin, "http://100.84.12.34:3002/"));
        assertFalse(EmberAddress.allowsResource(origin, origin + "@example.org/"));
    }

    @Test public void setupGivesAUsableExampleAndExplainsHowToRecover() throws Exception {
        NodeList strings = DocumentBuilderFactory.newInstance().newDocumentBuilder()
                .parse(new File("src/main/res/values/strings.xml")).getElementsByTagName("string");
        Map<String, String> copy = new HashMap<>();
        for (int i = 0; i < strings.getLength(); i++) {
            Element item = (Element) strings.item(i);
            copy.put(item.getAttribute("name"), item.getTextContent());
        }
        String example = copy.get("example");
        assertTrue(example.startsWith("http://"));
        assertEquals(example, EmberAddress.origin(example, false));
        for (String name : new String[]{"instructions", "invalid", "untrusted"}) {
            String message = copy.get(name);
            assertTrue(message.contains("Remote access"));
            assertTrue(message.contains("Tailscale") && message.contains("HTTPS"));
            assertFalse(message.matches(".*(!|undefined|null|exception).*"));
        }
        assertTrue(copy.get("untrusted").contains("Android"));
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
