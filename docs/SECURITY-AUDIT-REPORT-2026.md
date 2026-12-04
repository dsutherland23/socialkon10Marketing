# Comprehensive Website Security Audit & Vulnerability Remediation Report (2026)

**Application:** Socialkon10 Marketing Studio Platform (`React 19 + Vite 7 + Firebase Auth/Firestore/Storage + WebRTC + Vercel/Firebase Hosting`)  
**Standards Applied:** OWASP Top 10:2025 · OWASP ASVS 5.0 (Level 2 targeted controls) · OWASP API Security Top 10 (2023) · PCI DSS 4.0.1 (scope-minimized checkout architecture) · GDPR / Privacy-by-Default  
**Audit Date:** December 3, 2026  

---

## 1. Executive Summary

### Overall Assessment
A full-stack security audit was conducted across the application codebase, Firebase Firestore & Cloud Storage rules, environment handling, authentication & session lifecycle, file upload pipelines, email templates, WebRTC/TURN configuration, dependency lockfile (`npm audit`), client-side consent/privacy behavior, and production hosting/build configs.

Before remediation, the application carried **three Critical** authorization and multi-customer isolation gaps (unverified-email admin and customer email-matching rules, anonymous `list` enumeration on guest designs/uploads, and unauthenticated public writes/SVG XSS in Cloud Storage), alongside **six High/Medium** issues (HTML email injection, unbounded anonymous Firestore writes, open redirects, weak `Math.random()` tokens, opt-out analytics tracking + pre-consent IP geo lookups, missing CSP headers, and vulnerable npm packages).

Following four controlled remediation phases, **all exploitable client, rule, configuration, upload, email, and dependency issues resolvable in code were remediated and verified** without breaking existing application features, and live production deployments/secret rotations were deliberately left for explicit owner execution per change-control policy.

| Metric | Value |
| :--- | :--- |
| **Initial Security Health Score** | **46 / 100** (High Risk) |
| **Post-Remediation Security Health Score** | **85 / 100** (Hardened in Code — Pending Live Console Actions) |
| **Total Vulnerabilities / Gaps Identified** | **11** (`3 Critical`, `5 High`, `2 Medium`, `1 Architectural/Info`) |
| **Resolved / Hardened in Code & Config** | **10** (Rules ready locally; client/hosting controls active in build) |
| **Unresolved / Owner Console Actions Remaining** | **1** architectural item + **5** mandatory owner operations (rules deploy, TURN secret rotation, Firebase App Check & Admin MFA, PITR backups & budget caps, future payment Cloud Functions) |
| **Production Readiness Verdict** | **Ready for safe operation in `ORDER_REQUEST` mode once updated rules are deployed via `npm run rules:deploy` and `VITE_TURN_CREDENTIAL` is rotated.** Do **not** enable `ONLINE_PAYMENT` or `HYBRID` modes without deploying server-side pricing/webhook Cloud Functions. |

### Remaining Architectural & Operational Constraints
Because the application currently operates as a client-rendered Vite SPA backed directly by Firebase client SDKs (no Cloud Functions directory deployed in this repository):
- True **server-side rate limiting / WAF blocking**, **Firebase App Check enforcement**, **authoritative server-side checkout pricing/webhooks**, **short-lived server-minted TURN tokens**, and **automated Firestore PITR backups** cannot be satisfied in frontend JS alone and require Firebase/Cloudflare/Vercel console configuration or a future Firebase Cloud Functions backend.

---

## 2. Vulnerability Register

| ID | Title | Severity | CVSS v4.0 | Primary OWASP / Standard | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **SEC-001** | Unverified Email Bypass on Admin & Email-Based Ownership Claims | **Critical** | **9.1** | OWASP A01:2025 / A07:2025 | **Fixed in Code & Local Rules** *(Deploy Pending)* |
| **SEC-002** | Anonymous Enumeration (`list`) & Tampering on Guest Designs, Uploads & Intakes | **Critical** | **8.7** | OWASP A01:2025 / API1:2023 (BOLA) | **Fixed in Code & Local Rules** *(Deploy Pending)* |
| **SEC-003** | Cloud Storage Unrestricted Writes, Stored SVG XSS & Public Bucket Fallback | **Critical** | **8.6** | OWASP A01:2025 / A05:2025 | **Fixed in Code & Local Rules** *(Deploy Pending)* |
| **SEC-004** | Stored HTML / Phishing Injection in Transactional Email Builders | **High** | **7.4** | OWASP A05:2025 (Injection) | **Resolved & Verified** |
| **SEC-005** | Unbounded Anonymous Firestore Writes & Unauthenticated Audit Log Poisoning | **High** | **7.1** | OWASP API4:2023 / A08:2025 | **Fixed in Local Rules** *(Deploy Pending)* |
| **SEC-006** | Known Vulnerable Direct & Transitive Dependencies (`react-router`, `dompurify`, `ws`) | **High** | **7.5** | OWASP A03:2025 (Supply Chain) | **Patched via `npm audit fix`** *(6 breaking/Node-only advisories remain)* |
| **SEC-007** | Open Redirect in `/auth`, Unvalidated Payment Redirect & Weak PRNG Tokens | **High** | **7.1** | OWASP A01:2025 / A04:2025 | **Resolved & Verified** |
| **SEC-008** | Privacy Violation: Pre-Consent Analytics Writes, GA4/Pixel & External IP Leakage | **High** | **7.0** | Privacy / GDPR / ASVS V14 | **Resolved & Verified** |
| **SEC-009** | Missing Content-Security-Policy (CSP), Header Drift & Production Debug AST Attributes | **Medium** | **5.4** | OWASP A02:2025 (Misconfiguration) | **Resolved & Verified** |
| **SEC-010** | Client-Bundled Static `VITE_TURN_CREDENTIAL`, Unsanitized SVG/CSS Sinks & Partial Logout | **Medium** | **5.8** | OWASP A04:2025 / A05:2025 | **Code Hardened** *(Rotation Pending)* |
| **SEC-011** | Client-Only Architecture (No Cloud Functions for Rate Limiting, App Check or Payment Webhooks) | **Info / Arch** | **N/A** | OWASP ASVS L2 / PCI DSS 4.0.1 | **Tracked Architectural Control** |

### Detailed Vulnerability Breakdown

#### `SEC-001` — Unverified Email Bypass on Admin & Email-Based Ownership Claims
- **Severity & Score:** Critical (CVSS v4.0: `9.1`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:L/SC:N/SI:N/SA:N`) · **OWASP:** A01:2025 Broken Access Control, A07:2025 Authentication Failures.
- **Affected Files:** `app/firestore.rules`, `app/storage.rules`, `app/src/lib/auth.tsx`, `app/src/pages/Auth.tsx`, `app/src/pages/Admin.tsx`, `app/src/lib/backend.ts`, `app/src/lib/editor-store.ts`, `app/src/lib/intake.ts`.
- **Root Cause & Impact:** `isAdmin()` in Firestore Rules, Storage Rules, and client `AuthProvider` trusted `request.auth.token.email` without verifying `email_verified == true`. Similarly, email-based ownership checks and account claiming (`claimOrders`, `claimCustomerDesigns`, `claimIntakes`, `/orders`, `/orders/messages`, `/intakes`, `/call_history`, `ownsOrder()`) accepted unverified accounts, enabling an attacker to register with a victim's (or unprovisioned admin's) email address and gain immediate unauthorized access.
- **Fix Implemented:** Added `verifiedEmail()` in `app/firestore.rules` and `app/storage.rules` requiring `request.auth.token.email_verified == true`, enforced it across `isAdmin()` and every email-matching ownership/claim rule (including requiring `resource.data.uid == null || resource.data.uid == request.auth.uid` on order claims), updated `isAdmin` and `errMsg`/`resetPassword` enumeration handling in `auth.tsx`, required `emailVerified` in `Auth.tsx`, `claimOrders()`, `listMyOrders()`, `claimCustomerDesigns()`, and `claimIntakes()`, and added a clear verification prompt in `Admin.tsx`.
- **Verification:** `firebase_validate_security_rules` (`OK: No errors detected.`), static rule assertions in `app/src/lib/__tests__/security-audit.test.ts`, TypeScript + production build pass.

#### `SEC-002` — Anonymous Enumeration (`list`) & Tampering on Guest Designs, Uploads & Intakes
- **Severity & Score:** Critical (CVSS v4.0: `8.7`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:L/VA:L/SC:N/SI:N/SA:N`) · **OWASP:** A01:2025, API1:2023 Broken Object Level Authorization.
- **Affected Files:** `app/firestore.rules`, `app/src/lib/editor-store.ts`, `app/scripts/rules-check.mjs`.
- **Root Cause & Impact:** `/customerDesigns/{id}` and `/userUploads/{id}` allowed `allow read, update, delete` when `resource.data.uid == null`, enabling any anonymous client to run a `list` query (`where("uid", "==", null)`) to dump all guest designs, customer emails, order links, and upload paths, or delete/overwrite them. `/intakes/{intakeId}` also allowed `update` for `uid == null` even after a legal brief/contract was `"submitted"`.
- **Fix Implemented:** Split `allow read` into `allow get` vs `allow list` in `app/firestore.rules` so anonymous `list` queries on `customerDesigns` and `userUploads` are rejected; restricted `delete` to `isAdmin()` or authenticated owner `uid`; locked submitted guest `intakes` (`status == 'submitted'`) against anonymous overwrites; refactored `getCustomerDesignById()` and `findDesignForOrder()` in `editor-store.ts` to use targeted `getDoc` / scoped queries instead of scanning all documents; added `intakes`, `customerDesigns`, `userUploads`, `downloadRecords`, `designAudit`, `docAccess`, and `paymentLinks` to `PROTECTED_LIST` in `rules-check.mjs`.
- **Verification:** `firebase_validate_security_rules` (`OK`) + rule invariant test asserting `allow list` never permits `uid == null` on `customerDesigns`.

#### `SEC-003` — Cloud Storage Unrestricted Writes, Stored SVG XSS & Public Bucket Fallback
- **Severity & Score:** Critical (CVSS v4.0: `8.6`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:H/VA:L/SC:H/SI:N/SA:N`) · **OWASP:** A01:2025, A05:2025.
- **Affected Files:** `app/storage.rules`, `app/src/lib/backend.ts`, `app/src/lib/uploads.ts`.
- **Root Cause & Impact:** `app/storage.rules` previously allowed `image/svg+xml` and `application/octet-stream` in `safeUpload()`, granted unauthenticated write access up to 25 MB with zero `contentType` checks on `/template-canvas/`, `/template-previews/`, `/userUploads/`, and `/customerDesigns/`, and had `allow read: if true` on the fallback `/{allPaths=**}` rule. `uploadChatAttachment()` also bypassed `validateUploadFile()` and tagged `.svg` attachments as inline images.
- **Fix Implemented:** Removed `image/svg+xml` and `application/octet-stream` from `safeUpload()`, introduced `safeImageUpload()` and `safeJsonUpload()`, locked `/portfolio/` and `/template-previews/` writes strictly to `isAdmin()`, restricted `/template-canvas/` to admins or JSON-only payloads under 10 MB, required sign-in/admin for `/userUploads/` and `/customerDesigns/` reads, and changed the Storage fallback to fail-closed (`allow read: if false; allow write: if isAdmin();`). In `backend.ts`, `uploadChatAttachment()` now executes `validateUploadFile()` and classifies `.svg` strictly as `type: "vector"` (download-only). In `uploads.ts`, `.webp` now checks `WEBP` at byte offset 8, `.mp4`/`.mov` verify the `ftyp` box at offset 4, and `.svg` text sniffing rejects embedded scripts/handlers.
- **Verification:** Verified via 4 new tests in `security-audit.test.ts` + all 17 existing tests in `uploads.test.ts`.

#### `SEC-004` — Stored HTML / Phishing Injection in Transactional Email Builders
- **Severity & Score:** High (CVSS v4.0: `7.4`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:P/VC:N/VI:L/VA:N/SC:L/SI:H/SA:N`) · **OWASP:** A05:2025 Injection.
- **Affected Files:** `app/src/lib/email.ts`, `app/src/lib/security.ts`.
- **Root Cause & Impact:** While meeting invitation emails used `escHtml()`, `orderConfirmationEmail`, `orderRequestConfirmationEmail`, `adminNewOrderEmail`, `intakeReceivedEmail`, `adminIntakeEmail`, and `proposalEmail` interpolated unescaped user-controlled names, item names, references, and CTA URLs directly into HTML templates queued to `/mail`.
- **Fix Implemented:** Added `escapeHtml()`, `sanitizeHttpUrl()`, and `sanitizeEmailSubject()` in `security.ts` and applied them across `shell()`, `sendEmail()`, and all transactional order/intake/proposal builders in `email.ts`.
- **Verification:** Verified in `security-audit.test.ts` against HTML `<script>`/`<img>`/attribute breakouts, `javascript:` links, and `\r\n` subject header injection across all 6 templates.

#### `SEC-005` — Unbounded Anonymous Firestore Writes & Unauthenticated Audit Log Poisoning
- **Severity & Score:** High (CVSS v4.0: `7.1`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:H/VA:L/SC:N/SI:N/SA:N`) · **OWASP:** API4:2023 Unrestricted Resource Consumption, A08:2025 Integrity Failures.
- **Affected File:** `app/firestore.rules`.
- **Root Cause & Impact:** `/designAudit/{id}` and `/downloadRecords/{id}` permitted `allow create: if true`, allowing anonymous attackers to poison admin audit logs or spoof download records; `/leads` and `/analytics_*` collections lacked field-count/length bounds.
- **Fix Implemented:** Locked `/designAudit/{id}` writes to `isAdmin()` (immutable: `update, delete: if false`), restricted `/downloadRecords/{id}` creation to admins or signed-in owners (with key cap `<= 20` and admin-only updates/deletes), required `signedIn()` + owner `uid` + key cap on `/templateReviews/{id}`, and bounded key/string sizes on `/leads` and all `/analytics_*` collections.
- **Verification:** `firebase_validate_security_rules` (`OK`) + static rule assertion test.

#### `SEC-006` — Vulnerable Dependencies in Lockfile (`react-router`, `dompurify`, `ws`, `websocket-driver`)
- **Severity & Score:** High (CVSS v4.0: `7.5`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:L/VA:H/SC:N/SI:N/SA:N`) · **OWASP:** A03:2025 Software Supply Chain Failures.
- **Affected Files:** `app/package-lock.json`, `docs/sbom-2026.cdx.json`.
- **Root Cause & Impact:** Baseline `npm audit` reported **25 total vulnerabilities** (`4` Critical, `11` High, `10` Moderate), including **11 production dependencies** (`1` Critical, `9` High, `1` Moderate) across `react-router`/`react-router-dom`, `dompurify`, `websocket-driver`, and `ws`.
- **Fix Implemented:** Ran non-breaking `npm audit fix` and generated a 1.0 MB CycloneDX SBOM (`docs/sbom-2026.cdx.json`). Total vulnerabilities dropped from **25 → 9**, Critical production vulnerabilities dropped from **1 → 0**, and total production advisories dropped from **11 → 6**. Remaining 9 advisories require breaking major-version shifts (`@grpc/grpc-js` under `firebase` Node SDK — unused in browser bundle; `zod < 4.6.6` bundled inside `@imgly/background-removal`; and dev-only `vitest` / `tinypool`).
- **Verification:** Post-fix `npm audit` (`--omit=dev`: `6 high, 0 critical, 0 moderate`; all: `9 total`) + `npm test` (12/12 files, 180/180 tests) + `npm run build` (`0` errors).

#### `SEC-007` — Open Redirect in `/auth`, Unvalidated Payment Redirect & Weak `Math.random()` Tokens
- **Severity & Score:** High (CVSS v4.0: `7.1`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:A/VC:L/VI:H/VA:N/SC:N/SI:N/SA:N`) · **OWASP:** A01:2025, A04:2025 Cryptographic Failures.
- **Affected Files:** `app/src/pages/Auth.tsx`, `app/src/pages/PayLink.tsx`, `app/src/lib/payment-links.ts`, `app/src/lib/quote-approval.ts`, `app/src/lib/meetings.ts`.
- **Root Cause & Impact:** `/auth?redirect=...` passed arbitrary query values directly into `navigate()`; `/pay/:id` rendered `link.providerSessionRef` directly in `<a href>`; payment link IDs, quote approval tokens, meeting room codes, and passcodes defaulted to non-CSPRNG `Math.random()`.
- **Fix Implemented:** Enforced `sanitizeInternalRedirect()` in `Auth.tsx`, enforced `isSafeExternalPaymentUrl()` + `rel="noopener noreferrer"` in `PayLink.tsx`, and switched token/PIN generation to `cryptoRandomFloat()` (`crypto.getRandomValues`) across `payment-links.ts`, `quote-approval.ts`, `meetings.ts`, and `backend.ts`. Raised new-account signup password minimum to 8 characters in `Auth.tsx`.
- **Verification:** Verified in `security-audit.test.ts`.

#### `SEC-008` — Privacy Violation: Pre-Consent Analytics Writes, Third-Party Pixels & External IP Leakage
- **Severity & Score:** High (CVSS v4.0: `7.0`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:N/VA:N/SC:L/SI:N/SA:N`) · **OWASP:** Privacy / Regulatory Compliance, ASVS V14.
- **Affected Files:** `app/src/lib/analytics.ts`, `app/src/lib/seo.ts`.
- **Root Cause & Impact:** `getConsentPreferences()` returned `analytics: true, marketing: true, advertising: true` whenever `localStorage` contained no saved preference, causing first-visit traffic (before any interaction with `ConsentBanner`) to stream sessions to Firestore, call `api.country.is` / `ipapi.co`, and load GA4/Meta Pixel in `seo.ts` (which omitted consent checks).
- **Fix Implemented:** Changed `getConsentPreferences()` default to strict opt-in (`analytics: false, marketing: false, advertising: false`), gated `enrichSessionWithIpGeo()` and `initTracking()` Firestore writes in `analytics.ts` on `hasConsent("analytics")`, gated GA4 and Meta Pixel script injection in `seo.ts`, and added `sk-consent-changed` listeners so analytics activates immediately upon opt-in.
- **Verification:** Verified in `security-audit.test.ts`.

#### `SEC-009` — Missing Content-Security-Policy (CSP), Header Drift & Debug AST Attributes in Production
- **Severity & Score:** Medium (CVSS v4.0: `5.4`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:P/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N`) · **OWASP:** A02:2025 Security Misconfiguration.
- **Affected Files:** `vercel.json`, `app/vercel.json`, `app/firebase.json`, `app/vite.config.ts`.
- **Root Cause & Impact:** Hosting configs lacked `Content-Security-Policy` and `Cross-Origin-Resource-Policy`; `app/firebase.json` lacked HSTS, `Permissions-Policy`, `COOP`, and HTML `no-store` headers; and `vite.config.ts` ran `inspectAttr()` in production builds.
- **Fix Implemented:** Added integration-compatible `Content-Security-Policy` (`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`, `upgrade-insecure-requests`) + `Cross-Origin-Resource-Policy: same-origin` + `app/firebase.json` header parity, gated `inspectAttr()` to `mode === 'development'`, and disabled production sourcemaps (`build.sourcemap: false`).
- **Verification:** `npm run build` confirmed `SOURCE_MAPS=NONE` and `INSPECT_ATTR=NONE`.

#### `SEC-010` — Client-Bundled Static `VITE_TURN_CREDENTIAL`, Unsanitized SVG/CSS Sinks & Partial Logout Cleanup
- **Severity & Score:** Medium (CVSS v4.0: `5.8`, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N`) · **OWASP:** A04:2025, A05:2025.
- **Affected Files:** `app/src/lib/webrtc.ts`, `app/.env.example`, `app/src/pages/Editor.tsx`, `app/src/components/ui/chart.tsx`, `app/src/lib/auth.tsx`.
- **Root Cause & Impact:** `VITE_TURN_CREDENTIAL` gets bundled into client JS by Vite (`app/.env` was verified never committed to Git); `Editor.tsx` and `chart.tsx` passed SVG/chart values into `dangerouslySetInnerHTML` without defensive sanitization; `signOut()` left stale keys in browser storage.
- **Fix Implemented:** Added `fetchEphemeralIceServers()` supporting `VITE_TURN_TOKEN_ENDPOINT`, documented `VITE_*` client exposure limits in `.env.example`, applied `sanitizeSvgMarkup()` in `Editor.tsx` and `sanitizeCssToken()`/`sanitizeCssColor()` in `chart.tsx`, and cleared client storage keys on `signOut()`.
- **Verification:** Verified via `security-audit.test.ts` and TypeScript/Vite build.

#### `SEC-011` — Client-Only Architecture Without Server-Side Functions
- **Severity & Score:** Informational / Architectural · **OWASP:** ASVS L2 / PCI DSS 4.0.1.
- **Assessment:** All online payment links remain gated behind `DEFAULT_CHECKOUT_MODE = "ORDER_REQUEST"`, and `firestore.rules` rejects client-created orders with `amountPaid != 0` or paid statuses (`UNPAID`/`PENDING` only). When live online payments are introduced, a Firebase Cloud Functions (2nd Gen) backend + Firebase App Check will be required for authoritative pricing, webhook signature verification, replay protection, and API rate limiting.

---

## 3. Implementation Summary & Manual Owner Actions

### Manual Owner Actions Required (Not Executed Automatically)
1. **Deploy Hardened Rules & Verify Live Sync:** Run `cd app && npm run rules:deploy`, then verify with `npm run rules:check`.
2. **Rotate `VITE_TURN_CREDENTIAL` & Wire Ephemeral Tokens:** Rotate the current TURN credential in Cloudflare Calls / your TURN dashboard and configure `VITE_TURN_TOKEN_ENDPOINT` (see `app/.env.example`).
3. **Firebase Authentication Hardening:** Enable **Email Enumeration Protection** in Firebase Console → Authentication → Settings, and enforce **2-Step Verification / MFA** on both Google admin accounts (`socialkon10@gmail.com`, `maddcre8tive@gmail.com`).
4. **Firebase App Check, Billing & Backups:** Enable **Firebase App Check** (reCAPTCHA Enterprise provider), **Firestore Point-in-Time Recovery (PITR)** + scheduled GCS exports, and **Google Cloud Billing Budget Alerts + Quota Caps**.
5. **Future Online Payments Gate:** Keep checkout in `ORDER_REQUEST` mode until a server-side Cloud Function backend handles catalog pricing authority, webhook signature verification, replay protection, and idempotency.

---

## 4. Final Verification Evidence

Every check below was run **after the final code edit**:

| Check | Command / Tool | Result | Notes |
| :--- | :--- | :--- | :--- |
| **Firestore Rules Validation** | `firebase_validate_security_rules` (`type: "firestore"`) | **PASSED** (`OK: No errors detected.`) | Validated by `firestore-rules-author` subagent |
| **Unit & Security Regression Tests** | `cd app && npm test` (Vitest v3.2.7) | **PASSED** (`12/12` files, `180/180` tests, `0` skipped) | 17 new security tests + 163 existing tests |
| **Focused ESLint (New & Clean Security Files)** | `cd app && npx eslint src/lib/security.ts src/lib/__tests__/security-audit.test.ts src/lib/payment-links.ts src/lib/quote-approval.ts src/lib/uploads.ts src/lib/email.ts src/pages/PayLink.tsx src/pages/Auth.tsx` | **PASSED** (`0` errors, `0` warnings) | Full-repo `npm run lint` still reports pre-existing unrelated issues in legacy UI modules |
| **TypeScript & Production Bundle** | `cd app && npm run build` (`tsc -b && vite build`) | **PASSED** (`✓ built in 9.60s`, `0` TS errors) | Verified `dist/assets/*.map` (`SOURCE_MAPS=NONE`) and `data-insp-path` (`INSPECT_ATTR=NONE`) |
| **Dependency Vulnerability Delta** | `cd app && npm audit` / `npm audit --omit=dev` | **REDUCED** (`25 → 9` total; `11 → 6` prod) | **0** critical production advisories remain; 1.0 MB CycloneDX SBOM generated |
| **Git Secret History Check** | `git log --all --stat` check for `.env*` | **CLEAN** | `app/.env` never committed (`.gitignore` active) |
| **Live Production Rules / Console Controls** | N/A (Restricted per Change Control §24) | **NOT EXECUTED LIVE** | Local rules verified; awaiting manual `npm run rules:deploy` + console toggles |

---

## 5. Security Health Score Breakdown (0–100)

| # | Category | Weight | Initial Score | Post-Remediation Score | Rationale & Remaining Gap |
| :---: | :--- | :---: | :---: | :---: | :--- |
| 1 | **Authentication & Access Control** | 15 | 5 | **13** | Fixed `verifiedEmail()` for admins/owners, account enumeration, 8-char signups, logout cache purge. Minus 2: Firebase Console MFA & Enumeration Protection are manual console toggles; local demo preview still allows unauthenticated UI preview when Firebase env is absent. |
| 2 | **Database Security & Isolation** | 15 | 6 | **14** | Fixed `customerDesigns`/`userUploads` list leaks, submitted `intakes` lock, `designAudit` lock, `storage.rules` fallback & SVG block, updated `rules-check.mjs`. Minus 1: updated rules pending live `npm run rules:deploy`. |
| 3 | **API & Input Security** | 15 | 7 | **13** | Escaped all transactional emails, sanitized SVGs/CSS/redirects/payment URLs, hardened upload sniffing, upgraded tokens to CSPRNG. Minus 2: client-only SPA lacks server-side rate limiting / App Check enforcement. |
| 4 | **Payment & Business Logic Integrity** | 10 | 7 | **9** | Safe `ORDER_REQUEST` mode, rule-enforced `amountPaid == 0`, CSPRNG payment/quote tokens, payment host allowlist. Minus 1: server-side Cloud Functions required before activating live online checkout webhooks. |
| 5 | **Infrastructure & Configuration** | 10 | 5 | **9** | Added CSP, CORP, HSTS, COOP, `Permissions-Policy`, cache headers across Vercel & Firebase Hosting; removed `inspectAttr` & sourcemaps from production builds. Minus 1: DNS/TLS/WAF managed externally at CDN layer. |
| 6 | **Secrets & Dependency Management** | 10 | 5 | **8** | Verified clean Git history; reduced npm advisories `25 → 9` (`0` critical prod); added `VITE_TURN_TOKEN_ENDPOINT` & CycloneDX SBOM. Minus 2: existing `VITE_TURN_CREDENTIAL` needs rotation + server token endpoint; 6 breaking transitive advisories tracked. |
| 7 | **Monitoring, Logging & Exception Handling** | 10 | 6 | **8** | Locked `designAudit`/`financeAuditLog` append-only to admins; scrubbed auth error leakage. Minus 2: external Cloud Logging/SIEM alerts and budget alert thresholds require console setup. |
| 8 | **Privacy & Data Protection** | 5 | 1 | **5** | Fixed consent defaults to opt-in (`false`), gated IP geo & GA4/Meta Pixel & Firestore tracking behind explicit consent. |
| 9 | **Backup & Recovery Readiness** | 5 | 1 | **2** | Client draft/IDB fallback protects local editor state; minus 3 because Firestore PITR and scheduled GCS bucket exports are unconfigured in cloud console. |
| 10 | **Security Testing & DevSecOps** | 5 | 3 | **4** | Added 17-test security regression suite (`180/180` passing), expanded `rules-check.mjs`, generated SBOM. Minus 1: no automated GitHub Actions CI gate enforcing tests/audit/rules on PRs yet. |
| **Total** | **Overall Security Health Score** | **100** | **46 / 100** | **85 / 100** | **+39 point improvement verified in codebase & build artifacts** |
