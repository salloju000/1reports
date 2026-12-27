import { useMemo, useState } from "react";
import { Bell, CircleAlert, KeyRound, LockKeyhole, MapPin, ServerCrash, ShieldCheck, UserCog, type LucideIcon } from "lucide-react";
import { ErrorState, PageHeader, StaleNotice } from "../components/Workspace";
import { SecuritySkeleton } from "../components/Skeleton";
import { useAsync } from "../hooks/useHub";
import { useRefresh } from "../hooks/useRefresh";
import { FormError } from "../services/api";
import { useRights } from "../services/HubContext";
import {
  admin, ago, dateAndTime, deviceName, fullTime, personName, shortTime,
  type HubAlert, type SecurityReport, type SessionPerson, type UnusualSession,
} from "../services/admin";
import { alertLink, alertsChanged, alertTimes, alertTitle } from "../services/alerts";
import { EndSession, Notice } from "./Sessions";

const icons: Record<string, LucideIcon> = {
  "account-locked": LockKeyhole, "failures-from-address": CircleAlert, "administrator-new-place": MapPin,
  "many-addresses": MapPin, "role-granted": UserCog, "reports-unavailable": ServerCrash,
};
/** How many failed sign-ins are listed; the audit log has them all. */
const failuresShown = 8;

/**
 * Security: what deserves a look. Alerts first, each until an administrator marks it as reviewed; then who can't sign
 * in or run reports and why, sessions somewhere unusual, and the failed sign-ins of the last week.
 */
export function SecurityPage() {
  const rights = useRights();
  const [revision, refresh] = useRefresh(60_000);
  const data = useAsync(admin.security, [revision], true);
  const [reviewing, setReviewing] = useState<number>();
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [ending, setEnding] = useState<{ session: UnusualSession; person: SessionPerson }>();
  const people = useMemo(() => new Map(data.data?.people.map(person => [person.id, person])), [data.data]);

  async function review(alert: HubAlert) {
    setReviewing(alert.id);
    setFailure("");
    try {
      await admin.review(alert.id);
      setNotice(`Marked as reviewed: ${alertTitle(alert)}.`);
      alertsChanged();
      refresh();
    } catch (error) {
      setFailure(error instanceof FormError ? error.message : "Unable to mark the alert as reviewed. Try again.");
    } finally {
      setReviewing(undefined);
    }
  }

  if (!data.data) return (
    <div className="dashboard"><PageHeader title="Security" />
      {data.error ? <ErrorState text={data.error} retry={data.retry} retryAt={data.retryAt} retrying={data.loading} /> : <SecuritySkeleton />}
    </div>
  );
  const { now, waiting, alerts, reviewed, failures, unusual } = data.data;
  const held = heldAccounts(data.data).flatMap(row => {
    const person = people.get(row.userId);
    return person ? [{ ...row, person }] : [];
  });

  return (
    <div className="dashboard">
      <PageHeader title="Security" />
      {data.error && <StaleNotice what="security page" retry={data.retry} retrying={data.loading} />}
      {notice && <Notice text={notice} onDismiss={() => setNotice("")} />}
      {failure && <p className="error-banner" role="alert">{failure}</p>}

      <section className="board" aria-labelledby="alerts-title">
        <header><h2 id="alerts-title">Alerts</h2>
          <span>{waiting === 0 ? "Nothing to review" : `${waiting} to review`}</span></header>
        {alerts.length === 0 ? (
          <p className="board-clear"><ShieldCheck size={18} aria-hidden="true" /> Nothing needs a look. Locked accounts, repeated
            failed sign-ins and administrators signing in somewhere new are reported here.</p>
        ) : (
          <ul className="board-rows">
            {alerts.map(alert => {
              const Icon = icons[alert.kind] ?? Bell;
              return (
                <li className="log-row alert-row" key={alert.id}>
                  <time dateTime={alert.lastAt} title={fullTime(alert.lastAt)}>{shortTime(alert.lastAt)}</time>
                  <Icon size={18} aria-hidden="true" />
                  <div className="log-text"><a href={alertLink(alert)}><strong>{alertTitle(alert)}</strong></a>
                    <small>{[alert.detail, alert.count > 1 && alertTimes(alert)].filter(Boolean).join(". ")}</small></div>
                  {rights.administer && <div className="log-end">
                    <button className="button small-button" disabled={reviewing !== undefined} onClick={() => void review(alert)}
                      aria-label={`Mark as reviewed: ${alertTitle(alert)}`}>
                      {reviewing === alert.id && <span className="spinner" aria-hidden="true" />}Mark as reviewed</button>
                  </div>}
                </li>
              );
            })}
          </ul>
        )}
        {reviewed.length > 0 && (
          <details className="board-more">
            <summary>Reviewed recently</summary>
            <ul className="board-rows">
              {reviewed.map(alert => {
                const Icon = icons[alert.kind] ?? Bell;
                return (
                  <li className="log-row" key={alert.id}>
                    <time dateTime={alert.lastAt} title={fullTime(alert.lastAt)}>{shortTime(alert.lastAt)}</time>
                    <Icon size={18} aria-hidden="true" />
                    <div className="log-text"><span>{alertTitle(alert)}</span>
                      <small>Reviewed{alert.reviewedByName && ` by ${alert.reviewedByName}`} {alert.reviewedAt && shortTime(alert.reviewedAt)}</small></div>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </section>

      <div className="dashboard-pair">
        <section className="board" aria-labelledby="held-title">
          <header><h2 id="held-title">Locked and limited accounts</h2><span>{held.length || "None"}</span></header>
          {held.length === 0 ? <p className="log-empty">Everyone with an active account can sign in and run reports.</p> : (
            <ul className="board-rows">
              {held.map(({ person, state, tone, detail, key }) => (
                <li className="log-row held-row" key={key}>
                  <KeyRound size={18} aria-hidden="true" />
                  <div className="log-text"><a href={`#/users?${new URLSearchParams({ search: person.userName })}`}>
                    <strong>{personName(person)}</strong></a><small>{detail}</small></div>
                  <div className="log-end"><span className={`status-pill ${tone}`}>{state}</span></div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="board" aria-labelledby="unusual-title">
          <header><h2 id="unusual-title">Unusual sessions</h2><span>{unusual.length || "None"}</span></header>
          {unusual.length === 0 ? <p className="log-empty">No one is signed in from many places, and no administrator from somewhere new.</p> : (
            <ul className="board-rows">
              {unusual.map(session => {
                const person = people.get(session.userId);
                return person && (
                  <li className="log-row held-row" key={session.id}>
                    <MapPin size={18} aria-hidden="true" />
                    <div className="log-text"><a href={`#/sessions?person=${encodeURIComponent(person.id)}`}><strong>{personName(person)}</strong></a>
                      <small>{[session.newPlace, session.addresses && `Signed in from ${session.addresses} addresses at once`].filter(Boolean).join(". ")}</small>
                      <small>{deviceName(session)}, {session.ipAddress ?? "address unknown"}, last active {ago(session.lastActiveAt, now).toLowerCase()}</small></div>
                    {rights.manages(person.role) && <div className="log-end">
                      <button className="button small-button" onClick={() => setEnding({ session, person })}
                        aria-label={`Sign out ${personName(person)} on ${deviceName(session)}`}>Sign out</button></div>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <section className="board" aria-labelledby="failures-title">
        <header><h2 id="failures-title">Failed sign-ins</h2>
          <span>{failures.day} in the last 24 hours, {failures.week} in 7 days</span></header>
        {failures.week === 0 ? <p className="log-empty">No failed sign-ins in the last 7 days.</p> : <>
          {failures.addresses.length > 0 && <ul className="address-list" aria-label="Addresses with the most failed sign-ins">
            {failures.addresses.map(row => (
              <li key={row.address}><a href={`#/audit?${new URLSearchParams({ group: "sign-in", search: row.address })}`}
                aria-label={`${row.address}: ${row.count} failed sign-ins`}>
                {row.address}<strong>{row.count}</strong></a></li>
            ))}
          </ul>}
          <ul className="board-rows">
            {failures.latest.slice(0, failuresShown).map(row => (
              <li className="log-row failed" key={row.id}>
                <time dateTime={row.at} title={fullTime(row.at)}>{shortTime(row.at)}</time>
                <CircleAlert size={18} aria-hidden="true" />
                <div className="log-text">{row.userId
                  ? <a href={`#/sessions?person=${encodeURIComponent(row.userId)}`}><strong>{row.name}</strong></a>
                  : <strong>{row.name ?? "Unknown account"}</strong>}{row.detail && <small>{row.detail}</small>}</div>
                <div className="log-end"><span className="log-address">{row.ipAddress ?? ""}</span></div>
              </li>
            ))}
          </ul>
          {failures.week > failuresShown && <p className="activity-end"><a className="text-button" href="#/audit?group=sign-in">See the rest in the audit log</a></p>}
        </>}
      </section>

      {ending && <EndSession {...ending} onClose={() => setEnding(undefined)}
        onEnded={message => { setNotice(message); refresh(); }} />}
    </div>
  );
}

/** Everyone who is kept out or limited just now, and why, in the order of how much it stops them doing. */
function heldAccounts({ locked, suspended, restricted }: SecurityReport) {
  return [
    ...suspended.map(row => ({ key: `suspended-${row.userId}`, userId: row.userId, state: "Suspended", tone: "status-stopped",
      detail: `Until ${dateAndTime(row.until)}${row.reason ? `: ${row.reason}` : ""}` })),
    ...locked.map(row => ({ key: `locked-${row.userId}`, userId: row.userId, state: "Locked", tone: "status-stopped",
      detail: `Too many wrong passwords. Unlocks by itself at ${shortTime(row.until)}` })),
    ...restricted.map(row => ({ key: `restricted-${row.userId}`, userId: row.userId, state: "Restricted", tone: "status-needs-login",
      detail: row.reason ? `Can't run reports: ${row.reason}` : "Can't run reports" })),
  ];
}
