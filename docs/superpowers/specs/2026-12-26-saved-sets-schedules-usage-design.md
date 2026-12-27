# Saved parameter sets, scheduled reports and report usage

Approved in conversation on 26 December 2026. Three releases, in this order; each is deployed only on a separate go-ahead.

## Why

People retype the same parameters every day, and managers wait for someone to run a report for them. Administrators
can't tell which reports are worth keeping or fixing.

## Approaches considered

- **Where a report goes:** wait inside 1Reports (chosen), or email from the start. Email needs a mail server and puts
  report data where access can't be taken back. It can be added to schedules later.
- **How dates move:** a marker stored in place of the date (chosen), or a separate "period" for the whole set. A
  marker per date also fits reports that ask for From Date and To Date separately, as the BFL reports do.
- **Order:** saved sets first, because a schedule runs a saved set.

## Release 1: saved parameter sets, and run times

- In the parameters form, **Save these parameters** names the current values. A set with the person's own existing name
  replaces it.
- Each single date (or each end of a date range) is either fixed or moves: today, yesterday, 7 days ago, first or last
  day of this month, first or last day of last month. "7 days ago" is there for weekly reports. A date entered with a
  time keeps its time. The dialog suggests a moving date when the entered one matches, and the person decides.
- Saved sets show above the fields. One click fills the form and runs the report.
- Sets are private. An Administrator may share one with everyone who can open that report. Only an Administrator can
  change or remove a shared set, and sharing is in the audit log.
- If the report's parameters have changed since, values that no longer fit are left empty and the form says what is missing.
- Runs start recording how long they took and, when they fail, why. Release 3 shows it.

**Not included:** renaming a set in place (save under a new name instead), sharing with one person.

## Release 2: schedules

Asked for as "a screen in the sidebar, simple, so that users can use it easily". So one screen, **Scheduled**, for everyone:

- **Add a report** asks three things in one dialog: which report, its parameters, and when (every day, week or month, at a time). Nobody has to save a set first: the schedule keeps its own values.
- A date is a choice in words, "Yesterday" to begin with. A fixed date is still possible.
- One row for each scheduled report: when it runs, and a button that opens the newest PDF. Older ones, up to 30 days, are under the row.
- The first PDF is made at once, so a mistake in the parameters shows today and not tomorrow morning.
- The sidebar shows how many reports are ready and not opened yet.
- A run's results have **Schedule**, which opens the same dialog filled in.

How it behaves:

- Times and moving dates follow the time zone of the browser that saved the schedule, not the server's.
- "First day of this month" up to "Yesterday", on the 1st, means the whole month before. It would otherwise start after it ends.
- "The last day of the month" is day 31, brought back to the length of the month.
- A run missed because the app was stopped is made when it starts again: only the latest one, with the dates of the day it was due.
- Scheduled runs go one at a time, so at least one of the two report slots is always free for people.
- A run that fails is tried once more after 5 minutes. After that the row says why.
- Access, suspension and restriction are checked at every run and every time a PDF is opened.
- PDFs are kept in the Hub database, in a table of their own.
- IIS stops an idle app after 20 minutes. For runs at night it must keep the app running: check, and ask before changing it.

**Not included:** sending one schedule to several people, email, Excel, pausing (remove it instead).

## Release 3: report usage

- For the administration roles: most used, never opened, slowest and most often failing, over 30 or 90 days.
- Scheduled runs are counted apart from people's own.

## Must not happen

- A set, schedule or PDF reaching someone who can't open the report.
- A set quietly running with an old date the person thought would move.
