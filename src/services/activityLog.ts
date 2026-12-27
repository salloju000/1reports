import type { ActivityKind, ActivityRecord } from "../types";

/** What the Activity page narrows its list to; it lives in the address (see readActivityFilters). */
export type ActivityFilters = {
  kind?: ActivityKind;
  /** A report's id. */
  item?: string;
  period?: "today" | "7" | "30" | "since";
  /** With "since": the first day to show, as yyyy-mm-dd. */
  from?: string;
};

/** The day something happened on this computer's calendar, as yyyy-mm-dd: what a person means by "that day". */
export function localDay(value: string | Date) {
  const date = new Date(value);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** "Today" with its date beside it; for other days the weekday leads. */
export function dayTitle(day: string) {
  // Noon, so that a clock change can't move it to another day.
  const date = new Date(`${day}T12:00:00`), now = new Date(), yesterday = new Date();
  yesterday.setDate(now.getDate() - 1);
  const weekday = date.toLocaleDateString("en-IN", { weekday: "long" });
  const rest = date.toLocaleDateString("en-IN", { day: "numeric", month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  const near = day === localDay(now) ? "Today" : day === localDay(yesterday) ? "Yesterday" : "";
  return near ? { title: near, detail: `${weekday}, ${rest}` } : { title: weekday, detail: rest };
}

function firstDay(filters: ActivityFilters, now: Date) {
  if (filters.period === "since") return filters.from ?? "";
  if (filters.period === undefined) return "";
  const date = new Date(now);
  // "Last 7 days" counts today as one of them.
  if (filters.period !== "today") date.setDate(date.getDate() - Number(filters.period) + 1);
  return localDay(date);
}

export function filterActivity(events: ActivityRecord[], filters: ActivityFilters, now = new Date()) {
  const first = firstDay(filters, now);
  return events.filter(event => (!filters.kind || event.kind === filters.kind) &&
    (!filters.item || event.reportId === filters.item) && (!first || localDay(event.at) >= first));
}

/** The same thing done to the same report several times in a row, newest first; usually just once. */
export type ActivityRun = { key: string; events: ActivityRecord[] };
export type ActivityDay = { day: string; total: number; failed: number; runs: ActivityRun[] };

/** The events by day, newest first, with repeats that follow one another folded together. */
export function activityDays(events: ActivityRecord[]): ActivityDay[] {
  const days: ActivityDay[] = [];
  for (const event of [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const day = localDay(event.at);
    let current = days.at(-1);
    if (current?.day !== day) days.push(current = { day, total: 0, failed: 0, runs: [] });
    current.total++;
    if (event.kind === "run-failed") current.failed++;
    const run = current.runs.at(-1);
    const last = run?.events[0];
    if (run && last?.reportId === event.reportId && last.kind === event.kind && last.source === event.source) {
      run.events.push(event);
      // Named after its oldest event, so a new repeat joining at the top doesn't make it a different row.
      run.key = event.id;
    } else current.runs.push({ key: event.id, events: [event] });
  }
  return days;
}

/** Reads the filters from the address, leaving out anything that isn't one (an old link, a typing mistake). */
export function readActivityFilters(params: URLSearchParams, events: ActivityRecord[], kinds: string[]): ActivityFilters {
  const kind = params.get("kind"), item = params.get("item"), period = params.get("period"), from = params.get("from");
  return {
    ...(kind && kinds.includes(kind) ? { kind: kind as ActivityKind } : {}),
    ...(item && events.some(event => event.reportId === item) ? { item } : {}),
    ...(period && ["today", "7", "30", "since"].includes(period) ? { period: period as ActivityFilters["period"] } : {}),
    ...(period === "since" && from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? { from } : {}),
  };
}
