import { expect, it } from "vitest";
import { movingDates, resolveMoving, suggestMoving, withMoving } from "./savedSets";

const on = (day: string) => new Date(`${day}T09:30:00`);

it("turns each marker into its date on the day it is used", () => {
  const all = (day: string) => movingDates.map(date => resolveMoving(`@${date.key}`, on(day)));
  expect(all("2026-12-26")).toEqual(["2026-12-26", "2026-12-25", "2026-12-19", "2026-12-01", "2026-12-31", "2026-11-01", "2026-11-30"]);
  // Over a new year, and from a 31st into a shorter month.
  expect(all("2027-01-01")).toEqual(["2027-01-01", "2026-12-31", "2026-12-25", "2027-01-01", "2027-01-31", "2026-12-01", "2026-12-31"]);
  expect(all("2027-03-31").slice(3)).toEqual(["2027-03-01", "2027-03-31", "2027-02-01", "2027-02-28"]);
  expect(resolveMoving("@last-month-end", on("2028-03-31"))).toBe("2028-02-29");
});

it("keeps the time of a date that has one", () => {
  expect(withMoving("2026-12-25T06:00:00", "yesterday")).toBe("@yesterdayT06:00:00");
  expect(resolveMoving("@yesterdayT06:00:00", on("2027-01-01"))).toBe("2026-12-31T06:00:00");
  expect(withMoving("2026-12-25", "yesterday")).toBe("@yesterday");
});

it("leaves everything that isn't a marker alone", () => {
  for (const value of ["2026-12-25", "50", "", "@tomorrow", "someone@today", "@"]) expect(resolveMoving(value, on("2026-12-26"))).toBe(value);
});

it("suggests the moving date an entered one matches", () => {
  expect(suggestMoving("2026-12-25", on("2026-12-26"))).toBe("yesterday");
  expect(suggestMoving("2026-12-01T06:00", on("2026-12-26"))).toBe("month-start");
  expect(suggestMoving("2026-11-30", on("2026-12-26"))).toBe("last-month-end");
  expect(suggestMoving("2026-12-10", on("2026-12-26"))).toBeUndefined();
});
