import { useEffect, useMemo, useState } from "react";
import { normalizeQuery } from "../services/catalog";
import { mayLeaveTo } from "../services/operations";
import { failureMessage } from "../services/network";
import { loadFailure, useAutoRetry, type LoadFailure } from "./useAutoRetry";

/**
 * Back/Forward and typed addresses can't be disabled like a button, so while an operation that would be
 * lost is running (a report being generated), leaving its screen asks first; if the person stays, the
 * address goes back to where it was and no part of the app sees the change. Registered once, before any
 * component listens, so it runs first.
 */
let acceptedHash = typeof window === "undefined" ? "" : window.location.hash;
if (typeof window !== "undefined") {
  window.addEventListener("hashchange", event => {
    const hash = window.location.hash;
    if (hash === acceptedHash) return;
    if (!mayLeaveTo(hash)) {
      event.stopImmediatePropagation();
      window.history.replaceState(null, "", acceptedHash || "#/");
      return;
    }
    acceptedHash = hash;
  });
}
export function navigate(
  page: string,
  params: Record<string, string> = {},
  replace = false,
) {
  const query = new URLSearchParams(params);
  const hash = `#/${page}${query.size ? "?" + query : ""}`;
  if (window.location.hash === hash) return;
  if (replace) {
    window.history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else window.location.hash = hash;
}
export function readRoute() {
  const [page, search = ""] = window.location.hash
    .replace(/^#\/?/, "")
    .split("?");
  const params = new URLSearchParams(search);
  return { page: page || "overview", params, query: normalizeQuery(params) };
}
export function useRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return route;
}
/**
 * Loads what a screen shows. A read that fails is tried again by itself (see useAutoRetry), and its error stays
 * up, with `loading` true, until an attempt succeeds. With `keepPrevious`, the last result stays available while
 * the next one loads and when it fails.
 */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[], keepPrevious = false) {
  const [attempt, setAttempt] = useState(0);
  // `query` changes with what is asked for; `token` also with each attempt at it.
  const query = useMemo(() => ({}), deps);
  const token = useMemo(() => ({}), [query, attempt]);
  const [snapshot, setSnapshot] = useState<{
    query: object;
    token: object;
    data?: T;
    failure?: LoadFailure;
  }>({ query: {}, token: {} });
  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(load)
      .then((data) => {
        if (active) setSnapshot({ query, token, data });
      })
      .catch((error: unknown) => {
        if (active)
          setSnapshot((previous) => ({
            query,
            token,
            data: keepPrevious || previous.query === query ? previous.data : undefined,
            failure: loadFailure(error, previous.query === query ? previous.failure?.count : 0),
          }));
      });
    return () => {
      active = false;
    };
  }, [token]);
  const retry = () => setAttempt((x) => x + 1);
  const failure = snapshot.query === query ? snapshot.failure : undefined;
  useAutoRetry(failure, retry);
  return {
    data: snapshot.query === query || keepPrevious ? snapshot.data : undefined,
    error: failure ? failureMessage(failure.error, "Unable to load this view. Please try again.") : "",
    failure: failure?.error,
    retryAt: failure?.retryAt,
    loading: snapshot.token !== token,
    retry,
  };
}
