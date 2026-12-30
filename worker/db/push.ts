export interface PushDeviceRow {
  id: string;
  label: string | null;
  created_at: number;
  last_ok_at: number | null;
}

export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string | null;
  created_at: number;
  last_ok_at: number | null;
}

export async function listPushDevices(
  db: D1Database,
  userId: string,
): Promise<PushDeviceRow[]> {
  const result = await db
    .prepare(
      `SELECT id, label, created_at, last_ok_at
       FROM push_subscriptions
       WHERE user_id = ?1
       ORDER BY created_at ASC, id ASC`,
    )
    .bind(userId)
    .all<PushDeviceRow>();
  return result.results;
}

export async function listPushSubscriptionsForUser(
  db: D1Database,
  userId: string,
  limit: number,
): Promise<PushSubscriptionRow[]> {
  const result = await db
    .prepare(
      `SELECT id, user_id, endpoint, p256dh, auth, label, created_at, last_ok_at
       FROM push_subscriptions
       WHERE user_id = ?1
       ORDER BY created_at ASC, id ASC
       LIMIT ?2`,
    )
    .bind(userId, limit)
    .all<PushSubscriptionRow>();
  return result.results;
}

export async function getPushSubscriptionById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<PushSubscriptionRow | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, endpoint, p256dh, auth, label, created_at, last_ok_at
       FROM push_subscriptions
       WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<PushSubscriptionRow>();
  return row ?? null;
}

export async function findPushSubscriptionOwner(
  db: D1Database,
  endpoint: string,
): Promise<{ id: string; userId: string } | null> {
  const row = await db
    .prepare(
      "SELECT id, user_id FROM push_subscriptions WHERE endpoint = ?1",
    )
    .bind(endpoint)
    .first<{ id: string; user_id: string }>();
  return row ? { id: row.id, userId: row.user_id } : null;
}

export async function updatePushSubscription(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    p256dh: string;
    auth: string;
    label: string;
  },
): Promise<void> {
  await db
    .prepare(
      `UPDATE push_subscriptions
       SET p256dh = ?3, auth = ?4, label = ?5
       WHERE id = ?1 AND user_id = ?2`,
    )
    .bind(
      input.id,
      input.userId,
      input.p256dh,
      input.auth,
      input.label,
    )
    .run();
}

export async function insertPushSubscriptionIfRoom(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    label: string;
    maxDevices: number;
    now: number;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO push_subscriptions
        (id, user_id, endpoint, p256dh, auth, label, created_at, last_ok_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL
       WHERE NOT EXISTS (
         SELECT 1 FROM push_subscriptions WHERE endpoint = ?3
       )
         AND (
           SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ?2
         ) < ?8`,
    )
    .bind(
      input.id,
      input.userId,
      input.endpoint,
      input.p256dh,
      input.auth,
      input.label,
      input.now,
      input.maxDevices,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function deletePushSubscription(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM push_subscriptions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markPushSubscriptionOk(
  db: D1Database,
  userId: string,
  id: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE push_subscriptions SET last_ok_at = ?3 WHERE id = ?1 AND user_id = ?2",
    )
    .bind(id, userId, now)
    .run();
}
