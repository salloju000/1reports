import { useEffect, useState } from "react";
import { ArrowLeft, CalendarClock, ChevronDown, CircleAlert, Download, FileText, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { Empty, ErrorState, Loading, PageHeader, StaleNotice } from "../components/Workspace";
import { ConfirmDialog } from "../components/Dialog";
import { PdfViewer, printPdf } from "../components/PdfViewer";
import { ReportGlyph } from "../components/ReportGlyph";
import { datesText, ScheduleDialog } from "../components/ScheduleDialog";
import { describe } from "../components/SavedSets";
import { navigate, useAsync } from "../hooks/useHub";
import { useHub } from "../services/HubContext";
import { ApiError } from "../services/api";
import { shortTime } from "../services/admin";
import { localDay } from "../services/activityLog";
import { failureText, schedules, timingText, type Schedule, type ScheduledRun } from "../services/schedules";

/** How often to look for a report that is being made, and otherwise for one that has arrived. */
const watching = 4_000, resting = 60_000;

/** "Today, 7:02 am", or the date and time. */
const madeAt = (run: ScheduledRun) => localDay(run.at) === localDay(new Date()) ? `Today, ${shortTime(run.at)}` : shortTime(run.at);

/** Reports made ahead of time: each one's newest is a click away. */
export function ScheduledPage({ params }: { params: URLSearchParams }) {
  const list = useAsync(schedules.list, [], true);
  const restricted = !!useHub().audience?.restricted;
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Schedule>();
  const [removing, setRemoving] = useState<Schedule>();
  const making = !!list.data?.some(schedule => schedule.runs[0]?.status === "waiting");
  const { retry } = list;
  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible") retry(); };
    const timer = window.setInterval(look, making ? watching : resting);
    document.addEventListener("visibilitychange", look);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [making]);

  const open = params.get("open");
  const opened = open ? list.data?.flatMap(schedule => schedule.runs.map(run => ({ schedule, run }))).find(item => item.run.id === open) : undefined;
  if (opened) return <OpenReport key={opened.run.id} {...opened} onClose={() => { navigate("scheduled"); retry(); }} />;
  // Its 30 days are over, or it was removed: the list is the next best place.
  const gone = !!open && !!list.data && !list.loading;

  const add = !restricted && <button type="button" className="button primary" onClick={() => setAdding(true)}>
    <Plus size={16} aria-hidden="true" /> Schedule a report</button>;
  return <div className="sched">
    <PageHeader title="Scheduled" count={list.data?.length || undefined} actions={list.data?.length ? add : undefined} />
    {list.error && list.data && <StaleNotice what="list" retry={retry} retrying={list.loading} />}
    {gone && <p className="info-banner" role="status">That report is no longer here. Reports are kept for 30 days.</p>}
    {restricted && <p className="info-banner">An administrator has stopped your account running reports, so none are made for you now.</p>}
    {!list.data ? list.error ? <ErrorState text={list.error} retry={retry} retryAt={list.retryAt} retrying={list.loading} />
        : <Loading text="Loading your scheduled reports…" />
      : !list.data.length ? <div className="catalog-surface"><Empty title="Have your reports ready when you arrive"
          text="Choose a report and a time. It will be waiting here every day, week or month." action={add || null} /></div>
      : <ul className="sched-list" aria-label="Scheduled reports">
          {list.data.map(schedule => <Row key={schedule.id} schedule={schedule} restricted={restricted} onRetried={retry}
            onChange={() => setChanging(schedule)} onRemove={() => setRemoving(schedule)} />)}
        </ul>}
    {adding && <ScheduleDialog onSaved={retry} onClose={() => setAdding(false)} />}
    {changing && <ScheduleDialog schedule={changing} onSaved={retry} onClose={() => setChanging(undefined)} />}
    {removing && <ConfirmDialog title="Remove schedule" confirm="Remove" onConfirm={() => schedules.remove(removing.id)}
      onDone={retry} onClose={() => setRemoving(undefined)}>
      <p><strong>{removing.reportName ?? "This report"}</strong> won't be made for you any more, and the ones already made are removed.
        You can still run the report yourself.</p>
    </ConfirmDialog>}
  </div>;
}

function Row({ schedule, restricted, onChange, onRemove, onRetried }: {
  schedule: Schedule; restricted: boolean; onChange: () => void; onRemove: () => void; onRetried: () => void;
}) {
  const [trying, setTrying] = useState(false);
  const [refused, setRefused] = useState(false);
  const name = schedule.reportName ?? "Report no longer available";
  const [latest] = schedule.runs;
  const ready = schedule.runs.filter(run => run.status === "ready");
  const [newest, ...earlier] = schedule.reportName ? ready : [];
  const about = describe(schedule.prompts, schedule.values);
  async function again() {
    setTrying(true);
    setRefused(false);
    try { await schedules.again(schedule.id); onRetried(); }
    catch { setRefused(true); }
    setTrying(false);
  }
  return <li className="sched-row">
    <ReportGlyph name={name} size={36} />
    <div className="sched-what">
      <h2>{name}</h2>
      <p>{timingText(schedule)}</p>
      {about && <p className="sched-about" title={about}>{about}</p>}
    </div>
    <div className="sched-latest">
      {latest?.status === "waiting" && <p role="status"><span className="spinner" aria-hidden="true" /> {latest.reason ? "Trying once more soon…" : "Being made now…"}</p>}
      {latest?.status === "failed" && <p className="sched-failed"><CircleAlert size={14} aria-hidden="true" />
        <span>{refused ? "That didn't work. Check your connection and try again." : failureText(latest.reason)}</span>
        {schedule.reportName && !restricted && latest.reason !== "parameters-changed" &&
          <button type="button" className="text-button" disabled={trying} onClick={() => void again()}>Try again</button>}</p>}
      {newest && <span className="sched-newest"><small>{madeAt(newest)}</small>
        <a className={`button sched-open${newest.opened ? "" : " primary"}`} href={`#/scheduled?open=${newest.id}`}
          aria-label={`Open ${name}, ${madeAt(newest)}${newest.opened ? "" : ", new"}`}>
          <FileText size={15} aria-hidden="true" /> Open</a></span>}
      {!latest && <small>Next {shortTime(schedule.nextRunAt)}</small>}
    </div>
    <div className="sched-actions">
      {schedule.reportName && !restricted && <button type="button" className="icon-button" aria-label={`Change ${name}`} title="Change"
        onClick={onChange}><Pencil size={15} /></button>}
      <button type="button" className="icon-button" aria-label={`Remove ${name}`} title="Remove" onClick={onRemove}><Trash2 size={15} /></button>
    </div>
    {earlier.length > 0 && <details className="sched-earlier">
      <summary><ChevronDown size={14} aria-hidden="true" /> Earlier ({earlier.length})</summary>
      <ul>{earlier.map(run => <li key={run.id}><a href={`#/scheduled?open=${run.id}`}>
        {madeAt(run)}{run.values && datesText(schedule.prompts, run.values) && <small>for {datesText(schedule.prompts, run.values)}</small>}</a></li>)}</ul>
    </details>}
  </li>;
}

/** One finished report, in the same viewer as a report someone runs themselves. */
function OpenReport({ schedule, run, onClose }: { schedule: Schedule; run: ScheduledRun; onClose: () => void }) {
  const name = schedule.reportName ?? "Report";
  const file = useAsync(() => schedules.file(run.id), [run.id]);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file.data) return;
    const made = URL.createObjectURL(file.data);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file.data]);
  const dates = run.values ? datesText(schedule.prompts, run.values) : "";
  const refused = file.failure instanceof ApiError && [403, 404].includes(file.failure.status);
  return <div className="rv-page">
    <header className="rv-header">
      <nav className="crumbs" aria-label="Breadcrumb"><ol><li>
        <button className="crumb-link" aria-label="Back to Scheduled" onClick={onClose}><ArrowLeft size={14} aria-hidden="true" /> Scheduled</button>
      </li></ol></nav>
      <div className="rv-title-row">
        <span className="rv-glyph" aria-hidden="true"><ReportGlyph name={name} size={30} /></span>
        <div className="rv-title-text"><div className="rv-title-line"><h1>{name}</h1></div></div>
      </div>
    </header>
    <div className="rv-body"><div className="rv-output"><section className="rv-card rv-results" aria-label="Report">
      <div className="rv-results-bar">
        <p className="rv-results-meta"><CalendarClock size={13} aria-hidden="true" /> {madeAt(run)}{dates && `, for ${dates}`}</p>
        {url && <div className="rv-results-actions"><div className="rv-btn-group" role="group" aria-label="Export">
          <a className="rv-btn" href={url} download={`${name}.pdf`} title="Download the PDF"><Download size={15} /><span>PDF</span></a>
          <button type="button" className="rv-btn" onClick={() => printPdf(url)} title="Print the report"><Printer size={15} /><span>Print</span></button>
        </div></div>}
      </div>
      <div className="rv-results-body">
        {url ? <PdfViewer url={url} title={name} />
          : refused ? <Empty title="This report can't be opened" text="It is no longer available to your account."
              action={<button type="button" className="button" onClick={onClose}>Back to Scheduled</button>} />
          : file.error ? <ErrorState text={file.error} retry={file.retry} retryAt={file.retryAt} retrying={file.loading} />
          : <Loading text="Opening the report…" />}
      </div>
    </section></div></div>
  </div>;
}
