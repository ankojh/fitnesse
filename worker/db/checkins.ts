export interface CheckinRow {
  id: string;
  user_id: string;
  at: number;
  focus: number;
  source: string;
  span_id: string | null;
  elapsed_min: number | null;
  asleep_min: number | null;
}

export async function insertCheckin(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    at: number;
    focus: number;
    spanId: string | null;
    elapsedMin: number | null;
    asleepMin: number | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO checkins
        (id, user_id, at, focus, source, span_id, elapsed_min, asleep_min)
       VALUES (?1, ?2, ?3, ?4, 'app', ?5, ?6, ?7)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      input.id,
      input.userId,
      input.at,
      input.focus,
      input.spanId,
      input.elapsedMin,
      input.asleepMin,
    )
    .run();
}

export async function deleteCheckin(
  db: D1Database,
  id: string,
  userId: string,
  cutoff: number,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM checkins WHERE id = ?1 AND user_id = ?2 AND at >= ?3")
    .bind(id, userId, cutoff)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function getCheckinsForDay(
  db: D1Database,
  userId: string,
  dayStart: number,
  dayEnd: number,
): Promise<{ id: string; at: number; focus: number }[]> {
  const result = await db
    .prepare(
      "SELECT id, at, focus FROM checkins WHERE user_id = ?1 AND at >= ?2 AND at < ?3 ORDER BY at ASC",
    )
    .bind(userId, dayStart, dayEnd)
    .all<{ id: string; at: number; focus: number }>();
  return result.results;
}
