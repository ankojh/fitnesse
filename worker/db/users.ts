import {
  DEFAULT_SETTINGS,
  MINUTES_BACKFILL_DAYS,
  MS_PER_DAY,
  NIGHTS_BACKFILL_DAYS,
} from "../../shared/constants";
import { DEMO_USER_ID } from "../env";

const REGULAR_PARTS = ["hr", "steps", "nights", "device", "baseline", "prune"] as const;

export async function userExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS found FROM users WHERE id = ?1")
    .bind(id)
    .first<{ found: number }>();
  return row !== null;
}

export async function deleteUserData(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db.batch([
    db
      .prepare("DELETE FROM minutes WHERE user_id = ?1")
      .bind(userId),
    db.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
  ]);
}

export async function ensureUser(
  db: D1Database,
  id: string,
  email: string | null,
): Promise<void> {
  const now = Date.now();
  const statements = [
    db
      .prepare(
        "INSERT INTO users (id, email, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET email = excluded.email WHERE excluded.email IS NOT NULL AND excluded.id <> 'demo'",
      )
      .bind(id, email, now),
    db
      .prepare(
        "INSERT INTO settings (user_id, json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO NOTHING",
      )
      .bind(id, JSON.stringify(DEFAULT_SETTINGS), now),
    db
      .prepare(
        "INSERT INTO sync_state (user_id) VALUES (?1) ON CONFLICT(user_id) DO NOTHING",
      )
      .bind(id),
  ];

  for (const part of REGULAR_PARTS) {
    statements.push(
      db
        .prepare(
          "INSERT INTO sync_parts (user_id, part, due_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id, part) DO NOTHING",
        )
        .bind(id, part, now),
    );
  }

  if (id === DEMO_USER_ID) {
    statements.push(
      db
        .prepare(
          "INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end) VALUES (?1, 'minutes_backfill', ?2, ?3, ?4) ON CONFLICT(user_id, part) DO NOTHING",
        )
        .bind(id, now, now - MINUTES_BACKFILL_DAYS * MS_PER_DAY, now),
      db
        .prepare(
          "INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end) VALUES (?1, 'nights_backfill', ?2, ?3, ?4) ON CONFLICT(user_id, part) DO NOTHING",
        )
        .bind(id, now, now - NIGHTS_BACKFILL_DAYS * MS_PER_DAY, now),
    );
  }

  await db.batch(statements);
}
