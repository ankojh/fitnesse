import {
  MS_PER_HOUR,
  MS_PER_MINUTE,
  NUDGE_CAP_WINDOW_HOURS,
  NUDGE_FLOW_WINDOW_MINUTES,
  NUDGE_MAX_PER_EPISODE,
  NUDGE_MIN_GAP_MINUTES,
  NUDGE_PENDING_TTL_MINUTES,
  NUDGE_SNOOZE_GAP_MINUTES,
} from "../../shared/constants";
import type { RecentNudge } from "../nudge/policy";
import { timeoutStatement } from "./spans";

export type NudgeStatus =
  | "pending"
  | "taken"
  | "snoozed"
  | "flow"
  | "dismissed"
  | "expired";

export interface NudgeRecord {
  id: string;
  userId: string;
  at: number;
  episodeKey: string;
  plannedMin: number;
  status: NudgeStatus;
  actedAt: number | null;
}

interface NudgeDbRow {
  id: string;
  user_id: string;
  at: number;
  episode_key: string;
  planned_min: number;
  status: NudgeStatus;
  acted_at: number | null;
}

function rowToNudge(row: NudgeDbRow): NudgeRecord {
  return {
    id: row.id,
    userId: row.user_id,
    at: row.at,
    episodeKey: row.episode_key,
    plannedMin: row.planned_min,
    status: row.status,
    actedAt: row.acted_at,
  };
}

export async function getRecentNudges(
  db: D1Database,
  userId: string,
  since: number,
): Promise<RecentNudge[]> {
  const result = await db
    .prepare(
      `SELECT id, at, episode_key, status, acted_at
       FROM nudges
       WHERE user_id = ?1 AND at >= ?2
       ORDER BY at DESC`,
    )
    .bind(userId, since)
    .all<{
      id: string;
      at: number;
      episode_key: string;
      status: NudgeStatus;
      acted_at: number | null;
    }>();
  return result.results.map((row) => ({
    id: row.id,
    at: row.at,
    episodeKey: row.episode_key,
    status: row.status,
    actedAt: row.acted_at,
  }));
}

export async function getNudgeById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<NudgeRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, at, episode_key, planned_min, status, acted_at
       FROM nudges WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<NudgeDbRow>();
  return row ? rowToNudge(row) : null;
}

export async function insertNudgeIfAllowed(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    now: number;
    episodeKey: string;
    plannedMin: number;
    maxNudgesPerDay: number;
  },
): Promise<boolean> {
  const cutoff24 = input.now - NUDGE_CAP_WINDOW_HOURS * MS_PER_HOUR;
  const cutoff10 = input.now - NUDGE_SNOOZE_GAP_MINUTES * MS_PER_MINUTE;
  const cutoff20 = input.now - NUDGE_MIN_GAP_MINUTES * MS_PER_MINUTE;
  const cutoff25 = input.now - NUDGE_FLOW_WINDOW_MINUTES * MS_PER_MINUTE;
  const result = await db
    .prepare(
      `INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status)
       SELECT ?1, ?2, ?3, ?4, ?5, 'pending'
       WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2)
         AND (SELECT COUNT(*) FROM nudges WHERE user_id = ?2 AND at >= ?6) < ?7
         AND (SELECT COUNT(*) FROM nudges WHERE user_id = ?2 AND episode_key = ?4) < ?8
         AND NOT EXISTS (
           SELECT 1 FROM nudges n
           WHERE n.user_id = ?2
             AND n.id = (
               SELECT id FROM nudges WHERE user_id = ?2
               ORDER BY at DESC, rowid DESC LIMIT 1
             )
             AND (
               (n.status = 'snoozed' AND n.acted_at IS NOT NULL AND n.acted_at > ?9)
               OR ((n.status <> 'snoozed' OR n.acted_at IS NULL) AND n.at > ?10)
             )
         )
         AND NOT EXISTS (
           SELECT 1 FROM nudges f
           WHERE f.user_id = ?2 AND f.episode_key = ?4 AND f.status = 'flow'
             AND COALESCE(f.acted_at, f.at) > ?11
         )`,
    )
    .bind(
      input.id,
      input.userId,
      input.now,
      input.episodeKey,
      input.plannedMin,
      cutoff24,
      input.maxNudgesPerDay,
      NUDGE_MAX_PER_EPISODE,
      cutoff10,
      cutoff20,
      cutoff25,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function expireOtherPendingNudges(
  db: D1Database,
  userId: string,
  keepId: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE nudges SET status = 'expired' WHERE user_id = ?1 AND status = 'pending' AND id <> ?2",
    )
    .bind(userId, keepId)
    .run();
}

export async function markNudgeExpired(
  db: D1Database,
  userId: string,
  id: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE nudges SET status = 'expired' WHERE user_id = ?1 AND id = ?2 AND status = 'pending'",
    )
    .bind(userId, id)
    .run();
}

function blockIdFromEpisodeKey(episodeKey: string): string | null {
  if (!episodeKey.startsWith("b:")) return null;
  const rest = episodeKey.slice(2);
  const separator = rest.lastIndexOf(":");
  return separator >= 0 ? rest.slice(0, separator) : rest;
}

function actionUpdateStatement(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    episodeKey: string;
    now: number;
    status: "taken" | "snoozed" | "flow" | "dismissed";
  },
): D1PreparedStatement {
  const cutoff = input.now - NUDGE_PENDING_TTL_MINUTES * MS_PER_MINUTE;
  return db
    .prepare(
      `UPDATE nudges SET status = ?3, acted_at = ?4
       WHERE id = ?1 AND user_id = ?2 AND status = 'pending'
         AND episode_key = ?5 AND at > ?6`,
    )
    .bind(
      input.id,
      input.userId,
      input.status,
      input.now,
      input.episodeKey,
      cutoff,
    );
}

export async function updateSimpleNudgeAction(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    episodeKey: string;
    now: number;
    status: "snoozed" | "dismissed";
  },
): Promise<boolean> {
  const result = await actionUpdateStatement(db, input).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function takeNudgeAction(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    episodeKey: string;
    now: number;
    plannedMin: number;
    breakId: string;
  },
): Promise<boolean> {
  const expectedBlockId = blockIdFromEpisodeKey(input.episodeKey);
  const cutoff = input.now - NUDGE_PENDING_TTL_MINUTES * MS_PER_MINUTE;
  const updateNudge = db
    .prepare(
      `UPDATE nudges SET status = 'taken', acted_at = ?3
       WHERE id = ?1 AND user_id = ?2 AND status = 'pending'
         AND episode_key = ?4 AND at > ?5
         AND (
           (
             ?6 IS NOT NULL
             AND EXISTS (
               SELECT 1 FROM spans
               WHERE id = ?6 AND user_id = ?2 AND kind = 'block' AND ended_at IS NULL
             )
           )
           OR (
             ?6 IS NULL AND substr(?4, 1, 2) = 'a:'
             AND NOT EXISTS (
               SELECT 1 FROM spans WHERE user_id = ?2 AND ended_at IS NULL
             )
           )
         )`,
    )
    .bind(
      input.id,
      input.userId,
      input.now,
      input.episodeKey,
      cutoff,
      expectedBlockId,
    );
  const endBlock = db
    .prepare(
      `UPDATE spans SET ended_at = ?3, end_reason = 'break', nudge_id = ?1
       WHERE user_id = ?2 AND kind = 'block' AND ended_at IS NULL AND id = ?4
         AND EXISTS (
           SELECT 1 FROM nudges
           WHERE id = ?1 AND user_id = ?2 AND status = 'taken' AND acted_at = ?3
         )`,
    )
    .bind(input.id, input.userId, input.now, expectedBlockId);
  const insertBreak = db
    .prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min, nudge_id)
       SELECT ?3, ?2, 'break', ?4, ?5, ?1
       WHERE NOT EXISTS (SELECT 1 FROM spans WHERE user_id = ?2 AND ended_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM nudges
           WHERE id = ?1 AND user_id = ?2 AND status = 'taken' AND acted_at = ?4
         )`,
    )
    .bind(
      input.id,
      input.userId,
      input.breakId,
      input.now,
      input.plannedMin,
    );
  const results = await db.batch([
    timeoutStatement(db, input.userId, input.now),
    updateNudge,
    endBlock,
    insertBreak,
  ]);
  return ((results[1]?.meta.changes ?? 0) > 0);
}

export async function flowNudgeAction(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    episodeKey: string;
    now: number;
    checkinId: string;
    spanId: string | null;
    elapsedMin: number | null;
    asleepMin: number | null;
  },
): Promise<boolean> {
  const updateNudge = actionUpdateStatement(db, {
    id: input.id,
    userId: input.userId,
    episodeKey: input.episodeKey,
    now: input.now,
    status: "flow",
  });
  const insertCheckin = db
    .prepare(
      `INSERT INTO checkins (id, user_id, at, focus, source, span_id, elapsed_min, asleep_min)
       SELECT ?1, ?2, ?3, 5, 'nudge', ?4, ?5, ?6
       WHERE EXISTS (
         SELECT 1 FROM nudges
         WHERE id = ?7 AND user_id = ?2 AND status = 'flow' AND acted_at = ?3
       )
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      input.checkinId,
      input.userId,
      input.now,
      input.spanId,
      input.elapsedMin,
      input.asleepMin,
      input.id,
    );
  const results = await db.batch([
    timeoutStatement(db, input.userId, input.now),
    updateNudge,
    insertCheckin,
  ]);
  return ((results[1]?.meta.changes ?? 0) > 0);
}
