/**
 * Dev-only design preview (open /preview.html with `npm run dev:frontend`). Renders the real app
 * with a stand-in API and sample data so screens can be reviewed without the Hub database or the
 * Crystal runtime. Add ?role=user to see the app as a regular user. Not part of the production build.
 */
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "../App";
import type { Organization } from "../services/organization";
import type { Diagnostics } from "../services/diagnostics";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "../styles.css";
import type { Permission, RoleKey } from "../services/roles";

// ?role=user-manager, auditor or user shows the app as that role; ?restricted=1 as someone who can't run reports.
const viewer = (new URLSearchParams(window.location.search).get("role") ?? "administrator") as RoleKey;
const administrator = viewer === "administrator";
const permissions: Permission[] = ({ administrator: ["view", "people", "administer"], "user-manager": ["view", "people"], auditor: ["view"], user: [] } as
  Record<RoleKey, Permission[]>)[viewer];
const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString();

const reports = [
  { id: "inv", name: "SRPL-InvRefNEW-4x6", category: "Inventory labels", updatedAt: day(2) },
  { id: "outer", name: "SRPL-OuternEW-4x6", category: "Inventory labels", updatedAt: day(4) },
  { id: "rolls", name: "SRPL-RollsNew-4x6", category: "Inventory labels", updatedAt: day(6) },
  { id: "waste", name: "SRPL-WasteOutputBreakdown", category: "Inventory labels", updatedAt: day(9) },
  { id: "wasteNew", name: "SRPL-WasteOutputNew", category: "Inventory labels", updatedAt: day(11) },
  { id: "wip", name: "SRPL-WIPNew-4x6", category: "Inventory labels", updatedAt: day(12) },
  { id: "slitting", name: "WIP Stock Details For Slitting", category: "Inventory labels", updatedAt: day(14) },
  { id: "estimate", name: "Job Cost Estimate", category: "Estimation", updatedAt: day(3) },
  // A real-world name with no spaces, to review how long names wrap and truncate.
  { id: "inks", name: "Estimate_Detail__Inks_Job&EstCode_ByPlant_Summary", category: "Estimation", updatedAt: day(1) },
  { id: "pouch-qc", name: "Pouch Seal Strength", category: "Quality", updatedAt: day(5) },
];
// Reports whose database still needs a saved login in this preview.
const needsLogin = new Set(["outer", "slitting"]);
const saved = new Set<string>();
const prompts = [
  { name: "Barcode", label: "Barcode", kind: "String", optional: false, multiple: false, range: false, choices: [] },
  { name: "Plant", label: "Plant", kind: "String", optional: false, multiple: false, range: false, choices: ["P01", "P02", "P03"] },
];
const databases: Record<string, { id: string; label: string }> = {
  outer: { id: "plant", label: "PlantmanagerTest" },
  slitting: { id: "vision", label: "visionTest" },
};

// A data report with every kind of parameter, to review the report viewer's controls.
const estimatePrompts = [
  { name: "period", label: "Order date", kind: "Date", optional: false, multiple: false, range: true, choices: [] },
  { name: "plants", label: "Plants", kind: "String", optional: false, multiple: true, range: false,
    choices: ["P01 Chakan", "P02 Daman", "P03 Silvassa", "P04 Pune", "P05 Nashik", "P06 Vapi", "P07 Surat", "P08 Baroda", "P09 Indore", "P10 Nagpur"] },
  { name: "customers", label: "Customer codes", kind: "String", optional: true, multiple: true, range: false, choices: [] },
  { name: "grade", label: "Material grade", kind: "String", optional: true, multiple: false, range: false, choices: ["BOPP", "PET", "LDPE", "CPP"] },
  { name: "minQty", label: "Minimum quantity (kg)", kind: "Number", optional: true, multiple: false, range: false, choices: [] },
  { name: "closed", label: "Include closed jobs", kind: "Boolean", optional: true, multiple: false, range: false, choices: [] },
];

/** A one-page PDF and a small .xlsx, so the preview can show a finished run. */
function samplePdf() {
  // Three 4 x 6 in label pages, like the inventory label reports.
  const pages = [1, 2, 3];
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}]/Count ${pages.length}>>`,
  ];
  for (const page of pages) {
    const content = [
      "0.85 g 18 360 252 54 re f 0 g",
      "BT /F1 18 Tf 30 395 Td (SRPL INVENTORY) Tj ET",
      `BT /F1 11 Tf 30 330 Td (Barcode: 1100000079${70 + page}) Tj ET`,
      "BT /F1 11 Tf 30 310 Td (Plant: P02) Tj ET",
      `BT /F1 11 Tf 30 290 Td (Roll ${page} of 3   Weight: ${180 + page * 7}.5 kg) Tj ET`,
      ...Array.from({ length: 28 }, (_, i) => `${40 + i * 7.5} 120 ${i % 3 ? 2 : 4} 120 re f`),
    ].join("\n");
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 288 432]/Contents ${4 + (page - 1) * 2} 0 R/Resources<</Font<</F1 ${3 + pages.length * 2} 0 R>>>>>>`);
    objects.push(`<</Length ${content.length}>>stream\n${content}\nendstream`);
  }
  objects.push("<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>");
  const text = ["%PDF-1.4", ...objects.map((body, i) => `${i + 1} 0 obj${body}endobj`), "trailer<</Root 1 0 R>>", "%%EOF"].join("\n");
  return new Blob([text], { type: "application/pdf" });
}
function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ -1) >>> 0;
}
function sampleXlsx() {
  // Laid out as Crystal does: the title, the headings, the records, then totals under their own columns.
  const rows = [["Job value by customer 01-11-2026 to 18-11-2026"], ["Job no", "Customer", "Plant", "Order date", "Quantity (kg)", "Value"]];
  for (let index = 1; index <= 40; index++)
    rows.push([`J-${24000 + index}`, ["Asian Foods", "Brite Pack", "Coastal Dairy", "Delta Snacks"][index % 4],
      `P0${(index % 5) + 1}`, `2026-11-${String((index % 18) + 1).padStart(2, "0")}`, String(150 + index * 37), (index * 1234.5).toFixed(2)]);
  rows.push(["Grand Total", "", "", "", "36340", "1012290.00"]);
  const cell = (value: string, column: number, row: number) => {
    const ref = String.fromCharCode(65 + column) + (row + 1);
    return /^-?\d+(\.\d+)?$/.test(value) ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  };
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${
    rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => cell(value, c, r)).join("")}</row>`).join("")}</sheetData></worksheet>`;
  const files: [string, string][] = [["xl/worksheets/Sheet1.xml", sheet]];
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = encoder.encode(content), nameBytes = encoder.encode(name), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, nameBytes.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint32(16, crc, true); entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true); entry.setUint16(28, nameBytes.length, true); entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(entry.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const size = central.reduce((total, part) => total + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)],
    { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// Saved parameters, kept in memory. "Job value" has two to start with, one of them shared.
type PreviewSet = { id: string; name: string; values: Record<string, unknown>; shared: boolean; by: string | null; mine: boolean; canChange: boolean };
const savedSets = new Map<string, PreviewSet[]>([["estimate", [
  { id: "set-1", name: "Chakan, this month", values: { period: { start: "@month-start", end: "@today" }, plants: ["P01 Chakan"] },
    shared: false, by: null, mine: true, canChange: true },
  { id: "set-2", name: "All western plants, last month", values: { period: { start: "@last-month-start", end: "@last-month-end" },
    plants: ["P01 Chakan", "P02 Daman", "P03 Silvassa"], grade: "BOPP" }, shared: true, by: "Asha Patil", mine: false, canChange: administrator },
]]]);

// Scheduled reports, kept in memory: a new one is ready after a few seconds. ?schedules=none starts without any.
type PreviewRun = { id: string; at: string; status: string; reason: string | null; opened: boolean; values: Record<string, unknown> | null };
type PreviewSchedule = { id: string; reportId: string; frequency: string; day: number; time: string; nextRunAt: string;
  values: Record<string, unknown>; runs: PreviewRun[] };
const morning = (daysAgo: number) => { const at = new Date(); at.setDate(at.getDate() - daysAgo); at.setHours(7, 1, 0, 0); return at.toISOString(); };
const dayBefore = (at: string) => { const day = new Date(at); day.setDate(day.getDate() - 1); return day.toLocaleDateString("en-CA"); };
const madeRun = (id: string, daysAgo: number, values: (day: string) => Record<string, unknown>, opened = true): PreviewRun =>
  ({ id, at: morning(daysAgo), status: "ready", reason: null, opened, values: values(dayBefore(morning(daysAgo))) });
const planned = new Map<string, PreviewSchedule>(new URLSearchParams(window.location.search).get("schedules") === "none" ? [] : ([
  { id: "plan-1", reportId: "estimate", frequency: "daily", day: 0, time: "07:00", nextRunAt: morning(-1),
    values: { period: { start: "@yesterday", end: "@yesterday" }, plants: ["P01 Chakan"] },
    runs: [0, 1, 2, 3, 4].map(ago => madeRun(`run-1-${ago}`, ago, day => ({ period: { start: day, end: day }, plants: ["P01 Chakan"] }), ago > 0)) },
  { id: "plan-2", reportId: "wip", frequency: "monthly", day: 1, time: "06:30", nextRunAt: morning(-6), values: {},
    runs: [{ id: "run-2-0", at: morning(1), status: "failed", reason: "datasource-unavailable", opened: false, values: {} }, madeRun("run-2-1", 9, () => ({}))] },
] as PreviewSchedule[]).map(plan => [plan.id, plan]));
function makeOne(plan: PreviewSchedule) {
  const run: PreviewRun = { id: crypto.randomUUID(), at: new Date().toISOString(), status: "waiting", reason: null, opened: false, values: null };
  plan.runs = [run, ...plan.runs.filter(row => row.status !== "failed")];
  setTimeout(() => Object.assign(run, { status: "ready", at: new Date().toISOString(), values: {} }), 6000);
}
function previewSchedules(path: string, method: string, body: BodyInit | null | undefined) {
  if (path === "schedules/new") return Response.json({ count: [...planned.values()].filter(plan => plan.runs.some(run => run.status === "ready" && !run.opened)).length });
  if (path === "schedules" && method === "GET") return Response.json([...planned.values()].map(plan => {
    const report = reports.find(row => row.id === plan.reportId);
    return { ...plan, reportName: report?.name ?? null, category: report?.category ?? null, prompts: detail(plan.reportId).prompts };
  }));
  const file = path.match(/^schedules\/runs\/([^/]+)\/file$/);
  if (file) {
    planned.forEach(plan => { if (plan.runs.some(run => run.id === file[1])) plan.runs.forEach(run => { run.opened = true; }); });
    return new Response(samplePdf());
  }
  const [, id, action] = path.match(/^schedules(?:\/([^/]+))?(?:\/(run))?$/) ?? [];
  if (method === "DELETE") { planned.delete(id); return new Response(null, { status: 204 }); }
  if (action) { makeOne(planned.get(id)!); return new Response(null, { status: 204 }); }
  const before = planned.get(id);
  const plan: PreviewSchedule = { runs: [], ...before, ...JSON.parse(String(body)), id: id ?? crypto.randomUUID(), nextRunAt: morning(-1) };
  if (JSON.stringify(before?.values) !== JSON.stringify(plan.values)) makeOne(plan);
  planned.set(plan.id, plan);
  return Response.json({ id: plan.id });
}

function detail(id: string) {
  const report = reports.find(item => item.id === id)!;
  const pending = needsLogin.has(id) && !saved.has(databases[id].id);
  const connection = databases[id] ?? { id: "plant", label: "PlantmanagerTest" };
  return {
    id, name: report.name, version: "v1",
    prompts: pending ? [] : id === "estimate" ? estimatePrompts : prompts,
    setupRequired: pending,
    canConfigure: administrator,
    connections: administrator ? [{ ...connection, status: pending ? "needs-login" : "ready" }] : [],
    sets: pending ? [] : savedSets.get(id) ?? [], canShare: administrator,
  };
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, window.location.href).pathname.replace(/^.*\/api\//, "");
  const method = init?.method ?? "GET";
  await new Promise(resolve => setTimeout(resolve, 250));
  if (!url.includes("/api/")) return realFetch(input, init);
  if (path === "auth/csrf") return Response.json({ token: "preview" });
  if (path === "account/preferences") return new Response(null, { status: 204 });
  // Organization branding (the logo itself isn't served by the preview: the header shows a broken image).
  if (path === "admin/organization" && method === "PUT") {
    const name = String(JSON.parse(String(init?.body ?? "{}")).name ?? "").trim();
    branding = { ...branding, name: name || null };
    return Response.json(branding);
  }
  if (path === "admin/organization/logo") {
    branding = { ...branding, logo: method === "PUT" ? `organization/logo?v=${Date.now()}` : null };
    return Response.json(branding);
  }
  if (path === "account/password") {
    const body = JSON.parse(String(init?.body ?? "{}"));
    return body.currentPassword === "preview-password" ? new Response(null, { status: 204 })
      : Response.json({ errors: { currentPassword: ["Your current password is incorrect."] } }, { status: 400 });
  }
  // As on the server: administrators see every report, users only their department's (Printing here).
  if (path === "workspace") return Response.json({
    reports: administrator ? reports : reports.filter(report => held("dep-4").has(report.id)),
    favorites: ["inv"], activity: [
    { reportId: "inv", interactionId: "a", kind: "run-completed", at: day(1) },
    { reportId: "rolls", interactionId: "b", kind: "viewed", at: day(2) },
  ] });
  const view = path.match(/^reports\/([^/]+)\/view$/);
  if (view) return new Response(null, { status: 204 });
  const render = path.match(/^reports\/([^/]+)\/render$/);
  if (render) {
    // Add ?run=fail to the preview address to see a failed run.
    if (new URLSearchParams(window.location.search).get("run") === "fail")
      return Response.json({ code: "datasource-unavailable" }, { status: 502 });
    // ?run=slow takes 14 seconds, to watch the run's progress messages.
    await new Promise(resolve => setTimeout(resolve, new URLSearchParams(window.location.search).get("run") === "slow" ? 14000 : 1800));
    const format = JSON.parse(String(init?.body ?? "{}")).format;
    return new Response(format === "xlsx" ? sampleXlsx() : samplePdf());
  }
  const set = path.match(/^reports\/([^/]+)\/sets(?:\/([^/]+))?$/);
  if (set) {
    const others = (savedSets.get(set[1]) ?? []).filter(row => row.id !== set[2]);
    if (method === "DELETE") { savedSets.set(set[1], others); return new Response(null, { status: 204 }); }
    const saved = { by: null, mine: true, canChange: true, id: set[2] ?? crypto.randomUUID(), ...JSON.parse(String(init?.body)) };
    savedSets.set(set[1], [...others, saved]);
    return Response.json(saved);
  }
  if (path === "reports") return Response.json(reports.map(({ id, name, category }) => ({ id, name, category })));
  if (path.startsWith("schedules")) return previewSchedules(path, method, init?.body);
  const report = path.match(/^reports\/([^/]+)$/);
  if (report) return Response.json(detail(report[1]));
  const login = path.match(/^admin\/report-databases\/([^/]+)$/);
  if (login && method === "PUT") { saved.add(login[1]); return Response.json({ id: login[1], status: "saved" }); }
  if (path === "admin/report-folders") return Response.json([{ key: "labels", category: "Inventory labels" }]);
  if (path === "admin/report-databases") return Response.json([
    { id: "plant", label: "PlantmanagerTest", source: "PlantManager", database: "PlantmanagerTest", provider: "ODBC (RDO)",
      status: saved.has("plant") ? "saved" : "needs-login", login: saved.has("plant") ? "plant_reader" : undefined,
      reports: ["SRPL-InvRefNEW-4x6", "SRPL-OuternEW-4x6", "SRPL-RollsNew-4x6"] },
    { id: "vision", label: "visionTest", source: "visionTest", database: "visionTest", provider: "ODBC (RDO)",
      status: "needs-login", reports: ["WIP Stock Details For Slitting"] },
  ]);
  const adminAnswer = previewAdmin(path, new URL(url, window.location.href).searchParams);
  if (adminAnswer) return adminAnswer;
  const directory = previewPeople(path, method, init?.body);
  if (directory) return directory;
  return new Response(null, { status: 404 });
};

// People administration stand-in: a handful of departments and people, kept in memory.
const departments = ["Estimation", "Pouching & Bag Making", "Slitting & Rewinding", "Printing", "Lamination",
  "Quality Assurance", "Stores & Inventory", "Dispatch & Logistics"]
  .map((name, index) => ({ id: `dep-${index + 1}`, name, description: null as string | null }));
const account = { role: "user" as RoleKey, locked: false, suspendedUntil: null as string | null, suspendedReason: null as string | null,
  restricted: false, restrictedReason: null as string | null, createdAt: null as string | null, lastUsedAt: null as string | null };
const staff = [
  { ...account, id: "u1", fullName: "Admin User", userName: "admin@srpl.example", email: "admin@srpl.example", departmentId: "dep-4", active: true, administrator: true, role: "administrator" as RoleKey, lastUsedAt: new Date().toISOString(), invitationPending: false },
  { ...account, id: "u2", fullName: "Asha Patil", userName: "asha.patil", email: "asha.patil@srpl.example", departmentId: "dep-1", active: true, administrator: false, role: "user-manager" as RoleKey, lastUsedAt: new Date(Date.now() - 180_000).toISOString(), invitationPending: false },
  { ...account, id: "u3", fullName: "Ravi Kumar", userName: "ravi.kumar", email: "ravi.kumar@srpl.example", departmentId: "dep-1", active: true, administrator: false, invitationPending: true },
  { ...account, id: "u4", fullName: "Meena Iyer", userName: "meena.iyer", email: "meena.iyer@srpl.example", departmentId: "dep-2", active: false, administrator: false, invitationPending: false },
  { ...account, id: "u5", fullName: "Sunil Rao", userName: "sunil.rao", email: "sunil.rao@srpl.example", departmentId: "dep-5", active: true, administrator: false, locked: true, lastUsedAt: new Date(Date.now() - 1_300_000).toISOString(), invitationPending: false },
];
// Department collections: department id -> report ids.
const collections = new Map<string, Set<string>>([["dep-3", new Set(["rolls", "slitting"])], ["dep-1", new Set(["inv"])],
  ["dep-4", new Set(["inv", "wip"])]]);
const held = (id: string) => collections.get(id) ?? collections.set(id, new Set()).get(id)!;
function previewPeople(path: string, method: string, raw: BodyInit | null | undefined) {
  const body = typeof raw === "string" ? JSON.parse(raw) : {};
  if (path === "admin/diagnostics") return later(previewDiagnostics());
  if (path.startsWith("admin/diagnostics/databases/"))
    return later({ result: path.endsWith("plant") ? "accepted" : "credentials-rejected" });
  if (path === "admin/report-assignments") return Response.json({
    reports: reports.map(({ id, name, category }) => ({ id, name, category })),
    departments: departments.map(row => ({ id: row.id, name: row.name,
      users: staff.filter(user => user.departmentId === row.id).length, reportIds: [...held(row.id)] })),
  });
  if (path === "admin/report-assignments/move") {
    held(body.from).delete(body.reportId);
    held(body.to).add(body.reportId);
    return new Response(null, { status: 204 });
  }
  const assignment = path.match(/^admin\/departments\/([^/]+)\/reports\/([^/]+)$/);
  if (assignment) {
    if (method === "PUT") held(assignment[1]).add(decodeURIComponent(assignment[2]));
    else held(assignment[1]).delete(decodeURIComponent(assignment[2]));
    return new Response(null, { status: 204 });
  }
  const counted = () => departments.map(row => ({ ...row, users: staff.filter(user => user.departmentId === row.id).length,
    reports: held(row.id).size }));
  if (path === "admin/departments" && method === "GET") return Response.json(counted());
  if (path === "admin/departments" && method === "POST") {
    departments.push({ id: `dep-${Date.now()}`, name: body.name, description: null });
    return Response.json(counted().at(-1), { status: 201 });
  }
  const department = path.match(/^admin\/departments\/([^/]+)$/);
  if (department && method === "PUT") {
    Object.assign(departments.find(row => row.id === department[1])!, { name: body.name });
    return Response.json({});
  }
  if (department && method === "DELETE") {
    departments.splice(departments.findIndex(row => row.id === department[1]), 1);
    return new Response(null, { status: 204 });
  }
  const control = path.match(/^admin\/users\/([^/]+)\/(suspension|restriction|unlock)$/);
  if (control) {
    const row = staff.find(user => user.id === control[1])!;
    if (control[2] === "suspension") Object.assign(row, { suspendedUntil: body.until, suspendedReason: body.until && body.reason });
    else if (control[2] === "restriction") Object.assign(row, { restricted: body.restricted, restrictedReason: body.restricted ? body.reason : null });
    else row.locked = false;
    return Response.json(row);
  }
  if (path === "admin/users" && method === "GET") return Response.json(staff);
  if (path === "admin/users" && method === "POST") {
    if (staff.some(user => user.userName === body.userName))
      return Response.json({ errors: { userName: ["This username is already in use."] } }, { status: 400 });
    const user = { ...account, role: (body.role ?? "user") as RoleKey, id: `u${Date.now()}`, fullName: body.fullName, userName: body.userName, email: body.email,
      departmentId: body.departmentId, active: body.active !== false, administrator: false, invitationPending: body.access === "invite" };
    staff.push(user);
    return Response.json({ user, invitation: user.invitationPending ? { userId: user.id, token: "preview-token" } : null }, { status: 201 });
  }
  const status = path.match(/^admin\/users\/([^/]+)\/status$/);
  if (status) {
    const user = staff.find(row => row.id === status[1])!;
    if (user.administrator && !body.active)
      return Response.json({ detail: "You can't deactivate your own account." }, { status: 409 });
    user.active = body.active;
    return Response.json(user);
  }
  const invitation = path.match(/^admin\/users\/([^/]+)\/invitation$/);
  if (invitation) return Response.json({ userId: invitation[1], token: "preview-token" });
  const user = path.match(/^admin\/users\/([^/]+)$/);
  if (user && method === "PUT") {
    const row = staff.find(item => item.id === user[1])!;
    Object.assign(row, { fullName: body.fullName, userName: body.userName, email: body.email, departmentId: body.departmentId,
      role: body.role, administrator: body.role === "administrator" });
    return Response.json(row);
  }
  return null;
}

// Sessions and the audit log stand-in: add ?admin=empty or ?admin=error to see those states.
const adminState = new URLSearchParams(window.location.search).get("admin");
const minutes = (count: number) => new Date(Date.now() - count * 60_000).toISOString();
const sessionRow = (id: string, userId: string, signedIn: number, lastActive: number, browser: string, platform: string,
  device: string, ipAddress: string, ended?: { at: number; reason: string; by?: string }) => ({
  id, userId, status: ended ? ended.reason === "expired" ? "expired" : "ended" : lastActive >= 15 ? "idle" : "active",
  createdAt: minutes(signedIn), lastActiveAt: minutes(lastActive), expiresAt: minutes(signedIn - 480),
  endedAt: ended ? minutes(ended.at) : null as string | null, endReason: ended?.reason ?? null as string | null,
  endedBy: ended?.by ?? null as string | null, browser, platform, device, ipAddress, current: id === "s1",
});
const sessions = [
  sessionRow("s1", "u1", 95, 0, "Chrome 143", "Windows", "Computer", "192.168.10.24"),
  sessionRow("s2", "u1", 310, 48, "Safari 19", "iPhone", "Phone", "192.168.10.91"),
  sessionRow("s3", "u2", 42, 3, "Edge 143", "Windows", "Computer", "192.168.10.37"),
  sessionRow("s4", "u5", 200, 22, "Chrome 143", "Android", "Tablet", "192.168.10.60"),
  sessionRow("s5", "u2", 700, 520, "Chrome 143", "Windows", "Computer", "192.168.10.12", { at: 500, reason: "administrator", by: "Admin User" }),
  sessionRow("s6", "u4", 1300, 900, "Firefox 146", "Windows", "Computer", "192.168.10.15", { at: 820, reason: "expired" }),
];
const auditKinds: [string, string | null, string | null, string | null][] = [
  ["signed-in", "u1", null, "Chrome 143, Windows"], ["session-ended", "u1", "Asha Patil", "Chrome 143, Windows"],
  ["sign-in-failed", null, "Unknown account", null], ["user-deactivated", "u1", "Meena Iyer", null],
  ["report-moved", "u1", "Estimate_Detail__Inks_Job&EstCode_ByPlant_Summary", "Estimation → Pouching & Bag Making"],
  ["database-login-saved", "u1", "PlantmanagerTest", "Login: plant_reader"], ["signed-out", "u2", null, "Edge 143, Windows"],
  ["organization-updated", "u1", "Shree Rama Packaging", "Name: Shree Rama → Shree Rama Packaging"],
  ["user-suspended", "u1", "Ravi Kumar", "Until 2027-01-03 18:30 UTC; On leave"], ["alert-reviewed", "u1", "Sunil Rao", "account-locked"],
];
const auditGroup = (kind: string) => kind.startsWith("session") ? "sessions" : kind.startsWith("sign") ? "sign-in"
  : kind.startsWith("user") ? "people" : kind.startsWith("organization") ? "organization" : kind === "alert-reviewed" ? "security" : "reports";
const auditEvents = Array.from({ length: 120 }, (_, index) => {
  const [kind, actorId, targetName, detail] = auditKinds[index % auditKinds.length];
  return { id: 120 - index, at: minutes(index * 37 + 4), kind, actorId,
    actorName: staff.find(row => row.id === actorId)?.fullName ?? null, targetType: null, targetId: null, targetName, detail,
    ipAddress: "192.168.10.24" };
});
const alertRow = (id: number, kind: string, subject: string, subjectName: string, detail: string, last: number, count = 1) => ({
  id, kind, subject, subjectName, detail, firstAt: minutes(last * 3), lastAt: minutes(last), count,
  reviewedAt: null as string | null, reviewedByName: null as string | null });
const alertRows = [
  alertRow(6, "account-locked", "u5", "Sunil Rao", "Too many wrong passwords", 4),
  alertRow(5, "failures-from-address", "192.168.10.60", "192.168.10.60", "10 or more failed sign-ins within 15 minutes", 12, 3),
  alertRow(4, "administrator-new-place", "u1", "Admin User", "New device and address: Safari 19, iPhone, 192.168.10.91", 310),
  { ...alertRow(3, "reports-unavailable", "reports", "Reports", "The report catalog did not answer for 3 minutes", 2900),
    reviewedAt: minutes(2700) as string | null, reviewedByName: "Admin User" as string | null },
];
/** A made-up but steady history: quiet weekends, a slowly growing number of accounts. */
/** An answer that takes a moment, to review what is shown meanwhile. */
const later = (body: object) => new Promise<Response>(resolve => setTimeout(() => resolve(Response.json(body)), 800));
// ?diagnostics=faults or starting shows the page when something is wrong, or just after a restart.
let filesRead = 60;
function previewDiagnostics(): Diagnostics {
  const mode = new URLSearchParams(window.location.search).get("diagnostics"), GB = 2 ** 30;
  const wrong = mode === "faults", starting = mode === "starting" && (filesRead += 25) < 139;
  return {
    now: minutes(0),
    database: { state: wrong ? "attention" : "working", milliseconds: 12, missing: wrong ? ["ReportTitles"] : [] },
    reports: starting ? { state: "starting", count: 0, scannedAt: null, starting: { read: filesRead, total: 139 }, overdue: false, problemCount: 0, problems: [] }
      : { state: wrong ? "attention" : "working", count: wrong ? 136 : 139, scannedAt: minutes(1), starting: null, overdue: false, problemCount: wrong ? 3 : 0,
        problems: wrong ? [{ folder: "Inventory labels", file: "SRPL-RollsNew-4x6 (copy).rpt", reason: "in-use" },
          { folder: "Quality", file: "Pouch Seal Strength old.rpt", reason: "unreadable" }, { folder: "Dispatch", file: null, reason: "folder-missing" }] : [] },
    engine: { state: starting ? "starting" : wrong ? "failed" : "working", reason: wrong ? "timeout" : null, milliseconds: starting || wrong ? null : 1840 },
    logins: { state: starting ? "starting" : wrong ? "attention" : "working", databases: starting ? [] : [
      ...(wrong ? [{ id: "vision", label: "visionTest", status: "needs-login" as const, reports: 4 }] : []),
      { id: "plant", label: "PlantmanagerTest", status: "saved", reports: 120 }, { id: "stock", label: "StockLedger", status: "saved", reports: 14 },
      { id: "hr", label: "Attendance", status: "server", reports: 1 }] },
    runs: { state: wrong ? "attention" : "working", completed: 41, failed: wrong ? 3 : 0, failures: wrong ? [
      { name: "Estimate_Detail__Inks_Job&EstCode_ByPlant_Summary", reason: "timeout", count: 2, lastAt: minutes(30) },
      { name: null, reason: "datasource-signin-failed", count: 1, lastAt: minutes(80) }] : [] },
    schedules: { state: starting ? "starting" : wrong ? "attention" : "working", total: 6, late: wrong ? 1 : 0, stuck: 0, failed: 0, overdue: false,
      lastCheckedAt: starting ? null : minutes(0), failures: [] },
    server: { state: wrong ? "attention" : "working", version: "1.2.0", builtAt: minutes(5000), startedAt: minutes(starting ? 2 : 4200), runtime: ".NET 10.0.16",
      memoryBytes: 210 * 2 ** 20, disks: [{ name: "C:", freeBytes: (wrong ? 3.2 : 48) * GB, totalBytes: 100 * GB, state: wrong ? "attention" : "working" }] },
  };
}
function previewOverview(range: number) {
  const empty = adminState === "empty";
  const series = Array.from({ length: range }, (_, index) => {
    const date = new Date(); date.setDate(date.getDate() - (range - 1 - index));
    const weekend = date.getDay() === 0;
    const signIns = empty ? 0 : weekend ? index % 2 : 6 + (index * 7) % 9;
    return { date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
      signIns, people: Math.ceil(signIns * 0.7), failed: empty || index % 5 ? 0 : 2, total: empty ? 1 : 18 + Math.floor(index / Math.max(3, range / 6)) };
  });
  return {
    now: minutes(0), days: range, recordedSince: empty ? minutes(20) : minutes(range * 1440 * 0.6),
    people: empty ? { total: 1, active: 1, inactive: 0, added: 0, signedIn: 1, usingNow: 1, deactivated: 0, invited: 0, suspended: 0, restricted: 0 }
      : { total: 23, active: 17, inactive: 5, added: 5, signedIn: 4, usingNow: 2, deactivated: 1, invited: 1, suspended: 0, restricted: 0 },
    series, alerts: empty ? 0 : alertRows.filter(row => !row.reviewedAt).length,
    health: { checkedAt: minutes(0.5), startedAt: minutes(4200), version: "1.2.0", builtAt: minutes(5000), database: { ok: true, milliseconds: 11.6 },
      reports: { ok: true, count: 13, scannedAt: minutes(3), starting: null }, runs: empty ? { completed: 0, failed: 0 } : { completed: 41, failed: 2 } },
    events: empty ? [] : auditEvents.slice(0, 6),
  };
}
function previewSecurity(person: (row: typeof staff[number]) => object) {
  const empty = adminState === "empty";
  const { id, userId, createdAt, lastActiveAt, ipAddress, browser, platform, device } = sessions[1];
  const held = empty ? [] : staff;
  return {
    now: minutes(0), waiting: empty ? 0 : alertRows.filter(row => !row.reviewedAt).length,
    alerts: empty ? [] : alertRows.filter(row => !row.reviewedAt), reviewed: empty ? [] : alertRows.filter(row => row.reviewedAt),
    failures: empty ? { day: 0, week: 0, addresses: [], latest: [] } : { day: 14, week: 31,
      addresses: [{ address: "192.168.10.60", count: 22, lastAt: minutes(12) }, { address: "192.168.10.37", count: 6, lastAt: minutes(44) }],
      latest: Array.from({ length: 12 }, (_, index) => ({ id: 60 - index, at: minutes(4 + index * 130), userId: index % 3 ? "u5" : null,
        name: index % 3 ? "Sunil Rao" : "Unknown account", detail: "Wrong password, Chrome 143, Android", ipAddress: index % 4 ? "192.168.10.60" : "192.168.10.37" })) },
    people: staff.map(person),
    locked: held.filter(row => row.locked).map(row => ({ userId: row.id, until: minutes(-11) })),
    suspended: held.filter(row => row.suspendedUntil).map(row => ({ userId: row.id, until: row.suspendedUntil, reason: row.suspendedReason })),
    restricted: held.filter(row => row.restricted).map(row => ({ userId: row.id, reason: row.restrictedReason })),
    unusual: empty ? [] : [{ id, userId, createdAt, lastActiveAt, ipAddress, browser, platform, device, addresses: null, newPlace: "New device and address" }],
  };
}
function previewAdmin(path: string, query: URLSearchParams) {
  const history = path.match(/^admin\/users\/([^/]+)\/history$/);
  const review = path.match(/^admin\/alerts\/(\d+)\/review$/);
  if (!["admin/sessions", "admin/audit", "admin/overview", "admin/security", "admin/alerts"].includes(path) && !review && !history && !/\/end$/.test(path)) return null;
  if (adminState === "error") return Response.json({ detail: "The database isn't available." }, { status: 503 });
  const listed = adminState === "empty" ? [] : sessions;
  const person = (row: typeof staff[number]) => ({ ...row, department: departments.find(item => item.id === row.departmentId)?.name ?? null });
  if (path === "admin/overview") return Response.json(previewOverview(Number(query.get("days") ?? 30)));
  if (path === "admin/security") return Response.json(previewSecurity(person));
  if (path === "admin/alerts") {
    const waiting = adminState === "empty" ? [] : alertRows.filter(row => !row.reviewedAt);
    return Response.json({ waiting: waiting.length, alerts: waiting });
  }
  if (review) {
    const alert = alertRows.find(row => row.id === Number(review[1]))!;
    Object.assign(alert, { reviewedAt: minutes(0), reviewedByName: "Admin User" });
    return Response.json(alert);
  }
  if (path === "admin/sessions")
    return Response.json({ now: minutes(0), idleMinutes: 15, people: staff.map(person), sessions: listed });
  if (history) {
    const user = staff.find(row => row.id === history[1]);
    return user ? Response.json({ now: minutes(0), person: person(user), sessions: listed.filter(row => row.userId === user.id),
      failures: adminState === "empty" ? [] : [{ id: 1, at: minutes(44), detail: "Wrong password", ipAddress: "192.168.10.37" }] })
      : new Response(null, { status: 404 });
  }
  const one = path.match(/^admin\/sessions\/([^/]+)\/end$/), all = path.match(/^admin\/users\/([^/]+)\/sessions\/end$/);
  if (one || all) {
    const ending = sessions.filter(row => !row.endedAt && !row.current && (one ? row.id === one[1] : row.userId === all![1]));
    for (const row of ending) Object.assign(row, { status: "ended", endedAt: minutes(0), endReason: "administrator", endedBy: "Admin User" });
    return one ? new Response(null, { status: 204 }) : Response.json({ ended: ending.length });
  }
  const text = (query.get("search") ?? "").toLowerCase(), from = query.get("from"), before = Number(query.get("before") ?? Infinity);
  const matching = (adminState === "empty" ? [] : auditEvents).filter(row => (!query.get("group") || auditGroup(row.kind) === query.get("group"))
    && (!from || row.at >= from) && (!text || [row.actorName, row.targetName, row.detail].some(value => value?.toLowerCase().includes(text))));
  const page = matching.filter(row => row.id < before);
  return Response.json({ total: matching.length, more: page.length > 50, events: page.slice(0, 50) });
}

let branding: Organization = { name: "Shree Rama Packaging", logo: null };

function Preview() {
  const [organization, setOrganization] = React.useState(branding);
  return (
    <App session={{
      organization, onOrganizationChange: setOrganization,
      email: administrator ? "admin@srpl.example" : "operator@srpl.example",
      administrator, role: viewer, permissions, restricted: new URLSearchParams(window.location.search).has("restricted"), busy: false, error: "", signOut: () => undefined, onUnauthorized: () => undefined,
      fullName: administrator ? "Admin User" : "Asha Patil",
      department: administrator ? { id: "dep-6", name: "Quality Assurance" } : { id: "dep-4", name: "Printing" },
    }} />
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Preview />
  </React.StrictMode>,
);
