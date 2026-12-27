import { useEffect, useRef, useState } from "react";
import { Check, CloudOff, Copy, RotateCw, Wifi, WifiOff, X } from "lucide-react";
import type { Health } from "../services/health";
import { BrandLogo, productName } from "./Brand";
import { slowConnectionMessage, useConnectionState } from "../services/network";
import { useWorkspaceFreshness } from "../services/workspaceCache";
import { usePendingCount } from "../services/pendingChanges";

const offlineMessage = `You're offline. ${productName} will reconnect as soon as your internet connection is back.`;

/** One line about the connection, in the style of the workspace notices. Nothing when the connection is fine. */
function Notice({ kind, className = "" }: { kind: "slow" | "offline"; className?: string }) {
  const Icon = kind === "offline" ? WifiOff : Wifi;
  return (
    <div className={`preview-notice connection-notice ${className}`} role="status" aria-live="polite">
      <span className="preview-notice-icon"><Icon size={15} aria-hidden="true" /></span>
      <p>
        <strong>{kind === "offline" ? "No internet connection" : "Slow connection"}</strong>
        <span>{kind === "offline" ? offlineMessage : slowConnectionMessage}</span>
      </p>
      {kind === "slow" && <span className="spinner connection-notice-spinner" aria-hidden="true" />}
    </div>
  );
}

/** Above the workspace: says when the browser is offline, or while reads are taking longer than they should. */
export function ConnectionBanner() {
  const state = useConnectionState();
  return state === "online" ? null : <Notice kind={state} />;
}

type Step = { label: string; state: "done" | "active" | "waiting" | "failed"; note?: string };

/** What start-up is waiting on, from the server's own account (see useHealthWhile); shown once it is slow. */
function startupSteps(health: Health | null | undefined): Step[] {
  const reached = !!health;
  return [
    { label: "Reach the 1Reports server", state: reached ? "done" : "active",
      note: health === null ? "No answer yet" : undefined },
    { label: "Reach the report database",
      state: !reached ? "waiting" : health.database === "ok" ? "done" : "failed",
      note: health?.database === "unavailable" ? "Not responding; your administrator may need to check it" : undefined },
    { label: "Check your sign-in", state: reached && health.database === "ok" ? "active" : "waiting" },
  ];
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol className="startup-steps" aria-label="Connection steps">
      {steps.map(step => (
        <li key={step.label} className={`startup-step ${step.state}`}>
          <span className="startup-step-mark" aria-hidden="true">
            {step.state === "done" ? <Check size={12} strokeWidth={2.6} />
              : step.state === "failed" ? <X size={12} strokeWidth={2.6} />
              : step.state === "active" ? <span className="spinner" /> : null}
          </span>
          <span>
            {step.label}
            <span className="sr-only">: {{ done: "done", active: "in progress", waiting: "waiting", failed: "failed" }[step.state]}</span>
            {step.note && <small>{step.note}</small>}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Over the start-up skeleton: offline, or slow once the wait has gone on, with what it is waiting on. */
export function StartupNotice({ slow, health }: { slow: boolean; health?: Health | null }) {
  const state = useConnectionState();
  const kind = state === "offline" ? "offline" : slow || state === "slow" ? "slow" : undefined;
  if (!kind) return null;
  return (
    <div className="startup-notice">
      <Notice kind={kind} />
      {kind === "slow" && slow && <StepList steps={startupSteps(health)} />}
    </div>
  );
}

/**
 * Start-up could not reach the server even after retrying: say why, try again by itself after a pause (at once
 * when the browser comes back online), and let the person copy the details for support.
 */
export function ConnectionError({ message, details, retryInSeconds, onRetry }: {
  message: string;
  /** Plain text for support (see failureDetails). */
  details?: string;
  /** Retry by itself after this many seconds; none for a failure that waiting won't fix. */
  retryInSeconds?: number;
  onRetry: () => void;
}) {
  const state = useConnectionState();
  const [remaining, setRemaining] = useState(retryInSeconds);
  const [copied, setCopied] = useState<"" | "copied" | "select">("");
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const waitingForNetwork = state === "offline";

  useEffect(() => {
    if (retryInSeconds === undefined || waitingForNetwork) return;
    const deadline = Date.now() + retryInSeconds * 1000;
    setRemaining(retryInSeconds);
    const timer = window.setInterval(() => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left <= 0) {
        window.clearInterval(timer);
        retry.current();
      } else setRemaining(left);
    }, 250);
    return () => window.clearInterval(timer);
  }, [retryInSeconds, waitingForNetwork]);

  // Back online: no reason to wait out the countdown.
  useEffect(() => {
    const back = () => retry.current();
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, []);

  async function copy() {
    if (!details) return;
    try {
      await navigator.clipboard.writeText(details);
      setCopied("copied");
    } catch {
      // No clipboard access (an http page, or permission refused): show the text to copy by hand.
      setCopied("select");
    }
  }

  return (
    <main className="sign-in-layout">
      <div className="sign-in-backdrop" aria-hidden="true" />
      <section className="sign-in-hero" aria-hidden="true">
        <BrandLogo />
        <p className="sign-in-tagline">Find <span>|</span> Run <span>|</span> Print</p>
      </section>
      <section className="hub-sign-in connection-error" aria-labelledby="connection-error-title">
        <BrandLogo className="sign-in-compact-logo" />
        <span className="connection-error-icon" aria-hidden="true"><CloudOff size={22} strokeWidth={1.7} /></span>
        <h1 id="connection-error-title">Can't connect to {productName}</h1>
        <p className="error-banner" role="alert">{message}</p>
        <button className="button primary sign-in-submit" type="button" onClick={onRetry} autoFocus>
          <RotateCw size={15} aria-hidden="true" /> {retryInSeconds === undefined ? "Try again" : "Try again now"}
        </button>
        {retryInSeconds !== undefined && (
          <p className="connection-error-countdown" role="status" aria-live="polite">
            {waitingForNetwork ? "Waiting for your internet connection to come back…"
              : `Trying again automatically in ${remaining ?? retryInSeconds}s.`}
          </p>
        )}
        {details && (
          <div className="connection-error-details">
            <button className="text-button" type="button" onClick={() => void copy()}>
              {copied === "copied" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copied === "copied" ? "Details copied" : "Copy details for support"}
            </button>
            {copied === "select" && (
              <textarea readOnly aria-label="Connection details" value={details} rows={6}
                ref={field => field?.select()} />
            )}
          </div>
        )}
      </section>
      <footer className="sign-in-footer">© {new Date().getFullYear()} {productName}. All rights reserved.</footer>
    </main>
  );
}

const savedTime = (at: string) => {
  const date = new Date(at), today = new Date().toDateString() === date.toDateString();
  return today ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

/** The catalog on screen is this browser's saved copy because the server couldn't be reached for a fresh one. */
export function SavedWorkspaceNotice({ onRetry }: { onRetry: () => void }) {
  const freshness = useWorkspaceFreshness();
  const offline = useConnectionState() === "offline";
  // While a refresh is under way the saved list is only standing in for a moment; offline, it stays.
  if (freshness.state !== "saved" || (freshness.refreshing && !offline)) return null;
  return (
    <div className="info-banner" role="status">
      <span>
        <strong>Showing your saved reports from {savedTime(freshness.savedAt)}.</strong>{" "}
        {offline ? "The list will update when you're back online; running a report needs a connection."
          : `${productName} couldn't get the latest list; running a report needs a connection.`}
      </span>
      {!offline && <button className="text-button" type="button" onClick={onRetry}>Refresh</button>}
    </div>
  );
}

/** Changes made offline that haven't reached the server yet. */
export function PendingChangesNotice({ owner, onSync }: { owner?: string; onSync: () => void }) {
  const count = usePendingCount(owner);
  const state = useConnectionState();
  if (!count) return null;
  return (
    <div className="info-banner" role="status">
      <span>
        <strong>{count === 1 ? "1 change" : `${count} changes`} saved on this device.</strong>{" "}
        {state === "offline" ? "They'll be sent when you're back online." : "They haven't reached the server yet."}
      </span>
      {state !== "offline" && <button className="text-button" type="button" onClick={onSync}>Send now</button>}
    </div>
  );
}

/** In the top bar only while this device has no network connection; the rest of the time there is nothing to say. */
export function ConnectionIndicator() {
  if (useConnectionState() !== "offline") return null;
  return (
    <span className="connection-indicator" role="img" tabIndex={0} aria-label="Offline" data-tooltip="Offline">
      <WifiOff size={16} strokeWidth={1.9} aria-hidden="true" />
    </span>
  );
}
