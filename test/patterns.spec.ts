import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  EXPORT_TABLES,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from "../shared/constants";
import { encrypt } from "../worker/auth/crypto";
import { GOOGLE_REVOKE_ENDPOINT } from "../worker/auth/google";
import { ensureUser } from "../worker/db/users";
import {
  buildPatterns,
  type PatternBreak,
  type PatternCheckin,
} from "../worker/engine/patterns";
import { createApp } from "../worker/index";
import {
  ALLOWED_EMAIL,
  FAKE_TOKEN_KEY,
  LIVE_ORIGIN,
  createFixtureSession,
  testEnv,
} from "./oauth-fixtures";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const SETTINGS = {
  ...DEFAULT_SETTINGS,
  timeZone: "UTC",
  sleepNeedMin: 480,
  baseBlockMin: 50,
};

function suggestionCheckins(input: {
  lowCount: number;
  lowDays: number;
  lowElapsed: number;
  highCount: number;
  highElapsed: number;
}): PatternCheckin[] {
  const checkins: PatternCheckin[] = [];
  const base = Date.parse("2026-12-01T09:00:00Z");
  for (let index = 0; index < input.lowCount; index += 1) {
    const day = index % input.lowDays;
    checkins.push({
      at: base + day * MS_PER_DAY + (index % 2) * 60_000,
      focus: index % 2 === 0 ? 1 : 2,
      source: "app",
      spanId: "block-low",
      elapsedMin: input.lowElapsed,
    });
  }
  for (let index = 0; index < input.highCount; index += 1) {
    checkins.push({
      at:
        base +
        (index % 5) * MS_PER_DAY +
        3 * 60 * 60_000 +
        index * 60_000,
      focus: index % 2 === 0 ? 4 : 5,
      source: "app",
      spanId: "block-high",
      elapsedMin: input.highElapsed,
    });
  }
  return checkins;
}

describe("patterns", () => {
  it.each([
    {
      name: "enough evidence suggests 35",
      input: {
        lowCount: 8,
        lowDays: 5,
        lowElapsed: 35,
        highCount: 8,
        highElapsed: 20,
      },
      expected: {
        baseBlockMin: 50,
        text: "Your low-focus ratings tend to come about 35 minutes in. Try 35-minute blocks?",
      },
    },
    {
      name: "the same ratings from one day do not suggest",
      input: {
        lowCount: 8,
        lowDays: 1,
        lowElapsed: 35,
        highCount: 8,
        highElapsed: 20,
      },
      expected: null,
    },
    {
      name: "too few low ratings do not suggest",
      input: {
        lowCount: 7,
        lowDays: 5,
        lowElapsed: 35,
        highCount: 8,
        highElapsed: 20,
      },
      expected: null,
    },
    {
      name: "high ratings at the same elapsed time do not suggest",
      input: {
        lowCount: 8,
        lowDays: 5,
        lowElapsed: 35,
        highCount: 8,
        highElapsed: 35,
      },
      expected: null,
    },
  ])("suggestion: $name", ({ input, expected }) => {
    const view = buildPatterns({
      now: NOW,
      settings: SETTINGS,
      checkins: suggestionCheckins(input),
      breaks: [],
    });
    expect(view.suggestion).toEqual(expected);
  });

  it("break pairs never reuse a check-in and skip unfinished breaks", () => {
    const base = Date.parse("2026-12-20T10:00:00Z");
    const at = (minute: number): number =>
      base + minute * MS_PER_MINUTE;
    const checkin = (minute: number, focus: number): PatternCheckin => ({
      at: at(minute),
      focus,
      source: "app",
    });
    const breaks: PatternBreak[] = [
      { startedAt: at(0), endedAt: at(10) },
      { startedAt: at(20), endedAt: at(30) },
      { startedAt: at(60), endedAt: null },
    ];
    const view = buildPatterns({
      now: NOW,
      settings: SETTINGS,
      checkins: [
        checkin(-10, 2),
        checkin(15, 4),
        checkin(40, 5),
        checkin(50, 1),
        checkin(70, 5),
      ],
      breaks,
    });
    expect(view.breaks.pairs).toBe(1);
    expect(view.breaks.change).toBeNull();
    expect(view.breaks.needed).toBe(7);
  });

  it("delete removes every table with user_id, leaves another user, and works when revoke fails", async () => {
    const env = testEnv();
    const userId = "delete-fixture-user";
    const otherUserId = "delete-fixture-other";
    const session = await createFixtureSession(
      env,
      userId,
      ALLOWED_EMAIL,
    );
    await createFixtureSession(env, otherUserId, ALLOWED_EMAIL);
    const encrypted = await encrypt(
      "fixture-refresh-token",
      userId,
      FAKE_TOKEN_KEY,
    );

    async function seed(
      id: string,
      suffix: string,
      refreshTokenEnc: string | null,
    ): Promise<void> {
      await env.DB.prepare(
        `INSERT INTO connections
          (user_id, rev, refresh_token_enc, scopes, status, updated_at)
         VALUES (?1, 1, ?2, '', 'active', ?3)`,
      )
        .bind(id, refreshTokenEnc, NOW)
        .run();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO minutes (user_id, minute, hr) VALUES (?1, ?2, 60)",
        ).bind(id, 100),
        env.DB.prepare(
          "INSERT INTO nights (user_id, date, updated_at) VALUES (?1, '2026-12-29', ?2)",
        ).bind(id, NOW),
        env.DB.prepare(
          "INSERT INTO baselines (user_id, seated_n, computed_at) VALUES (?1, 0, ?2)",
        ).bind(id, NOW),
        env.DB.prepare(
          "INSERT INTO spans (id, user_id, kind, started_at, target_min) VALUES (?1, ?2, 'block', ?3, 50)",
        ).bind(`span-${suffix}`, id, NOW),
        env.DB.prepare(
          "INSERT INTO checkins (id, user_id, at, focus, source) VALUES (?1, ?2, ?3, 3, 'app')",
        ).bind(`checkin-${suffix}`, id, NOW),
        env.DB.prepare(
          "INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status) VALUES (?1, ?2, ?3, 'a:1', 10, 'pending')",
        ).bind(`nudge-${suffix}`, id, NOW),
        env.DB.prepare(
          "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?1, ?2, ?3, 'p', 'a', ?4)",
        ).bind(`push-${suffix}`, id, `https://fcm.googleapis.com/fcm/send/${suffix}`, NOW),
      ]);
    }

    await seed(userId, "a", encrypted);
    await seed(otherUserId, "b", null);

    const tableRows = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ).all<{ name: string }>();
    const userTables: string[] = [];
    for (const row of tableRows.results) {
      const columns = await env.DB.prepare(
        `PRAGMA table_info(${row.name})`,
      ).all<{ name: string }>();
      if (columns.results.some((column) => column.name === "user_id")) {
        userTables.push(row.name);
      }
    }
    expect(userTables).toContain("settings");
    expect(userTables).toContain("push_subscriptions");

    let revokeCalls = 0;
    const googleFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url === GOOGLE_REVOKE_ENDPOINT) {
        revokeCalls += 1;
        expect(String(init?.body)).toContain("token=fixture-refresh-token");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return new Response(null, { status: 500 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const app = createApp(googleFetch);
    const response = await app.fetch(
      new Request(`${LIVE_ORIGIN}/api/data`, {
        method: "DELETE",
        headers: {
          Cookie: session.cookiePair,
          Origin: LIVE_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirm: "delete my data" }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      revoked?: boolean;
      message?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.revoked).toBe(false);
    expect(body.message).toContain("myaccount.google.com/connections");
    expect(revokeCalls).toBe(1);
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.includes("Max-Age=0")),
    ).toBe(true);

    for (const table of userTables) {
      const deleted = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?1`,
      )
        .bind(userId)
        .first<{ n: number }>();
      expect(deleted?.n, table).toBe(0);
      const kept = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?1`,
      )
        .bind(otherUserId)
        .first<{ n: number }>();
      expect(kept?.n, table).toBeGreaterThan(0);
    }
    const deletedUser = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE id = ?1",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(deletedUser?.n).toBe(0);
    const keptUser = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE id = ?1",
    )
      .bind(otherUserId)
      .first<{ n: number }>();
    expect(keptUser?.n).toBe(1);
  });

  it("export refuses tables outside the list and contains no token, session or push field", async () => {
    const env = testEnv();
    const userId = "export-fixture-user";
    const session = await createFixtureSession(
      env,
      userId,
      ALLOWED_EMAIL,
    );
    await ensureUser(env.DB, userId, ALLOWED_EMAIL);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO connections
          (user_id, rev, refresh_token_enc, access_token_enc, scopes, status, updated_at)
         VALUES (?1, 1, 'refresh-fixture-marker', 'access-fixture-marker', '', 'active', ?2)`,
      ).bind(userId, NOW),
      env.DB.prepare(
        "INSERT INTO minutes (user_id, minute, hr) VALUES (?1, 500, 62)",
      ).bind(userId),
      env.DB.prepare(
        "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('push-export', ?1, 'https://fcm.googleapis.com/fcm/send/push-fixture-marker', 'p256dh-fixture-marker', 'auth-fixture-marker', ?2)",
      ).bind(userId, NOW),
    ]);
    const app = createApp();
    for (const table of [
      "connections",
      "sessions",
      "oauth_states",
      "push_subscriptions",
      "users",
      "sqlite_master",
    ]) {
      const refused = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/export?table=${encodeURIComponent(table)}`,
          { headers: { Cookie: session.cookiePair } },
        ),
        env,
      );
      expect(refused.status).toBe(400);
    }

    const exported: Record<string, unknown> = {};
    for (const table of EXPORT_TABLES) {
      const response = await app.fetch(
        new Request(`${LIVE_ORIGIN}/api/export?table=${table}`, {
          headers: { Cookie: session.cookiePair },
        }),
        env,
      );
      expect(response.status, table).toBe(200);
      exported[table] = (await response.json()) as unknown;
    }
    const serialized = JSON.stringify(exported);
    expect(serialized).toContain("500");
    for (const marker of [
      "refresh-fixture-marker",
      "access-fixture-marker",
      "push-fixture-marker",
      "p256dh-fixture-marker",
      "auth-fixture-marker",
      session.cookiePair.split("=")[1] ?? "",
    ]) {
      if (marker) expect(serialized).not.toContain(marker);
    }
    for (const field of [
      "refresh_token_enc",
      "access_token_enc",
      "endpoint",
      "p256dh",
      '"auth"',
      "id_hash",
      "state_hash",
      "verifier",
      "nonce",
    ]) {
      expect(serialized).not.toContain(field);
    }
  });
});
