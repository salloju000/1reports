import { useEffect, useState } from "react";
import { admin, alertKindName, shortTime, type AlertList, type HubAlert } from "./admin";

const checkEvery = 60_000;
const changed = "hub-alerts-changed";
/** Tells the bell at once that an alert was reviewed, instead of at its next check. */
export const alertsChanged = () => window.dispatchEvent(new Event(changed));

/** The alerts waiting to be reviewed, asked for every minute while the page is in view. Undefined until the first answer. */
export function useAlerts(enabled: boolean) {
  const [list, setList] = useState<AlertList>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      // Nothing to say when this fails: the page itself reports connection problems, and the next check is soon.
      admin.alerts().then(next => { if (current && Array.isArray(next?.alerts)) setList(next); }, () => undefined);
    };
    check();
    const timer = window.setInterval(check, checkEvery);
    document.addEventListener("visibilitychange", check);
    window.addEventListener(changed, check);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener(changed, check);
    };
  }, [enabled]);
  return list;
}

const seenKey = "1reports-alerts-seen-v1";
/** Who is looking, as a short code: the record outlives signing out, so it doesn't keep the email itself. */
const viewerKey = (viewer: string) => {
  let code = 5381;
  for (const letter of viewer.trim().toLowerCase()) code = (Math.imul(code, 33) ^ letter.codePointAt(0)!) >>> 0;
  return code.toString(36);
};
function readSeen(): Record<string, number> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(seenKey) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}

/**
 * How many alerts are new since this person last opened the bell in this browser; `open` is whether it is open now.
 * Seen is not reviewed: the alerts still wait in Security. One that happens again has a later time, so it is new again.
 */
export function useUnseenAlerts(list: AlertList | undefined, viewer: string, open: boolean) {
  const key = viewerKey(viewer);
  const [seen, setSeen] = useState(readSeen);
  const seenAt = Number(seen[key]) || 0;
  const newest = Math.max(0, ...(list?.alerts ?? []).map(alert => Date.parse(alert.lastAt) || 0));
  useEffect(() => {
    if (!open || newest <= seenAt) return;
    const next = { ...readSeen(), [key]: newest };
    setSeen(next);
    try { window.localStorage.setItem(seenKey, JSON.stringify(next)); } catch { /* remembered until the page is reloaded */ }
  }, [open, newest, seenAt, key]);
  if (!list) return 0;
  const unseen = list.alerts.filter(alert => Date.parse(alert.lastAt) > seenAt).length;
  // The list stops at the newest ones: when all of those are new, the total says how many there are.
  return unseen === list.alerts.length ? list.waiting : unseen;
}

/** An alert as a headline. */
export function alertTitle(alert: Pick<HubAlert, "kind" | "subject" | "subjectName">) {
  const name = alert.subjectName || "Someone";
  switch (alert.kind) {
    case "account-locked": return `${name}'s account was locked`;
    case "failures-from-address": return `Many failed sign-ins from ${alert.subject}`;
    case "administrator-new-place": return `${name} signed in somewhere new`;
    case "many-addresses": return `${name} is signed in from several places`;
    case "role-granted": return `${name} was given an administration role`;
    case "reports-unavailable": return "Reports were unavailable";
    default: return alertKindName(alert.kind);
  }
}

/** Where the alert's own record is: the person's sign-ins, the log entries it is about, or the system's health. */
export function alertLink(alert: Pick<HubAlert, "kind" | "subject" | "subjectName">) {
  switch (alert.kind) {
    case "failures-from-address": return `#/audit?${new URLSearchParams({ group: "sign-in", search: alert.subject })}`;
    case "role-granted": return `#/audit?${new URLSearchParams({ group: "people", search: alert.subjectName ?? "" })}`;
    case "reports-unavailable": return "#/admin";
    default: return `#/sessions?${new URLSearchParams({ person: alert.subject })}`;
  }
}

/** "Today, 5:32 pm", or how often and since when for something that kept happening. */
export const alertTimes = (alert: Pick<HubAlert, "count" | "firstAt" | "lastAt">) => alert.count > 1
  ? `${alert.count} times, last ${shortTime(alert.lastAt)}` : shortTime(alert.lastAt);

