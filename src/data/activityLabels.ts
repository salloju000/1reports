import type { Activity } from "../types";
export const eventLabels: Record<Activity["kind"], string> = {
  viewed: "Report viewed",
  "favorite-added": "Added to favorites",
  "favorite-removed": "Removed from favorites",
  "demo-started": "Demo execution started",
  "demo-completed": "Demo execution completed",
  "run-completed": "Report generated",
  "run-failed": "Report generation failed",
};
/** The same events in a word or two, where the report is named beside them (the Activity page). */
export const shortEventLabels: Record<Activity["kind"], string> = {
  viewed: "Viewed",
  "run-completed": "Generated",
  "run-failed": "Failed",
  "favorite-added": "Added to favorites",
  "favorite-removed": "Removed from favorites",
  "demo-started": "Demo started",
  "demo-completed": "Demo completed",
};
