// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrystalReports } from "./CrystalReports";
import { clearLastRuns } from "../services/lastRun";
import type { SavedSet } from "../services/savedSets";

const prompt = (name: string, kind: string, extra = {}) =>
  ({ name, label: name, kind, optional: false, multiple: false, range: false, choices: [], ...extra });
const prompts = [prompt("Compnum", "Number"), prompt("From Date", "Date"), prompt("To Date", "Date")];
const month: SavedSet = { id: "s1", name: "Printing, this month", shared: false, by: null, mine: true, canChange: true,
  values: { Compnum: "50", "From Date": "@month-start", "To Date": "@today" } };
const plant: SavedSet = { id: "s2", name: "Whole plant", shared: true, by: "Meera Rao", mine: false, canChange: false,
  values: { Compnum: "50", "From Date": "2026-01-01", "To Date": "@last-month-end" } };

let runs: Record<string, unknown>[];
let changes: { method: string; path: string; body: Record<string, unknown> | null }[];
let answer: (body: Record<string, unknown> | null) => Response;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T09:30:00") });
  runs = [];
  changes = [];
  answer = body => Response.json({ id: "new", by: null, mine: true, canChange: true, ...body });
  clearLastRuns();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function open(report: object) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/csrf")) return Response.json({ token: "token" });
    if (url.endsWith("/view")) return new Response(null, { status: 204 });
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    if (url.endsWith("/render")) { runs.push(body.values); return new Response(null, { status: 429 }); }
    if (url.includes("/sets")) {
      changes.push({ method: options!.method!, path: url.split("/api/")[1], body });
      return options!.method === "DELETE" ? new Response(null, { status: 204 }) : answer(body);
    }
    return Response.json({ id: "daily", name: "Daily production", version: "v1", prompts, ...report });
  }));
  render(<CrystalReports reportId="daily" returnLabel="Back" onClose={() => {}} onActivity={() => {}} />);
  return screen.findByRole("dialog", { name: "Report parameters" });
}
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("runs a saved set with one click, with its dates worked out for today", async () => {
  const dialog = await open({ sets: [month, plant] });
  expect(within(dialog).getByText("50 · First day of this month · Today")).toBeVisible();
  expect(within(dialog).getByText("50 · 1 Jan 2026 · Last day of last month")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Run with Printing, this month" }));
  await waitFor(() => expect(runs).toEqual([{ Compnum: "50", "From Date": "2026-12-01", "To Date": "2026-12-26" }]));
  // The form shows what it ran with.
  expect(await screen.findByLabelText("From Date")).toHaveValue("2026-12-01");
  await screen.findByText(/engine is busy/i);
  fireEvent.click(screen.getByRole("button", { name: "Run with Whole plant" }));
  await waitFor(() => expect(runs[1]).toEqual({ Compnum: "50", "From Date": "2026-01-01", "To Date": "2026-11-30" }));
});

it("shows what is missing instead of running when the report has changed since", async () => {
  const dialog = await open({ prompts: [...prompts, prompt("Plantcode", "String")],
    sets: [{ ...month, values: { ...month.values, Removed: "x", Compnum: ["50"] } }] });
  fireEvent.click(within(dialog).getByRole("button", { name: "Run with Printing, this month" }));
  expect(await screen.findByText("Check the 2 highlighted parameters.")).toBeVisible();
  expect(screen.getByLabelText("From Date")).toHaveValue("2026-12-01");
  expect(screen.getByLabelText("Compnum")).toHaveAttribute("aria-invalid", "true");
  expect(runs).toEqual([]);
});

it("says so when the dates of a set are the wrong way round today", async () => {
  vi.setSystemTime(new Date("2026-12-01T09:30:00"));
  const dialog = await open({ prompts: [prompt("Period", "Date", { range: true })],
    sets: [{ ...month, values: { Period: { start: "@month-start", end: "@yesterday" } } }] });
  fireEvent.click(within(dialog).getByRole("button", { name: "Run with Printing, this month" }));
  expect(await screen.findByText("The start must come before the end.")).toBeVisible();
  expect(runs).toEqual([]);
});

it("saves the parameters, suggesting the dates that move", async () => {
  const dialog = await open({ sets: [], canShare: false });
  expect(within(dialog).queryByText("Saved parameters")).not.toBeInTheDocument();
  // Nothing is saved until the parameters are complete.
  fireEvent.click(within(dialog).getByRole("button", { name: "Save these parameters" }));
  expect(screen.queryByRole("dialog", { name: "Save parameters" })).not.toBeInTheDocument();
  fill("Compnum", "50"); fill("From Date", "2026-12-25"); fill("To Date", "2026-12-10");
  fireEvent.click(within(dialog).getByRole("button", { name: "Save these parameters" }));

  const save = await screen.findByRole("dialog", { name: "Save parameters" });
  expect(within(save).getByLabelText("From Date")).toHaveDisplayValue("Yesterday");
  expect(within(save).getByLabelText("To Date")).toHaveDisplayValue("Always 10 Dec 2026");
  expect(within(save).queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.click(within(save).getByRole("button", { name: "Save" }));
  expect(await within(save).findByText("Enter a name.")).toBeVisible();
  fireEvent.change(within(save).getByLabelText(/^Name/), { target: { value: " Yesterday's run " } });
  fireEvent.change(within(save).getByLabelText("To Date"), { target: { value: "today" } });
  fireEvent.click(within(save).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Save parameters" })).not.toBeInTheDocument());
  expect(changes).toEqual([{ method: "POST", path: "reports/daily/sets",
    body: { name: "Yesterday's run", values: { Compnum: "50", "From Date": "@yesterday", "To Date": "@today" }, shared: false } }]);
  expect(within(dialog).getByRole("button", { name: "Run with Yesterday's run" })).toBeVisible();
  expect(runs).toEqual([]);
});

it("replaces a set saved under the same name, and keeps it shared", async () => {
  const dialog = await open({ canShare: true, prompts: [prompt("At", "DateTime"), prompt("Period", "Date", { range: true })],
    sets: [{ ...month, shared: true }] });
  fill("At", "2026-12-25T06:00"); fill("From", "2026-11-01"); fill("To", "2026-11-30");
  fireEvent.click(within(dialog).getByRole("button", { name: "Save these parameters" }));
  const save = await screen.findByRole("dialog", { name: "Save parameters" });
  expect(within(save).getByRole("checkbox")).not.toBeChecked();
  fireEvent.change(within(save).getByLabelText(/^Name/), { target: { value: "printing,  this month" } });
  expect(within(save).getByRole("checkbox")).toBeChecked();
  fireEvent.click(within(save).getByRole("button", { name: "Replace" }));
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toEqual({ method: "PUT", path: "reports/daily/sets/s1", body: { name: "printing,  this month", shared: true,
    values: { At: "@yesterdayT06:00", Period: { start: "@last-month-start", end: "@last-month-end" } } } });
});

it("keeps the dialog open and explains when the server refuses", async () => {
  answer = () => Response.json({ errors: { name: ["You already have a saved set with this name."] } }, { status: 400 });
  const dialog = await open({ sets: [] });
  fill("Compnum", "50"); fill("From Date", "2026-12-01"); fill("To Date", "2026-12-26");
  fireEvent.click(within(dialog).getByRole("button", { name: "Save these parameters" }));
  const save = await screen.findByRole("dialog", { name: "Save parameters" });
  fireEvent.change(within(save).getByLabelText(/^Name/), { target: { value: "Taken" } });
  fireEvent.click(within(save).getByRole("button", { name: "Save" }));
  expect(await within(save).findByText("You already have a saved set with this name.")).toBeVisible();
  expect(within(save).getByRole("button", { name: "Save" })).toBeEnabled();
});

it("asks before removing a set, and offers it only for those the person may change", async () => {
  const dialog = await open({ sets: [month, plant] });
  expect(within(dialog).queryByRole("button", { name: "Remove Whole plant" })).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove Printing, this month" }));
  const confirm = await screen.findByRole("dialog", { name: "Remove saved parameters" });
  expect(changes).toEqual([]);
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(within(dialog).queryByText("Printing, this month")).not.toBeInTheDocument());
  expect(changes).toEqual([{ method: "DELETE", path: "reports/daily/sets/s1", body: null }]);
  expect(within(dialog).getByText("Whole plant")).toBeVisible();
});

it("offers no saving when the server doesn't know about saved sets", async () => {
  const dialog = await open({});
  expect(within(dialog).queryByRole("button", { name: "Save these parameters" })).not.toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "View" })).toBeEnabled();
});
