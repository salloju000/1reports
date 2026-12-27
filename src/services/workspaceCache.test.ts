// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createLiveRepository, workspaceRefreshed } from "./liveRepository";
import { clearWorkspace, loadWorkspace, saveWorkspace, useWorkspaceFreshness } from "./workspaceCache";
import { renderHook } from "@testing-library/react";

const workspace = (name: string) => ({
  reports: [{ id: "r1", name, category: "Sales", updatedAt: "2026-12-01T00:00:00Z" }],
  favorites: ["r1"],
  activity: [],
});

afterEach(() => {
  clearWorkspace();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps one person's copy, never shows it to someone else, and forgets it on sign-out", () => {
  saveWorkspace("Ana@Plant.example", workspace("Daily sales"));
  expect(loadWorkspace("ana@plant.example")?.data.reports[0].name).toBe("Daily sales");
  expect(loadWorkspace("ben@plant.example")).toBeUndefined();
  clearWorkspace();
  expect(loadWorkspace("ana@plant.example")).toBeUndefined();
});

it("ignores a copy that is too old or not in the expected shape", () => {
  saveWorkspace("ana@plant.example", workspace("Daily sales"));
  vi.useFakeTimers({ now: Date.now() + 15 * 24 * 60 * 60 * 1000 });
  expect(loadWorkspace("ana@plant.example")).toBeUndefined();
  vi.useRealTimers();
  localStorage.setItem("1reports-workspace-v1", JSON.stringify({ version: 1, owner: "ana@plant.example",
    savedAt: new Date().toISOString(), data: { reports: "nope" } }));
  expect(loadWorkspace("ana@plant.example")).toBeUndefined();
});

it("shows the saved copy at once, then the server's list when it arrives", async () => {
  saveWorkspace("ana@plant.example", workspace("Daily sales (saved)"));
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { answer = resolve; })));
  const refreshed = vi.fn();
  window.addEventListener(workspaceRefreshed, refreshed);
  const freshness = renderHook(() => useWorkspaceFreshness());

  const repository = createLiveRepository("ana@plant.example");
  expect((await repository.getReport("r1"))?.name).toBe("Daily sales (saved)");
  expect(freshness.result.current).toMatchObject({ state: "saved", refreshing: true });

  answer(Response.json(workspace("Daily sales (live)")));
  await vi.waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  expect((await repository.getReport("r1"))?.name).toBe("Daily sales (live)");
  expect(loadWorkspace("ana@plant.example")?.data.reports[0].name).toBe("Daily sales (live)");
  await vi.waitFor(() => expect(freshness.result.current).toEqual({ state: "live" }));
  window.removeEventListener(workspaceRefreshed, refreshed);
});

it("falls back to the saved copy when the connection drops, and not when the session has expired", async () => {
  saveWorkspace("ana@plant.example", workspace("Daily sales"));
  const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetch);
  const freshness = renderHook(() => useWorkspaceFreshness());
  const repository = createLiveRepository();
  // No owner: nothing saved is used.
  await expect(repository.getFavorites()).rejects.toThrow();

  const owned = createLiveRepository("ana@plant.example");
  await owned.getFavorites(); // the saved copy, while the first read fails
  await vi.waitFor(() => expect(freshness.result.current).toMatchObject({ state: "saved", refreshing: false }));
  expect(await owned.getFavorites()).toEqual(["r1"]);

  fetch.mockResolvedValue(new Response(null, { status: 401 }));
  await expect(owned.getFavorites()).rejects.toThrow();
});
