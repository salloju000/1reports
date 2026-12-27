import { useEffect, useRef, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Modal } from "./Dialog";
import { describe } from "./SavedSets";
import { collect, emptyValue, FieldLabel, fitting, isDateKind, ParameterField, type Prompt, type Range, type Values } from "./ReportParameters";
import { FormError, readJson } from "../services/api";
import { failureMessage } from "../services/network";
import { movingDates, movingLabel, suggestMoving, withMoving, type MovingKey } from "../services/savedSets";
import { datesUsed, nextTime, schedules, timeText, valuesOn, weekdays, type Frequency, type Schedule, type Timing } from "../services/schedules";
import { useAsync } from "../hooks/useHub";

type Entry = { id: string; name: string; category: string };
type Detail = { id: string; name: string; prompts: Prompt[]; setupRequired?: boolean };

const frequencies: [Frequency, string][] = [["daily", "Every day"], ["weekly", "Every week"], ["monthly", "Every month"]];
/** A date that can move: one date, or a range of them. Several dates in one parameter are entered as they are. */
const moves = (prompt: Prompt) => isDateKind(prompt.kind) && !prompt.multiple && !prompt.choices.length;

/** What a schedule starts with: yesterday for a date the report needs, nothing for the rest. */
function startValue(prompt: Prompt) {
  if (!moves(prompt) || prompt.optional) return emptyValue(prompt);
  const [start, end] = prompt.kind === "DateTime" ? ["@yesterdayT00:00:00", "@yesterdayT23:59:59"] : ["@yesterday", "@yesterday"];
  return prompt.range ? { start, end } : start;
}

/** The dates a report was just run with, as ones that move where they match one today. */
function moving(prompt: Prompt, value: unknown): unknown {
  if (!moves(prompt)) return value;
  const one = (date: unknown) => {
    const key = typeof date === "string" ? suggestMoving(date) : undefined;
    return key ? withMoving(date as string, key) : date;
  };
  return prompt.range && value && typeof value === "object" ? { start: one((value as Range).start), end: one((value as Range).end) } : one(value);
}

/**
 * Asks for the three things a scheduled report needs, in one form: which report, its parameters, and when. Opened
 * from a report's results the first two are filled in; for a schedule being changed, all three.
 */
export function ScheduleDialog({ report, values, schedule, onSaved, onClose }: {
  report?: Detail; values?: Record<string, unknown>; schedule?: Schedule; onSaved: () => void; onClose: () => void;
}) {
  const [chosen, setChosen] = useState<{ id: string; name: string } | undefined>(report
    ?? (schedule && { id: schedule.reportId, name: schedule.reportName ?? "Report" }));
  const [busy, setBusy] = useState(false);
  return <Modal title={schedule ? "Change schedule" : "Schedule a report"} className="rv-dialog sched-dialog"
    onClose={() => { if (!busy) onClose(); }}>
    {!chosen ? <ReportPicker onPick={setChosen} onClose={onClose} />
      : <Loaded key={chosen.id} id={chosen.id} report={report} onClose={onClose}>{detail =>
          <ScheduleForm report={detail} busy={busy} setBusy={setBusy} schedule={schedule} onSaved={onSaved} onClose={onClose}
            initial={Object.fromEntries(detail.prompts.map(prompt => [prompt.name,
              schedule ? fitting(prompt, schedule.values[prompt.name])
                : values ? fitting(prompt, moving(prompt, values[prompt.name])) : startValue(prompt)]))}
            onOther={report || schedule ? undefined : () => setChosen(undefined)} />}</Loaded>}
  </Modal>;
}

/** Fetches what a chosen report asks for, unless the caller has it. */
function Loaded({ id, report, onClose, children }: {
  id: string; report?: Detail; onClose: () => void; children: (detail: Detail) => React.ReactNode;
}) {
  const read = useAsync<Detail>(() => report ? Promise.resolve(report) : readJson(`reports/${encodeURIComponent(id)}`), [id]);
  if (read.data && !read.data.setupRequired) return <>{children(read.data)}</>;
  return <div className="people-form">
    {read.data ? <p>This report isn't ready yet. An administrator still needs to connect it to its database.</p>
      : read.error ? <p className="error-banner" role="alert">{read.error}</p>
      : <p role="status"><span className="spinner" aria-hidden="true" /> Reading the report…</p>}
    <footer className="people-dialog-foot"><button type="button" className="button" onClick={onClose}>Close</button></footer>
  </div>;
}

function ReportPicker({ onPick, onClose }: { onPick: (report: Entry) => void; onClose: () => void }) {
  const reports = useAsync(() => readJson<Entry[]>("reports"), []);
  const [search, setSearch] = useState("");
  const words = search.trim().toLowerCase().split(/\s+/);
  const shown = (reports.data ?? []).filter(row => words.every(word => `${row.name} ${row.category}`.toLowerCase().includes(word)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return <div className="rv-dialog-form">
    <div className="rv-dialog-body sched-picker">
      <label className="sched-search"><Search size={15} aria-hidden="true" />
        <input type="search" value={search} placeholder="Which report?" aria-label="Which report?" autoComplete="off"
          onChange={event => setSearch(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && shown.length === 1) { event.preventDefault(); onPick(shown[0]); } }} />
      </label>
      {reports.error ? <p className="error-banner" role="alert">{reports.error}</p>
        : !reports.data ? <p className="rv-muted" role="status">Loading your reports…</p>
        : !shown.length ? <p className="rv-muted">{reports.data.length ? "No report matches." : "No reports are available to your account yet."}</p>
        : <ul aria-label="Reports">{shown.map(row => <li key={row.id}>
            <button type="button" onClick={() => onPick(row)}><strong>{row.name}</strong><small>{row.category}</small></button></li>)}</ul>}
    </div>
    <footer className="rv-actions"><div className="rv-action-buttons"><button type="button" className="button" onClick={onClose}>Cancel</button></div></footer>
  </div>;
}

function ScheduleForm({ report, initial, schedule, busy, setBusy, onSaved, onClose, onOther }: {
  report: Detail; initial: Values; schedule?: Schedule; busy: boolean; setBusy: (busy: boolean) => void;
  onSaved: () => void; onClose: () => void; onOther?: () => void;
}) {
  const [values, setValues] = useState(initial);
  const [timing, setTiming] = useState<Timing>(() => schedule
    ? { frequency: schedule.frequency, day: schedule.day, time: schedule.time } : { frequency: "daily", day: 0, time: "07:00" });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [failure, setFailure] = useState("");
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (Object.keys(errors).length) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const next = nextTime(timing);
  const set = (name: string, value: Values[string]) => {
    setValues(previous => ({ ...previous, [name]: value }));
    if (Object.hasOwn(errors, name)) setErrors(({ [name]: _, ...rest }) => rest);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    // Checked with the dates as they will be on the day, and sent with the ones that move still moving.
    const { submitted, errors: found } = collect(report.prompts, valuesOn(values, next));
    setErrors(found);
    setFailure("");
    if (Object.keys(found).length) return;
    for (const prompt of report.prompts.filter(moves))
      if (Object.hasOwn(submitted, prompt.name)) submitted[prompt.name] = values[prompt.name];
    setBusy(true);
    try {
      await schedules.save({ ...timing, reportId: report.id, values: { ...submitted } }, schedule?.id);
      setBusy(false);
      onSaved();
      onClose();
    } catch (error) {
      setFailure(error instanceof FormError ? Object.values(error.fields)[0] ?? error.message
        : failureMessage(error, "The schedule could not be saved. Try again."));
      setBusy(false);
    }
  }

  return <form ref={form} className="rv-dialog-form" noValidate onSubmit={event => void submit(event)}>
    <fieldset disabled={busy} className="rv-fieldset">
      <div className="rv-dialog-body">
        <p className="sched-chosen"><strong>{report.name}</strong>
          {onOther && <button type="button" className="rv-link" onClick={onOther}>Choose another</button>}</p>
        <div className="rv-field" role="group" aria-labelledby="sched-when">
          <span className="rv-label" id="sched-when">When should it be ready?</span>
          <div className="rv-segmented sched-frequency" role="radiogroup" aria-labelledby="sched-when">
            {frequencies.map(([key, label]) => <label key={key} className="rv-segment">
              <input type="radio" name="sched-frequency" checked={timing.frequency === key}
                onChange={() => setTiming({ ...timing, frequency: key, day: key === "daily" ? 0 : 1 })} />
              <span>{label}</span></label>)}
          </div>
          <div className="sched-at">
            {timing.frequency !== "daily" && <select className="rv-input" aria-label="Day" value={timing.day}
              onChange={event => setTiming({ ...timing, day: Number(event.target.value) })}>
              {timing.frequency === "weekly"
                // The week starts on Monday here.
                ? [1, 2, 3, 4, 5, 6, 0].map(day => <option key={day} value={day}>{weekdays[day]}</option>)
                : <>{Array.from({ length: 28 }, (_, index) => <option key={index} value={index + 1}>Day {index + 1}</option>)}
                    <option value={31}>Last day of the month</option></>}
            </select>}
            <span>at</span>
            <TimeField value={timing.time} onChange={time => setTiming({ ...timing, time })} />
          </div>
        </div>
        {report.prompts.map((prompt, index) => moves(prompt)
          ? <DateField key={prompt.name} prompt={prompt} id={`sched-param-${index}`} value={values[prompt.name] as string | Range}
              errors={errors[prompt.name]} onChange={value => set(prompt.name, value)} />
          : <ParameterField key={prompt.name} idPrefix="sched-param" prompt={prompt} index={index} value={values[prompt.name]}
              errors={errors[prompt.name]} onChange={value => set(prompt.name, value)} />)}
      </div>
      <NextOne prompts={report.prompts} values={values} at={next} time={timing.time} />
      {failure && <p className="error-banner" role="alert">{failure}</p>}
      <footer className="rv-actions">
        <div className="rv-action-buttons">
          <button type="button" className="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="button primary">{busy && <span className="spinner" aria-hidden="true" />}
            {schedule ? "Save" : "Schedule"}</button>
        </div>
      </footer>
    </fieldset>
  </form>;
}

/** The dates of these values in words, each once: "1 Dec 2026 to 26 Dec 2026". */
export function datesText(prompts: Omit<Prompt, "optional" | "choices">[], values: Record<string, unknown>) {
  const dates = prompts.filter(prompt => isDateKind(prompt.kind)).map(prompt => describe([prompt], values)).filter(Boolean);
  const each = [...new Set(dates.flatMap(text => text.split(" – ")))];
  return each.length === 2 ? each.join(" to ") : each.join(", ");
}

/** A time as 7 : 00 AM. The browser's own time box shows 24 hours or AM and PM depending on the computer it runs on. */
function TimeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [hours, minutes] = value.split(":").map(Number);
  const two = (number: number) => String(number).padStart(2, "0");
  const change = (hour: number, minute: number, afternoon: boolean) => onChange(`${two(hour % 12 + (afternoon ? 12 : 0))}:${two(minute)}`);
  const steps = Array.from({ length: 12 }, (_, index) => index * 5);
  // A schedule saved with a time in between keeps it.
  if (!steps.includes(minutes)) steps.push(minutes);
  return <span className="sched-time" role="group" aria-label="Time">
    <select className="rv-input" aria-label="Hour" value={hours % 12 || 12}
      onChange={event => change(Number(event.target.value), minutes, hours >= 12)}>
      {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
    </select>
    <span aria-hidden="true">:</span>
    <select className="rv-input" aria-label="Minutes" value={minutes}
      onChange={event => change(hours, Number(event.target.value), hours >= 12)}>
      {steps.sort((a, b) => a - b).map(minute => <option key={minute} value={minute}>{two(minute)}</option>)}
    </select>
    <span className="rv-segmented" role="radiogroup" aria-label="AM or PM">
      {["AM", "PM"].map((half, index) => <label key={half} className="rv-segment">
        <input type="radio" name="sched-half" checked={hours >= 12 === Boolean(index)}
          onChange={() => change(hours, minutes, Boolean(index))} />
        <span>{half}</span></label>)}
    </span>
  </span>;
}

/** What will be waiting and when, so that nobody has to work out what "Yesterday" will mean. */
function NextOne({ prompts, values, at, time }: { prompts: Prompt[]; values: Values; at: Date; time: string }) {
  const dates = datesText(prompts, valuesOn(values, at));
  const early = datesUsed(values).has("today") && Number(time.slice(0, 2)) < 12;
  return <div className="sched-next">
    <p>Next: <strong>{at.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })} at {timeText(time)}</strong>
      {dates && <>, for {dates}</>}</p>
    {early && <p>At {timeText(time)} there is little of “Today” to show yet. “Yesterday” gives you the whole day.</p>}
  </div>;
}

function DateField({ prompt, id, value, errors, onChange }: {
  prompt: Prompt; id: string; value: string | Range; errors?: string[]; onChange: (value: string | Range) => void;
}) {
  const invalid = !!errors?.length;
  const range = typeof value === "object" ? value : undefined;
  return <div className={`rv-field${range ? " wide" : ""}`} role={range ? "group" : undefined} aria-labelledby={range ? `${id}-label` : undefined}>
    <FieldLabel prompt={prompt} htmlFor={range ? undefined : id} id={`${id}-label`} />
    {range ? <div className="rv-range">
      {(["start", "end"] as const).map(end => <div key={end} className="rv-range-end">
        <span className="rv-sublabel">{end === "start" ? "From" : "To"}</span>
        <DateChoice prompt={prompt} label={`${prompt.label}, ${end === "start" ? "from" : "to"}`} value={range[end]} invalid={invalid}
          time={end === "start" ? "00:00:00" : "23:59:59"} onChange={next => onChange({ ...range, [end]: next })} />
      </div>)}
    </div> : <DateChoice prompt={prompt} id={id} label={prompt.label} value={value as string} invalid={invalid} time="00:00:00" onChange={onChange} />}
    {invalid && <p className="rv-error">{errors.join(" ")}</p>}
  </div>;
}

/** One date: a moving one by name, or a fixed one from the calendar. A date with a time keeps its time either way. */
function DateChoice({ prompt, id, label, value, time, invalid, onChange }: {
  prompt: Prompt;
  /** Given when a label of its own points at it; otherwise `label` names it. */
  id?: string;
  label: string; value: string; time: string; invalid: boolean; onChange: (value: string) => void;
}) {
  const key = movingDates.find(date => value === `@${date.key}` || value.startsWith(`@${date.key}T`))?.key;
  const [fixed, setFixed] = useState(!key && (value !== "" || !prompt.optional));
  const timed = prompt.kind === "DateTime";
  const at = value.split("T")[1] ?? time;
  return <div className="sched-date">
    <select id={id} className="rv-input" aria-label={id ? undefined : label} aria-invalid={invalid || undefined} title={movingLabel(value)}
      value={key ?? (fixed ? "fixed" : "")}
      onChange={event => {
        const choice = event.target.value;
        setFixed(choice === "fixed");
        onChange(choice === "" || choice === "fixed" ? "" : withMoving(timed ? `T${at}` : "", choice as MovingKey));
      }}>
      {prompt.optional && <option value="">No date</option>}
      {movingDates.map(date => <option key={date.key} value={date.key}>{date.label}</option>)}
      <option value="fixed">Always the same date…</option>
    </select>
    {key && timed && <input className="rv-input" type="time" step={1} aria-label={`${label}, time`} value={at}
      onChange={event => { if (event.target.value) onChange(withMoving(`T${event.target.value}`, key)); }} />}
    {!key && fixed && <input className="rv-input" type={timed ? "datetime-local" : "date"} step={timed ? 1 : undefined}
      aria-label={`${label}, date`} aria-invalid={invalid || undefined} value={value} onChange={event => onChange(event.target.value)} />}
  </div>;
}
