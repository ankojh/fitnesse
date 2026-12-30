import {
  BLOCK_TIMEOUT_MINUTES,
  BREAK_TIMEOUT_MINUTES,
  MS_PER_MINUTE,
} from "../../shared/constants";
import type { EpisodeSpan } from "../engine/episodes";

export interface SpanRow {
  id: string;
  kind: "block" | "break";
  started_at: number;
  ended_at: number | null;
  end_reason: string | null;
  target_min: number;
}

export function rowToSpan(row: SpanRow): EpisodeSpan {
  return {
    id: row.id,
    kind: row.kind,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    targetMin: row.target_min,
  };
}

export async function getRecentSpans(
  db: D1Database,
  userId: string,
  now: number,
): Promise<EpisodeSpan[]> {
  const result = await db
    .prepare(
      `SELECT id, kind, started_at, ended_at, end_reason, target_min
       FROM spans
       WHERE user_id = ?1 AND (ended_at IS NULL OR started_at >= ?2)
       ORDER BY started_at ASC`,
    )
    .bind(userId, now - 24 * 60 * MS_PER_MINUTE)
    .all<SpanRow>();
  return result.results.map(rowToSpan);
}

export async function getSpansForDay(
  db: D1Database,
  userId: string,
  dayStart: number,
  dayEnd: number,
): Promise<EpisodeSpan[]> {
  const result = await db
    .prepare(
      `SELECT id, kind, started_at, ended_at, end_reason, target_min
       FROM spans
       WHERE user_id = ?1 AND started_at < ?3
         AND (ended_at IS NULL OR ended_at > ?2)
       ORDER BY started_at ASC`,
    )
    .bind(userId, dayStart, dayEnd)
    .all<SpanRow>();
  return result.results.map(rowToSpan);
}

export async function getOwnSpanById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<EpisodeSpan | null> {
  const row = await db
    .prepare(
      `SELECT id, kind, started_at, ended_at, end_reason, target_min
       FROM spans WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<SpanRow>();
  return row ? rowToSpan(row) : null;
}

export function timeoutStatement(
  db: D1Database,
  userId: string,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE spans
       SET ended_at = started_at + CASE kind WHEN 'block' THEN ?2 ELSE ?3 END,
           end_reason = 'timeout'
       WHERE user_id = ?1 AND ended_at IS NULL
         AND started_at + CASE kind WHEN 'block' THEN ?2 ELSE ?3 END <= ?4`,
    )
    .bind(
      userId,
      BLOCK_TIMEOUT_MINUTES * MS_PER_MINUTE,
      BREAK_TIMEOUT_MINUTES * MS_PER_MINUTE,
      now,
    );
}

export async function storeTimeouts(
  db: D1Database,
  userId: string,
  now: number,
): Promise<number> {
  const result = await timeoutStatement(db, userId, now).run();
  return result.meta.changes ?? 0;
}

export async function startBlockSpan(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    now: number;
    targetMin: number;
    expectedSpanId: string | null;
  },
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    timeoutStatement(db, input.userId, input.now),
  ];
  if (input.expectedSpanId !== null) {
    statements.push(
      db
        .prepare(
          `UPDATE spans SET ended_at = ?3, end_reason = 'next'
           WHERE id = ?1 AND user_id = ?2 AND kind = 'break' AND ended_at IS NULL`,
        )
        .bind(input.expectedSpanId, input.userId, input.now),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO spans (id, user_id, kind, started_at, target_min)
         SELECT ?1, ?2, 'block', ?3, ?4
         WHERE NOT EXISTS (
           SELECT 1 FROM spans WHERE user_id = ?2 AND ended_at IS NULL
         )`,
      )
      .bind(input.id, input.userId, input.now, input.targetMin),
  );
  await db.batch(statements);
}

export async function startBreakSpan(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    now: number;
    plannedMin: number;
    expectedSpanId: string | null;
  },
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    timeoutStatement(db, input.userId, input.now),
  ];
  if (input.expectedSpanId !== null) {
    statements.push(
      db
        .prepare(
          `UPDATE spans SET ended_at = ?3, end_reason = 'break'
           WHERE id = ?1 AND user_id = ?2 AND kind = 'block' AND ended_at IS NULL`,
        )
        .bind(input.expectedSpanId, input.userId, input.now),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO spans (id, user_id, kind, started_at, target_min)
         SELECT ?1, ?2, 'break', ?3, ?4
         WHERE NOT EXISTS (
           SELECT 1 FROM spans WHERE user_id = ?2 AND ended_at IS NULL
         )`,
      )
      .bind(input.id, input.userId, input.now, input.plannedMin),
  );
  await db.batch(statements);
}

export async function stopSpan(
  db: D1Database,
  input: { id: string; userId: string; now: number },
): Promise<void> {
  await db.batch([
    timeoutStatement(db, input.userId, input.now),
    db
      .prepare(
        `UPDATE spans SET ended_at = ?3, end_reason = 'done'
         WHERE id = ?1 AND user_id = ?2 AND ended_at IS NULL`,
      )
      .bind(input.id, input.userId, input.now),
  ]);
}
