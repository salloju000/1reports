import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Check, CircleAlert, LogIn, LogOut, Monitor, Smartphone, Tablet, X } from "lucide-react";
import { ConfirmDialog } from "../components/Dialog";
import { Empty, ErrorState, PageHeader, StaleNotice } from "../components/Workspace";
import { ActivitySkeleton, SessionsSkeleton } from "../components/Skeleton";
import { navigate, useAsync } from "../hooks/useHub";
import { useRefresh } from "../hooks/useRefresh";
import { useRights } from "../services/HubContext";
import { roleName, roles } from "../services/roles";
import { initials } from "../services/people";
import { dayTitle } from "../services/activityLog";
import {
  admin, ago, byDay, clockTime, deviceName, endedHow, fullTime, isOpen, personName, shortTime,
  type FailedSignIn, type Session, type SessionPerson,
} from "../services/admin";

/** How often the page asks who is signed in while it is in view. */
const refreshEvery = 15_000;
const statuses = [["", "Signed in"], ["active", "Active"], ["idle", "Idle"], ["ended", "Ended"]] as const;
type StatusFilter = (typeof statuses)[number][0];
type Sort = "" | "name" | "newest";

/**
 * Sessions: who is signed in now and on what, with a way to sign them out. One row per browser, because that is what
 * gets signed out. #/sessions?person=… shows one person's sessions and sign-in history instead; a search from there
 * looks through everyone's sessions, and clearing it comes back to the person.
 */
export function SessionsPage({ params }: { params: URLSearchParams }) {
  const person = params.get("person");
  return person && !params.get("search") ? <PersonSessions key={person} id={person} /> : <AllSessions params={params} />;
}

function AllSessions({ params }: { params: URLSearchParams }) {
  const rights = useRights();
  const [revision, refresh] = useRefresh(refreshEvery);
  const data = useAsync(admin.sessions, [revision], true);
  const [ending, setEnding] = useState<{ session: Session; person: SessionPerson }>();
  const [notice, setNotice] = useState("");

  const status = (statuses.some(([value]) => value === params.get("status")) ? params.get("status") : "") as StatusFilter;
  const role = roles.some(({ key }) => key === params.get("role")) ? params.get("role")! : "";
  const sort = (["name", "newest"].includes(params.get("sort") ?? "") ? params.get("sort") : "") as Sort;
  const search = (params.get("search") ?? "").trim().toLowerCase();
  const setFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value); else next.delete(name);
    navigate("sessions", Object.fromEntries(next), true);
  };

  const rows = useMemo(() => {
    const people = new Map(data.data?.people.map(row => [row.id, row]));
    return (data.data?.sessions ?? []).flatMap(session => {
      const person = people.get(session.userId);
      return person ? [{ session, person }] : [];
    });
  }, [data.data]);

  if (!data.data) return (
    <div className="people"><PageHeader title="Sessions" />
      {data.error ? <ErrorState text={data.error} retry={data.retry} retryAt={data.retryAt} retrying={data.loading} /> : <SessionsSkeleton />}
    </div>
  );

  const scope = rows.filter(({ session, person }) =>
    (!role || person.role === role) &&
    (!search || [person.fullName, person.email, person.userName, deviceName(session), session.ipAddress ?? ""]
      .some(text => text.toLowerCase().includes(search))));
  const matches = (session: Session, filter: StatusFilter) =>
    filter === "" ? isOpen(session) : filter === "ended" ? !isOpen(session) : session.status === filter;
  const shown = scope.filter(({ session }) => matches(session, status)).sort((a, b) =>
    sort === "name" ? personName(a.person).localeCompare(personName(b.person)) || b.session.createdAt.localeCompare(a.session.createdAt)
    : sort === "newest" ? Date.parse(b.session.createdAt) - Date.parse(a.session.createdAt)
    : Date.parse(b.session.endedAt ?? b.session.lastActiveAt) - Date.parse(a.session.endedAt ?? a.session.lastActiveAt));
  const { now, idleMinutes } = data.data;

  return (
    <div className="people">
      <PageHeader title="Sessions" count={shown.length} />
      {data.error && <StaleNotice what="session list" retry={data.retry} retrying={data.loading} />}
      {notice && <Notice text={notice} onDismiss={() => setNotice("")} />}
      <div className="catalog-bar sessions-bar">
        <div className="activity-kinds" role="group" aria-label="Filter by status">
          {statuses.map(([value, label]) => (
            <button type="button" key={value} className="activity-kind" aria-pressed={status === value}
              title={value === "idle" ? `Not used for ${idleMinutes} minutes, but still signed in`
                : value === "ended" ? "Ended in the last 24 hours" : undefined}
              onClick={() => setFilter("status", value)}>
              {label}<span>{scope.filter(({ session }) => matches(session, value)).length}</span>
            </button>
          ))}
        </div>
        <div className="activity-scope">
          <label className="pill-select">
            <select aria-label="Filter by role" value={role} onChange={event => setFilter("role", event.target.value)}>
              <option value="">Any role</option>
              {roles.map(({ key, name }) => <option key={key} value={key}>{name}s</option>)}
            </select>
          </label>
          <label className="pill-select">
            <select aria-label="Sort by" value={sort} onChange={event => setFilter("sort", event.target.value)}>
              <option value="">Last active first</option>
              <option value="newest">Newest sign-in first</option>
              <option value="name">Name A to Z</option>
            </select>
          </label>
        </div>
      </div>
      {!shown.length ? (
        <div className="catalog-surface">
          <Empty title={search || role ? "No sessions match" : status === "ended" ? "Nothing ended in the last 24 hours" : `No ${status || "open"} sessions`}
            text={search || role ? "Try another search or role." : "This list updates by itself."} action={null} />
        </div>
      ) : (
        <div className="catalog-surface report-table-wrap">
          <table className="people-table sessions-table">
            <caption className="sr-only">Sessions, one row per browser</caption>
            <thead><tr>
              <th scope="col">Name</th><th scope="col">Status</th><th scope="col">Device</th>
              <th scope="col">Signed in</th><th scope="col">{status === "ended" ? "Ended" : "Last active"}</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>
              {shown.map(({ session, person }) => (
                <tr key={session.id}>
                  <td>
                    <div className="person">
                      <span className="avatar" aria-hidden="true">{initials(person)}</span>
                      <span>
                        <span className="session-person">
                          <a className="person-name" href={`#/sessions?person=${encodeURIComponent(person.id)}`}
                            aria-label={`${personName(person)}: sessions and sign-in history`}>{personName(person)}</a>
                          {person.role !== "user" && <span className="role-pill">{roleName(person.role)}</span>}
                        </span>
                        <small title={person.email}>{person.email}</small>
                      </span>
                    </div>
                  </td>
                  <td><SessionPill session={session} /></td>
                  <td><span className="session-device">{deviceName(session)}<small>{session.ipAddress ?? "Address unknown"}</small></span></td>
                  <td><time dateTime={session.createdAt} title={fullTime(session.createdAt)}>{shortTime(session.createdAt)}</time></td>
                  <td>{session.endedAt
                    ? <span className="session-device"><time dateTime={session.endedAt} title={fullTime(session.endedAt)}>{shortTime(session.endedAt)}</time>
                        <small>{endedHow(session)}</small></span>
                    : <time dateTime={session.lastActiveAt} title={fullTime(session.lastActiveAt)}>{ago(session.lastActiveAt, now)}</time>}</td>
                  <td>{session.current ? <span className="session-own">This device</span>
                    : isOpen(session) && rights.manages(person.role) && <button className="button small-button" onClick={() => setEnding({ session, person })}
                        aria-label={`Sign out ${personName(person)} on ${deviceName(session)}`}>Sign out</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ending && <EndSession {...ending} onClose={() => setEnding(undefined)}
        onEnded={message => { setNotice(message); refresh(); }} />}
    </div>
  );
}

export function Notice({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <p className="people-notice" role="status"><Check size={15} aria-hidden="true" />{text}
      <button className="icon-button" aria-label="Dismiss message" onClick={onDismiss}><X size={14} /></button></p>
  );
}

function SessionPill({ session }: { session: Session }) {
  const [tone, label] = ({
    active: ["status-ready", "Active"], idle: ["status-needs-login", "Idle"],
    expired: ["status-inactive", "Expired"], ended: ["status-inactive", "Ended"],
  } as const)[session.status];
  return <span className={`status-pill ${tone}`}>{label}</span>;
}

export function EndSession({ session, person, onClose, onEnded }: {
  session: Pick<Session, "id" | "browser" | "platform">; person: SessionPerson; onClose: () => void; onEnded: (message: string) => void;
}) {
  const name = personName(person);
  return (
    <ConfirmDialog title={`Sign out ${name}?`} confirm="Sign out" onClose={onClose}
      onConfirm={() => admin.endSession(session.id)} onDone={() => onEnded(`${name} was signed out on ${deviceName(session)}.`)}>
      <p>This ends their session on <strong>{deviceName(session)}</strong> at once. Other devices stay signed in, and they
        can sign in here again with their password. A report being generated right now still finishes.</p>
    </ConfirmDialog>
  );
}

type Moment = { key: string; at: string; session?: Session; failure?: FailedSignIn; ended?: boolean };
const deviceIcons: Record<string, typeof Monitor> = { Phone: Smartphone, Tablet };

/** One person: where they are signed in now, then their sign-ins, sign-outs and failed attempts, day by day. */
function PersonSessions({ id }: { id: string }) {
  const rights = useRights();
  const [revision, refresh] = useRefresh(refreshEvery);
  const data = useAsync(() => admin.history(id), [id, revision], true);
  const [ending, setEnding] = useState<Session | "all">();
  const [notice, setNotice] = useState("");
  const back = <a className="sessions-back" href="#/sessions"><ArrowLeft size={15} aria-hidden="true" /> All sessions</a>;

  if (!data.data) return (
    <div className="activity admin-log">{back}<PageHeader title="Sign-in history" />
      {data.error ? <ErrorState text={data.error} retry={data.retry} retryAt={data.retryAt} retrying={data.loading} /> : <ActivitySkeleton />}
    </div>
  );
  const { person, sessions, failures, now } = data.data;
  const name = personName(person);
  const open = sessions.filter(isOpen);
  const others = open.filter(session => !session.current);
  // One's own other devices are always one's own to sign out, for someone who may sign people out at all.
  const manages = rights.manages(person.role) || (rights.people && open.length > others.length);
  const moments: Moment[] = [
    ...sessions.map(session => ({ key: `in-${session.id}`, at: session.createdAt, session })),
    ...sessions.filter(session => session.endedAt).map(session => ({ key: `out-${session.id}`, at: session.endedAt!, session, ended: true })),
    ...failures.map(failure => ({ key: `no-${failure.id}`, at: failure.at, failure })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return (
    <div className="activity admin-log">
      {back}
      <PageHeader title={name} actions={manages && others.length > 0 && (
        <button className="button danger" onClick={() => setEnding("all")}>
          <LogOut size={15} aria-hidden="true" /> {open.length > others.length ? "Sign out other devices" : "Sign out everywhere"}
        </button>
      )} />
      <p className="sessions-who">
        {person.role !== "user" && <span className="role-pill">{roleName(person.role)}</span>}
        {!person.active && <span className="status-pill status-inactive">Inactive</span>}
        <span>{person.email}</span>{person.department && <span>{person.department}</span>}
      </p>
      {data.error && <StaleNotice what="sign-in history" retry={data.retry} retrying={data.loading} />}
      {notice && <Notice text={notice} onDismiss={() => setNotice("")} />}
      <div className="activity-log">
        <section aria-label="Signed in now">
          <header className="activity-day"><h2>Signed in now</h2>
            <span className="activity-day-total">{open.length === 1 ? "1 device" : `${open.length} devices`}</span></header>
          {open.length ? <ul>{open.map(session => {
            const Icon = deviceIcons[session.device ?? ""] ?? Monitor;
            return (
              <li className="log-row" key={session.id}>
                <time dateTime={session.createdAt} title={fullTime(session.createdAt)}>{shortTime(session.createdAt)}</time>
                <Icon size={18} aria-hidden="true" />
                <div className="log-text"><strong>{deviceName(session)}</strong>
                  <small>{session.ipAddress ?? "Address unknown"}, last active {ago(session.lastActiveAt, now).toLowerCase()}</small></div>
                <div className="log-end"><SessionPill session={session} />
                  {session.current ? <span className="session-own">This device</span>
                    : manages && <button className="button small-button" aria-label={`Sign out ${deviceName(session)}`} onClick={() => setEnding(session)}>Sign out</button>}</div>
              </li>
            );
          })}</ul> : <p className="log-empty">{name} isn't signed in anywhere.</p>}
        </section>
        {byDay(moments).map(({ day, rows }) => {
          const { title, detail } = dayTitle(day);
          const failed = rows.filter(row => row.failure).length;
          return (
            <section key={day} aria-label={`${title}, ${detail}`}>
              <header className="activity-day"><h2>{title}</h2><span>{detail}</span>
                {failed > 0 && <span className="activity-day-total"><strong>{failed} failed</strong></span>}</header>
              <ul>{rows.map(row => <HistoryRow key={row.key} row={row} />)}</ul>
            </section>
          );
        })}
        <p className="activity-end">{moments.length ? "This is everything from the last 90 days." : "No sign-ins in the last 90 days."}</p>
      </div>
      {ending === "all" ? (
        <ConfirmDialog title={person.id && open.length > others.length ? "Sign out your other devices?" : `Sign out ${name} everywhere?`}
          confirm={open.length > others.length ? "Sign out other devices" : "Sign out everywhere"} onClose={() => setEnding(undefined)}
          onConfirm={() => admin.endAllSessions(id)}
          onDone={() => { setNotice(open.length > others.length ? "Your other devices were signed out." : `${name} was signed out everywhere.`); refresh(); }}>
          <p>This ends {others.length === 1 ? "1 session" : `${others.length} sessions`} at once. To keep someone from signing
            in again, deactivate their account in Users.</p>
        </ConfirmDialog>
      ) : ending && <EndSession session={ending} person={person} onClose={() => setEnding(undefined)}
        onEnded={message => { setNotice(message); refresh(); }} />}
    </div>
  );
}

function HistoryRow({ row }: { row: Moment }) {
  const { session, failure, ended } = row;
  const [Icon, title, detail]: [typeof LogIn, ReactNode, string] = failure
    ? [CircleAlert, "Failed sign-in", [failure.detail, failure.ipAddress].filter(Boolean).join(", ")]
    : ended ? [LogOut, endedHow(session!), deviceName(session!)]
    : [LogIn, "Signed in", [deviceName(session!), session!.ipAddress].filter(Boolean).join(", ")];
  return (
    <li className={`log-row${failure ? " failed" : ""}`}>
      <time dateTime={row.at} title={fullTime(row.at)}>{clockTime(row.at)}</time>
      <Icon size={18} aria-hidden="true" />
      <div className="log-text"><strong>{title}</strong><small>{detail}</small></div>
    </li>
  );
}
