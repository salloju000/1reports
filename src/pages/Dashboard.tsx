import type { ReactNode } from "react";
import { ArrowRight, CircleAlert, CircleCheck, CircleDashed } from "lucide-react";
import { DayChart } from "../components/DayChart";
import { ErrorState, PageHeader, StaleNotice } from "../components/Workspace";
import { DashboardSkeleton } from "../components/Skeleton";
import { navigate, useAsync } from "../hooks/useHub";
import { useRefresh } from "../hooks/useRefresh";
import { admin, ago, fullTime, longDate, type AdminOverview } from "../services/admin";
import { count, duration } from "../services/diagnostics";
import { useRights } from "../services/HubContext";
import { AuditRow } from "./AuditLog";

const periods = [7, 30, 90];

/**
 * Dashboard: how many people use 1Reports, how that changes, and whether the system is well. It refreshes itself every
 * minute; everything on it leads to the page where something can be done about it.
 */
export function DashboardPage({ params }: { params: URLSearchParams }) {
  const days = periods.includes(Number(params.get("days"))) ? Number(params.get("days")) : 30;
  const [revision] = useRefresh(60_000);
  const data = useAsync(() => admin.overview(days), [days, revision], true);
  const period = (
    <div className="activity-kinds" role="group" aria-label="Period">
      {periods.map(option => (
        <button type="button" key={option} className="activity-kind" aria-pressed={days === option}
          onClick={() => navigate("admin", option === 30 ? {} : { days: String(option) }, true)}>{option} days</button>
      ))}
    </div>
  );
  if (!data.data) return (
    <div className="dashboard"><PageHeader title="Dashboard" />
      {data.error ? <ErrorState text={data.error} retry={data.retry} retryAt={data.retryAt} retrying={data.loading} /> : <DashboardSkeleton />}
    </div>
  );
  const { people, series, recordedSince, events, alerts, now } = data.data;
  const within = `in the last ${data.data.days} days`;
  // Said only while it explains an empty part of the chart.
  const recording = recordedSince && series[0] && Date.parse(recordedSince) > Date.parse(`${series[0].date}T23:59:59`)
    ? recordedSince : null;

  return (
    <div className="dashboard" aria-busy={data.loading}>
      <PageHeader title="Dashboard" actions={period} />
      {data.error && <StaleNotice what="dashboard" retry={data.retry} retrying={data.loading} />}

      <ul className="figures" aria-label="People">
        <Figure value={people.usingNow} label="Using 1Reports now" note={`${people.signedIn} signed in`} href="#/sessions" />
        <Figure value={people.total} label={people.total === 1 ? "User" : "Users"}
          note={people.deactivated ? `${people.deactivated} deactivated` : "None deactivated"} href="#/users" />
        <Figure value={people.active} label="Active users" note="Used it in the last 30 days" href="#/users?status=used" />
        <Figure value={people.inactive} label="Inactive users" note="Not used for 30 days" href="#/users?status=unused" />
        <Figure value={people.added} label="New users" note={`Added ${within}`} href="#/audit?group=people" />
        <Figure value={alerts} label={alerts === 1 ? "Alert to review" : "Alerts to review"}
          note={alerts ? "Open Security" : "Nothing waiting"} href="#/security" urgent={alerts > 0} />
      </ul>

      <div className="dashboard-pair">
        <section className="board" aria-labelledby="signins-title">
          <header><h2 id="signins-title">Sign-ins each day</h2>
            <span>{count(series.reduce((sum, day) => sum + day.signIns, 0), "sign-in")} {within}</span></header>
          <DayChart kind="bars" label="sign-ins" days={series} value={day => day.signIns}
            about={day => [["people", day.people], ["failed", day.failed]]} />
          {recording && <p className="board-note">Sign-ins are recorded since {longDate(recording)}.</p>}
        </section>
        <section className="board" aria-labelledby="growth-title">
          <header><h2 id="growth-title">User accounts</h2><span>{people.added ? `${people.added} added ${within}` : `None added ${within}`}</span></header>
          <DayChart kind="line" label="users" days={series} value={day => day.total}
            about={day => {
              const before = series[series.indexOf(day) - 1];
              return [["added that day", before ? Math.max(0, day.total - before.total) : 0]];
            }} />
          {recording && <p className="board-note">Joining dates are kept since then; earlier accounts are counted from the start.</p>}
        </section>
      </div>

      <div className="dashboard-pair">
        <Health health={data.data.health} now={now} />
        <section className="board" aria-labelledby="changes-title">
          <header><h2 id="changes-title">Latest activity</h2>
            <a className="text-button" href="#/audit">Audit log <ArrowRight size={14} aria-hidden="true" /></a></header>
          {events.length ? <ul className="board-rows">{events.map(event => <AuditRow key={event.id} event={event} dated />)}</ul>
            : <p className="log-empty">Sign-ins and changes made by administrators appear here.</p>}
        </section>
      </div>
    </div>
  );
}

function Figure({ value, label, note, href, urgent = false }: {
  value: number; label: string; note: string; href: string; urgent?: boolean;
}) {
  return (
    <li><a href={href} className={urgent ? "urgent" : undefined}>
      <span>{label}</span><strong>{value.toLocaleString("en-IN")}</strong><small>{note}</small>
    </a></li>
  );
}

function Health({ health, now }: { health: AdminOverview["health"]; now: string }) {
  const { database, reports, runs, checkedAt } = health;
  const rights = useRights();
  // Reading every report after a restart takes minutes; that is not a fault.
  const starting = !reports.ok ? reports.starting : null;
  // The server checks itself every minute, so a check that is long overdue is itself a fault.
  const overdue = !!checkedAt && Date.parse(now) - Date.parse(checkedAt) > 5 * 60_000;
  const rows: [string, boolean, string, ReactNode][] = [
    ["Database", database.ok, database.ok ? "Working" : "Not responding",
      database.ok && database.milliseconds !== null && `Answers in ${Math.max(1, Math.round(database.milliseconds))} ms`],
    ["Reports", reports.ok || !!starting, reports.ok ? "Available" : starting ? "Starting" : "Unavailable",
      starting ? `${starting.read} of ${starting.total} read` : [reports.ok && count(reports.count, "report"), reports.scannedAt && `checked ${ago(reports.scannedAt, now).toLowerCase()}`]
        .filter(Boolean).join(", ")],
    ["Report runs", runs.failed === 0, runs.failed ? `${runs.failed} failed` : "None failed",
      `${runs.completed.toLocaleString("en-IN")} completed in 24 hours`],
    ["Background checks", !overdue, overdue ? "Overdue" : checkedAt ? "Running" : "Starting",
      checkedAt && `Last ran ${ago(checkedAt, now).toLowerCase()}`],
    ["Server", true, "Running", <span title={`Since ${fullTime(health.startedAt)}`}>For {duration(health.startedAt, now)}
      {health.version && `, version ${health.version}`}{health.builtAt && ` of ${longDate(health.builtAt)}`}</span>],
  ];
  return (
    <section className="board" aria-labelledby="health-title">
      <header><h2 id="health-title">System health</h2>
        <span>{!rows.every(([, ok]) => ok) ? "Needs attention" : starting ? "Starting up" : "Everything is working"}</span>
        {rights.administer && <a className="text-button" href="#/diagnostics">Diagnostics <ArrowRight size={14} aria-hidden="true" /></a>}</header>
      <ul className="board-rows">
        {rows.map(([name, ok, state, note]) => (
          <li key={name} className={`health-row${ok ? "" : " fault"}`}>
            {ok ? (name === "Reports" && starting ? <CircleDashed className="starting" size={18} aria-hidden="true" /> : <CircleCheck size={18} aria-hidden="true" />) : <CircleAlert size={18} aria-hidden="true" />}
            <strong>{name}</strong><span>{state}</span><small>{note}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
