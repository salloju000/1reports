import { useSyncExternalStore } from "react";

/**
 * The last workspace (report list, favorites, recent activity) this browser loaded for the signed-in person,
 * so the next visit can show it at once and refresh it in the background, and a dropped connection leaves the
 * catalog readable. One person's copy at a time, kept at most `maxAgeMs`, and removed on sign-out.
 */
export type SavedWorkspace = {
  reports: { id: string; name: string; category: string; updatedAt: string }[];
  favorites: string[];
  activity: { reportId: string; interactionId: string; kind: string; at: string }[];
};

const key = "1reports-workspace-v1";
const maxAgeMs = 14 * 24 * 60 * 60 * 1000;

let storage: Storage | undefined;
try { storage = window.localStorage; } catch { /* storage blocked: nothing is kept */ }

const isText = (value: unknown): value is string => typeof value === "string";
/** Whether an answer is a workspace at all: checked on what the server sends and on what was saved. */
export function isWorkspace(data: unknown): data is SavedWorkspace {
  const d = data as Partial<SavedWorkspace> | null;
  return !!d && Array.isArray(d.reports) && Array.isArray(d.favorites) && Array.isArray(d.activity) &&
    d.reports.every(r => r && isText(r.id) && isText(r.name) && isText(r.category) && isText(r.updatedAt)) &&
    d.favorites.every(isText) &&
    d.activity.every(a => a && isText(a.reportId) && isText(a.interactionId) && isText(a.kind) && isText(a.at));
}

/** Who the copy belongs to: compared case-insensitively, as sign-in is. */
const ownerKey = (owner: string) => owner.trim().toLowerCase();

export function loadWorkspace(owner: string): { data: SavedWorkspace; savedAt: string } | undefined {
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? "null");
    if (saved?.version !== 1 || saved.owner !== ownerKey(owner) || !isText(saved.savedAt)) return undefined;
    const age = Date.now() - Date.parse(saved.savedAt);
    if (!(age >= 0 && age < maxAgeMs) || !isWorkspace(saved.data)) return undefined;
    return { data: saved.data, savedAt: saved.savedAt };
  } catch {
    return undefined;
  }
}

export function saveWorkspace(owner: string, data: SavedWorkspace) {
  try {
    storage?.setItem(key, JSON.stringify({ version: 1, owner: ownerKey(owner), savedAt: new Date().toISOString(), data }));
  } catch {
    // Full or blocked storage only costs the instant start.
  }
}

export function clearWorkspace() {
  try { storage?.removeItem(key); } catch { /* nothing kept */ }
  setFreshness({ state: "live" });
}

/** Whether the workspace on screen is the server's current one, or the saved copy (and since when). */
export type Freshness = { state: "live" } | { state: "saved"; savedAt: string; refreshing: boolean };

let freshness: Freshness = { state: "live" };
const listeners = new Set<() => void>();
export function setFreshness(next: Freshness) {
  if (JSON.stringify(next) === JSON.stringify(freshness)) return;
  freshness = next;
  listeners.forEach(listener => listener());
}
export function useWorkspaceFreshness() {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => freshness, () => freshness);
}
