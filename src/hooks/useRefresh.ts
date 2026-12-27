import { useEffect, useState } from "react";

/** Counts up every `every` milliseconds while the page is in view, at once when it comes back into view, and on request. */
export function useRefresh(every: number) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") setRevision(value => value + 1); };
    const timer = window.setInterval(refresh, every);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [every]);
  return [revision, () => setRevision(value => value + 1)] as const;
}
