package dev.ember.app;

import java.net.URI;
import java.util.Locale;

final class EmberAddress {
    private EmberAddress() {}

    // Mirror the desktop proxy's origin contract. Never persist a pasted token or password.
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
            if (!secure && !(preview && "http".equalsIgnoreCase(uri.getScheme()) && host.equals("127.0.0.1"))) {
                return null;
            }
            int port = uri.getPort();
            String suffix = port == -1 || port == (secure ? 443 : 80) ? "" : ":" + port;
            return (secure ? "https://" : "http://") + host.toLowerCase(Locale.ROOT) + suffix;
        } catch (IllegalArgumentException | java.net.URISyntaxException invalid) {
            return null;
        }
    }
}
