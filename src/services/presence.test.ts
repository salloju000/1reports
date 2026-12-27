// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "./api";
import { unattended } from "./presence";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("marks requests made while nobody has touched the page for a minute, until someone does", async () => {
  vi.useFakeTimers();
  const sent: Headers[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_: string, options?: RequestInit) => {
    sent.push(new Headers(options?.headers));
    return new Response(null, { status: 204 });
  }));
  window.dispatchEvent(new Event("keydown"));
  await apiRequest("auth/me");
  expect(sent[0].has("X-Hub-Idle")).toBe(false);

  vi.setSystemTime(Date.now() + 60_000);
  expect(unattended()).toBe(true);
  await apiRequest("auth/me", { headers: { "X-CSRF-TOKEN": "token" } });
  expect(sent[1].get("X-Hub-Idle")).toBe("1");
  expect(sent[1].get("X-CSRF-TOKEN")).toBe("token");

  window.dispatchEvent(new Event("pointerdown"));
  await apiRequest("auth/me");
  expect(sent[2].has("X-Hub-Idle")).toBe(false);
});
