import {
  NUDGE_CAP_WINDOW_HOURS,
  MS_PER_HOUR,
  READINESS_BASELINE_NIGHTS,
  RECENT_SLEEP_DAYS,
} from "../../shared/constants";
import type { Settings } from "../../shared/types";
import type { EpisodeSpan } from "../engine/episodes";
import type { NightPoint } from "../health/source";
import type { BaselineRow } from "./baselines";
import type { ConnectionRow } from "./connections";
import {
  rowToNight,
  type NightRow,
} from "./nights";
import { parseSettingsJson } from "./settings";
import {
  rowToSpan,
  type SpanRow,
} from "./spans";
import type {
  SyncPartRow,
  SyncStateRow,
} from "./sync";

export interface PendingNudgeRow {
  id: string;
  at: number;
  episode_key: string;
  planned_min: number;
}

export interface EvaluateBaseData {
  settings: Settings;
  state: SyncStateRow | null;
  parts: SyncPartRow[];
  nightsCount: number;
  connection: ConnectionRow | null;
  nights: NightPoint[];
  spans: EpisodeSpan[];
  baseline: BaselineRow | null;
  pendingNudge: PendingNudgeRow | null;
}

const NIGHT_COLUMNS = `date, sleep_start, sleep_end, asleep_min, awake_min,
  hrv_ms, rhr, resp_rate, spo2_avg, temp_delta_c, temp_sd_c`;

export async function loadEvaluateBase(
  db: D1Database,
  userId: string,
  now: number,
): Promise<EvaluateBaseData> {
  const statements = [
    db
      .prepare("SELECT json FROM settings WHERE user_id = ?1")
      .bind(userId),
    db
      .prepare(
        `SELECT user_id, lock_token, locked_until, last_attempt_at, last_success_at,
                hr_through_minute, steps_through_minute, live_through_minute,
                device_name, device_battery, device_synced_at
         FROM sync_state WHERE user_id = ?1`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT user_id, part, due_at, fail_count, last_ok_at, last_error, cursor, range_end
         FROM sync_parts WHERE user_id = ?1`,
      )
      .bind(userId),
    db
      .prepare("SELECT COUNT(*) AS n FROM nights WHERE user_id = ?1")
      .bind(userId),
    db
      .prepare(
        `SELECT user_id, rev, health_user_id, refresh_token_enc, access_token_enc,
                access_expires_at, scopes, status, connected_at, updated_at
         FROM connections WHERE user_id = ?1`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT ${NIGHT_COLUMNS} FROM nights
         WHERE user_id = ?1 ORDER BY date DESC LIMIT ?2`,
      )
      .bind(userId, READINESS_BASELINE_NIGHTS + RECENT_SLEEP_DAYS + 1),
    db
      .prepare(
        `SELECT id, kind, started_at, ended_at, end_reason, target_min
         FROM spans
         WHERE user_id = ?1 AND (ended_at IS NULL OR started_at >= ?2)
         ORDER BY started_at ASC`,
      )
      .bind(userId, now - NUDGE_CAP_WINDOW_HOURS * MS_PER_HOUR),
    db
      .prepare(
        "SELECT seated_hr, seated_scale, seated_n, computed_at FROM baselines WHERE user_id = ?1",
      )
      .bind(userId),
    db
      .prepare(
        `SELECT id, at, episode_key, planned_min
         FROM nudges
         WHERE user_id = ?1 AND status = 'pending'
         ORDER BY at DESC, rowid DESC
         LIMIT 1`,
      )
      .bind(userId),
  ];
  const results = await db.batch(statements);

  const settingsRow = results[0]?.results[0] as
    | { json?: string }
    | undefined;
  const stateRow = results[1]?.results[0] as SyncStateRow | undefined;
  const partsRows = (results[2]?.results ?? []) as SyncPartRow[];
  const nightsCountRow = results[3]?.results[0] as { n?: number } | undefined;
  const connectionRow = results[4]?.results[0] as ConnectionRow | undefined;
  const nightRows = (results[5]?.results ?? []) as NightRow[];
  const spanRows = (results[6]?.results ?? []) as SpanRow[];
  const baselineRow = results[7]?.results[0] as BaselineRow | undefined;
  const pendingNudgeRow = results[8]?.results[0] as
    | PendingNudgeRow
    | undefined;

  return {
    settings: parseSettingsJson(settingsRow?.json),
    state: stateRow ?? null,
    parts: partsRows,
    nightsCount: nightsCountRow?.n ?? 0,
    connection: connectionRow ?? null,
    nights: nightRows.map(rowToNight),
    spans: spanRows.map(rowToSpan),
    baseline: baselineRow ?? null,
    pendingNudge: pendingNudgeRow ?? null,
  };
}
