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

