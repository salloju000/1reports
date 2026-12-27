import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { FormError } from "../services/api";

/**
 * The administration dialogs' shell, built on the native dialog element: focus moves into it and is
 * trapped while open, Escape and the backdrop close it, and focus returns to the opener on close.
 */
export function Modal({ title, onClose, children, className = "" }: {
  title: string; onClose: () => void; children: ReactNode; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Its own id: one dialog can open over another.
  const heading = useId();
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal?.();
    element?.querySelector<HTMLElement>("input, select, textarea")?.focus();
    return () => {
      element?.close?.();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} className={`people-dialog ${className}`.trim()} aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === dialog.current) onClose(); }}>
      <header className="people-dialog-head">
        <h2 id={heading}>{title}</h2>
        <button className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button>
      </header>
      {children}
    </dialog>
  );
}

/**
 * Asks before something that affects someone else. It stays open while the action runs and when it fails, saying
 * why, and closes once it is done.
 */
export function ConfirmDialog({ title, confirm, danger = true, children, onConfirm, onDone, onClose }: {
  title: string;
  /** The button's words: what it does, as in the title. */
  confirm: string;
  /** False for something that gives access back rather than taking it away. */
  danger?: boolean;
  children: ReactNode;
  onConfirm: () => Promise<unknown>;
  onDone: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function run() {
    setBusy(true);
    setFailure("");
    try {
      await onConfirm();
      onDone();
      onClose();
    } catch (error) {
      setFailure(error instanceof FormError ? error.message : "That didn't work. Check your connection and try again.");
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={() => { if (!busy) onClose(); }}>
      <div className="people-form">
        {children}
        {failure && <p className="error-banner" role="alert">{failure}</p>}
        <footer className="people-dialog-foot">
          <button type="button" className="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={`button ${danger ? "danger" : "primary"}`} onClick={() => void run()} disabled={busy}>
            {busy && <span className="spinner" aria-hidden="true" />}{confirm}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

/** A labelled form control with its hint, or its error once the server has rejected the value. */
export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="people-field">
      <span>{label}</span>
      {children}
      {error ? <small className="field-error">{error}</small> : hint ? <small className="field-hint">{hint}</small> : null}
    </label>
  );
}
