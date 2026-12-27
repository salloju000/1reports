import { useMemo, useState } from "react";
import { ArrowRight, ChevronDown, CircleAlert, CircleCheck, Eye, Play, Star, StarOff, type LucideIcon } from "lucide-react";
import type { ActivityKind, ActivityRecord } from "../types";
import { shortEventLabels } from "../data/activityLabels";
import { Empty, ErrorState, PageHeader, StaleNotice } from "../components/Workspace";
import { ActivitySkeleton } from "../components/Skeleton";
import { ReportGlyph } from "../components/ReportGlyph";
import { navigate } from "../hooks/useHub";
import {
  activityDays, dayTitle, filterActivity, localDay, readActivityFilters, type ActivityDay, type ActivityFilters, type ActivityRun,
} from "../services/activityLog";

const kindNames = Object.keys(shortEventLabels) as ActivityKind[];
const icons: Record<ActivityKind, LucideIcon> = {
  viewed: Eye, "run-completed": CircleCheck, "run-failed": CircleAlert, "favorite-added": Star, "favorite-removed": StarOff,
  "demo-started": Play, "demo-completed": CircleCheck,
};
/** The most events the server sends (see WorkspaceEndpoints): at this many, older ones are left out. */
const serverLimit = 500;

const time = (at: string) => new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const fullTime = (at: string) => new Date(at).toLocaleString("en-IN", { dateStyle: "full", timeStyle: "medium" });
const count = (events: number) => `${events} ${events === 1 ? "event" : "events"}`;

/**
 * What the signed-in person has opened, run and starred, day by day: to find a report again, or to see what
 * failed. The filters are kept in the address, so opening a report and going back returns to the same list.
 */
export function ActivityPage({ activity, params, error, loading, retry, retryAt, onOpen }: {
  activity: ActivityRecord[];
  params: URLSearchParams;
  error: string;
  loading: boolean;
  retry: () => void;
  retryAt?: number;
  onOpen: (id: string) => void;
}) {
  const filters = readActivityFilters(params, activity, kindNames);
  const setFilters = (next: ActivityFilters) => navigate("activity",
    Object.fromEntries(Object.entries({ ...filters, ...next }).filter((entry): entry is [string, string] => !!entry[1])), true);
  const clear = () => navigate("activity", {}, true);

  // The event counts follow the other filters, so each says how many events choosing it would show.
  const scope = filterActivity(activity, { ...filters, kind: undefined });
  const shown = filters.kind ? scope.filter(event => event.kind === filters.kind) : scope;
  const kinds = kindNames
    .filter(kind => kind === filters.kind || activity.some(event => event.kind === kind))
    .map(kind => ({ kind, total: scope.filter(event => event.kind === kind).length }));
  const reports = useMemo(() => [...new Map(activity.flatMap(event =>
    event.report ? [[event.reportId, event.report.name] as const] : []))]
    .sort((a, b) => a[1].localeCompare(b[1])), [activity]);
  const filtering = Object.keys(filters).length > 0;
  const fromServer = activity.some(event => event.source === "server");

  if (!activity.length) return (
    <div className="activity">
      <PageHeader title="Activity" />
      {error ? <ErrorState text={error} retry={retry} retryAt={retryAt} retrying={loading} />
        : loading ? <ActivitySkeleton />
        : <div className="activity-log"><Empty title="No activity yet"
            text="Reports you open, generate or add to favorites are listed here, so you can find them again." /></div>}
    </div>
  );

  return (
    <div className="activity">
      <PageHeader title="Activity" count={shown.length} />
      {error && <StaleNotice what="activity" retry={retry} retrying={loading} />}
      <div className="catalog-bar">
        {kinds.length > 1 && (
          <div className="activity-kinds" role="group" aria-label="Filter by event">
            <KindButton label="All" total={scope.length} active={!filters.kind} onSelect={() => setFilters({ kind: undefined })} />
            {kinds.map(({ kind, total }) => (
              <KindButton key={kind} label={shortEventLabels[kind]} total={total} active={filters.kind === kind}
                onSelect={() => setFilters({ kind: filters.kind === kind ? undefined : kind })} />
            ))}
          </div>
        )}
        <div className="activity-scope" role="group" aria-label="Filter by report and time">
          {reports.length > 1 && (
            <label className="pill-select">
              <select aria-label="Filter by report" value={filters.item ?? ""}
                onChange={event => setFilters({ item: event.target.value })}>
                <option value="">All reports</option>
                {reports.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          <label className="pill-select">
            <select aria-label="Filter by time" value={filters.period ?? ""}
              onChange={event => setFilters({ period: event.target.value as ActivityFilters["period"], from: undefined })}>
              <option value="">Any time</option>
              <option value="today">Today</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="since">From a date…</option>
            </select>
          </label>
          {filters.period === "since" && (
            <input className="activity-from" type="date" aria-label="From date" value={filters.from ?? ""}
              max={localDay(new Date())} onChange={event => setFilters({ from: event.target.value })} />
          )}
        </div>
      </div>
      <div className="activity-summary" role="status">
        {filtering && <>
          <span>{shown.length} of {count(activity.length)}</span>
          <button className="text-button" onClick={clear}>Clear filters</button>
        </>}
      </div>
      <div className="activity-log">
        {!shown.length ? (
          <Empty title="No activity matches these filters" text="Choose another event, report or time." action={null} />
        ) : <>
          {activityDays(shown).map(day => <Day key={day.day} day={day} onOpen={onOpen} />)}
          {fromServer && !filtering && (
            <p className="activity-end">{activity.length >= serverLimit
              ? `These are your latest ${serverLimit} events.` : "This is all your activity from the last 90 days."}</p>
          )}
        </>}
      </div>
    </div>
  );
}

function KindButton({ label, total, active, onSelect }: {
  label: string; total: number; active: boolean; onSelect: () => void;
}) {
  return (
    <button type="button" className="activity-kind" aria-pressed={active} onClick={onSelect}>
      {label}<span>{total}</span>
    </button>
  );
}

function Day({ day, onOpen }: { day: ActivityDay; onOpen: (id: string) => void }) {
  const { title, detail } = dayTitle(day.day);
  return (
    <section aria-label={`${title}, ${detail}`}>
      <header className="activity-day">
        <h2>{title}</h2>
        <span>{detail}</span>
        <span className="activity-day-total">{count(day.total)}
          {day.failed > 0 && <>, <strong>{day.failed} failed</strong></>}</span>
      </header>
      <ul>{day.runs.map(run => <Entry key={run.key} run={run} onOpen={onOpen} />)}</ul>
    </section>
  );
}

/** One line of the log. The whole line opens the report; the times of a repeated event unfold beneath it. */
function Entry({ run, onOpen }: { run: ActivityRun; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const event = run.events[0];
  const Icon = icons[event.kind];
  const label = shortEventLabels[event.kind];
  const repeated = run.events.length > 1;
  return (
    <li className={`activity-row ${event.kind}`}>
      <time dateTime={event.at} title={fullTime(event.at)}>{time(event.at)}</time>
      <ReportGlyph name={event.report?.name ?? ""} size={28} />
      <div className="activity-report">
        {event.report
          ? <button className="report-row-link" title={event.report.name} onClick={() => onOpen(event.reportId)}>{event.report.name}</button>
          : <span className="activity-gone">Report no longer available</span>}
        <span className="report-row-meta">
          {event.categoryName}
          {event.source === "seed" ? <span className="tag orange">Sample event</span>
            : event.source !== "server" && event.kind.startsWith("demo") && <span className="tag orange">Simulated execution</span>}
        </span>
      </div>
      <div className="activity-outcome">
        <Icon size={16} aria-hidden="true" />
        {repeated ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
            {label} {run.events.length} times <ChevronDown size={14} aria-hidden="true" />
          </button>
        ) : <span>{label}</span>}
      </div>
      {event.report && <ArrowRight size={16} className="report-row-go" aria-hidden="true" />}
      {open && repeated && (
        <ol className="activity-times" aria-label={`${label} at`}>
          {run.events.map(item => <li key={item.id}><time dateTime={item.at} title={fullTime(item.at)}>{time(item.at)}</time></li>)}
        </ol>
      )}
    </li>
  );
}
