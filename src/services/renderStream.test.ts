import { expect, it } from "vitest";
import { BrokenRunStream, readRenderStream, RunStreamError, type RunEvent } from "./renderStream";

const encoder = new TextEncoder();
const pdf = encoder.encode("%PDF-1.7\nreport bytes\n%%EOF");

/** A response whose body arrives in the given pieces, split anywhere (mid-line, mid-file). */
function streamed(...pieces: (string | Uint8Array)[]) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
      controller.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
}

const line = (message: object) => JSON.stringify(message) + "\n";
const header = line({ type: "file", contentType: "application/pdf", length: pdf.length, elapsed: 6400 });

it("hears each step, then returns exactly the file", async () => {
  const events: RunEvent[] = [];
  const steps = line({ type: "step", step: "checked", elapsed: 12 })
    + line({ type: "step", step: "opened", elapsed: 800 })
    + line({ type: "step", step: "connected", elapsed: 1100 })
    + line({ type: "step", step: "formatted", elapsed: 6300, pages: 12 });
  // Split mid-line and mid-file, as a network would.
  const all = new Uint8Array([...encoder.encode(steps + header), ...pdf]);
  const blob = await readRenderStream(streamed(all.slice(0, 50), all.slice(50, 220), all.slice(220)), event => events.push(event));

  expect(blob.type).toBe("application/pdf");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(pdf);
  const stepEvents = events.filter(event => event.type === "step");
  expect(stepEvents.map(event => event.step)).toEqual(["checked", "opened", "connected", "formatted"]);
  expect(stepEvents[3]).toMatchObject({ pages: 12, elapsed: 6300 });
  const receiving = events.filter(event => event.type === "receiving");
  expect(receiving.at(-1)).toMatchObject({ length: pdf.length, received: pdf.length });
});

it("raises a failure after the run started with its status and code", async () => {
  const response = streamed(line({ type: "step", step: "checked", elapsed: 5 }),
    line({ type: "error", status: 502, code: "datasource-signin-failed", detail: "Login refused." }));
  const failure = await readRenderStream(response).catch(error => error);
  expect(failure).toBeInstanceOf(RunStreamError);
  expect(failure).toMatchObject({ status: 502, code: "datasource-signin-failed", detail: "Login refused." });
});

it("treats a response that ends before the whole file as broken", async () => {
  const response = streamed(header, pdf.slice(0, 10));
  await expect(readRenderStream(response)).rejects.toBeInstanceOf(BrokenRunStream);
});

it("treats a response with no file at all as broken", async () => {
  await expect(readRenderStream(streamed(line({ type: "step", step: "checked", elapsed: 5 }))))
    .rejects.toBeInstanceOf(BrokenRunStream);
});

it("treats malformed lines and impossible lengths as broken", async () => {
  await expect(readRenderStream(streamed("not json\n"))).rejects.toBeInstanceOf(BrokenRunStream);
  await expect(readRenderStream(streamed(line({ type: "file", contentType: "application/pdf", length: -1 }))))
    .rejects.toBeInstanceOf(BrokenRunStream);
  await expect(readRenderStream(streamed("x".repeat(5000)))).rejects.toBeInstanceOf(BrokenRunStream);
});

it("skips messages it doesn't know, and steps it doesn't know", async () => {
  const events: RunEvent[] = [];
  const blob = await readRenderStream(streamed(
    line({ type: "hint", text: "newer server" }), line({ type: "step", step: "warming", elapsed: 1 }), header, pdf,
  ), event => events.push(event));
  expect(blob.size).toBe(pdf.length);
  expect(events.some(event => event.type === "step")).toBe(false);
});
