import { expect, it } from "vitest";
import { nextTime, timingText, valuesOn } from "./schedules";

const at = (text: string) => new Date(text);

it("says when a schedule runs in plain words", () => {
  expect(timingText({ frequency: "daily", day: 0, time: "07:00" })).toBe("Every day at 7:00 am");
  expect(timingText({ frequency: "weekly", day: 0, time: "00:05" })).toBe("Every Sunday at 12:05 am");
  expect(timingText({ frequency: "monthly", day: 31, time: "18:30" })).toBe("On the last day of every month at 6:30 pm");
  expect(["1", "2", "3", "4", "11", "12", "13", "21", "22", "23"].map(day =>
    timingText({ frequency: "monthly", day: Number(day), time: "12:00" }).split(" ")[2]))
    .toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd"]);
});

// The same cases as the server's (ScheduleTests.cs): the dialog promises what the server then does.
it.each([
  ["daily", 0, "07:00", "2026-12-26T06:59", "2026-12-26T07:00"],
  ["daily", 0, "07:00", "2026-12-26T07:00", "2026-12-27T07:00"],
  ["weekly", 1, "00:00", "2026-12-26T12:00", "2026-12-28T00:00"],
  ["monthly", 31, "18:00", "2027-01-31T19:00", "2027-02-28T18:00"],
  ["monthly", 1, "07:00", "2026-12-26T12:00", "2027-01-01T07:00"],
] as const)("works out the next time: %s %i %s after %s", (frequency, day, time, after, expected) => {
  expect(nextTime({ frequency, day, time }, at(after))).toEqual(at(expected));
});

it.each([
  ["@month-start", "@yesterday", "2026-12-26", "2026-12-01", "2026-12-25"],
  ["@month-start", "@yesterday", "2027-01-01", "2026-12-01", "2026-12-31"],
  ["@month-start", "@today", "2027-01-01", "2027-01-01", "2027-01-01"],
  ["@last-month-start", "@last-month-end", "2027-03-01", "2027-02-01", "2027-02-28"],
  ["@7-days-ago", "@month-end", "2027-01-03", "2026-12-27", "2027-01-31"],
  ["2026-04-01", "@yesterday", "2026-12-26", "2026-04-01", "2026-12-25"],
])("works out the dates of a report: %s to %s on %s", (from, to, day, start, end) => {
  expect(valuesOn({ From: from, To: to, Period: { start: `${from}T06:00`, end: `${to}T06:00` }, Codes: ["1"] }, at(`${day}T07:00`)))
    .toEqual({ From: start, To: end, Period: { start: `${start}T06:00`, end: `${end}T06:00` }, Codes: ["1"] });
});
