import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * How the browser's connection to the Hub API is doing, and what a failed request means.
 *
 * - A request that is merely slow is not an error: after `slowAfterMs` it marks the connection as slow, so the
 *   page can say so, and it keeps waiting until its own timeout.
 * - A read that fails for a reason that may pass on its own (no network, a timeout, a server error or an API that
 *   is restarting) is retried a few times with a growing pause before the failure is shown.
 * - A failure is described by what happened: offline, too slow, unreachable, or a problem on the server.
 */

/** Tunable timings; tests shorten them. */
export const networkPolicy = {
  /** A read still pending after this long marks the connection as slow. */
  slowAfterMs: 4000,
  /** Pauses between attempts of a retried read; one attempt more than there are pauses. */
  retryDelaysMs: [1000, 3000],
  /** Each attempt of a read gives up after this long. */
  attemptTimeoutMs: 15000,
};

export type FailureKind = "offline" | "timeout" | "unreachable" | "server" | "refused";

/** An HTTP status from the API; kept apart from api.ts's ApiError so this module has no dependencies. */
function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;

export function classifyFailure(error: unknown): FailureKind {
  const status = statusOf(error);
  if (status !== undefined) return status >= 500 ? "server" : "refused";
  if (!online()) return "offline";
  if (error instanceof DOMException && error.name === "TimeoutError") return "timeout";
  // fetch rejects with a TypeError when the network, DNS, TLS or the server's socket fails.
  if (error instanceof TypeError) return "unreachable";
  return "refused";
}

/** Whether trying again soon could succeed without anyone changing anything. */
export function isTransient(error: unknown) {
  const status = statusOf(error);
  if (status !== undefined) return status === 408 || status === 502 || status === 503 || status === 504;
  const kind = classifyFailure(error);
  return kind === "offline" || kind === "timeout" || kind === "unreachable";
}

/**
 * Whether a failed read is worth sending again. Wider than isTransient, which also decides what happens to
 * changes: reading twice is harmless, and the API answers 500 for a passing database problem as well as a lasting one.
 */
export function isRetryableRead(error: unknown) {
  return isTransient(error) || (statusOf(error) ?? 0) >= 500;
}

/** Whether a screen whose read failed may come right by itself: everything but the server refusing the request. */
export function mayRecover(error: unknown) {
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 408 || status === 429;
}

/** A message for a request that failed, by what went wrong; `fallback` covers everything else. */
export function failureMessage(error: unknown, fallback: string) {
  switch (classifyFailure(error)) {
    case "offline": return "You're offline. Check your internet connection and try again.";
    case "timeout": return "The connection is too slow to reach the server right now. Check your internet connection and try again.";
    case "unreachable": return "Unable to reach the server. Check your internet connection and try again.";
    case "server": return "The server ran into a problem. Try again in a moment, or contact your administrator if it continues.";
    default: return fallback;
  }
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal!.reason); };
  signal?.addEventListener("abort", stop, { once: true });
});

/** Resolves once the browser reports a network connection (at once if it already has one). */
export function whenOnline(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (online()) return resolve();
    if (signal?.aborted) return reject(signal.reason);
    const done = () => { cleanup(); resolve(); };
    const stop = () => { cleanup(); reject(signal!.reason); };
    const cleanup = () => { window.removeEventListener("online", done); signal?.removeEventListener("abort", stop); };
    window.addEventListener("online", done);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Runs `attempt` with its own timeout, again after a pause when it fails for a transient reason, and waits for
 * the browser to come back online before an attempt. A cancellation through `signal` is never retried.
 */
export async function withRetry<T>(attempt: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const delays = networkPolicy.retryDelaysMs;
  for (let index = 0; ; index++) {
    await whenOnline(signal);
    const timer = AbortSignal.timeout(networkPolicy.attemptTimeoutMs);
    try {
      return await attempt(signal ? AbortSignal.any([signal, timer]) : timer);
    } catch (error) {
      if (signal?.aborted || index >= delays.length || !isRetryableRead(error)) throw error;
      await sleep(delays[index], signal);
    }
  }
}

/* The connection's state, shared by every request and read by the notices. */
let slowRequests = 0;
// Bumped by a reset, so reads started before it don't change the counts after it.
let generation = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/** Marks the connection slow while `promise` is still pending after `slowAfterMs`. */
export function trackSlow<T>(promise: Promise<T>): Promise<T> {
  let counted = false;
  const born = generation;
  const timer = setTimeout(() => { if (born !== generation) return; counted = true; slowRequests++; notify(); }, networkPolicy.slowAfterMs);
  const settle = () => {
    clearTimeout(timer);
    if (!counted || born !== generation) return;
    slowRequests--;
    notify();
  };
  promise.then(settle, settle);
  return promise;
}

/** For tests: forget any reads still pending. */
export function resetConnection() {
  slowRequests = 0;
  generation++;
  notify();
}

export type ConnectionState = "online" | "slow" | "offline";

/** "offline" when the browser has no network, "slow" while a read is taking longer than it should. */
export function useConnectionState(): ConnectionState {
  return useSyncExternalStore(subscribe,
    () => !online() ? "offline" : slowRequests > 0 ? "slow" : "online",
    () => "online");
}

/** True once `active` has stayed true for `slowAfterMs`: for one screen's own wait, such as starting up. */
export function useSlowWait(active: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!active) return;
    const timer = setTimeout(() => setSlow(true), networkPolicy.slowAfterMs);
    return () => clearTimeout(timer);
  }, [active]);
  return active && slow;
}

export const slowConnectionMessage = "Your internet connection is slow. Please wait while we try to connect.";

/**
 * A plain-text account of a failure for a person to paste into a message to support: what they saw, what kind
 * of failure it was, and the server's id for the request when it answered (so its log entries can be found).
 * Holds nothing secret: no cookies, tokens or form values.
 */
export function failureDetails(error: unknown, message: string, at = new Date()) {
  const requestId = (error as { requestId?: unknown } | null)?.requestId;
  const lines = [
    "1Reports connection problem",
    `Time: ${at.toISOString()}`,
    `Message: ${message}`,
    `Type: ${classifyFailure(error)}`,
    statusOf(error) !== undefined ? `HTTP status: ${statusOf(error)}` : "",
    typeof requestId === "string" && requestId ? `Request ID: ${requestId}` : "",
    `Address: ${window.location.origin}${window.location.pathname}`,
    `Browser online: ${online() ? "yes" : "no"}`,
    `Browser: ${navigator.userAgent}`,
  ];
  return lines.filter(Boolean).join("\n");
}

/** Seconds before the next automatic retry after `failures` failures in a row: 10, 20, 40, then every 60. */
export const autoRetryDelay = (failures: number) => Math.min(60, 10 * 2 ** Math.max(0, failures - 1));
