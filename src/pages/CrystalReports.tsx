import { autoRunWindow, readLastRun, refreshedHere, saveLastRun } from "../services/lastRun";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { apiRequest, ApiError, csrfToken } from "../services/api";
import { workspaceRequest } from "../services/liveRepository";
import { failureMessage } from "../services/network";
import { reportFinished } from "../services/attention";
import {
  AlertCircle, ArrowLeft, BookmarkPlus, CalendarClock, Check, Clock3, Database, Download, ExternalLink, FileSpreadsheet,
  Eye, FileText, Info, Maximize, Printer, RotateCcw, SlidersHorizontal, X,
} from "lucide-react";
import { ErrorState } from "../components/Workspace";
import { ReportFormSkeleton, Skeleton } from "../components/Skeleton";
import { ScheduleDialog } from "../components/ScheduleDialog";
import { RemoveSetDialog, SavedSetList, SaveSetDialog } from "../components/SavedSets";
import { resolveMoving, type SavedSet } from "../services/savedSets";
import { DatabaseLoginForm } from "../components/DatabaseLoginForm";
import { useHub } from "../services/HubContext";
import { loadFailure, useAutoRetry, type LoadFailure } from "../hooks/useAutoRetry";
import { ReportGlyph } from "../components/ReportGlyph";
import { Modal } from "../components/Dialog";
import { ReportDetails } from "../components/ReportDetails";
import { PdfViewer, printPdf } from "../components/PdfViewer";
import {
  collect, emptyValue, fitting, isDateKind, ParameterField, type Prompt, type Values,
} from "../components/ReportParameters";
import { RunProgress, rememberRun, recordEvent, type RunSteps } from "../components/RunProgress";
import { BrokenRunStream, readRenderStream, renderStreamType, RunStreamError, type RunEvent } from "../services/renderStream";
import { useBlockingOperation, useOperation } from "../services/operations";
import type { Report } from "../types";

type Entry = { id: string; name: string; category: string };
// A database a report uses, as an administrator sees it. People who are not administrators get no
// connection details at all: only whether the report is ready to run.
type Connection = { id: string; label: string; status: "ready" | "needs-login" | "unconfigured" };
// When setupRequired is true the server withholds the prompts: the report cannot run yet.
type Detail = Omit<Entry, "category"> & {
  version: string; prompts: Prompt[]; setupRequired?: boolean; canConfigure?: boolean; connections?: Connection[];
  /** Parameters saved for this report; missing from a server that can't save them. */
  sets?: SavedSet[]; canShare?: boolean;
};

type Format = "pdf" | "xlsx";

class PromptError extends Error {
  constructor(readonly errors: Record<string, string[]>) {
    super("Check the highlighted report parameters.");
  }
}
class RenderError extends Error {}
/** The report's database login is missing or no longer accepted: only an administrator can fix it. */
class SetupError extends Error {}

const notReady = "An administrator still needs to connect it to its database. Try again later, or contact your "
  + "administrator if you need it now.";
const restrictedNote = "An administrator has stopped your account running reports. You can still browse them. Contact your administrator.";
const setupMessages: Record<string, string> = {
  "account-restricted": restrictedNote,
  "datasource-needs-setup": notReady,
  "datasource-signin-failed": "Its saved database login is no longer accepted. Please contact your administrator.",
};

const maxRenderRequestBytes = 128 * 1024;
const oversizedRequest = "The report parameters are too large. Reduce the number or length of values.";
// Longer than the server's own limit for a run (Crystal:RenderTimeoutSeconds, 300 s by default), so the
// server's "took too long" answer arrives before the browser gives up. Raise both together.
const runTimeout = 330000;

/** Why a run failed, from its status and problem details: the plain response's, or a streamed run's error event. */
function failureOf(status: number, problem: { code?: unknown; errors?: unknown } | null, format: Format): Error {
  if (status === 409) return new ApiError(409);
  const code = typeof problem?.code === "string" ? problem.code : "";
  if (Object.hasOwn(setupMessages, code)) return new SetupError(setupMessages[code]);
  if (code === "datasource-unavailable")
    return new RenderError("The report's database could not be reached. Try again or contact your administrator.");
  if (status === 413) return new RenderError(oversizedRequest);
  if (status === 429) return new RenderError("The report engine is busy. Try again shortly.");
  if (status === 504) return new RenderError("The report took too long. Try again.");
  if (status === 503) return new RenderError("The report catalog is unavailable. Try again shortly.");
  if (status === 403 || status === 404) return new RenderError("This report is no longer available to your account.");
  if (status === 400 && problem?.errors && typeof problem.errors === "object") {
    const errors = Object.fromEntries(Object.keys(problem.errors).map(name => [
      name, [name === "values" ? "Check the submitted parameters." : "Enter a valid value for this parameter."],
    ]));
    return new PromptError(errors);
  }
  return new RenderError(format === "pdf" ? "The report could not be generated. Try again."
    : "The Excel file could not be prepared. Try again.");
}

/**
 * Runs a report. A PDF run with `onEvent` asks the server to report each step as it finishes (see
 * services/renderStream); a server that doesn't answers with the file alone, which works the same way minus
 * the steps.
 */
async function renderReport(report: Detail, values: Record<string, unknown>, format: Format, signal: AbortSignal,
  onEvent?: (event: RunEvent) => void) {
  const body = JSON.stringify({
    version: report.version, values, interactionId: crypto.randomUUID(), ...(format === "pdf" ? {} : { format }),
  });
  if (new TextEncoder().encode(body).length > maxRenderRequestBytes) throw new RenderError(oversizedRequest);
  const token = await csrfToken(signal);
  const streamed = format === "pdf" && !!onEvent;
  const response = await apiRequest(`reports/${report.id}/render`, {
    method: "POST", signal,
    headers: {
      "Content-Type": "application/json", "X-CSRF-TOKEN": token,
      ...(streamed ? { Accept: `${renderStreamType}, application/pdf;q=0.9` } : {}),
    },
    body,
  });
  const type = response.headers.get("Content-Type")?.split(";")[0] ?? "";
  if (response.ok && streamed && type === renderStreamType) {
    try {
      return await readRenderStream(response, onEvent);
    } catch (failure) {
      if (failure instanceof RunStreamError) throw failureOf(failure.status, { code: failure.code }, format);
      if (failure instanceof BrokenRunStream) throw new RenderError(failure.message);
      throw failure;
    }
  }
  if (!response.ok) throw failureOf(response.status, await response.json().catch(() => null), format);
  const expected = format === "pdf" ? type === "application/pdf" : /spreadsheetml|ms-excel/.test(type);
  if (!expected) throw failureOf(502, null, format);
  // The server has finished its work; what is left is receiving the file.
  const length = Number(response.headers.get("Content-Length")) || 0;
  onEvent?.({ type: "receiving", elapsed: 0, length, received: 0 });
  return response.blob();
}

/* ---------------------------------------------------------------- setup notices */

/** Shown instead of the report to people who cannot set up its database connection. */
function NotReady({ title = "This report isn't ready yet", text = notReady, onBack, backLabel }: {
  title?: string; text?: string; onBack: () => void; backLabel: string;
}) {
  return <section className="rv-card rv-notice" aria-labelledby="report-not-ready-title">
    <span className="rv-notice-icon" aria-hidden="true"><Clock3 size={20} /></span>
    <div>
      <h2 id="report-not-ready-title">{title}</h2>
      <p>{text}</p>
      <button className="button" onClick={onBack}><ArrowLeft size={15} /> {backLabel}</button>
    </div>
  </section>;
}

/** Lets an administrator save the missing database logins a report needs, right where it was opened. */
function AdminSetup({ connections, onDone }: { connections: Connection[]; onDone: () => void }) {
  const [saved, setSaved] = useState<string[]>([]);
  const missing = connections.filter(connection => connection.status === "needs-login" && !saved.includes(connection.id));
  const unconfigured = connections.filter(connection => connection.status === "unconfigured");
  const finished = useRef(onDone);
  finished.current = onDone;
  useEffect(() => {
    if (!missing.length && !unconfigured.length) finished.current();
  }, [missing.length, unconfigured.length]);
  return <section className="rv-card" aria-labelledby="report-setup-title">
    <header className="rv-card-header">
      <span className="rv-card-icon" aria-hidden="true"><Database size={16} /></span>
      <div>
        <h2 id="report-setup-title">Finish setting up this report</h2>
        <p>Only administrators see this. Save a read-only login for each database this report reads from; everyone
          who runs it then uses that login and is never asked for one.</p>
      </div>
    </header>
    <div className="rv-card-body">
      {unconfigured.length > 0 && <p className="error-banner" role="alert">
        {unconfigured.map(connection => connection.label).join(", ")} can't be set up here because the server's report
        settings for it are ambiguous or unusable. Check the Crystal connection settings on the server.
      </p>}
      {missing.map(connection => <DatabaseLoginForm key={connection.id} connection={connection}
        onSaved={() => setSaved(previous => [...previous, connection.id])} />)}
    </div>
  </section>;
}

/* ---------------------------------------------------------------- results */

type Run = { values: Record<string, unknown>; startedAt: number };
/** A finished run: its PDF and the run it came from (so exports use the values that produced it). */
type Output = { pdf: string; finishedAt: number; seconds: number; run: Run };

/** The values a run was asked for, briefly, for the progress view: "Date 01 Nov 2026 · EstCode E-1043". */
function runContext(prompts: Prompt[], values: Record<string, unknown>) {
  const date = (kind: string, value: string) => {
    if (!isDateKind(kind) || !value) return value;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value
      : parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  };
  const show = (kind: string, value: unknown): string => {
    if (typeof value === "string") return date(kind, value);
    if (Array.isArray(value)) return value.length > 2 ? `${value.length} selected` : value.map(item => show(kind, item)).join(", ");
    if (value && typeof value === "object" && "start" in value) {
      const range = value as { start: string; end: string };
      return range.start === range.end ? date(kind, range.start) : `${date(kind, range.start)} – ${date(kind, range.end)}`;
    }
    return "";
  };
  const shorten = (text: string) => text.length > 28 ? `${text.slice(0, 27)}…` : text;
  return prompts.map(prompt => [prompt.label, show(prompt.kind, values[prompt.name])] as const)
    .filter(([, text]) => text)
    .slice(0, 3)
    .map(([label, text]) => `${shorten(label)} ${shorten(text)}`)
    .join(" · ");
}

function IdleState({ onStart }: { onStart?: () => void }) {
  return <div className="rv-state rv-idle">
    <span className="rv-state-icon" aria-hidden="true"><FileText size={22} /></span>
    <h3>No results yet</h3>
    <p>Select View to see this report.</p>
    {onStart && <button type="button" className="button primary" onClick={onStart}><Eye size={15} /> View</button>}
  </div>;
}

function FailedState({ message, onRetry, retryLabel = "Try again", onChangeParameters }: {
  message: string; onRetry?: () => void; retryLabel?: string; onChangeParameters?: () => void;
}) {
  return <div className="rv-state rv-failed">
    <span className="rv-state-icon" aria-hidden="true"><AlertCircle size={22} /></span>
    <h3>The report didn't run</h3>
    <p role="alert">{message}</p>
    <div className="rv-state-actions">
      {onChangeParameters && <button type="button" className="button" onClick={onChangeParameters}>
        <SlidersHorizontal size={15} /> Change parameters</button>}
      {onRetry && <button type="button" className="button primary" onClick={onRetry}><RotateCcw size={15} /> {retryLabel}</button>}
    </div>
  </div>;
}

function useExcel(report: Detail, values: Record<string, unknown>) {
  const [state, setState] = useState<{ status: "idle" | "loading" | "ready" | "failed"; blob?: Blob; error?: string }>(
    { status: "idle" });
  const pending = useRef<Promise<Blob | undefined> | null>(null);
  const controller = useRef<AbortController | null>(null);
  useOperation(state.status === "loading", "Preparing the Excel file", false);
  useEffect(() => () => controller.current?.abort(), []);
  const load = () => {
    if (state.blob) return Promise.resolve(state.blob);
    if (pending.current) return pending.current;
    controller.current = new AbortController();
    const signal = AbortSignal.any([controller.current.signal, AbortSignal.timeout(runTimeout)]);
    setState({ status: "loading" });
    pending.current = renderReport(report, values, "xlsx", signal).then(blob => {
      setState({ status: "ready", blob });
      return blob;
    }, (failure: unknown) => {
      if (controller.current?.signal.aborted) return undefined;
      setState({ status: "failed", error: failure instanceof RenderError || failure instanceof SetupError
        ? failure.message : signal.aborted ? "Preparing the Excel file timed out." : "The Excel file could not be prepared. Try again." });
      return undefined;
    }).finally(() => { pending.current = null; });
    return pending.current;
  };
  return { ...state, load };
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function Results({ report, output, refreshing, onChangeParameters }: {
  report: Detail; output: Output;
  /** A newer run in progress: its progress shows here, and this report stays visible but can't be used. */
  refreshing?: ReactNode;
  onChangeParameters?: () => void;
}) {
  // Full screen: the result fills the browser window, so a long report can be read without the page around it.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const exit = (event: globalThis.KeyboardEvent) => {
      // Leave a dialog's own Escape alone (none is open over the report, but be safe).
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) { event.preventDefault(); setExpanded(false); }
    };
    document.documentElement.classList.add("rv-fullscreen-open");
    window.addEventListener("keydown", exit);
    return () => {
      document.documentElement.classList.remove("rv-fullscreen-open");
      window.removeEventListener("keydown", exit);
    };
  }, [expanded]);
  const excel = useExcel(report, output.run.values);
  const downloadExcel = async () => {
    const blob = await excel.load();
    if (blob) save(blob, `${report.name}.${blob.type.includes("ms-excel") ? "xls" : "xlsx"}`);
  };
  const [scheduling, setScheduling] = useState<"asking" | "done">();
  const generated = new Date(output.finishedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return <section className={`rv-card rv-results${refreshing ? " refreshing" : ""}${expanded ? " expanded" : ""}`} aria-label="Report results"
    aria-busy={!!refreshing}>
    {refreshing}
    <div className="rv-results-bar" inert={!!refreshing}>
      <p className="rv-results-meta" role="status"><Check size={13} aria-hidden="true" /> {generated} · {output.seconds}s</p>
      <div className="rv-results-actions">
        {onChangeParameters && <button type="button" className="button" onClick={onChangeParameters}>
          <SlidersHorizontal size={15} /> Change parameters</button>}
        {scheduling === "done"
          ? <a className="button" href="#/scheduled"><Check size={15} aria-hidden="true" /> <span>Scheduled</span></a>
          : <button type="button" className="button" onClick={() => setScheduling("asking")}
              title="Have this report ready every day, week or month"><CalendarClock size={15} aria-hidden="true" /> <span>Schedule</span></button>}
        <div className="rv-btn-group" role="group" aria-label="Export">
          <button type="button" className="rv-btn" onClick={() => void downloadExcel()} disabled={excel.status === "loading"}
            title="Download the data as an Excel workbook">
            {excel.status === "loading" ? <span className="spinner" aria-hidden="true" /> : <FileSpreadsheet size={15} />}
            <span>{excel.status === "loading" ? "Preparing…" : "Excel"}</span></button>
          <a className="rv-btn" href={output.pdf} download={`${report.name}.pdf`} title="Download the PDF">
            <Download size={15} /><span>PDF</span></a>
          <button type="button" className="rv-btn" onClick={() => printPdf(output.pdf)} title="Print the report">
            <Printer size={15} /><span>Print</span></button>
          <a className="rv-btn rv-btn-icon" href={output.pdf} target="_blank" rel="noopener noreferrer"
            aria-label="Open the PDF in a new tab" title="Open in a new tab"><ExternalLink size={15} /></a>
        </div>
        {/* In full screen the way back is a plain, round X at the top right, where people look for "close". */}
        {expanded
          ? <button type="button" className="rv-close" onClick={() => setExpanded(false)}
              aria-label="Close full screen" title="Close full screen (Esc)"><X size={20} strokeWidth={2.4} aria-hidden="true" /></button>
          : <button type="button" className="button rv-expand" onClick={() => setExpanded(true)} title="Show the report full screen">
              <Maximize size={15} /><span>Full screen</span></button>}
      </div>
    </div>
    {scheduling === "asking" && <ScheduleDialog report={report} values={output.run.values}
      onSaved={() => setScheduling("done")} onClose={() => setScheduling(current => current === "done" ? current : undefined)} />}
    {excel.status === "failed" && <p className="error-banner rv-inline-error" role="alert">{excel.error}</p>}
    {/* A click (or tap) on a page of the report opens it full screen: the obvious thing to try when it looks small. */}
    <div className={`rv-results-body${!expanded ? " opens-full-screen" : ""}`} inert={!!refreshing}
      onClick={event => {
        if (expanded || refreshing) return;
        if ((event.target as Element).closest(".pdfv-page")) setExpanded(true);
      }}>
      <PdfViewer url={output.pdf} title={report.name} />
    </div>
  </section>;
}

/* ---------------------------------------------------------------- the working area */

/** Last-run parameters are kept per report version (see services/lastRun). */
const lastRunKey = (report: Detail) => `${report.id}:${report.version}`;

/** A saved set as the form holds it, with the dates that move worked out for today. */
function fromSet(prompts: Prompt[], set: SavedSet): Values {
  const today = (value: unknown): unknown => typeof value === "string" ? resolveMoving(value)
    : Array.isArray(value) ? value.map(today)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, today(item)]))
    : value;
  return Object.fromEntries(prompts.map(prompt => {
    const value = set.values[prompt.name];
    return [prompt.name, fitting(prompt, isDateKind(prompt.kind) ? today(value) : value)];
  }));
}

/**
 * The last run's parameters, ready for the form, and whether the report may run with them straight away.
 * It only runs on its own after a refresh of this very report within a few minutes of that run; otherwise the
 * values just fill the form, except dates, which start empty so an old date is not run by mistake.
 */
function restoreLastRun(report: Detail): { values: Values; autoRun: boolean } | null {
  const saved = readLastRun(lastRunKey(report));
  if (!saved) return null;
  const autoRun = refreshedHere() && Date.now() - saved.savedAt < autoRunWindow;
  const values: Values = Object.fromEntries(report.prompts.map(prompt =>
    [prompt.name, !autoRun && isDateKind(prompt.kind) ? emptyValue(prompt) : fitting(prompt, saved.values[prompt.name])]));
  return { values, autoRun };
}

/** Where a report stands, for a page that runs several at once. */
export type RunStatus = "loading" | "idle" | "running" | "done" | "failed" | "invalid" | "blocked";

/** Options for a report shown among others (see BatchReports). */
type BatchOptions = {
  /** Parameters stay in the side panel from the start, never in a popup. */
  inline?: boolean;
  /** Each new value asks the report to run with its current parameters, as if View were selected. */
  runToken?: number;
  onStatus?: (status: RunStatus) => void;
};

function ReportRunner({ report, onActivity, onReload, onBack, backLabel, inline = false, runToken = 0, onStatus }: {
  report: Detail; onActivity: () => void; onReload: () => void; onBack: () => void; backLabel: string;
} & BatchOptions) {
  const initial = () => Object.fromEntries(report.prompts.map(prompt => [prompt.name, emptyValue(prompt)])) as Values;
  const restricted = !!useHub().audience?.restricted;
  // The last run's parameters fill the form; the report only runs again by itself after a recent refresh.
  const [restored] = useState(() => report.setupRequired ? null : restoreLastRun(report));
  const [values, setValues] = useState<Values>(() => restored?.values ?? initial());
  const [run, setRun] = useState<Run | null>(() => {
    // Among several reports the values come back but nothing runs until asked: the engine runs few at a time.
    if (!restored?.autoRun || inline || restricted) return null;
    const { submitted, errors } = collect(report.prompts, restored.values);
    return Object.keys(errors).length ? null : { values: submitted, startedAt: Date.now() };
  });
  const [output, setOutput] = useState<Output | null>(null);
  /** The run whose request has ended (finished, failed or cancelled); `run` differs while one is in flight. */
  const [settled, setSettled] = useState<Run | null>(null);
  /** What the server has told this run so far (see RunProgress). */
  const [steps, setSteps] = useState<RunSteps>({});
  const [error, setError] = useState("");
  const [setupProblem, setSetupProblem] = useState("");
  const [stale, setStale] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  // The parameters popup opens straight away when the report has any (unless it is being restored).
  const [editing, setEditing] = useState(report.prompts.length > 0 && !report.setupRequired && !restricted && !run && !inline);
  const [sets, setSets] = useState(report.sets);
  /** The parameters being saved under a name, and the saved set being removed: each has its own dialog. */
  const [saving, setSaving] = useState<Record<string, unknown>>();
  const [removing, setRemoving] = useState<SavedSet>();
  // On narrow screens the docked parameters fold away after each view, to give the results the screen.
  const [collapsed, setCollapsed] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const outputArea = useRef<HTMLDivElement>(null);
  const cancel = useRef<() => void>(() => undefined);
  // Set the moment a run is requested, before React re-renders: a second click (or Ctrl+Enter) in the same
  // instant can't start a second request.
  const inFlight = useRef(false);
  const refresh = useRef(onActivity);
  refresh.current = onActivity;
  const busy = !!run && settled !== run;
  // While it runs, the parts of the app that would close this report step aside (see services/operations).
  useOperation(busy, `Generating ${report.name}`);
  // Each result's PDF stays available until a newer result replaces it, or the report closes.
  useEffect(() => () => { if (output) URL.revokeObjectURL(output.pdf); }, [output]);

  useEffect(() => {
    // Take the person straight to the first field that needs attention.
    const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (first) {
      first.focus({ preventScroll: true });
      first.scrollIntoView?.({ block: "center", behavior: "smooth" });
    }
  }, [fieldErrors]);

  useEffect(() => {
    if (!run || settled === run) return;
    inFlight.current = true;
    // Bring the progress, and then the results in the same place, into view.
    outputArea.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    const controller = new AbortController();
    cancel.current = () => controller.abort("cancelled");
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(runTimeout)]);
    // Every update below first checks that this request is still the current one: a cancelled, replaced or
    // closed run can't overwrite what is on screen.
    const current = () => !controller.signal.aborted;
    const end = () => { inFlight.current = false; setSettled(run); };
    setSteps({});
    void renderReport(report, run.values, "pdf", signal, event => {
      if (current()) setSteps(previous => recordEvent(previous, event, Date.now()));
    }).then(blob => {
      if (!current()) return;
      const finishedAt = Date.now();
      const seconds = Math.max(1, Math.round((finishedAt - run.startedAt) / 100) / 10);
      rememberRun(report.id, seconds);
      setOutput({ pdf: URL.createObjectURL(blob), finishedAt, seconds, run });
      setError("");
      end();
      reportFinished("ready", report.name);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) {
        // Cancelled: back to what was on screen before (the previous result, if there was one).
        if (controller.signal.reason === "cancelled") { inFlight.current = false; setRun(output?.run ?? null); }
        return;
      }
      end();
      reportFinished("failed", report.name);
      if (failure instanceof ApiError && failure.status === 409) {
        setStale(true);
        setError("The report changed. Reload it to get the current parameters.");
        return;
      }
      if (failure instanceof SetupError) { setSetupProblem(failure.message); return; }
      if (failure instanceof PromptError) setFieldErrors(failure.errors);
      setError(signal.aborted ? "The report took too long. Try again, or narrow the parameters."
        : failure instanceof PromptError || failure instanceof RenderError ? failure.message
        : !navigator.onLine ? "You appear to be offline. Check your connection and try again."
        : "Unable to generate the report. Check your connection and try again.");
    }).finally(() => {
      if (current()) refresh.current();
    });
    return () => { controller.abort(); inFlight.current = false; };
    // `settled` and `output` are read, not watched: a run starts only when `run` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, run]);

  // Tell a page running several reports where this one stands.
  const submitRef = useRef<() => "started" | "invalid" | "unavailable">(() => "unavailable");
  const status: RunStatus = report.setupRequired || restricted || setupProblem || stale ? "blocked"
    : busy ? "running"
    : Object.keys(fieldErrors).length ? "invalid"
    : error ? "failed"
    : output ? "done" : "idle";
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;
  useEffect(() => { statusRef.current?.(status); }, [status]);
  const lastToken = useRef(runToken);
  useEffect(() => {
    if (runToken === lastToken.current) return;
    lastToken.current = runToken;
    // Report the outcome straight away: an unchanged status (invalid twice running) would otherwise say nothing.
    const outcome = submitRef.current();
    statusRef.current?.(outcome === "started" ? "running" : outcome === "invalid" ? "invalid" : "blocked");
  }, [runToken]);

  if (restricted) return <NotReady title="You can't run reports just now" text={restrictedNote} onBack={onBack} backLabel={backLabel} />;
  if (report.setupRequired) return report.canConfigure
    ? <AdminSetup connections={report.connections ?? []} onDone={onReload} />
    : <NotReady onBack={onBack} backLabel={backLabel} />;
  if (setupProblem) return <>
    <NotReady title={setupProblem === notReady ? undefined : "This report can't run right now"} text={setupProblem}
      onBack={onBack} backLabel={backLabel} />
    {report.canConfigure && setupProblem !== restrictedNote && <p className="rv-hint rv-admin-hint">Update the database login under Settings → Report databases.</p>}
  </>;

  const submit = (chosen: Values = values): "started" | "invalid" | "unavailable" => {
    if (inFlight.current || busy) return "started";
    if (stale) return "unavailable";
    const { submitted, errors } = collect(report.prompts, chosen);
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      setError("");
      // Asked to run with parameters missing: say so (a page running several reports moves on to the next).
      if (inline) setCollapsed(false);
      return "invalid";
    }
    inFlight.current = true;
    setError("");
    // The current result stays on screen until the new one is ready (or kept if the new run fails).
    setEditing(false);
    if (window.matchMedia?.("(max-width: 960px)").matches) setCollapsed(true);
    saveLastRun(lastRunKey(report), chosen);
    setRun({ values: submitted, startedAt: Date.now() });
    return "started";
  };
  const reset = () => {
    setValues(initial());
    setFieldErrors({});
  };
  submitRef.current = submit;
  // Fills the form too, so what the report ran with is there to see, and to complete if the report has changed since.
  const applySet = (set: SavedSet) => {
    if (inFlight.current || busy || stale) return;
    const chosen = fromSet(report.prompts, set);
    setValues(chosen);
    submit(chosen);
  };
  const saveParameters = () => {
    const { submitted, errors } = collect(report.prompts, values);
    setFieldErrors(errors);
    if (!Object.keys(errors).length) setSaving({ ...submitted });
  };
  const hasParameters = report.prompts.length > 0;
  const invalidCount = Object.keys(fieldErrors).filter(name => name !== "values").length;
  const runAgain = () => {
    if (inFlight.current || busy) return;
    if (!run) { submit(); return; }
    inFlight.current = true;
    setError("");
    setRun({ ...run, startedAt: Date.now() });
  };
  // First the parameters are asked for in a popup. Once the report has been viewed they stay in a panel
  // beside the results, so a value can be changed and viewed again straight away.
  const docked = hasParameters && (inline || !!run || !!output);

  const saveLink = sets && <button type="button" className="rv-link rv-save-set" onClick={saveParameters}>
    <BookmarkPlus size={14} aria-hidden="true" /> Save these parameters</button>;
  // Beside the form, not in it: each is a form of its own.
  const setDialogs = <>
    {saving && sets && <SaveSetDialog reportId={report.id} prompts={report.prompts} values={saving} sets={sets}
      canShare={!!report.canShare} onClose={() => setSaving(undefined)}
      onSaved={saved => setSets(all => [...(all ?? []).filter(set => set.id !== saved.id), saved]
        .sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name)))} />}
    {removing && <RemoveSetDialog reportId={report.id} set={removing} onClose={() => setRemoving(undefined)}
      onRemoved={() => setSets(all => all?.filter(set => set.id !== removing.id))} />}
  </>;
  const fields = <>
    {sets && <SavedSetList prompts={report.prompts} sets={sets} onUse={applySet} onRemove={setRemoving} />}
    {report.prompts.map((prompt, index) => <ParameterField key={prompt.name} prompt={prompt} index={index}
      value={values[prompt.name]} errors={Object.hasOwn(fieldErrors, prompt.name) ? fieldErrors[prompt.name] : undefined}
      onChange={value => {
        setValues(previous => ({ ...previous, [prompt.name]: value }));
        if (Object.hasOwn(fieldErrors, prompt.name)) setFieldErrors(({ [prompt.name]: _, ...rest }) => rest);
      }} />)}
    {fieldErrors.values?.map(message => <p className="error-banner" role="alert" key={message}>{message}</p>)}
  </>;
  const formProps = {
    ref: form, noValidate: true, "aria-busy": busy,
    onSubmit: (event: FormEvent) => { event.preventDefault(); submit(); },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
    },
  };
  const problems = invalidCount > 0 && <p className="rv-error rv-summary" role="alert">
    {invalidCount === 1 ? "Check the highlighted parameter." : `Check the ${invalidCount} highlighted parameters.`}</p>;

  const progress = (compact: boolean) => run && <RunProgress reportId={report.id} startedAt={run.startedAt} steps={steps}
    parameters={Object.keys(run.values).length}
    database={report.connections?.length === 1 ? report.connections[0].label : null} compact={compact}
    context={runContext(report.prompts, run.values)} onCancel={() => cancel.current()} />;
  const results = <div className="rv-output" ref={outputArea}>
    {/* A failed or timed-out run over an earlier result keeps that result, and says so. */}
    {error && output && !busy && <div className="error-banner rv-kept" role="alert">
      <span>{error} Showing the earlier result from {new Date(output.finishedAt).toLocaleTimeString(undefined,
        { hour: "2-digit", minute: "2-digit" })}.</span>
      {!stale && <button type="button" className="text-button" onClick={runAgain}>Try again</button>}
    </div>}
    {busy && run && !output ? <section className="rv-card">{progress(false)}</section>
      : output ? <Results key={output.pdf} report={report} output={output} refreshing={busy ? progress(true) : undefined}
          onChangeParameters={docked ? undefined : hasParameters ? () => setEditing(true) : undefined} />
      : error ? <section className="rv-card"><FailedState message={error}
          onRetry={stale ? onReload : runAgain} retryLabel={stale ? "Reload report" : "Try again"} /></section>
      : <section className="rv-card"><IdleState
          onStart={editing ? undefined : hasParameters && !docked ? () => setEditing(true) : () => { submit(); }} /></section>}
  </div>;

  if (!docked) return <>
    {editing && hasParameters && <Modal title="Report parameters" className="rv-dialog" onClose={() => setEditing(false)}>
      <form {...formProps} className="rv-dialog-form">
        <fieldset disabled={busy || stale} className="rv-fieldset">
          <div className="rv-dialog-body">
            {fields}
          </div>
          <footer className="rv-actions">
            <button type="button" className="rv-link rv-reset" onClick={reset}><RotateCcw size={14} /> Reset</button>
            {saveLink}
            {problems}
            <div className="rv-action-buttons">
              <button type="button" className="button" onClick={() => setEditing(false)}>Cancel</button>
              <button type="submit" className="button primary rv-run"><Eye size={15} /> View</button>
            </div>
          </footer>
        </fieldset>
      </form>
    </Modal>}
    {setDialogs}
    {results}
  </>;

  return <div className={`rv-workspace${collapsed ? " collapsed" : ""}`}>
    <aside className="rv-card rv-panel" aria-labelledby="report-parameters-title">
      <header className="rv-panel-head">
        <h2 id="report-parameters-title"><SlidersHorizontal size={15} aria-hidden="true" /> Parameters</h2>
        <button type="button" className="rv-link rv-panel-toggle" aria-expanded={!collapsed}
          onClick={() => setCollapsed(value => !value)}>{collapsed ? "Show" : "Hide"}</button>
      </header>
      <form {...formProps} className="rv-panel-form">
        <fieldset disabled={busy || stale} className="rv-fieldset">
          <div className="rv-panel-body">{fields}</div>
          <footer className="rv-panel-foot">
            {problems}
            {saveLink}
            <div className="rv-action-buttons">
              <button type="button" className="button rv-reset" onClick={reset}><RotateCcw size={15} /> Reset</button>
              <button type="submit" className="button primary rv-run">
                {busy ? <span className="spinner" aria-hidden="true" /> : <Eye size={15} />} View</button>
            </div>
          </footer>
        </fieldset>
      </form>
    </aside>
    {setDialogs}
    {results}
  </div>;
}

/* ---------------------------------------------------------------- page */

export function CrystalReports({ reportId, returnLabel, onClose, onActivity, embedded = false, runToken, onStatus }: {
  reportId: string; returnLabel: string; onClose: () => void; onActivity: () => void;
  /** Shown as one of several reports: no back link of its own (the page around it has one). */
  embedded?: boolean;
} & Omit<BatchOptions, "inline">) {
  const { repository, audience } = useHub();
  const [detail, setDetail] = useState<Detail>();
  const [summary, setSummary] = useState<Report>();
  const [failed, setFailed] = useState<LoadFailure & { reportId: string; text: string }>();
  const [opening, setOpening] = useState(true);
  const [retry, setRetry] = useState(0);
  // Only opening the report is tried again by itself; running it is always the person's choice.
  useAutoRetry(failed?.reportId === reportId ? failed : undefined, () => setRetry(value => value + 1));
  const error = failed?.reportId === reportId ? failed.text : "";
  const [showDetails, setShowDetails] = useState(false);
  const refresh = useRef(onActivity);
  refresh.current = onActivity;
  const view = useRef<{ reportId: string; id: string } | null>(null);
  useEffect(() => {
    let current = true;
    void repository.getReport(reportId).then(report => { if (current) setSummary(report); }, () => undefined);
    return () => { current = false; };
  }, [repository, reportId]);
  useEffect(() => {
    const controller = new AbortController();
    setOpening(true);
    setDetail(undefined);
    const route = `reports/${encodeURIComponent(reportId)}`;
    // The detail read sets its own per-attempt timeout and retries a brief outage; this bounds the whole load.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
    if (view.current?.reportId !== reportId) view.current = { reportId, id: crypto.randomUUID() };
    const interactionId = view.current.id;
    void workspaceRequest<Detail>(route, { signal }).then(async body => {
      signal.throwIfAborted();
      const token = await csrfToken(signal);
      const response = await apiRequest(`${route}/view`, {
        signal, method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": token },
        body: JSON.stringify({ interactionId }),
      });
      if (!response.ok) throw ApiError.from(response);
      signal.throwIfAborted();
      setFailed(undefined);
      setDetail(body);
      refresh.current();
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      const text = failure instanceof ApiError && [403, 404].includes(failure.status)
        ? "This report is unavailable or you do not have access."
        : signal.aborted ? "The report took too long to load. Check your internet connection and try again."
          : failureMessage(failure, "Unable to open the report. Check your connection and try again.");
      setFailed(previous => ({ ...loadFailure(failure, previous?.reportId === reportId ? previous.count : 0), reportId, text }));
    }).finally(() => { if (!controller.signal.aborted) setOpening(false); });
    return () => controller.abort();
  }, [reportId, retry]);

  const failedRef = useRef(onStatus);
  failedRef.current = onStatus;
  useEffect(() => { if (error) failedRef.current?.("blocked"); }, [error]);
  const loaded = detail?.id === reportId ? detail : undefined;
  const name = loaded?.name ?? summary?.name;
  const parent = returnLabel.replace(/^back to\s*/i, "");
  // Going back closes the report, which would cancel a run in progress: wait for it (or cancel it) first.
  const running = useBlockingOperation();
  const crumb = parent ? parent.charAt(0).toUpperCase() + parent.slice(1) : "Reports";
  return <div className="rv-page">
    <header className="rv-header">
      {!embedded && <nav className="crumbs" aria-label="Breadcrumb">
        <ol>
          <li><button className="crumb-link" aria-label={returnLabel} onClick={onClose}
            disabled={!!running} title={running ? "Available when the report is ready" : undefined}>
            <ArrowLeft size={14} aria-hidden="true" /> {crumb}</button></li>
        </ol>
      </nav>}
      <div className="rv-title-row">
        <span className="rv-glyph" aria-hidden="true"><ReportGlyph name={name ?? ""} size={30} /></span>
        <div className="rv-title-text">
          <div className="rv-title-line">
            <h1>{name ?? <><span className="sr-only">Loading report…</span><Skeleton width={260} height={26} radius={6} /></>}</h1>
            {loaded && (loaded.setupRequired
              ? <span className="status-pill status-needs-login">{loaded.canConfigure ? "Setup required" : "Not available yet"}</span>
              : !audience?.restricted && <span className="status-pill status-ready">Ready to run</span>)}
          </div>
        </div>
        {loaded?.canConfigure && !embedded && <button type="button" className="button rv-details-button"
          onClick={() => setShowDetails(true)}><Info size={15} aria-hidden="true" /> Report details</button>}
      </div>
    </header>
    {showDetails && loaded && <ReportDetails reportId={loaded.id} onClose={() => setShowDetails(false)}
      onRenamed={renamed => {
        setDetail(current => current && { ...current, name: renamed });
        setSummary(current => current && { ...current, name: renamed });
        refresh.current();
      }} />}
    <div className="rv-body">
      {error ? <section className="rv-card"><ErrorState text={error} retry={() => setRetry(value => value + 1)}
        retryAt={failed?.retryAt} retrying={opening} /></section>
        : loaded
          ? <ReportRunner key={`${loaded.id}:${loaded.version}:${loaded.setupRequired}`} report={loaded} onActivity={onActivity}
              onReload={() => setRetry(value => value + 1)} onBack={onClose} backLabel={returnLabel}
              inline={embedded} runToken={runToken} onStatus={onStatus} />
          : <section className="rv-card"><ReportFormSkeleton /></section>}
    </div>
  </div>;
}
