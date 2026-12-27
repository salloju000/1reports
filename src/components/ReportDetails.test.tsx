// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReportDetails } from "./ReportDetails";

let titles: unknown[];

beforeEach(() => {
  titles = [];
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/csrf")) return Response.json({ token: "token" });
    if (url.endsWith("/title")) {
      const { title } = JSON.parse(String(options?.body));
      titles.push(title);
      if (title.length > 120) return Response.json({ errors: { title: ["Use 120 characters or fewer."] } }, { status: 400 });
      return Response.json(title ? { name: title, renamed: true } : { name: "Pouch_seal_strength", renamed: false });
    }
    return Response.json({
      id: "pouch-qc", name: "Pouch_seal_strength", fileName: "Pouch_seal_strength.rpt",
      path: "D:\\Reports\\Quality\\Pouch_seal_strength.rpt", folder: "D:\\Reports\\Quality",
      fileUpdatedAt: "2026-12-01T10:00:00Z", renamed: false,
      usage: { total: 14, last30Days: 6, people30Days: 3, lastRunAt: "2026-12-19T09:30:00Z", lastRunBy: "Asha Patil" },
    });
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows where the file is and how much the report is used", async () => {
  render(<ReportDetails reportId="pouch-qc" onClose={() => {}} onRenamed={() => {}} />);
  expect(await screen.findByText("D:\\Reports\\Quality\\Pouch_seal_strength.rpt")).toBeInTheDocument();
  expect(screen.getByText("Runs, last 30 days").nextSibling).toHaveTextContent("6");
  expect(screen.getByText("People, last 30 days").nextSibling).toHaveTextContent("3");
  expect(screen.getByText(/Last run .* by Asha Patil/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy file path" })).toBeInTheDocument();
});

it("renames the report, tells the app, and can go back to the file name", async () => {
  const onRenamed = vi.fn();
  render(<ReportDetails reportId="pouch-qc" onClose={() => {}} onRenamed={onRenamed} />);
  const field = await screen.findByRole("textbox", { name: /^Title/ });
  expect(screen.getByRole("button", { name: "Save title" })).toBeDisabled();
  fireEvent.change(field, { target: { value: "Pouch seal test" } });
  fireEvent.click(screen.getByRole("button", { name: "Save title" }));
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Pouch seal test"));
  expect(screen.getByText("File name: Pouch_seal_strength")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Use file name" }));
  await waitFor(() => expect(onRenamed).toHaveBeenLastCalledWith("Pouch_seal_strength"));
  expect(titles).toEqual(["Pouch seal test", ""]);
  expect(screen.queryByRole("button", { name: "Use file name" })).not.toBeInTheDocument();
});

it("shows the server's reason when a title is refused", async () => {
  render(<ReportDetails reportId="pouch-qc" onClose={() => {}} onRenamed={() => {}} />);
  const field = await screen.findByRole("textbox", { name: /^Title/ });
  fireEvent.change(field, { target: { value: "x".repeat(121) } });
  fireEvent.submit(field.closest("form")!);
  expect(await screen.findByText("Use 120 characters or fewer.")).toBeInTheDocument();
});
