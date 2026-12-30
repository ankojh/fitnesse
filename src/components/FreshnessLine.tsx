import { Link } from "react-router";
import { STEPS_MAX_AGE_MINUTES } from "../../shared/constants";
import type { Me, NowView } from "../../shared/types";
import {
  formatAgeText,
  SYNC_HINT,
} from "../lib/dashboard";
import { LiveControl } from "./LiveControl";

const COVERAGE_COPY = {
  good: "good data",
  partial: "some data missing",
  timer_only: "timer only",
} as const;

const MISSING_COPY: Record<string, string> = {
  sitting: "sitting time",
  sleep: "sleep",
  day_load: "day load",
  body: "body signals",
  load: "time on task",
};

function signalAgeText(
  label: string,
  signal: NowView["signals"]["hr"],
  serverNow: number,
): string {
  if (signal.state === "not_granted") return `${label} not granted`;
  if (signal.state === "error") return `${label} error`;
  if (signal.at === null) return `${label} no data yet`;
  return `${label} ${formatAgeText(signal.at, serverNow)}`;
}

export function FreshnessLine({
  view,
  me,
  serverNow,
  syncing,
  syncError,
  onSyncNow,
}: {
  view: NowView;
  me: Me;
  serverNow: number;
  syncing: boolean;
  syncError: string | null;
  onSyncNow: () => void;
}) {
  const { signals, sync } = view;
  const hrText = signalAgeText("Heart rate", signals.hr, serverNow);
  const stepsText = signalAgeText("Steps", signals.steps, serverNow);
  const stepsOld =
    signals.steps.state !== "not_granted" &&
    (signals.steps.at === null ||
      serverNow - signals.steps.at >
        STEPS_MAX_AGE_MINUTES * 60_000);
  const coverage = view.need
    ? COVERAGE_COPY[view.need.coverage]
    : "No active estimate";
  const battery = sync.device?.battery ?? null;
  const lowBattery = battery !== null && battery < 20;

  const missing = new Set<string>();
  for (const key of view.need?.missing ?? []) {
    missing.add(MISSING_COPY[key] ?? key);
  }
  if (signals.hr.state === "not_granted") missing.add("heart rate not granted");
  if (signals.steps.state === "not_granted") missing.add("steps not granted");

  let connectionProblem: string | null = null;
  let connectionAction: string | null = null;
  if (me.mode === "live") {
    const connection = me.connection;
    if (!connection || connection.status === "none") {
      connectionProblem = "Fitbit data isn't connected.";
      connectionAction = "Connect in Settings";
    } else if (connection.status === "needs_reauth") {
      connectionProblem = "Google Health needs to be reconnected.";
      connectionAction = "Reconnect in Settings";
    } else if (connection.status === "not_linked") {
      connectionProblem = "This Google Account isn't linked to Google Health yet.";
      connectionAction = "Try again in Settings";
    } else if (connection.status === "disconnected") {
      connectionProblem = "Fitbit data is disconnected.";
      connectionAction = "Open Settings";
    }
  }
  if (connectionProblem === null && (sync.status === "error" || sync.message)) {
    connectionProblem = sync.message ?? "Sync hit a problem.";
    connectionAction = "Open sync settings";
  }

  return (
    <div className="freshness-line" aria-label="Data freshness">
      <div className="freshness-line__items">
        <span>{hrText}</span>
        <span>{stepsText}</span>
        <span>{coverage}</span>
        {lowBattery && <span>Battery {battery}%</span>}
      </div>
      <div className="freshness-line__live">
        <LiveControl view={view} />
      </div>
      {stepsOld && (
        <p className="freshness-line__stale">
          No recent band data. Timing is based on your block length.
        </p>
      )}
      {missing.size > 0 && (
        <p className="freshness-line__missing">
          Missing: {[...missing].join(", ")}
        </p>
      )}
      {connectionProblem && (
        <p className="freshness-line__problem">
          {connectionProblem}{" "}
          {connectionAction && (
            <Link to="/settings">{connectionAction}</Link>
          )}
        </p>
      )}
      <div className="freshness-line__controls">
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={syncing}
          onClick={onSyncNow}
        >
          {syncing ? "Syncing…" : "Sync now"}
        </button>
        {syncError && (
          <span className="field-error" role="status">
            {syncError}
          </span>
        )}
        <details className="sync-tip">
          <summary>Sync tip</summary>
          <p>{SYNC_HINT}</p>
        </details>
      </div>
    </div>
  );
}
