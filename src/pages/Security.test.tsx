// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App, type SessionControls } from "../App";
import type { HubAlert, SecurityReport } from "../services/admin";
import { alertLink, alertsChanged, alertTitle } from "../services/alerts";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const alert = (id: number, kind: string, subject: string, subjectName: string, more: Partial<HubAlert> = {}): HubAlert => ({
  id, kind, subject, subjectName, detail: null, firstAt: at(60), lastAt: at(5), count: 1, reviewedAt: null, reviewedByName: null, ...more,
});
const session = (more: Partial<SessionControls> = {}): SessionControls => ({
  email: "admin@plant.example", administrator: true, busy: false, error: "",
  signOut: () => undefined, onUnauthorized: () => undefined, ...more,
});
let alerts: HubAlert[];
let report: Omit<SecurityReport, "alerts" | "reviewed" | "waiting" | "now">;
let sent: string[];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => {
  sent = [];
  alerts = [
    alert(2, "account-locked", "asha", "Asha Patil", { detail: "Too many wrong passwords" }),
    alert(1, "failures-from-address", "10.0.0.9", "10.0.0.9", { count: 3 }),
  ];
  report = {
    failures: { day: 4, week: 12, addresses: [{ address: "10.0.0.9", count: 11, lastAt: at(5) }],
      latest: [{ id: 9, at: at(5), userId: "asha", name: "Asha Patil", detail: "Wrong password", ipAddress: "10.0.0.9" }] },
    people: [
      { id: "asha", fullName: "Asha Patil", email: "asha@plant.example", userName: "asha.patil", administrator: false, role: "user", active: true, department: null },
      { id: "boss", fullName: "Admin User", email: "admin@plant.example", userName: "admin", administrator: true, role: "administrator", active: true, department: null },
    ],
    locked: [{ userId: "asha", until: at(-10) }], suspended: [], restricted: [{ userId: "asha", reason: "Under review" }],
    unusual: [{ id: "s1", userId: "boss", createdAt: at(30), lastActiveAt: at(3), ipAddress: "10.0.0.77", browser: "Safari 19",
      platform: "iPhone", device: "Phone", addresses: null, newPlace: "New device and address" }],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const path = url.replace(/^.*\/api\//, "");
    if (options?.method && options.method !== "GET") sent.push(`${options.method} ${path}`);
    if (path === "auth/csrf") return Response.json({ token: "token" });
    if (path === "workspace") return Response.json({ reports: [], favorites: [], activity: [] });
    const waiting = alerts.filter(row => !row.reviewedAt);
    if (path === "admin/alerts") return Response.json({ waiting: waiting.length, alerts: waiting });
    if (path === "admin/security") return Response.json({ now: at(0), waiting: waiting.length, alerts: waiting,
      reviewed: alerts.filter(row => row.reviewedAt), ...report });
    const review = path.match(/^admin\/alerts\/(\d+)\/review$/);
    if (review) return Response.json(Object.assign(alerts.find(row => row.id === Number(review[1]))!, { reviewedAt: at(0), reviewedByName: "Admin User" }));
    if (path === "admin/sessions/s1/end") { report.unusual = []; return new Response(null, { status: 204 }); }
    return new Response(null, { status: 404 });
  }));
  window.location.hash = "#/security";
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); window.location.hash = ""; });

it("marks an alert as reviewed, and the bell counts it off at once", async () => {
  render(<App session={session()} />);
  expect(await screen.findByRole("button", { name: "Alerts, 2 to review" })).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Mark as reviewed: Asha Patil's account was locked" }));
  expect(await screen.findByText("Marked as reviewed: Asha Patil's account was locked.")).toBeVisible();
  expect(sent).toEqual(["POST admin/alerts/2/review"]);
  expect(await screen.findByRole("button", { name: "Alerts, 1 to review" })).toBeVisible();
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Mark as reviewed/ })).toHaveLength(1));
  expect(screen.getByText("Reviewed recently")).toBeVisible();
});

it("lists who is held back and why, unusual sessions and failed sign-ins", async () => {
  render(<App session={session()} />);
  const held = await screen.findByRole("region", { name: "Locked and limited accounts" });
  expect(held).toHaveTextContent("Can't run reports: Under review");
  expect(within(held).getByText("Locked")).toBeVisible();
  expect(screen.getByRole("region", { name: "Failed sign-ins" })).toHaveTextContent("4 in the last 24 hours, 12 in 7 days");
  expect(screen.getByRole("link", { name: "10.0.0.9: 11 failed sign-ins" })).toHaveAttribute("href", "#/audit?group=sign-in&search=10.0.0.9");
  // Signing out an unusual session asks first.
  fireEvent.click(screen.getByRole("button", { name: "Sign out Admin User on Safari 19, iPhone" }));
  expect(sent).toEqual([]);
  fireEvent.click(within(screen.getByRole("dialog", { name: "Sign out Admin User?" })).getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText(/no administrator from somewhere new/)).toBeVisible();
  expect(sent).toEqual(["POST admin/sessions/s1/end"]);
});

it("shows an auditor the same page without the actions", async () => {
  render(<App session={session({ administrator: false, role: "auditor", permissions: ["view"] })} />);
  expect(await screen.findByRole("link", { name: "Asha Patil's account was locked" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Mark as reviewed|^Sign out Admin/ })).not.toBeInTheDocument();
});

it("lists the waiting alerts behind the bell, each leading to its record; people without a role have no bell", async () => {
  window.location.hash = "#/overview";
  const { unmount } = render(<App session={session()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Alerts, 2 to review" }));
  const popover = within(screen.getByRole("dialog", { name: "Alerts" }));
  expect(popover.getAllByRole("link").map(link => link.getAttribute("href")))
    .toEqual(["#/sessions?person=asha", "#/audit?group=sign-in&search=10.0.0.9", "#/security"]);
  expect(popover.getAllByRole("link")[0]).toHaveFocus();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Alerts" })).not.toBeInTheDocument();
  unmount();
  vi.mocked(fetch).mockClear();
  render(<App session={session({ administrator: false })} />);
  expect(await screen.findByText("You're not in a department yet")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Alerts/ })).not.toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/admin/"))).toEqual([]);
});

it("clears the bell's count once its alerts have been seen, and counts only newer ones after that", async () => {
  window.location.hash = "#/overview";
  const count = () => document.querySelector(".alert-count")?.textContent;
  const first = render(<App session={session()} />);
  const bell = await screen.findByRole("button", { name: "Alerts, 2 to review" });
  expect(count()).toBe("2");
  fireEvent.click(bell);
  await waitFor(() => expect(count()).toBeUndefined());
  // Seen is not reviewed: they stay listed, and the count stays away after closing and reloading.
  expect(within(screen.getByRole("dialog", { name: "Alerts" })).getByText("Asha Patil's account was locked")).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(count()).toBeUndefined();
  first.unmount();
  const second = render(<App session={session()} />);
  expect(await screen.findByRole("button", { name: "Alerts, 2 to review" })).toBeVisible();
  expect(count()).toBeUndefined();
  // An alert that happens again is news; the other one is not.
  alerts[1] = { ...alerts[1], count: 4, lastAt: at(0) };
  alertsChanged();
  await waitFor(() => expect(count()).toBe("1"));
  second.unmount();
  // Someone else on this computer has seen none of them.
  render(<App session={session({ email: "other@plant.example" })} />);
  await waitFor(() => expect(count()).toBe("2"));
});

it("says so when there is nothing to look at", async () => {
  alerts = [];
  report = { failures: { day: 0, week: 0, addresses: [], latest: [] }, people: [], locked: [], suspended: [], restricted: [], unusual: [] };
  render(<App session={session()} />);
  expect(await screen.findByText("Nothing to review")).toBeVisible();
  expect(screen.getByText("No failed sign-ins in the last 7 days.")).toBeVisible();
  expect(await screen.findByRole("button", { name: "Alerts, none to review" })).toBeVisible();
});

it("has a headline and a record for every kind of alert", () => {
  const kinds = ["account-locked", "failures-from-address", "administrator-new-place", "many-addresses", "role-granted", "reports-unavailable"];
  expect(kinds.map(kind => alertTitle({ kind, subject: "10.0.0.9", subjectName: "Asha" }))).toEqual([
    "Asha's account was locked", "Many failed sign-ins from 10.0.0.9", "Asha signed in somewhere new", "Asha is signed in from several places",
    "Asha was given an administration role", "Reports were unavailable"]);
  expect(alertLink({ kind: "role-granted", subject: "id", subjectName: "Asha & Co" })).toBe("#/audit?group=people&search=Asha+%26+Co");
  expect(alertLink({ kind: "reports-unavailable", subject: "reports", subjectName: "Reports" })).toBe("#/admin");
});
