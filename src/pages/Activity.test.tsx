// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App } from "../App";
import { activityDays, filterActivity, localDay } from "../services/activityLog";
import type { ActivityKind, ActivityRecord } from "../types";

const session = {
  email: "ana@plant.example", administrator: false, busy: false, error: "",
  signOut: () => {}, onUnauthorized: () => {},
};
const reports = [
  { id: "r1", name: "Inventory label 4x6", category: "Labels", updatedAt: "2026-12-01T00:00:00Z" },
  { id: "r2", name: "Waste output", category: "Production", updatedAt: "2026-12-01T00:00:00Z" },
];
/** A moment on this computer's clock, `days` ago. */
const at = (days: number, hour: number, minute = 0) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
};
let next = 0;
const event = (reportId: string, kind: ActivityKind, when: string) =>
  ({ reportId, interactionId: `i${next++}`, kind, at: when });
const history = () => [
  event("r1", "run-completed", at(0, 0, 9)), event("r1", "run-completed", at(0, 0, 8)), event("r1", "viewed", at(0, 0, 7)),
  event("r2", "run-failed", at(1, 15)), event("r2", "viewed", at(1, 14)),
  event("r1", "favorite-added", at(20, 9)),
];

let activity: ReturnType<typeof history>;
let answer: () => Response | Promise<Response>;
beforeEach(() => {
  activity = history();
  answer = () => Response.json({ reports, favorites: [], activity });
  window.history.replaceState(null, "", "#/activity");
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url.endsWith("/api/workspace") ? answer() : new Response(null, { status: 404 })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const filters = () => screen.getByRole("group", { name: "Filter by event" });
const days = () => screen.getAllByRole("region").map(region => region.getAttribute("aria-label"));

it("groups events by day, with each day's total and failures", async () => {
  render(<App session={session} />);
  const today = await screen.findByRole("region", { name: /^Today/ });
  expect(within(today).getByText("3 events")).toBeVisible();
  const yesterday = screen.getByRole("region", { name: /^Yesterday/ });
  expect(yesterday).toHaveTextContent("2 events, 1 failed");
  expect(within(yesterday).getByText("Failed")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Activity6");
});

it("folds repeats of the same thing into one row and unfolds their times", async () => {
  render(<App session={session} />);
  const today = await screen.findByRole("region", { name: /^Today/ });
  expect(within(today).getAllByRole("button", { name: "Inventory label 4x6" })).toHaveLength(2);
  const repeats = within(today).getByRole("button", { name: /Generated 2 times/ });
  expect(repeats).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(repeats);
  expect(repeats).toHaveAttribute("aria-expanded", "true");
  const times = within(today).getByRole("list", { name: "Generated at" });
  expect(within(times).getAllByRole("listitem").map(item => item.textContent)).toEqual(["12:09 am", "12:08 am"]);
  // Unfolding stays on this page; it doesn't open the report.
  expect(window.location.hash).toBe("#/activity");
});

it("filters by event, report and time, keeps the choice in the address, and clears it", async () => {
  render(<App session={session} />);
  await screen.findByRole("region", { name: /^Today/ });
  // Only events that occur are offered, each with its count.
  expect(within(filters()).getAllByRole("button").map(button => button.textContent))
    .toEqual(["All6", "Viewed2", "Generated2", "Failed1", "Added to favorites1"]);

  fireEvent.click(within(filters()).getByRole("button", { name: /^Failed/ }));
  await vi.waitFor(() => expect(window.location.hash).toBe("#/activity?kind=run-failed"));
  expect(days()).toEqual([expect.stringMatching(/^Yesterday/)]);
  expect(screen.getByText("1 of 6 events")).toBeVisible();

  fireEvent.click(within(filters()).getByRole("button", { name: /^All/ }));
  fireEvent.change(screen.getByLabelText("Filter by report"), { target: { value: "r1" } });
  expect(within(filters()).getByRole("button", { name: /^All/ })).toHaveTextContent("4");
  fireEvent.change(screen.getByLabelText("Filter by time"), { target: { value: "7" } });
  expect(days()).toEqual([expect.stringMatching(/^Today/)]);
  expect(window.location.hash).toBe("#/activity?item=r1&period=7");

  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(window.location.hash).toBe("#/activity");
  expect(days()).toHaveLength(3);
});

it("still filters from a chosen date", async () => {
  render(<App session={session} />);
  await screen.findByRole("region", { name: /^Today/ });
  fireEvent.change(screen.getByLabelText("Filter by time"), { target: { value: "since" } });
  const from = screen.getByLabelText("From date");
  expect(from).toHaveAttribute("max", localDay(new Date()));
  expect(days()).toHaveLength(3); // nothing hidden until a date is chosen
  fireEvent.change(from, { target: { value: localDay(at(1, 12)) } });
  expect(days()).toHaveLength(2);
});

it("opens a report and has the same filters on coming back", async () => {
  window.history.replaceState(null, "", "#/activity?kind=run-failed");
  render(<App session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "Waste output" }));
  await vi.waitFor(() => expect(window.location.hash).toBe("#/reports?report=r2"));
  await act(async () => { window.location.hash = "#/activity?kind=run-failed"; });
  expect(await screen.findByRole("button", { name: /^Failed/ })).toHaveAttribute("aria-pressed", "true");
});

it("tells an empty history apart from filters that match nothing", async () => {
  activity = [];
  render(<App session={session} />);
  expect(await screen.findByRole("heading", { name: "No activity yet" })).toBeVisible();
  expect(screen.queryByRole("group", { name: "Filter by event" })).not.toBeInTheDocument();
  cleanup();

  activity = [event("r1", "viewed", at(20, 9))];
  window.history.replaceState(null, "", "#/activity?period=today");
  render(<App session={session} />);
  expect(await screen.findByRole("heading", { name: "No activity matches these filters" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(await screen.findByRole("button", { name: "Inventory label 4x6" })).toBeVisible();
});

it("ignores filters in the address that mean nothing", async () => {
  window.history.replaceState(null, "", "#/activity?kind=nonsense&item=gone&period=never&from=soon");
  render(<App session={session} />);
  await screen.findByRole("region", { name: /^Today/ });
  expect(days()).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
});

it("explains a failure to load, with a way to try again", async () => {
  answer = () => new Response(null, { status: 500 });
  render(<App session={session} />);
  expect(await screen.findByText(/Trying again automatically/)).toBeVisible();
  answer = () => Response.json({ reports, favorites: [], activity });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: /^Today/ })).toBeVisible();
});

it("puts an event on the day it happened here, not the day it was in UTC", () => {
  const early = new Date(2026, 11, 26, 0, 30), late = new Date(2026, 11, 26, 23, 30);
  expect([early, late].map(date => localDay(date.toISOString()))).toEqual(["2026-12-26", "2026-12-26"]);
  const record = (when: Date, id: string): ActivityRecord =>
    ({ id, reportId: "r1", kind: "viewed", at: when.toISOString(), source: "server" });
  const events = [record(late, "b"), record(early, "a")];
  expect(filterActivity(events, { period: "since", from: "2026-12-26" }, late)).toHaveLength(2);
  expect(filterActivity(events, { period: "today" }, late)).toHaveLength(2);
  expect(activityDays(events)).toHaveLength(1);
});
