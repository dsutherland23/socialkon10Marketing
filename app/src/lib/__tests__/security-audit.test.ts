import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  cryptoRandomFloat,
  cryptoRandomString,
  sanitizeInternalRedirect,
  isSafeExternalPaymentUrl,
  escapeHtml,
  sanitizeHttpUrl,
  sanitizeEmailSubject,
  sanitizeSvgMarkup,
  sanitizeCssToken,
  sanitizeCssColor,
} from "../security";
import { generatePaymentLinkId } from "../payment-links";
import { generateApprovalToken } from "../quote-approval";
import { generateOrderReference } from "../order-utils";
import {
  orderConfirmationEmail,
  orderRequestConfirmationEmail,
  adminNewOrderEmail,
  intakeReceivedEmail,
  adminIntakeEmail,
  proposalEmail,
} from "../email";
import { sniffMatches, UPLOAD_RULES } from "../uploads";
import { getConsentPreferences, setConsentPreferences, hasConsent } from "../analytics";

describe("2026 Security Audit & Remediation Suite", () => {
  describe("SEC-007: CSPRNG tokens & PIN helpers", () => {
    it("generates uniform floats in [0, 1) via Web Crypto", () => {
      for (let i = 0; i < 50; i++) {
        const v = cryptoRandomFloat();
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(1);
      }
    });

    it("generates unbiased random strings of requested length & alphabet", () => {
      const token = cryptoRandomString(32, "ABCDEF0123456789");
      expect(token).toMatch(/^[A-F0-9]{32}$/);
    });

    it("uses CSPRNG by default while preserving injectable rand for deterministic tests", () => {
      const detLink = generatePaymentLinkId(() => 0);
      expect(detLink).toBe("pl_" + "A".repeat(24));

      const detQuote = generateApprovalToken(() => 0);
      expect(detQuote).toBe("qt_" + "A".repeat(28));

      const link = generatePaymentLinkId();
      const quote = generateApprovalToken();
      const ref = generateOrderReference(new Date("2026-12-03T12:00:00Z"));
      expect(link).toMatch(/^pl_[A-Za-z0-9]{24}$/);
      expect(quote).toMatch(/^qt_[A-Za-z0-9]{28}$/);
      expect(ref).toMatch(/^SK10-261203-[A-Z0-9]{5}$/);
    });
  });

  describe("SEC-007: Open redirect & payment URL protection", () => {
    it("allows valid relative internal paths and preserves query/hash", () => {
      expect(sanitizeInternalRedirect("/client")).toBe("/client");
      expect(sanitizeInternalRedirect("/admin?tab=Orders#row-1")).toBe("/admin?tab=Orders#row-1");
      expect(sanitizeInternalRedirect("/checkout")).toBe("/checkout");
    });

    it("blocks protocol-relative, backslash, control-char/tab, and external redirects", () => {
      const attacks = [
        "//evil.com/phish",
        "/\\evil.com",
        "/\tevil.com",
        "//evil.com%2f..",
        "https://evil.com/steal",
        "http://evil.com",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "client",
        "",
        null,
        undefined,
      ];
      for (const payload of attacks) {
        expect(sanitizeInternalRedirect(payload, "/client")).toBe("/client");
      }
    });

    it("validates external payment gateway URLs strictly", () => {
      expect(isSafeExternalPaymentUrl("https://checkout.stripe.com/c/pay/cs_live_abc")).toBe(true);
      expect(isSafeExternalPaymentUrl("https://www.paypal.com/checkoutnow?token=XYZ")).toBe(true);
      expect(isSafeExternalPaymentUrl("https://jm.wipayfinancial.com/pay/123")).toBe(true);

      expect(isSafeExternalPaymentUrl("http://checkout.stripe.com/c/pay/cs_live_abc")).toBe(false);
      expect(isSafeExternalPaymentUrl("https://evil-stripe.com/pay")).toBe(false);
      expect(isSafeExternalPaymentUrl("https://user:pass@checkout.stripe.com/pay")).toBe(false);
      expect(isSafeExternalPaymentUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeExternalPaymentUrl(undefined)).toBe(false);
    });
  });

  describe("SEC-004: Transactional HTML email escaping & URL sanitization", () => {
    it("escapes special HTML characters across all transactional email builders", () => {
      const payload = '<img src=x onerror="alert(1)"> & Co';
      const escaped = escapeHtml(payload);
      expect(escaped).toBe("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Co");

      const e1 = orderConfirmationEmail({
        to: "c@example.com",
        name: payload,
        orderId: "<b>ORD-1</b>",
        items: [{ name: "<script>bad()</script>", price: 100 }],
        total: 100,
        portalUrl: "javascript:alert(1)",
      });
      expect(e1.html).not.toContain("<script>bad()");
      expect(e1.html).not.toContain("<img src=x");
      expect(e1.html).not.toContain("javascript:alert(1)");
      expect(e1.html).toContain("&lt;script&gt;bad()&lt;/script&gt;");

      const e2 = orderRequestConfirmationEmail({
        to: "c@example.com",
        name: payload,
        reference: "<svg onload=alert(1)>",
        items: [{ name: "Logo <b>Pack</b>", price: 50 }],
        total: 50,
      });
      expect(e2.html).not.toContain("<svg onload");
      expect(e2.html).toContain("&lt;svg onload=alert(1)&gt;");

      const e3 = adminNewOrderEmail({
        name: payload,
        email: "x\"@evil.com",
        orderId: "ORD-2",
        items: [{ name: "<a href=//evil.com>Click</a>", price: 25 }],
        total: 25,
        checkoutMethod: "order_request",
      });
      expect(e3.html).not.toContain("<a href=//evil.com>");

      const e4 = intakeReceivedEmail({
        to: "c@example.com",
        name: payload,
        packageName: "<script>x</script>",
        intakeId: "INT-1<tag>",
        scopeShift: { direction: "upgrade", summary: "<u>Shift</u>", difference: 150 },
      });
      expect(e4.html).not.toContain("<script>x</script>");
      expect(e4.html).not.toContain("<u>Shift</u>");

      const e5 = adminIntakeEmail({
        business: payload,
        contact: "<i>Bob</i>",
        email: "bob@example.com",
        packageName: "Web",
        websiteType: "<b>Ecom</b>",
        oneTime: 500,
        monthly: 0,
        leadScore: 90,
        leadCategory: "<script>hot</script>",
        intakeId: "INT-2",
        scopeShift: { direction: "upgrade", summary: "<img>", difference: 200 },
      });
      expect(e5.html).not.toContain("<script>hot</script>");
      expect(e5.html).not.toContain("<b>Ecom</b>");

      const e6 = proposalEmail({
        to: "c@example.com",
        name: payload,
        description: "<script>steal()</script>",
        amount: 300,
        orderId: "ORD-3",
        portalUrl: "https://socialkon10.com/client?tab=orders",
      });
      expect(e6.html).not.toContain("<script>steal()");
      expect(e6.html).toContain("https://socialkon10.com/client?tab=orders");
    });

    it("strips newlines in email subjects and rejects non-HTTP links", () => {
      expect(sanitizeEmailSubject("Order\r\nBcc: evil@attacker.com")).toBe("Order Bcc: evil@attacker.com");
      expect(sanitizeHttpUrl("javascript:alert(1)")).toBe("#");
      expect(sanitizeHttpUrl("https://socialkon10.com/client")).toBe("https://socialkon10.com/client");
    });
  });

  describe("SEC-010: Inline SVG & CSS token sanitization", () => {
    it("strips script, foreignObject, event handlers, and javascript: URIs from SVGs", () => {
      const dirty = `<svg viewBox="0 0 24 24" onload="alert(1)"><script>fetch('//evil')</script><foreignObject><div>hi</div></foreignObject><a href="javascript:alert(2)"><path d="M0 0h24v24H0z"/></a></svg>`;
      const clean = sanitizeSvgMarkup(dirty);
      expect(clean.toLowerCase()).not.toContain("<script");
      expect(clean.toLowerCase()).not.toContain("foreignobject");
      expect(clean.toLowerCase()).not.toContain("onload");
      expect(clean.toLowerCase()).not.toContain("javascript:");
      expect(clean).toContain("<path");
    });

    it("sanitizes CSS chart identifiers and rejects CSS breakout payloads", () => {
      expect(sanitizeCssToken("sales_2026-Q1")).toBe("sales_2026-Q1");
      expect(sanitizeCssToken("bad]{}body{color:red")).toBe("badbodycolorred");
      expect(sanitizeCssColor("#22d3ee")).toBe("#22d3ee");
      expect(sanitizeCssColor("hsl(var(--chart-1))")).toBeNull();
      expect(sanitizeCssColor("var(--chart-1)")).toBe("var(--chart-1)");
      expect(sanitizeCssColor("red; background: url(https://evil.com)")).toBeNull();
    });
  });

  describe("SEC-003: Hardened file upload magic-byte sniffing", () => {
    it("requires RIFF+WEBP at offset 8 for .webp so WAV files cannot spoof images", () => {
      const webpRule = UPLOAD_RULES.find((r) => r.ext === ".webp")!;
      // WAV header: "RIFF" + size + "WAVE"
      const fakeWav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
      // Real WebP header: "RIFF" + size + "WEBP"
      const realWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
      expect(sniffMatches(fakeWav, webpRule)).toBe(false);
      expect(sniffMatches(realWebp, webpRule)).toBe(true);
    });

    it("requires ISO-BMFF 'ftyp' box at offset 4 for .mp4", () => {
      const mp4Rule = UPLOAD_RULES.find((r) => r.ext === ".mp4")!;
      const fakeZeroes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00]);
      const realMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
      expect(sniffMatches(fakeZeroes, mp4Rule)).toBe(false);
      expect(sniffMatches(realMp4, mp4Rule)).toBe(true);
    });

    it("rejects SVGs containing script tags or inline event handlers", () => {
      const svgRule = UPLOAD_RULES.find((r) => r.ext === ".svg")!;
      const badBytes = new TextEncoder().encode('<svg onload="alert(1)"><script>x</script></svg>');
      const goodBytes = new TextEncoder().encode('<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
      expect(sniffMatches(badBytes, svgRule)).toBe(false);
      expect(sniffMatches(goodBytes, svgRule)).toBe(true);
    });
  });

  describe("SEC-008: Privacy-by-default opt-in consent", () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    };

    beforeEach(() => {
      store.clear();
      vi.stubGlobal("window", { dispatchEvent: () => true });
      vi.stubGlobal("CustomEvent", class { type: string; detail: unknown; constructor(t: string, init?: { detail?: unknown }) { this.type = t; this.detail = init?.detail; } });
      vi.stubGlobal("localStorage", mockStorage);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("defaults optional tracking categories to false until explicit consent", () => {
      const prefs = getConsentPreferences();
      expect(prefs.necessary).toBe(true);
      expect(prefs.analytics).toBe(false);
      expect(prefs.marketing).toBe(false);
      expect(prefs.advertising).toBe(false);
      expect(hasConsent("analytics")).toBe(false);
      expect(hasConsent("advertising")).toBe(false);

      setConsentPreferences({ analytics: true });
      expect(hasConsent("analytics")).toBe(true);
      expect(hasConsent("advertising")).toBe(false);
    });
  });

  describe("SEC-001/002/003/005: Security rule invariants on disk", () => {
    const appDir = join(__dirname, "../../..");
    const firestoreRules = readFileSync(join(appDir, "firestore.rules"), "utf8");
    const storageRules = readFileSync(join(appDir, "storage.rules"), "utf8");

    it("enforces verifiedEmail() in Firestore isAdmin() and customer ownership paths", () => {
      expect(firestoreRules).toContain("function verifiedEmail()");
      expect(firestoreRules).toContain("request.auth.token.email_verified == true");
      expect(firestoreRules).toMatch(/function isAdmin\(\)\s*\{\s*return verifiedEmail\(\)/);
    });

    it("prevents anonymous list enumeration of customerDesigns and userUploads", () => {
      const designBlock = firestoreRules.slice(
        firestoreRules.indexOf("match /customerDesigns/{id}"),
        firestoreRules.indexOf("match /userUploads/{id}")
      );
      expect(designBlock).toContain("allow get:");
      expect(designBlock).toContain("allow list:");
      const listLine = designBlock.split("\n").find((l) => l.includes("allow list:")) || "";
      expect(listLine).not.toContain("uid == null");
    });

    it("locks designAudit writes to admins and disables public writes in storage fallback", () => {
      expect(firestoreRules).toMatch(/match \/designAudit\/\{id\}[\s\S]*?allow read, create: if isAdmin\(\)/);
      expect(storageRules).not.toContain("svg\\+xml");
      expect(storageRules).not.toContain("application/octet-stream");
      expect(storageRules).toMatch(/match \/\{allPaths=\*\*\}\s*\{\s*allow read: if false;/);
    });
  });
});
