// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { HubSession } from "./HubSession";
import { ApiError, readJson } from "./services/api";
import { autoRetryDelay, classifyFailure, failureMessage, isTransient, networkPolicy, slowConnectionMessage } from "./services/network";
import { ConnectionError } from "./components/ConnectionStatus";

beforeEach(() => {
  window.history.replaceState(null, "", "#/overview");
  // jsdom serves http:, and the hub only restores sessions over https.
  vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, protocol: "https:" } as Location);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const account = { id: "u1", email: "ana@plant.example", roles: [], organization: null };

it("tells slow responses, unreachable servers, timeouts and server errors apart", () => {
  expect(classifyFailure(new ApiError(503))).toBe("server");
  expect(classifyFailure(new ApiError(403))).toBe("refused");
  expect(classifyFailure(new TypeError("Failed to fetch"))).toBe("unreachable");
  expect(classifyFailure(new DOMException("slow", "TimeoutError"))).toBe("timeout");
  expect(isTransient(new ApiError(503))).toBe(true);
  expect(isTransient(new ApiError(500))).toBe(false);
  expect(isTransient(new ApiError(404))).toBe(false);
  expect(isTransient(new TypeError("Failed to fetch"))).toBe(true);
  expect(failureMessage(new ApiError(404), "fallback")).toBe("fallback");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(classifyFailure(new TypeError("Failed to fetch"))).toBe("offline");
});

it("retries a read that fails briefly, and does not retry one the server refuses", async () => {
  networkPolicy.retryDelaysMs = [0, 0];
  const fetch = vi.fn()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  await expect(readJson("thing")).resolves.toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledTimes(3);

  fetch.mockReset().mockResolvedValue(new Response(null, { status: 403 }));
  await expect(readJson("thing")).rejects.toBeInstanceOf(ApiError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps loading on a slow start-up, says the connection is slow, then shows the workspace", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/auth/me")
    ? new Promise<Response>(resolve => { answer = resolve; })
    : Response.json({ reports: [], favorites: [], activity: [] })));
  render(<HubSession />);
  expect(screen.getByText("Restoring your session…")).toBeInTheDocument();
  expect(screen.queryByText(slowConnectionMessage)).not.toBeInTheDocument();

  await act(async () => { vi.advanceTimersByTime(networkPolicy.slowAfterMs + 10); });
  expect(screen.getByText(slowConnectionMessage)).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  await act(async () => answer(Response.json(account)));
  expect(await screen.findByRole("button", { name: "Sign out" })).toBeVisible();
  expect(screen.queryByText(slowConnectionMessage)).not.toBeInTheDocument();
});

it("retries start-up through a brief outage instead of showing an error", async () => {
  networkPolicy.retryDelaysMs = [0, 0];
  let calls = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.endsWith("/auth/me")) return Response.json({ reports: [], favorites: [], activity: [] });
    calls += 1;
    if (calls === 1) throw new TypeError("Failed to fetch");
    if (calls === 2) return new Response(null, { status: 502 });
    return Response.json(account);
  }));
  render(<HubSession />);
  expect(await screen.findByRole("button", { name: "Sign out" })).toBeVisible();
  expect(calls).toBe(3);
});

it("shows a clear error with a retry once start-up cannot reach the server", async () => {
  let reachable = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!reachable) throw new TypeError("Failed to fetch");
    return url.endsWith("/auth/me") ? new Response(null, { status: 401 }) : new Response(null, { status: 404 });
  }));
  render(<HubSession />);
  expect(await screen.findByRole("heading", { name: /Can't connect/ })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Unable to reach the server");
  expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();

  reachable = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again now" }));
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
});

it("explains a server error at start-up differently from a network failure", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
  render(<HubSession />);
  expect(await screen.findByRole("alert")).toHaveTextContent("The server ran into a problem");
});

it("waits for the connection while offline, then starts", async () => {
  let offline = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => !offline);
  const fetch = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  render(<HubSession />);
  expect(await screen.findByText(/You're offline/)).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  offline = false;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
});

it("names the database as the failing part when the server says so", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/api/health")
    ? Response.json({ status: "unavailable", database: "unavailable", reports: "ok" }, { status: 503 })
    : new Response(null, { status: 500 })));
  render(<HubSession />);
  expect(await screen.findByRole("alert")).toHaveTextContent("its database isn't responding");
});

it("keeps the network message when the health check can't be reached either", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  render(<HubSession />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Unable to reach the server");
});

it("spaces out automatic retries: 10, 20, 40 seconds, then every minute", () => {
  expect([1, 2, 3, 4, 9].map(autoRetryDelay)).toEqual([10, 20, 40, 60, 60]);
});

it("counts down on the error screen and tries again by itself when it reaches zero", async () => {
  const retry = vi.fn();
  render(<ConnectionError message="Unable to reach the server." retryInSeconds={1} onRetry={retry} />);
  expect(screen.getByText("Trying again automatically in 1s.")).toBeVisible();
  await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1), { timeout: 4000 });
});

it("tries again at once when the browser comes back online, without waiting out the countdown", async () => {
  let reachable = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!reachable) throw new TypeError("Failed to fetch");
    return url.endsWith("/auth/me") ? new Response(null, { status: 401 }) : new Response(null, { status: 404 });
  }));
  render(<HubSession />);
  expect(await screen.findByText(/Trying again automatically in \d+s\./)).toBeVisible();
  // Let the error screen finish setting up (its listener for the connection coming back) first.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

  reachable = true;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
});

it("doesn't count down for a refusal that waiting won't fix", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
  render(<HubSession />);
  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByText(/Trying again automatically/)).not.toBeInTheDocument();
});

it("copies the failure details for support, with the server's request id", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500, headers: { "X-Request-Id": "4bf92f35" } })));
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<HubSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Copy details for support" }));
  expect(await screen.findByRole("button", { name: "Details copied" })).toBeVisible();
  const text = writeText.mock.calls[0][0] as string;
  expect(text).toContain("Request ID: 4bf92f35");
  expect(text).toContain("HTTP status: 500");
  expect(text).toContain("Type: server");
});

it("shows the details to copy by hand when the clipboard is unavailable", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } });
  render(<HubSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Copy details for support" }));
  const field = await screen.findByRole("textbox", { name: "Connection details" }) as HTMLTextAreaElement;
  expect(field.value).toContain("Type: server");
});

it("shows what a slow start-up is waiting on, from the server's own account", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let database = "unavailable";
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/api/health")
    ? Response.json({ status: "x", database, reports: "ok" }, { status: database === "ok" ? 200 : 503 })
    : new Promise<Response>(() => undefined)));
  render(<HubSession />);
  // A quick start-up shows no steps at all.
  expect(screen.queryByRole("list", { name: "Connection steps" })).not.toBeInTheDocument();

  await act(async () => { vi.advanceTimersByTime(networkPolicy.slowAfterMs + 10); });
  const steps = await screen.findByRole("list", { name: "Connection steps" });
  await vi.waitFor(() => expect(steps).toHaveTextContent("Reach the 1Reports server: done"));
  expect(steps).toHaveTextContent("Reach the report database: failed");
  expect(steps).toHaveTextContent("Not responding");

  // The database recovers: the next check, ten seconds on, says so.
  database = "ok";
  await act(async () => { vi.advanceTimersByTime(10_000); });
  await vi.waitFor(() => expect(steps).toHaveTextContent("Reach the report database: done"));
  expect(steps).toHaveTextContent("Check your sign-in: in progress");
});

it("shows the connection icon in the top bar only while the device is offline", async () => {
  const { ConnectionIndicator } = await import("./components/ConnectionStatus");
  const { trackSlow } = await import("./services/network");
  vi.useFakeTimers();
  let offline = false;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => !offline);
  render(<ConnectionIndicator />);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();

  // A slow reply is not an outage; the notice above the workspace covers it.
  let answer!: () => void;
  const read = trackSlow(new Promise<void>(resolve => { answer = resolve; }));
  await act(async () => { vi.advanceTimersByTime(networkPolicy.slowAfterMs + 10); });
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  await act(async () => { answer(); await read; });

  offline = true;
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  expect(screen.getByRole("img", { name: "Offline" })).toBeInTheDocument();

  offline = false;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

it("says the list is a saved copy while offline, and offers a refresh once a refresh has failed", async () => {
  const { SavedWorkspaceNotice } = await import("./components/ConnectionStatus");
  const { setFreshness } = await import("./services/workspaceCache");
  let offline = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => !offline);
  const refresh = vi.fn();
  render(<SavedWorkspaceNotice onRetry={refresh} />);
  await act(async () => setFreshness({ state: "saved", savedAt: new Date().toISOString(), refreshing: true }));
  expect(screen.getByRole("status")).toHaveTextContent("update when you're back online");

  // Back online and refreshing: the saved list stands in only for a moment, so nothing is said.
  offline = false;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  await act(async () => setFreshness({ state: "saved", savedAt: new Date().toISOString(), refreshing: false }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(refresh).toHaveBeenCalled();
  await act(async () => setFreshness({ state: "live" }));
});
