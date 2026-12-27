// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrystalReports } from "./CrystalReports";
import { autoRunWindow, clearLastRuns, readLastRun, saveLastRun, simulateRefresh } from "../services/lastRun";

vi.mock("../components/PdfViewer", () => ({
  PdfViewer: ({ url }: { url: string }) => <div data-testid="pdf">{url}</div>,
}));

let renders: string[];

beforeEach(() => {
  renders = [];
  sessionStorage.clear();
  simulateRefresh(false);
  URL.createObjectURL = vi.fn(() => "blob:report");
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal("fetch", vi.fn((url: string, options?: RequestInit) => {
    if (url.endsWith("/csrf")) return Promise.resolve(Response.json({ token: "token" }));
    if (url.endsWith("/view")) return Promise.resolve(new Response(null, { status: 204 }));
    if (url.endsWith("/render")) {
      renders.push(String(options?.body));
      return new Promise<Response>(() => {});
    }
    return Promise.resolve(Response.json({
      id: "stock", name: "Stock report", version: "v1",
      prompts: [
        { name: "item", label: "Item", kind: "String", optional: false, multiple: false, range: false, choices: [] },
        { name: "asOn", label: "As on", kind: "Date", optional: false, multiple: false, range: false, choices: [] },
      ],
    }));
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = () => render(<CrystalReports reportId="stock" returnLabel="Back" onClose={() => {}} onActivity={() => {}} />);
const lastValues = { item: "INK-200", asOn: "2026-12-19" };

it("opens a report with its last parameters filled in, except dates, and does not run it", async () => {
  saveLastRun("stock:v1", lastValues);
  open();
  expect(await screen.findByLabelText("Item")).toHaveValue("INK-200");
  expect(screen.getByLabelText("As on")).toHaveValue("");
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(renders).toHaveLength(0);
});

it("runs again by itself after a refresh within ten minutes of the last run", async () => {
  saveLastRun("stock:v1", lastValues);
  simulateRefresh();
  open();
  await waitFor(() => expect(renders).toHaveLength(1));
  expect(renders[0]).toContain("INK-200");
  expect(renders[0]).toContain("2026-12-19");
});

it("asks again after a refresh when the last run is older than ten minutes", async () => {
  saveLastRun("stock:v1", lastValues, Date.now() - autoRunWindow - 1000);
  simulateRefresh();
  open();
  expect(await screen.findByLabelText("Item")).toHaveValue("INK-200");
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(renders).toHaveLength(0);
});

it("forgets every report's parameters on sign-in and sign-out, and keeps other storage", () => {
  saveLastRun("stock:v1", lastValues);
  saveLastRun("labels:v3", { code: "1" });
  sessionStorage.setItem("something-else", "kept");
  clearLastRuns();
  expect(readLastRun("stock:v1")).toBeNull();
  expect(readLastRun("labels:v3")).toBeNull();
  expect(sessionStorage.getItem("something-else")).toBe("kept");
});

it("ignores parameters saved by the previous version, so they cannot run by themselves", () => {
  sessionStorage.setItem("1reports:last-run:stock:v1", JSON.stringify(lastValues));
  expect(readLastRun("stock:v1")).toBeNull();
});
