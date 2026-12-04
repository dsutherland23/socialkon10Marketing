import { describe, it, expect } from "vitest";
import {
  getLocalDateString,
  wallTimeToUtcIso,
  utcIsoToWallDateTime,
  parseParticipantEmails,
  resolveCallCounterparty,
  buildCalendarIcsContent,
  generateMeetingIntelligence,
  type CallHistoryRecord,
  type MeetingRecord,
} from "../meetings";

function makeMeeting(over: Partial<MeetingRecord> = {}): MeetingRecord {
  return {
    id: "SK-ABC-1234-XYZ",
    title: "Brand Review, Logo & Copy",
    description: "Line 1; item A, item B\nLine 2: final sign-off",
    hostId: "admin",
    hostName: "Social Kon10 Studio",
    hostEmail: "socialkon10@gmail.com",
    type: "scheduled_meeting",
    status: "scheduled",
    scheduledStart: "2026-07-15T18:00:00.000Z",
    scheduledEnd: "2026-07-15T18:30:00.000Z",
    durationMinutes: 30,
    timezone: "America/New_York",
    roomId: "SK-ABC-1234-XYZ",
    waitingRoomEnabled: true,
    authenticationRequired: true,
    meetingLocked: false,
    allowGuests: false,
    recordingEnabled: false,
    transcriptionEnabled: true,
    aiSummaryEnabled: true,
    chatEnabled: true,
    reactionsEnabled: true,
    screenShareMode: "everyone",
    allowCamera: true,
    allowMicrophone: true,
    participants: [
      {
        id: "p1",
        meetingId: "SK-ABC-1234-XYZ",
        email: "client@acme.com",
        displayName: "Alex, Acme",
        role: "participant",
        status: "accepted",
      },
    ],
    createdAt: "2026-07-01T12:00:00.000Z",
    updatedAt: "2026-07-01T12:00:00.000Z",
    ...over,
  };
}

describe("getLocalDateString", () => {
  it("returns local YYYY-MM-DD even when UTC date has rolled over", () => {
    // Construct a local Date explicitly at 23:30 local time
    const localLateNight = new Date(2026, 6, 15, 23, 30, 0);
    expect(getLocalDateString(localLateNight)).toBe("2026-07-15");
  });
});

describe("wallTimeToUtcIso & utcIsoToWallDateTime", () => {
  it("round-trips accurately across major IANA zones in winter and summer DST", () => {
    const cases = [
      { date: "2026-01-15", time: "14:00", tz: "America/New_York", expectedUtc: "2026-01-15T19:00:00.000Z" },
      { date: "2026-07-15", time: "14:00", tz: "America/New_York", expectedUtc: "2026-07-15T18:00:00.000Z" },
      { date: "2026-01-15", time: "09:30", tz: "Europe/London", expectedUtc: "2026-01-15T09:30:00.000Z" },
      { date: "2026-07-15", time: "09:30", tz: "Europe/London", expectedUtc: "2026-07-15T08:30:00.000Z" },
      { date: "2026-05-01", time: "20:15", tz: "Asia/Tokyo", expectedUtc: "2026-05-01T11:15:00.000Z" },
      { date: "2026-01-15", time: "10:00", tz: "Atlantic/Bermuda", expectedUtc: "2026-01-15T14:00:00.000Z" },
      { date: "2026-07-15", time: "10:00", tz: "Atlantic/Bermuda", expectedUtc: "2026-07-15T13:00:00.000Z" },
    ];

    for (const c of cases) {
      const iso = wallTimeToUtcIso(c.date, c.time, c.tz);
      expect(iso).toBe(c.expectedUtc);
      const back = utcIsoToWallDateTime(iso, c.tz);
      expect(back).toEqual({ date: c.date, time: c.time });
    }
  });
});

describe("parseParticipantEmails", () => {
  it("normalizes, deduplicates, and rejects non-email names without @client.local", () => {
    const res = parseParticipantEmails("Alice@Brand.com; bob@studio.io, alice@brand.com, John Doe");
    expect(res.validEmails).toEqual(["alice@brand.com", "bob@studio.io"]);
    expect(res.invalidTokens).toEqual(["John Doe"]);
    expect(JSON.stringify(res)).not.toContain("@client.local");
  });
});

describe("resolveCallCounterparty", () => {
  const admins = ["socialkon10@gmail.com", "maddcre8tive@gmail.com"];
  const baseCall: CallHistoryRecord = {
    id: "call_1",
    sessionId: "SK-123-4567-890",
    callerId: "client@acme.com",
    callerName: "Acme Client",
    callerEmail: "client@acme.com",
    recipientId: "studio",
    recipientName: "Social Kon10 Studio",
    recipientEmail: "admin@socialkon10.pro",
    type: "video",
    status: "ringing",
    startedAt: "2026-07-15T18:00:00.000Z",
    durationSeconds: 0,
  };

  it("identifies inbound Client -> Studio calls and returns the client as counterparty", () => {
    expect(resolveCallCounterparty(baseCall, admins)).toEqual({
      isInbound: true,
      counterpartyName: "Acme Client",
      counterpartyEmail: "client@acme.com",
    });

    const toAdminGmail: CallHistoryRecord = {
      ...baseCall,
      recipientId: "admin_uid",
      recipientEmail: "socialkon10@gmail.com",
    };
    expect(resolveCallCounterparty(toAdminGmail, admins).counterpartyEmail).toBe("client@acme.com");

    const byRole: CallHistoryRecord = {
      ...baseCall,
      recipientId: "custom",
      recipientEmail: "desk@socialkon10.pro",
      recipientRole: "studio",
    };
    expect(resolveCallCounterparty(byRole, admins).isInbound).toBe(true);
  });

  it("identifies outbound Studio -> Client calls and returns the client as counterparty", () => {
    const outbound: CallHistoryRecord = {
      ...baseCall,
      callerId: "admin_uid",
      callerName: "Social Kon10 Studio",
      callerEmail: "socialkon10@gmail.com",
      recipientId: "client@acme.com",
      recipientName: "Alex",
      recipientEmail: "client@acme.com",
      recipientRole: "client",
    };
    expect(resolveCallCounterparty(outbound, admins)).toEqual({
      isInbound: false,
      counterpartyName: "Alex",
      counterpartyEmail: "client@acme.com",
    });
  });
});

describe("buildCalendarIcsContent", () => {
  it("escapes multi-line descriptions, commas, semicolons, and uses METHOD:PUBLISH", () => {
    const ics = buildCalendarIcsContent(makeMeeting(), "https://socialkon10.pro");
    expect(ics).toContain("METHOD:PUBLISH");
    expect(ics).toContain("SUMMARY:Brand Review\\, Logo & Copy");
    expect(ics).toContain("DESCRIPTION:Line 1\\; item A\\, item B\\nLine 2: final sign-off\\n\\nJoin Link: https://socialkon10.pro/meet/SK-ABC-1234-XYZ");
    expect(ics).toContain("PARTSTAT=ACCEPTED");
  });
});

describe("generateMeetingIntelligence", () => {
  it("extracts real decisions, proofing approvals, agenda items, and action items with zero hardcoded boilerplate", async () => {
    const intel = await generateMeetingIntelligence(
      "SK-TEST-REAL-001",
      "Q3 Identity Launch",
      [
        "Client: We approved the emerald wordmark variant for the hero banner.",
        "Studio: Action item: Export SVG and EPS print masters by Friday.",
      ],
      {
        description: "Final brand identity review",
        durationMinutes: 45,
        participants: [
          {
            id: "p1",
            meetingId: "SK-TEST-REAL-001",
            email: "maya@client.com",
            displayName: "Maya",
            role: "participant",
            status: "joined",
          },
        ],
        agendaItems: [
          {
            id: "ag1",
            meetingId: "SK-TEST-REAL-001",
            title: "Typography Scale",
            position: 0,
            plannedDurationSeconds: 600,
            status: "completed",
            revision: 1,
          },
          {
            id: "ag2",
            meetingId: "SK-TEST-REAL-001",
            title: "Social Kit Rollout",
            position: 1,
            plannedDurationSeconds: 600,
            status: "pending",
            revision: 1,
          },
        ],
        proofingNotes: [
          {
            id: "n1",
            senderName: "Maya",
            text: "Logo spacing looks crisp — approved!",
            approved: true,
            createdAt: "2026-07-15T18:10:00.000Z",
          },
        ],
        liveActionItems: [
          {
            id: "act1",
            meetingId: "SK-TEST-REAL-001",
            title: "Deliver final Figma component library",
            assigneeName: "Design Team",
            dueAt: "Thursday",
            status: "todo",
            approvalStatus: "approved",
            proposedBy: "admin",
            proposedByName: "Studio",
            sourceType: "manual",
            createdAt: "2026-07-15T18:15:00.000Z",
            updatedAt: "2026-07-15T18:15:00.000Z",
            revision: 1,
          },
        ],
      }
    );

    expect(intel.summary).toContain("Q3 Identity Launch");
    expect(intel.summary).toContain("Maya");
    expect(intel.summary).not.toContain("Selected Primary Direction #1");
    expect(JSON.stringify(intel)).not.toContain("Selected Primary Direction #1");
    expect(intel.decisions.some((d) => d.includes("Logo spacing looks crisp"))).toBe(true);
    expect(intel.decisions.some((d) => d.includes("Approved action: Deliver final Figma component library"))).toBe(true);
    expect(intel.actionItems.some((a) => a.task === "Deliver final Figma component library" && a.assignee === "Design Team")).toBe(true);
    expect(intel.followUpItems.some((f) => f.includes("Social Kit Rollout"))).toBe(true);
  });
});
