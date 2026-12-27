import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, FolderOpen, ChevronRight } from "lucide-react";
import { navigate } from "../hooks/useHub";
import { useHub } from "../services/HubContext";
import { useConnectionState } from "../services/network";
import { categoryIcons } from "../data/categoryIcons";
/** The one heading a page carries. The shell never repeats it; a count, when given, is the live result size. */
export function PageHeader({
  title,
  count,
  actions,
}: {
  title: string;
  count?: number;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <h1>
        {title}
        {count !== undefined && <span className="heading-count">{count}</span>}
      </h1>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
/** A titled block inside a page, with an optional trailing link ("View all"). */
export function Section({
  id,
  title,
  action,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section" aria-labelledby={id}>
      <div className="section-head">
        <h2 id={id}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Progress({ text }: { text: string }) {
  return <p className="progress-status" role="status"><span className="spinner" aria-hidden="true" />{text}</p>;
}

export function Loading({ text = "Loading workspace…", layout = "rows" }: {
  text?: string;
  layout?: "rows" | "overview" | "form";
}) {
  return (
    <div className={`loading-placeholder loading-${layout}`} role="status">
      <span className="sr-only">{text}</span>
      <div className="skeleton-blocks" aria-hidden="true">
        <span /><span /><span /><span />
      </div>
    </div>
  );
}
/** "Trying again automatically in 8s." The seconds are for the eye only: a screen reader hears it once. */
function RetryCountdown({ at }: { at: number }) {
  const offline = useConnectionState() === "offline";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [at]);
  if (offline) return <>Waiting for your internet connection to come back…</>;
  return <><span className="sr-only">This will be tried again automatically.</span>
    <span aria-hidden="true">Trying again automatically in {Math.max(1, Math.ceil((at - now) / 1000))}s.</span></>;
}
/**
 * A screen that couldn't load: why, when it is tried again by itself (`retryAt`), and a button to do it now.
 * While an attempt is under way (`retrying`) the message stays, so the screen doesn't jump back and forth.
 */
export function ErrorState({ text, retry, retryAt, retrying = false, action }: {
  text: string;
  retry: () => void;
  retryAt?: number;
  retrying?: boolean;
  /** Another way out, beside the retry. */
  action?: ReactNode;
}) {
  return (
    <div className="empty error-state">
      <CircleAlert size={24} aria-hidden="true" />
      <div role="alert">
        <h3>Something went wrong</h3>
        <p>{text}</p>
      </div>
      <div className="error-state-actions">
        <button className="button" onClick={retry} disabled={retrying}>
          {retrying && <span className="spinner" aria-hidden="true" />}
          {retrying ? "Trying again…" : "Try again"}
        </button>
        {action}
      </div>
      {retryAt !== undefined && !retrying && <p className="error-state-retry"><RetryCountdown at={retryAt} /></p>}
    </div>
  );
}
/** Above a list that is still shown although refreshing it failed, so what is on screen may be out of date. */
export function StaleNotice({ what, retry, retrying }: { what: string; retry: () => void; retrying: boolean }) {
  return (
    <div className="info-banner" role="status">
      <span><strong>The {what} couldn't be refreshed.</strong> What you see may be out of date.</span>
      <button className="text-button" type="button" onClick={retry} disabled={retrying}>
        {retrying ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  );
}
export function Empty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <FolderOpen size={30} aria-hidden="true" />
      <h3>{title}</h3>
      <p>{text}</p>
      {action === undefined
        ? <button className="button" onClick={() => navigate("reports")}>Browse reports</button>
        : action}
    </div>
  );
}
export function CategoryCards() {
  const { metadata } = useHub();
  if (!metadata?.categories.length)
    return <Empty title="No categories available" text="Categories appear when reports are available to your account." />;
  return (
    <div className="category-grid">
      {metadata?.categories.map((c) => {
        const Icon = categoryIcons[c.id] ?? FolderOpen;
        return (
          <button
            key={c.id}
            className="category-card"
            onClick={() => navigate("reports", { category: c.id })}
          >
            <span className={`category-icon ${c.color}`}>
              <Icon size={20} />
            </span>
            <div>
              <h3>{c.name}</h3>
              <span>{c.reportCount} {c.reportCount === 1 ? "report" : "reports"}</span>
            </div>
            <ChevronRight size={16} />
          </button>
        );
      })}
    </div>
  );
}
