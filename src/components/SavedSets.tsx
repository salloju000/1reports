import { useState, type FormEvent } from "react";
import { Play, Trash2, Users } from "lucide-react";
import { ConfirmDialog, Field, Modal } from "./Dialog";
import { FormError } from "../services/api";
import { movingDates, movingLabel, removeSet, saveSet, suggestMoving, withMoving, type MovingKey, type SavedSet } from "../services/savedSets";
import { isDateKind, type Range } from "./ReportParameters";

/** What this file needs to know of a report's parameter. */
export type Prompt = { name: string; label: string; kind: string; multiple: boolean; range: boolean };

const maxName = 60;

function dateText(value: string) {
  const parsed = new Date(value.includes("T") ? value : `${value}T00:00`);
  return Number.isNaN(parsed.getTime()) ? value
    : parsed.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** Saved parameters in a line, as they were saved: "50 · First day of this month – Today". */
export function describe(prompts: Prompt[], values: Record<string, unknown>) {
  const show = (kind: string, value: unknown): string => {
    if (typeof value === "string") return isDateKind(kind) ? movingLabel(value) ?? dateText(value) : value;
    if (Array.isArray(value)) return value.length > 2 ? `${value.length} selected` : value.map(item => show(kind, item)).join(", ");
    if (value && typeof value === "object" && "start" in value) {
      const [start, end] = [show(kind, (value as Range).start), show(kind, (value as Range).end)];
      return start === end ? start : `${start} – ${end}`;
    }
    return "";
  };
  return prompts.map(prompt => show(prompt.kind, values[prompt.name])).filter(Boolean).join(" · ");
}

/** The sets saved for a report, above its parameters: one click fills them in and runs it. */
export function SavedSetList({ prompts, sets, onUse, onRemove }: {
  prompts: Prompt[]; sets: SavedSet[]; onUse: (set: SavedSet) => void; onRemove: (set: SavedSet) => void;
}) {
  if (!sets.length) return null;
  return <section className="rv-sets" aria-label="Saved parameters">
    <h3>Saved parameters</h3>
    <ul>
      {sets.map(set => <li key={set.id}>
        <button type="button" className="rv-set" aria-label={`Run with ${set.name}`} onClick={() => onUse(set)}>
          <Play size={13} aria-hidden="true" />
          <span>
            <strong>{set.name}</strong>
            <small title={describe(prompts, set.values)}>{describe(prompts, set.values) || "No values"}</small>
          </span>
          {set.shared && <span className="rv-set-shared" title={set.by ? `Shared by ${set.by}` : "Shared by you"}>
            <Users size={13} aria-hidden="true" /> <span>Shared</span></span>}
        </button>
        {set.canChange && <button type="button" className="icon-button" aria-label={`Remove ${set.name}`}
          onClick={() => onRemove(set)}><Trash2 size={14} /></button>}
      </li>)}
    </ul>
  </section>;
}

export function RemoveSetDialog({ reportId, set, onRemoved, onClose }: {
  reportId: string; set: SavedSet; onRemoved: () => void; onClose: () => void;
}) {
  return <ConfirmDialog title="Remove saved parameters" confirm="Remove" onConfirm={() => removeSet(reportId, set.id)}
    onDone={onRemoved} onClose={onClose}>
    <p><strong>{set.name}</strong> will be removed{set.shared ? " for everyone who can open this report" : ""}. The report itself stays.</p>
  </ConfirmDialog>;
}

/** One date that can move: a date parameter, or one end of a date range. */
type DateChoice = { key: string; name: string; end?: keyof Range; label: string; value: string };

function dateChoices(prompts: Prompt[], values: Record<string, unknown>): DateChoice[] {
  return prompts.filter(prompt => isDateKind(prompt.kind) && !prompt.multiple).flatMap(prompt => {
    const value = values[prompt.name];
    if (typeof value === "string") return [{ key: prompt.name, name: prompt.name, label: prompt.label, value }];
    if (!value || typeof value !== "object") return [];
    return (["start", "end"] as const).map(end => ({ key: `${prompt.name} ${end}`, name: prompt.name, end,
      label: `${prompt.label}, ${end === "start" ? "from" : "to"}`, value: (value as Range)[end] }));
  });
}

/** Names the parameters just entered, and asks which of their dates should move. */
export function SaveSetDialog({ reportId, prompts, values, sets, canShare, onSaved, onClose }: {
  reportId: string; prompts: Prompt[];
  /** The parameters as a run would submit them. */
  values: Record<string, unknown>;
  sets: SavedSet[]; canShare: boolean; onSaved: (set: SavedSet) => void; onClose: () => void;
}) {
  const [dates] = useState(() => dateChoices(prompts, values));
  const [name, setName] = useState("");
  const [moving, setMoving] = useState<Record<string, MovingKey | "">>(() =>
    Object.fromEntries(dates.map(date => [date.key, suggestMoving(date.value) ?? ""])));
  const [share, setShare] = useState<boolean>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const wanted = name.trim().replace(/\s+/g, " ").toLowerCase();
  const existing = sets.find(set => set.mine && set.canChange && set.name.toLowerCase() === wanted);
  const shared = share ?? existing?.shared ?? false;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!wanted) { setErrors({ name: "Enter a name." }); return; }
    const saved: Record<string, unknown> = { ...values };
    for (const date of dates) {
      const key = moving[date.key];
      if (!key) continue;
      const marker = withMoving(date.value, key);
      saved[date.name] = date.end ? { ...saved[date.name] as Range, [date.end]: marker } : marker;
    }
    setBusy(true);
    setErrors({});
    setFailure("");
    try {
      onSaved(await saveSet(reportId, { name: name.trim(), values: saved, shared }, existing?.id));
      onClose();
    } catch (error) {
      if (error instanceof FormError && error.fields.name) setErrors({ name: error.fields.name });
      else setFailure(error instanceof FormError ? error.fields.values ?? error.message
        : "The parameters could not be saved. Check your connection and try again.");
      setBusy(false);
    }
  }

  return <Modal title="Save parameters" onClose={() => { if (!busy) onClose(); }}>
    <form className="people-form" noValidate onSubmit={event => void submit(event)}>
      <fieldset disabled={busy}>
        <Field label="Name" error={errors.name} hint={existing ? "Replaces the parameters you saved under this name."
          : "For example: Printing, this month"}>
          <input value={name} maxLength={maxName} autoComplete="off" aria-invalid={!!errors.name || undefined}
            onChange={event => { setName(event.target.value); setErrors({}); }} />
        </Field>
        {dates.length > 0 && <div className="rv-set-dates" role="group" aria-label="Dates">
          <p>A date can stay the same, or move with the day you run the report.</p>
          {dates.map(date => <Field key={date.key} label={date.label}>
            <select value={moving[date.key]} onChange={event => {
              const key = event.target.value as MovingKey | "";
              setMoving(previous => ({ ...previous, [date.key]: key }));
            }}>
              <option value="">Always {dateText(date.value)}</option>
              {movingDates.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
            </select>
          </Field>)}
        </div>}
        {canShare && <label className="choice">
          <input type="checkbox" checked={shared} onChange={event => setShare(event.target.checked)} />
          <span><strong>Share these parameters</strong><small>Everyone who can open this report can use them.</small></span>
        </label>}
        {failure && <p className="error-banner" role="alert">{failure}</p>}
      </fieldset>
      <footer className="people-dialog-foot">
        <button type="button" className="button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="button primary" disabled={busy}>
          {busy && <span className="spinner" aria-hidden="true" />}{existing ? "Replace" : "Save"}</button>
      </footer>
    </form>
  </Modal>;
}
