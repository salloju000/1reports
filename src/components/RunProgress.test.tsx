// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { isSlow, recordEvent, rememberRun, RunProgress, runView, usualSeconds, type RunSteps } from "./RunProgress";

afterEach(() => { cleanup(); localStorage.clear(); });

const start = 1_000_000;
/** The steps after the server's events, each arriving at the given browser time. */
const after = (...events: [Parameters<typeof recordEvent>[1], number][]) =>
  events.reduce<RunSteps>((steps, [event, at]) => recordEvent(steps, event, at), {});

it("marks a step finished only when the server reports it, with the server's own time for it", () => {
  const steps = after(
    [{ type: "step", step: "checked", elapsed: 40 }, start + 60],
    [{ type: "step", step: "opened", elapsed: 1240 }, start + 1300],
  );
  const view = runView(steps, start + 2000, start, "PLANTDB", 2);
  expect(view.steps.map(step => step.state)).toEqual(["done", "done", "current", "waiting", "waiting"]);
  expect(view.steps[0]).toMatchObject({ label: "Checking parameters", detail: "2 parameters", time: "0.0s" });
  expect(view.steps[1]).toMatchObject({ label: "Opening the report", detail: "template loaded", time: "1.2s" });
  // The current step counts from when the previous one reached the browser, and says what it is doing.
  expect(view.current).toMatchObject({ label: "Connecting to PLANTDB", detail: "signing in", time: "0.7s" });
  expect(view.steps[3]).toMatchObject({ detail: "", time: "" });
});

it("reports the page count and the file as it arrives, then the run as complete", () => {
  let steps = after(
    [{ type: "step", step: "checked", elapsed: 10 }, start + 20],
    [{ type: "step", step: "opened", elapsed: 900 }, start + 910],
    [{ type: "step", step: "connected", elapsed: 1300 }, start + 1310],
    [{ type: "step", step: "formatted", elapsed: 6300, pages: 12 }, start + 6310],
    [{ type: "receiving", elapsed: 6400, length: 400 * 1024, received: 100 * 1024 }, start + 6500],
  );
  let view = runView(steps, start + 6600, start, null, 1);
  expect(view.steps[3]).toMatchObject({ label: "Reading data and laying out pages", detail: "12 pages", time: "5.0s" });
  expect(view.current).toMatchObject({ label: "Sending the PDF", detail: "100 KB of 400 KB" });
  expect(view.complete).toBe(false);

  steps = recordEvent(steps, { type: "receiving", elapsed: 6400, length: 400 * 1024, received: 400 * 1024 }, start + 6800);
  view = runView(steps, start + 9000, start, null, 1);
  expect(view.complete).toBe(true);
  expect(view.current).toBeNull();
  expect(view.steps.every(step => step.state === "done")).toBe(true);
  // The sending time stops when the last byte arrived.
  expect(view.steps[4]).toMatchObject({ detail: "400 KB", time: "0.3s" });
});

it("ticks steps an older worker didn't report once a later one arrives, without inventing times or results", () => {
  const steps = after(
    [{ type: "step", step: "checked", elapsed: 10 }, start + 20],
    [{ type: "receiving", elapsed: 5000, length: 2048, received: 0 }, start + 5000],
  );
  const view = runView(steps, start + 5100, start, null, 0);
  expect(view.steps.slice(1, 4).map(step => [step.state, step.detail, step.time]))
    .toEqual([["done", "", ""], ["done", "", ""], ["done", "", ""]]);
  expect(view.steps[0].detail).toBe("no parameters");
});

it("ignores a step reported twice", () => {
  const once = after([{ type: "step", step: "opened", elapsed: 500 }, start + 500]);
  expect(recordEvent(once, { type: "step", step: "opened", elapsed: 900 }, start + 900)).toBe(once);
});

it("notes a slow run honestly, relative to how long this report usually takes", () => {
  expect(isSlow(15, 10)).toBe(false);
  expect(isSlow(21, 10)).toBe(true);
  expect(isSlow(30, 20)).toBe(false);
  expect(isSlow(40, 20)).toBe(true);
  expect(isSlow(19, null)).toBe(false);
});

it("remembers the last five run times and uses their median", () => {
  expect(usualSeconds("waste")).toBeNull();
  for (const seconds of [4, 40, 5, 6, 3, 7]) rememberRun("waste", seconds);
  expect(usualSeconds("waste")).toBe(6);
});

it("shows the steps, what is running and the time against the usual time", () => {
  rememberRun("inv", 9);
  const steps = after([{ type: "step", step: "checked", elapsed: 30 }, Date.now()]);
  render(<RunProgress reportId="inv" startedAt={Date.now()} steps={steps} parameters={2} database={null}
    context="Barcode 1100 · Plant P01" onCancel={() => undefined} />);
  // Only the current step is announced.
  expect(screen.getByRole("status")).toHaveTextContent("Opening the report");
  const list = screen.getByRole("list", { name: "Steps" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(5);
  expect(within(list).getByText("Checking parameters").closest("li")).toHaveClass("done");
  expect(within(list).getByText("2 parameters")).toBeVisible();
  expect(within(list).getByText("Opening the report").closest("li")).toHaveAttribute("aria-current", "step");
  expect(screen.getByText("Barcode 1100 · Plant P01")).toBeVisible();
  expect(screen.getByText(/usually about 9s/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
});

it("keeps the slim strip over an earlier result, naming the current step", () => {
  const steps = after(
    [{ type: "step", step: "checked", elapsed: 30 }, Date.now()],
    [{ type: "step", step: "opened", elapsed: 300 }, Date.now()],
    [{ type: "step", step: "connected", elapsed: 600 }, Date.now()],
  );
  render(<RunProgress reportId="inv" startedAt={Date.now()} steps={steps} parameters={0} database={null}
    context="" onCancel={() => undefined} compact />);
  expect(screen.getByRole("status")).toHaveTextContent("Reading data and laying out pages");
  expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
});
