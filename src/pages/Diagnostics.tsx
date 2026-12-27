import { useEffect, useMemo, useState } from "react";
import { Check as Tick, CircleAlert, CircleCheck, CircleDashed, CircleX, Copy, RotateCw, type LucideIcon } from "lucide-react";
import { ErrorState, PageHeader, StaleNotice } from "../components/Workspace";
import { DiagnosticsSkeleton } from "../components/Skeleton";
import { useAsync } from "../hooks/useHub";
import { clockTime, fullTime } from "../services/admin";
import {
  asText, count, describe, diagnostics, loginNames, stateNames, summary, type Check, type CheckState, type LoginTest, type ReportDatabase,
} from "../services/diagnostics";
import { useHealthWhile } from "../services/health";

const icons: Record<CheckState, LucideIcon> = {
  working: CircleCheck, attention: CircleAlert, failed: CircleX, starting: CircleDashed, unknown: CircleDashed,
};
/** How often it looks again by itself while the reports are still being read after a restart. */
const whileStarting = 10_000;

/**
 * Diagnostics, for administrators: every part 1Reports depends on, whether it works, and what to do when it doesn't. The
 * checks run when the page opens and on request; a saved database login is only tried when someone asks for that one.
 */
export function DiagnosticsPage() {
  const data = useAsync(diagnostics.read, [], true);
  const [tests, setTests] = useState<Record<string, LoginTest>>({});
  const [testing, setTesting] = useState<string>();
  const [copied, setCopied] = useState<"" | "copied" | "select">("");
  const found = data.data;
  const checks = useMemo(() => found && describe(found), [found]);
  const starting = found?.reports.state === "starting";
  // Someone who can't be let in because the database is down is told that, not that something went wrong.
  const health = useHealthWhile(!found && !!data.error);

  useEffect(() => {
    if (!starting) return;
    const timer = window.setTimeout(data.retry, whileStarting);
    return () => window.clearTimeout(timer);
  }, [found]);
  useEffect(() => setCopied(""), [found, tests]);

  if (!found || !checks) return (
    <div className="dashboard"><PageHeader title="Diagnostics" />
      {data.error ? <ErrorState retry={data.retry} retryAt={data.retryAt} retrying={data.loading}
        text={health?.database === "unavailable"
          ? "1Reports is running, but its database isn't responding, so nothing else can be checked. Check that SQL Server is running and that this server can reach it."
          : data.error} />
        : <DiagnosticsSkeleton />}
    </div>
  );
  const text = asText(found, Object.fromEntries(Object.entries(tests).map(([id, result]) => [id, result.text])));
  const databases = found.logins.databases ?? [];

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("copied");
    } catch {
      // No clipboard access (an http page, or permission refused): show the text to copy by hand.
      setCopied("select");
    }
  }
  async function test(database: ReportDatabase) {
    setTesting(database.id);
    const result = await diagnostics.test(database.id);
    setTests(previous => ({ ...previous, [database.id]: result }));
    setTesting(undefined);
  }

  return (
    <div className="dashboard" aria-busy={data.loading}>
      <PageHeader title="Diagnostics" actions={<>
        <button className="button" onClick={() => void copy()}>
          {copied === "copied" ? <Tick size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          {copied === "copied" ? "Details copied" : "Copy details"}</button>
        <button className="button primary" onClick={data.retry} disabled={data.loading}>
          {data.loading ? <span className="spinner" aria-hidden="true" /> : <RotateCw size={15} aria-hidden="true" />}
          {data.loading ? "Checking…" : "Run checks"}</button>
      </>} />
      {data.error && <StaleNotice what="diagnostics" retry={data.retry} retrying={data.loading} />}
      {copied === "select" && <textarea className="diagnostic-text" readOnly aria-label="Diagnostics" value={text} rows={10}
        ref={field => field?.select()} />}

      <section className="board" aria-labelledby="checks-title">
        <header><h2 id="checks-title" role="status">{summary(checks)}</h2>
          <span title={fullTime(found.now)}>Checked at {clockTime(found.now)}</span></header>
        <ul className="board-rows">{checks.map(check => <CheckRow key={check.name} check={check} />)}</ul>
      </section>

      {databases.length > 0 && (
        <section className="board" aria-labelledby="logins-title">
          <header><h2 id="logins-title">Report database logins</h2>
            <a className="text-button" href="#/settings?section=report-setup">Change in Settings</a></header>
          <ul className="board-rows">
            {databases.map(database => {
              const usable = database.status === "saved" || database.status === "server";
              const result = tests[database.id];
              const state = !usable || result?.faulty ? "attention" : "working";
              const Icon = icons[state];
              return (
                <li key={database.id} className={`check-row ${state}`}>
                  <Icon size={18} aria-hidden="true" />
                  <div><strong>{database.label}</strong>
                    <small>{loginNames[database.status]}. {count(database.reports, "report")}{usable ? (database.reports === 1 ? " uses it" : " use it") : " can't run"}</small>
                    <p role="status" className={result && !result.accepted ? "refused" : undefined}>{testing === database.id ? "Signing in…" : result?.text}</p></div>
                  {database.status === "saved" && <button className="button small-button" disabled={testing !== undefined}
                    aria-label={`Test the login for ${database.label}`} onClick={() => void test(database)}>
                    {testing === database.id && <span className="spinner" aria-hidden="true" />}Test login</button>}
                </li>
              );
            })}
          </ul>
          <p className="board-note">Logins are only tested when you ask, because a database can lock one that is refused too often.</p>
        </section>
      )}
    </div>
  );
}

const wave = "M-18 0q4.5-2.4 9 0t9 0 9 0 9 0 9 0 9 0V20H-18Z";
/** A small pot that fills with ink as the work gets done. Its surface always shows, so that it is seen to move until the end. */
function InkLevel({ progress }: { progress: number }) {
  const height = Math.round((14 - 9 * Math.min(1, Math.max(0, progress))) * 10) / 10;
  return (
    <svg className="check-ink" width={18} height={18} viewBox="0 0 18 18" aria-hidden="true">
      <clipPath id="ink-pot"><circle cx={9} cy={9} r={6} /></clipPath>
      <g clipPath="url(#ink-pot)">
        <g className="level" style={{ transform: `translateY(${height}px)` }}>
          <path className="behind" d={wave} />
          <path className="front" d={wave} />
        </g>
      </g>
      <circle className="rim" cx={9} cy={9} r={8.25} />
    </svg>
  );
}

function CheckRow({ check: { name, state, facts, findings, progress } }: { check: Check }) {
  const Icon = icons[state];
  return (
    <li className={`check-row ${state}`}>
      {progress === undefined ? <Icon size={18} aria-hidden="true" /> : <InkLevel progress={progress} />}
      <div><strong>{name}</strong>
        {facts && <small>{facts}</small>}
        {findings.length > 0 && <ul>{findings.map(({ text, fix }) => <li key={text}>{text}{fix && <> <span>{fix}</span></>}</li>)}</ul>}</div>
      <span className="check-state">{stateNames[state]}</span>
    </li>
  );
}
