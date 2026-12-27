// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { CrystalReports } from "./pages/CrystalReports";
import { DepartmentsPage } from "./pages/Departments";
import { HubProvider } from "./services/HubContext";
import { repository } from "./services/emptyRepository";
import { preferencesPersistence } from "./services/storage";
import { networkPolicy } from "./services/network";
import { saveWorkspace } from "./services/workspaceCache";

const session = {
  email: "ana@plant.example", administrator: false, busy: false, error: "",
  signOut: () => {}, onUnauthorized: () => {},
};
const workspace = {
  reports: [{ id: "r1", name: "Daily sales", category: "Sales", updatedAt: "2026-12-01T00:00:00Z" }],
  favorites: [], activity: [],
};

let answer: () => Response;
let reads = 0;
beforeEach(() => {
  reads = 0;
  window.history.replaceState(null, "", "#/reports");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.endsWith("/api/workspace")) return new Response(null, { status: 404 });
    reads += 1;
    return answer();
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const ok = () => Response.json(workspace);
const status = (code: number) => () => new Response(null, { status: code });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each([500, 503])("recovers by itself from the reported screen once the server stops answering %i", async code => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answer = status(code);
  render(<App session={session} />);
  expect(await screen.findByRole("alert")).toBeVisible();
  answer = ok;
  await wait(65_000);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Daily sales" })).toBeVisible();
});

it("falls back to the saved list when the server answers 500, as it does for a dropped connection", async () => {
  saveWorkspace(session.email, workspace);
  answer = status(500);
  render(<App session={session} />);
  await screen.findByRole("button", { name: "Daily sales" });
  await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Daily sales" })).toBeVisible();
});

it("retries a read that got a 500, like any other brief server failure", async () => {
  networkPolicy.retryDelaysMs = [0, 0];
  answer = () => reads < 3 ? new Response(null, { status: 500 }) : ok();
  render(<App session={session} />);
  expect(await screen.findByRole("button", { name: "Daily sales" })).toBeVisible();
});

it("keeps trying, further apart each time, and shows the attempt instead of flashing a skeleton", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answer = status(500);
  render(<App session={session} />);
  expect(await screen.findByText(/Trying again automatically in 10s/)).toBeVisible();
  const first = reads;
  await wait(10_500);
  expect(reads).toBe(first + 1); // the page's reads share one request
  expect(await screen.findByText(/Trying again automatically in (20|19)s/)).toBeVisible();

  // An attempt that takes a while keeps the message up and says what is happening.
  let release!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async () => ok())
    .mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; })));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Trying again…" })).toBeDisabled();
  expect(screen.getByRole("alert")).toBeVisible();
  await act(async () => { release(ok()); });
  expect(await screen.findByRole("button", { name: "Daily sales" })).toBeVisible();
});

it("tries again at once when the connection returns or the person comes back to the tab", async () => {
  answer = status(500);
  render(<App session={session} />);
  await screen.findByText(/Trying again automatically/);
  answer = ok;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(await screen.findByRole("button", { name: "Daily sales" })).toBeVisible();
});

it("doesn't keep asking for something the server refuses", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answer = status(403);
  render(<App session={session} />);
  await screen.findByRole("alert");
  const before = reads;
  await wait(120_000);
  expect(reads).toBe(before);
  expect(screen.queryByText(/Trying again automatically/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
});

it("says that 1Reports is starting up when that is why the list is missing", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/api/health")
    ? Response.json({ status: "degraded", database: "ok", reports: "starting" })
    : new Response(null, { status: 503 })));
  render(<App session={session} />);
  await vi.waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("still starting up"));
});

it("replaces the saved list with the current one by itself once the server is back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  saveWorkspace(session.email, workspace);
  answer = status(503);
  render(<App session={session} />);
  expect(await screen.findByText(/Showing your saved reports/)).toBeVisible();
  answer = () => Response.json({ ...workspace, reports: [{ ...workspace.reports[0], name: "Daily sales (new)" }] });
  await wait(11_000);
  expect(await screen.findByRole("button", { name: "Daily sales (new)" })).toBeVisible();
  expect(screen.queryByText(/Showing your saved reports/)).not.toBeInTheDocument();
});

it("opens a report by itself after its details briefly failed to load", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let down = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (down) return new Response(null, { status: 500 });
    if (url.endsWith("/csrf")) return Response.json({ token: "token" });
    if (url.endsWith("/view")) return new Response(null, { status: 204 });
    return Response.json({ id: "stock", name: "Stock summary", version: "v1", prompts: [] });
  }));
  render(<CrystalReports reportId="stock" returnLabel="Back" onClose={() => {}} onActivity={() => {}} />);
  expect(await screen.findByText(/Trying again automatically/)).toBeVisible();
  down = false;
  await wait(10_500);
  expect(await screen.findByRole("button", { name: "View" })).toBeVisible();
});

it("keeps the list on screen when refreshing it fails, says so, and catches up", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const row = { id: "d1", name: "Printing", description: "", users: 0, reports: 0 };
  let list: () => Response = () => Response.json([row]);
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/csrf")) return Response.json({ token: "token" });
    if (options?.method && options.method !== "GET") { list = status(500); return Response.json(row); }
    return list();
  }));
  render(<HubProvider repository={repository} persistence={preferencesPersistence} audience={{ administrator: true, department: null }}>
    <DepartmentsPage /></HubProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Printing" }));
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Print shop" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  expect(await screen.findByText(/couldn't be refreshed/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Printing" })).toBeVisible();
  list = () => Response.json([{ ...row, name: "Print shop" }]);
  await wait(10_500);
  expect(await screen.findByRole("button", { name: "Print shop" })).toBeVisible();
  expect(screen.queryByText(/couldn't be refreshed/)).not.toBeInTheDocument();
});

it("contains a crash to the screen it happened on, and remounts that screen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let broken = true;
  const Screen = () => { if (broken) throw new Error("boom"); return <p>Working again</p>; };
  render(<><nav>Menu</nav><ErrorBoundary resetKey="a"><Screen /></ErrorBoundary></>);
  expect(screen.getByRole("alert")).toHaveTextContent("stopped working");
  expect(screen.getByText("Menu")).toBeVisible();
  expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  broken = false;
  await wait(3_000);
  expect(screen.getByText("Working again")).toBeVisible();
});

it("stops remounting a screen that keeps crashing, offers a reload, and clears on navigation", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let mounts = 0;
  const Broken = () => { mounts += 1; throw new Error("boom"); };
  const view = render(<ErrorBoundary resetKey="a"><Broken /></ErrorBoundary>);
  await wait(3_000);
  await wait(11_000);
  expect(screen.getByRole("button", { name: "Reload page" })).toBeVisible();
  const settled = mounts;
  await wait(120_000);
  expect(mounts).toBe(settled);
  expect(screen.queryByText(/automatically/)).not.toBeInTheDocument();
  view.rerender(<ErrorBoundary resetKey="b"><p>Another screen</p></ErrorBoundary>);
  expect(screen.getByText("Another screen")).toBeVisible();
});

it("doesn't reload the report that is open now because an earlier one had failed", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let details = 0;
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    if (url.endsWith("/reports/a")) return Promise.resolve(new Response(null, { status: 500 }));
    if (url.endsWith("/reports/b")) { details += 1; return new Promise<Response>(() => undefined); }
    return Promise.resolve(new Response(null, { status: 404 }));
  }));
  const report = (id: string) => <CrystalReports reportId={id} returnLabel="Back" onClose={() => {}} onActivity={() => {}} />;
  const view = render(report("a"));
  await screen.findByText(/Trying again automatically/);
  view.rerender(report("b"));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await wait(11_000);
  expect(details).toBe(1);
});

it("doesn't blame the connection for an answer it can't read, and recovers from it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answer = () => Response.json({ ...workspace, reports: [{ ...workspace.reports[0], name: { broken: true } }] });
  render(<App session={session} />);
  await vi.waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The report workspace is unavailable"));
  expect(screen.getByRole("alert")).not.toHaveTextContent(/internet/);
  answer = ok;
  await wait(10_500);
  expect(await screen.findByRole("button", { name: "Daily sales" })).toBeVisible();
});
