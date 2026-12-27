import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { OverviewDay } from "../services/admin";

const height = 184, top = 14, bottom = 24, left = 34, right = 10;
const dayLabel = (date: string, style: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T12:00:00`).toLocaleDateString("en-IN", style);

/** Whole-number gridlines from 0 to just past the largest value: 0 5 10 15, never 0 3.75 7.5. */
export function gridSteps(largest: number) {
  const rough = Math.max(1, largest) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map(factor => factor * power).find(size => size >= rough)!);
  return Array.from({ length: Math.ceil(Math.max(1, largest) / step) + 1 }, (_, index) => index * step);
}

/** Follows the width its box is given, so the lines and labels keep their size on every screen. */
function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(520);
  useEffect(() => {
    if (!box.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width) setWidth(entry.contentRect.width); });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  return [box, width] as const;
}

/**
 * One number for each day: as bars when each day stands on its own (sign-ins), as a line when it carries on from the
 * day before (accounts). Pointing at a day, or the arrow keys, says what is behind it; the same numbers are in the
 * table beneath.
 */
export function DayChart({ kind, label, days, value, about }: {
  kind: "bars" | "line";
  /** What is counted, in lower case: "sign-ins". */
  label: string;
  days: OverviewDay[];
  value: (day: OverviewDay) => number;
  /** More about a day, for the tooltip and the table: [name, number]. */
  about: (day: OverviewDay) => [string, number][];
}) {
  const [box, width] = useWidth();
  const [at, setAt] = useState<number>();
  const hint = useId();
  const values = days.map(value);
  const steps = gridSteps(Math.max(...values));
  const slot = (width - left - right) / days.length;
  const x = (index: number) => left + slot * (index + 0.5);
  const y = (amount: number) => height - bottom - (amount / steps.at(-1)!) * (height - top - bottom);
  const bar = Math.min(24, Math.max(2, slot - 2));
  // Dates under the axis: every day of a week, otherwise a handful that don't touch.
  const every = Math.ceil(days.length / Math.min(days.length, Math.max(3, Math.floor((width - left) / 76))));
  const labelled = (index: number) => (days.length - 1 - index) % every === 0;
  const line = values.map((amount, index) => `${index ? "L" : "M"}${x(index)} ${y(amount)}`).join("");

  function point(event: PointerEvent) {
    const box = event.currentTarget.getBoundingClientRect();
    setAt(Math.min(days.length - 1, Math.max(0, Math.floor((event.clientX - box.left - left) / slot))));
  }
  function key(event: KeyboardEvent) {
    const next = ({ ArrowLeft: (at ?? days.length) - 1, ArrowRight: (at ?? -1) + 1, Home: 0, End: days.length - 1 } as
      Record<string, number>)[event.key];
    if (event.key === "Escape") setAt(undefined);
    if (next === undefined) return;
    event.preventDefault();
    setAt(Math.min(days.length - 1, Math.max(0, next)));
  }
  const day = at === undefined ? undefined : days[at];
  const fullDay = (date: string) => dayLabel(date, { weekday: "short", day: "numeric", month: "long" });

  return (
    <div className="day-chart">
      <div ref={box} className="day-chart-plot" role="group" tabIndex={0} aria-label={`Chart of ${label} for each day`}
        aria-describedby={hint} onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(undefined)}
        onKeyDown={key} onFocus={event => { if (event.currentTarget.matches(":focus-visible")) setAt(days.length - 1); }}
        onBlur={() => setAt(undefined)}>
        <span id={hint} className="sr-only">Use the left and right arrow keys to go from day to day.</span>
        <svg width={width} height={height} aria-hidden="true">
          {steps.map(step => (
            <g key={step}>
              <line className={step ? "grid" : "axis"} x1={left} x2={width - right} y1={y(step)} y2={y(step)} />
              <text x={left - 8} y={y(step)} dy="0.32em" textAnchor="end">{step.toLocaleString("en-IN")}</text>
            </g>
          ))}
          {days.map(({ date }, index) => labelled(index) && (
            <text key={date} x={x(index)} y={height - 7} textAnchor={index === days.length - 1 && days.length > 7 ? "end" : "middle"}>
              {dayLabel(date, days.length <= 7 ? { weekday: "short" } : { day: "numeric", month: "short" })}</text>
          ))}
          {kind === "bars" ? values.map((amount, index) => amount > 0 && (
            <path key={days[index].date} className={`bar${at === index ? " at" : ""}`} d={column(x(index) - bar / 2, y(amount), bar, y(0))} />
          )) : <>
            <path className="wash" d={`${line}L${x(days.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} />
            {at !== undefined && <line className="crosshair" x1={x(at)} x2={x(at)} y1={top} y2={y(0)} />}
            <path className="line" d={line} />
            <circle className="dot" cx={x(at ?? days.length - 1)} cy={y(values[at ?? days.length - 1])} r={4.5} />
          </>}
        </svg>
        {day && at !== undefined && (
          <div className="chart-tip" role="status" style={x(at) > width / 2 ? { right: width - x(at) + 12 } : { left: x(at) + 12 }}>
            <strong>{value(day).toLocaleString("en-IN")} <span>{label}</span></strong>
            {about(day).map(([name, amount]) => <span key={name}>{amount.toLocaleString("en-IN")} {name}</span>)}
            <small>{fullDay(day.date)}</small>
          </div>
        )}
      </div>
      <details className="chart-table">
        <summary>Show as a table</summary>
        <div tabIndex={0} role="group" aria-label={`Table of ${label} for each day`}>
          <table>
            <thead><tr><th scope="col">Day</th><th scope="col">{label.charAt(0).toUpperCase() + label.slice(1)}</th>
              {about(days[0]).map(([name]) => <th scope="col" key={name}>{name.charAt(0).toUpperCase() + name.slice(1)}</th>)}</tr></thead>
            <tbody>{[...days].reverse().map(row => (
              <tr key={row.date}><th scope="row">{fullDay(row.date)}</th><td>{value(row)}</td>
                {about(row).map(([name, amount]) => <td key={name}>{amount}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** A bar standing on the baseline, rounded at its free end only. */
function column(x: number, y: number, width: number, base: number) {
  const round = Math.min(4, width / 2, base - y);
  return `M${x} ${base}V${y + round}q0 ${-round} ${round} ${-round}h${width - 2 * round}q${round} 0 ${round} ${round}V${base}Z`;
}
