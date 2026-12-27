/**
 * The parameters of each report's last run, kept for this browser tab only (session storage), so a report
 * opens with them already filled in.
 *
 * A report only runs again on its own after the page is refreshed while that report is open, and only if its
 * last run was recent: opening a report any other way always shows its parameters first. Signing in or out
 * forgets them all, so nothing carries over to the next person or session.
 */

const prefix = "1reports:last-run:";
/** How long after a run a refresh may bring the report straight back without asking. */
export const autoRunWindow = 10 * 60 * 1000;

type Saved = { savedAt: number; values: Record<string, unknown> };

export function saveLastRun(key: string, values: object, now = Date.now()) {
  try { sessionStorage.setItem(prefix + key, JSON.stringify({ savedAt: now, values })); }
  catch { /* storage full or blocked */ }
}

/** The saved values and when they were saved; null if there are none (or they can't be read). */
export function readLastRun(key: string): Saved | null {
  let saved: unknown;
  try { saved = JSON.parse(sessionStorage.getItem(prefix + key) ?? "null"); } catch { return null; }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
  const { savedAt, values } = saved as Partial<Saved>;
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  // Saved by an earlier version (no time recorded): ignored.
  if (typeof savedAt !== "number") return null;
  return { savedAt, values };
}

/** Forgets every report's last parameters (on sign-in and sign-out). */
export function clearLastRuns() {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch { /* storage blocked */ }
}

// Whether this page load was a refresh, and of which address: only the report that was open then may run again
// on its own. The first move to another address ends that, so a report reached afterwards (even the same one)
// shows its parameters as usual.
let reloadedAt: string | null = (() => {
  try {
    const entry = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    return entry?.type === "reload" ? window.location.hash : null;
  } catch { return null; }
})();
if (reloadedAt !== null) window.addEventListener("hashchange", () => { reloadedAt = null; }, { once: true });

/** Whether the page was refreshed while at its current address, and nothing has been opened since. */
export function refreshedHere(): boolean {
  return reloadedAt !== null && reloadedAt === window.location.hash;
}

/** For tests: pretend the page was refreshed at the current address (null: it was not). */
export function simulateRefresh(refreshed = true) { reloadedAt = refreshed ? window.location.hash : null; }
