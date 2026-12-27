// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

// The pages themselves aren't needed: the PDF never finishes loading here.
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument: () => ({ promise: new Promise(() => {}), destroy() {} }) }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "worker.js" }));

import { PdfViewer } from "./PdfViewer";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
afterEach(cleanup);

it("leaves the focus ring off the pages when a click or tap put focus there, and back on for Tab", () => {
  render(<PdfViewer url="blob:report" title="Inventory label" />);
  const pages = screen.getByLabelText(/Inventory label, .*pages/);
  fireEvent.pointerDown(pages);
  pages.focus();
  expect(pages).toHaveAttribute("data-pointer");
  fireEvent.blur(pages);
  expect(pages).not.toHaveAttribute("data-pointer");
});
