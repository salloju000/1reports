// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App, type SessionControls } from "../App";
import type { Diagnostics } from "../services/diagnostics";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const session: SessionControls = {
  email: "admin@plant.example", administrator: true, role: "administrator", permissions: ["view", "people", "administer"], busy: false, error: "",
  signOut: () => undefined, onUnauthorized: () => undefined,
};
const GB = 2 ** 30;
let found: Diagnostics;
let checks: number;
let tested: string[];
let answer: () => Response;
let failing: Response | undefined;

beforeEach(() => {
  [checks, tested, failing] = [0, [], undefined];
  answer = () => Response.json({ result: "accepted" });
  found = {
    now: at(0), database: { state: "working", milliseconds: 12, missing: [] },
    reports: { state: "working", count: 139, scannedAt: at(1), starting: null, overdue: false, problemCount: 0, problems: [] },
    engine: { state: "working", reason: null, milliseconds: 1840 },
    logins: { state: "working", databases: [
      { id: "plant", label: "Plantmanager", status: "saved", reports: 120 }, { id: "stock", label: "Stock", status: "server", reports: 1 }] },
    runs: { state: "working", completed: 41, failed: 0, failures: [] },
    schedules: { state: "working", total: 6, late: 0, stuck: 0, failed: 0, overdue: false, lastCheckedAt: at(0), failures: [] },
    server: { state: "working", version: "1.2.0", builtAt: null, startedAt: at(185), runtime: ".NET 10.0.16", memoryBytes: 210 * 2 ** 20,
      disks: [{ name: "C:", freeBytes: 48 * GB, totalBytes: 100 * GB, state: "working" }] },
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname.replace(/^.*\/api\//, "");
    if (path === "workspace") return Response.json({ reports: [], favorites: [], activity: [] });
    if (path === "admin/alerts") return Response.json({ waiting: 0, alerts: [] });
    if (path === "auth/csrf") return Response.json({ token: "t" });
    if (path === "health") return Response.json({ status: "unavailable", database: "unavailable", reports: "ok" }, { status: 503 });
    if (path === "admin/diagnostics") { checks++; return failing?.clone() ?? Response.json(found); }
    if (path.startsWith("admin/diagnostics/databases/") && init?.method === "POST") { tested.push(path.split("/").at(-1)!); return answer(); }
    return new Response(null, { status: 404 });
  }));
  window.location.hash = "#/diagnostics";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); window.location.hash = ""; });

const part = async (name: string) => (await screen.findByText(name, { selector: "strong" })).closest("li")!;

it("checks every part when it opens, and again on request", async () => {
  render(<App session={session} />);
  expect(await screen.findByText("Everything is working")).toBeVisible();
  expect(screen.getAllByText("Working")).toHaveLength(7);
  expect(await part("1Reports database")).toHaveTextContent("Answers in 12 ms");
  expect(await part("Reports")).toHaveTextContent("139 reports, folders read just now");
  expect(await part("Report engine")).toHaveTextContent("Read a report in 1.8 s");
  expect(await part("Server")).toHaveTextContent("Version 1.2.0, .NET 10.0.16, running for 3 hours, using 210 MB of memory, C: 48 GB free of 100 GB");
  expect(checks).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Run checks" }));
  await waitFor(() => expect(checks).toBe(2));
  // Trying a login is never part of the checks: a database may lock one that is refused too often.
  expect(tested).toEqual([]);
});

it("says what is wrong and what to do about it", async () => {
  found.database = { state: "attention", milliseconds: 12, missing: ["ReportTitles", "SavedSets"] };
  found.reports = { ...found.reports, state: "attention", problemCount: 2, problems: [
    { folder: "Labels", file: "Stock.rpt", reason: "in-use" }, { folder: "Quality", file: null, reason: "folder-missing" }] };
  found.engine = { state: "failed", reason: "worker-missing", milliseconds: null };
  found.runs = { state: "attention", completed: 41, failed: 3, failures: [
    { name: "Daily production", reason: "timeout", count: 2, lastAt: at(30) }, { name: null, reason: "datasource-signin-failed", count: 1, lastAt: at(50) }] };
  found.schedules = { ...found.schedules, state: "attention", late: 1, stuck: 2, failed: 1, failures: [{ name: "Daily production", reason: "no-access", count: 1, lastAt: at(30) }] };
  found.server = { ...found.server, state: "attention", disks: [{ name: "C:", freeBytes: 3.2 * GB, totalBytes: 100 * GB, state: "attention" }] };
  render(<App session={session} />);
  expect(await screen.findByText("1 not working, 5 need attention")).toBeVisible();
  expect(await part("1Reports database")).toHaveTextContent("Needs attention");
  expect(await part("1Reports database")).toHaveTextContent("missing an update: ReportTitles, SavedSets");
  expect(await part("Reports")).toHaveTextContent("Stock.rpt (Labels) is open in another program");
  expect(await part("Reports")).toHaveTextContent("Quality: the folder doesn't exist on the server");
  expect(await part("Report engine")).toHaveTextContent("Not working");
  expect(await part("Report engine")).toHaveTextContent("The Crystal worker isn't on the server");
  expect(await part("Report runs")).toHaveTextContent("Daily production failed 2 times: it took too long");
  expect(await part("Report runs")).toHaveTextContent("A report that was removed failed once: its saved database login was refused");
  expect(await part("Scheduled reports")).toHaveTextContent("1 is more than 10 minutes late");
  expect(await part("Scheduled reports")).toHaveTextContent("2 started but never finished");
  expect(await part("Server")).toHaveTextContent("Drive C: has only 3.2 GB free");
});

it("shows how far starting up is, and looks again by itself until it is done", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const ready = found.reports;
  found.reports = { ...ready, state: "starting", count: 0, scannedAt: null, starting: { read: 85, total: 139 } };
  found.engine = { state: "starting", reason: null, milliseconds: null };
  const logins = found.logins;
  found.logins = { state: "starting", databases: [] };
  render(<App session={session} />);
  expect(await screen.findByText("Starting up")).toBeVisible();
  expect(await part("Reports")).toHaveTextContent("85 of 139 report files read");
  // Only the part that is really under way moves; the ones waiting for it stay still.
  expect(document.querySelectorAll(".check-ink")).toHaveLength(1);
  // 85 of 139 is 61%: the ink stands at that height, between 14 (empty) and 5 (full).
  expect((await part("Reports")).querySelector(".check-ink .level")).toHaveStyle({ transform: "translateY(8.5px)" });
  expect(await part("Report databases")).toHaveTextContent("Known when the reports have been read");
  found.reports = ready;
  found.logins = logins;
  found.engine = { state: "working", reason: null, milliseconds: 900 };
  await vi.advanceTimersByTimeAsync(11_000);
  expect(await screen.findByText("Everything is working")).toBeVisible();
  expect(checks).toBe(2);
  expect(document.querySelector(".check-ink")).toBeNull();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(checks).toBe(2);
});

it("tests one saved login at a time, and says how it went", async () => {
  found.logins = { state: "attention", databases: [
    { id: "vision", label: "Vision", status: "needs-login", reports: 4 }, { id: "plant", label: "Plantmanager", status: "saved", reports: 120 },
    { id: "stock", label: "Stock", status: "server", reports: 1 }] };
  render(<App session={session} />);
  const logins = within(await screen.findByRole("region", { name: "Report database logins" }));
  expect(logins.getByText("Vision").closest("li")).toHaveTextContent("No login saved. 4 reports can't run");
  // Only a saved login can be tried.
  expect(logins.getAllByRole("button")).toHaveLength(1);
  const test = logins.getByRole("button", { name: "Test the login for Plantmanager" });
  fireEvent.click(test);
  expect(await logins.findByText("The database accepted the login.")).toBeVisible();
  answer = () => Response.json({ result: "credentials-rejected" });
  fireEvent.click(test);
  expect(await logins.findByText(/did not accept the login/)).toBeVisible();
  expect(test.closest("li")).toHaveClass("attention");
  answer = () => new Response(null, { status: 429 });
  fireEvent.click(test);
  expect(await logins.findByText(/Wait a minute/)).toBeVisible();
  // A test that couldn't run says nothing about the login.
  expect(test.closest("li")).not.toHaveClass("attention");
  expect(tested).toEqual(["plant", "plant", "plant"]);
});

it("copies the results as text, or shows them when it can't", async () => {
  const writeText = vi.fn(async (_: string) => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  found.engine = { state: "failed", reason: "timeout", milliseconds: null };
  render(<App session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "Copy details" }));
  expect(await screen.findByRole("button", { name: "Details copied" })).toBeVisible();
  const text = writeText.mock.calls[0][0];
  expect(text).toMatch(/^1Reports diagnostics, /);
  expect(text).toContain("1Reports database: Working. Answers in 12 ms");
  expect(text).toContain("Report engine: Not working\n  - ");
  expect(text).toContain("Plantmanager: Login saved");
  writeText.mockRejectedValue(new Error("denied"));
  cleanup();
  render(<App session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "Copy details" }));
  expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Diagnostics" })).value).toContain("Report engine: Not working");
});

it("names the database when it is why nothing could be checked", async () => {
  failing = new Response(null, { status: 403 });
  render(<App session={session} />);
  expect(await screen.findByText(/its database isn't responding/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

it("is for administrators only", async () => {
  render(<App session={{ ...session, administrator: false, role: "auditor", permissions: ["view"] }} />);
  expect(await screen.findByText("Page not found")).toBeVisible();
  expect(checks).toBe(0);
});
