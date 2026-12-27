// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { App, type SessionControls } from "../App";

const departments = [
  { id: "printing", name: "Printing", description: null },
  { id: "qa", name: "Quality Assurance", description: null },
  { id: "dispatch", name: "Dispatch & Logistics", description: null },
];
type Row = {
  id: string; fullName: string; userName: string; email: string; departmentId: string | null;
  active: boolean; administrator: boolean; invitationPending: boolean;
  role: string; locked?: boolean; suspendedUntil?: string | null; suspendedReason?: string | null; restricted?: boolean; lastUsedAt?: string | null;
};
let staff: Row[];
let requests: { path: string; method: string; body: unknown }[];

const session = (administrator = true, more: Partial<SessionControls> = {}): SessionControls => ({
  ...more, email: "admin@plant.example", administrator, busy: false, error: "",
  signOut: () => undefined, onUnauthorized: () => undefined,
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

beforeEach(() => {
  staff = [
    { id: "admin", fullName: "Admin User", userName: "admin@plant.example", email: "admin@plant.example",
      departmentId: "qa", active: true, administrator: true, role: "administrator", invitationPending: false },
    { id: "asha", fullName: "Asha Patil", userName: "asha.patil", email: "asha@plant.example",
      departmentId: "printing", active: true, administrator: false, role: "user", invitationPending: false },
    { id: "meena", fullName: "Meena Iyer", userName: "meena.iyer", email: "meena@plant.example",
      departmentId: "printing", active: false, administrator: false, role: "user", invitationPending: false },
    { id: "old", fullName: "", userName: "legacy@plant.example", email: "legacy@plant.example",
      departmentId: null, active: true, administrator: false, role: "user", invitationPending: false },
  ];
  requests = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const path = url.replace(/^.*\/api\//, "");
    const method = options?.method ?? "GET";
    const body = options?.body ? JSON.parse(String(options.body)) : undefined;
    if (method !== "GET") requests.push({ path, method, body });
    if (path === "auth/csrf") return Response.json({ token: "token" });
    if (path === "workspace") return Response.json({ reports: [], favorites: [], activity: [] });
    if (path === "admin/departments") return Response.json(departments.map(row => ({
      ...row, users: staff.filter(user => user.departmentId === row.id).length })));
    if (path === "admin/users" && method === "GET") return Response.json(staff);
    if (path === "admin/users" && method === "POST") {
      if (body.userName === "asha.patil")
        return Response.json({ errors: { userName: ["This username is already in use."] } }, { status: 400 });
      const user = { id: "new", ...body, active: true, administrator: false, invitationPending: body.access === "invite" };
      staff.push(user);
      return Response.json({ user, invitation: { userId: "new", token: "abc" } }, { status: 201 });
    }
    const control = path.match(/^admin\/users\/([^/]+)\/(suspension|restriction|unlock)$/);
    if (control) {
      const user = staff.find(row => row.id === control[1])!;
      if (control[2] === "suspension" && body.reason === "refuse")
        return Response.json({ code: "last-administrator", detail: "Keep at least one active administrator." }, { status: 409 });
      if (control[2] === "suspension") Object.assign(user, { suspendedUntil: body.until, suspendedReason: body.reason || null });
      else if (control[2] === "restriction") user.restricted = body.restricted;
      else user.locked = false;
      return Response.json(user);
    }
    const status = path.match(/^admin\/users\/([^/]+)\/status$/);
    if (status) {
      const user = staff.find(row => row.id === status[1])!;
      user.active = body.active;
      return Response.json(user);
    }
    const update = path.match(/^admin\/users\/([^/]+)$/);
    if (update && method === "PUT") {
      const user = staff.find(row => row.id === update[1])!;
      Object.assign(user, body);
      return Response.json(user);
    }
    return new Response(null, { status: 404 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

it("lists people department by department and filters by department, status and the shell search", async () => {
  // The old People address still works.
  window.location.hash = "#/people";
  render(<App session={session()} />);
  const table = await screen.findByRole("table");
  await waitFor(() => expect(window.location.hash).toBe("#/users"));
  expect(within(table).getAllByText("Administrator")).toHaveLength(1);
  const groups = within(table).getAllByRole("rowheader").map(cell => cell.textContent);
  expect(groups).toEqual(["Printing2", "Quality Assurance1", "No department1"]);
  // Someone with no recorded name is listed by their email address.
  expect(within(table).getByRole("button", { name: "legacy@plant.example" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /^Printing/ }));
  await waitFor(() => expect(window.location.hash).toBe("#/users?department=printing"));
  expect(await screen.findByRole("heading", { name: "Users 2" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Admin User" })).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Filter by account status"), { target: { value: "inactive" } });
  expect(await screen.findByRole("heading", { name: "Users 1" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Meena Iyer" })).toBeVisible();

  window.location.hash = "#/users?search=asha";
  expect(await screen.findByRole("heading", { name: "Users 1" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("searchbox", { name: "Search users" })).toHaveValue("asha"));
  expect(screen.getByRole("button", { name: "Asha Patil" })).toBeVisible();
});

it("adds a person with an invitation link, suggesting a username and showing field errors", async () => {
  window.location.hash = "#/users?department=qa";
  render(<App session={session()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add user" }));
  const dialog = await screen.findByRole("dialog", { name: "Add user" });
  fireEvent.change(within(dialog).getByLabelText("Full name"), { target: { value: "Asha Patil" } });
  expect(within(dialog).getByLabelText(/^Username/)).toHaveValue("asha.patil");
  fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "asha2@plant.example" } });
  // The department being viewed is preselected.
  expect(within(dialog).getByLabelText(/^Department/)).toHaveValue("qa");
  fireEvent.click(within(dialog).getByRole("button", { name: "Add user" }));
  expect(await within(dialog).findByText("This username is already in use.")).toBeVisible();
  expect(within(dialog).getByLabelText(/^Username/)).toHaveAttribute("aria-invalid", "true");

  fireEvent.change(within(dialog).getByLabelText(/^Username/), { target: { value: "asha.p2" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add user" }));
  const link = await screen.findByRole("textbox", { name: "Invitation link" });
  expect(link).toHaveValue(`${window.location.origin}/#/invite?user=new&token=abc`);
  expect(requests.at(-1)).toMatchObject({
    path: "admin/users", method: "POST",
    body: { fullName: "Asha Patil", userName: "asha.p2", email: "asha2@plant.example", departmentId: "qa", access: "invite", role: "user" },
  });
  expect((requests.at(-1)!.body as { password?: string }).password).toBeUndefined();
});

it("edits a person's department and deactivates accounts, but never the administrator's own", async () => {
  window.location.hash = "#/users";
  render(<App session={session()} />);
  expect(await screen.findByRole("button", { name: "Deactivate Admin User" })).toBeDisabled();

  expect(screen.getByRole("link", { name: "Sessions of Asha Patil" })).toHaveAttribute("href", "#/sessions?person=asha");

  // Deactivating signs the person out at once, so it asks first, and cancelling changes nothing.
  fireEvent.click(screen.getByRole("button", { name: "Deactivate Asha Patil" }));
  const asking = screen.getByRole("dialog", { name: "Deactivate Asha Patil?" });
  fireEvent.click(within(asking).getByRole("button", { name: "Cancel" }));
  expect(requests).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Deactivate Asha Patil" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate" }));
  await screen.findByText("Asha Patil is now inactive.");
  expect(requests.at(-1)).toMatchObject({ path: "admin/users/asha/status", body: { active: false } });
  expect(await screen.findByRole("button", { name: "Activate Asha Patil" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Edit Meena Iyer" }));
  const dialog = await screen.findByRole("dialog", { name: "Edit Meena Iyer" });
  fireEvent.change(within(dialog).getByLabelText(/^Department/), { target: { value: "dispatch" } });
  fireEvent.change(within(dialog).getByLabelText(/^Role/), { target: { value: "administrator" } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Active account/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
  await screen.findByText("Meena Iyer's details were saved.");
  expect(requests.slice(-2)).toMatchObject([
    { path: "admin/users/meena", method: "PUT", body: { departmentId: "dispatch", role: "administrator" } },
    { path: "admin/users/meena/status", body: { active: true } },
  ]);
  const table = screen.getByRole("table");
  await waitFor(() => expect(within(table).getAllByRole("rowheader").map(cell => cell.textContent))
    .toContain("Dispatch & Logistics1"));
});

it("doesn't let administrators change their own role", async () => {
  window.location.hash = "#/users";
  render(<App session={session()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit Admin User" }));
  const dialog = await screen.findByRole("dialog", { name: "Edit Admin User" });
  expect(within(dialog).getByLabelText(/^Role/)).toBeDisabled();
  expect(within(dialog).getByText("You can't remove your own administrator role.")).toBeVisible();
});

it("keeps administration away from people who are not administrators", async () => {
  for (const page of ["users", "departments", "access", "admin", "security", "sessions", "audit"]) {
    window.location.hash = `#/${page}`;
    const view = render(<App session={session(false)} />);
    expect(await screen.findByText("Page not found")).toBeVisible();
    view.unmount();
  }
  render(<App session={session(false)} />);
  expect(screen.queryByRole("navigation", { name: "Administration" })).not.toBeInTheDocument();
  for (const name of ["Users", "Departments", "Report access"])
    expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  expect(requests.filter(request => request.path.startsWith("admin/"))).toHaveLength(0);
});

it("suspends someone until a date, with a reason, and ends it again", async () => {
  window.location.hash = "#/users";
  render(<App session={session()} />);
  expect(await screen.findByRole("button", { name: "Account controls for Admin User" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Account controls for Asha Patil" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" }));
  const dialog = screen.getByRole("dialog", { name: "Suspend Asha Patil?" });
  // Nothing happens without a reason, and the server's refusal is shown where it was asked.
  fireEvent.click(within(dialog).getByRole("button", { name: "Suspend" }));
  expect(within(dialog).getByText("Enter a reason.")).toBeVisible();
  expect(requests).toEqual([]);
  fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "refuse" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Suspend" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Keep at least one active administrator.");

  const day = new Date(); day.setDate(day.getDate() + 3); day.setHours(0, 0, 0, 0);
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  fireEvent.change(within(dialog).getByLabelText(/^They can sign in again on/), { target: { value: date } });
  fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "On leave" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Suspend" }));
  expect(await screen.findByText(/^Asha Patil is suspended until /)).toBeVisible();
  // The start of that day on this computer, not in UTC.
  expect(requests.at(-1)).toEqual({ path: "admin/users/asha/suspension", method: "PUT", body: { until: day.toISOString(), reason: "On leave" } });
  const table = screen.getByRole("table");
  expect(await within(table).findByText("Suspended")).toHaveAttribute("title", expect.stringContaining("On leave"));

  fireEvent.click(screen.getByRole("button", { name: "Account controls for Asha Patil" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "End suspension" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "End Asha Patil's suspension?" })).getByRole("button", { name: "End suspension" }));
  expect(await screen.findByText("Asha Patil can sign in again.")).toBeVisible();
  expect(requests.at(-1)?.body).toEqual({ until: null, reason: "" });
});

it("restricts and unlocks accounts, and filters by those states and by role", async () => {
  Object.assign(staff[1], { locked: true, lastUsedAt: new Date().toISOString() });
  window.location.hash = "#/users?status=locked";
  render(<App session={session()} />);
  expect(await screen.findByRole("heading", { name: "Users 1" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Account controls for Asha Patil" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Unlock" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Unlock Asha Patil?" })).getByRole("button", { name: "Unlock" }));
  expect(await screen.findByText("Asha Patil can try to sign in again.")).toBeVisible();
  expect(await screen.findByText("No one matches")).toBeVisible();

  fireEvent.change(screen.getByLabelText("Filter by account status"), { target: { value: "used" } });
  fireEvent.click(await screen.findByRole("button", { name: "Account controls for Asha Patil" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Restrict" }));
  const dialog = screen.getByRole("dialog", { name: "Stop Asha Patil running reports?" });
  fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "Under review" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
  expect(await screen.findByText("Asha Patil can't run reports now.")).toBeVisible();
  expect(requests.at(-1)?.body).toEqual({ restricted: true, reason: "Under review" });
  expect(await within(screen.getByRole("table")).findByText("Restricted")).toBeVisible();

  window.location.hash = "#/users?role=administrator";
  expect(await screen.findByRole("heading", { name: "Users 1" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Admin User" })).toBeVisible();
});

it("lets a user manager change users only, and give no other role", async () => {
  window.location.hash = "#/users";
  render(<App session={session(false, { role: "user-manager", permissions: ["view", "people"] })} />);
  expect(await screen.findByRole("button", { name: "Edit Asha Patil" })).toBeVisible();
  for (const name of ["Edit Admin User", "Admin User", "Deactivate Admin User", "Account controls for Admin User"])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Sessions of Admin User" })).toBeVisible();
  expect(screen.getByRole("link", { name: /admin@plant/ })).toHaveTextContent("User manager");
  fireEvent.click(screen.getByRole("button", { name: "Add user" }));
  const dialog = await screen.findByRole("dialog", { name: "Add user" });
  expect(within(dialog).getByLabelText(/^Role/)).toBeDisabled();
  expect(within(dialog).getByText("Only an administrator can give someone another role.")).toBeVisible();
});

it("shows an auditor everything and offers no way to change it", async () => {
  window.location.hash = "#/users";
  const auditor = session(false, { role: "auditor", permissions: ["view"] });
  render(<App session={auditor} />);
  expect(await screen.findByText("Asha Patil")).toBeVisible();
  for (const name of [/^Add user/, /^Edit /, /^Deactivate /, /^Account controls/])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  window.location.hash = "#/departments";
  expect(await screen.findByRole("table", { name: "Departments" })).toHaveTextContent("Dispatch & Logistics");
  for (const name of [/^Add department/, /^Edit /, /^Delete /])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
});
