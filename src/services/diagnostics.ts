import { ago, fullTime, longDate } from "./admin";
import { ApiError, readJson, sendJson } from "./api";

export type CheckState = "working" | "attention" | "failed" | "starting" | "unknown";
type Failures = { name: string | null; reason: string | null; count: number; lastAt: string }[];
export type LoginStatus = "saved" | "server" | "needs-login" | "unreadable" | "unconfigured";
export type ReportDatabase = { id: string; label: string; status: LoginStatus; reports: number };
/** What the server found, part by part (DiagnosticEndpoints): facts and codes, worded here. */
export type Diagnostics = {
  now: string;
  /** `missing`: the tables an update of the database still has to add or change. */
  database: { state: CheckState; milliseconds: number | null; missing: string[] };
  reports: {
    state: CheckState; count: number; scannedAt: string | null; starting: { read: number; total: number } | null; overdue: boolean;
    problemCount: number; problems: { folder: string | null; file: string | null; reason: string }[];
  };
  engine: { state: CheckState; reason: string | null; milliseconds: number | null };
  /** These three have only a state while the database can't be asked. */
  logins: { state: CheckState; databases?: ReportDatabase[] };
  runs: { state: CheckState; completed?: number; failed?: number; failures?: Failures };
  schedules: {
    state: CheckState; total?: number; late?: number; stuck?: number; failed?: number; overdue?: boolean;
    lastCheckedAt?: string | null; failures?: Failures;
  };
  server: {
    state: CheckState; version: string; builtAt: string | null; startedAt: string; runtime: string; memoryBytes: number;
    disks: { name: string; freeBytes: number; totalBytes: number; state: CheckState }[];
  };
};

/** One thing that is wrong, and what to do about it. */
export type Finding = { text: string; fix?: string };
/** A part of 1Reports as the page shows it, and as "Copy details" writes it. */
export type Check = {
  name: string; state: CheckState; facts: string; findings: Finding[];
  /** Work under way, from 0 to 1. A part that only waits for another has none. */
  progress?: number;
};

export const stateNames: Record<CheckState, string> = {
  working: "Working", attention: "Needs attention", failed: "Not working", starting: "Starting", unknown: "Not checked",
};
export const loginNames: Record<LoginStatus, string> = {
  saved: "Login saved", server: "Uses the server's own settings", "needs-login": "No login saved",
  unreadable: "The saved login can't be read", unconfigured: "Not set up",
};

const number = (value: number) => value.toLocaleString("en-IN");
export const count = (amount: number, one: string, many = `${one}s`) => `${number(amount)} ${amount === 1 ? one : many}`;
const times = (amount: number) => amount === 1 ? "once" : `${number(amount)} times`;
const took = (milliseconds: number) => milliseconds < 1000 ? `${Math.round(milliseconds)} ms` : `${(milliseconds / 1000).toFixed(1)} s`;
function size(bytes: number) {
  const gigabytes = bytes / 2 ** 30;
  if (gigabytes < 1) return `${Math.round(bytes / 2 ** 20)} MB`;
  return `${gigabytes < 10 ? Number(gigabytes.toFixed(1)) : Math.round(gigabytes)} GB`;
}
/** "12 minutes", "3 hours", "5 days": how long the server has been running. */
export function duration(from: string, to: string) {
  const minutes = Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000));
  if (minutes < 60) return count(minutes, "minute");
  return minutes < 48 * 60 ? count(Math.floor(minutes / 60), "hour") : `${Math.floor(minutes / 1440)} days`;
}

const engineMissing = "Check that the Crystal worker and the Crystal runtime are installed on the server, and that Crystal:WorkerPath points to the worker.";
const saveLogin = "Save a login that works in Settings, Report setup.";

const fileProblems: Record<string, Finding> = {
  "in-use": { text: "is open in another program or still being copied.", fix: "Close it; it is read again within a minute." },
  denied: { text: "can't be opened by 1Reports.", fix: "Give the app read permission on the file." },
  timeout: { text: "took too long to read.", fix: "Open it in Crystal Reports and save it again." },
  "worker-outdated": { text: "can't be read by the Crystal worker on the server.", fix: "Update the worker to the one that came with this version." },
};
const unreadable: Finding = {
  text: "couldn't be read.", fix: "Open it in Crystal Reports to see whether it is damaged, larger than 16 MB, or differs from its approved version.",
};
const folderProblems: Record<string, Finding> = {
  "folder-missing": { text: "the folder doesn't exist on the server.", fix: "Create it, or correct its path in the server's report settings." },
  "folder-denied": { text: "the folder can't be opened by 1Reports.", fix: "Give the app read permission on it." },
};
const folderInvalid: Finding = { text: "the folder can't be read.", fix: "Check its path and roles in the server's report settings." };

function reportProblem({ folder, file, reason }: Diagnostics["reports"]["problems"][number]): Finding {
  if (file) {
    const { text, fix } = fileProblems[reason] ?? unreadable;
    return { text: `${file}${folder ? ` (${folder})` : ""} ${text}`, fix };
  }
  if (folder) {
    const { text, fix } = folderProblems[reason] ?? folderInvalid;
    return { text: `${folder}: ${text}`, fix };
  }
  return reason === "duplicates"
    ? { text: "Some reports share the same identifier and are left out.", fix: "Check Crystal:ReportIds in the server's report settings." }
    : { text: "The Crystal worker isn't on the server, so no report can be read.", fix: engineMissing };
}

/** Why a run failed (RunFailure's codes, and the scheduler's own), after "Daily production failed 2 times: ". */
const runProblems: Record<string, Finding> = {
  timeout: { text: "it took too long", fix: "Run it for a shorter period, or check whether its database is busy." },
  "datasource-unavailable": { text: "its database could not be reached", fix: "Check the database server, and that the ODBC data source exists on this server." },
  "datasource-signin-failed": { text: "its saved database login was refused", fix: saveLogin },
  "datasource-needs-setup": { text: "its database has no login yet", fix: saveLogin },
  "no-access": { text: "the person it is for can't open the report any more" },
  "account-restricted": { text: "the person it is for has been stopped from running reports" },
  "report-missing": { text: "the report wasn't available when it was due" },
  "parameters-changed": { text: "the report's parameters have changed", fix: "The person it is for has to fill them in again under Scheduled." },
};
const runFailed: Finding = { text: "the report engine couldn't make it", fix: "Run it once yourself; if it fails too, open the file in Crystal Reports." };
const failures = (rows: Failures = []) => rows.map(row => {
  const { text, fix } = runProblems[row.reason ?? ""] ?? runFailed;
  return { text: `${row.name ?? "A report that was removed"} failed ${times(row.count)}: ${text}.`, fix };
});

const engineProblems: Record<string, Finding> = {
  "worker-missing": { text: "The Crystal worker isn't on the server or can't be started, so no report can be made.", fix: engineMissing },
  "worker-outdated": { text: "The Crystal worker is older than 1Reports.", fix: "Update the worker to the one that came with this version." },
  timeout: { text: "The Crystal worker took too long to read a report.", fix: "Check whether the server is busy, then run the checks again." },
};
const engineFailed: Finding = {
  text: "The Crystal worker started but couldn't read a report.", fix: "Check that the Crystal runtime is installed on the server; the server's log has the details.",
};

/** What was found, in words: a line of facts for each part, then what is wrong with it. */
export function describe(found: Diagnostics): Check[] {
  const { now, database, reports, engine, logins, runs, schedules, server } = found;
  const joined = (...facts: (string | false | null | undefined)[]) => {
    const text = facts.filter(Boolean).join(", ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  const noDatabase = "The 1Reports database has to answer first";
  const unusable = logins.databases?.filter(row => row.status !== "saved" && row.status !== "server") ?? [];
  const when = (value: string) => ago(value, now).toLowerCase();
  return [
    {
      name: "1Reports database", state: database.state,
      facts: joined(database.milliseconds !== null && `answers in ${took(database.milliseconds)}`),
      findings: [
        database.state === "failed" && { text: "The database that holds the accounts and settings isn't answering.", fix: "Check that SQL Server is running and that this server can reach it." },
        database.missing.length > 0 && { text: `It is missing an update: ${database.missing.join(", ")}.`, fix: "Run the database scripts that came with this version, then run the checks again." },
        database.state === "attention" && !database.missing.length && { text: "It is slow to answer.", fix: "Check whether the database server is busy, or its network connection." },
      ].filter(item => !!item),
    },
    {
      name: "Reports", state: reports.state,
      progress: reports.state === "starting" ? (reports.starting?.total ? reports.starting.read / reports.starting.total : 0) : undefined,
      facts: reports.starting ? `${number(reports.starting.read)} of ${number(reports.starting.total)} report files read`
        : joined(count(reports.count, "report"), reports.scannedAt && `folders read ${when(reports.scannedAt)}`),
      findings: [
        reports.state === "starting" && { text: "Every report file is read once after a restart, which can take a few minutes. Reports can be opened when that is done." },
        reports.overdue && { text: "The report folders haven't been read for a while, so new and changed reports don't appear.", fix: "Restart 1Reports in IIS." },
        ...reports.problems.map(reportProblem),
        reports.problemCount > reports.problems.length && { text: `And ${number(reports.problemCount - reports.problems.length)} more.` },
        reports.state === "failed" && !reports.problems.length && { text: "No report folder could be read.", fix: "Check Crystal:Roots in the server's report settings." },
      ].filter(item => !!item),
    },
    {
      name: "Report engine", state: engine.state,
      facts: engine.milliseconds !== null ? `Read a report in ${took(engine.milliseconds)}`
        : engine.state === "starting" ? "Checked when the reports have been read"
        : engine.state === "unknown" ? "There is no report to try it with" : "",
      findings: engine.state === "failed" ? [engineProblems[engine.reason ?? ""] ?? engineFailed] : [],
    },
    {
      name: "Report databases", state: logins.state,
      facts: !logins.databases ? noDatabase : logins.state === "starting" ? "Known when the reports have been read"
        : joined(count(logins.databases.length, "database"), unusable.length ? `${unusable.length} without a usable login` : logins.databases.length > 0 && "each has a login"),
      findings: unusable.map(row => ({ text: `${row.label}: ${loginNames[row.status].toLowerCase()}. ${count(row.reports, "report")} can't run.`,
        fix: row.status === "unconfigured" ? "Check Crystal:Connections in the server's report settings." : saveLogin })),
    },
    {
      name: "Report runs", state: runs.state,
      facts: runs.completed === undefined ? noDatabase : joined(`${number(runs.completed)} completed`, runs.failed ? `${number(runs.failed)} failed` : "none failed", "in the last 24 hours").replace(/, in the/, " in the"),
      findings: failures(runs.failures),
    },
    {
      name: "Scheduled reports", state: schedules.state,
      facts: schedules.total === undefined ? noDatabase : joined(count(schedules.total, "schedule"), schedules.lastCheckedAt && `last checked ${when(schedules.lastCheckedAt)}`),
      findings: [
        schedules.state === "starting" && { text: "Scheduled reports are made once the reports have been read." },
        schedules.overdue && { text: "The scheduler has stopped looking for reports to make.", fix: "Restart 1Reports in IIS." },
        !!schedules.late && schedules.state !== "starting" && { text: `${number(schedules.late)} ${schedules.late === 1 ? "is" : "are"} more than 10 minutes late.`, fix: "They are made one at a time; a slow report holds up the others." },
        !!schedules.stuck && { text: `${number(schedules.stuck)} started but never finished.`, fix: "They are tried again by themselves. If they stay, restart 1Reports in IIS." },
        ...failures(schedules.failures),
      ].filter(item => !!item),
    },
    {
      name: "Server", state: server.state,
      facts: joined(`version ${server.version}${server.builtAt ? ` of ${longDate(server.builtAt)}` : ""}`, server.runtime, `running for ${duration(server.startedAt, now)}`,
        `using ${size(server.memoryBytes)} of memory`, ...server.disks.map(disk => `${disk.name} ${size(disk.freeBytes)} free of ${size(disk.totalBytes)}`)),
      findings: server.disks.filter(disk => disk.state !== "working").map(disk => ({
        text: `Drive ${disk.name} has only ${size(disk.freeBytes)} free.`, fix: "Free some space: every report run needs room for temporary files." })),
    },
  ];
}

/** "Everything is working", "Starting up", or how many parts are not. */
export function summary(checks: Check[]) {
  const having = (state: CheckState) => checks.filter(check => check.state === state).length;
  const failed = having("failed"), attention = having("attention"), unknown = having("unknown");
  const words = [failed && `${failed} not working`, attention && `${attention} ${attention === 1 ? "needs" : "need"} attention`].filter(Boolean);
  if (words.length) return words.join(", ");
  return having("starting") ? "Starting up" : unknown ? `${unknown} not checked` : "Everything is working";
}

/** The page as plain text, to send to whoever looks after the server. It holds no login, password or address. */
export function asText(found: Diagnostics, tests: Record<string, string>) {
  const lines = [`1Reports diagnostics, ${fullTime(found.now)}`, ""];
  for (const { name, state, facts, findings } of describe(found)) {
    lines.push(`${name}: ${stateNames[state]}${facts ? `. ${facts}` : ""}`);
    for (const { text, fix } of findings) lines.push(`  - ${text}${fix ? ` ${fix}` : ""}`);
  }
  if (found.logins.databases?.length) {
    lines.push("", "Report database logins");
    for (const row of found.logins.databases) lines.push(`  - ${row.label}: ${loginNames[row.status]}${tests[row.id] ? `. ${tests[row.id]}` : ""}`);
  }
  return lines.join("\n");
}

const testResults: Record<string, string> = {
  accepted: "The database accepted the login.",
  "credentials-rejected": `The database did not accept the login. ${saveLogin}`,
  "credentials-throttled": "Too many logins were refused. Wait a few minutes before trying again.",
  timeout: "The database took too long to respond.",
  "datasource-unavailable": "The database could not be reached. Check that its ODBC data source exists on the server.",
  busy: "Reports are being made just now. Try again in a moment.",
};

/** `faulty`: the login or its database is at fault, rather than the test not having run. */
export type LoginTest = { accepted: boolean; faulty: boolean; text: string };

export const diagnostics = {
  read: () => readJson<Diagnostics>("admin/diagnostics"),
  /** Signs in to one report database with its saved login, and says how that went. */
  async test(id: string): Promise<LoginTest> {
    try {
      // The report engine may take a minute to give up on a database that doesn't answer.
      const { result } = await sendJson<{ result: string }>(`admin/diagnostics/databases/${encodeURIComponent(id)}`, "POST", undefined, 75_000);
      return { accepted: result === "accepted", faulty: !["accepted", "busy", "credentials-throttled"].includes(result), text: testResults[result] ?? testResults["datasource-unavailable"] };
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      return { accepted: false, faulty: false, text: status === 429 ? "Too many tests in a row. Wait a minute and try again."
        : status === 404 ? "There is no saved login to test any more. Run the checks again." : "The test could not be run. Try again." };
    }
  },
};
