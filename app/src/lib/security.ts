/* ------------------------------------------------------------------
   CORE SECURITY PRIMITIVES (2026 Security Audit Remediation)
   Pure, framework-free defensive utilities:
   - Cryptographically strong randomness (CSPRNG)
   - Strict internal redirect validation (prevents open redirects)
   - External payment host allowlisting
   - Context-appropriate HTML, SVG & CSS token sanitization
   ------------------------------------------------------------------- */

export const ALLOWED_PAYMENT_HOSTS = [
  "checkout.stripe.com",
  "pay.stripe.com",
  "invoice.stripe.com",
  "www.paypal.com",
  "paypal.com",
  "wipayfinancial.com",
  "tt.wipayfinancial.com",
  "jm.wipayfinancial.com",
  "fygaro.com",
  "www.fygaro.com",
  "firstatlanticcommerce.com",
] as const;

const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlChars(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x0a || code === 0x0d) out += " ";
    else if (code > 0x1f && code !== 0x7f) out += s[i];
  }
  return out;
}

/**
 * Cryptographically secure uniform random float in [0, 1).
 * Replaces insecure Math.random() for tokens, passcodes, and room codes.
 */
export function cryptoRandomFloat(): number {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] / 0x100000000;
}

/**
 * Generates an unbiased random string of length `len` from `alphabet`
 * using rejection sampling over crypto.getRandomValues().
 */
export function cryptoRandomString(len: number, alphabet: string): string {
  if (!alphabet || len <= 0) return "";
  const maxValid = 256 - (256 % alphabet.length);
  let out = "";
  const buf = new Uint8Array(Math.max(len * 2, 16));
  while (out.length < len) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < len; i++) {
      if (buf[i] < maxValid) {
        out += alphabet[buf[i] % alphabet.length];
      }
    }
  }
  return out;
}

/**
 * Ensures post-auth redirects resolve strictly to an internal path on this
 * origin. Blocks protocol-relative (`//`), backslash (`/\`), control-char/tab
 * obfuscation (`/\t/evil.com`), and external schemes (`https:`, `javascript:`).
 */
export function sanitizeInternalRedirect(
  raw: string | null | undefined,
  fallback = "/client"
): string {
  const safeFallback =
    typeof fallback === "string" && fallback.startsWith("/") && !fallback.startsWith("//")
      ? fallback
      : "/client";
  if (typeof raw !== "string") return safeFallback;
  const trimmed = raw.trim();
  if (!trimmed) return safeFallback;
  if (hasControlChars(trimmed)) return safeFallback;
  if (trimmed.includes("\\")) return safeFallback;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return safeFallback;
  if (SCHEME_PREFIX_RE.test(trimmed)) return safeFallback;

  try {
    const parsed = new URL(trimmed, "https://internal.local");
    if (parsed.origin !== "https://internal.local") return safeFallback;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return safeFallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return safeFallback;
  }
}

/**
 * Verifies an external payment session URL uses HTTPS with no embedded
 * credentials and resolves to an approved gateway domain.
 */
export function isSafeExternalPaymentUrl(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_PAYMENT_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

/** Escapes special HTML characters to prevent injection inside HTML contexts. */
export function escapeHtml(raw: unknown): string {
  const s = raw === null || raw === undefined ? "" : String(raw);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Validates an http(s) URL before interpolating it into an email CTA href. */
export function sanitizeHttpUrl(raw: string | null | undefined, fallback = "#"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return fallback;
    }
    return escapeHtml(parsed.toString());
  } catch {
    return fallback;
  }
}

/** Strips CR/LF and control characters from email headers/subjects to prevent header injection. */
export function sanitizeEmailSubject(raw: string): string {
  return stripControlChars(String(raw || "")).replace(/\s+/g, " ").trim().slice(0, 200);
}

const DISALLOWED_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "meta",
  "link",
  "base",
  "audio",
  "video",
]);

const DANGEROUS_URI_RE = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*application\/)/i;

/**
 * Defense-in-depth SVG markup sanitizer for inline editor graphic previews.
 * Uses DOMParser in browsers with a strict regex fallback in non-DOM runtimes.
 */
export function sanitizeSvgMarkup(svg: string): string {
  if (typeof svg !== "string" || !svg.trim()) return "";

  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(svg, "image/svg+xml");
      const root = doc.documentElement;
      if (!root || root.nodeName.toLowerCase() !== "svg") {
        return "";
      }
      const elements = [root, ...Array.from(root.querySelectorAll("*"))];
      for (const el of elements) {
        const tag = el.nodeName.toLowerCase();
        if (DISALLOWED_SVG_TAGS.has(tag)) {
          el.remove();
          continue;
        }
        // Animation elements setting href/xlink:href/on* can weaponize SVGs
        if ((tag === "set" || tag.startsWith("animate")) &&
            /^(?:href|xlink:href|on)/i.test(el.getAttribute("attributeName") || "")) {
          el.remove();
          continue;
        }
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          const val = attr.value || "";
          if (name.startsWith("on")) {
            el.removeAttribute(attr.name);
            continue;
          }
          if (
            (name === "href" || name === "xlink:href" || name === "src" || name === "action") &&
            DANGEROUS_URI_RE.test(val)
          ) {
            el.removeAttribute(attr.name);
            continue;
          }
          if (name === "style" && /(?:javascript:|expression\s*\(|@import|url\s*\(\s*["']?\s*(?:javascript|data:text\/html))/i.test(val)) {
            el.removeAttribute(attr.name);
          }
        }
      }
      return root.outerHTML;
    } catch {
      return "";
    }
  }

  // Non-DOM fallback (e.g. SSR/Node unit tests without jsdom)
  return svg
    .replace(/<\s*(script|foreignObject|iframe|object|embed|applet|meta|link|base)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|foreignObject|iframe|object|embed|applet|meta|link|base)\b[^>]*\/?\s*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi, "");
}

/** Sanitizes identifiers/keys interpolated into dynamic CSS selectors or custom properties. */
export function sanitizeCssToken(raw: string): string {
  return String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "");
}

const SAFE_CSS_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9a-zA-Z.,%\s/-]+\)|var\(--[a-zA-Z0-9_-]+\)|[a-zA-Z]{2,24})$/;

/** Validates a CSS color value before interpolation into a stylesheet block. */
export function sanitizeCssColor(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[;{}<>\\]|url\s*\(/i.test(trimmed)) return null;
  return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : null;
}
