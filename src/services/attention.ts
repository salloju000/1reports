import { useSyncExternalStore } from "react";

/**
 * Tells someone who switched to another tab or window that a report run has ended: the tab title shows it
 * ("✓ Ready", "! Failed", with a count for several reports) until they come back, and, if they agreed, the
 * system shows a notification. Nothing happens while the tab is in view: the page itself shows the outcome.
 */

const supported = () => typeof Notification !== "undefined" && window.isSecureContext;

let unseen = { ready: 0, failed: 0 };
let shownPrefix = "";

function titlePrefix() {
  const { ready, failed } = unseen;
  if (failed) return failed + ready > 1 ? `! ${failed} failed · ` : "! Failed · ";
  return ready > 1 ? `✓ ${ready} ready · ` : "✓ Ready · ";
}

function seen() {
  if (document.visibilityState !== "visible") return;
  document.removeEventListener("visibilitychange", seen);
  window.removeEventListener("focus", seen);
  unseen = { ready: 0, failed: 0 };
  setPrefix("");
}

/** Puts `prefix` before the page's own title, replacing any earlier one (the page may have changed its title). */
function setPrefix(prefix: string) {
  const title = shownPrefix && document.title.startsWith(shownPrefix) ? document.title.slice(shownPrefix.length) : document.title;
  shownPrefix = prefix;
  document.title = prefix + title;
}

/** A report run has ended; `name` is the report's name. Returns true when the person was told (tab hidden). */
export function reportFinished(outcome: "ready" | "failed", name: string): boolean {
  if (document.visibilityState === "visible") return false;
  if (!unseen.ready && !unseen.failed) {
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("focus", seen);
  }
  unseen = { ...unseen, [outcome]: unseen[outcome] + 1 };
  setPrefix(titlePrefix());

  if (supported() && Notification.permission === "granted") {
    try {
      const notification = new Notification(outcome === "ready" ? `${name} is ready` : `${name} couldn't be generated`, {
        body: outcome === "ready" ? "Open 1Reports to view it." : "Open 1Reports to see why and try again.",
        tag: `1reports-run-${name}`,
      });
      notification.onclick = () => { window.focus(); notification.close(); };
    } catch {
      // Some browsers only allow notifications from a service worker: the tab title still says it.
    }
  }
  return true;
}

/* Whether the person can be offered notifications, and their answer, for the "Notify me" control. */
const listeners = new Set<() => void>();
const permission = () => (supported() ? Notification.permission : "unsupported");
export function useNotificationPermission() {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, permission, () => "unsupported" as const);
}

/** Asks for permission; only call from a click, as browsers require. */
export async function askToNotify() {
  if (!supported() || Notification.permission !== "default") return;
  try { await Notification.requestPermission(); } finally { listeners.forEach(listener => listener()); }
}
