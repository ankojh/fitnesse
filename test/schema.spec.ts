import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

const USER_ID = "schema-user";
const NOW = 1_800_000_000_000;

const USER_TABLES = [
  "settings",
  "sessions",
  "connections",
  "minutes",
  "nights",
  "sync_state",
  "sync_parts",
  "baselines",
  "spans",
  "checkins",
  "nudges",
  "push_subscriptions",
] as const;

it("refuses a second open span and deletes all user rows with the user", async () => {
  const db = env.DB;
  await db
    .prepare(
      "INSERT INTO users (id, email, created_at) VALUES (?1, NULL, ?2)",
    )
    .bind(USER_ID, NOW)
    .run();

  await db.batch([
    db
      .prepare(
        "INSERT INTO settings (user_id, json, updated_at) VALUES (?1, '{}', ?2)",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES ('schema-session', ?1, ?2, ?3)",
      )
      .bind(USER_ID, NOW, NOW + 60_000),
    db
      .prepare(
        "INSERT INTO connections (user_id, status, updated_at) VALUES (?1, 'active', ?2)",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO minutes (user_id, minute, hr, steps) VALUES (?1, 1, 60, 0)",
      )
      .bind(USER_ID),
    db
      .prepare(
        "INSERT INTO nights (user_id, date, updated_at) VALUES (?1, '2026-01-01', ?2)",
      )
      .bind(USER_ID, NOW),
    db
      .prepare("INSERT INTO sync_state (user_id) VALUES (?1)")
      .bind(USER_ID),
    db
      .prepare(
        "INSERT INTO sync_parts (user_id, part, due_at) VALUES (?1, 'hr', ?2)",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO baselines (user_id, seated_n, computed_at) VALUES (?1, 0, ?2)",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO spans (id, user_id, kind, started_at, target_min) VALUES ('schema-span-1', ?1, 'block', ?2, 50)",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO checkins (id, user_id, at, focus, source) VALUES ('schema-checkin', ?1, ?2, 3, 'app')",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status) VALUES ('schema-nudge', ?1, ?2, 'a:1', 10, 'pending')",
      )
      .bind(USER_ID, NOW),
    db
      .prepare(
        "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('schema-push', ?1, 'https://push.test/sub', 'p256dh', 'auth', ?2)",
      )
      .bind(USER_ID, NOW),
  ]);

  await expect(
    db
      .prepare(
        "INSERT INTO spans (id, user_id, kind, started_at, target_min) VALUES ('schema-span-2', ?1, 'break', ?2, 5)",
      )
      .bind(USER_ID, NOW + 1)
      .run(),
  ).rejects.toThrow();

  await db.prepare("DELETE FROM users WHERE id = ?1").bind(USER_ID).run();

  for (const table of USER_TABLES) {
    const row = await db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?1`)
      .bind(USER_ID)
      .first<{ n: number }>();
    expect(row?.n, table).toBe(0);
  }
});
