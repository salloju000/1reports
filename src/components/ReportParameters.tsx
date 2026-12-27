import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CalendarDays, Check, ChevronDown, Plus, Search, X } from "lucide-react";

/* The parameters of a report as a form: one field for each, and what was entered as the server expects it. */

export type Prompt = {
  name: string; label: string; kind: string; optional: boolean;
  multiple: boolean; range: boolean; choices: string[];
};
export type Range = { start: string; end: string };
/** What a parameter holds while it is being filled in. */
export type Value = string | string[] | Range | Range[];
export type Values = Record<string, Value>;

const isChoice = (prompt: Prompt) => prompt.choices.length > 0;
export const isDateKind = (kind: string) => kind === "Date" || kind === "DateTime";

export function emptyValue(prompt: Prompt): Value {
  if (prompt.range) return prompt.multiple ? [{ start: "", end: "" }] : { start: "", end: "" };
  return prompt.multiple ? [] : "";
}

function inputType(kind: string) {
  return ({ Number: "number", Currency: "number", Date: "date", DateTime: "datetime-local", Time: "time" } as
    Record<string, string>)[kind] ?? "text";
}

function inputStep(kind: string) {
  return ["Number", "Currency"].includes(kind) ? "any" : ["Time", "DateTime"].includes(kind) ? 1 : undefined;
}

function comparable(kind: string, value: string) {
  if (kind === "Number" || kind === "Currency") return Number(value);
  return value;
}

/** Turns what was entered into the values the server expects, with a message for every problem. */
export function collect(prompts: Prompt[], values: Values) {
  const submitted: Record<string, unknown> = Object.create(null);
  const errors: Record<string, string[]> = Object.create(null);
  for (const prompt of prompts) {
    const value = values[prompt.name];
    const ranges = prompt.range ? (prompt.multiple ? value as Range[] : [value as Range]) : [];
    if (prompt.range) {
      const complete: Range[] = [];
      for (const range of ranges) {
        if (!range.start && !range.end) continue;
        if (!range.start || !range.end) { errors[prompt.name] = ["Enter both range endpoints."]; break; }
        if (comparable(prompt.kind, range.start) > comparable(prompt.kind, range.end)) {
          errors[prompt.name] = ["The start must come before the end."]; break;
        }
        complete.push({ start: range.start, end: range.end });
      }
      if (errors[prompt.name]) continue;
      if (complete.length) submitted[prompt.name] = prompt.multiple ? complete : complete[0];
      else if (!prompt.optional) errors[prompt.name] = ["Enter a start and an end."];
      continue;
    }
    const items = (prompt.multiple ? value as string[] : [value as string]).map(item => item.trim()).filter(Boolean);
    if (["Number", "Currency"].includes(prompt.kind) && items.some(item => !Number.isFinite(Number(item)))) {
      errors[prompt.name] = ["Enter a number."]; continue;
    }
    if (items.length) submitted[prompt.name] = prompt.multiple ? items : items[0];
    else if (!prompt.optional) errors[prompt.name] = [isChoice(prompt) || prompt.kind === "Boolean"
      ? (prompt.multiple ? "Choose at least one value." : "Choose a value.")
      : prompt.multiple ? "Add at least one value." : "Enter a value."];
  }
  return { submitted, errors };
}

export function FieldLabel({ prompt, htmlFor, id }: { prompt: Prompt; htmlFor?: string; id?: string }) {
  const Tag = htmlFor ? "label" : "span";
  // The "*" and "Optional" markers are drawn by CSS, so the label text stays the parameter's name.
  return <Tag className={`rv-label ${prompt.optional ? "optional" : "required"}`} htmlFor={htmlFor} id={id}>
    {prompt.label}
  </Tag>;
}

function hint(prompt: Prompt) {
  if (prompt.range && isDateKind(prompt.kind)) return "Pick a date range or use a shortcut.";
  if (prompt.multiple && !isChoice(prompt) && !prompt.range) return "Type a value and press Enter to add it.";
  if (prompt.multiple && isChoice(prompt)) return "Tick one or more, or type a value to add it.";
  return "";
}

/** Shortcuts for date ranges, in local time. */
function datePresets(kind: string): { label: string; range: () => Range }[] {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const format = (date: Date, end: boolean) => kind === "DateTime" ? `${day(date)}T${end ? "23:59:59" : "00:00:00"}` : day(date);
  const span = (start: Date, end: Date): Range => ({ start: format(start, false), end: format(end, true) });
  const today = () => new Date();
  return [
    { label: "Today", range: () => span(today(), today()) },
    { label: "Yesterday", range: () => { const date = today(); date.setDate(date.getDate() - 1); return span(date, date); } },
    { label: "Last 7 days", range: () => { const start = today(); start.setDate(start.getDate() - 6); return span(start, today()); } },
    { label: "This month", range: () => { const now = today(); return span(new Date(now.getFullYear(), now.getMonth(), 1), now); } },
    { label: "Last month", range: () => { const now = today();
      return span(new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 0)); } },
  ];
}

type ControlProps = {
  prompt: Prompt; id: string; value: Value; onChange: (value: Value) => void; invalid: boolean; describedBy?: string;
};

function ScalarInput({ prompt, id, value, onChange, invalid, describedBy, label }: ControlProps & { label?: string }) {
  const validation = { "aria-invalid": invalid || undefined, "aria-describedby": describedBy,
    "aria-required": !prompt.optional || undefined };
  if (isChoice(prompt))
    return <ComboInput prompt={prompt} id={id} value={value as string} onChange={onChange} label={label} validation={validation} />;
  const numeric = ["Number", "Currency"].includes(prompt.kind);
  return <input id={id} className="rv-input" value={value as string} aria-label={label}
    type={inputType(prompt.kind)} step={inputStep(prompt.kind)} inputMode={numeric ? "decimal" : undefined}
    maxLength={2048} autoComplete="off" spellCheck={false}
    onChange={event => onChange(event.target.value)} {...validation} />;
}

/** A text field with the parameter's list of values as suggestions: pick one, or type any other value. */
function ComboInput({ prompt, id, value, onChange, label, validation }: {
  prompt: Prompt; id: string; value: string; onChange: (value: Value) => void; label?: string;
  validation: Record<string, unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const term = value.trim().toLowerCase();
  const options = !term || prompt.choices.includes(value) ? prompt.choices
    : prompt.choices.filter(choice => choice.toLowerCase().includes(term));
  const listId = `${id}-list`;
  const showing = open && options.length > 0;
  // The list floats over everything (it is not clipped by a scrolling dialog), below the field or above
  // it when there is no room. Scrolling or resizing closes it rather than leaving it behind.
  const [place, setPlace] = useState<CSSProperties>();
  useEffect(() => {
    if (!showing || !input.current) return;
    const box = input.current.getBoundingClientRect();
    const height = Math.min(220, options.length * 34 + 10);
    const below = window.innerHeight - box.bottom - 8 >= height || box.top < height + 8;
    setPlace({ position: "fixed", left: box.left, width: box.width,
      ...(below ? { top: box.bottom + 4 } : { bottom: window.innerHeight - box.top + 4 }) });
    const close = (event: Event) => { if (!(event.target instanceof Node && listRef.current?.contains(event.target))) setOpen(false); };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); };
  }, [showing, options.length]);
  const listRef = useRef<HTMLUListElement>(null);
  const pick = (choice: string) => { onChange(choice); setOpen(false); setActive(-1); };
  return <div className="rv-combo">
    <input ref={input} id={id} className="rv-input" role="combobox" aria-label={label} aria-autocomplete="list"
      aria-expanded={showing} aria-controls={listId} aria-activedescendant={showing && active >= 0 ? `${listId}-${active}` : undefined}
      value={value} placeholder="Select or type a value" autoComplete="off" spellCheck={false} maxLength={2048}
      inputMode={["Number", "Currency"].includes(prompt.kind) ? "decimal" : undefined}
      onChange={event => { onChange(event.target.value); setOpen(true); setActive(-1); }}
      onClick={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive(current => (current + step + options.length) % Math.max(options.length, 1));
        } else if (event.key === "Enter" && showing && active >= 0) {
          event.preventDefault();
          pick(options[active]);
        } else if (event.key === "Escape" && showing) {
          // Close the list, not the dialog around it.
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }} {...validation} />
    <button type="button" className="rv-combo-toggle" tabIndex={-1} aria-label={`Show ${prompt.label} values`}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { setOpen(current => !current); input.current?.focus(); }}><ChevronDown size={15} /></button>
    {showing && <ul ref={listRef} id={listId} role="listbox" className="rv-combo-list" style={place}
      aria-label={`${prompt.label} values`}>
      {options.map((choice, index) => <li key={choice} id={`${listId}-${index}`} role="option" aria-selected={choice === value}
        className={index === active ? "active" : undefined}
        onMouseDown={event => { event.preventDefault(); pick(choice); }}>
        <span>{choice}</span>{choice === value && <Check size={14} aria-hidden="true" />}
      </li>)}
    </ul>}
  </div>;
}

function BooleanInput({ prompt, id, value, onChange, invalid, describedBy }: ControlProps) {
  return <div className="rv-segmented" role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedBy}
    aria-invalid={invalid || undefined}>
    {[["true", "Yes"], ["false", "No"]].map(([choice, text]) => <label key={choice} className="rv-segment">
      <input type="radio" name={id} value={choice} checked={value === choice} onChange={() => onChange(choice)} />
      <span>{text}</span>
    </label>)}
    {prompt.optional && value !== "" && <button type="button" className="rv-link" onClick={() => onChange("")}>Clear</button>}
  </div>;
}

function ChoiceList({ prompt, id, value, onChange, invalid, describedBy }: ControlProps) {
  const selected = value as string[];
  const [filter, setFilter] = useState("");
  const typed = filter.trim();
  const term = typed.toLowerCase();
  // Values someone typed in that are not in the report's list are shown, ticked, first.
  const all = [...selected.filter(item => !prompt.choices.includes(item)), ...prompt.choices];
  const shown = all.filter(choice => choice.toLowerCase().includes(term));
  const canAdd = typed !== "" && !all.some(choice => choice.toLowerCase() === term) && selected.length < 100;
  const toggle = (choice: string) => onChange(selected.includes(choice)
    ? selected.filter(item => item !== choice) : [...selected, choice]);
  const add = () => { if (canAdd) { onChange([...selected, typed]); setFilter(""); } };
  return <div className={`rv-choice-list${invalid ? " invalid" : ""}`}>
    <div className="rv-choice-search">
      <Search size={14} aria-hidden="true" />
      <input type="search" placeholder="Search or add a value" aria-label={`Search or add ${prompt.label}`} value={filter}
        onChange={event => setFilter(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
      {canAdd && <button type="button" className="rv-link" onClick={add}><Plus size={13} /> Add “{typed}”</button>}
    </div>
    <div className="rv-choice-options" role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy}>
      {shown.map(choice => <label key={choice} className="rv-check">
        <input type="checkbox" checked={selected.includes(choice)} onChange={() => toggle(choice)} />
        <span>{choice}</span>
      </label>)}
      {!shown.length && <p className="rv-muted">{canAdd ? "Not in the list. Press Enter to add it." : "No values match."}</p>}
    </div>
    <div className="rv-choice-footer">
      <span>{selected.length} selected</span>
      <span>
        <button type="button" className="rv-link" onClick={() => onChange([...new Set([...selected, ...shown])])}>Select all</button>
        <button type="button" className="rv-link" disabled={!selected.length} onClick={() => onChange([])}>Clear</button>
      </span>
    </div>
  </div>;
}

function TagInput({ prompt, id, value, onChange, invalid, describedBy }: ControlProps) {
  const items = value as string[];
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = draft.split(/[,\n]/).map(item => item.trim()).filter(item => item && !items.includes(item));
    if (next.length) onChange([...items, ...next].slice(0, 100));
    setDraft("");
  };
  return <div className={`rv-tags${invalid ? " invalid" : ""}`}>
    {items.map(item => <span key={item} className="rv-tag">{item}
      <button type="button" aria-label={`Remove ${item}`} onClick={() => onChange(items.filter(other => other !== item))}>
        <X size={12} /></button></span>)}
    <input id={id} className="rv-tag-input" value={draft} type={inputType(prompt.kind) === "number" ? "text" : inputType(prompt.kind)}
      inputMode={["Number", "Currency"].includes(prompt.kind) ? "decimal" : undefined}
      placeholder={items.length ? "Add another" : "Type and press Enter"} aria-invalid={invalid || undefined}
      aria-describedby={describedBy} autoComplete="off"
      onChange={event => setDraft(event.target.value)} onBlur={add}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === ",") { event.preventDefault(); add(); }
        else if (event.key === "Backspace" && !draft && items.length) onChange(items.slice(0, -1));
      }} />
  </div>;
}

function RangeInput({ prompt, id, value, onChange, invalid, describedBy }: ControlProps) {
  const ranges = prompt.multiple ? value as Range[] : [value as Range];
  const update = (index: number, next: Range) => {
    const all = ranges.map((range, position) => position === index ? next : range);
    onChange(prompt.multiple ? all : all[0]);
  };
  const scalar = { ...prompt, range: false, multiple: false };
  return <div className="rv-ranges">
    {ranges.map((range, index) => <div key={index} className="rv-range">
      <div className="rv-range-end">
        <label htmlFor={`${id}-${index}-start`} className="rv-sublabel">From</label>
        <ScalarInput prompt={scalar} id={`${id}-${index}-start`} value={range.start} invalid={invalid} describedBy={describedBy}
          onChange={start => update(index, { ...range, start: start as string })} />
      </div>
      <span className="rv-range-dash" aria-hidden="true">–</span>
      <div className="rv-range-end">
        <label htmlFor={`${id}-${index}-end`} className="rv-sublabel">To</label>
        <ScalarInput prompt={scalar} id={`${id}-${index}-end`} value={range.end} invalid={invalid} describedBy={describedBy}
          onChange={end => update(index, { ...range, end: end as string })} />
      </div>
      {prompt.multiple && ranges.length > 1 && <button type="button" className="icon-button rv-remove"
        aria-label="Remove this range" onClick={() => onChange(ranges.filter((_, position) => position !== index))}>
        <X size={14} /></button>}
    </div>)}
    {isDateKind(prompt.kind) && !prompt.multiple && <div className="rv-presets" aria-label={`${prompt.label} shortcuts`}>
      <CalendarDays size={14} aria-hidden="true" />
      {datePresets(prompt.kind).map(preset => <button type="button" key={preset.label} className="rv-chip"
        onClick={() => onChange(preset.range())}>{preset.label}</button>)}
    </div>}
    {prompt.multiple && ranges.length < 100 && <button type="button" className="rv-link rv-add"
      onClick={() => onChange([...ranges, { start: "", end: "" }])}><Plus size={14} /> Add range</button>}
  </div>;
}

export function ParameterField({ prompt, index, value, onChange, errors, idPrefix = "rv-param" }: {
  /** Told apart when two forms show the same report's parameters. */
  idPrefix?: string;
  prompt: Prompt; index: number; value: Value; onChange: (value: Value) => void; errors?: string[];
}) {
  const id = `${idPrefix}-${index}`;
  const errorId = errors?.length ? `${id}-error` : undefined;
  const hintText = hint(prompt);
  const hintId = hintText ? `${id}-hint` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;
  const props: ControlProps = { prompt, id, value, onChange, invalid: !!errorId, describedBy };
  const wide = prompt.range || (prompt.multiple && (isChoice(prompt) || !prompt.range));
  const labelled = !prompt.range && !(prompt.multiple && isChoice(prompt)) && !(prompt.kind === "Boolean" && !isChoice(prompt));
  let control: ReactNode;
  if (prompt.range) control = <RangeInput {...props} />;
  else if (prompt.multiple && isChoice(prompt)) control = <ChoiceList {...props} />;
  else if (prompt.multiple) control = <TagInput {...props} />;
  else if (prompt.kind === "Boolean" && !isChoice(prompt)) control = <BooleanInput {...props} />;
  else control = <ScalarInput {...props} />;
  return <div className={`rv-field${wide ? " wide" : ""}`} role={labelled ? undefined : "group"}
    aria-labelledby={labelled ? undefined : `${id}-label`}>
    <FieldLabel prompt={prompt} htmlFor={labelled ? id : undefined} id={`${id}-label`} />
    {control}
    {hintId && <p id={hintId} className="rv-hint">{hintText}</p>}
    {errorId && <p id={errorId} className="rv-error">{errors!.join(" ")}</p>}
  </div>;
}

/** A saved value for the form if it still has the shape this parameter expects, else an empty one. */
export function fitting(prompt: Prompt, value: unknown): Value {
  const empty = emptyValue(prompt);
  const isRange = (item: unknown): item is Range => !!item && typeof item === "object" && !Array.isArray(item)
    && typeof (item as Range).start === "string" && typeof (item as Range).end === "string";
  const fits = Array.isArray(empty)
    ? Array.isArray(value) && value.every(item => prompt.range ? isRange(item) : typeof item === "string")
    : prompt.range ? isRange(value) : typeof value === "string";
  return fits ? value as Value : empty;
}
