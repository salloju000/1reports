import { useSyncExternalStore } from "react";
import type { Preferences } from "../types";
import { isTransient } from "./network";

/**
 * Small changes made while the server can't be reached: favorites and display preferences. They take effect at
 * once on this device and are sent when the connection returns. Each is stored as its final state (favorite or
 * not, the chosen view), so sending one twice, or after a later change, is harmless. Kept per person in this
 * browser, and dropped on sign-out.
 */
type Pending = { version: 1; owner: string; favorites: Record<string, boolean>; preferences?: Preferences };

const key = "1reports-pending-v1";
let storage: Storage | undefined;
try { storage = window.localStorage; } catch { /* storage blocked: changes are kept for this page only */ }
let memory: Pending | undefined;

const ownerKey = (owner: string) => owner.trim().toLowerCase();
const empty = (owner: string): Pending => ({ version: 1, owner: ownerKey(owner), favorites: {} });

function read(owner: string): Pending {
  try {
    const saved = memory ?? JSON.parse(storage?.getItem(key) ?? "null");
    if (saved?.version === 1 && saved.owner === ownerKey(owner) && saved.favorites && typeof saved.favorites === "object" &&
        Object.values(saved.favorites).every(value => typeof value === "boolean")) return saved;
  } catch { /* unreadable: start again */ }
  return empty(owner);
}

const listeners = new Set<() => void>();
let version = 0;
function write(pending: Pending | undefined) {
  memory = pending;
  try {
    if (pending && (Object.keys(pending.favorites).length || pending.preferences)) storage?.setItem(key, JSON.stringify(pending));
    else storage?.removeItem(key);
  } catch { /* kept in memory for this page */ }
  version++;
  listeners.forEach(listener => listener());
}

export function queueFavorite(owner: string, id: string, favorite: boolean) {
  const pending = read(owner);
  write({ ...pending, favorites: { ...pending.favorites, [id]: favorite } });
}

/** A favorite change reached the server directly: an older unsent state for it must not follow later. */
export function settleFavorite(owner: string, id: string) {
  const pending = read(owner);
  if (!(id in pending.favorites)) return;
  const { [id]: _, ...rest } = pending.favorites;
  write({ ...pending, favorites: rest });
}

/** Preferences reached the server directly: likewise for an older unsent choice. */
export function settlePreferences(owner: string) {
  const pending = read(owner);
  if (pending.preferences) write({ ...pending, preferences: undefined });
}

export function queuePreferences(owner: string, preferences: Preferences) {
  write({ ...read(owner), preferences });
}

/** Favorites with the unsent changes applied, so the page shows what the person chose. */
export function withPendingFavorites(owner: string | undefined, favorites: string[]) {
  if (!owner) return favorites;
  const changes = Object.entries(read(owner).favorites);
  if (!changes.length) return favorites;
  const result = new Set(favorites);
  for (const [id, favorite] of changes) {
    if (favorite) result.add(id);
    else result.delete(id);
  }
  return [...result];
}

export function pendingCount(owner: string) {
  const pending = read(owner);
  return Object.keys(pending.favorites).length + (pending.preferences ? 1 : 0);
}

export function clearPending() {
  write(undefined);
}

let flushing: Promise<number> | undefined;
/**
 * Sends the unsent changes, oldest state first; returns how many went. A change the server refuses (the report
 * was withdrawn, say) is dropped, since retrying won't help; one that fails for want of a connection stays.
 */
export function flushPending(owner: string, send: {
  favorite: (id: string, favorite: boolean) => Promise<unknown>;
  preferences: (preferences: Preferences) => Promise<unknown>;
}): Promise<number> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    for (const [id, favorite] of Object.entries(read(owner).favorites)) {
      try {
        await send.favorite(id, favorite);
        sent++;
      } catch (failure) {
        if (isTransient(failure)) return sent;
      }
      const now = read(owner);
      // Changed again while this one was sending: keep the newer state for the next round.
      if (now.favorites[id] === favorite) {
        const { [id]: _, ...rest } = now.favorites;
        write({ ...now, favorites: rest });
      }
    }
    const preferences = read(owner).preferences;
    if (preferences) {
      try {
        await send.preferences(preferences);
        sent++;
      } catch (failure) {
        if (isTransient(failure)) return sent;
      }
      const now = read(owner);
      if (JSON.stringify(now.preferences) === JSON.stringify(preferences)) write({ ...now, preferences: undefined });
    }
    return sent;
  })().finally(() => { flushing = undefined; });
  return flushing;
}

/** How many changes are waiting to be sent, kept current. */
export function usePendingCount(owner: string | undefined) {
  useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => version, () => version);
  return owner ? pendingCount(owner) : 0;
}
