package dev.ember.app;

import java.net.URI;
import java.util.Locale;

final class EmberAddress {
    private EmberAddress() {}

    // Match the direct listener in electron/remoteServer.ts: 100.64.0.0/10 on port 57821.
    private static boolean directDesktop(String host, int port) {
        if (port != 57821 || !host.startsWith("100.")) return false;
        String[] octets = host.split("\\.", -1);
        if (octets.length != 4) return false;
        for (int i = 1; i < octets.length; i++) {
            int value = Integer.parseInt(octets[i]);
            // WebView can interpret leading zeroes as octal. Accept only canonical decimal.
            if (value < 0 || value > 255 || !Integer.toString(value).equals(octets[i])) return false;
            if (i == 1 && (value < 64 || value > 127)) return false;
        }
        return true;
    }

    // Never persist a pasted token or password.
    static String origin(String input, boolean preview) {
        try {
            URI uri = URI.create(input.trim()).parseServerAuthority();
            String host = uri.getHost();
            if (host == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                    || uri.getRawFragment() != null || host.contains("%")
                    || uri.getRawAuthority().endsWith(":") || uri.getPort() == 0 || uri.getPort() > 65535) {
                return null;
            }
            String path = uri.getRawPath();
            if (!path.isEmpty() && !path.equals("/") && !path.equals("/remote/login")) return null;
            boolean secure = "https".equalsIgnoreCase(uri.getScheme());
            int port = uri.getPort();
            if (!secure) {
                if (!"http".equalsIgnoreCase(uri.getScheme())) return null;
                if (!directDesktop(host, port) && !(preview && host.equals("127.0.0.1"))) return null;
            }
            String suffix = port == -1 || port == (secure ? 443 : 80) ? "" : ":" + port;
            return (secure ? "https://" : "http://") + host.toLowerCase(Locale.ROOT) + suffix;
        } catch (IllegalArgumentException | java.net.URISyntaxException invalid) {
            return null;
        }
    }

    // WebView supplies absolute URLs. The slash ends the authority, including the port.
    static boolean allowsResource(String origin, String url) {
        return !url.regionMatches(true, 0, "http:", 0, 5) || url.startsWith(origin + "/");
    }
}
