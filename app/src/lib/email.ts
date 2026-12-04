import { addDoc, collection } from "firebase/firestore";
import { db, firebaseReady, ADMIN_EMAILS } from "./firebase";
import { idbGet, idbSet } from "./backend";
import { formatMoney } from "./data";
import { escapeHtml, sanitizeHttpUrl, sanitizeEmailSubject } from "./security";

/* ------------------------------------------------------------------
   TRANSACTIONAL EMAIL (PRD §65)
   Delivery path: client writes to the `mail` collection → the
   Firebase "Trigger Email" extension sends via the studio's SMTP
   (SendGrid/Postmark/etc.). Rules make `mail` write-only.

   Every email is also mirrored to a local audit log (sk-email-log)
   so sends are verifiable in demo mode and debuggable in production.
   sendEmail never throws — a failed email must never break checkout.
------------------------------------------------------------------- */

export type EmailType =
  | "order_confirmation"
  | "order_request_confirmation"
  | "admin_new_order"
  | "intake_received"
  | "admin_intake"
  | "proposal_sent"
  | "meeting_invitation"
  | "meeting_rescheduled"
  | "meeting_cancelled";

export interface EmailPayload { to: string; subject: string; html: string; type: EmailType }

export interface EmailLogEntry { id: string; to: string; subject: string; type: EmailType; via: string; at: string }

const STUDIO_NAME = "Socialkon10 Marketing Agency";
const STUDIO_EMAIL = ADMIN_EMAILS[0] ?? "socialkon10@gmail.com";

/** All studio inboxes that should receive admin notifications. */
export const studioInboxes = (): string[] => (ADMIN_EMAILS.length ? ADMIN_EMAILS : [STUDIO_EMAIL]);

async function logEmail(entry: Omit<EmailLogEntry, "id" | "at">): Promise<void> {
  const log = (await idbGet<EmailLogEntry[]>("sk-email-log")) || [];
  log.unshift({ ...entry, id: `EML-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString() });
  await idbSet("sk-email-log", log.slice(0, 100));
}

/** Debug/QA helper — the local audit trail of every email the app tried to send. */
export const getEmailLog = (): Promise<EmailLogEntry[]> =>
  idbGet<EmailLogEntry[]>("sk-email-log").then((x) => x ?? []);

export async function sendEmail(p: EmailPayload): Promise<void> {
  const safeSubject = sanitizeEmailSubject(p.subject);
  let via = "local-log-only";
  if (firebaseReady && db) {
    try {
      await addDoc(collection(db, "mail"), { to: p.to, type: p.type, message: { subject: safeSubject, html: p.html } });
      via = "firestore-mail-extension";
    } catch (err) {
      console.warn("Email queue write failed (logged locally):", err);
      via = "local-log-after-error";
    }
  }
  await logEmail({ to: p.to, subject: safeSubject, type: p.type, via });
}

/* ---------------- templates (table-based, inline CSS — email-client safe) ---------------- */

function shell(title: string, bodyHtml: string, cta?: { label: string; href: string }): string {
  const safeHref = cta ? sanitizeHttpUrl(cta.href) : "";
  const btn = cta && safeHref !== "#"
    ? `<tr><td style="padding:28px 0 8px">
         <a href="${safeHref}" style="background:#111111;color:#ffffff;text-decoration:none;font-family:Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;padding:14px 28px;display:inline-block">${escapeHtml(cta.label)}</a>
       </td></tr>`
    : "";
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f4f2ee">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ee;padding:24px 0">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e3ded6">
        <tr><td style="background:#111111;padding:18px 28px">
          <span style="font-family:Arial,sans-serif;font-size:13px;font-weight:bold;letter-spacing:3px;color:#ffffff">SOCIAL KON10</span>
        </td></tr>
        <tr><td style="padding:32px 28px;font-family:Arial,sans-serif;color:#222222">
          <h1 style="font-size:20px;margin:0 0 16px;letter-spacing:0.5px">${escapeHtml(title)}</h1>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="font-size:14px;line-height:1.65;color:#333333">${bodyHtml}</td></tr>
          ${btn}
          </table>
        </td></tr>
        <tr><td style="padding:18px 28px;border-top:1px solid #e3ded6;font-family:Arial,sans-serif;font-size:11px;color:#8a857c;line-height:1.6">
          ${STUDIO_NAME} · Questions? Just reply to this email.<br/>
          This is a transactional message about your project — no marketing, ever.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

const itemRows = (items: { name: string; price?: number }[]): string =>
  items.map((i) => `<tr>
    <td style="padding:8px 0;border-bottom:1px solid #eee;font-size:13px">${escapeHtml(i.name)}</td>
    ${i.price !== undefined ? `<td align="right" style="padding:8px 0;border-bottom:1px solid #eee;font-size:13px">${formatMoney(i.price, "USD")}</td>` : ""}
  </tr>`).join("");

/* ---------------- order confirmation (client) ---------------- */

export function orderConfirmationEmail(args: {
  to: string; name: string; orderId: string;
  items: { name: string; price?: number }[]; total: number; portalUrl?: string;
}): EmailPayload {
  const safeName = escapeHtml(args.name || "there");
  const safeOrderId = escapeHtml(args.orderId);
  const body = `
    <p>Hi ${safeName},</p>
    <p>Payment received — thank you. Your order is confirmed and in the studio queue.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      ${itemRows(args.items)}
      <tr><td style="padding:10px 0;font-size:14px;font-weight:bold">Total paid</td>
          <td align="right" style="padding:10px 0;font-size:14px;font-weight:bold">${formatMoney(args.total, "USD")}</td></tr>
    </table>
    <p style="font-size:13px;color:#555">Order reference: <strong>${safeOrderId}</strong></p>
    <p>Track progress, files and next steps anytime in your client portal.</p>`;
  return {
    to: args.to,
    subject: sanitizeEmailSubject(`Order confirmed — ${args.orderId}`),
    html: shell("Order confirmed.", body, args.portalUrl ? { label: "Open your portal", href: args.portalUrl } : undefined),
    type: "order_confirmation",
  };
}

/* ---------------- order request confirmation (client, no payment taken) ---------------- */

export function orderRequestConfirmationEmail(args: {
  to: string; name: string; reference: string;
  items: { name: string; price?: number }[];
  total: number; currency?: string; quoteRequired?: boolean; portalUrl?: string;
}): EmailPayload {
  const safeName = escapeHtml(args.name || "there");
  const safeRef = escapeHtml(args.reference);
  const totalRow = args.quoteRequired
    ? `<tr><td style="padding:10px 0;font-size:14px;font-weight:bold">Estimated total</td>
         <td align="right" style="padding:10px 0;font-size:14px;font-weight:bold">${formatMoney(args.total, "USD")} (estimate)</td></tr>`
    : `<tr><td style="padding:10px 0;font-size:14px;font-weight:bold">Total</td>
         <td align="right" style="padding:10px 0;font-size:14px;font-weight:bold">${formatMoney(args.total, "USD")}</td></tr>`;
  const body = `
    <p>Hi ${safeName},</p>
    <p>Your order request has been received — thank you. <strong>No payment has been collected.</strong></p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      ${itemRows(args.items)}
      ${totalRow}
    </table>
    <p style="font-size:13px;color:#555">Order reference: <strong>${safeRef}</strong></p>
    ${args.quoteRequired ? `<p style="border-left:3px solid #d97706;padding:10px 14px;background:#fffbeb;font-size:13px">Your request includes custom-quoted work — the total above is an estimate. The studio will confirm final pricing with you before anything is charged.</p>` : ""}
    <p>What happens next:</p>
    <ol style="padding-left:18px;font-size:14px;line-height:1.8">
      <li>The studio reviews your request (usually within 1 business day)</li>
      <li>You receive confirmation${args.quoteRequired ? " and your final quote" : ""} by email</li>
      <li>Payment is arranged only after you approve — never before</li>
    </ol>
    <p>Questions? Just reply to this email and quote your reference.</p>`;
  return {
    to: args.to,
    subject: sanitizeEmailSubject(`Order request received — ${args.reference}`),
    html: shell("Your order request has been received!", body, args.portalUrl ? { label: "Track your request", href: args.portalUrl } : undefined),
    type: "order_request_confirmation",
  };
}

/* ---------------- new order alert (studio) ---------------- */

export function adminNewOrderEmail(args: {
  name: string; email: string; orderId: string;
  items: { name: string; price?: number }[]; total: number; adminUrl?: string;
  checkoutMethod?: "order_request" | "online_payment"; quoteRequired?: boolean; reference?: string;
}): EmailPayload {
  const isRequest = args.checkoutMethod === "order_request";
  const refLine = escapeHtml(args.reference ?? args.orderId);
  const safeName = escapeHtml(args.name);
  const safeEmail = escapeHtml(args.email);
  const body = `
    <p><strong>${safeName}</strong> (${safeEmail}) ${isRequest ? "submitted an <strong>order request</strong> — no payment collected" : "just placed an order"}.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      ${itemRows(args.items)}
      <tr><td style="padding:10px 0;font-size:14px;font-weight:bold">${args.quoteRequired ? "Estimated total" : "Total"}</td>
          <td align="right" style="padding:10px 0;font-size:14px;font-weight:bold">${formatMoney(args.total, "USD")}${args.quoteRequired ? " (estimate)" : ""}</td></tr>
    </table>
    <p style="font-size:13px;color:#555">Reference: ${refLine} · ${isRequest ? "UNPAID — review and contact the customer" : "Online payment"}</p>`;
  return {
    to: STUDIO_EMAIL,
    subject: sanitizeEmailSubject(`${isRequest ? "📋 New order request" : "🛒 New order"} — ${formatMoney(args.total, "USD")} · ${args.name}`),
    html: shell(isRequest ? "New order request received." : "New order received.", body, args.adminUrl ? { label: "Open Studio Admin", href: args.adminUrl } : undefined),
    type: "admin_new_order",
  };
}

/* ---------------- intake received (client) ---------------- */

export function intakeReceivedEmail(args: {
  to: string; name: string; packageName: string; intakeId: string; portalUrl?: string;
  scopeShift?: { direction: string; summary: string; difference: number };
}): EmailPayload {
  const safeName = escapeHtml(args.name || "there");
  const safePackage = escapeHtml(args.packageName);
  const safeIntakeId = escapeHtml(args.intakeId);
  const safeShiftSummary = args.scopeShift ? escapeHtml(args.scopeShift.summary) : "";
  const shiftBlock = args.scopeShift?.direction === "upgrade" ? `
    <p style="border-left:3px solid #d97706;padding:10px 14px;background:#fffbeb;font-size:13px">
      <strong>Scope upgrade noted:</strong> your brief scopes to ${safeShiftSummary}.
      Your payment is credited in full — the studio will send a proposal for the
      <strong>${formatMoney(args.scopeShift.difference, "USD")}</strong> difference before any work begins. Nothing is charged without your approval.
    </p>` : args.scopeShift?.direction === "downgrade" ? `
    <p style="border-left:3px solid #666;padding:10px 14px;background:#f5f5f5;font-size:13px">
      Your paid package already covers this scope — the studio will confirm added value or a credit in your proposal.
    </p>` : "";
  const body = `
    <p>Hi ${safeName},</p>
    <p>Your <strong>${safePackage}</strong> project brief and signed agreement are with the studio — thank you.</p>
    ${shiftBlock}
    <p>What happens next:</p>
    <ol style="padding-left:18px;font-size:14px;line-height:1.8">
      <li>The studio reviews your brief &amp; signed scope</li>
      <li>You receive the final proposal / confirmation</li>
      <li>Kickoff call scheduled — the build begins</li>
    </ol>
    <p style="font-size:13px;color:#555">Brief reference: <strong>${safeIntakeId}</strong></p>
    <p>Your signed agreement is stored in your portal — you can view it anytime.</p>`;
  return {
    to: args.to,
    subject: sanitizeEmailSubject(`Project brief received — ${args.packageName}`),
    html: shell("Brief received. Agreement signed.", body, args.portalUrl ? { label: "View your brief", href: args.portalUrl } : undefined),
    type: "intake_received",
  };
}

/* ---------------- new signed brief alert (studio) ---------------- */

export function adminIntakeEmail(args: {
  business: string; contact: string; email: string; packageName: string; websiteType: string;
  oneTime: number; monthly: number; leadScore: number; leadCategory: string; intakeId: string; adminUrl?: string;
  scopeShift?: { direction: string; summary: string; difference: number };
}): EmailPayload {
  const safeBiz = escapeHtml(args.business || args.contact);
  const safeContact = escapeHtml(args.contact);
  const safeEmail = escapeHtml(args.email);
  const safePackage = escapeHtml(args.packageName);
  const safeType = escapeHtml(args.websiteType);
  const safeCat = escapeHtml(args.leadCategory);
  const safeIntakeId = escapeHtml(args.intakeId);
  const shiftRow = args.scopeShift
    ? `<tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">⚠ Scope shift</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee"><strong>${escapeHtml(args.scopeShift.summary)}${args.scopeShift.direction === "upgrade" ? ` (+${formatMoney(args.scopeShift.difference, "USD")})` : args.scopeShift.direction === "downgrade" ? " — REVIEW credit/value" : " — custom quote"}</strong></td></tr>`
    : "";
  const body = `
    <p><strong>${safeBiz}</strong> (${safeContact} · ${safeEmail}) signed a website brief.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:13px">
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Package</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee">${safePackage}</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Website type</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee">${safeType}</td></tr>
      ${shiftRow}
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Estimate</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee">${formatMoney(args.oneTime, "USD")}${args.monthly > 0 ? ` + ${formatMoney(args.monthly, "USD")}/mo` : ""}</td></tr>
      <tr><td style="padding:6px 0;color:#777">Lead score</td><td align="right" style="padding:6px 0"><strong>${args.leadScore} · ${safeCat}</strong></td></tr>
    </table>
    <p style="font-size:13px;color:#555">Brief: ${safeIntakeId} — review the scope and send the proposal.</p>`;
  return {
    to: STUDIO_EMAIL,
    subject: sanitizeEmailSubject(`📝 Signed brief — ${args.business || args.contact} · ${formatMoney(args.oneTime, "USD")}${args.scopeShift?.direction === "upgrade" ? " · ⚠ SCOPE SHIFT" : ""}`),
    html: shell("New signed website brief.", body, args.adminUrl ? { label: "Review in Intakes", href: args.adminUrl } : undefined),
    type: "admin_intake",
  };
}

/* ---------------- proposal sent (client) ---------------- */

export function proposalEmail(args: {
  to: string; name: string; description: string; amount: number; orderId: string; portalUrl?: string;
}): EmailPayload {
  const safeName = escapeHtml(args.name || "there");
  const safeDesc = escapeHtml(args.description);
  const safeOrderId = escapeHtml(args.orderId);
  const body = `
    <p>Hi ${safeName},</p>
    <p>Great news — the studio reviewed your signed brief and your final proposal is ready:</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      <tr><td style="padding:8px 0;border-bottom:1px solid #eee;font-size:13px">${safeDesc}</td>
          <td align="right" style="padding:8px 0;border-bottom:1px solid #eee;font-size:13px;font-weight:bold">${formatMoney(args.amount, "USD")}</td></tr>
    </table>
    <p>It's payable right now in your client portal — once payment lands, your project moves straight into production.</p>
    <p style="font-size:13px;color:#555">Reference: <strong>${safeOrderId}</strong></p>`;
  return {
    to: args.to,
    subject: sanitizeEmailSubject(`Your proposal is ready — ${formatMoney(args.amount, "USD")}`),
    html: shell("Your final proposal is ready.", body, args.portalUrl ? { label: "Pay in your portal", href: args.portalUrl } : undefined),
    type: "proposal_sent",
  };
}

/* ---------------- meeting communications (scheduled / rescheduled / cancelled) ---------------- */

function escHtml(v: string): string {
  return (v || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMeetingWhen(isoStr: string, timezone: string): string {
  try {
    const dt = new Date(isoStr);
    const d = dt.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: timezone || undefined,
    });
    const t = dt.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: timezone || undefined,
    });
    return `${d} at ${t} (${timezone || "UTC"})`;
  } catch {
    return new Date(isoStr).toUTCString();
  }
}

export function meetingInvitationEmail(args: {
  to: string;
  recipientName?: string;
  title: string;
  description?: string;
  scheduledStart: string;
  durationMinutes: number;
  timezone: string;
  roomId: string;
  passcode?: string;
  hostName: string;
  joinUrl: string;
}): EmailPayload {
  const when = formatMeetingWhen(args.scheduledStart, args.timezone);
  const body = `
    <p>Hi ${escHtml(args.recipientName || "there")},</p>
    <p><strong>${escHtml(args.hostName)}</strong> invited you to a studio session: <strong>${escHtml(args.title)}</strong>.</p>
    ${args.description ? `<p style="font-size:13px;color:#555">${escHtml(args.description)}</p>` : ""}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:13px">
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">When</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee"><strong>${escHtml(when)}</strong></td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Duration</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee">${args.durationMinutes} minutes</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Room Code</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee"><code>${escHtml(args.roomId)}</code></td></tr>
      ${args.passcode ? `<tr><td style="padding:6px 0;color:#777">Passcode PIN</td><td align="right" style="padding:6px 0"><strong>${escHtml(args.passcode)}</strong></td></tr>` : ""}
    </table>
    <p style="font-size:13px;color:#555">You can join directly from your browser using the button below — no app download required.</p>`;
  return {
    to: args.to,
    subject: `Meeting Invitation: ${args.title}`,
    html: shell("Studio session scheduled.", body, { label: "Join Meeting Room", href: args.joinUrl }),
    type: "meeting_invitation",
  };
}

export function meetingRescheduledEmail(args: {
  to: string;
  recipientName?: string;
  title: string;
  description?: string;
  scheduledStart: string;
  durationMinutes: number;
  timezone: string;
  roomId: string;
  passcode?: string;
  hostName: string;
  joinUrl: string;
}): EmailPayload {
  const when = formatMeetingWhen(args.scheduledStart, args.timezone);
  const body = `
    <p>Hi ${escHtml(args.recipientName || "there")},</p>
    <p>Your studio meeting <strong>${escHtml(args.title)}</strong> with ${escHtml(args.hostName)} has been updated.</p>
    ${args.description ? `<p style="font-size:13px;color:#555">${escHtml(args.description)}</p>` : ""}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:13px">
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">New Time</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee"><strong>${escHtml(when)}</strong></td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Duration</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee">${args.durationMinutes} minutes</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #eee;color:#777">Room Code</td><td align="right" style="padding:6px 0;border-bottom:1px solid #eee"><code>${escHtml(args.roomId)}</code></td></tr>
      ${args.passcode ? `<tr><td style="padding:6px 0;color:#777">Passcode PIN</td><td align="right" style="padding:6px 0"><strong>${escHtml(args.passcode)}</strong></td></tr>` : ""}
    </table>`;
  return {
    to: args.to,
    subject: `Updated Time: ${args.title}`,
    html: shell("Meeting rescheduled.", body, { label: "View Meeting Room", href: args.joinUrl }),
    type: "meeting_rescheduled",
  };
}

export function meetingCancelledEmail(args: {
  to: string;
  recipientName?: string;
  title: string;
  scheduledStart: string;
  timezone: string;
  hostName: string;
  portalUrl?: string;
}): EmailPayload {
  const when = formatMeetingWhen(args.scheduledStart, args.timezone);
  const body = `
    <p>Hi ${escHtml(args.recipientName || "there")},</p>
    <p>The studio session <strong>${escHtml(args.title)}</strong> originally scheduled for <strong>${escHtml(when)}</strong> with ${escHtml(args.hostName)} has been cancelled.</p>
    <p>If you'd like to book a new time, just reply to this email or message us in your client portal.</p>`;
  return {
    to: args.to,
    subject: `Cancelled: ${args.title}`,
    html: shell("Meeting cancelled.", body, args.portalUrl ? { label: "Open Client Portal", href: args.portalUrl } : undefined),
    type: "meeting_cancelled",
  };
}
