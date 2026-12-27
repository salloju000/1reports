import { useEffect, useMemo, useState } from "react";
import {
  Bell, Building2, CircleAlert, FileText, KeyRound, LogIn, LogOut, MonitorX, Settings, UserRound, type LucideIcon,
} from "lucide-react";
import { Empty, ErrorState, PageHeader, StaleNotice } from "../components/Workspace";
import { ActivitySkeleton } from "../components/Skeleton";
import { navigate, useAsync } from "../hooks/useHub";
import { dayTitle, localDay } from "../services/activityLog";
import { admin, auditDetail, auditGroups, auditSentence, byDay, clockTime, fullTime, shortTime, type AuditEvent, type AuditPage } from "../services/admin";
import { failureMessage } from "../services/network";

const periods = ["today", "7", "30", "since"];

function icon(event: AuditEvent): LucideIcon {
  if (event.kind === "sign-in-failed") return CircleAlert;
  if (event.kind === "signed-in") return LogIn;
  if (event.kind === "signed-out") return LogOut;
  if (event.kind.startsWith("session")) return MonitorX;
  if (event.kind === "password-changed" || event.kind.startsWith("database-login")) return KeyRound;
  if (event.kind === "alert-reviewed") return Bell;
  if (event.kind.startsWith("department")) return Building2;
  if (event.kind.startsWith("report")) return FileText;
  return event.kind.startsWith("organization") ? Settings : UserRound;
}

/** The first moment the chosen time covers, on this computer's calendar. "Last 7 days" counts today as one of them. */
function since(period: string, from: string) {
  if (!period) return "";
  if (period === "since") return /^\d{4}-\d{2}-\d{2}$/.test(from) ? new Date(`${from}T00:00:00`).toISOString() : "";
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (period !== "today") start.setDate(start.getDate() - Number(period) + 1);
  return start.toISOString();
}

/**
 * Audit log: who signed in, who signed whom out, and what administrators changed. The server filters and pages it;
 * the shell's search box searches names, details and addresses. Records can't be changed or removed from here.
 */
export function AuditLogPage({ params }: { params: URLSearchParams }) {
  const group = auditGroups.some(([id]) => id === params.get("group")) ? params.get("group")! : "";
  const period = periods.includes(params.get("period") ?? "") ? params.get("period")! : "";
  const from = params.get("from") ?? "";
  const search = (params.get("search") ?? "").trim();
  const setFilters = (next: Record<string, string>) => {
    const merged = new URLSearchParams(params);
    for (const [name, value] of Object.entries(next)) if (value) merged.set(name, value); else merged.delete(name);
    navigate("audit", Object.fromEntries(merged), true);
  };

  const query = useMemo(() => ({ group, search, from: since(period, from) }), [group, search, period, from]);
  const data = useAsync(() => admin.audit(query), [query], true);
  // Older pages, for as long as the list they continue is the one on screen.
  const [older, setOlder] = useState<{ first: AuditPage; events: AuditEvent[]; more: boolean }>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  useEffect(() => setOlderError(""), [data.data]);
  const first = data.data;
  const extra = older && older.first === first ? older : undefined;
  const events = first ? [...first.events, ...(extra?.events ?? [])] : [];
  const more = extra ? extra.more : !!first?.more;
  async function loadOlder() {
    if (!first || !events.length) return;
    setLoadingOlder(true);
    setOlderError("");
    try {
      const page = await admin.audit({ ...query, before: String(events.at(-1)!.id) });
      setOlder({ first, events: [...(extra?.events ?? []), ...page.events], more: page.more });
    } catch (failure) {
      setOlderError(failureMessage(failure, "Unable to load older events. Try again."));
    } finally {
      setLoadingOlder(false);
    }
  }
  const filtering = !!(group || period || search);

  if (!first) return (
    <div className="activity admin-log"><PageHeader title="Audit log" />
      {data.error ? <ErrorState text={data.error} retry={data.retry} retryAt={data.retryAt} retrying={data.loading} /> : <ActivitySkeleton />}
    </div>
  );
  return (
    <div className="activity admin-log">
      <PageHeader title="Audit log" count={first.total} />
      {data.error && <StaleNotice what="audit log" retry={data.retry} retrying={data.loading} />}
      <div className="catalog-bar">
        <div className="activity-kinds" role="group" aria-label="Filter by event">
          {[["", "All"] as const, ...auditGroups].map(([id, label]) => (
            <button type="button" key={id} className="activity-kind" aria-pressed={group === id}
              onClick={() => setFilters({ group: id })}>{label}</button>
          ))}
        </div>
        <div className="activity-scope" role="group" aria-label="Filter by time">
          <label className="pill-select">
            <select aria-label="Filter by time" value={period} onChange={event => setFilters({ period: event.target.value, from: "" })}>
              <option value="">Any time</option>
              <option value="today">Today</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="since">From a date…</option>
            </select>
          </label>
          {period === "since" && <input className="activity-from" type="date" aria-label="From date" value={from}
            max={localDay(new Date())} onChange={event => setFilters({ from: event.target.value })} />}
        </div>
      </div>
      <div className="activity-summary">
        {filtering && <button className="text-button" onClick={() => navigate("audit", {}, true)}>Clear filters</button>}
      </div>
      <div className="activity-log" aria-busy={data.loading}>
        {!events.length ? (
          <Empty title={filtering ? "No events match" : "Nothing recorded yet"} action={null}
            text={filtering ? "Try another search, event or time." : "Sign-ins and changes made by administrators are listed here from now on."} />
        ) : <>
          {byDay(events).map(({ day, rows }) => {
            const { title, detail } = dayTitle(day);
            return (
              <section key={day} aria-label={`${title}, ${detail}`}>
                <header className="activity-day"><h2>{title}</h2><span>{detail}</span></header>
                <ul>{rows.map(event => <AuditRow key={event.id} event={event} />)}</ul>
              </section>
            );
          })}
          <div className="activity-end">
            {olderError && <p className="error-banner" role="alert">{olderError}</p>}
            {more ? <button className="button" onClick={() => void loadOlder()} disabled={loadingOlder || data.loading}>
                {loadingOlder && <span className="spinner" aria-hidden="true" />}{loadingOlder ? "Loading…" : "Show older events"}</button>
              : filtering ? "That is everything that matches." : "That is everything recorded."}
          </div>
        </>}
      </div>
    </div>
  );
}

/** One event. `dated` puts the day beside the time, for a list that isn't split into days. */
export function AuditRow({ event, dated = false }: { event: AuditEvent; dated?: boolean }) {
  const { actor, does, target, rest } = auditSentence(event);
  const Icon = icon(event), detail = auditDetail(event);
  return (
    <li className={`log-row${event.kind === "sign-in-failed" ? " failed" : ""}`}>
      <time dateTime={event.at} title={fullTime(event.at)}>{(dated ? shortTime : clockTime)(event.at)}</time>
      <Icon size={18} aria-hidden="true" />
      <div className="log-text">
        <span>{actor && <><strong>{actor}</strong>{" "}</>}{does}{target && <>{" "}<strong>{target}</strong></>}{rest && ` ${rest}`}</span>
        {detail && <small>{detail}</small>}
      </div>
      <div className="log-end"><span className="log-address">{event.ipAddress ?? ""}</span></div>
    </li>
  );
}
