export async function pruneOldData(
  db: D1Database,
  userId: string,
  cutoffMs: number,
  cutoffDate: string,
  limit: number,
  lockToken: string,
): Promise<number> {
  const lockCheck =
    "EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?4)";
  const statements = [
    db
      .prepare(
        `DELETE FROM nights
         WHERE user_id = ?1 AND date < ?2
           AND ${lockCheck}
           AND date IN (
             SELECT date FROM nights
             WHERE user_id = ?1 AND date < ?2
             ORDER BY date ASC
             LIMIT ?3
           )`,
      )
      .bind(userId, cutoffDate, limit, lockToken),
    db
      .prepare(
        `DELETE FROM spans
         WHERE user_id = ?1 AND ended_at IS NOT NULL AND started_at < ?2
           AND ${lockCheck}
           AND id IN (
             SELECT id FROM spans
             WHERE user_id = ?1 AND ended_at IS NOT NULL
               AND started_at < ?2
             ORDER BY started_at ASC, id ASC
             LIMIT ?3
           )`,
      )
      .bind(userId, cutoffMs, limit, lockToken),
    db
      .prepare(
        `DELETE FROM checkins
         WHERE user_id = ?1 AND at < ?2
           AND ${lockCheck}
           AND id IN (
             SELECT id FROM checkins
             WHERE user_id = ?1 AND at < ?2
             ORDER BY at ASC, id ASC
             LIMIT ?3
           )`,
      )
      .bind(userId, cutoffMs, limit, lockToken),
    db
      .prepare(
        `DELETE FROM nudges
         WHERE user_id = ?1 AND at < ?2
           AND ${lockCheck}
           AND id IN (
             SELECT id FROM nudges
             WHERE user_id = ?1 AND at < ?2
             ORDER BY at ASC, id ASC
             LIMIT ?3
           )`,
      )
      .bind(userId, cutoffMs, limit, lockToken),
  ];
  const results = await db.batch(statements);
  return results.reduce(
    (total, result) => total + (result.meta.changes ?? 0),
    0,
  );
}
