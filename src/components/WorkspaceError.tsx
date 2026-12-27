import { useEffect, useState } from "react";
import { explainFailure } from "../services/health";
import { ErrorState } from "./Workspace";

/** The report list couldn't be loaded: names the part that is down when the server can tell (see explainFailure). */
export function WorkspaceError({ message, failure, retry, retryAt, retrying }: {
  message: string; failure: unknown; retry: () => void; retryAt?: number; retrying: boolean;
}) {
  const [explained, setExplained] = useState("");
  useEffect(() => {
    let current = true;
    void explainFailure(failure, "The report workspace is unavailable. Contact your administrator if this continues.")
      .then(text => { if (current) setExplained(text); });
    return () => { current = false; };
  }, [failure]);
  return <ErrorState text={explained || message} retry={retry} retryAt={retryAt} retrying={retrying} />;
}
