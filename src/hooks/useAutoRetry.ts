import { useEffect, useRef } from "react";
import { autoRetryDelay, mayRecover } from "../services/network";

/** A read that failed: how often in a row, and when it is tried again by itself (never, if waiting won't help). */
export type LoadFailure = { error: unknown; count: number; retryAt?: number };

/** Records a failure after `previous` ones, and decides whether and when to try again. */
export function loadFailure(error: unknown, previous = 0): LoadFailure {
  const count = previous + 1;
  return { error, count, retryAt: mayRecover(error) ? Date.now() + autoRetryDelay(count) * 1000 : undefined };
}

/**
 * Tries a failed read again: when its pause is over, or at once when the browser comes back online or the person
 * comes back to the tab. Once per failure; the next failure (a new object) arms it again.
 */
export function useAutoRetry(failure: LoadFailure | undefined, retry: () => void) {
  const latest = useRef(retry);
  latest.current = retry;
  useEffect(() => {
    if (failure?.retryAt === undefined) return;
    const stop = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", fire);
      document.removeEventListener("visibilitychange", visible);
    };
    const fire = () => { stop(); latest.current(); };
    const visible = () => { if (document.visibilityState === "visible") fire(); };
    const timer = window.setTimeout(fire, Math.max(0, failure.retryAt - Date.now()));
    window.addEventListener("online", fire);
    document.addEventListener("visibilitychange", visible);
    return stop;
  }, [failure]);
}
