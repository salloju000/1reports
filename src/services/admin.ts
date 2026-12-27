import { readJson as read, sendJson as send } from "./api";
import { localDay } from "./activityLog";
import type { RoleKey } from "./roles";

export type SessionStatus = "active" | "idle" | "expired" | "ended";
export type Session = {
  id: string; userId: string; status: SessionStatus;
  createdAt: string; lastActiveAt: string; expiresAt: string;
  endedAt: string | null; endReason: string | null;
  /** The administrator who ended it, when it was someone else. */
  endedBy: string | null;
  ipAddress: string | null; browser: string | null; platform: string | null; device: string | null;
  /** The session this very page is using. */
  current: boolean;
};
export type SessionPerson = {
  id: string; fullName: string; email: string; userName: string;
  administrator: boolean; role: RoleKey; active: boolean; department: string | null;
};
export type SessionList = { now: string; idleMinutes: number; people: SessionPerson[]; sessions: Session[] };
export type FailedSignIn = { id: number; at: string; detail: string | null; ipAddress: string | null };
export type SignInHistory = { now: string; person: SessionPerson; sessions: Session[]; failures: FailedSignIn[] };
export type AuditEvent = {
  id: number; at: string; kind: string; actorId: string | null; actorName: string | null;
  targetType: string | null; targetId: string | null; targetName: string | null; detail: string | null; ipAddress: string | null;
};
export type AuditPage = { total: number; more: boolean; events: AuditEvent[] };

/** Something that deserves a look. The same thing happening again before it is reviewed raises its count. */
export type HubAlert = {
  id: number; kind: string; subject: string; subjectName: string | null; detail: string | null;
  firstAt: string; lastAt: string; count: number; reviewedAt: string | null; reviewedByName: string | null;
};
export type AlertList = { waiting: number; alerts: HubAlert[] };
export type OverviewDay = { date: string; signIns: number; people: number; failed: number; total: number };
export type AdminOverview = {
  now: string; days: number;
  /** When sign-ins started being recorded; null while there are none. */
  recordedSince: string | null;
  people: {
    total: number; active: number; inactive: number; added: number; signedIn: number; usingNow: number;
    deactivated: number; invited: number; suspended: number; restricted: number;
  };
  series: OverviewDay[];
  alerts: number;
  health: {
    checkedAt: string | null; startedAt: string; version: string | null; builtAt: string | null;
    database: { ok: boolean; milliseconds: number | null };
    /** `starting`: how many files have been read, while they are read for the first time after a restart. */
    reports: { ok: boolean; count: number; scannedAt: string | null; starting: { read: number; total: number } | null };
    runs: { completed: number; failed: number };
  };
  events: AuditEvent[];
};
export type UnusualSession = Pick<Session, "id" | "userId" | "createdAt" | "lastActiveAt" | "ipAddress" | "browser" | "platform" | "device"> & {
  /** How many addresses the person is signed in from, when that is what is unusual. */
  addresses: number | null;
  /** "New device", "New address" or both, for an administrator somewhere they haven't been. */
  newPlace: string | null;
};
export type SecurityReport = {
  now: string; waiting: number; alerts: HubAlert[]; reviewed: HubAlert[];
  failures: {
    day: number; week: number;
    addresses: { address: string; count: number; lastAt: string }[];
    latest: { id: number; at: string; userId: string | null; name: string | null; detail: string | null; ipAddress: string | null }[];
  };
  people: SessionPerson[];
  locked: { userId: string; until: string }[];
  suspended: { userId: string; until: string; reason: string | null }[];
  restricted: { userId: string; reason: string | null }[];
  unusual: UnusualSession[];
};

export const admin = {
  /** The offset makes the server's days this computer's days. */
  overview: (days: number) => read<AdminOverview>(`admin/overview?days=${days}&offset=${-new Date().getTimezoneOffset()}`),
  security: () => read<SecurityReport>("admin/security"),
  alerts: () => read<AlertList>("admin/alerts"),
  review: (id: number) => send<HubAlert>(`admin/alerts/${id}/review`, "POST"),
  sessions: () => read<SessionList>("admin/sessions"),
  history: (user: string) => read<SignInHistory>(`admin/users/${encodeURIComponent(user)}/history`),
  endSession: (id: string) => send<void>(`admin/sessions/${encodeURIComponent(id)}/end`, "POST"),
  endAllSessions: (user: string) =>
    send<{ ended: number }>(`admin/users/${encodeURIComponent(user)}/sessions/end`, "POST"),
  audit: (query: Record<string, string>) => {
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
    return read<AuditPage>(`admin/audit${params.size ? `?${params}` : ""}`);
  },
};

export const personName = (person: Pick<SessionPerson, "fullName" | "email">) => person.fullName || person.email;
export const isOpen = (session: Session) => session.status === "active" || session.status === "idle";

/** "Chrome 143, Windows", with something to say even when the browser didn't name itself. */
export const deviceName = (session: Pick<Session, "browser" | "platform">) =>
  [session.browser, session.platform].filter(Boolean).join(", ") || "Unknown device";

/** How a session ended, as the end of "…, 5:32 pm". */
export function endedHow(session: Session) {
  if (session.status === "expired") return "Expired after 8 hours";
  switch (session.endReason) {
    case "administrator": return session.endedBy ? `Signed out by ${session.endedBy}` : "Signed out from another device";
    case "password-changed": return "Ended when the password changed";
    case "account-changed": return "Ended when the account changed";
    case "deactivated": return "Ended when the account was deactivated";
    case "suspended": return "Ended when the account was suspended";
    case "replaced": return "Signed in again on the same browser";
    default: return "Signed out";
  }
}

/** Why the server closed this browser's session, for the sign-in screen; the reason comes with its refusal. */
export function sessionEndedMessage(reason?: string | null) {
  switch (reason) {
    case "administrator": return "An administrator signed you out. Sign in again to continue.";
    case "password-changed": return "Your password was changed, so you were signed out here. Sign in with the new one.";
    case "account-changed": return "Your account details changed. Sign in again to continue.";
    case "deactivated": return "Your account is no longer active. Contact your administrator.";
    case "suspended": return "Your account has been suspended. Contact your administrator.";
    default: return "Your session expired. Sign in again.";
  }
}

/** "Just now", "12 min ago", "3 h ago": for something that happened within the last day or so. */
export function ago(at: string, now: string | number | Date) {
  const minutes = Math.floor((new Date(now).getTime() - Date.parse(at)) / 60_000);
  if (minutes < 2) return "Just now";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

export const clockTime = (at: string) => new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
export const fullTime = (at: string) => new Date(at).toLocaleString("en-IN", { dateStyle: "full", timeStyle: "medium" });
/** The time alone for today, with the date before it for any other day. */
export const shortTime = (at: string) => localDay(at) === localDay(new Date()) ? clockTime(at)
  : `${new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, ${clockTime(at)}`;

/** "4 January 2027". */
export const longDate = (at: string) =>
  new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
/** The date, with the time when that isn't the start of the day: when a suspension ends. */
export function dateAndTime(at: string) {
  const date = new Date(at);
  return date.getHours() || date.getMinutes() ? `${longDate(at)}, ${clockTime(at)}` : longDate(at);
}

/** Rows by the day they happened on, keeping their order. */
export function byDay<T extends { at: string }>(rows: T[]): { day: string; rows: T[] }[] {
  const days: { day: string; rows: T[] }[] = [];
  for (const row of rows) {
    const day = localDay(row.at);
    if (days.at(-1)?.day !== day) days.push({ day, rows: [] });
    days.at(-1)!.rows.push(row);
  }
  return days;
}

/** The audit log's groups, as the server names them (AuditKind.Groups). */
export const auditGroups = [
  ["sign-in", "Sign-ins"], ["sessions", "Sessions"], ["people", "People"], ["reports", "Reports"], ["organization", "Organization"], ["security", "Security"],
] as const;

/** An audit event as a sentence: who, what they did, and to whom or what. */
export function auditSentence(event: AuditEvent): { actor: string | null; does: string; target: string | null; rest?: string } {
  const own = event.actorId !== null && event.actorId === event.targetId;
  const actor = event.actorName ?? null, target = event.targetName;
  const say = (does: string, named: string | null = target, rest?: string) => ({ actor: actor ?? "Someone", does, target: named, rest });
  switch (event.kind) {
    case "signed-in": return say("signed in", null);
    case "signed-out": return say("signed out", null);
    case "sign-in-failed": return { actor: null, does: "Failed sign-in for", target };
    case "password-changed": return say("changed their password", null);
    case "invitation-accepted": return say("accepted their invitation and chose a password", null);
    case "session-ended": return own ? say("ended one of their own sessions", null) : say("signed out", target, "on one device");
    case "sessions-ended": return own ? say("signed out their other devices", null) : say("signed out", target, "everywhere");
    case "user-created": return say("added");
    case "user-updated": return own ? say("edited their own details", null) : say("edited");
    case "role-changed": return say("changed the role of");
    case "user-activated": return say("activated");
    case "user-deactivated": return say("deactivated");
    case "user-suspended": return say("suspended");
    case "suspension-ended": return say("ended the suspension of");
    case "user-restricted": return say("restricted");
    case "restriction-removed": return say("lifted the restriction on");
    case "user-unlocked": return say("unlocked");
    case "alert-reviewed": return say("reviewed an alert", null);
    case "invitation-created": return say("made a new invitation link for");
    case "department-created": return say("added the department");
    case "department-updated": return say("edited the department");
    case "department-deleted": return say("deleted the department");
    case "report-assigned": return say("assigned the report");
    case "report-unassigned": return say("unassigned the report");
    case "report-moved": return say("moved the report");
    case "report-renamed": return say("renamed a report to");
    case "parameters-shared": return say("shared saved parameters for the report");
    case "parameters-unshared": return say("stopped sharing saved parameters for the report");
    case "report-published": return say("published the report file");
    case "database-login-saved": return say("saved the login for the database");
    case "database-login-removed": return say("removed the login for the database");
    case "organization-updated": return say("changed the organization's name or logo", null);
    default: return say(event.kind.replaceAll("-", " "));
  }
}

/** What each kind of alert is called when no one in particular is meant, as in the audit log. */
const alertKinds: Record<string, string> = {
  "account-locked": "Account locked", "failures-from-address": "Many failed sign-ins",
  "administrator-new-place": "Administrator signed in somewhere new", "many-addresses": "Signed in from several places",
  "role-granted": "Administration role given", "reports-unavailable": "Reports unavailable",
};
export const alertKindName = (kind: string) => alertKinds[kind] ?? kind.replaceAll("-", " ");

/** The line under an event. Two kinds are stored in a form the server can keep, and worded here. */
export function auditDetail(event: AuditEvent) {
  if (event.kind === "alert-reviewed" && event.detail)
    return [alertKindName(event.detail), event.targetName].filter(Boolean).join(": ");
  const until = event.kind === "user-suspended" && event.detail?.match(/^Until (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC; (.*)$/s);
  return until ? `Until ${dateAndTime(`${until[1]}T${until[2]}:00Z`)}: ${until[3]}` : event.detail;
}
