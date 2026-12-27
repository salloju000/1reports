// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App, type SessionControls } from "../App";
import { auditDetail, auditSentence, dateAndTime, type AuditEvent } from "../services/admin";

const event = (id: number, kind: string, more: Partial<AuditEvent> = {}): AuditEvent => ({
  id, at: new Date(Date.now() - (100 - id) * 60_000).toISOString(), kind, actorId: "admin", actorName: "Admin User",
  targetType: null, targetId: null, targetName: null, detail: null, ipAddress: "10.0.0.8", ...more,
});
let queries: URLSearchParams[];
let events: AuditEvent[];
const session: SessionControls = {
  email: "admin@plant.example", administrator: true, busy: false, error: "",
  signOut: () => undefined, onUnauthorized: () => undefined,
};

beforeEach(() => {
  queries = [];
  events = [
    event(60, "session-ended", { targetId: "asha", targetName: "Asha Patil", detail: "Chrome 143, Windows" }),
    event(59, "sign-in-failed", { actorId: null, actorName: null, targetName: "Unknown account" }),
    event(9, "department-created", { targetName: "Lamination" }),
  ];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const address = new URL(url, "http://localhost");
    if (address.pathname.endsWith("/workspace")) return Response.json({ reports: [], favorites: [], activity: [] });
    if (!address.pathname.endsWith("/admin/audit")) return new Response(null, { status: 404 });
    queries.push(address.searchParams);
    if (address.searchParams.get("search") === "nothing") return Response.json({ total: 0, more: false, events: [] });
    return address.searchParams.get("before")
      ? Response.json({ total: 3, more: false, events: events.slice(2) })
      : Response.json({ total: 3, more: true, events: events.slice(0, 2) });
  }));
  window.location.hash = "#/audit";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.location.hash = ""; });

const lines = () => screen.getAllByRole("listitem").map(item => item.textContent).filter(text => /10\.0\.0\.8/.test(text ?? ""));

it("tells each event as a sentence, with its detail and address", async () => {
  render(<App session={session} />);
  expect(await screen.findByText("Asha Patil")).toBeInTheDocument();
  expect(lines()[0]).toContain("Admin User signed out Asha Patil on one device");
  expect(lines()[0]).toContain("Chrome 143, Windows");
  expect(lines()[1]).toContain("Failed sign-in for Unknown account");
});

it("adds older events below, and says when that is everything", async () => {
  render(<App session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "Show older events" }));
  expect(await screen.findByText("Lamination")).toBeInTheDocument();
  expect(queries.at(-1)!.get("before")).toBe("59");
  expect(lines()).toHaveLength(3);
  expect(screen.getByText("That is everything recorded.")).toBeInTheDocument();
});

it("asks the server for the chosen events, time and search, and keeps them in the address", async () => {
  render(<App session={session} />);
  await screen.findByText("Asha Patil");
  fireEvent.click(screen.getByRole("button", { name: "Sessions" }));
  await waitFor(() => expect(queries.at(-1)!.get("group")).toBe("sessions"));
  fireEvent.change(screen.getByRole("combobox", { name: "Filter by time" }), { target: { value: "today" } });
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  await waitFor(() => expect(queries.at(-1)!.get("from")).toBe(midnight.toISOString()));
  expect(window.location.hash).toContain("group=sessions");
  expect(window.location.hash).toContain("period=today");
});

it("offers a way back when nothing matches", async () => {
  window.location.hash = "#/audit?search=nothing";
  render(<App session={session} />);
  expect(await screen.findByText("No events match")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(await screen.findByText("Asha Patil")).toBeInTheDocument();
});

it("words an administrator's own actions as their own, and still says something for an unknown kind", () => {
  expect(auditSentence(event(1, "sessions-ended", { targetId: "admin", targetName: "Admin User" })))
    .toMatchObject({ actor: "Admin User", does: "signed out their other devices", target: null });
  expect(auditSentence(event(2, "something-new", { targetName: "X" }))).toMatchObject({ does: "something new", target: "X" });
});

it("words account controls and reviewed alerts, with times on this computer's clock", () => {
  const suspended = event(1, "user-suspended", { targetName: "Asha Patil", detail: "Until 2027-01-04 09:30 UTC; On leave" });
  expect(auditSentence(suspended)).toMatchObject({ actor: "Admin User", does: "suspended", target: "Asha Patil" });
  expect(auditDetail(suspended)).toBe(`Until ${dateAndTime("2027-01-04T09:30:00Z")}: On leave`);
  expect(auditDetail(event(2, "alert-reviewed", { targetName: "Asha Patil", detail: "account-locked" }))).toBe("Account locked: Asha Patil");
  expect(auditDetail(event(3, "user-restricted", { detail: "Under review" }))).toBe("Under review");
});
