import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "../lib/auth";
import { ADMIN_EMAILS } from "../lib/firebase";
import {
  listAllOrders,
  subscribeAllOrders,
  listLeads,
  subscribeLeads,
  postMessage,
  orderHasUnreadClientMessage,
  type LeadRecord,
  type OrderRecord,
} from "../lib/backend";
import {
  createMeeting,
  updateMeeting,
  deleteMeeting,
  deleteMeetings,
  setMeetingsStatus,
  listAllMeetings,
  subscribeAllMeetings,
  recordCallHistory,
  listCallHistory,
  subscribeCallHistory,
  deleteCallHistory,
  deleteCalls,
  downloadCalendarIcs,
  generatePasscode,
  getMeetingShareDetails,
  admitAllParticipants,
  generateMeetingIntelligence,
  copyTextSafe,
  getLocalDateString,
  wallTimeToUtcIso,
  utcIsoToWallDateTime,
  parseParticipantEmails,
  resolveCallCounterparty,
  type MeetingRecord,
  type CallHistoryRecord,
  type SessionType,
} from "../lib/meetings";
import {
  sendEmail,
  getEmailLog,
  meetingInvitationEmail,
  meetingRescheduledEmail,
  meetingCancelledEmail,
  type EmailLogEntry,
} from "../lib/email";
import { listAllCommEvents, type EnrichedCommEvent } from "../lib/phase2";
import { MessageThread } from "../components/messages";
import { WhatsAppPanel } from "./AdminPhase2";
import { BatchActionBar } from "../components/BatchActionBar";
import { exportToCsv, exportToJson } from "../lib/export-utils";

/* ------------------------------------------------------------------
   STUDIO COMMUNICATIONS HUB (AdminCommunications)
   6-view unified operations workspace:
   1. Scheduled Meetings (create, edit/reschedule, cancel, share, batch)
   2. Studio Calendar (interactive month grid + overlap conflict detection)
   3. Client Inbox (real-time Order MessageThreads + WhatsApp follow-up)
   4. Call History (live bi-directional inbound/outbound logs + instant dialer)
   5. AI Intelligence (room-grounded summaries, decisions & action items)
   6. Activity Log (outbound transactional emails + WhatsApp audit trail)
------------------------------------------------------------------- */

type CommSubTab = "meetings" | "calendar" | "inbox" | "calls" | "intelligence" | "activity";

interface DirectoryClient {
  email: string;
  name: string;
  info: string;
  phone?: string;
}

async function runMutation(fn: () => Promise<unknown>, okMsg: string): Promise<boolean> {
  try {
    await fn();
    toast.success(okMsg);
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "Something went wrong — try again.");
    return false;
  }
}

/** Two-step destructive confirm (no blocking window.confirm). */
function RemoveButton({ onRemove, onDone }: { onRemove: () => Promise<void>; onDone: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button
        type="button"
        className="font-meta text-[10px] text-[var(--muted)] hover:text-red-600 transition-colors shrink-0"
        onClick={() => setConfirming(true)}
      >
        Remove
      </button>
    );
  }
  return (
    <span className="flex gap-2 shrink-0">
      <button
        type="button"
        className="font-meta text-[10px] text-red-600 font-bold"
        onClick={async () => {
          const ok = await runMutation(onRemove, "Removed");
          if (ok) onDone();
          setConfirming(false);
        }}
      >
        Confirm remove
      </button>
      <button type="button" className="font-meta text-[10px] text-[var(--muted)]" onClick={() => setConfirming(false)}>
        Cancel
      </button>
    </span>
  );
}

/** Native <dialog> wrapper using showModal(), focus containment, and pointer-safe backdrop dismiss. */
function StudioDialog({
  open,
  onClose,
  titleId,
  maxWidthClass = "max-w-xl",
  children,
}: {
  open: boolean;
  onClose: () => void;
  titleId: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const isOutside = (e: React.PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={`sk-dialog bg-[var(--panel)] text-[var(--ink)] border border-[var(--line-strong)] rounded-2xl p-0 shadow-2xl w-[calc(100%-1.5rem)] ${maxWidthClass} overflow-y-auto`}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
        }
      }}
      onPointerDown={(e) => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        pressedOutsideRef.current = isOutside(e, dialog);
      }}
      onPointerUp={(e) => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (pressedOutsideRef.current && isOutside(e, dialog)) {
          onClose();
        }
        pressedOutsideRef.current = false;
      }}
    >
      {open ? children : null}
    </dialog>
  );
}

function formatDurationSeconds(sec: number): string {
  if (!sec || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function buildDirectory(orders: OrderRecord[], leads: LeadRecord[]): DirectoryClient[] {
  const clientMap = new Map<string, DirectoryClient>();
  orders.forEach((o) => {
    if (!o.email) return;
    const key = o.email.toLowerCase();
    const phone = o.details?.phone || o.details?.whatsapp || "";
    const existing = clientMap.get(key);
    clientMap.set(key, {
      email: key,
      name: o.name || existing?.name || key.split("@")[0],
      info: o.company ? `${o.company} · #${o.id.slice(0, 6)}` : `Order #${o.id.slice(0, 6)}`,
      phone: phone || existing?.phone,
    });
  });
  leads.forEach((l) => {
    if (!l.email) return;
    const key = l.email.toLowerCase();
    if (!clientMap.has(key)) {
      clientMap.set(key, {
        email: key,
        name: l.name || key.split("@")[0],
        info: `Lead · ${l.service || "General"}`,
      });
    }
  });
  return Array.from(clientMap.values());
}

export function AdminCommunications() {
  const { user } = useAuth();
  const baseId = useId();
  const scheduleTitleId = `${baseId}-schedule-title`;
  const instantTitleId = `${baseId}-instant-title`;
  const localTz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);

  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [calls, setCalls] = useState<CallHistoryRecord[]>([]);
  const [ordersList, setOrdersList] = useState<OrderRecord[]>([]);
  const [leadsList, setLeadsList] = useState<LeadRecord[]>([]);
  const [activeSubTab, setActiveSubTab] = useState<CommSubTab>("meetings");
  const [filterStatus, setFilterStatus] = useState<string>("ALL");
  const [search, setSearch] = useState("");

  // Modals
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState<MeetingRecord | null>(null);
  const [instantCallModalOpen, setInstantCallModalOpen] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  // Schedule / Reschedule Form State
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formDate, setFormDate] = useState(() => getLocalDateString());
  const [formTime, setFormTime] = useState("14:00");
  const [formDuration, setFormDuration] = useState(30);
  const [formTimezone, setFormTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [formParticipants, setFormParticipants] = useState("");
  const formType: SessionType = "scheduled_meeting";
  const [formPasscode, setFormPasscode] = useState(() => generatePasscode());
  const [formWaitingRoom, setFormWaitingRoom] = useState(true);
  const [formAuthReq, setFormAuthReq] = useState(true);
  const [formAiSummary, setFormAiSummary] = useState(true);
  const [formRecording, setFormRecording] = useState(false);
  const formScreenShare = "everyone";
  const [savingMeeting, setSavingMeeting] = useState(false);

  // Instant Call Form State
  const [instantName, setInstantName] = useState("");
  const [instantEmail, setInstantEmail] = useState("");
  const [instantType, setInstantType] = useState<"video" | "voice">("video");
  const [startingCall, setStartingCall] = useState(false);

  // Email typeahead
  const [emailPicked, setEmailPicked] = useState(false);
  const [emailSugOpen, setEmailSugOpen] = useState(false);
  const [emailSugIdx, setEmailSugIdx] = useState(0);
  const emailBoxRef = useRef<HTMLDivElement>(null);

  // Batch selections
  const [selectedMeetingIds, setSelectedMeetingIds] = useState<string[]>([]);
  const [selectedCallIds, setSelectedCallIds] = useState<string[]>([]);

  // Calendar state
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [calSelectedDate, setCalSelectedDate] = useState(() => getLocalDateString());

  // Inbox state
  const [inboxFilter, setInboxFilter] = useState<"all" | "unread">("all");
  const [inboxSearch, setInboxSearch] = useState("");
  const [selectedInboxOrderId, setSelectedInboxOrderId] = useState<string | null>(null);
  const [showInboxWhatsApp, setShowInboxWhatsApp] = useState(false);

  // Activity log state
  const [emailLogs, setEmailLogs] = useState<EmailLogEntry[]>([]);
  const [commEvents, setCommEvents] = useState<EnrichedCommEvent[]>([]);
  const [activityChannel, setActivityChannel] = useState<"ALL" | "EMAIL" | "WHATSAPP">("ALL");
  const [activitySearch, setActivitySearch] = useState("");
  const [loadingActivity, setLoadingActivity] = useState(false);

  const clientDirectory = useMemo(() => buildDirectory(ordersList, leadsList), [ordersList, leadsList]);

  const reloadData = useCallback(async () => {
    const [m, c, ords, lds] = await Promise.all([
      listAllMeetings(),
      listCallHistory(),
      listAllOrders(),
      listLeads(),
    ]);
    setMeetings(m);
    setCalls(c);
    setOrdersList(ords);
    setLeadsList(lds);
  }, []);

  useEffect(() => {
    void reloadData();
    const unsubMeetings = subscribeAllMeetings((liveMeetings) => {
      const sorted = [...liveMeetings].sort(
        (a, b) => new Date(b.scheduledStart).getTime() - new Date(a.scheduledStart).getTime()
      );
      setMeetings(sorted);
    });
    const unsubCalls = subscribeCallHistory((liveCalls) => {
      setCalls(liveCalls);
    });
    const unsubOrders = subscribeAllOrders((ords) => {
      setOrdersList(ords);
    });
    const unsubLeads = subscribeLeads((lds) => {
      setLeadsList(lds);
    });
    return () => {
      unsubMeetings();
      unsubCalls();
      unsubOrders();
      unsubLeads();
    };
  }, [reloadData]);

  const loadActivityLog = useCallback(async () => {
    setLoadingActivity(true);
    try {
      const [emails, whatsappEvs] = await Promise.all([
        getEmailLog(),
        listAllCommEvents(ordersList),
      ]);
      setEmailLogs(emails);
      setCommEvents(whatsappEvs);
    } finally {
      setLoadingActivity(false);
    }
  }, [ordersList]);

  useEffect(() => {
    if (activeSubTab === "activity") {
      void loadActivityLog();
    }
  }, [activeSubTab, loadActivityLog]);

  // Outside click closes instant call typeahead
  useEffect(() => {
    if (!emailSugOpen) return;
    const fn = (e: MouseEvent) => {
      if (emailBoxRef.current && !emailBoxRef.current.contains(e.target as Node)) setEmailSugOpen(false);
    };
    document.addEventListener("mousedown", fn);
    return () => document.removeEventListener("mousedown", fn);
  }, [emailSugOpen]);

  const instantEmailQuery = instantEmail.trim().toLowerCase();
  const emailSuggestions = (!instantEmailQuery || emailPicked)
    ? []
    : clientDirectory
        .filter((c) => c.email.includes(instantEmailQuery) || c.name.toLowerCase().includes(instantEmailQuery))
        .slice(0, 6);

  const pickEmailSuggestion = (c: DirectoryClient) => {
    setInstantEmail(c.email);
    setInstantName(c.name);
    setEmailPicked(true);
    setEmailSugOpen(false);
  };

  const filteredMeetings = useMemo(() => {
    return meetings.filter((m) => {
      if (filterStatus !== "ALL" && m.status !== filterStatus) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const matchTitle = m.title.toLowerCase().includes(q);
        const matchHost = m.hostName.toLowerCase().includes(q);
        const matchRoom = m.roomId.toLowerCase().includes(q);
        const matchPart = (m.participants || []).some(
          (p) => p.displayName.toLowerCase().includes(q) || p.email.toLowerCase().includes(q)
        );
        return matchTitle || matchHost || matchRoom || matchPart;
      }
      return true;
    });
  }, [meetings, filterStatus, search]);

  // Selection hygiene: prune off-screen/deleted meeting IDs whenever filteredMeetings changes
  useEffect(() => {
    const visible = new Set(filteredMeetings.map((m) => m.id));
    setSelectedMeetingIds((prev) => {
      const next = prev.filter((id) => visible.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [filteredMeetings]);

  // Selection hygiene for calls
  useEffect(() => {
    const visible = new Set(calls.map((c) => c.id));
    setSelectedCallIds((prev) => {
      const next = prev.filter((id) => visible.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [calls]);

  // Clear selections on sub-tab switch so hidden BatchActionBar never persists
  const switchSubTab = (tabId: CommSubTab) => {
    setActiveSubTab(tabId);
    setSelectedMeetingIds([]);
    setSelectedCallIds([]);
  };

  const openCreateScheduleModal = (presetDate?: string) => {
    setEditingMeeting(null);
    setFormTitle("");
    setFormDesc("");
    setFormDate(presetDate || getLocalDateString());
    setFormTime("14:00");
    setFormDuration(30);
    setFormTimezone(localTz);
    setFormParticipants("");
    setFormPasscode(generatePasscode());
    setFormWaitingRoom(true);
    setFormAuthReq(true);
    setFormAiSummary(true);
    setFormRecording(false);
    setScheduleModalOpen(true);
  };

  const openEditScheduleModal = (m: MeetingRecord) => {
    const tz = m.timezone || localTz;
    const { date, time } = utcIsoToWallDateTime(m.scheduledStart, tz);
    setEditingMeeting(m);
    setFormTitle(m.title);
    setFormDesc(m.description || "");
    setFormDate(date);
    setFormTime(time);
    setFormDuration(m.durationMinutes || 30);
    setFormTimezone(tz);
    setFormParticipants(
      (m.participants || [])
        .filter((p) => p.role !== "host")
        .map((p) => p.email)
        .join(", ")
    );
    setFormPasscode(m.passcode || "");
    setFormWaitingRoom(Boolean(m.waitingRoomEnabled));
    setFormAuthReq(Boolean(m.authenticationRequired));
    setFormAiSummary(m.aiSummaryEnabled !== false);
    setFormRecording(Boolean(m.recordingEnabled));
    setScheduleModalOpen(true);
  };

  const openFreshInstantCallModal = (prefill?: { email?: string; name?: string; type?: "video" | "voice" }) => {
    setInstantEmail(prefill?.email || "");
    setInstantName(prefill?.name || "");
    setInstantType(prefill?.type || "video");
    setEmailPicked(Boolean(prefill?.email));
    setEmailSugOpen(false);
    setEmailSugIdx(0);
    setInstantCallModalOpen(true);
  };

  const schedulePreviewText = useMemo(() => {
    if (!formDate || !formTime) return "";
    try {
      const utcIso = wallTimeToUtcIso(formDate, formTime, formTimezone);
      const dt = new Date(utcIso);
      const targetStr = dt.toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: formTimezone,
      });
      if (formTimezone === localTz) return `Scheduled for ${targetStr} (${formTimezone})`;
      const studioStr = dt.toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: localTz,
      });
      return `${targetStr} (${formTimezone}) · Your local time: ${studioStr} (${localTz})`;
    } catch {
      return "";
    }
  }, [formDate, formTime, formTimezone, localTz]);

  const parsedTokenPreview = useMemo(() => parseParticipantEmails(formParticipants), [formParticipants]);

  const handleScheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim() || !formDate || !formTime) {
      toast.error("Please fill in the meeting title, date, and start time.");
      return;
    }

    const { validEmails, invalidTokens } = parseParticipantEmails(formParticipants);
    if (invalidTokens.length > 0) {
      toast.error(`Please enter valid email addresses (invalid: ${invalidTokens.join(", ")})`);
      return;
    }

    setSavingMeeting(true);
    try {
      const startIso = wallTimeToUtcIso(formDate, formTime, formTimezone);
      const endIso = new Date(new Date(startIso).getTime() + formDuration * 60000).toISOString();
      const origin = window.location.origin;
      const hostName = user?.displayName || editingMeeting?.hostName || "Social Kon10 Studio";
      const hostEmail = user?.email || editingMeeting?.hostEmail || ADMIN_EMAILS[0] || "socialkon10@gmail.com";

      const directoryByEmail = new Map(clientDirectory.map((c) => [c.email.toLowerCase(), c]));
      const existingByEmail = new Map(
        (editingMeeting?.participants || []).map((p) => [p.email.toLowerCase(), p])
      );

      const nextParticipants = validEmails.map((email) => {
        const existing = existingByEmail.get(email);
        if (existing) return existing;
        const dir = directoryByEmail.get(email);
        return {
          id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          meetingId: editingMeeting?.id || "",
          email,
          displayName: dir?.name || email.split("@")[0],
          role: "participant" as const,
          status: "invited" as const,
        };
      });

      if (editingMeeting) {
        const hostParts = (editingMeeting.participants || []).filter((p) => p.role === "host");
        const mergedParticipants = [...hostParts, ...nextParticipants];
        const nextStatus = editingMeeting.status === "cancelled" ? "scheduled" : editingMeeting.status;
        await updateMeeting(editingMeeting.id, {
          title: formTitle.trim(),
          description: formDesc.trim(),
          status: nextStatus,
          scheduledStart: startIso,
          scheduledEnd: endIso,
          durationMinutes: formDuration,
          timezone: formTimezone,
          passcode: formPasscode.trim() || undefined,
          waitingRoomEnabled: formWaitingRoom,
          authenticationRequired: formAuthReq,
          allowGuests: !formAuthReq,
          recordingEnabled: formRecording,
          aiSummaryEnabled: formAiSummary,
          participants: mergedParticipants,
        });

        const timeChanged = editingMeeting.scheduledStart !== startIso || editingMeeting.status === "cancelled";
        let emailedCount = 0;
        let threadCount = 0;

        if (timeChanged && validEmails.length > 0) {
          const joinUrl = `${origin}/meet/${editingMeeting.roomId}`;
          for (const p of nextParticipants) {
            void sendEmail(
              meetingRescheduledEmail({
                to: p.email,
                recipientName: p.displayName,
                title: formTitle.trim(),
                description: formDesc.trim(),
                scheduledStart: startIso,
                durationMinutes: formDuration,
                timezone: formTimezone,
                roomId: editingMeeting.roomId,
                passcode: formPasscode.trim() || undefined,
                hostName,
                joinUrl,
              })
            );
            emailedCount++;

            const matchingOrders = ordersList.filter((o) => o.email?.toLowerCase() === p.email.toLowerCase());
            for (const o of matchingOrders) {
              try {
                await postMessage(
                  o.id,
                  "studio",
                  `📅 Studio updated meeting "${formTitle.trim()}" to ${new Date(startIso).toLocaleString(undefined, {
                    timeZone: formTimezone,
                    dateStyle: "medium",
                    timeStyle: "short",
                  })} (${formTimezone}).\n\n🔑 Meeting Code: ${editingMeeting.roomId}\n🚀 Join Link: ${joinUrl}${
                    formPasscode.trim() ? `\n🔒 Passcode PIN: ${formPasscode.trim()}` : ""
                  }`,
                  "Social Kon10 Studio"
                );
                threadCount++;
              } catch {
                // non-blocking
              }
            }
          }
        }

        const extra = [
          emailedCount > 0 ? `${emailedCount} invitee email${emailedCount > 1 ? "s" : ""} queued` : "",
          threadCount > 0 ? `${threadCount} project thread${threadCount > 1 ? "s" : ""} updated` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        toast.success(`Meeting "${formTitle.trim()}" updated${extra ? ` · ${extra}` : ""}`);
      } else {
        const newM = await createMeeting({
          title: formTitle.trim(),
          description: formDesc.trim(),
          hostId: user?.uid || "admin",
          hostName,
          hostEmail,
          type: formType,
          status: "scheduled",
          scheduledStart: startIso,
          scheduledEnd: endIso,
          durationMinutes: formDuration,
          timezone: formTimezone,
          passcode: formPasscode.trim() || undefined,
          waitingRoomEnabled: formWaitingRoom,
          authenticationRequired: formAuthReq,
          meetingLocked: false,
          allowGuests: !formAuthReq,
          recordingEnabled: formRecording,
          transcriptionEnabled: true,
          aiSummaryEnabled: formAiSummary,
          chatEnabled: true,
          reactionsEnabled: true,
          screenShareMode: formScreenShare,
          allowCamera: true,
          allowMicrophone: true,
          participants: nextParticipants,
        });

        const joinUrl = `${origin}/meet/${newM.roomId}`;
        let notifiedThreadCount = 0;
        let emailedCount = 0;

        for (const p of nextParticipants) {
          void sendEmail(
            meetingInvitationEmail({
              to: p.email,
              recipientName: p.displayName,
              title: newM.title,
              description: newM.description,
              scheduledStart: startIso,
              durationMinutes: formDuration,
              timezone: formTimezone,
              roomId: newM.roomId,
              passcode: newM.passcode,
              hostName,
              joinUrl,
            })
          );
          emailedCount++;

          const matchingOrders = ordersList.filter((o) => o.email?.toLowerCase() === p.email.toLowerCase());
          for (const o of matchingOrders) {
            try {
              await postMessage(
                o.id,
                "studio",
                `📅 Studio scheduled a meeting: "${newM.title}" for ${new Date(startIso).toLocaleString(undefined, {
                  timeZone: formTimezone,
                  dateStyle: "medium",
                  timeStyle: "short",
                })} (${formTimezone}).\n\n🔑 Meeting Code: ${newM.roomId}\n🚀 Join Link: ${joinUrl}${
                  newM.passcode ? `\n🔒 Passcode PIN: ${newM.passcode}` : ""
                }`,
                "Social Kon10 Studio"
              );
              notifiedThreadCount++;
            } catch {
              // non-blocking
            }
          }
        }

        const notes = [
          emailedCount > 0 ? `${emailedCount} email invite${emailedCount > 1 ? "s" : ""} queued` : "",
          notifiedThreadCount > 0 ? `${notifiedThreadCount} client thread${notifiedThreadCount > 1 ? "s" : ""} notified` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        toast.success(`Meeting "${newM.title}" scheduled${notes ? ` · ${notes}` : ""}`);
      }

      setScheduleModalOpen(false);
      setEditingMeeting(null);
      setFormTitle("");
      setFormDesc("");
      setFormParticipants("");
      void reloadData();
    } catch (err) {
      console.error("Schedule meeting failed:", err);
      toast.error(err instanceof Error ? err.message : "Failed to save meeting.");
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleCancelSingleMeeting = async (m: MeetingRecord) => {
    setConfirmCancelId(null);
    const ok = await runMutation(async () => {
      await updateMeeting(m.id, { status: "cancelled" });
      const guests = (m.participants || []).filter((p) => p.role !== "host" && p.email);
      for (const g of guests) {
        void sendEmail(
          meetingCancelledEmail({
            to: g.email,
            recipientName: g.displayName,
            title: m.title,
            scheduledStart: m.scheduledStart,
            timezone: m.timezone || localTz,
            hostName: m.hostName,
            portalUrl: `${window.location.origin}/client`,
          })
        );
      }
    }, `Cancelled "${m.title}"`);
    if (ok) void reloadData();
  };

  const handleStartInstantCall = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = instantEmail.trim().toLowerCase();
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      toast.error("Please enter a valid client email address.");
      return;
    }

    setStartingCall(true);
    // Open window synchronously during user click gesture to bypass browser popup blockers
    const popup = window.open("about:blank", "_blank");
    const hostEmail = user?.email || ADMIN_EMAILS[0] || "socialkon10@gmail.com";
    const hostName = user?.displayName || "Social Kon10 Studio";
    const targetName = instantName.trim() || targetEmail.split("@")[0];

    try {
      const now = new Date().toISOString();
      const end = new Date(Date.now() + 60 * 60000).toISOString();
      const title = `Instant ${instantType === "video" ? "Video" : "Voice"} Call with ${targetName}`;

      const meet = await createMeeting({
        title,
        description: "Studio initiated instant consultation session.",
        hostId: user?.uid || "admin",
        hostName,
        hostEmail,
        type: instantType === "video" ? "instant_video_call" : "instant_voice_call",
        status: "live",
        scheduledStart: now,
        scheduledEnd: end,
        durationMinutes: 60,
        timezone: localTz,
        waitingRoomEnabled: false,
        authenticationRequired: false,
        meetingLocked: false,
        allowGuests: true,
        recordingEnabled: false,
        transcriptionEnabled: true,
        aiSummaryEnabled: true,
        chatEnabled: true,
        reactionsEnabled: true,
        screenShareMode: "everyone",
        allowCamera: instantType === "video",
        allowMicrophone: true,
        participants: [
          {
            id: `p_admin_${Date.now()}`,
            meetingId: "",
            email: hostEmail,
            displayName: hostName,
            role: "host",
            status: "joined",
          },
          {
            id: `p_client_${Date.now()}`,
            meetingId: "",
            email: targetEmail,
            displayName: targetName,
            role: "participant",
            status: "invited",
          },
        ],
      });

      await recordCallHistory({
        sessionId: meet.roomId,
        callerId: user?.uid || "admin",
        callerName: hostName,
        callerEmail: hostEmail,
        recipientId: targetEmail,
        recipientName: targetName,
        recipientEmail: targetEmail,
        recipientRole: "client",
        type: instantType,
        status: "ringing",
        startedAt: now,
        durationSeconds: 0,
      });

      setInstantCallModalOpen(false);
      setInstantEmail("");
      setInstantName("");
      setEmailPicked(false);

      if (popup && !popup.closed) {
        popup.location.href = `/meet/${meet.roomId}`;
      } else {
        toast.info("Popup blocked — click to join the live call room.", {
          duration: 12000,
          action: {
            label: "Open Room →",
            onClick: () => window.open(`/meet/${meet.roomId}`, "_blank"),
          },
        });
      }
      void reloadData();
    } catch (err) {
      if (popup && !popup.closed) popup.close();
      console.error("Instant call error:", err);
      toast.error("Failed to initiate instant call.");
    } finally {
      setStartingCall(false);
    }
  };

  const handleAdmitAndJoin = async (m: MeetingRecord, waitingCount: number) => {
    const popup = window.open("about:blank", "_blank");
    try {
      await admitAllParticipants(m.id);
      toast.success(`Admitted ${waitingCount} participant(s) into "${m.title}"`);
      if (popup && !popup.closed) {
        popup.location.href = `/meet/${m.roomId}`;
      } else {
        window.location.href = `/meet/${m.roomId}`;
      }
    } catch (err) {
      if (popup && !popup.closed) popup.close();
      toast.error(err instanceof Error ? err.message : "Could not admit waiting participants.");
    }
  };

  const toggleMeetingSelection = (id: string) => {
    setSelectedMeetingIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectAllFilteredMeetings = () => setSelectedMeetingIds(filteredMeetings.map((m) => m.id));
  const clearMeetingSelection = () => setSelectedMeetingIds([]);

  const handleBatchMeetingStatus = async (status: string) => {
    const nextStatus = status as MeetingRecord["status"];
    const ok = await runMutation(
      () => setMeetingsStatus(selectedMeetingIds, nextStatus),
      `Updated ${selectedMeetingIds.length} meetings to ${nextStatus}`
    );
    if (ok) {
      clearMeetingSelection();
      void reloadData();
    }
  };

  const handleBatchMeetingDelete = async () => {
    const count = selectedMeetingIds.length;
    const ok = await runMutation(() => deleteMeetings(selectedMeetingIds), `Deleted ${count} meetings`);
    if (ok) {
      clearMeetingSelection();
      void reloadData();
    }
  };

  const handleMeetingExportCsv = () => {
    const exportData = meetings.filter((m) => selectedMeetingIds.includes(m.id));
    exportToCsv<MeetingRecord>(
      "Meetings_Export",
      [
        { key: "id", header: "Meeting ID" },
        { key: "roomId", header: "Room Code" },
        { key: "title", header: "Title" },
        { key: "hostName", header: "Host" },
        { key: "status", header: "Status" },
        { key: "scheduledStart", header: "Scheduled Start", format: (m) => m.scheduledStart || "" },
        { key: "durationMinutes", header: "Duration (Mins)", format: (m) => m.durationMinutes || 30 },
        { key: "timezone", header: "Timezone", format: (m) => m.timezone || "" },
        {
          key: "participants",
          header: "Participants",
          format: (m) => (m.participants || []).map((p) => `${p.displayName} (${p.email})`).join("; "),
        },
        { key: "createdAt", header: "Created Date", format: (m) => m.createdAt || "" },
      ],
      exportData
    );
    toast.success(`Exported ${exportData.length} meetings to CSV`);
  };

  const handleMeetingExportJson = () => {
    const exportData = meetings.filter((m) => selectedMeetingIds.includes(m.id));
    exportToJson("Meetings_Export", exportData);
    toast.success(`Exported ${exportData.length} meetings to JSON`);
  };

  const toggleCallSelection = (id: string) => {
    setSelectedCallIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectAllCalls = () => setSelectedCallIds(calls.map((c) => c.id));
  const clearCallSelection = () => setSelectedCallIds([]);

  const handleBatchCallDelete = async () => {
    const count = selectedCallIds.length;
    const ok = await runMutation(() => deleteCalls(selectedCallIds), `Deleted ${count} call logs`);
    if (ok) {
      clearCallSelection();
      void reloadData();
    }
  };

  const handleCallExportCsv = () => {
    const exportData = calls.filter((c) => selectedCallIds.includes(c.id));
    exportToCsv<CallHistoryRecord>(
      "Call_Logs_Export",
      [
        { key: "id", header: "Call ID" },
        { key: "type", header: "Call Type" },
        { key: "callerName", header: "Caller Name" },
        { key: "callerEmail", header: "Caller Email" },
        { key: "recipientName", header: "Recipient Name", format: (c) => c.recipientName || "" },
        { key: "recipientEmail", header: "Recipient Email", format: (c) => c.recipientEmail || "" },
        { key: "status", header: "Status" },
        { key: "durationSeconds", header: "Duration (Sec)", format: (c) => c.durationSeconds || 0 },
        { key: "startedAt", header: "Started At", format: (c) => c.startedAt || "" },
      ],
      exportData
    );
    toast.success(`Exported ${exportData.length} call logs to CSV`);
  };

  const handleCallExportJson = () => {
    const exportData = calls.filter((c) => selectedCallIds.includes(c.id));
    exportToJson("Call_Logs_Export", exportData);
    toast.success(`Exported ${exportData.length} call logs to JSON`);
  };

  const isAllFilteredMeetingsSelected =
    filteredMeetings.length > 0 && filteredMeetings.every((m) => selectedMeetingIds.includes(m.id));
  const isAllCallsSelected = calls.length > 0 && calls.every((c) => selectedCallIds.includes(c.id));

  /* ---------------- Calendar Computed Grid & Conflicts ---------------- */

  const conflictingMeetingIds = useMemo(() => {
    const active = meetings.filter((m) => m.status === "scheduled" || m.status === "live");
    const conflicts = new Set<string>();
    for (let i = 0; i < active.length; i++) {
      const aStart = new Date(active[i].scheduledStart).getTime();
      const aEnd = active[i].scheduledEnd
        ? new Date(active[i].scheduledEnd).getTime()
        : aStart + (active[i].durationMinutes || 30) * 60000;
      for (let j = i + 1; j < active.length; j++) {
        const bStart = new Date(active[j].scheduledStart).getTime();
        const bEnd = active[j].scheduledEnd
          ? new Date(active[j].scheduledEnd).getTime()
          : bStart + (active[j].durationMinutes || 30) * 60000;
        if (aStart < bEnd && bStart < aEnd) {
          conflicts.add(active[i].id);
          conflicts.add(active[j].id);
        }
      }
    }
    return conflicts;
  }, [meetings]);

  const meetingsByLocalDay = useMemo(() => {
    const map = new Map<string, MeetingRecord[]>();
    for (const m of meetings) {
      const dayKey = getLocalDateString(new Date(m.scheduledStart));
      const list = map.get(dayKey) || [];
      list.push(m);
      map.set(dayKey, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => new Date(a.scheduledStart).getTime() - new Date(b.scheduledStart).getTime());
    }
    return map;
  }, [meetings]);

  const calendarDays = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: { dateStr: string; dayNum: number; inMonth: boolean }[] = [];

    for (let i = 0; i < firstWeekday; i++) {
      const d = new Date(year, month, 1 - (firstWeekday - i));
      cells.push({ dateStr: getLocalDateString(d), dayNum: d.getDate(), inMonth: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      cells.push({ dateStr: getLocalDateString(dt), dayNum: d, inMonth: true });
    }
    const remainder = cells.length % 7;
    if (remainder > 0) {
      const needed = 7 - remainder;
      for (let i = 1; i <= needed; i++) {
        const dt = new Date(year, month + 1, i);
        cells.push({ dateStr: getLocalDateString(dt), dayNum: dt.getDate(), inMonth: false });
      }
    }
    return cells;
  }, [calMonth]);

  const selectedDayMeetings = useMemo(
    () => meetingsByLocalDay.get(calSelectedDate) || [],
    [meetingsByLocalDay, calSelectedDate]
  );

  /* ---------------- Client Inbox Computed Data ---------------- */

  const unreadInboxCount = useMemo(
    () => ordersList.filter(orderHasUnreadClientMessage).length,
    [ordersList]
  );

  const inboxThreads = useMemo(() => {
    const q = inboxSearch.trim().toLowerCase();
    return ordersList
      .filter((o) => {
        if (inboxFilter === "unread" && !orderHasUnreadClientMessage(o)) return false;
        if (!q) return true;
        return (
          o.name.toLowerCase().includes(q) ||
          o.email.toLowerCase().includes(q) ||
          (o.reference || o.id).toLowerCase().includes(q) ||
          (o.company || "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aUnread = orderHasUnreadClientMessage(a) ? 1 : 0;
        const bUnread = orderHasUnreadClientMessage(b) ? 1 : 0;
        if (aUnread !== bUnread) return bUnread - aUnread;
        const aTime = new Date(a.lastClientMessageAt || a.lastStudioMessageAt || a.createdAt).getTime();
        const bTime = new Date(b.lastClientMessageAt || b.lastStudioMessageAt || b.createdAt).getTime();
        return bTime - aTime;
      });
  }, [ordersList, inboxFilter, inboxSearch]);

  const selectedInboxOrder = useMemo(() => {
    if (selectedInboxOrderId) {
      const found = ordersList.find((o) => o.id === selectedInboxOrderId);
      if (found) return found;
    }
    return inboxThreads[0] || null;
  }, [selectedInboxOrderId, ordersList, inboxThreads]);

  /* ---------------- Activity Log Combined Stream ---------------- */

  const activityItems = useMemo(() => {
    const items: {
      id: string;
      channel: "EMAIL" | "WHATSAPP";
      at: string;
      title: string;
      target: string;
      detail: string;
      badge: string;
    }[] = [];

    if (activityChannel === "ALL" || activityChannel === "EMAIL") {
      emailLogs.forEach((em) => {
        items.push({
          id: `eml_${em.id}`,
          channel: "EMAIL",
          at: em.at,
          title: em.subject,
          target: em.to,
          detail: `${em.type.replace(/_/g, " ")} · ${em.via}`,
          badge: em.via === "firestore-mail-extension" ? "Queued" : "Local Log",
        });
      });
    }

    if (activityChannel === "ALL" || activityChannel === "WHATSAPP") {
      commEvents.forEach((ev, idx) => {
        items.push({
          id: `wa_${ev.id || idx}`,
          channel: "WHATSAPP",
          at: ev.at,
          title: `${ev.templateId.replace(/_/g, " ")} (${ev.clientName || ev.orderReference || ev.orderId})`,
          target: ev.toPhone,
          detail: ev.messagePreview,
          badge: ev.status,
        });
      });
    }

    const q = activitySearch.trim().toLowerCase();
    return items
      .filter((it) => {
        if (!q) return true;
        return (
          it.title.toLowerCase().includes(q) ||
          it.target.toLowerCase().includes(q) ||
          it.detail.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [emailLogs, commEvents, activityChannel, activitySearch]);

  const phoneLookupByEmail = useMemo(() => {
    const map = new Map<string, string>();
    clientDirectory.forEach((c) => {
      if (c.phone) map.set(c.email.toLowerCase(), c.phone);
    });
    return map;
  }, [clientDirectory]);

  const SUB_TABS: { id: CommSubTab; label: string; badge?: number }[] = [
    { id: "meetings", label: `Scheduled Meetings (${meetings.length})` },
    { id: "calendar", label: "Studio Calendar", badge: conflictingMeetingIds.size > 0 ? conflictingMeetingIds.size : undefined },
    { id: "inbox", label: "Client Inbox", badge: unreadInboxCount > 0 ? unreadInboxCount : undefined },
    { id: "calls", label: `Call History (${calls.length})` },
    { id: "intelligence", label: `✨ AI Intelligence (${meetings.filter((m) => m.intelligence).length})` },
    { id: "activity", label: "Activity Log" },
  ];

  return (
    <div className="space-y-6 relative">
      {/* Batch Action Bar for Meetings */}
      {activeSubTab === "meetings" && (
        <BatchActionBar
          selectedCount={selectedMeetingIds.length}
          totalCount={filteredMeetings.length}
          onClearSelection={clearMeetingSelection}
          onSelectAll={selectAllFilteredMeetings}
          statusOptions={[
            { label: "SCHEDULED", value: "scheduled" },
            { label: "LIVE", value: "live" },
            { label: "COMPLETED", value: "completed" },
            { label: "CANCELLED", value: "cancelled" },
          ]}
          onStatusChange={handleBatchMeetingStatus}
          onDelete={handleBatchMeetingDelete}
          deleteLabel="Delete Meetings"
          onExportCsv={handleMeetingExportCsv}
          onExportJson={handleMeetingExportJson}
        />
      )}

      {/* Batch Action Bar for Calls */}
      {activeSubTab === "calls" && (
        <BatchActionBar
          selectedCount={selectedCallIds.length}
          totalCount={calls.length}
          onClearSelection={clearCallSelection}
          onSelectAll={selectAllCalls}
          onDelete={handleBatchCallDelete}
          deleteLabel="Delete Call Logs"
          onExportCsv={handleCallExportCsv}
          onExportJson={handleCallExportJson}
        />
      )}

      {/* Hero Header & Instant Call Launcher */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 bg-[var(--panel)] border border-[var(--line)] rounded-2xl">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xl">🎙️</span>
            <h2 className="font-display text-base font-bold uppercase tracking-wider">
              Studio Communications &amp; Video Ops
            </h2>
          </div>
          <p className="font-meta text-[11px] text-[var(--muted)] mt-1">
            WebRTC meetings, calendar scheduling, unified client messaging, call logs, and room-grounded AI intelligence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => openFreshInstantCallModal()}
            className="btn btn-dept !py-2 !px-4 font-meta text-[10px] uppercase font-bold flex items-center gap-1.5 shadow-sm"
          >
            <span>⚡</span> Direct Instant Call
          </button>
        </div>
      </div>

      {/* Sub-Tabs Navigation Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
        <div
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap min-w-0"
          role="tablist"
          aria-label="Communications sections"
        >
          {SUB_TABS.map((t) => {
            const isSelected = activeSubTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`${baseId}-tab-${t.id}`}
                aria-selected={isSelected}
                onClick={() => switchSubTab(t.id)}
                className={`font-meta text-[10px] px-3.5 py-1.5 rounded-xl border transition-colors shrink-0 flex items-center gap-1.5 ${
                  isSelected
                    ? "bg-[var(--ink)] text-[var(--bg)] border-[var(--ink)] font-bold"
                    : "border-[var(--line)] text-[var(--muted)] hover:border-[var(--dept)] hover:text-[var(--ink)]"
                }`}
              >
                <span>{t.label}</span>
                {t.badge !== undefined && t.badge > 0 && (
                  <span
                    className={`min-w-[16px] h-[16px] px-1 rounded-full text-[8.5px] font-bold flex items-center justify-center ${
                      t.id === "calendar" ? "bg-amber-500 text-black" : "bg-rose-500 text-white"
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => openCreateScheduleModal()}
            className="btn btn-dept !py-1.5 !px-3 font-meta text-[10px] uppercase font-bold rounded-xl"
          >
            + Schedule Meeting
          </button>
        </div>
      </div>

      {/* SUB-TAB 1: MEETINGS LIST */}
      {activeSubTab === "meetings" && (
        <div role="tabpanel" aria-labelledby={`${baseId}-tab-meetings`} className="flex flex-col gap-4">
          {/* Status filter & search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap min-w-0">
              {["ALL", "scheduled", "live", "completed", "cancelled"].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setFilterStatus(s)}
                  className={`font-meta text-[9px] uppercase px-2.5 py-1 rounded-xl border transition-colors ${
                    filterStatus === s
                      ? "bg-[var(--dept)] text-[var(--on-dept)] border-[var(--dept)] font-bold"
                      : "border-[var(--line)] text-[var(--muted)]"
                  }`}
                >
                  {s}
                </button>
              ))}

              {filteredMeetings.length > 0 && (
                <label className="flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-meta text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer select-none ml-1 bg-[var(--panel)] border border-[var(--line)] rounded-xl">
                  <input
                    type="checkbox"
                    checked={isAllFilteredMeetingsSelected}
                    onChange={(e) => {
                      if (e.target.checked) selectAllFilteredMeetings();
                      else clearMeetingSelection();
                    }}
                    className="w-3.5 h-3.5 accent-[var(--dept)] rounded cursor-pointer"
                  />
                  <span>Select all ({filteredMeetings.length})</span>
                </label>
              )}
            </div>

            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search meetings by title, code, or participant…"
              className="bg-transparent border border-[var(--line)] px-3 py-1.5 text-xs outline-none focus:border-[var(--dept)] transition-colors rounded-xl w-full sm:w-64"
            />
          </div>

          {filteredMeetings.length === 0 ? (
            <div className="p-12 border border-[var(--line)] rounded-2xl text-center bg-[var(--panel)]">
              <span className="text-3xl block mb-2">📅</span>
              <p className="font-display text-sm font-bold uppercase">No meetings found</p>
              <p className="font-meta text-[10px] text-[var(--muted)] mt-1">
                Schedule a consultation or review meeting to get started.
              </p>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              {filteredMeetings.map((m) => {
                const isLive = m.status === "live";
                const isCancelled = m.status === "cancelled";
                const isCompleted = m.status === "completed";
                const waitingGuests = (m.participants || []).filter(
                  (p) => p.status === "waiting" && p.role !== "host"
                );
                const hasWaiting = waitingGuests.length > 0 && !["completed", "cancelled", "expired"].includes(m.status);
                const isChecked = selectedMeetingIds.includes(m.id);
                const share = getMeetingShareDetails(m);
                const guestEmails = (m.participants || [])
                  .filter((p) => p.role !== "host" && p.email)
                  .map((p) => p.email);
                const singlePhone =
                  guestEmails.length === 1 ? phoneLookupByEmail.get(guestEmails[0].toLowerCase()) : undefined;

                const tz = m.timezone || localTz;
                const dateStr = new Date(m.scheduledStart).toLocaleDateString(undefined, {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                  timeZone: tz,
                });
                const timeStr = new Date(m.scheduledStart).toLocaleTimeString([], {
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone: tz,
                });

                return (
                  <div
                    key={m.id}
                    className={`p-5 border rounded-2xl flex flex-col justify-between gap-4 shadow-sm transition-all ${
                      hasWaiting
                        ? "border-amber-500 bg-amber-500/5 ring-1 ring-amber-500/40"
                        : isChecked
                        ? "border-[var(--dept)] bg-[var(--dept-soft)]/60 ring-1 ring-[var(--dept)]"
                        : "border-[var(--line)] bg-[var(--panel)] hover:border-[var(--dept)]"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleMeetingSelection(m.id)}
                            className="w-3.5 h-3.5 accent-[var(--dept)] rounded cursor-pointer"
                            aria-label={`Select meeting ${m.title}`}
                          />
                          <span
                            className={`font-meta text-[8.5px] uppercase font-bold px-2 py-0.5 rounded-full border ${
                              isLive
                                ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/30 animate-pulse"
                                : m.status === "scheduled"
                                ? "bg-cyan-500/10 text-cyan-500 border-cyan-500/30"
                                : isCompleted
                                ? "bg-neutral-500/10 text-neutral-400 border-neutral-500/30"
                                : "bg-red-500/10 text-red-500 border-red-500/30"
                            }`}
                          >
                            {m.status}
                          </span>
                          {hasWaiting && (
                            <span className="font-meta text-[8.5px] uppercase font-bold px-2 py-0.5 rounded-full border bg-amber-500/20 text-amber-400 border-amber-500/50 animate-pulse">
                              🔔 {waitingGuests.length} Waiting in Lobby
                            </span>
                          )}
                          {conflictingMeetingIds.has(m.id) && (
                            <span className="font-meta text-[8.5px] uppercase font-bold px-2 py-0.5 rounded-full border bg-amber-500/15 text-amber-500 border-amber-500/40">
                              ⚠ Conflict
                            </span>
                          )}
                        </div>
                        <span className="font-meta text-[9px] text-[var(--muted)]">
                          {m.durationMinutes} mins · {tz}
                        </span>
                      </div>

                      <h3 className="font-display text-base font-bold uppercase line-clamp-1">{m.title}</h3>
                      {m.description && <p className="text-xs text-[var(--muted)] line-clamp-2 mt-1">{m.description}</p>}

                      {hasWaiting && (
                        <div className="mt-2.5 p-2.5 bg-amber-500/10 border border-amber-500/40 rounded-xl flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-meta text-[9.5px] font-bold text-amber-400 truncate">
                              ⏳ {waitingGuests.map((p) => p.displayName).join(", ")} waiting to join
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleAdmitAndJoin(m, waitingGuests.length)}
                            className="font-meta text-[9px] px-2.5 py-1 bg-amber-500 text-black font-bold rounded-lg hover:bg-amber-400 shrink-0"
                          >
                            ⚡ Admit &amp; Join
                          </button>
                        </div>
                      )}

                      <div className="mt-3 p-2.5 bg-[var(--bg)] border border-[var(--line)] rounded-xl text-[11px] space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-medium text-[var(--ink)]">
                            📅 {dateStr} at {timeStr}
                          </p>
                          <button
                            type="button"
                            onClick={async () => {
                              await runMutation(() => share.copyRoomId(), `Meeting code "${m.roomId}" copied!`);
                            }}
                            className="font-mono text-[9px] font-bold px-2 py-0.5 rounded-lg bg-[var(--dept-soft)] border border-[var(--dept)] text-[var(--dept)] hover:bg-[var(--dept)] hover:text-[var(--on-dept)] transition-colors"
                            title="Click to copy meeting code"
                          >
                            📋 {m.roomId}
                          </button>
                        </div>
                        <p className="font-meta text-[9.5px] text-[var(--muted)] truncate">
                          👥 {(m.participants || []).length > 0
                            ? m.participants.map((p) => p.displayName || p.email).join(", ")
                            : "Open invitation"}
                        </p>
                        {m.passcode && (
                          <div className="flex items-center justify-between">
                            <span className="font-meta text-[9.5px] text-[var(--muted)]">
                              🔑 Passcode: <code className="text-[var(--ink)] font-bold">{m.passcode}</code>
                            </span>
                            <button
                              type="button"
                              onClick={() => void runMutation(() => share.copyPasscode(), "Passcode copied!")}
                              className="font-meta text-[8.5px] text-[var(--muted)] hover:text-[var(--ink)]"
                            >
                              Copy PIN
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--line)]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void runMutation(() => share.copyInviteLink(), "Meeting link copied!")}
                          className="font-meta text-[9px] px-2 py-1 border border-[var(--dept)] dept-accent rounded-lg hover:bg-[var(--dept)] hover:text-[var(--on-dept)] bg-[var(--bg)] transition-colors font-bold"
                          title="Copy direct meeting join link"
                        >
                          🔗 Link
                        </button>
                        <button
                          type="button"
                          onClick={() => void runMutation(() => share.copyFullInvitation(), "Full invitation details copied!")}
                          className="font-meta text-[9px] px-2 py-1 border border-[var(--line)] rounded-lg hover:border-[var(--dept)] bg-[var(--bg)] transition-colors"
                          title="Copy full invitation text"
                        >
                          ✉️ Text
                        </button>
                        <button
                          type="button"
                          onClick={() => share.shareWhatsApp(singlePhone)}
                          className="font-meta text-[9px] px-2 py-1 border border-[var(--line)] rounded-lg hover:border-emerald-500 bg-[var(--bg)] transition-colors"
                          title={singlePhone ? `Share via WhatsApp (${singlePhone})` : "Share via WhatsApp"}
                        >
                          💬 WA
                        </button>
                        <button
                          type="button"
                          onClick={() => share.shareEmail(guestEmails)}
                          className="font-meta text-[9px] px-2 py-1 border border-[var(--line)] rounded-lg hover:border-[var(--dept)] bg-[var(--bg)] transition-colors"
                          title="Open email draft to participants"
                        >
                          📧 Email
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadCalendarIcs(m)}
                          className="font-meta text-[9px] px-2 py-1 border border-[var(--line)] rounded-lg hover:border-[var(--dept)] bg-[var(--bg)] transition-colors"
                          title="Download Calendar .ICS file"
                        >
                          📥 .ICS
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditScheduleModal(m)}
                          className="font-meta text-[9px] px-2 py-1 border border-[var(--line)] rounded-lg hover:border-[var(--dept)] bg-[var(--bg)] transition-colors"
                          title="Edit or reschedule meeting"
                        >
                          ✏️ Edit
                        </button>

                        {(m.status === "scheduled" || m.status === "live") && (
                          confirmCancelId === m.id ? (
                            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/40">
                              <button
                                type="button"
                                onClick={() => void handleCancelSingleMeeting(m)}
                                className="font-meta text-[9px] font-bold text-amber-500"
                              >
                                Confirm Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmCancelId(null)}
                                className="font-meta text-[9px] text-[var(--muted)]"
                              >
                                No
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(m.id)}
                              className="font-meta text-[9px] px-2 py-1 border border-[var(--line)] rounded-lg hover:border-amber-500 hover:text-amber-500 bg-[var(--bg)] transition-colors"
                              title="Cancel meeting and notify participants"
                            >
                              ✕ Cancel
                            </button>
                          )
                        )}

                        <RemoveButton
                          onRemove={async () => {
                            await deleteMeeting(m.id);
                          }}
                          onDone={() => {
                            setSelectedMeetingIds((prev) => prev.filter((id) => id !== m.id));
                            void reloadData();
                          }}
                        />
                      </div>

                      {isCancelled ? (
                        <button
                          type="button"
                          onClick={() => openEditScheduleModal(m)}
                          className="btn btn-ghost border border-[var(--line)] !py-1.5 !px-3 font-display text-[10px] font-bold uppercase tracking-wider rounded-xl"
                        >
                          ↻ Reschedule
                        </button>
                      ) : isCompleted ? (
                        <div className="flex items-center gap-1.5">
                          {m.intelligence && (
                            <button
                              type="button"
                              onClick={() => switchSubTab("intelligence")}
                              className="btn btn-ghost border border-[var(--dept)] !py-1.5 !px-2.5 font-meta text-[9.5px] font-bold rounded-xl"
                            >
                              ✨ Summary
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditScheduleModal(m)}
                            className="btn btn-ghost border border-[var(--line)] !py-1.5 !px-2.5 font-meta text-[9.5px] rounded-xl"
                          >
                            ↻ Follow-Up
                          </button>
                        </div>
                      ) : (
                        <a
                          href={`/meet/${m.roomId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-dept !py-1.5 !px-3 font-display text-[10px] font-bold uppercase tracking-wider shadow-sm rounded-xl"
                        >
                          🚀 Join Room →
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: INTERACTIVE STUDIO CALENDAR */}
      {activeSubTab === "calendar" && (
        <div role="tabpanel" aria-labelledby={`${baseId}-tab-calendar`} className="space-y-4">
          {conflictingMeetingIds.size > 0 && (
            <div className="p-3.5 border border-amber-500/50 bg-amber-500/10 rounded-xl flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <span>⚠️</span>
                <p className="font-meta text-[10.5px] text-amber-500 font-bold">
                  {conflictingMeetingIds.size} scheduled/live meetings have overlapping time slots. Review highlighted amber slots below.
                </p>
              </div>
            </div>
          )}

          <div className="grid lg:grid-cols-[1.5fr_1fr] gap-5">
            {/* Interactive Month Grid */}
            <div className="p-5 border border-[var(--line)] rounded-2xl bg-[var(--panel)] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCalMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))}
                    className="px-2.5 py-1 rounded-lg border border-[var(--line)] hover:border-[var(--dept)] font-meta text-[10px]"
                    aria-label="Previous month"
                  >
                    ←
                  </button>
                  <h3 className="font-display text-sm font-bold uppercase min-w-[140px] text-center">
                    {calMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setCalMonth((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))}
                    className="px-2.5 py-1 rounded-lg border border-[var(--line)] hover:border-[var(--dept)] font-meta text-[10px]"
                    aria-label="Next month"
                  >
                    →
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                      setCalSelectedDate(getLocalDateString(now));
                    }}
                    className="px-2.5 py-1 rounded-lg border border-[var(--line)] hover:border-[var(--dept)] font-meta text-[9px] uppercase"
                  >
                    Today
                  </button>
                </div>
                <span className="font-meta text-[9px] text-[var(--muted)]">
                  Grid TZ: <strong className="text-[var(--ink)]">{localTz}</strong>
                </span>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center font-meta text-[9px] uppercase text-[var(--muted)]">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                  <div key={day} className="py-1 font-bold">{day}</div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-1.5">
                {calendarDays.map((cell) => {
                  const dayMeetings = meetingsByLocalDay.get(cell.dateStr) || [];
                  const isToday = cell.dateStr === getLocalDateString();
                  const isSelected = cell.dateStr === calSelectedDate;
                  const hasConflict = dayMeetings.some((m) => conflictingMeetingIds.has(m.id));
                  return (
                    <button
                      key={cell.dateStr}
                      type="button"
                      onClick={() => setCalSelectedDate(cell.dateStr)}
                      className={`min-h-[82px] p-1.5 rounded-xl border text-left flex flex-col gap-1 transition-all ${
                        isSelected
                          ? "border-[var(--dept)] bg-[var(--dept-soft)]/50 ring-1 ring-[var(--dept)]"
                          : hasConflict
                          ? "border-amber-500/50 bg-amber-500/5"
                          : "border-[var(--line)] bg-[var(--bg)] hover:border-[var(--dept)]"
                      } ${!cell.inMonth ? "opacity-45" : ""}`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`font-meta text-[10px] font-bold px-1.5 py-0.5 rounded ${
                            isToday ? "bg-[var(--dept)] text-[var(--on-dept)]" : ""
                          }`}
                        >
                          {cell.dayNum}
                        </span>
                        {dayMeetings.length > 0 && (
                          <span className="font-meta text-[8px] text-[var(--muted)]">{dayMeetings.length}</span>
                        )}
                      </div>

                      <div className="space-y-0.5 w-full overflow-hidden">
                        {dayMeetings.slice(0, 2).map((m) => (
                          <div
                            key={m.id}
                            className={`text-[8.5px] font-meta px-1 py-0.5 rounded truncate border ${
                              conflictingMeetingIds.has(m.id)
                                ? "bg-amber-500/20 text-amber-400 border-amber-500/40"
                                : m.status === "live"
                                ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                                : m.status === "cancelled"
                                ? "bg-red-500/10 text-red-400 border-red-500/20 line-through"
                                : "bg-cyan-500/10 text-cyan-400 border-cyan-500/30"
                            }`}
                          >
                            {new Date(m.scheduledStart).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} {m.title}
                          </div>
                        ))}
                        {dayMeetings.length > 2 && (
                          <span className="font-meta text-[8px] text-[var(--muted)] block pl-1">
                            +{dayMeetings.length - 2} more
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Day Agenda */}
            <div className="p-5 border border-[var(--line)] rounded-2xl bg-[var(--panel)] flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
                  <div>
                    <p className="font-meta text-[9px] uppercase text-[var(--muted)]">Selected Date</p>
                    <h4 className="font-display text-sm font-bold uppercase">
                      {new Date(`${calSelectedDate}T12:00:00`).toLocaleDateString(undefined, {
                        weekday: "long",
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateScheduleModal(calSelectedDate)}
                    className="btn btn-dept !py-1.5 !px-3 font-meta text-[9.5px] uppercase font-bold rounded-xl"
                  >
                    + Book Day
                  </button>
                </div>

                {selectedDayMeetings.length === 0 ? (
                  <div className="py-10 text-center border border-dashed border-[var(--line)] rounded-xl bg-[var(--bg)]">
                    <p className="font-display text-xs font-bold uppercase">Open Schedule</p>
                    <p className="font-meta text-[10px] text-[var(--muted)] mt-1">No meetings booked on this day.</p>
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                    {selectedDayMeetings.map((m) => (
                      <div
                        key={m.id}
                        className={`p-3 rounded-xl border bg-[var(--bg)] space-y-2 ${
                          conflictingMeetingIds.has(m.id) ? "border-amber-500" : "border-[var(--line)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-meta text-[9px] font-bold uppercase text-[var(--dept)]">
                            {new Date(m.scheduledStart).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · {m.durationMinutes}m
                          </span>
                          <span className="font-meta text-[8.5px] uppercase px-1.5 py-0.5 rounded border border-[var(--line)] text-[var(--muted)]">
                            {m.status}
                          </span>
                        </div>
                        <p className="font-display text-xs font-bold uppercase">{m.title}</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditScheduleModal(m)}
                            className="font-meta text-[9px] px-2 py-0.5 rounded border border-[var(--line)] hover:border-[var(--dept)]"
                          >
                            ✏️ Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadCalendarIcs(m)}
                            className="font-meta text-[9px] px-2 py-0.5 rounded border border-[var(--line)] hover:border-[var(--dept)]"
                          >
                            📥 .ICS
                          </button>
                          {m.status !== "cancelled" && (
                            <a
                              href={`/meet/${m.roomId}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-dept !py-0.5 !px-2 font-meta text-[9px] rounded ml-auto"
                            >
                              Open Room →
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: UNIFIED CLIENT INBOX (Project Threads + WhatsApp) */}
      {activeSubTab === "inbox" && (
        <div
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-inbox`}
          className="grid lg:grid-cols-[320px_1fr] gap-4 items-start"
        >
          {/* Left: Thread Directory */}
          <div className="p-4 border border-[var(--line)] rounded-2xl bg-[var(--panel)] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-xs font-bold uppercase">Project Threads</h3>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setInboxFilter("all")}
                  className={`font-meta text-[9px] px-2 py-0.5 rounded-lg border ${
                    inboxFilter === "all"
                      ? "bg-[var(--dept)] text-[var(--on-dept)] border-[var(--dept)] font-bold"
                      : "border-[var(--line)] text-[var(--muted)]"
                  }`}
                >
                  All ({ordersList.length})
                </button>
                <button
                  type="button"
                  onClick={() => setInboxFilter("unread")}
                  className={`font-meta text-[9px] px-2 py-0.5 rounded-lg border ${
                    inboxFilter === "unread"
                      ? "bg-rose-500 text-white border-rose-500 font-bold"
                      : "border-[var(--line)] text-[var(--muted)]"
                  }`}
                >
                  Unread ({unreadInboxCount})
                </button>
              </div>
            </div>

            <input
              type="search"
              value={inboxSearch}
              onChange={(e) => setInboxSearch(e.target.value)}
              placeholder="Search client, email, or order ref…"
              className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-1.5 text-xs rounded-xl outline-none focus:border-[var(--dept)]"
            />

            <div className="space-y-1.5 max-h-[520px] overflow-y-auto pr-1">
              {inboxThreads.length === 0 ? (
                <p className="p-6 text-center font-meta text-[10px] text-[var(--muted)]">
                  No matching client threads.
                </p>
              ) : (
                inboxThreads.map((o) => {
                  const isUnread = orderHasUnreadClientMessage(o);
                  const isActive = selectedInboxOrder?.id === o.id;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setSelectedInboxOrderId(o.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors ${
                        isActive
                          ? "border-[var(--dept)] bg-[var(--dept-soft)]/50"
                          : "border-[var(--line)] bg-[var(--bg)] hover:border-[var(--dept)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-xs font-bold uppercase truncate flex items-center gap-1.5">
                          {isUnread && <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />}
                          {o.name}
                        </span>
                        <span className="font-mono text-[8.5px] text-[var(--muted)] shrink-0">
                          {o.reference || `#${o.id.slice(0, 6)}`}
                        </span>
                      </div>
                      <p className="font-meta text-[9px] text-[var(--muted)] truncate mt-0.5">{o.email}</p>
                      <div className="flex items-center justify-between mt-1.5 font-meta text-[8.5px] text-[var(--muted)]">
                        <span className="uppercase">{o.status}</span>
                        <span>
                          {new Date(o.lastClientMessageAt || o.lastStudioMessageAt || o.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Live Thread + WhatsApp Quick Drawer */}
          <div className="p-5 border border-[var(--line)] rounded-2xl bg-[var(--panel)] space-y-4">
            {!selectedInboxOrder ? (
              <div className="p-12 text-center">
                <span className="text-3xl block mb-2">💬</span>
                <p className="font-display text-sm font-bold uppercase">Select a client thread</p>
                <p className="font-meta text-[10px] text-[var(--muted)] mt-1">
                  Reply to order messages, upload assets, or launch an instant call or WhatsApp follow-up.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-display text-sm font-bold uppercase">{selectedInboxOrder.name}</h3>
                      <span className="font-mono text-[9px] px-2 py-0.5 rounded bg-[var(--bg)] border border-[var(--line)]">
                        {selectedInboxOrder.reference || selectedInboxOrder.id}
                      </span>
                    </div>
                    <p className="font-meta text-[10px] text-[var(--muted)] mt-0.5">
                      {selectedInboxOrder.email}
                      {selectedInboxOrder.company ? ` · ${selectedInboxOrder.company}` : ""} · Status: {selectedInboxOrder.status}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        openFreshInstantCallModal({
                          email: selectedInboxOrder.email,
                          name: selectedInboxOrder.name,
                          type: "video",
                        })
                      }
                      className="btn btn-dept !py-1.5 !px-3 font-meta text-[9.5px] rounded-xl"
                    >
                      📞 Instant Call
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowInboxWhatsApp((v) => !v)}
                      className="btn btn-ghost border border-[var(--line)] !py-1.5 !px-3 font-meta text-[9.5px] rounded-xl"
                    >
                      {showInboxWhatsApp ? "Hide WhatsApp" : "💬 WhatsApp"}
                    </button>
                    <button
                      type="button"
                      onClick={() => window.dispatchEvent(new CustomEvent("sk-admin-tab", { detail: "Orders" }))}
                      className="btn btn-ghost border border-[var(--line)] !py-1.5 !px-3 font-meta text-[9.5px] rounded-xl"
                    >
                      Open Orders →
                    </button>
                  </div>
                </div>

                {showInboxWhatsApp && <WhatsAppPanel order={selectedInboxOrder} />}

                <MessageThread
                  orderId={selectedInboxOrder.id}
                  from="studio"
                  author="Social Kon10 Studio"
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 4: CALL HISTORY */}
      {activeSubTab === "calls" && (
        <div role="tabpanel" aria-labelledby={`${baseId}-tab-calls`} className="p-6 border border-[var(--line)] rounded-2xl bg-[var(--panel)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-bold uppercase">Instant Voice &amp; Video Call Logs</h3>
              <span className="font-meta text-[9px] text-[var(--muted)]">{calls.length} live entries</span>
            </div>

            {calls.length > 0 && (
              <label className="flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-meta text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer select-none bg-[var(--bg)] border border-[var(--line)] rounded-xl">
                <input
                  type="checkbox"
                  checked={isAllCallsSelected}
                  onChange={(e) => {
                    if (e.target.checked) selectAllCalls();
                    else clearCallSelection();
                  }}
                  className="w-3.5 h-3.5 accent-[var(--dept)] rounded cursor-pointer"
                />
                <span>Select all ({calls.length})</span>
              </label>
            )}
          </div>

          <div className="border border-[var(--line)] rounded-xl divide-y divide-[var(--line)] bg-[var(--bg)] text-xs">
            {calls.length === 0 ? (
              <p className="p-8 text-center text-[var(--muted)]">No instant calls placed yet.</p>
            ) : (
              calls.map((c) => {
                const isChecked = selectedCallIds.includes(c.id);
                const { isInbound, counterpartyName, counterpartyEmail } = resolveCallCounterparty(c, ADMIN_EMAILS);
                const durLabel = formatDurationSeconds(c.durationSeconds);

                return (
                  <div
                    key={c.id}
                    className={`p-3.5 flex flex-wrap items-center justify-between gap-3 transition-colors ${
                      isChecked ? "bg-[var(--dept-soft)]/60" : ""
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleCallSelection(c.id)}
                        className="w-3.5 h-3.5 accent-[var(--dept)] rounded cursor-pointer shrink-0"
                        aria-label={`Select call with ${counterpartyName}`}
                      />
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-base">{c.type === "video" ? "🎥" : "📞"}</span>
                          <span className="font-bold truncate">{counterpartyName}</span>
                          <span
                            className={`font-meta text-[8px] uppercase font-bold px-1.5 py-0.5 rounded border ${
                              isInbound
                                ? "text-cyan-400 border-cyan-500/30 bg-cyan-500/10"
                                : "text-emerald-400 border-emerald-500/30 bg-emerald-500/10"
                            }`}
                          >
                            {isInbound ? "↙ Inbound" : "↗ Outbound"}
                          </span>
                          <span
                            className={`font-meta text-[8.5px] px-2 py-0.5 rounded border ${
                              c.status === "completed" || c.status === "accepted"
                                ? "text-emerald-500 border-emerald-500/30"
                                : c.status === "missed" || c.status === "declined" || c.status === "cancelled"
                                ? "text-rose-500 border-rose-500/30"
                                : "text-amber-500 border-amber-500/30"
                            }`}
                          >
                            {c.status}
                          </span>
                          {durLabel && (
                            <span className="font-meta text-[8.5px] text-[var(--muted)]">{durLabel}</span>
                          )}
                        </div>
                        <p className="font-meta text-[9px] text-[var(--muted)] truncate">
                          {new Date(c.startedAt).toLocaleString()} · {counterpartyEmail}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openFreshInstantCallModal({
                            email: counterpartyEmail,
                            name: counterpartyName,
                            type: c.type,
                          })
                        }
                        className="font-meta text-[9px] px-3 py-1 border border-[var(--dept)] dept-accent rounded-lg hover:bg-[var(--dept)] hover:text-[var(--on-dept)] transition-colors"
                      >
                        Call Back ↻
                      </button>
                      <RemoveButton
                        onRemove={async () => {
                          await deleteCallHistory(c.id);
                        }}
                        onDone={() => {
                          setSelectedCallIds((prev) => prev.filter((id) => id !== c.id));
                          void reloadData();
                        }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 5: AI INTELLIGENCE & TRANSCRIPTS */}
      {activeSubTab === "intelligence" && (
        <div role="tabpanel" aria-labelledby={`${baseId}-tab-intelligence`} className="space-y-4">
          {meetings.filter((m) => m.intelligence).length === 0 ? (
            <div className="p-12 border border-[var(--line)] rounded-xl text-center bg-[var(--panel)]">
              <span className="text-3xl block mb-2">✨</span>
              <p className="font-display text-sm font-bold uppercase">No AI Summaries Generated Yet</p>
              <p className="font-meta text-[10px] text-[var(--muted)] mt-1">
                During or after a meeting, launch the &quot;AI Meeting Notes&quot; panel inside the meeting room to generate structured decisions and action items from real room chat, proofing notes, and agenda items.
              </p>
            </div>
          ) : (
            meetings
              .filter((m) => m.intelligence)
              .map((m) => {
                const intel = m.intelligence!;
                const copyMarkdown = () => {
                  const md = [
                    `# ${m.title}`,
                    `Generated: ${new Date(intel.generatedAt).toLocaleString()}`,
                    ``,
                    `## Executive Summary`,
                    intel.summary,
                    ``,
                    `## Key Points`,
                    ...(intel.keyPoints || []).map((k) => `- ${k}`),
                    ``,
                    `## Key Decisions`,
                    ...(intel.decisions || []).map((d) => `- ${d}`),
                    ``,
                    `## Action Items`,
                    ...(intel.actionItems || []).map((a) => `- ${a.task} (${a.assignee || "Unassigned"} · ${a.dueDate || "TBD"})`),
                  ].join("\n");
                  void runMutation(() => copyTextSafe(md), "Markdown brief copied!");
                };
                return (
                  <div key={m.id} className="p-6 border border-[var(--line)] rounded-xl bg-[var(--panel)] space-y-4 shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="font-display text-base font-bold uppercase">✨ {m.title}</h3>
                        <span className="font-meta text-[9px] text-[var(--muted)]">
                          Generated {new Date(intel.generatedAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={copyMarkdown}
                          className="font-meta text-[9px] px-2.5 py-1 border border-[var(--line)] rounded-lg hover:border-[var(--dept)]"
                        >
                          📋 Copy Brief
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void runMutation(
                              () => generateMeetingIntelligence(m.id, m.title),
                              "AI summary refreshed from room data!"
                            )
                          }
                          className="font-meta text-[9px] px-2.5 py-1 border border-[var(--dept)] dept-accent rounded-lg hover:bg-[var(--dept)] hover:text-[var(--on-dept)]"
                        >
                          🔄 Refresh
                        </button>
                      </div>
                    </div>

                    <div className="p-4 bg-[var(--bg)] border border-[var(--line)] rounded-lg text-xs space-y-2">
                      <p className="font-display font-bold uppercase dept-accent text-[11px]">Executive Summary</p>
                      <p className="text-[var(--muted)] leading-relaxed">{intel.summary}</p>
                    </div>

                    <div className="grid sm:grid-cols-2 gap-4 text-xs">
                      <div className="p-4 bg-[var(--bg)] border border-[var(--line)] rounded-lg space-y-2">
                        <p className="font-display font-bold uppercase text-emerald-600 text-[11px]">Key Decisions</p>
                        <ul className="list-disc pl-4 space-y-1 text-[var(--muted)]">
                          {(intel.decisions || []).map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="p-4 bg-[var(--bg)] border border-[var(--line)] rounded-lg space-y-2">
                        <p className="font-display font-bold uppercase text-amber-600 text-[11px]">Action Items</p>
                        <div className="space-y-1.5">
                          {(intel.actionItems || []).map((act, i) => (
                            <div key={i} className="p-2 border border-[var(--line)] rounded bg-[var(--panel)]">
                              <p className="font-bold text-[var(--ink)]">{act.task}</p>
                              <p className="font-meta text-[9px] text-[var(--muted)]">
                                Assignee: {act.assignee || "Unassigned"} · Due: {act.dueDate || "TBD"}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
          )}
        </div>
      )}

      {/* SUB-TAB 6: OUTBOUND ACTIVITY LOG (Email + WhatsApp) */}
      {activeSubTab === "activity" && (
        <div role="tabpanel" aria-labelledby={`${baseId}-tab-activity`} className="p-6 border border-[var(--line)] rounded-2xl bg-[var(--panel)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-bold uppercase">Outbound Email &amp; WhatsApp Audit Log</h3>
              <p className="font-meta text-[9.5px] text-[var(--muted)] mt-0.5">
                Every transactional email queued and WhatsApp outreach opened/prepared from Studio Admin.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(["ALL", "EMAIL", "WHATSAPP"] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setActivityChannel(ch)}
                  className={`font-meta text-[9px] px-2.5 py-1 rounded-xl border ${
                    activityChannel === ch
                      ? "bg-[var(--dept)] text-[var(--on-dept)] border-[var(--dept)] font-bold"
                      : "border-[var(--line)] text-[var(--muted)]"
                  }`}
                >
                  {ch}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void loadActivityLog()}
                disabled={loadingActivity}
                className="font-meta text-[9px] px-2.5 py-1 rounded-xl border border-[var(--line)] hover:border-[var(--dept)]"
              >
                {loadingActivity ? "Refreshing…" : "🔄 Refresh"}
              </button>
            </div>
          </div>

          <input
            type="search"
            value={activitySearch}
            onChange={(e) => setActivitySearch(e.target.value)}
            placeholder="Filter by recipient, phone, subject, or message…"
            className="w-full sm:w-80 bg-[var(--bg)] border border-[var(--line)] px-3 py-1.5 text-xs rounded-xl outline-none focus:border-[var(--dept)]"
          />

          <div className="border border-[var(--line)] rounded-xl divide-y divide-[var(--line)] bg-[var(--bg)] text-xs">
            {activityItems.length === 0 ? (
              <p className="p-8 text-center text-[var(--muted)]">
                {loadingActivity ? "Loading communication audit log…" : "No outbound activity logged yet."}
              </p>
            ) : (
              activityItems.map((it) => (
                <div key={it.id} className="p-3.5 flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`font-meta text-[8.5px] font-bold uppercase px-2 py-0.5 rounded border ${
                          it.channel === "EMAIL"
                            ? "text-cyan-400 border-cyan-500/30 bg-cyan-500/10"
                            : "text-emerald-400 border-emerald-500/30 bg-emerald-500/10"
                        }`}
                      >
                        {it.channel === "EMAIL" ? "✉️ Email" : "💬 WhatsApp"}
                      </span>
                      <span className="font-bold truncate">{it.title}</span>
                      <span className="font-meta text-[8.5px] px-1.5 py-0.5 rounded border border-[var(--line)] text-[var(--muted)]">
                        {it.badge}
                      </span>
                    </div>
                    <p className="font-meta text-[9.5px] text-[var(--muted)] truncate">
                      To: <strong className="text-[var(--ink)]">{it.target}</strong> · {it.detail}
                    </p>
                  </div>
                  <span className="font-meta text-[9px] text-[var(--muted)] shrink-0">
                    {new Date(it.at).toLocaleString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* NATIVE DIALOG 1: SCHEDULE / EDIT MEETING */}
      <StudioDialog
        open={scheduleModalOpen}
        onClose={() => setScheduleModalOpen(false)}
        titleId={scheduleTitleId}
        maxWidthClass="max-w-xl"
      >
        <div className="p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
            <h3 id={scheduleTitleId} className="font-display text-base font-bold uppercase">
              {editingMeeting ? `Edit / Reschedule (${editingMeeting.roomId})` : "Schedule Studio Meeting"}
            </h3>
            <button
              type="button"
              onClick={() => setScheduleModalOpen(false)}
              className="text-[var(--muted)] hover:text-[var(--ink)] p-1"
              aria-label="Close modal"
            >
              ✕
            </button>
          </div>

          <form onSubmit={handleScheduleSubmit} className="space-y-4 text-xs">
            <div>
              <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">
                Meeting Title *
              </label>
              <input
                type="text"
                required
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="e.g. Brand Identity Kickoff & Vector Review"
                className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
              />
            </div>

            <div>
              <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">
                Description / Agenda
              </label>
              <textarea
                rows={2}
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                placeholder="Outline key review goals or items to discuss…"
                className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
              />
            </div>

            {clientDirectory.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold">
                    Quick-Select Client from Orders &amp; Leads
                  </label>
                  <span className="font-meta text-[8.5px] text-[var(--muted)]">Click client to toggle invitee</span>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 bg-[var(--bg)] border border-[var(--line)] rounded-lg">
                  {clientDirectory.map((c) => {
                    const selectedSet = new Set(parsedTokenPreview.validEmails);
                    const isSelected = selectedSet.has(c.email.toLowerCase());
                    return (
                      <button
                        key={c.email}
                        type="button"
                        onClick={() => {
                          const currentTokens = formParticipants
                            .split(/[,;\n]+/)
                            .map((s) => s.trim())
                            .filter(Boolean);
                          if (isSelected) {
                            const updated = currentTokens
                              .filter((s) => s.toLowerCase() !== c.email.toLowerCase())
                              .join(", ");
                            setFormParticipants(updated);
                          } else {
                            const updated = [...currentTokens, c.email].join(", ");
                            setFormParticipants(updated);
                            if (!formTitle.trim()) {
                              setFormTitle(`${c.name} — Studio Design & Strategy Review`);
                            }
                          }
                        }}
                        className={`font-meta text-[9px] px-2.5 py-1 rounded-md border flex items-center gap-1.5 transition-all ${
                          isSelected
                            ? "bg-[var(--dept)] text-[var(--on-dept)] border-[var(--dept)] font-bold shadow-sm"
                            : "bg-[var(--panel)] text-[var(--ink)] border-[var(--line)] hover:border-[var(--dept)]"
                        }`}
                      >
                        <span>{isSelected ? "✓" : "+"}</span>
                        <span className="font-medium">{c.name}</span>
                        <span className="opacity-70 text-[8px]">({c.info})</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">
                Invite Participants (Comma-Separated Emails)
              </label>
              <input
                type="text"
                value={formParticipants}
                onChange={(e) => setFormParticipants(e.target.value)}
                placeholder="e.g. client@brand.com, artdirector@studio.com"
                className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
              />
              {parsedTokenPreview.invalidTokens.length > 0 ? (
                <p className="font-meta text-[8.5px] text-red-500 mt-1">
                  ⚠ Invalid email format: {parsedTokenPreview.invalidTokens.join(", ")}
                </p>
              ) : (
                <p className="font-meta text-[8.5px] text-[var(--muted)] mt-1">
                  ℹ️ Sends email invitations automatically &amp; syncs with matching client order portals.
                </p>
              )}
            </div>

            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">Date *</label>
                <input
                  type="date"
                  required
                  value={formDate}
                  onChange={(e) => setFormDate(e.target.value)}
                  className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
                />
              </div>

              <div>
                <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">Start Time *</label>
                <input
                  type="time"
                  required
                  value={formTime}
                  onChange={(e) => setFormTime(e.target.value)}
                  className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
                />
              </div>

              <div>
                <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">Duration</label>
                <select
                  value={formDuration}
                  onChange={(e) => setFormDuration(Number(e.target.value))}
                  className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
                >
                  <option value={15}>15 mins</option>
                  <option value={30}>30 mins</option>
                  <option value={45}>45 mins</option>
                  <option value={60}>60 mins (1 hr)</option>
                  <option value={90}>90 mins</option>
                </select>
              </div>
            </div>

            {schedulePreviewText && (
              <p className="font-meta text-[9.5px] text-[var(--dept)] bg-[var(--dept-soft)]/40 border border-[var(--dept)]/30 px-3 py-1.5 rounded-lg">
                🕒 {schedulePreviewText}
              </p>
            )}

            <div className="grid sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">Timezone</label>
                <select
                  value={formTimezone}
                  onChange={(e) => setFormTimezone(e.target.value)}
                  className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)] text-xs"
                >
                  {(() => {
                    const intlAny = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
                    const allZones: string[] =
                      typeof intlAny.supportedValuesOf === "function"
                        ? intlAny.supportedValuesOf("timeZone")
                        : [localTz];
                    const others = allZones.filter((z) => z !== localTz).sort();
                    return [localTz, ...others].map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ));
                  })()}
                </select>
              </div>

              <div>
                <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">
                  Meeting Passcode
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={formPasscode}
                    onChange={(e) => setFormPasscode(e.target.value)}
                    placeholder="Optional PIN"
                    className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
                  />
                  <button
                    type="button"
                    onClick={() => setFormPasscode(generatePasscode())}
                    className="px-2.5 py-1 border border-[var(--line)] rounded font-meta text-[9px]"
                    title="Generate new passcode"
                  >
                    🎲
                  </button>
                </div>
              </div>
            </div>

            <div className="pt-2 border-t border-[var(--line)] space-y-2">
              <span className="font-meta text-[9px] uppercase font-bold text-[var(--muted)] block">
                Security &amp; Intelligence Controls
              </span>
              <div className="grid sm:grid-cols-2 gap-2">
                <label className="flex items-center gap-2 p-2 border border-[var(--line)] rounded bg-[var(--bg)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formWaitingRoom}
                    onChange={(e) => setFormWaitingRoom(e.target.checked)}
                    className="accent-[var(--dept)]"
                  />
                  <span>Waiting Room Enabled</span>
                </label>
                <label className="flex items-center gap-2 p-2 border border-[var(--line)] rounded bg-[var(--bg)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formAiSummary}
                    onChange={(e) => setFormAiSummary(e.target.checked)}
                    className="accent-[var(--dept)]"
                  />
                  <span>AI Meeting Intelligence</span>
                </label>
                <label className="flex items-center gap-2 p-2 border border-[var(--line)] rounded bg-[var(--bg)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formRecording}
                    onChange={(e) => setFormRecording(e.target.checked)}
                    className="accent-[var(--dept)]"
                  />
                  <span>Host Local Recording (.webm)</span>
                </label>
                <label className="flex items-center gap-2 p-2 border border-[var(--line)] rounded bg-[var(--bg)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formAuthReq}
                    onChange={(e) => setFormAuthReq(e.target.checked)}
                    className="accent-[var(--dept)]"
                  />
                  <span>Require Sign-In Auth</span>
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-4 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={() => setScheduleModalOpen(false)}
                className="font-meta text-[10px] text-[var(--muted)] hover:text-[var(--ink)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingMeeting}
                className="btn btn-dept !py-2 !px-5 font-display text-xs font-bold uppercase tracking-wider"
              >
                {savingMeeting
                  ? "Saving…"
                  : editingMeeting
                  ? "Save & Notify Attendees"
                  : "Confirm & Schedule"}
              </button>
            </div>
          </form>
        </div>
      </StudioDialog>

      {/* NATIVE DIALOG 2: INSTANT CALL */}
      <StudioDialog
        open={instantCallModalOpen}
        onClose={() => setInstantCallModalOpen(false)}
        titleId={instantTitleId}
        maxWidthClass="max-w-md"
      >
        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
            <h3 id={instantTitleId} className="font-display text-base font-bold uppercase">
              Instant {instantType === "video" ? "Video" : "Voice"} Call
            </h3>
            <button
              type="button"
              onClick={() => setInstantCallModalOpen(false)}
              className="text-[var(--muted)] hover:text-[var(--ink)] p-1"
              aria-label="Close modal"
            >
              ✕
            </button>
          </div>

          <form onSubmit={handleStartInstantCall} className="space-y-4 text-xs">
            <div ref={emailBoxRef} className="relative">
              <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1" htmlFor="instant-email">
                Client Email Address *
              </label>
              <input
                id="instant-email"
                type="email"
                required
                autoComplete="off"
                value={instantEmail}
                onChange={(e) => {
                  setInstantEmail(e.target.value);
                  setEmailPicked(false);
                  setEmailSugIdx(0);
                  setEmailSugOpen(true);
                }}
                onFocus={() => setEmailSugOpen(true)}
                onKeyDown={(e) => {
                  if (!emailSuggestions.length) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setEmailSugIdx((i) => (i + 1) % emailSuggestions.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setEmailSugIdx((i) => (i - 1 + emailSuggestions.length) % emailSuggestions.length);
                  } else if (e.key === "Enter" && emailSugOpen) {
                    e.preventDefault();
                    pickEmailSuggestion(emailSuggestions[emailSugIdx]);
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setEmailSugOpen(false);
                  }
                }}
                placeholder="client@domain.com"
                role="combobox"
                aria-expanded={emailSugOpen && emailSuggestions.length > 0}
                aria-controls="instant-email-suggestions"
                aria-autocomplete="list"
                className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
              />
              {emailSugOpen && emailSuggestions.length > 0 && (
                <div
                  id="instant-email-suggestions"
                  role="listbox"
                  aria-label="Matching clients"
                  className="absolute left-0 right-0 top-full mt-1.5 z-20 bg-[var(--panel)] border border-[var(--line-strong)] rounded-xl shadow-2xl overflow-hidden"
                >
                  <p className="font-meta text-[8px] uppercase tracking-wider text-[var(--muted)] px-3 pt-2 pb-1">
                    From your clients — select to autofill
                  </p>
                  {emailSuggestions.map((c, i) => (
                    <button
                      key={c.email}
                      type="button"
                      role="option"
                      aria-selected={i === emailSugIdx}
                      onMouseEnter={() => setEmailSugIdx(i)}
                      onClick={() => pickEmailSuggestion(c)}
                      className={`w-full text-left px-3 py-2 flex items-center gap-2.5 border-t border-[var(--line)] transition-colors ${
                        i === emailSugIdx ? "bg-[var(--dept-soft)]" : "hover:bg-[var(--dept-soft)]"
                      }`}
                    >
                      <span className="w-6 h-6 rounded-full bg-[var(--dept)] text-[var(--on-dept)] flex items-center justify-center font-meta text-[9px] font-bold shrink-0">
                        {c.name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[11.5px] font-semibold truncate">{c.email}</span>
                        <span className="block font-meta text-[8.5px] text-[var(--muted)] truncate">
                          {c.name} · {c.info}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {emailSugOpen && instantEmailQuery.includes("@") && !emailPicked && emailSuggestions.length === 0 && clientDirectory.length > 0 && (
                <p className="font-meta text-[8.5px] text-[var(--muted)] mt-1">
                  No matching client — this will start a call with a new contact.
                </p>
              )}
            </div>

            <div>
              <label className="font-meta text-[9px] text-[var(--muted)] uppercase font-bold block mb-1">
                Client Name (Optional)
              </label>
              <input
                type="text"
                value={instantName}
                onChange={(e) => setInstantName(e.target.value)}
                placeholder="e.g. Alex Henderson"
                className="w-full bg-[var(--bg)] border border-[var(--line)] px-3 py-2 rounded outline-none focus:border-[var(--dept)]"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setInstantType("video")}
                className={`flex-1 py-2 rounded border font-meta text-[10px] uppercase font-bold transition-colors ${
                  instantType === "video" ? "bg-[var(--dept)] text-[var(--on-dept)] border-[var(--dept)]" : "border-[var(--line)]"
                }`}
              >
                🎥 Video Call
              </button>
              <button
                type="button"
                onClick={() => setInstantType("voice")}
                className={`flex-1 py-2 rounded border font-meta text-[10px] uppercase font-bold transition-colors ${
                  instantType === "voice" ? "bg-[var(--dept)] text-[var(--on-dept)] border-[var(--dept)]" : "border-[var(--line)]"
                }`}
              >
                📞 Voice Call
              </button>
            </div>

            <p className="font-meta text-[9px] text-[var(--muted)]">
              The client will receive an animated incoming call alert with ringtone in their portal and can accept immediately.
            </p>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={() => setInstantCallModalOpen(false)}
                className="font-meta text-[10px] text-[var(--muted)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={startingCall}
                className="btn btn-dept !py-2 !px-5 font-display text-xs font-bold uppercase tracking-wider"
              >
                {startingCall ? "Dialing…" : "Start Call →"}
              </button>
            </div>
          </form>
        </div>
      </StudioDialog>
    </div>
  );
}
