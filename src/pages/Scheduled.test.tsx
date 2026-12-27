// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App, type SessionControls } from "../App";
import type { Schedule } from "../services/schedules";

vi.mock("../components/PdfViewer", () => ({ PdfViewer: ({ url }: { url: string }) => <p>PDF {url}</p>, printPdf: vi.fn() }));

const prompt = (name: string, kind: string, extra = {}) =>
  ({ name, label: name, kind, optional: false, multiple: false, range: false, choices: [], ...extra });
const prompts = [prompt("Compnum", "Number"), prompt("From Date", "Date"), prompt("To Date", "Date")];
const run = (id: string, at: string, extra = {}) => ({ id, at, status: "ready" as const, reason: null, opened: true,
  values: { Compnum: "50", "From Date": "2026-12-25", "To Date": "2026-12-25" }, ...extra });
const daily: Schedule = { id: "d1", reportId: "daily", reportName: "Daily production", category: "Production", frequency: "daily", day: 0,
  time: "07:00", nextRunAt: "2026-12-27T07:00:00", values: { Compnum: "50", "From Date": "@yesterday", "To Date": "@yesterday" }, prompts,
  runs: [run("r2", "2026-12-26T07:01:00", { opened: false }), run("r1", "2026-12-25T07:01:00")] };

let list: Schedule[];
let sent: { method: string; path: string; body: Record<string, unknown> | null }[];
let answer: (path: string, method: string) => Response | undefined;
const session: SessionControls = { email: "asha@plant.example", administrator: false, busy: false, error: "", signOut: () => {}, onUnauthorized: () => {} };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T09:30:00") });
  list = [];
  sent = [];
  answer = () => undefined;
  URL.createObjectURL = () => "blob:report";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const path = url.split("/api/")[1], method = options?.method ?? "GET";
    if (path === "auth/csrf") return Response.json({ token: "token" });
    if (path === "workspace") return Response.json({ reports: [], favorites: [], activity: [] });
    if (method !== "GET") sent.push({ method, path, body: options?.body ? JSON.parse(String(options.body)) : null });
    const special = answer(path, method);
    if (special) return special;
    if (path === "schedules/new") return Response.json({ count: list.filter(row => row.runs.some(item => item.status === "ready" && !item.opened)).length });
    if (path === "schedules" && method === "GET") return Response.json(list);
    if (path.endsWith("/file")) { list = list.map(row => ({ ...row, runs: row.runs.map(item => ({ ...item, opened: true })) })); return new Response("%PDF-"); }
    if (path === "reports") return Response.json([
      { id: "daily", name: "Daily production", category: "Production" }, { id: "label", name: "Roll label", category: "Labels" }]);
    if (path === "reports/daily") return Response.json({ id: "daily", name: "Daily production", version: "v1", prompts });
    if (path === "reports/label") return Response.json({ id: "label", name: "Roll label", version: "v1", prompts: [], setupRequired: true });
    if (method === "DELETE") { list = []; return new Response(null, { status: 204 }); }
    return method === "GET" ? new Response(null, { status: 404 }) : Response.json({ id: "new" });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.location.hash = ""; });

function open(extra: Partial<SessionControls> = {}, hash = "#/scheduled") {
  window.location.hash = hash;
  render(<App session={{ ...session, ...extra }} />);
}
const nav = () => within(screen.getByRole("navigation", { name: "Workspace" }));

it("schedules a report with three choices", async () => {
  open();
  expect(await screen.findByText("Have your reports ready when you arrive")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Schedule a report" }));
  const dialog = await screen.findByRole("dialog", { name: "Schedule a report" });
  await within(dialog).findByRole("button", { name: /Roll label/ });
  const search = within(dialog).getByRole("searchbox", { name: "Which report?" });
  fireEvent.change(search, { target: { value: "prod daily" } });
  expect(within(dialog).queryByRole("button", { name: /Roll label/ })).not.toBeInTheDocument();
  fireEvent.keyDown(search, { key: "Enter" });

  // Every day at 7 with yesterday's data is what it starts with, and it says what that will mean.
  expect(await within(dialog).findByLabelText("From Date")).toHaveDisplayValue("Yesterday");
  expect(within(dialog).getByRole("radio", { name: "Every day" })).toBeChecked();
  expect(within(dialog).getByText(/^Next:/)).toHaveTextContent("Next: Sunday 27 December at 7:00 am, for 26 Dec 2026".replace("Sunday ", "Sunday, "));
  fireEvent.click(within(dialog).getByRole("button", { name: "Schedule" }));
  expect(await within(dialog).findByText("Enter a value.")).toBeVisible();
  expect(sent).toEqual([]);

  fireEvent.change(within(dialog).getByLabelText("Compnum"), { target: { value: "50" } });
  fireEvent.click(within(dialog).getByRole("radio", { name: "Every week" }));
  fireEvent.change(within(dialog).getByLabelText("Day"), { target: { value: "6" } });
  // The time reads the same on every computer: AM and PM, never 24 hours.
  const pick = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  expect(within(dialog).getByLabelText("Hour")).toHaveDisplayValue("7");
  expect(within(dialog).getByRole("radio", { name: "AM" })).toBeChecked();
  pick("Hour", "12");
  expect(within(dialog).getByText(/^Next:/)).toHaveTextContent("at 12:00 am");
  fireEvent.click(within(dialog).getByRole("radio", { name: "PM" }));
  expect(within(dialog).getByText(/^Next:/)).toHaveTextContent("at 12:00 pm");
  pick("Hour", "6");
  pick("Minutes", "30");
  fireEvent.change(within(dialog).getByLabelText("From Date"), { target: { value: "month-start" } });
  list = [{ ...daily, runs: [{ ...daily.runs[0], status: "waiting", values: null }] }];
  fireEvent.click(within(dialog).getByRole("button", { name: "Schedule" }));

  expect(await screen.findByText("Being made now…")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(sent).toEqual([{ method: "POST", path: "schedules", body: { reportId: "daily", frequency: "weekly", day: 6, time: "18:30",
    values: { Compnum: "50", "From Date": "@month-start", "To Date": "@yesterday" }, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } }]);
});

it("opens the newest report with one click, and the older ones below it", async () => {
  list = [daily];
  open();
  expect(await screen.findByText("Every day at 7:00 am")).toBeVisible();
  expect(await nav().findByRole("link", { name: "Scheduled, 1 new" })).toBeVisible();
  expect(screen.getByText("50 · Yesterday · Yesterday")).toBeVisible();
  const older = screen.getByRole("link", { name: /^25 Dec, 7:01 am/, hidden: true });
  expect(older).toHaveAttribute("href", "#/scheduled?open=r1");
  expect(older).toHaveTextContent("for 25 Dec 2026");

  const newest = screen.getByRole("link", { name: "Open Daily production, Today, 7:01 am, new" });
  act(() => { window.location.hash = newest.getAttribute("href")!; window.dispatchEvent(new HashChangeEvent("hashchange")); });
  expect(await screen.findByText("PDF blob:report")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Daily production" })).toBeVisible();
  expect(screen.getByRole("link", { name: "PDF" })).toHaveAttribute("download", "Daily production.pdf");
  // The sidebar stops counting it at once.
  expect(await nav().findByRole("link", { name: "Scheduled" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Back to Scheduled" }));
  expect(await screen.findByRole("link", { name: "Open Daily production, Today, 7:01 am" })).toBeVisible();
});

it("says why a report is missing and makes it again", async () => {
  list = [{ ...daily, runs: [run("r3", "2026-12-26T07:06:00", { status: "failed", reason: "timeout" }), daily.runs[1]] }];
  open();
  expect(await screen.findByText("The report took too long.")).toBeVisible();
  // Yesterday's is still there.
  expect(screen.getByRole("link", { name: "Open Daily production, 25 Dec, 7:01 am" })).toBeVisible();
  answer = path => path === "schedules/d1/run" ? new Response(null, { status: 503 }) : undefined;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("That didn't work. Check your connection and try again.")).toBeVisible();
  answer = () => undefined;
  list = [{ ...daily, runs: [{ ...daily.runs[0], status: "waiting" }, daily.runs[1]] }];
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Being made now…")).toBeVisible();
});

it("changes a schedule with everything filled in, and removes one after asking", async () => {
  list = [{ ...daily, frequency: "monthly", day: 31, time: "18:07", values: { ...daily.values, "To Date": "2026-12-31" } }];
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Change Daily production" }));
  const dialog = await screen.findByRole("dialog", { name: "Change schedule" });
  expect(await within(dialog).findByLabelText("Compnum")).toHaveValue(50);
  expect(within(dialog).getByLabelText("Day")).toHaveDisplayValue("Last day of the month");
  expect(within(dialog).getByLabelText("Hour")).toHaveDisplayValue("6");
  expect(within(dialog).getByLabelText("Minutes")).toHaveDisplayValue("07");
  expect(within(dialog).getByRole("radio", { name: "PM" })).toBeChecked();
  expect(within(dialog).getByLabelText("To Date")).toHaveDisplayValue("Always the same date…");
  expect(within(dialog).getByLabelText("To Date, date")).toHaveValue("2026-12-31");
  answer = (_, method) => method === "PUT" ? Response.json({ detail: "This schedule was running just now. Try again." }, { status: 409 }) : undefined;
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByText("This schedule was running just now. Try again.")).toBeVisible();
  answer = () => undefined;
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "schedules/d1", body: { frequency: "monthly", day: 31, time: "18:07",
    values: { Compnum: "50", "From Date": "@yesterday", "To Date": "2026-12-31" } } });

  fireEvent.click(screen.getByRole("button", { name: "Remove Daily production" }));
  const ask = await screen.findByRole("dialog", { name: "Remove schedule" });
  expect(sent.some(change => change.method === "DELETE")).toBe(false);
  fireEvent.click(within(ask).getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("Have your reports ready when you arrive")).toBeVisible();
  expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: "schedules/d1" });
});

it("explains a report that isn't ready, that is gone, or that the person has lost", async () => {
  list = [{ ...daily, reportName: null, category: null, prompts: [] }];
  open({}, "#/scheduled?open=old");
  expect(await screen.findByText("That report is no longer here. Reports are kept for 30 days.")).toBeVisible();
  expect(screen.getByText("Report no longer available")).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Open/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Change/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove Report no longer available" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Schedule a report" }));
  fireEvent.click(await screen.findByRole("button", { name: /Roll label/ }));
  expect(await screen.findByText(/still needs to connect it to its database/)).toBeVisible();
});

it("offers nothing to an account that can't run reports", async () => {
  list = [daily];
  open({ restricted: true });
  expect(await screen.findByText(/none are made for you now/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Schedule a report" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Change Daily production" })).not.toBeInTheDocument();
});
