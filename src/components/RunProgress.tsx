import { memo, useEffect, useState, type CSSProperties } from "react";
import { Bell } from "lucide-react";
import { askToNotify, useNotificationPermission } from "../services/attention";
import type { RunEvent, ServerStep } from "../services/renderStream";

/**
 * What a report run has done so far, as the server reported it (services/renderStream). Each step carries
 * the server's own time since it received the request (`elapsed`, ms) and the moment it reached the browser
 * (`at`). Nothing here is estimated: a step is finished only when the server says so.
 */
type Mark = { elapsed: number; at: number };
export type RunSteps = Partial<Record<ServerStep, Mark>> & {
  pages?: number;
  /** The file is on its way: `length` bytes, `received` so far; `doneAt` once all have arrived. */
  receiving?: Mark & { length: number; received: number; doneAt?: number };
};

/** Adds what the server just said to what is known of the run. */
export function recordEvent(steps: RunSteps, event: RunEvent, now: number): RunSteps {
  if (event.type === "step") {
    if (steps[event.step]) return steps;
    return { ...steps, [event.step]: { elapsed: event.elapsed, at: now }, ...(event.pages ? { pages: event.pages } : {}) };
  }
  const done = event.length > 0 && event.received >= event.length;
  return {
    ...steps,
    receiving: {
      elapsed: event.elapsed, at: steps.receiving?.at ?? now, length: event.length, received: event.received,
      ...(done ? { doneAt: steps.receiving?.doneAt ?? now } : {}),
    },
  };
}

/** The part of the drawn page each step fills in. */
type Region = "params" | "head" | "columns" | "rows" | "foot";
type StepKey = ServerStep | "receiving";
const order: StepKey[] = ["checked", "opened", "connected", "formatted", "receiving"];
const regions: Record<StepKey, Region[]> = {
  checked: ["params"], opened: ["head"], connected: ["columns"], formatted: ["rows"], receiving: ["foot"],
};

export type StepView = {
  key: StepKey;
  label: string;
  state: "done" | "current" | "waiting";
  /** What the step found (done), or what it is doing (current). */
  detail: string;
  /** How long it took (done, when the server timed it), or has taken so far (current). */
  time: string;
};

const kilobytes = (bytes: number) => bytes < 1024 * 1024
  ? `${Math.max(1, Math.round(bytes / 1024))} KB`
  : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const duration = (ms: number) => {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${String(Math.floor(seconds % 60)).padStart(2, "0")}s`;
};

/** The steps of a run as they stand at `now`. */
export function runView(steps: RunSteps, now: number, startedAt: number, database: string | null, parameters: number) {
  const reached = (key: StepKey) => order.slice(order.indexOf(key)).some(later => !!steps[later]);
  const complete = !!steps.receiving?.doneAt;
  const current = complete ? -1 : order.findIndex(key => key === "receiving" ? true : !reached(key));
  // The server's time for a step runs from the previous step it reported (or the request) to this one.
  const previousElapsed = (index: number) => {
    for (let i = index - 1; i >= 0; i--) { const mark = steps[order[i]]; if (mark) return mark.elapsed; }
    return 0;
  };
  const previousAt = (index: number) => {
    for (let i = index - 1; i >= 0; i--) { const mark = steps[order[i]]; if (mark) return mark.at; }
    return startedAt;
  };
  const views: StepView[] = order.map((key, index) => {
    const label = {
      checked: "Checking parameters",
      opened: "Opening the report",
      connected: database ? `Connecting to ${database}` : "Connecting to the database",
      formatted: "Reading data and laying out pages",
      receiving: "Sending the PDF",
    }[key];
    const state = index === current ? "current" : index < current || current < 0 ? "done" : "waiting";
    if (state === "waiting") return { key, label, state, detail: "", time: "" };
    if (key === "receiving") {
      const file = steps.receiving;
      if (!file) return { key, label, state, detail: "preparing the file", time: duration(now - previousAt(index)) };
      return {
        key, label, state,
        detail: state === "done" || !file.length ? kilobytes(file.length || file.received)
          : `${kilobytes(file.received)} of ${kilobytes(file.length)}`,
        time: duration((file.doneAt ?? now) - file.at),
      };
    }
    if (state === "current") return {
      key, label, state,
      detail: { checked: "validating values", opened: "loading the template", connected: "signing in",
        formatted: "reading records" }[key],
      time: duration(now - previousAt(index)),
    };
    const mark = steps[key];
    // A step the server didn't report on its own (an older report worker) is known done only because a later
    // one is: it gets its tick, but no time or result.
    if (!mark) return { key, label, state, detail: "", time: "" };
    return {
      key, label, state,
      detail: {
        checked: parameters === 0 ? "no parameters" : parameters === 1 ? "1 parameter" : `${parameters} parameters`,
        opened: "template loaded",
        connected: "signed in",
        formatted: steps.pages ? `${steps.pages} ${steps.pages === 1 ? "page" : "pages"}` : "pages ready",
      }[key],
      time: duration(mark.elapsed - previousElapsed(index)),
    };
  });
  return { steps: views, current: current < 0 ? null : views[current], complete };
}

/** Without history, a report counts as slow after this long. */
const slowAfterSeconds = 20;
const historyKey = (reportId: string) => `1reports:run-seconds:${reportId}`;

/** How long this report has usually taken here (the last few successful runs), or null before the first. */
export function usualSeconds(reportId: string): number | null {
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey(reportId)) ?? "[]");
    const times = Array.isArray(saved) ? saved.filter((value): value is number => typeof value === "number" && value > 0) : [];
    if (!times.length) return null;
    const sorted = [...times].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  } catch {
    return null;
  }
}

/** Remembers a successful run's duration, keeping the last five. */
export function rememberRun(reportId: string, seconds: number) {
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey(reportId)) ?? "[]");
    const times = Array.isArray(saved) ? saved.filter((value): value is number => typeof value === "number") : [];
    localStorage.setItem(historyKey(reportId), JSON.stringify([...times, seconds].slice(-5)));
  } catch { /* storage full or blocked: the slow note falls back to the default */ }
}

/** Whether a run has gone on well past this report's usual time. */
export function isSlow(elapsedSeconds: number, usual: number | null) {
  return elapsedSeconds >= Math.max(slowAfterSeconds, (usual ?? 0) * 2);
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function clock(value: number) {
  return value < 60 ? `0:${String(value).padStart(2, "0")}` : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

/**
 * The report-run status: a report page drawn in dots that fills in part by part as the server finishes each
 * step, the steps themselves with their times and results, and what is being run against the usual time.
 */
export function RunProgress({ reportId, startedAt, steps, parameters, database, context, onCancel, compact = false }: {
  reportId: string;
  startedAt: number;
  steps: RunSteps;
  /** How many parameter values the run was given. */
  parameters: number;
  /** The database's name, when the person may see it (administrators), else null. */
  database: string | null;
  /** The parameter values, briefly ("Date 01 Nov 2026 · EstCode E-1043"). */
  context: string;
  onCancel: () => void;
  /** A slim strip above an earlier result that stays on screen while the new one is generated. */
  compact?: boolean;
}) {
  const now = useNow(true);
  const [usual] = useState(() => usualSeconds(reportId));
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const view = runView(steps, now, startedAt, database, parameters);
  const slow = isSlow(elapsed, usual);
  const announced = view.current?.label ?? "Opening the report";

  if (compact) return (
    <div className="run-strip" role="status" aria-live="polite">
      <div className={`run-sheet small${view.complete ? " done" : ""}`} aria-hidden="true"><span /><span /><span /></div>
      <p className="run-message" key={announced}>
        {announced}<span className="run-ellipsis" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>
      </p>
      <span className="run-strip-note" aria-live="off">
        {slow ? "Taking longer than usual · " : "Updating the report · "}{clock(elapsed)}
      </span>
      <button type="button" className="button run-cancel" onClick={onCancel}>Cancel</button>
      <span className="run-strip-bar" aria-hidden="true" />
    </div>
  );

  return (
    <div className={`rs-run${view.complete ? " complete" : ""}`}>
      {/* Only the current step is announced, once per change; times and dots are not. */}
      <p className="sr-only" role="status" aria-live="polite">{announced}</p>
      <div className="rs-stage" aria-hidden="true">
        <div className="rs-paper">
          <RunSheet done={view.steps.filter(step => step.state === "done").flatMap(step => regions[step.key])}
            current={view.current ? regions[view.current.key] : []} complete={view.complete} />
          <span className="rs-scan" />
        </div>
      </div>
      <div className="rs-side">
        <div className="rs-head">
          <p className="rs-title">Generating your report</p>
          {context && <p className="rs-context" title={context}>{context}</p>}
        </div>
        <ol className="rs-steps" aria-label="Steps">
          {view.steps.map(step => (
            <li key={step.key} className={`rs-step ${step.state}`} aria-current={step.state === "current" ? "step" : undefined}>
              <span className="rs-mark" aria-hidden="true">
                {step.state === "done"
                  ? <svg viewBox="0 0 16 16" className="rs-tick"><path d="M3.5 8.5l3 3 6-7" /></svg>
                  : <span className="rs-dot" />}
              </span>
              <span className="rs-name">{step.label}</span>
              <span className="rs-time" aria-hidden={step.state === "current"}>{step.time}</span>
              <span className="rs-detail">{step.detail && <span key={step.detail}>{step.detail}</span>}</span>
            </li>
          ))}
        </ol>
        <p className={`rs-slow${slow ? " show" : ""}`} aria-hidden={!slow}>
          {slow ? "This run is taking longer than usual. Larger ranges of data take more time." : ""}
        </p>
        <div className="rs-foot">
          <p className="rs-clock" aria-live="off">
            <span className="rs-elapsed">{clock(elapsed)}</span>
            {usual !== null && <span className="rs-usual">usually about {Math.max(1, Math.round(usual))}s</span>}
          </p>
          <button type="button" className="button run-cancel" onClick={onCancel}>Cancel</button>
        </div>
        <NotifyOffer />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- the drawn page */

const columns = 26;
const rows = 34;
type Dot = { x: number; y: number; region: Region; order: number };

/** A report page as dots: header, parameter line, column headings, rows of data and a footer. */
const dots: Dot[] = (() => {
  const cells: Omit<Dot, "order">[] = [];
  const line = (from: number, to: number, y: number, region: Region) => {
    for (let x = from; x <= to; x++) cells.push({ x, y, region });
  };
  for (let y = 1; y <= 3; y++) line(1, 3, y, "head");
  line(6, 16, 1, "head"); line(6, 12, 3, "head"); line(20, 24, 1, "head");
  line(1, 7, 6, "params"); line(9, 15, 6, "params");
  line(1, 24, 9, "columns"); line(1, 24, 10, "columns");
  for (let y = 12; y <= 26; y += 1.5) {
    const at = Math.round(y);
    line(1, 6, at, "rows"); line(8, 13, at, "rows"); line(15, 19, at, "rows"); line(21, 24, at, "rows");
  }
  line(13, 24, 28, "rows"); line(13, 24, 29, "rows");
  line(1, 5, 32, "foot"); line(19, 24, 32, "foot");
  // Within a region, dots light in a diagonal sweep from top left to bottom right.
  const keyOf = (cell: Omit<Dot, "order">) => cell.x + cell.y * 1.6;
  const span = new Map<Region, [number, number]>();
  for (const cell of cells) {
    const [low, high] = span.get(cell.region) ?? [Infinity, -Infinity];
    span.set(cell.region, [Math.min(low, keyOf(cell)), Math.max(high, keyOf(cell))]);
  }
  return cells.map(cell => {
    const [low, high] = span.get(cell.region)!;
    return { ...cell, order: high === low ? 0 : (keyOf(cell) - low) / (high - low) };
  });
})();

/**
 * The page fills in as the run goes: a finished step's part is solid, the current step's part has a wave
 * passing through it (it shows work going on, not how much is left), and the rest is faint.
 */
const RunSheet = memo(function RunSheet({ done, current, complete }: { done: Region[]; current: Region[]; complete: boolean }) {
  return (
    <svg className={`rs-sheet${complete ? " complete" : ""}`} viewBox={`0 0 ${columns * 8} ${rows * 8}`}
      data-done={done.join(" ")} data-current={current.join(" ")}>
      {dots.map((dot, index) => (
        <circle key={index} cx={dot.x * 8 + 4} cy={dot.y * 8 + 4} r="2.3" className={`rs-dot-${dot.region}`}
          style={{ "--o": dot.order.toFixed(3) } as CSSProperties} />
      ))}
    </svg>
  );
}, (a, b) => a.complete === b.complete && a.done.join() === b.done.join() && a.current.join() === b.current.join());

/**
 * Offers, while a report runs, to show a notification when it ends, so the person can work in
 * another window meanwhile. Shown only while the browser hasn't been asked yet; the tab title says when a run
 * ends regardless.
 */
function NotifyOffer() {
  const permission = useNotificationPermission();
  if (permission === "granted") return <p className="run-notify">We'll notify you when it's ready.</p>;
  if (permission !== "default") return null;
  return (
    <button type="button" className="text-button run-notify" onClick={() => void askToNotify()}>
      <Bell size={14} aria-hidden="true" /> Notify me when it's ready
    </button>
  );
}
