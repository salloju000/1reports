// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App, type SessionControls } from "../App";
import type { Session } from "../services/admin";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const people = [
  { id: "admin", fullName: "Admin User", userName: "admin", email: "admin@plant.example", administrator: true, role: "administrator", active: true, department: null },
  { id: "asha", fullName: "Asha Patil", userName: "asha.patil", email: "asha@plant.example", administrator: false, role: "user", active: true, department: "Printing" },
];
const row = (id: string, userId: string, status: Session["status"], lastActive: number, more: Partial<Session> = {}): Session => ({
  id, userId, status, createdAt: at(200), lastActiveAt: at(lastActive), expiresAt: at(-280), endedAt: null, endReason: null,
  endedBy: null, ipAddress: "10.0.0.8", browser: "Chrome 143", platform: "Windows", device: "Computer", current: false, ...more,
});
let sessions: Session[];
let requests: string[];
let failing: Response | null;

const session = (administrator = true): SessionControls => ({
  email: "admin@plant.example", administrator, busy: false, error: "",
  signOut: () => undefined, onUnauthorized: () => undefined,
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => {
  sessions = [
    row("mine", "admin", "active", 0, { current: true }),
    row("work", "asha", "active", 3),
    row("phone", "asha", "idle", 40, { browser: "Safari 19", platform: "iPhone", device: "Phone" }),
    row("old", "asha", "ended", 90, { endedAt: at(80), endReason: "administrator", endedBy: "Admin User" }),
  ];
  requests = [];
  failing = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const path = url.replace(/^.*\/api\//, "");
    const method = options?.method ?? "GET";
    if (method !== "GET") requests.push(`${method} ${path}`);
    if (path === "auth/csrf") return Response.json({ token: "token" });
    if (path === "workspace") return Response.json({ reports: [], favorites: [], activity: [] });
    if (method === "POST" && failing) return failing.clone();
    const end = (match: (item: Session) => boolean) => {
      const open = sessions.filter(item => !item.endedAt && !item.current && match(item));
      for (const item of open) Object.assign(item, { status: "ended", endedAt: at(0), endReason: "administrator", endedBy: "Admin User" });
      return open.length;
    };
    if (path === "admin/sessions") return Response.json({ now: at(0), idleMinutes: 15, people, sessions });
    if (path === "admin/users/asha/history") return Response.json({ now: at(0), person: people[1],
      sessions: sessions.filter(item => item.userId === "asha"),
      failures: [{ id: 4, at: at(210), detail: "Wrong password", ipAddress: "10.0.0.8" }] });
    const one = path.match(/^admin\/sessions\/([^/]+)\/end$/);
    if (one) { end(item => item.id === one[1]); return new Response(null, { status: 204 }); }
    if (path === "admin/users/asha/sessions/end") return Response.json({ ended: end(item => item.userId === "asha") });
    return new Response(null, { status: 404 });
  }));
  window.location.hash = "#/sessions";
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.location.hash = ""; });

const rows = async () => within(await screen.findByRole("table", { name: /one row per browser/ })).getAllByRole("row").slice(1);

it("lists every open session with its status, and this device can't be signed out from the list", async () => {
  render(<App session={session()} />);
  expect(await rows()).toHaveLength(3);
  const [mine, work, phone] = await rows();
  expect(mine).toHaveTextContent("Admin User");
  expect(mine).toHaveTextContent("This device");
  expect(within(mine).queryByRole("button")).toBeNull();
  expect(work).toHaveTextContent("Active");
  expect(phone).toHaveTextContent("Idle");
  expect(phone).toHaveTextContent("Safari 19, iPhone");
  expect(phone).toHaveTextContent("40 min ago");
});

it("filters by status and role, and shows how ended sessions ended", async () => {
  render(<App session={session()} />);
  await rows();
  fireEvent.click(screen.getByRole("button", { name: /^Idle/ }));
  await waitFor(async () => expect(await rows()).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: /^Ended/ }));
  expect(await screen.findByText("Signed out by Admin User")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Signed in/ }));
  fireEvent.change(screen.getByRole("combobox", { name: "Filter by role" }), { target: { value: "administrator" } });
  await waitFor(async () => expect(await rows()).toHaveLength(1));
  expect(window.location.hash).toContain("role=administrator");
});

it("searches people, devices and addresses from the shared search box's address", async () => {
  window.location.hash = "#/sessions?search=iphone";
  render(<App session={session()} />);
  expect(await rows()).toHaveLength(1);
  act(() => { window.location.hash = "#/sessions?search=nobody"; });
  expect(await screen.findByText("No sessions match")).toBeInTheDocument();
});

it("doesn't carry a search over from the page before", async () => {
  window.location.hash = "#/users?search=asha";
  render(<App session={session()} />);
  await waitFor(() => expect(screen.getByLabelText("Search users")).toHaveValue("asha"));
  const timers = vi.spyOn(window, "setTimeout");
  act(() => { window.location.hash = "#/sessions"; });
  expect(await rows()).toHaveLength(3);
  expect(screen.getByLabelText("Search sessions")).toHaveValue("");
  // The box waits 250ms before it filters: moving between pages must not start that wait at all.
  expect(timers.mock.calls.filter(([, delay]) => delay === 250)).toEqual([]);
  timers.mockRestore();
});

it("asks before signing someone out, then says so and updates the list", async () => {
  render(<App session={session()} />);
  await rows();
  fireEvent.click(screen.getByRole("button", { name: "Sign out Asha Patil on Safari 19, iPhone" }));
  const dialog = screen.getByRole("dialog", { name: "Sign out Asha Patil?" });
  expect(requests).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText("Asha Patil was signed out on Safari 19, iPhone.")).toBeInTheDocument();
  expect(requests).toEqual(["POST admin/sessions/phone/end"]);
  await waitFor(async () => expect(await rows()).toHaveLength(2));
});

it("keeps the confirmation open and says why when the server refuses", async () => {
  failing = Response.json({ detail: "Use Sign out to end your own session." }, { status: 409 });
  render(<App session={session()} />);
  await rows();
  fireEvent.click(screen.getByRole("button", { name: "Sign out Asha Patil on Chrome 143, Windows" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Sign out" }));
  expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("Use Sign out to end your own session.");
  expect(await rows()).toHaveLength(3);
});

it("refreshes by itself while the page is open", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(<App session={session()} />);
  await rows();
  sessions = sessions.filter(item => item.id !== "work");
  await act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
  await waitFor(async () => expect(await rows()).toHaveLength(2));
});

it("shows one person's devices and sign-in history, and signs them out everywhere", async () => {
  window.location.hash = "#/sessions?person=asha";
  render(<App session={session()} />);
  expect(await screen.findByRole("heading", { level: 1, name: "Asha Patil" })).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Signed in now" })).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByText("Failed sign-in")).toBeInTheDocument();
  expect(screen.getByText("Wrong password, 10.0.0.8")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Sign out Asha Patil everywhere?" })).getByRole("button", { name: "Sign out everywhere" }));
  expect(await screen.findByText("Asha Patil was signed out everywhere.")).toBeInTheDocument();
  expect(requests).toEqual(["POST admin/users/asha/sessions/end"]);
  expect(await screen.findByText("Asha Patil isn't signed in anywhere.")).toBeInTheDocument();
});

it("searches everyone's sessions from one person's page, and comes back when the search is cleared", async () => {
  window.location.hash = "#/sessions?person=asha";
  render(<App session={session()} />);
  await screen.findByRole("heading", { level: 1, name: "Asha Patil" });
  fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "admin" } });
  expect(await rows()).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "" } });
  expect(await screen.findByRole("heading", { level: 1, name: "Asha Patil" })).toBeInTheDocument();
});

it("isn't there for anyone but administrators", async () => {
  render(<App session={session(false)} />);
  await waitFor(() => expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull());
  expect(screen.queryByRole("link", { name: "Sessions" })).toBeNull();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("admin/"))).toBe(false);
});

it("offers sign-out only for accounts the viewer may manage", async () => {
  const { unmount } = render(<App session={{ ...session(false), role: "auditor", permissions: ["view"] }} />);
  expect(await rows()).toHaveLength(3);
  expect(screen.queryByRole("button", { name: /^Sign out .* on / })).not.toBeInTheDocument();
  unmount();
  sessions.push(row("boss", "admin", "active", 5));
  render(<App session={{ ...session(false), role: "user-manager", permissions: ["view", "people"] }} />);
  expect(await rows()).toHaveLength(4);
  expect(screen.getAllByRole("button", { name: /^Sign out Asha Patil on / })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /^Sign out Admin User on / })).not.toBeInTheDocument();
});
