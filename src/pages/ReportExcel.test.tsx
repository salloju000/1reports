// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrystalReports } from "./CrystalReports";

vi.mock("../components/PdfViewer", () => ({
  PdfViewer: ({ url }: { url: string }) => <div data-testid="pdf">{url}</div>,
}));

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:report");
  URL.revokeObjectURL = vi.fn();
  // jsdom can't follow a download link.
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("runs the report again for Excel only when it is asked for, and only once", async () => {
  const formats: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/csrf")) return Response.json({ token: "token" });
    if (url.endsWith("/view")) return new Response(null, { status: 204 });
    if (url.endsWith("/render")) {
      const format = JSON.parse(String(options?.body)).format ?? "pdf";
      formats.push(format);
      return format === "xlsx"
        ? new Response("PK", { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } })
        : new Response("%PDF-1.4", { headers: { "content-type": "application/pdf" } });
    }
    return Response.json({ id: "wip", name: "WIP stock", version: "v1", prompts: [] });
  }));
  render(<CrystalReports reportId="wip" returnLabel="Back" onClose={() => {}} onActivity={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "View" }));
  const excel = await screen.findByRole("button", { name: "Excel" });
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  expect(formats).toEqual(["pdf"]);

  const saved = () => vi.mocked(HTMLAnchorElement.prototype.click).mock.calls.length;
  fireEvent.click(excel);
  await waitFor(() => expect(saved()).toBe(1));
  fireEvent.click(await screen.findByRole("button", { name: "Excel" }));
  await waitFor(() => expect(saved()).toBe(2));
  expect(formats).toEqual(["pdf", "xlsx"]);
});
