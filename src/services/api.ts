/// <reference types="vite/client" />
import { trackSlow, withRetry } from "./network";
import { unattended } from "./presence";

export function apiUrl(route: string, base = import.meta.env.BASE_URL) {
  return `${base}api/${route}`;
}

export async function apiRequest(route: string, options: RequestInit = {}) {
  const request = fetch(apiUrl(route), {
    ...options,
    ...(unattended() ? { headers: { ...(options.headers as Record<string, string> | undefined), "X-Hub-Idle": "1" } } : {}),
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
  });
  // Reads should be quick: one still pending after a few seconds means the connection is slow. Writes such as
  // running a report legitimately take longer, so they don't count.
  const read = !options.method || options.method.toUpperCase() === "GET";
  const response = await (read ? trackSlow(request) : request);
  if (response.status === 401 && !route.startsWith("auth/")) {
    window.dispatchEvent(new CustomEvent("hub-unauthorized", { detail: endReason(response) }));
  }
  return response;
}

/** Why the server closed the session (an administrator, a new password…); null when it simply ran out. */
export const endReason = (response: Response) => response.headers.get("X-Hub-Session-Ended");

export class ApiError extends Error {
  /** `requestId` is the id the server logged the request under (its X-Request-Id header), for support. */
  constructor(readonly status: number, readonly requestId?: string) {
    super(`Hub API returned HTTP ${status}.`);
  }
  static from(response: Response) {
    return new ApiError(response.status, response.headers.get("X-Request-Id") ?? undefined);
  }
}

export async function csrfToken(signal: AbortSignal): Promise<string> {
  const response = await apiRequest("auth/csrf", { signal });
  if (!response.ok) throw ApiError.from(response);
  const result = await response.json();
  if (typeof result?.token !== "string" || !result.token) {
    throw new Error("The Hub authentication API is unavailable.");
  }
  return result.token;
}

/** A request the server refused for a reason the person can fix: field messages, or one message for the form. */
export class FormError extends Error {
  constructor(readonly fields: Record<string, string>, message = "Check the highlighted fields.") {
    super(message);
  }
}

/** Reads JSON, retrying when the network or the server is briefly unavailable (see services/network). */
export async function readJson<T>(route: string): Promise<T> {
  return withRetry(async signal => {
    const response = await apiRequest(route, { signal });
    if (!response.ok) throw ApiError.from(response);
    return response.json();
  });
}

/** Sends JSON with the CSRF token, waiting up to `limit` milliseconds; a 400 with field errors, or an explained 400, 403 or 409, becomes a FormError. */
export async function sendJson<T>(route: string, method: string, body?: unknown, limit = 15_000): Promise<T> {
  const signal = AbortSignal.timeout(limit);
  const token = await csrfToken(signal);
  const response = await apiRequest(route, {
    method, signal,
    headers: { "X-CSRF-TOKEN": token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.ok) return response.status === 204 ? (undefined as T) : response.json();
  const problem = await response.json().catch(() => null);
  if (response.status === 400 && problem?.errors && typeof problem.errors === "object") {
    const fields = Object.fromEntries(Object.entries(problem.errors as Record<string, unknown>)
      .map(([name, value]) => [name, Array.isArray(value) ? value.join(" ") : String(value)]));
    throw new FormError(fields);
  }
  if ([400, 403, 409].includes(response.status) && typeof problem?.detail === "string")
    throw new FormError({}, problem.detail);
  throw ApiError.from(response);
}
