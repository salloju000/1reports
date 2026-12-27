import { sendJson } from "./api";

/** Parameters saved under a name for one report. The values are what a run submits, with a marker for a date that moves. */
export type SavedSet = {
  id: string; name: string; values: Record<string, unknown>; shared: boolean;
  /** Who shared it, when that is someone else. */
  by: string | null;
  mine: boolean; canChange: boolean;
};
export type NewSet = Pick<SavedSet, "name" | "values" | "shared">;

/**
 * Dates that move with the day a set is used. The server knows the same markers (server/SavedSets.cs, MovingDate)
 * and accepts them only in a saved set, never in a run.
 */
export const movingDates = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "7-days-ago", label: "7 days ago" },
  { key: "month-start", label: "First day of this month" },
  { key: "month-end", label: "Last day of this month" },
  { key: "last-month-start", label: "First day of last month" },
  { key: "last-month-end", label: "Last day of last month" },
] as const;
export type MovingKey = typeof movingDates[number]["key"];

const marker = /^@([a-z0-9-]+)(T.+)?$/;
const two = (value: number) => String(value).padStart(2, "0");

function dayOf(key: MovingKey, now: Date) {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  // Day 0 is the last day of the month before, whatever its length.
  const date = key === "today" ? new Date(year, month, day)
    : key === "yesterday" ? new Date(year, month, day - 1)
    : key === "7-days-ago" ? new Date(year, month, day - 7)
    : key === "month-start" ? new Date(year, month, 1)
    : key === "month-end" ? new Date(year, month + 1, 0)
    : key === "last-month-start" ? new Date(year, month - 1, 1)
    : new Date(year, month, 0);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function read(value: string) {
  const [, key, time = ""] = marker.exec(value) ?? [];
  const known = movingDates.find(date => date.key === key);
  return known && { ...known, time };
}

/** The date a marker stands for on this day, on this computer's calendar. Anything else comes back as it is. */
export function resolveMoving(value: string, now = new Date()) {
  const date = read(value);
  return date ? dayOf(date.key, now) + date.time : value;
}

/** A marker in words, "Yesterday" or "Yesterday, 06:00"; undefined for anything else. */
export function movingLabel(value: string) {
  const date = read(value);
  return date && date.label + (date.time ? `, ${date.time.slice(1, 6)}` : "");
}

/** An entered date ("2026-12-26", or with a time) as a marker that keeps its time. */
export function withMoving(value: string, key: MovingKey) {
  const time = value.indexOf("T");
  return `@${key}${time < 0 ? "" : value.slice(time)}`;
}

/** The moving date an entered one matches today, to suggest it; undefined when it matches none. */
export function suggestMoving(value: string, now = new Date()): MovingKey | undefined {
  const day = value.split("T")[0];
  return movingDates.find(date => dayOf(date.key, now) === day)?.key;
}

const route = (reportId: string, id?: string) =>
  `reports/${encodeURIComponent(reportId)}/sets${id ? `/${encodeURIComponent(id)}` : ""}`;

/** Saves a set, in place of the one with this id if there is one. */
export const saveSet = (reportId: string, set: NewSet, replaces?: string) =>
  sendJson<SavedSet>(route(reportId, replaces), replaces ? "PUT" : "POST", set);
export const removeSet = (reportId: string, id: string) => sendJson<void>(route(reportId, id), "DELETE");
