export async function listActiveConnectionUsers(
  db: D1Database,
): Promise<string[]> {
  const result = await db
    .prepare("SELECT user_id FROM connections WHERE status = 'active'")
    .all<{ user_id: string }>();
  return result.results.map((row) => row.user_id);
}

export async function listEvaluateUsers(
  db: D1Database,
  liveCutoffMinute: number,
): Promise<string[]> {
  const result = await db
    .prepare(
      `SELECT user_id FROM connections WHERE status = 'active'
       UNION
       SELECT user_id FROM spans WHERE ended_at IS NULL
       UNION
       SELECT user_id FROM sync_state
       WHERE live_through_minute IS NOT NULL AND live_through_minute >= ?1`,
    )
    .bind(liveCutoffMinute)
    .all<{ user_id: string }>();
  return result.results.map((row) => row.user_id);
}
