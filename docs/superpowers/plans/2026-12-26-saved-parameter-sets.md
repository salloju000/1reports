# Saved Parameter Sets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Name a report's parameters, with dates that move, and run them with one click; record how long runs take.

**Architecture:** Sets are rows holding the submitted values as JSON, with a marker in place of a moving date. They
arrive with the report's details. The browser turns markers into dates when a set is used, so the run request is unchanged.

**Tech Stack:** ASP.NET Core .NET 10 minimal APIs, EF Core SQL Server, React 19, Vitest, xUnit. No new packages.

**Spec:** docs/superpowers/specs/2026-12-26-saved-sets-schedules-usage-design.md

## Global Constraints

- Markers: `@today`, `@yesterday`, `@7-days-ago`, `@month-start`, `@month-end`, `@last-month-start`, `@last-month-end`;
  for a DateTime parameter followed by `T` and the time (`@yesterdayT06:00:00`).
- Name 1–60 characters; at most 50 sets per person per report; stored values at most 32 KB.
- Changes need the CSRF token. A report the person can't open answers 404. No commits or deployment without the user's word.
- The new database columns are nullable, so the live version keeps working after the script has run.

## Review Focus

- Another person's private set is requested by id: 404, whoever asks, administrators included.
- "First day of this month" to "yesterday", used on the 1st: saving is allowed any day; using it then says the start must come first.
- The report's parameters changed after saving: unknown names are dropped, missing ones are highlighted, nothing runs.
- Months of different lengths: last month's last day from 31 March is 28 or 29 February.
- An older server that sends no sets: the form works as before, with no saving offered.

## Tasks

### Task 1: Database
**Files:** `server/HubIdentityDb.cs`, `server/Migrations/*_SavedParameterSets.cs`, `scripts/create-saved-parameters.sql`, `publish/HubIdentity.sql`
**Produces:** `HubSavedSet { Guid Id; string UserId; string ReportId; string Name; string Values; bool Shared; DateTimeOffset UpdatedAt }`
in `db.SavedSets`, unique on (UserId, ReportId, Name); `HubReportEvent.Milliseconds int?`, `HubReportEvent.Reason string?` (40).

- [ ] Add the model, the migration, the script (SELECT, INSERT, UPDATE, DELETE on `SavedSets`) and regenerate the full script.

### Task 2: Server
**Files:** create `server/SavedSets.cs`; modify `server/CrystalReports.cs`, `server/WorkspaceEndpoints.cs`, `server/HubAudit.cs`, `server/Program.cs`; test `server.tests/SavedSetTests.cs`, `server.tests/SqlTranslationTests.cs`
**Produces:** report details gain `sets: [{ id, name, values, shared, by, mine, canChange }]` and `canShare`;
`POST /api/reports/{id}/sets`, `PUT` and `DELETE /api/reports/{id}/sets/{setId}` with `{ name, values, shared }`;
`CrystalCatalog.ValidateValues(prompts, values, moving = false)`; `WorkspaceEndpoints.RecordAsync(…, int? milliseconds, string? reason)`.

- [ ] Tests first: save, list, replace and remove; private to its owner; shared by an administrator only, seen only by people
  with the report; moving dates accepted when saving and refused in a run; bad names, values and limits refused; audit entries.
- [ ] Implement, then run `dotnet test server.tests/1Reports.Tests.csproj`.

### Task 3: Dates that move
**Files:** create `src/services/savedSets.ts`, `src/services/savedSets.test.ts`
**Produces:** `movingDates`, `suggestMoving(value, now)`, `withMoving(value, key)`, `resolveMoving(value, now)`, `movingLabel(value)`, and `saveSet`, `removeSet`.

- [ ] Tests first, including month ends, leap years, times of day, and a value that is not a marker. Then implement.

### Task 4: Report page
**Files:** create `src/components/SavedSets.tsx`, `src/pages/SavedSets.test.tsx`; modify `src/pages/CrystalReports.tsx`, `src/components/Dialog.tsx`, `src/services/admin.ts`, `src/styles.css`, `src/preview/main.tsx`

- [ ] Tests first: one click runs with today's dates; saving suggests moving dates and sends markers; replacing by name;
  removing asks first; a set that no longer fits highlights what is missing and doesn't run; no sets from the server, no feature.
- [ ] Implement; check at 375, 768 and 1360 px in the preview, by keyboard too.

### Task 5: Finish
- [ ] All front-end and server tests, type check and build; README; release folder.
