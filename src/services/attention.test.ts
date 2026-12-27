// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { reportFinished } from "./attention";

let visibility: DocumentVisibilityState = "visible";
vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
const comeBack = () => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); };

afterEach(() => { comeBack(); vi.unstubAllGlobals(); });

it("says nothing while the tab is in view: the page shows the outcome", () => {
  document.title = "Reports · 1Reports";
  expect(reportFinished("ready", "Daily sales")).toBe(false);
  expect(document.title).toBe("Reports · 1Reports");
});

it("marks the tab title while away, counts several runs, and clears it on return", () => {
  document.title = "Reports · 1Reports";
  visibility = "hidden";
  reportFinished("ready", "Daily sales");
  expect(document.title).toBe("✓ Ready · Reports · 1Reports");
  reportFinished("ready", "Waste");
  expect(document.title).toBe("✓ 2 ready · Reports · 1Reports");
  reportFinished("failed", "Stock");
  expect(document.title).toBe("! 1 failed · Reports · 1Reports");
  // The page changed its own title meanwhile: that title is kept, without the mark.
  document.title = "! 1 failed · Favorites · 1Reports";
  comeBack();
  expect(document.title).toBe("Favorites · 1Reports");
});

it("shows a system notification only when the person has agreed to them", () => {
  const shown: string[] = [];
  class FakeNotification {
    static permission: NotificationPermission = "denied";
    onclick: (() => void) | null = null;
    constructor(title: string) { shown.push(title); }
    close() {}
  }
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("isSecureContext", true);
  visibility = "hidden";
  reportFinished("ready", "Daily sales");
  expect(shown).toEqual([]);
  FakeNotification.permission = "granted";
  reportFinished("failed", "Stock");
  expect(shown).toEqual(["Stock couldn't be generated"]);
});
