/**
 * Reads a report run that reports its steps (server/CrystalReports.cs, RenderStream): one JSON line per
 * finished step, then either a file header followed by exactly that many bytes of the file, or an error.
 */

export const renderStreamType = "application/x-ndjson";

/** The server's steps of a run, in their order. */
export type ServerStep = "checked" | "opened" | "connected" | "formatted";

export type RunEvent =
  /** A step has finished on the server, `elapsed` milliseconds after it received the request. */
  | { type: "step"; step: ServerStep; elapsed: number; pages?: number }
  /** The server has the file and is sending it: `length` bytes, of which `received` have arrived. */
  | { type: "receiving"; elapsed: number; length: number; received: number };

/** The run failed after it started; the same status, code and detail the plain response would carry. */
export class RunStreamError extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail: string) {
    super(detail || "The report could not be generated.");
  }
}

/** The response ended before the file was complete (connection dropped, or a malformed answer). */
export class BrokenRunStream extends Error {
  constructor() { super("The report could not be generated. Try again."); }
}

const steps = new Set<string>(["checked", "opened", "connected", "formatted"]);
const maxLine = 4096;
const maxFile = 64 * 1024 * 1024;

export async function readRenderStream(response: Response, onEvent?: (event: RunEvent) => void): Promise<Blob> {
  if (!response.body) throw new BrokenRunStream();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = new Uint8Array(0);
  let file: { type: string; length: number; elapsed: number } | null = null;
  const parts: Uint8Array[] = [];
  let received = 0;

  const take = (bytes: Uint8Array) => {
    if (!file) return;
    const room = file.length - received;
    const part = bytes.length > room ? bytes.subarray(0, room) : bytes;
    if (part.length) { parts.push(part); received += part.length; }
    onEvent?.({ type: "receiving", elapsed: file.elapsed, length: file.length, received });
  };

  // Lines until the file header; after it, everything is the file.
  const readLines = () => {
    while (!file) {
      const end = pending.indexOf(10);
      if (end < 0) {
        if (pending.length > maxLine) throw new BrokenRunStream();
        return;
      }
      const line = decoder.decode(pending.subarray(0, end));
      pending = pending.subarray(end + 1);
      if (!line.trim()) continue;
      let message: Record<string, unknown>;
      try { message = JSON.parse(line); } catch { throw new BrokenRunStream(); }
      const elapsed = typeof message.elapsed === "number" ? message.elapsed : 0;
      if (message.type === "step" && typeof message.step === "string" && steps.has(message.step)) {
        onEvent?.({
          type: "step", step: message.step as ServerStep, elapsed,
          ...(typeof message.pages === "number" && message.pages > 0 ? { pages: message.pages } : {}),
        });
      } else if (message.type === "error") {
        throw new RunStreamError(typeof message.status === "number" ? message.status : 502,
          typeof message.code === "string" ? message.code : "", typeof message.detail === "string" ? message.detail : "");
      } else if (message.type === "file") {
        const length = message.length;
        if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > maxFile
          || typeof message.contentType !== "string") throw new BrokenRunStream();
        file = { type: message.contentType, length, elapsed };
        const rest = pending;
        pending = new Uint8Array(0);
        take(rest);
      }
      // Unknown messages are skipped: a newer server may say more than this page understands.
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (file) { take(value); continue; }
      const joined = new Uint8Array(pending.length + value.length);
      joined.set(pending);
      joined.set(value, pending.length);
      pending = joined;
      readLines();
    }
  } catch (error) {
    // Stop the download too: nothing more of this response will be read.
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const complete = file as { type: string; length: number } | null;
  if (!complete || received !== complete.length) throw new BrokenRunStream();
  return new Blob(parts as BlobPart[], { type: complete.type });
}
