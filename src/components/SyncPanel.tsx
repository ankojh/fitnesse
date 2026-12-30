import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Me, SyncSummary } from "../../shared/types";
import { api, ApiError } from "../lib/api";

const SYNC_HINT =
  "Data arrives after your band syncs with your phone. To speed it up, open Google Health near your band, then press Sync now.";

function formatAge(timestamp: number | null, now: number): string {
  if (timestamp === null) return "no data yet";
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  if (minutes < 1) return "under a minute old";
  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} old`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) {
    return rest > 0
      ? `${hours} h ${rest} min old`
      : `${hours} ${hours === 1 ? "hour" : "hours"} old`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} old`;
}

function formatAgo(timestamp: number | null, now: number): string {
  if (timestamp === null) return "never";
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) {
    return rest > 0
      ? `${hours} h ${rest} min ago`
      : `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function actionErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "rate_limited") {
      return "Sync ran recently. Try again in a moment.";
    }
    return error.message;
  }
  return "Couldn't sync. Check your connection and try again.";
}

export function SyncPanel({ mode }: { mode: Me["mode"] }) {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<"sync" | "repair" | "load" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { data: summary, isError, refetch } = useQuery({
    queryKey: ["sync"],
    queryFn: api.getSync,
  });

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function handleSyncNow() {
    setBusy("sync");
    setActionError(null);
    try {
      const next = await api.syncNow();
      queryClient.setQueryData<SyncSummary>(["sync"], next);
      setNow(Date.now());
    } catch (error) {
      setActionError(actionErrorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function handleRepair() {
    setBusy("repair");
    setActionError(null);
    try {
      const next = await api.repairSync();
      queryClient.setQueryData<SyncSummary>(["sync"], next);
      setNow(Date.now());
    } catch (error) {
      setActionError(actionErrorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function handleLoadDemo() {
    setBusy("load");
    setActionError(null);
    let lastProgress = -1;
    let stalled = 0;
    try {
      for (let step = 0; step < 200; step += 1) {
        const next = await api.syncNow();
        queryClient.setQueryData<SyncSummary>(["sync"], next);
        setNow(Date.now());
        if (next.importProgress === null || next.importProgress === 1) break;
        if (next.importProgress === lastProgress) {
          stalled += 1;
          if (stalled >= 5) break;
        } else {
          stalled = 0;
          lastProgress = next.importProgress;
        }
      }
    } catch (error) {
      setActionError(actionErrorText(error));
    } finally {
      setBusy(null);
    }
  }

  const message =
    actionError ??
    summary?.message ??
    (isError
      ? "Couldn't load sync status. Check your connection and try again."
      : null);
  const importing =
    summary?.importProgress !== null &&
    summary?.importProgress !== undefined &&
    summary.importProgress < 1;
  const device = summary?.device;
  const deviceText = device
    ? `${device.name ?? "Fitbit device"}${
        device.battery !== null ? ` · battery ${device.battery}%` : ""
      }${
        device.syncedAt !== null
          ? ` · synced ${formatAgo(device.syncedAt, now)}`
          : ""
      }`
    : "No device reported yet";

  return (
    <section className="card sync-panel" aria-labelledby="sync-panel-title">
      <h2 id="sync-panel-title">Data sync</h2>
      {!summary && !isError && <p className="placeholder">Loading sync status…</p>}
      {summary && (
        <>
          <dl className="sync-panel__facts">
            <div>
              <dt>Last successful sync</dt>
              <dd>{formatAgo(summary.lastSuccessAt, now)}</dd>
            </div>
            <div>
              <dt>Newest heart rate data</dt>
              <dd>{formatAge(summary.hrThroughAt, now)}</dd>
            </div>
            <div>
              <dt>Newest steps data</dt>
              <dd>{formatAge(summary.stepsThroughAt, now)}</dd>
            </div>
            <div>
              <dt>Device</dt>
              <dd>{deviceText}</dd>
            </div>
            <div>
              <dt>Nights stored</dt>
              <dd>{summary.nights}</dd>
            </div>
            <div>
              <dt>Minutes stored</dt>
              <dd>{summary.minutes}</dd>
            </div>
          </dl>
          {summary.importProgress !== null && (
            <div className="sync-panel__progress">
              {importing ? (
                <>
                  <p>
                    Importing history:{" "}
                    {Math.round(summary.importProgress * 100)}%
                  </p>
                  <progress max={1} value={summary.importProgress} />
                </>
              ) : (
                <p>History import complete.</p>
              )}
            </div>
          )}
        </>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {isError && (
        <button
          type="button"
          className="button button--ghost"
          onClick={() => {
            void refetch();
          }}
        >
          Try again
        </button>
      )}
      <div className="sync-panel__actions">
        <button
          type="button"
          className="button button--primary"
          disabled={busy !== null}
          onClick={() => {
            void handleSyncNow();
          }}
        >
          {busy === "sync" ? "Syncing…" : "Sync now"}
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy !== null}
          onClick={() => {
            void handleRepair();
          }}
        >
          {busy === "repair" ? "Queuing…" : "Refetch the last 14 days"}
        </button>
        {mode === "demo" && importing && (
          <button
            type="button"
            className="button button--primary"
            disabled={busy !== null}
            onClick={() => {
              void handleLoadDemo();
            }}
          >
            {busy === "load"
              ? `Loading demo data… ${Math.round((summary?.importProgress ?? 0) * 100)}%`
              : "Load demo data"}
          </button>
        )}
      </div>
      <p className="sync-panel__hint">{SYNC_HINT}</p>
    </section>
  );
}
