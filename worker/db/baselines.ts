import type { HistogramEntry } from "../engine/stats";

export interface BaselineRow {
  seated_hr: number | null;
  seated_scale: number | null;
  seated_n: number;
  computed_at: number;
}

export async function getBaseline(
  db: D1Database,
  userId: string,
): Promise<BaselineRow | null> {
  return db
    .prepare(
      "SELECT seated_hr, seated_scale, seated_n, computed_at FROM baselines WHERE user_id = ?1",
    )
    .bind(userId)
    .first<BaselineRow>();
}

export async function seatedHistogram(
  db: D1Database,
  userId: string,
  fromMinute: number,
  shiftsJson: string,
): Promise<HistogramEntry[]> {
  const result = await db
    .prepare(
      `WITH w AS (
         SELECT minute, hr, COUNT(steps) OVER r AS known, SUM(steps) OVER r AS moved
         FROM minutes
         WHERE user_id = ?1 AND minute >= ?2
         WINDOW r AS (ORDER BY minute RANGE BETWEEN 5 PRECEDING AND CURRENT ROW)
       ),
       s AS (
         SELECT value ->> 'from' AS f, value ->> 'to' AS t
         FROM json_each(?3)
       )
       SELECT CAST(ROUND(w.hr) AS INTEGER) AS bpm, COUNT(*) AS n
       FROM w JOIN s ON w.minute >= s.f AND w.minute < s.t
       WHERE w.hr IS NOT NULL AND w.known = 6 AND w.moved = 0
       GROUP BY bpm`,
    )
    .bind(userId, fromMinute, shiftsJson)
    .all<{ bpm: number; n: number }>();
  return result.results.map((row) => ({ value: row.bpm, count: row.n }));
}

export async function saveBaseline(
  db: D1Database,
  input: {
    userId: string;
    seatedHr: number | null;
    seatedScale: number | null;
    seatedN: number;
    computedAt: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO baselines (user_id, seated_hr, seated_scale, seated_n, computed_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(user_id) DO UPDATE SET
         seated_hr = excluded.seated_hr,
         seated_scale = excluded.seated_scale,
         seated_n = excluded.seated_n,
         computed_at = excluded.computed_at`,
    )
    .bind(
      input.userId,
      input.seatedHr,
      input.seatedScale,
      input.seatedN,
      input.computedAt,
    )
    .run();
}

export async function markBaselineDue(
  db: D1Database,
  userId: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE sync_parts SET due_at = ?2 WHERE user_id = ?1 AND part = 'baseline'",
    )
    .bind(userId, now)
    .run();
}
