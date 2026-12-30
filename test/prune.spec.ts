import { describe, expect, it } from "vitest";
import {
  DATA_RETENTION_DAYS,
  MS_PER_DAY,
} from "../shared/constants";
import { pruneOldData } from "../worker/db/prune";
import { ensureUser } from "../worker/db/users";
import { localDate } from "../worker/lib/time";
import { testEnv } from "./oauth-fixtures";

const NOW = Date.parse("2026-12-30T12:00:00Z");

describe("retention prune", () => {
  it("prunes 400-day rows in bounded batches, keeps open spans, and requires the lease token", async () => {
    const env = testEnv();
    const userId = "prune-fixture-user";
    await ensureUser(env.DB, userId, null);
    const cutoffMs = NOW - DATA_RETENTION_DAYS * MS_PER_DAY;
    const cutoffDate = localDate(cutoffMs, "UTC");
    const recentDate = localDate(NOW, "UTC");
    const lockToken = "prune-lock-token";
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE sync_state SET lock_token = ?2, locked_until = ?3 WHERE user_id = ?1",
      ).bind(userId, lockToken, NOW + 60_000),
      env.DB.prepare(
        "INSERT INTO nights (user_id, date, updated_at) VALUES (?1, ?2, ?3)",
      ).bind(userId, "2024-01-01", NOW),
      env.DB.prepare(
        "INSERT INTO nights (user_id, date, updated_at) VALUES (?1, ?2, ?3)",
      ).bind(userId, recentDate, NOW),
      env.DB.prepare(
        `INSERT INTO spans (id, user_id, kind, started_at, ended_at, target_min)
         VALUES ('span-old-closed', ?1, 'block', ?2, ?3, 50)`,
      ).bind(userId, cutoffMs - 10_000, cutoffMs - 1_000),
      env.DB.prepare(
        `INSERT INTO spans (id, user_id, kind, started_at, ended_at, target_min)
         VALUES ('span-old-open', ?1, 'block', ?2, NULL, 50)`,
      ).bind(userId, cutoffMs - 10_000),
      env.DB.prepare(
        `INSERT INTO spans (id, user_id, kind, started_at, ended_at, target_min)
         VALUES ('span-recent', ?1, 'block', ?2, ?3, 50)`,
      ).bind(userId, cutoffMs + 10_000, cutoffMs + 20_000),
      env.DB.prepare(
        "INSERT INTO checkins (id, user_id, at, focus, source) VALUES ('ci-old-1', ?1, ?2, 3, 'app')",
      ).bind(userId, cutoffMs - 3_000),
      env.DB.prepare(
        "INSERT INTO checkins (id, user_id, at, focus, source) VALUES ('ci-old-2', ?1, ?2, 3, 'app')",
      ).bind(userId, cutoffMs - 2_000),
      env.DB.prepare(
        "INSERT INTO checkins (id, user_id, at, focus, source) VALUES ('ci-old-3', ?1, ?2, 3, 'app')",
      ).bind(userId, cutoffMs - 1_000),
      env.DB.prepare(
        "INSERT INTO checkins (id, user_id, at, focus, source) VALUES ('ci-recent', ?1, ?2, 3, 'app')",
      ).bind(userId, cutoffMs + 1_000),
      env.DB.prepare(
        "INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status) VALUES ('n-old', ?1, ?2, 'a:1', 10, 'taken')",
      ).bind(userId, cutoffMs - 1_000),
      env.DB.prepare(
        "INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status) VALUES ('n-recent', ?1, ?2, 'a:2', 10, 'taken')",
      ).bind(userId, cutoffMs + 1_000),
    ]);

    await pruneOldData(
      env.DB,
      userId,
      cutoffMs,
      cutoffDate,
      2,
      lockToken,
    );

    const count = async (table: string): Promise<number> =>
      (await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?1`,
      )
        .bind(userId)
        .first<{ n: number }>())?.n ?? -1;

    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM nights WHERE user_id = ?1 AND date = '2024-01-01'",
      )
        .bind(userId)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM nights WHERE user_id = ?1 AND date = ?2",
      )
        .bind(userId, recentDate)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM spans WHERE id = 'span-old-closed'",
      ).first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM spans WHERE id = 'span-old-open'",
      ).first<{ n: number }>(),
    ).toEqual({ n: 1 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM spans WHERE id = 'span-recent'",
      ).first<{ n: number }>(),
    ).toEqual({ n: 1 });
    expect(await count("checkins")).toBe(2);
    expect(await count("nudges")).toBe(1);

    await pruneOldData(
      env.DB,
      userId,
      cutoffMs,
      cutoffDate,
      5000,
      "wrong-lock-token",
    );
    expect(await count("checkins")).toBe(2);

    await pruneOldData(
      env.DB,
      userId,
      cutoffMs,
      cutoffDate,
      5000,
      lockToken,
    );
    expect(await count("checkins")).toBe(1);
    expect(await count("nudges")).toBe(1);
  });
});
