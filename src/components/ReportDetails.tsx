import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, FolderOpen } from "lucide-react";
import { FormError, sendJson } from "../services/api";
import { workspaceRequest } from "../services/liveRepository";
import { failureMessage } from "../services/network";
import { Field, Modal } from "./Dialog";

/** What an administrator sees about one report (GET /api/admin/reports/{id}/details). */
export type ReportDetailsData = {
  id: string; name: string; fileName: string; path: string; folder: string; fileUpdatedAt: string; renamed: boolean;
  usage: { total: number; last30Days: number; people30Days: number; lastRunAt: string | null; lastRunBy: string | null };
};

const route = (id: string) => `admin/reports/${encodeURIComponent(id)}`;
export const maxTitle = 120;

const dateTime = (value: string) => new Date(value).toLocaleString(undefined, {
  day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
});

/**
 * For administrators: the title everyone sees (the file is never renamed), where the report's file is,
 * and how much it is used. Saving a new title calls onRenamed so the rest of the app shows it.
 */
export function ReportDetails({ reportId, onClose, onRenamed }: {
  reportId: string; onClose: () => void; onRenamed: (name: string) => void;
}) {
  const [details, setDetails] = useState<ReportDetailsData>();
  const [loadError, setLoadError] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<ReportDetailsData>(`${route(reportId)}/details`, { signal: controller.signal }).then(body => {
      setDetails(body);
      setTitle(body.name);
    }, (failure: unknown) => {
      if (!controller.signal.aborted) setLoadError(failureMessage(failure, "Unable to load the report details."));
    });
    return () => controller.abort();
  }, [reportId]);

  const fileTitle = details?.fileName.replace(/\.rpt$/i, "") ?? "";
  const save = async (next: string) => {
    if (!details) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const result = await sendJson<{ name: string; renamed: boolean }>(`${route(reportId)}/title`, "PUT", { title: next });
      setDetails({ ...details, name: result.name, renamed: result.renamed });
      setTitle(result.name);
      setSaved(true);
      onRenamed(result.name);
    } catch (failure) {
      setError(failure instanceof FormError ? failure.fields.title ?? failure.message
        : failureMessage(failure, "The title could not be saved. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => { event.preventDefault(); void save(title); };
  const copy = async () => {
    if (!details) return;
    try { await navigator.clipboard.writeText(details.path); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { /* clipboard unavailable: the path stays selectable */ }
  };
  const unchanged = title.trim().replace(/\s+/g, " ") === details?.name;

  return (
    <Modal title="Report details" className="report-details" onClose={onClose}>
      {loadError ? <p className="error-banner people-form" role="alert">{loadError}</p>
        : !details ? <p className="people-form report-details-loading" role="status">Loading…</p>
        : <div className="people-form">
          <form onSubmit={submit} noValidate>
            <fieldset disabled={busy} className="report-details-title">
              <Field label="Title" error={error || undefined}
                hint={details.renamed ? `File name: ${fileTitle}` : "Everyone sees this title. The file itself is not renamed."}>
                <input value={title} maxLength={maxTitle} aria-invalid={!!error}
                  onChange={event => { setTitle(event.target.value); setSaved(false); }} />
              </Field>
              <div className="report-details-actions">
                {details.renamed && <button type="button" className="text-button" onClick={() => void save("")}>
                  Use file name</button>}
                {saved && <span className="report-details-saved" role="status"><Check size={14} aria-hidden="true" /> Saved</span>}
                <button type="submit" className="button primary" disabled={unchanged || !title.trim()}>
                  {busy && <span className="spinner" aria-hidden="true" />}Save title
                </button>
              </div>
            </fieldset>
          </form>

          <section className="report-details-section" aria-labelledby="report-file-heading">
            <h3 id="report-file-heading"><FolderOpen size={15} aria-hidden="true" /> Report file</h3>
            <div className="report-details-path">
              <code>{details.path}</code>
              <button type="button" className="icon-button" onClick={() => void copy()}
                aria-label="Copy file path" data-tooltip={copied ? "Copied" : "Copy path"}>
                {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              </button>
            </div>
            <p className="report-details-meta">File last changed {dateTime(details.fileUpdatedAt)}</p>
          </section>

          <section className="report-details-section" aria-labelledby="report-usage-heading">
            <h3 id="report-usage-heading">Usage</h3>
            <dl className="report-details-usage">
              <div><dt>Runs, last 30 days</dt><dd>{details.usage.last30Days}</dd></div>
              <div><dt>People, last 30 days</dt><dd>{details.usage.people30Days}</dd></div>
              <div><dt>Runs recorded</dt><dd>{details.usage.total}</dd></div>
            </dl>
            <p className="report-details-meta">{details.usage.lastRunAt
              ? `Last run ${dateTime(details.usage.lastRunAt)}${details.usage.lastRunBy ? ` by ${details.usage.lastRunBy}` : ""}`
              : "Not run yet."}</p>
          </section>
        </div>}
    </Modal>
  );
}
