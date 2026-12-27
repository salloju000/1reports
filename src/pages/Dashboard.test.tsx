// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App, type SessionControls } from "../App";
import { gridSteps } from "../components/DayChart";
import type { AdminOverview } from "../services/admin";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const session: SessionControls = {
  email: "audit@plant.example", administrator: false, role: "auditor", permissions: ["view"], busy: false, error: "",
  signOut: () => undefined, onUnauthorized: () => undefined,
};
let overview: AdminOverview;
let asked: URLSearchParams[];
let failing = false;

beforeEach(() => {
  asked = [];
  failing = false;
  overview = {
    now: at(0), days: 30, recordedSince: "2026-12-10T06:00:00Z",
    people: { total: 23, active: 17, inactive: 5, added: 2, signedIn: 4, usingNow: 3, deactivated: 1, invited: 0, suspended: 0, restricted: 0 },
    series: [
      { date: "2026-12-08", signIns: 0, people: 0, failed: 0, total: 21 },
      { date: "2026-12-09", signIns: 12, people: 9, failed: 1, total: 22 },
      { date: "2026-12-10", signIns: 7, people: 6, failed: 0, total: 23 },
    ],
    alerts: 1,
    health: { checkedAt: at(1), startedAt: at(185), version: "1.2.0", builtAt: null, database: { ok: true, milliseconds: 11.6 },
      reports: { ok: true, count: 13, scannedAt: at(5), starting: null }, runs: { completed: 40, failed: 0 } },
    events: [{ id: 1, at: at(3), kind: "user-created", actorId: "a", actorName: "Admin User", targetType: "user", targetId: "b",
      targetName: "Asha Patil", detail: null, ipAddress: "10.0.0.8" }],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const address = new URL(url, "http://localhost");
    if (address.pathname.endsWith("/workspace")) return Response.json({ reports: [], favorites: [], activity: [] });
    if (address.pathname.endsWith("/admin/alerts")) return Response.json({ waiting: 0, alerts: [] });
    if (!address.pathname.endsWith("/admin/overview")) return new Response(null, { status: 404 });
    asked.push(address.searchParams);
    return failing ? new Response(null, { status: 403 }) : Response.json(overview);
  }));
  window.location.hash = "#/admin";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.location.hash = ""; });

it("sums up the people, each figure leading to where it comes from", async () => {
  render(<App session={session} />);
  const figures = within(await screen.findByRole("list", { name: "People" }));
  expect(figures.getAllByRole("link").map(link => [link.querySelector("strong")!.textContent, link.getAttribute("href")])).toEqual([
    ["3", "#/sessions"], ["23", "#/users"], ["17", "#/users?status=used"], ["5", "#/users?status=unused"],
    ["2", "#/audit?group=people"], ["1", "#/security"],
  ]);
  expect(screen.getByText("19 sign-ins in the last 30 days")).toBeVisible();
  expect(screen.getByText("Sign-ins are recorded since 10 December 2026.")).toBeVisible();
  expect(screen.getByRole("region", { name: "Latest activity" })).toHaveTextContent("Admin User added Asha Patil");
});

it("asks for another period, counting days on this computer's calendar", async () => {
  render(<App session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "90 days" }));
  await waitFor(() => expect(asked.at(-1)?.get("days")).toBe("90"));
  expect(asked.at(-1)?.get("offset")).toBe(String(-new Date().getTimezoneOffset()));
  expect(window.location.hash).toBe("#/admin?days=90");
});

it("reads the charts from the keyboard, and has the same numbers in a table", async () => {
  render(<App session={session} />);
  const chart = await screen.findByRole("group", { name: "Chart of sign-ins for each day" });
  fireEvent.keyDown(chart, { key: "End" });
  expect(within(chart).getByRole("status")).toHaveTextContent("7 sign-ins6 people0 failedThu, 10 December");
  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(within(chart).getByRole("status")).toHaveTextContent("12 sign-ins");
  fireEvent.keyDown(chart, { key: "Escape" });
  expect(within(chart).queryByRole("status")).not.toBeInTheDocument();
  const table = within(screen.getByRole("group", { name: "Table of users for each day" }));
  expect(table.getAllByRole("row").map(row => row.textContent)).toEqual([
    "DayUsersAdded that day", "Thu, 10 December231", "Wed, 9 December221", "Tue, 8 December210"]);
});

it("says which part of the system is at fault", async () => {
  overview.health = { ...overview.health, checkedAt: at(20), database: { ok: false, milliseconds: null }, runs: { completed: 3, failed: 2 } };
  render(<App session={session} />);
  const health = await screen.findByRole("region", { name: "System health" });
  expect(health).toHaveTextContent("Needs attention");
  expect(health).toHaveTextContent("DatabaseNot responding");
  expect(health).toHaveTextContent("Report runs2 failed3 completed in 24 hours");
  expect(health).toHaveTextContent("Background checksOverdue");
  expect(health).toHaveTextContent("ServerRunningFor 3 hours, version 1.2.0");
});

it("shows starting up as progress, not as a fault", async () => {
  overview.health = { ...overview.health, reports: { ok: false, count: 0, scannedAt: null, starting: { read: 85, total: 139 } } };
  render(<App session={session} />);
  const health = await screen.findByRole("region", { name: "System health" });
  expect(health).toHaveTextContent("Starting up");
  expect(health).toHaveTextContent("ReportsStarting85 of 139 read");
  expect(health).not.toHaveTextContent("Needs attention");
});

it("leads administrators, and nobody else, to Diagnostics", async () => {
  render(<App session={session} />);
  await screen.findByRole("region", { name: "System health" });
  expect(screen.queryByRole("link", { name: "Diagnostics" })).not.toBeInTheDocument();
  cleanup();
  render(<App session={{ ...session, administrator: true, role: "administrator", permissions: ["view", "people", "administer"] }} />);
  expect(await screen.findByRole("link", { name: "Diagnostics" })).toHaveAttribute("href", "#/diagnostics");
});

it("explains a failure instead of showing empty figures", async () => {
  failing = true;
  render(<App session={session} />);
  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByRole("list", { name: "People" })).not.toBeInTheDocument();
});

it("draws gridlines at whole, round numbers", () => {
  expect(gridSteps(0)).toEqual([0, 1]);
  expect(gridSteps(3)).toEqual([0, 1, 2, 3]);
  expect(gridSteps(14)).toEqual([0, 5, 10, 15]);
  expect(gridSteps(230)).toEqual([0, 100, 200, 300]);
});
