// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { clearPending, flushPending, pendingCount, queueFavorite, queuePreferences, settleFavorite,
  withPendingFavorites } from "./pendingChanges";
import { createLiveRepository } from "./liveRepository";

const ana = "ana@plant.example";
afterEach(() => { clearPending(); vi.unstubAllGlobals(); });

it("shows queued favorites as chosen, only to the person who chose them", () => {
  queueFavorite(ana, "r2", true);
  queueFavorite(ana, "r1", false);
  expect(withPendingFavorites(ana, ["r1"])).toEqual(["r2"]);
  expect(withPendingFavorites("ben@plant.example", ["r1"])).toEqual(["r1"]);
  expect(pendingCount("ANA@plant.example")).toBe(2);
});

it("sends queued changes, keeps them while the connection is down, and drops what the server refuses", async () => {
  queueFavorite(ana, "r1", true);
  queueFavorite(ana, "gone", true);
  queuePreferences(ana, { view: "grid", density: "compact" });
  const offline = { favorite: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")), preferences: vi.fn() };
  expect(await flushPending(ana, offline)).toBe(0);
  expect(pendingCount(ana)).toBe(3);

  const favorite = vi.fn(async (id: string) => { if (id === "gone") throw new ApiError(404); });
  const preferences = vi.fn(async () => undefined);
  expect(await flushPending(ana, { favorite, preferences })).toBe(2);
  expect(favorite).toHaveBeenCalledWith("r1", true);
  expect(preferences).toHaveBeenCalledWith({ view: "grid", density: "compact" });
  expect(pendingCount(ana)).toBe(0);
});

it("never lets an older queued state overwrite a later change that reached the server", () => {
  queueFavorite(ana, "r1", true);
  settleFavorite(ana, "r1");
  expect(pendingCount(ana)).toBe(0);
});

it("keeps a favorite on this device when the server can't be reached", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workspace")) return Response.json({ reports: [], favorites: [], activity: [] });
    throw new TypeError("Failed to fetch");
  }));
  const repository = createLiveRepository(ana);
  expect(await repository.toggleFavorite("r1")).toBe(true);
  expect(pendingCount(ana)).toBe(1);
  expect(await repository.getFavorites()).toEqual(["r1"]);
  // Without a person to keep it for, the failure is reported instead.
  await expect(createLiveRepository().toggleFavorite("r2")).rejects.toThrow();
});
