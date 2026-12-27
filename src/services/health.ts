import { useEffect, useState } from "react";
import { apiRequest } from "./api";
import { classifyFailure, failureMessage } from "./network";

export type Health = { status: "ok" | "degraded" | "unavailable"; database: "ok" | "unavailable"; reports: "ok" | "starting" };

/** The server's own account of its parts, or null when the API itself can't be reached. */
export async function readHealth(signal: AbortSignal = AbortSignal.timeout(5000)): Promise<Health | null> {
  try {
    const response = await apiRequest("health", { signal });
    // 200 and 503 both carry the report; anything else (a proxy's error page, say) means the API didn't answer.
    if (response.status !== 200 && response.status !== 503) return null;
    const body = await response.json();
    if (body?.database !== "ok" && body?.database !== "unavailable") return null;
    return { status: body.status, database: body.database, reports: body.reports === "ok" ? "ok" : "starting" };
  } catch {
    return null;
  }
}

/**
 * Explains why start-up failed, naming the part that is down when the server can tell: the person's own
 * connection, the 1Reports server, or the database behind it.
 */
export async function explainFailure(failure: unknown, fallback: string): Promise<string> {
  const kind = classifyFailure(failure);
  if (kind === "offline" || kind === "refused") return failureMessage(failure, fallback);
  const health = await readHealth();
  if (health?.database === "unavailable")
    return "1Reports is running, but its database isn't responding. Contact your administrator; there is nothing to fix on your side.";
  if (health?.reports === "starting" && kind === "server")
    return "1Reports is still starting up. Try again in a minute.";
  return failureMessage(failure, fallback);
}

/**
 * While `active` (a start-up that has been slow), asks the server how its parts are every `everyMs`:
 * undefined until the first answer, null while the server can't be reached.
 */
export function useHealthWhile(active: boolean, everyMs = 10_000) {
  const [health, setHealth] = useState<Health | null | undefined>();
  useEffect(() => {
    setHealth(undefined);
    if (!active) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const check = async () => {
      const result = await readHealth(AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
      if (controller.signal.aborted) return;
      setHealth(result);
      timer = window.setTimeout(check, everyMs);
    };
    void check();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [active, everyMs]);
  return health;
}
