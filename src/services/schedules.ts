import { useEffect, useState } from "react";
import { ApiError, apiRequest, readJson, sendJson } from "./api";
import { movingDates, resolveMoving } from "./savedSets";

export type Frequency = "daily" | "weekly" | "monthly";
/** When a schedule runs. The day is 0 for daily, 0 (Sunday) to 6 for weekly and 1 to 31 for monthly, 31 being the last. */
export type Timing = { frequency: Frequency; day: number; time: string };
export type ScheduledRun = {
  id: string; at: string; status: "waiting" | "ready" | "failed"; reason: string | null; opened: boolean;
  /** The parameters it was made with; null until it has been started. */
  values: Record<string, unknown> | null;
};
export type Schedule = Timing & {
  id: string; reportId: string;
  /** Null when the person can't open the report any more. */
  reportName: string | null; category: string | null;
  nextRunAt: string; values: Record<string, unknown>;
  prompts: { name: string; label: string; kind: string; multiple: boolean; range: boolean }[];
  /** The newest first. */
  runs: ScheduledRun[];
};
export type NewSchedule = Timing & { reportId: string; values: Record<string, unknown> };

const changed = "hub-schedules-changed";
/** Tells the sidebar at once that a report was opened or a schedule removed, instead of at its next check. */
export const schedulesChanged = () => window.dispatchEvent(new Event(changed));

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const path = (id: string) => `schedules/${encodeURIComponent(id)}`;
export const schedules = {
  list: () => readJson<Schedule[]>("schedules"),
  /** Adds a schedule, or changes the one with this id. */
  save: (schedule: NewSchedule, id?: string) =>
    sendJson<{ id: string }>(id ? path(id) : "schedules", id ? "PUT" : "POST", { ...schedule, timeZone: timeZone() }),
  remove: (id: string) => sendJson<void>(path(id), "DELETE").then(schedulesChanged),
  again: (id: string) => sendJson<void>(`${path(id)}/run`, "POST"),
  async file(runId: string) {
    const response = await apiRequest(`schedules/runs/${encodeURIComponent(runId)}/file`, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw ApiError.from(response);
    const file = await response.blob();
    schedulesChanged();
    return file;
  },
};

/** How many scheduled reports have one ready that wasn't opened yet, asked for every minute while the page is in view. */
export function useNewReports(enabled: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      // Nothing to say when this fails: the page itself reports connection problems, and the next check is soon.
      readJson<{ count: number }>("schedules/new").then(next => { if (current) setCount(Number(next?.count) || 0); }, () => undefined);
    };
    check();
    const timer = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener(changed, check);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener(changed, check);
    };
  }, [enabled]);
  return count;
}

export const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ordinal = (day: number) => `${day}${day > 10 && day < 14 ? "th" : ["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
/** "7:00 am" for "07:00". */
export function timeText(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "am" : "pm"}`;
}
/** "Every day at 7:00 am", "Every Monday at…", "On the 1st of every month at…". */
export function timingText({ frequency, day, time }: Timing) {
  const when = frequency === "daily" ? "Every day" : frequency === "weekly" ? `Every ${weekdays[day]}`
    : day >= 31 ? "On the last day of every month" : `On the ${ordinal(day)} of every month`;
  return `${when} at ${timeText(time)}`;
}

/** The next time after now, as the server works it out (ScheduleTime.Next). */
export function nextTime({ frequency, day, time }: Timing, now = new Date()) {
  const [hours, minutes] = time.split(":").map(Number);
  for (let ahead = 0; ; ahead++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, hours, minutes);
    const falls = frequency === "daily" || (frequency === "weekly" ? at.getDay() === day
      : at.getDate() === Math.min(day, new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate()));
    if (falls && at > now) return at;
  }
}

const markers = new RegExp(`^@(${movingDates.map(date => date.key).join("|")})(T.+)?$`);
const texts = (value: unknown): string[] => typeof value === "string" ? [value]
  : value && typeof value === "object" ? Object.values(value).flatMap(texts) : [];
/** The moving dates used in these values: "yesterday", "month-start"… */
export const datesUsed = (values: unknown) => new Set(texts(values).map(text => markers.exec(text)?.[1]).filter(Boolean));

/**
 * The values with their moving dates worked out for a day, as the server does for a scheduled run (MovingDate.Resolve):
 * on the 1st, this month up to yesterday is the whole month before.
 */
export function valuesOn<T>(values: T, day: Date): T {
  const used = datesUsed(values);
  const month = day.getDate() === 1 && used.has("yesterday") && !used.has("today")
    ? new Date(day.getFullYear(), day.getMonth() - 1, 1) : day;
  const replace = (value: unknown): unknown => typeof value === "string" ? resolveMoving(value, value.startsWith("@month-start") ? month : day)
    : Array.isArray(value) ? value.map(replace)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]))
    : value;
  return replace(values) as T;
}

const reasons: Record<string, string> = {
  "no-access": "You can't open this report any more.",
  "report-missing": "The report wasn't available when it was due.",
  "account-restricted": "An administrator has stopped your account running reports.",
  "parameters-changed": "The report's parameters have changed. Choose Change and fill them in again.",
  "timeout": "The report took too long.",
  "datasource-unavailable": "The report's database could not be reached.",
  "datasource-needs-setup": "An administrator still needs to connect the report to its database.",
  "datasource-signin-failed": "The report's saved database login is no longer accepted. Contact your administrator.",
};
export const failureText = (reason: string | null) => reasons[reason ?? ""] ?? "The report could not be made.";
