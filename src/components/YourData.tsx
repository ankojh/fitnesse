import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { EXPORT_TABLES } from "../../shared/constants";
import { api, ApiError } from "../lib/api";
import { removeBrowserPushSubscription } from "../lib/push";
import { stopLiveEverywhere } from "../live/LiveProvider";

export function YourData() {
  const queryClient = useQueryClient();
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{
    table: string;
    index: number;
    rows: number;
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportDone, setExportDone] = useState<string | null>(null);
  const [phrase, setPhrase] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleExport() {
    setExporting(true);
    setExportError(null);
    setExportDone(null);
    const result: Record<string, unknown> = {
      exportedAt: new Date().toISOString(),
    };
    let totalRows = 0;
    try {
      for (let index = 0; index < EXPORT_TABLES.length; index += 1) {
        const table = EXPORT_TABLES[index]!;
        const rows: Record<string, unknown>[] = [];
        let after: string | null = null;
        setExportProgress({ table, index, rows: totalRows });
        do {
          const page = await api.exportPage(table, after);
          rows.push(...page.rows);
          totalRows += page.rows.length;
          after = page.next;
          setExportProgress({ table, index, rows: totalRows });
        } while (after !== null);
        result[table] = rows;
      }
      const blob = new Blob([JSON.stringify(result, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `fitnesse-export-${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportDone(
        `Export downloaded (${totalRows} rows from ${EXPORT_TABLES.length} tables).`,
      );
    } catch (caught) {
      setExportError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't export data. Try again.",
      );
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  }

  async function handleDelete() {
    if (phrase !== "delete my data") return;
    setDeleting(true);
    setDeleteError(null);
    try {
      stopLiveEverywhere();
      await removeBrowserPushSubscription();
      const response = await api.deleteData(phrase);
      queryClient.clear();
      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
      } catch {
        // Storage may be restricted; the server data is already deleted.
      }
      window.location.assign(
        response.message ? "/?deleted=revoke_failed" : "/?deleted=1",
      );
    } catch (caught) {
      setDeleting(false);
      setDeleteError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't delete your data. Try again.",
      );
    }
  }

  return (
    <div className="your-data">
      <p>
        Minutes are kept for 30 days and pruned daily. Nights, spans,
        check-ins and nudges are kept for 400 days and pruned daily. Settings,
        connection details, the baseline and push subscriptions have no age
        limit: they stay until you disconnect, remove the device or delete the
        data, whichever applies.{" "}
        <Link to="/privacy">Read the privacy page</Link>.
      </p>

      <div className="your-data__block">
        <h3>Export</h3>
        <p className="field-help">
          Download one JSON file with your settings, minutes, nights, spans,
          check-ins, nudges and baseline. Exports never include sessions,
          connection tokens, OAuth state or push subscriptions.
        </p>
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={exporting || deleting}
          onClick={() => {
            void handleExport();
          }}
        >
          {exporting ? "Exporting…" : "Export all data"}
        </button>
        {exporting && exportProgress && (
          <div className="your-data__progress" role="status">
            <progress
              max={EXPORT_TABLES.length}
              value={exportProgress.index}
            />
            <span>
              Exporting {exportProgress.table} ({exportProgress.index + 1} of{" "}
              {EXPORT_TABLES.length}), {exportProgress.rows} rows…
            </span>
          </div>
        )}
        {exportDone && (
          <p className="notice notice--good" role="status">
            {exportDone}
          </p>
        )}
        {exportError && (
          <p className="field-error" role="alert">
            {exportError}
          </p>
        )}
      </div>

      <div className="your-data__block your-data__delete">
        <h3>Delete</h3>
        <p>
          Export first if you want a copy. Deleting stops live heart rate on
          this device, removes this browser&apos;s notification subscription,
          and permanently deletes all of your Fitnesse data. This cannot be
          undone.
        </p>
        <label htmlFor="delete-phrase">
          Type <strong>delete my data</strong> to confirm
        </label>
        <div className="settings-field__row">
          <input
            id="delete-phrase"
            type="text"
            value={phrase}
            autoComplete="off"
            disabled={deleting}
            onChange={(event) => setPhrase(event.target.value)}
          />
          <button
            type="button"
            className="button button--ghost button--small your-data__delete-button"
            disabled={
              phrase !== "delete my data" || deleting || exporting
            }
            onClick={() => {
              void handleDelete();
            }}
          >
            {deleting ? "Deleting…" : "Delete all my data"}
          </button>
        </div>
        {deleteError && (
          <p className="field-error" role="alert">
            {deleteError}
          </p>
        )}
      </div>
    </div>
  );
}
