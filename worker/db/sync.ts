import {
  MINUTES_BACKFILL_DAYS,
  MS_PER_DAY,
  SYNC_REPAIR_DAYS,
} from "../../shared/constants";

export type SyncPartName =
  | "hr"
  | "steps"
  | "nights"
  | "device"
  | "minutes_backfill"
  | "nights_backfill"
  | "baseline"
  | "prune";

export interface SyncStateRow {
  user_id: string;
  lock_token: string | null;
  locked_until: number;
  last_attempt_at: number | null;
  last_success_at: number | null;
  hr_through_minute: number | null;
  steps_through_minute: number | null;
  live_through_minute: number | null;
  device_name: string | null;
  device_battery: number | null;
  device_synced_at: number | null;
}

export interface SyncPartRow {
  user_id: string;
  part: SyncPartName;
  due_at: number;
  fail_count: number;
  last_ok_at: number | null;
  last_error: string | null;
  cursor: number | null;
  range_end: number | null;
}

export async function getSyncState(
  db: D1Database,
  userId: string,
): Promise<SyncStateRow | null> {
  return db
    .prepare(
      "SELECT user_id, lock_token, locked_until, last_attempt_at, last_success_at, hr_through_minute, steps_through_minute, live_through_minute, device_name, device_battery, device_synced_at FROM sync_state WHERE user_id = ?1",
    )
    .bind(userId)
    .first<SyncStateRow>();
}

export async function getSyncParts(
  db: D1Database,
  userId: string,
): Promise<SyncPartRow[]> {
  const result = await db
    .prepare(
      "SELECT user_id, part, due_at, fail_count, last_ok_at, last_error, cursor, range_end FROM sync_parts WHERE user_id = ?1",
    )
    .bind(userId)
    .all<SyncPartRow>();
  return result.results;
}

export async function tryAcquireLease(
  db: D1Database,
  userId: string,
  token: string,
  now: number,
  lockedUntil: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      "UPDATE sync_state SET lock_token = ?2, locked_until = ?3, last_attempt_at = ?4 WHERE user_id = ?1 AND locked_until < ?4",
    )
    .bind(userId, token, lockedUntil, now)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function releaseLease(
  db: D1Database,
  userId: string,
  token: string,
  now: number,
  success: boolean,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_state
       SET lock_token = NULL,
           locked_until = 0,
           last_success_at = CASE WHEN ?4 = 1 THEN ?5 ELSE last_success_at END
       WHERE user_id = ?1 AND lock_token = ?2`,
    )
    .bind(userId, token, now, success ? 1 : 0, now)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markPartSuccess(
  db: D1Database,
  input: {
    userId: string;
    part: SyncPartName;
    lockToken: string;
    dueAt: number;
    lastOkAt: number | null;
    cursor: number | null;
    rangeEnd: number | null;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_parts
       SET due_at = ?3, fail_count = 0, last_ok_at = ?4, last_error = NULL, cursor = ?5, range_end = ?6
       WHERE user_id = ?1 AND part = ?2
         AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?7)`,
    )
    .bind(
      input.userId,
      input.part,
      input.dueAt,
      input.lastOkAt,
      input.cursor,
      input.rangeEnd,
      input.lockToken,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markPartFailure(
  db: D1Database,
  input: {
    userId: string;
    part: SyncPartName;
    lockToken: string;
    dueAt: number;
    failCount: number;
    lastError: string;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_parts
       SET due_at = ?3, fail_count = ?4, last_error = ?5
       WHERE user_id = ?1 AND part = ?2
         AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?6)`,
    )
    .bind(
      input.userId,
      input.part,
      input.dueAt,
      input.failCount,
      input.lastError,
      input.lockToken,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markPartNotGranted(
  db: D1Database,
  input: {
    userId: string;
    part: SyncPartName;
    lockToken: string;
    dueAt: number;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_parts
       SET due_at = ?4, fail_count = 0, last_error = 'not_granted'
       WHERE user_id = ?1 AND part = ?2
         AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?3)`,
    )
    .bind(input.userId, input.part, input.lockToken, input.dueAt)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function setPartDue(
  db: D1Database,
  input: {
    userId: string;
    part: SyncPartName;
    lockToken: string;
    dueAt: number;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_parts SET due_at = ?3
       WHERE user_id = ?1 AND part = ?2
         AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?4)`,
    )
    .bind(input.userId, input.part, input.dueAt, input.lockToken)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function setBackfillRange(
  db: D1Database,
  input: {
    userId: string;
    part: SyncPartName;
    lockToken: string;
    cursor: number;
    rangeEnd: number;
    now: number;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_parts
       SET cursor = ?3, range_end = ?4, due_at = ?5, fail_count = 0, last_error = NULL
       WHERE user_id = ?1 AND part = ?2
         AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?6)`,
    )
    .bind(
      input.userId,
      input.part,
      input.cursor,
      input.rangeEnd,
      input.now,
      input.lockToken,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function updateWatermark(
  db: D1Database,
  input: {
    userId: string;
    lockToken: string;
    kind: "hr" | "steps";
    minute: number;
  },
): Promise<boolean> {
  const column =
    input.kind === "hr" ? "hr_through_minute" : "steps_through_minute";
  const result = await db
    .prepare(
      `UPDATE sync_state
       SET ${column} = MAX(COALESCE(${column}, 0), ?3)
       WHERE user_id = ?1 AND lock_token = ?2`,
    )
    .bind(input.userId, input.lockToken, input.minute)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function updateDevice(
  db: D1Database,
  input: {
    userId: string;
    lockToken: string;
    name: string | null;
    battery: number | null;
    syncedAt: number | null;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sync_state
       SET device_name = ?3, device_battery = ?4, device_synced_at = ?5
       WHERE user_id = ?1 AND lock_token = ?2`,
    )
    .bind(
      input.userId,
      input.lockToken,
      input.name,
      input.battery,
      input.syncedAt,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function countNights(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM nights WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function queueRepair(
  db: D1Database,
  userId: string,
  now: number,
): Promise<void> {
  const minutesStart = now - MINUTES_BACKFILL_DAYS * MS_PER_DAY;
  const nightsStart = now - SYNC_REPAIR_DAYS * MS_PER_DAY;
  const statements = [
    db
      .prepare(
        `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
         VALUES (?1, 'minutes_backfill', ?2, ?3, ?2)
         ON CONFLICT (user_id, part) DO UPDATE SET
           due_at = excluded.due_at,
           cursor = excluded.cursor,
           range_end = excluded.range_end,
           fail_count = 0,
           last_error = NULL,
           last_ok_at = NULL
         WHERE sync_parts.cursor IS NULL OR sync_parts.cursor >= sync_parts.range_end`,
      )
      .bind(userId, now, minutesStart),
    db
      .prepare(
        `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
         VALUES (?1, 'nights_backfill', ?2, ?3, ?2)
         ON CONFLICT (user_id, part) DO UPDATE SET
           due_at = excluded.due_at,
           cursor = excluded.cursor,
           range_end = excluded.range_end,
           fail_count = 0,
           last_error = NULL
         WHERE sync_parts.cursor IS NULL OR sync_parts.cursor >= sync_parts.range_end`,
      )
      .bind(userId, now, nightsStart),
  ];
  await db.batch(statements);
}

export async function queueGapBackfills(
  db: D1Database,
  input: {
    userId: string;
    lockToken: string;
    minutesStart: number;
    rangeEnd: number;
    nightsStart: number | null;
  },
): Promise<void> {
  const statements = [
    db
      .prepare(
        `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
         SELECT ?1, 'minutes_backfill', ?2, ?3, ?4
         WHERE EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?5)
         ON CONFLICT (user_id, part) DO UPDATE SET
           due_at = excluded.due_at,
           cursor = excluded.cursor,
           range_end = excluded.range_end,
           fail_count = 0,
           last_error = NULL
         WHERE (sync_parts.cursor IS NULL OR sync_parts.cursor >= sync_parts.range_end)
           AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?5)`,
      )
      .bind(
        input.userId,
        input.rangeEnd,
        input.minutesStart,
        input.rangeEnd,
        input.lockToken,
      ),
  ];
  if (input.nightsStart !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
           SELECT ?1, 'nights_backfill', ?2, ?3, ?4
           WHERE EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?5)
           ON CONFLICT (user_id, part) DO UPDATE SET
             due_at = excluded.due_at,
             cursor = excluded.cursor,
             range_end = excluded.range_end,
             fail_count = 0,
             last_error = NULL
           WHERE (sync_parts.cursor IS NULL OR sync_parts.cursor >= sync_parts.range_end)
             AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?5)`,
        )
        .bind(
          input.userId,
          input.rangeEnd,
          input.nightsStart,
          input.rangeEnd,
          input.lockToken,
        ),
    );
  }
  await db.batch(statements);
}
