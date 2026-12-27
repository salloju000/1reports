import { useState, type FormEvent, type ReactNode } from "react";
import { ConfirmDialog, Field, Modal } from "../components/Dialog";
import { FormError, people, type Person } from "../services/people";
import { dateAndTime } from "../services/admin";
import { localDay } from "../services/activityLog";

type Step = "suspend" | "restrict" | "end-suspension" | "lift-restriction" | "unlock";
const inDays = (days: number) => { const date = new Date(); date.setDate(date.getDate() + days); return localDay(date); };

/**
 * Holding an account back without deactivating it: suspend it until a date, stop it running reports, or let someone in
 * again after too many wrong passwords. Each choice explains itself and is confirmed before it happens.
 */
export function AccountControls({ person, onClose, onDone }: {
  person: Person; onClose: () => void; onDone: (message: string) => void;
}) {
  const [step, setStep] = useState<Step>();
  const name = person.fullName || person.email;

  switch (step) {
    case "suspend": return (
      <ReasonDialog title={`Suspend ${name}?`} confirm="Suspend" onClose={onClose} withDate
        hint="Other administrators see it. The person doesn't."
        onConfirm={(reason, until) => people.suspend(person.id, new Date(`${until}T00:00:00`).toISOString(), reason)}
        onDone={until => onDone(`${name} is suspended until ${dateAndTime(`${until}T00:00:00`)}.`)}>
        <p>They are signed out everywhere at once and can't sign in until the date you choose. It then ends by itself.</p>
      </ReasonDialog>
    );
    case "restrict": return (
      <ReasonDialog title={`Stop ${name} running reports?`} confirm="Restrict" onClose={onClose}
        hint="Other administrators see it. The person is told only that their account is restricted."
        onConfirm={reason => people.restrict(person.id, true, reason)} onDone={() => onDone(`${name} can't run reports now.`)}>
        <p>They can still sign in and look around, but every report refuses to run until you lift the restriction.</p>
      </ReasonDialog>
    );
    case "end-suspension": return (
      <ConfirmDialog title={`End ${name}'s suspension?`} confirm="End suspension" danger={false} onClose={onClose}
        onConfirm={() => people.suspend(person.id, null)} onDone={() => onDone(`${name} can sign in again.`)}>
        <p>They can sign in again at once with their password.</p>
      </ConfirmDialog>
    );
    case "lift-restriction": return (
      <ConfirmDialog title={`Let ${name} run reports again?`} confirm="Lift restriction" danger={false} onClose={onClose}
        onConfirm={() => people.restrict(person.id, false)} onDone={() => onDone(`${name} can run reports again.`)}>
        <p>They can run their department's reports again at once.</p>
      </ConfirmDialog>
    );
    case "unlock": return (
      <ConfirmDialog title={`Unlock ${name}?`} confirm="Unlock" danger={false} onClose={onClose}
        onConfirm={() => people.unlock(person.id)} onDone={() => onDone(`${name} can try to sign in again.`)}>
        <p>Too many wrong passwords locked this account. Check with them that the attempts were theirs before you unlock it.</p>
      </ConfirmDialog>
    );
  }
  return (
    <Modal title={`Account controls for ${name}`} onClose={onClose}>
      <div className="people-form">
        <ul className="account-controls">
          {person.locked && <Control title="Locked" text="Too many wrong passwords. It unlocks by itself after a while."
            button="Unlock" onChoose={() => setStep("unlock")} />}
          {person.suspendedUntil
            ? <Control title={`Suspended until ${dateAndTime(person.suspendedUntil)}`} text={person.suspendedReason ?? ""}
                button="End suspension" onChoose={() => setStep("end-suspension")} />
            : <Control title="Suspend for a time" text="Signed out now, and can't sign in until a date you choose."
                button="Suspend" onChoose={() => setStep("suspend")} />}
          {person.restricted
            ? <Control title="Can't run reports" text={person.restrictedReason ?? ""}
                button="Lift restriction" onChoose={() => setStep("lift-restriction")} />
            : <Control title="Stop them running reports" text="They can still sign in and browse."
                button="Restrict" onChoose={() => setStep("restrict")} />}
        </ul>
        <footer className="people-dialog-foot"><button type="button" className="button" onClick={onClose}>Close</button></footer>
      </div>
    </Modal>
  );
}

function Control({ title, text, button, onChoose }: { title: string; text: string; button: string; onChoose: () => void }) {
  return (
    <li><span><strong>{title}</strong>{text && <small>{text}</small>}</span>
      <button type="button" className="button small-button" onClick={onChoose}>{button}</button></li>
  );
}

/** Confirms something that needs a reason, and optionally the day it ends. */
function ReasonDialog({ title, confirm, hint, withDate = false, children, onConfirm, onDone, onClose }: {
  title: string; confirm: string; hint: string; withDate?: boolean; children: ReactNode;
  onConfirm: (reason: string, until: string) => Promise<unknown>;
  onDone: (until: string) => void;
  onClose: () => void;
}) {
  const [until, setUntil] = useState(() => inDays(7));
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const missing: Record<string, string> = {};
    if (withDate && (!until || until < inDays(1) || until > inDays(365))) missing.until = "Choose a date in the next 12 months.";
    if (!reason.trim()) missing.reason = "Enter a reason.";
    setErrors(missing);
    setFailure("");
    if (Object.keys(missing).length) return;
    setBusy(true);
    try {
      await onConfirm(reason.trim(), until);
      onDone(until);
      onClose();
    } catch (error) {
      if (error instanceof FormError) {
        setErrors(error.fields);
        if (!Object.keys(error.fields).length) setFailure(error.message);
      } else setFailure("That didn't work. Check your connection and try again.");
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={() => { if (!busy) onClose(); }}>
      <form className="people-form" onSubmit={submit} noValidate>
        {children}
        <fieldset disabled={busy}>
          {withDate && <Field label="They can sign in again on" error={errors.until}>
            <input type="date" value={until} min={inDays(1)} max={inDays(365)} required aria-invalid={!!errors.until}
              onChange={event => setUntil(event.target.value)} />
          </Field>}
          <Field label="Reason" error={errors.reason} hint={hint}>
            <input value={reason} maxLength={200} autoComplete="off" required aria-invalid={!!errors.reason}
              onChange={event => setReason(event.target.value)} />
          </Field>
          {failure && <p className="error-banner" role="alert">{failure}</p>}
          <footer className="people-dialog-foot">
            <button type="button" className="button" onClick={onClose}>Cancel</button>
            <button type="submit" className="button danger">
              {busy && <span className="spinner" aria-hidden="true" />}{confirm}</button>
          </footer>
        </fieldset>
      </form>
    </Modal>
  );
}
