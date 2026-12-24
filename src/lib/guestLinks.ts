export type GuestLinkKind = 'private-web' | 'local-image' | 'local-doc' | 'local-file' | 'public-web';

export type GuestLinkAction =
  | 'screenshot'
  | 'screenshot-responsive'
  | 'summarize'
  | 'show-image'
  | 'show-file';

export type ClassifiedGuestLink = {
  kind: GuestLinkKind;
  target: string;
  href?: string;
};

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const DOC_EXT_RE = /\.(?:md|markdown|mdx|html|htm)$/i;
const LOCAL_PATH_RE =
  /^(?:file:\/\/|~\/|\/(?:Users|home|Volumes|tmp|var|opt|etc|Applications|private|workspace|root|srv|mnt)\/)/;

const isPrivateIpv4 = (host: string): boolean => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  // Tailscale & CGNAT range: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // Link-local 169.254.0.0/16
  if (a === 169 && b === 254) return true;
  return false;
};

const isPrivateHostname = (rawHost: string): boolean => {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  if (host.startsWith('fd7a:115c:a1e0:') || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }
  if (host.endsWith('.ts.net') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    return true;
  }
  if (isPrivateIpv4(host)) return true;
  // Single-label hostnames (e.g. Tailscale MagicDNS like `http://heliograph:8190`) have no dot
  if (!host.includes('.')) return true;
  return false;
};

/**
 * Classify a link or path rendered in a shared guest transcript so private/Tailscale/localhost
 * URLs and local host file paths get inline "Request screenshot" / "Ask to show" actions
 * instead of dead clicks.
 */
export const classifyGuestLink = (raw: string): ClassifiedGuestLink => {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'public-web', target: trimmed };

  if (LOCAL_PATH_RE.test(trimmed)) {
    const cleanPath = trimmed.replace(/^file:\/\//i, '');
    const pathWithoutQuery = cleanPath.split(/[?#]/)[0] ?? cleanPath;
    if (IMAGE_EXT_RE.test(pathWithoutQuery)) {
      return { kind: 'local-image', target: trimmed };
    }
    if (DOC_EXT_RE.test(pathWithoutQuery)) {
      return { kind: 'local-doc', target: trimmed };
    }
    return { kind: 'local-file', target: trimmed };
  }

  // Handle scheme-less localhost/LAN/IP:port links like `localhost:3000` or `127.0.0.1:8080/app`
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^www\./i.test(trimmed) || /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\d{1,3}(?:\.\d{1,3}){3}):\d+/i.test(trimmed)
      ? `http://${trimmed}`
      : null;

  if (withScheme) {
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (isPrivateHostname(parsed.hostname)) {
          return { kind: 'private-web', target: trimmed, href: parsed.toString() };
        }
        return { kind: 'public-web', target: trimmed, href: parsed.toString() };
      }
    } catch {
      // fall through
    }
  }

  return { kind: 'public-web', target: trimmed };
};

export const buildPrivateLinkPrompt = (target: string, action: GuestLinkAction): string => {
  const quoted = target.trim();
  switch (action) {
    case 'screenshot':
      return `Could you take a screenshot of ${quoted} and share it inline?`;
    case 'screenshot-responsive':
      return `Could you take desktop and mobile screenshots of ${quoted} and share them inline?`;
    case 'summarize':
      return `Could you inspect ${quoted} and summarize what is on the page, including any console or network errors?`;
    case 'show-image':
      return `Could you show ${quoted} inline using the view tool?`;
    case 'show-file':
      return `Could you share the relevant excerpt from ${quoted}?`;
  }
};

/**
 * Append a pre-filled prompt into the guest composer without overwriting an existing draft.
 */
export const appendPrefillPrompt = (existingDraft: string, addition: string): string => {
  const next = addition.trim();
  if (!next) return existingDraft;
  const trimmedDraft = existingDraft.trim();
  if (!trimmedDraft) return next;
  if (trimmedDraft.includes(next)) return existingDraft;
  return `${existingDraft.replace(/\s+$/, '')}\n\n${next}`;
};
