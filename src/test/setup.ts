import { configure } from "@testing-library/react";
import { afterEach } from "vitest";
import { networkPolicy, resetConnection } from "../services/network";
import { clearWorkspace } from "../services/workspaceCache";
import { clearPending } from "../services/pendingChanges";

// The defaults (1s per async query) are too tight when test files run in parallel on a busy machine.
configure({ asyncUtilTimeout: 5000 });

// jsdom has no modal dialogs: open and close them as the browser would, so their contents are visible.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
}

// Reports remember their last parameters for the browser tab; every test starts with a fresh tab.
afterEach(() => { if (typeof sessionStorage !== "undefined") sessionStorage.clear(); });

// Retries pause for seconds between attempts: tests fail at once unless a test turns them on (see services/network).
const defaultPolicy = { ...networkPolicy };
networkPolicy.retryDelaysMs = [];
afterEach(() => { Object.assign(networkPolicy, defaultPolicy, { retryDelaysMs: [] }); resetConnection(); });

// Signed-in tests save the workspace and any unsent changes in this browser: each test starts without them.
afterEach(() => { clearWorkspace(); clearPending(); });
