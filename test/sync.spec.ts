import { describe, expect, it } from "vitest";
import {
  MS_PER_DAY,
  MS_PER_MINUTE,
  SYNC_FAST_INTERVAL_MINUTES,
  SYNC_LEASE_MINUTES,
} from "../shared/constants";
import type { ScopeGroup } from "../shared/types";
import { encrypt } from "../worker/auth/crypto";
import { HEALTH_SCOPE_BY_GROUP } from "../worker/auth/google";
import { getSyncParts, getSyncState } from "../worker/db/sync";
import { upsertHeartRate, upsertNights, upsertSteps } from "../worker/db/minutes";
import { ensureUser } from "../worker/db/users";
import type { Env } from "../worker/env";
import { GoogleSource } from "../worker/health/google-source";
import type { HealthSource, MinutePoint } from "../worker/health/source";
import { syncStep } from "../worker/health/sync";
import { FAKE_TOKEN_KEY, testEnv } from "./oauth-fixtures";

const NOW = Date.parse("2026-12-30T19:10:00Z");
const NOW_MINUTE = Math.floor(NOW / MS_PER_MINUTE);
const FUTURE = NOW + 10 * MS_PER_DAY;

async function setAllPartsFuture(env: Env, userId: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE sync_parts SET due_at = ?2 WHERE user_id = ?1",
  )
    .bind(userId, FUTURE)
    .run();
}

async function setPart(
  env: Env,
  userId: string,
  part: string,
  fields: {
    dueAt?: number;
    failCount?: number;
    lastOkAt?: number | null;
    lastError?: string | null;
    cursor?: number | null;
    rangeEnd?: number | null;
  },
): Promise<void> {
  const entries: [string, unknown][] = [];
  if (fields.dueAt !== undefined) entries.push(["due_at", fields.dueAt]);
  if (fields.failCount !== undefined) entries.push(["fail_count", fields.failCount]);
  if (fields.lastOkAt !== undefined) entries.push(["last_ok_at", fields.lastOkAt]);
  if (fields.lastError !== undefined) entries.push(["last_error", fields.lastError]);
  if (fields.cursor !== undefined) entries.push(["cursor", fields.cursor]);
  if (fields.rangeEnd !== undefined) entries.push(["range_end", fields.rangeEnd]);
  if (entries.length === 0) return;
  const sets = entries.map(([column], index) => `${column} = ?${index + 3}`);
  await env.DB.prepare(
    `UPDATE sync_parts SET ${sets.join(", ")} WHERE user_id = ?1 AND part = ?2`,
  )
    .bind(userId, part, ...entries.map(([, value]) => value))
    .run();
}

async function upsertPartRange(
  env: Env,
  userId: string,
  part: string,
  dueAt: number,
  cursor: number,
  rangeEnd: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(user_id, part) DO UPDATE SET
       due_at = excluded.due_at, cursor = excluded.cursor, range_end = excluded.range_end,
       fail_count = 0, last_error = NULL`,
  )
    .bind(userId, part, dueAt, cursor, rangeEnd)
    .run();
}

async function setThrough(
  env: Env,
  userId: string,
  through: { hr?: number; steps?: number },
): Promise<void> {
  await env.DB.prepare(
    "UPDATE sync_state SET hr_through_minute = COALESCE(?2, hr_through_minute), steps_through_minute = COALESCE(?3, steps_through_minute) WHERE user_id = ?1",
  )
    .bind(userId, through.hr ?? null, through.steps ?? null)
    .run();
}

async function createConnectedUser(
  env: Env,
  userId: string,
  scopes: string,
  now: number,
): Promise<void> {
  await ensureUser(env.DB, userId, null);
  const refreshEnc = await encrypt("fixture-refresh-token", userId, FAKE_TOKEN_KEY);
  const accessEnc = await encrypt("fixture-access-token", userId, FAKE_TOKEN_KEY);
  await env.DB.prepare(
    `INSERT INTO connections
      (user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at)
     VALUES (?1, 1, 'health-fixture', ?2, ?3, ?4, ?5, 'active', 1, 1)
     ON CONFLICT(user_id) DO UPDATE SET
       refresh_token_enc = excluded.refresh_token_enc,
       access_token_enc = excluded.access_token_enc,
       access_expires_at = excluded.access_expires_at,
       scopes = excluded.scopes,
       status = 'active'`,
  )
    .bind(userId, refreshEnc, accessEnc, now + 3_600_000, scopes)
    .run();
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("sync", () => {
  it("upserts minutes idempotently and fills a late heart rate without touching steps", async () => {
    const env = testEnv();
    const userId = "sync-upsert-fixture";
    await ensureUser(env.DB, userId, null);
    await env.DB.prepare(
      "UPDATE sync_state SET lock_token = ?2, locked_until = ?3 WHERE user_id = ?1",
    )
      .bind(userId, "lease-upsert", NOW + 60_000)
      .run();

    const hrBatch = [
      { minute: 1000, hr: 70.04 },
      { minute: 1001, hr: 68.26 },
    ];
    expect(await upsertHeartRate(env.DB, userId, "lease-upsert", hrBatch)).toBe(2);
    expect(await upsertHeartRate(env.DB, userId, "lease-upsert", hrBatch)).toBe(0);

    const rounded = await env.DB.prepare(
      "SELECT hr FROM minutes WHERE user_id = ?1 AND minute = ?2",
    )
      .bind(userId, 1000)
      .first<{ hr: number }>();
    expect(rounded?.hr).toBe(70);

    expect(
      await upsertSteps(env.DB, userId, "lease-upsert", [
        { minute: 1002, steps: 12 },
      ]),
    ).toBe(1);
    expect(
      await upsertSteps(env.DB, userId, "lease-upsert", [
        { minute: 1002, steps: 12 },
      ]),
    ).toBe(0);
    expect(
      await upsertHeartRate(env.DB, userId, "lease-upsert", [
        { minute: 1002, hr: 71.25 },
      ]),
    ).toBe(1);
    const filled = await env.DB.prepare(
      "SELECT hr, steps FROM minutes WHERE user_id = ?1 AND minute = ?2",
    )
      .bind(userId, 1002)
      .first<{ hr: number; steps: number }>();
    expect(filled?.hr).toBe(71.3);
    expect(filled?.steps).toBe(12);

    const night = {
      date: "2026-12-29",
      sleepStart: Date.parse("2026-12-28T23:30:00Z"),
      sleepEnd: Date.parse("2026-12-29T07:00:00Z"),
      asleepMin: 420,
      awakeMin: 20,
      hrvMs: 45,
    };
    expect(await upsertNights(env.DB, userId, "lease-upsert", [night], NOW)).toBe(1);
    expect(await upsertNights(env.DB, userId, "lease-upsert", [night], NOW)).toBe(0);
    expect(
      await upsertNights(
        env.DB,
        userId,
        "lease-upsert",
        [{ date: night.date, sleepStart: night.sleepStart, sleepEnd: night.sleepEnd, rhr: 56 }],
        NOW,
      ),
    ).toBe(1);
    const storedNight = await env.DB.prepare(
      "SELECT sleep_start, asleep_min, hrv_ms, rhr FROM nights WHERE user_id = ?1 AND date = ?2",
    )
      .bind(userId, night.date)
      .first<{
        sleep_start: number;
        asleep_min: number;
        hrv_ms: number;
        rhr: number;
      }>();
    expect(storedNight?.asleep_min).toBe(420);
    expect(storedNight?.hrv_ms).toBe(45);
    expect(storedNight?.rhr).toBe(56);
  });

  it.each(["500", "non-json", "second-page"] as const)(
    "keeps watermark and cursor unchanged on %s and still runs the other parts",
    async (scenario) => {
      const env = testEnv();
      const userId = `sync-failure-${scenario}`;
      const scopes = [
        "openid",
        HEALTH_SCOPE_BY_GROUP.vitals,
        HEALTH_SCOPE_BY_GROUP.activity,
      ].join(" ");
      await createConnectedUser(env, userId, scopes, NOW);
      await setAllPartsFuture(env, userId);
      await setThrough(env, userId, { hr: NOW_MINUTE - 10, steps: NOW_MINUTE - 10 });
      await setPart(env, userId, "hr", { dueAt: NOW });
      await setPart(env, userId, "steps", { dueAt: NOW });
      const cursor = (NOW_MINUTE - 60) * MS_PER_MINUTE;
      const rangeEnd = (NOW_MINUTE - 50) * MS_PER_MINUTE;
      await upsertPartRange(env, userId, "minutes_backfill", NOW, cursor, rangeEnd);

      const fetchImpl: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("Bearer fixture-access-token");
        if (url.includes("/dataTypes/heart-rate/dataPoints:rollUp")) {
          if (scenario === "500") {
            return new Response(JSON.stringify({ error: { message: "boom" } }), {
              status: 500,
            });
          }
          if (scenario === "non-json") {
            return new Response("not json", {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          const body = JSON.parse(
            typeof init?.body === "string" ? init.body : "{}",
          ) as { pageToken?: string };
          if (!body.pageToken) {
            return Response.json({
              rollupDataPoints: [
                {
                  startTime: new Date((NOW_MINUTE - 5) * MS_PER_MINUTE).toISOString(),
                  heartRate: { beatsPerMinuteAvg: 70 },
                },
              ],
              nextPageToken: "second-page",
            });
          }
          return new Response(JSON.stringify({ error: { message: "boom" } }), {
            status: 500,
          });
        }
        if (url.includes("/dataTypes/steps/dataPoints:rollUp")) {
          return Response.json({
            rollupDataPoints: [
              {
                startTime: new Date((NOW_MINUTE - 5) * MS_PER_MINUTE).toISOString(),
                steps: { countSum: "0" },
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      const source = new GoogleSource({
        env,
        userId,
        scopes,
        fetchImpl,
        now: NOW,
      });
      await syncStep(env, userId, NOW, source);

      const parts = await getSyncParts(env.DB, userId);
      const hrPart = parts.find((part) => part.part === "hr");
      const stepsPart = parts.find((part) => part.part === "steps");
      const backfillPart = parts.find((part) => part.part === "minutes_backfill");
      const expectedError = scenario === "non-json" ? "invalid_json" : "http_500";
      expect(hrPart?.last_error).toBe(expectedError);
      expect(hrPart?.fail_count).toBe(1);
      expect(hrPart?.due_at).toBe(NOW + 5 * MS_PER_MINUTE);
      expect(backfillPart?.last_error).toBe(expectedError);
      expect(backfillPart?.fail_count).toBe(1);
      expect(backfillPart?.due_at).toBe(NOW + 5 * MS_PER_MINUTE);
      expect(backfillPart?.cursor).toBe(cursor);
      expect(backfillPart?.range_end).toBe(rangeEnd);
      expect(stepsPart?.last_error).toBeNull();
      expect(stepsPart?.fail_count).toBe(0);
      expect(stepsPart?.last_ok_at).toBe(NOW);

      const state = await getSyncState(env.DB, userId);
      expect(state?.hr_through_minute).toBe(NOW_MINUTE - 10);
      expect(state?.steps_through_minute).toBe(NOW_MINUTE - 5);
      expect(state?.lock_token).toBeNull();

      const rows = await env.DB.prepare(
        "SELECT minute, hr, steps FROM minutes WHERE user_id = ?1 ORDER BY minute",
      )
        .bind(userId)
        .all<{ minute: number; hr: number | null; steps: number | null }>();
      expect(rows.results).toEqual([
        { minute: NOW_MINUTE - 5, hr: null, steps: 0 },
      ]);
    },
  );

  it("holds the lease, lets an expired lease be taken over, and blocks the old holder", async () => {
    const env = testEnv();
    const userId = "sync-lease-fixture";
    await ensureUser(env.DB, userId, null);
    await setAllPartsFuture(env, userId);
    await setPart(env, userId, "hr", { dueAt: NOW });

    const called1 = deferred<void>();
    const first = deferred<MinutePoint[]>();
    const source1: HealthSource = {
      granted: new Set<ScopeGroup>(["vitals"]),
      heartRate: () => {
        called1.resolve();
        return first.promise;
      },
      steps: async () => [],
      nights: async () => [],
      device: async () => null,
    };
    const run1 = syncStep(env, userId, NOW, source1);
    await called1.promise;

    const stateHeld = await getSyncState(env.DB, userId);
    const token1 = stateHeld?.lock_token;
    expect(token1).toBeTruthy();
    expect(stateHeld?.locked_until).toBe(
      NOW + SYNC_LEASE_MINUTES * MS_PER_MINUTE,
    );

    let secondCalls = 0;
    const source2: HealthSource = {
      granted: new Set<ScopeGroup>(["vitals"]),
      heartRate: async () => {
        secondCalls += 1;
        return [];
      },
      steps: async () => [],
      nights: async () => [],
      device: async () => null,
    };
    await syncStep(env, userId, NOW + 30_000, source2);
    expect(secondCalls).toBe(0);
    const afterBlocked = await getSyncState(env.DB, userId);
    expect(afterBlocked?.lock_token).toBe(token1);
    expect(afterBlocked?.last_attempt_at).toBe(NOW);

    const calledTakeover = deferred<void>();
    const takeoverResult = deferred<MinutePoint[]>();
    const sourceTakeover: HealthSource = {
      granted: new Set<ScopeGroup>(["vitals"]),
      heartRate: () => {
        calledTakeover.resolve();
        return takeoverResult.promise;
      },
      steps: async () => [],
      nights: async () => [],
      device: async () => null,
    };
    const takeoverNow = NOW + SYNC_LEASE_MINUTES * MS_PER_MINUTE + 1;
    const runTakeover = syncStep(env, userId, takeoverNow, sourceTakeover);
    await calledTakeover.promise;
    const stateTaken = await getSyncState(env.DB, userId);
    const token2 = stateTaken?.lock_token;
    expect(token2).toBeTruthy();
    expect(token2).not.toBe(token1);

    first.resolve([{ minute: NOW_MINUTE - 20, hr: 66 }]);
    await run1;

    const afterOld = await getSyncState(env.DB, userId);
    expect(afterOld?.lock_token).toBe(token2);
    const oldRow = await env.DB.prepare(
      "SELECT hr FROM minutes WHERE user_id = ?1 AND minute = ?2",
    )
      .bind(userId, NOW_MINUTE - 20)
      .first();
    expect(oldRow).toBeNull();
    const oldPart = (await getSyncParts(env.DB, userId)).find(
      (part) => part.part === "hr",
    );
    expect(oldPart?.last_ok_at).toBeNull();

    takeoverResult.resolve([{ minute: NOW_MINUTE - 10, hr: 72 }]);
    await runTakeover;
    const finalState = await getSyncState(env.DB, userId);
    expect(finalState?.lock_token).toBeNull();
    expect(finalState?.hr_through_minute).toBe(NOW_MINUTE - 10);
    const finalRow = await env.DB.prepare(
      "SELECT hr FROM minutes WHERE user_id = ?1 AND minute = ?2",
    )
      .bind(userId, NOW_MINUTE - 10)
      .first<{ hr: number }>();
    expect(finalRow?.hr).toBe(72);
  });

  it("writes nothing when a sync finishes after its user was deleted", async () => {
    const env = testEnv();
    const userId = "sync-delete-fixture";
    await ensureUser(env.DB, userId, null);
    await setAllPartsFuture(env, userId);
    await setPart(env, userId, "hr", { dueAt: NOW });

    const source: HealthSource = {
      granted: new Set<ScopeGroup>(["vitals"]),
      heartRate: async () => {
        await env.DB.prepare("DELETE FROM users WHERE id = ?1")
          .bind(userId)
          .run();
        return [{ minute: NOW_MINUTE - 5, hr: 70 }];
      },
      steps: async () => [],
      nights: async () => [],
      device: async () => null,
    };
    await expect(syncStep(env, userId, NOW, source)).resolves.toBeUndefined();

    const counts = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE id = ?1) AS users,
         (SELECT COUNT(*) FROM minutes WHERE user_id = ?1) AS minutes,
         (SELECT COUNT(*) FROM nights WHERE user_id = ?1) AS nights,
         (SELECT COUNT(*) FROM sync_state WHERE user_id = ?1) AS state,
         (SELECT COUNT(*) FROM sync_parts WHERE user_id = ?1) AS parts`,
    )
      .bind(userId)
      .first<{
        users: number;
        minutes: number;
        nights: number;
        state: number;
        parts: number;
      }>();
    expect(counts).toEqual({
      users: 0,
      minutes: 0,
      nights: 0,
      state: 0,
      parts: 0,
    });
  });

  it("reads sleep across pages, ignores a nap-only day, and dates UTC+9 sleep and SpO2 correctly", async () => {
    const env = testEnv();
    const userId = "sync-sleep-fixture";
    const scopes = [
      "openid",
      HEALTH_SCOPE_BY_GROUP.sleep,
      HEALTH_SCOPE_BY_GROUP.vitals,
    ].join(" ");
    await createConnectedUser(env, userId, scopes, NOW);

    const napPoint = {
      sleep: {
        interval: {
          startTime: "2026-12-30T03:00:00Z",
          endTime: "2026-12-30T04:00:00Z",
          endUtcOffset: "32400s",
        },
        metadata: { nap: true, mainSleep: false },
        summary: { minutesAsleep: "55", minutesAwake: "5" },
      },
    };
    const mainPoint = {
      sleep: {
        interval: {
          startTime: "2026-12-29T14:30:00Z",
          endTime: "2026-12-29T22:00:00Z",
          endUtcOffset: "32400s",
        },
        metadata: { mainSleep: true, nap: false },
        summary: { minutesAsleep: "420", minutesAwake: "20" },
      },
    };

    let onlyNap = false;
    const sleepRequests: URL[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      );
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer fixture-access-token");
      if (url.pathname.includes("/dataTypes/sleep/dataPoints:reconcile")) {
        sleepRequests.push(url);
        const filter = url.searchParams.get("filter") ?? "";
        expect(filter).toContain(
          'sleep.interval.civil_end_time >= "2026-12-30"',
        );
        expect(filter).toContain(
          'sleep.interval.civil_end_time < "2026-12-31"',
        );
        expect(url.searchParams.get("pageSize")).toBe("25");
        expect(url.searchParams.get("dataSourceFamily")).toBe(
          "users/me/dataSourceFamilies/google-wearables",
        );
        if (onlyNap) return Response.json({ dataPoints: [napPoint] });
        if (!url.searchParams.get("pageToken")) {
          return Response.json({
            dataPoints: [napPoint],
            nextPageToken: "sleep-page-2",
          });
        }
        expect(url.searchParams.get("pageToken")).toBe("sleep-page-2");
        return Response.json({ dataPoints: [mainPoint] });
      }
      const filter = url.searchParams.get("filter") ?? "";
      if (url.pathname.includes("/dataTypes/daily-heart-rate-variability/")) {
        expect(filter).toContain(
          'daily_heart_rate_variability.date >= "2026-12-30"',
        );
        expect(filter).toContain(
          'daily_heart_rate_variability.date < "2026-12-31"',
        );
        return Response.json({
          dataPoints: [
            {
              dailyHeartRateVariability: {
                date: { year: 2026, month: 12, day: 30 },
                averageHeartRateVariabilityMilliseconds: 48.5,
              },
            },
          ],
        });
      }
      if (url.pathname.includes("/dataTypes/daily-resting-heart-rate/")) {
        expect(filter).toContain(
          'daily_resting_heart_rate.date >= "2026-12-30"',
        );
        return Response.json({
          dataPoints: [
            {
              dailyRestingHeartRate: {
                date: { year: 2026, month: 12, day: 30 },
                beatsPerMinute: "56",
              },
            },
          ],
        });
      }
      if (url.pathname.includes("/dataTypes/daily-respiratory-rate/")) {
        expect(filter).toContain(
          'daily_respiratory_rate.date >= "2026-12-30"',
        );
        return Response.json({
          dataPoints: [
            {
              dailyRespiratoryRate: {
                date: { year: 2026, month: 12, day: 30 },
                breathsPerMinute: 14.4,
              },
            },
          ],
        });
      }
      if (url.pathname.includes("/dataTypes/daily-oxygen-saturation/")) {
        expect(filter).toContain(
          'daily_oxygen_saturation.date >= "2026-12-29"',
        );
        expect(filter).toContain(
          'daily_oxygen_saturation.date < "2027-01-01"',
        );
        return Response.json({
          dataPoints: [
            {
              dailyOxygenSaturation: {
                date: { year: 2026, month: 12, day: 29 },
                averagePercentage: 97.2,
              },
            },
          ],
        });
      }
      if (url.pathname.includes("/dataTypes/daily-sleep-temperature-derivations/")) {
        expect(filter).toContain(
          'daily_sleep_temperature_derivations.date >= "2026-12-30"',
        );
        return Response.json({
          dataPoints: [
            {
              dailySleepTemperatureDerivations: {
                date: { year: 2026, month: 12, day: 30 },
                nightlyTemperatureCelsius: 36.6,
                baselineTemperatureCelsius: 36.4,
                relativeNightlyStddev30dCelsius: 0.32,
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url.toString()}`);
    };

    const source = new GoogleSource({
      env,
      userId,
      scopes,
      fetchImpl,
      now: NOW,
    });
    const nights = await source.nights("2026-12-30", "2026-12-30");
    expect(nights).toHaveLength(1);
    const night = nights[0]!;
    expect(night.date).toBe("2026-12-30");
    expect(night.sleepStart).toBe(Date.parse("2026-12-29T14:30:00Z"));
    expect(night.sleepEnd).toBe(Date.parse("2026-12-29T22:00:00Z"));
    expect(night.asleepMin).toBe(420);
    expect(night.awakeMin).toBe(20);
    expect(night.hrvMs).toBe(48.5);
    expect(night.rhr).toBe(56);
    expect(night.respRate).toBe(14.4);
    expect(night.spo2Avg).toBe(97.2);
    expect(night.tempDeltaC).toBeCloseTo(0.2, 5);
    expect(night.tempSdC).toBe(0.32);
    expect(sleepRequests).toHaveLength(2);
    expect(sleepRequests[1]?.searchParams.get("pageToken")).toBe(
      "sleep-page-2",
    );

    onlyNap = true;
    const napOnly = await source.nights("2026-12-30", "2026-12-30");
    expect(napOnly).toEqual([]);
  });

  it("starts watermarks from an empty state and does not refetch 24 hours for steps-only consent", async () => {
    const env = testEnv();

    const newUserId = "sync-new-fixture";
    await ensureUser(env.DB, newUserId, null);
    await setAllPartsFuture(env, newUserId);
    await setPart(env, newUserId, "hr", { dueAt: NOW });
    await setPart(env, newUserId, "steps", { dueAt: NOW });
    const hrCalls: [number, number][] = [];
    const stepCalls: [number, number][] = [];
    const newSource: HealthSource = {
      granted: new Set<ScopeGroup>(["vitals", "activity"]),
      heartRate: async (from, to) => {
        hrCalls.push([from, to]);
        return [
          { minute: to - 10, hr: 70 },
          { minute: to - 2, hr: 72 },
        ];
      },
      steps: async (from, to) => {
        stepCalls.push([from, to]);
        return [{ minute: to - 5, steps: 15 }];
      },
      nights: async () => [],
      device: async () => null,
    };
    await syncStep(env, newUserId, NOW, newSource);
    expect(hrCalls).toEqual([[NOW_MINUTE - 60, NOW_MINUTE]]);
    expect(stepCalls).toEqual([[NOW_MINUTE - 60, NOW_MINUTE]]);
    const newState = await getSyncState(env.DB, newUserId);
    expect(newState?.hr_through_minute).toBe(NOW_MINUTE - 2);
    expect(newState?.steps_through_minute).toBe(NOW_MINUTE - 5);

    const stepsOnlyId = "sync-steps-only-fixture";
    await ensureUser(env.DB, stepsOnlyId, null);
    await setAllPartsFuture(env, stepsOnlyId);
    await setPart(env, stepsOnlyId, "hr", { dueAt: NOW });
    await setPart(env, stepsOnlyId, "steps", { dueAt: NOW });
    let heartCalls = 0;
    const stepsOnlyCalls: [number, number][] = [];
    const stepsOnlySource: HealthSource = {
      granted: new Set<ScopeGroup>(["activity"]),
      heartRate: async () => {
        heartCalls += 1;
        return [];
      },
      steps: async (from, to) => {
        stepsOnlyCalls.push([from, to]);
        return [{ minute: to - 4, steps: 20 }];
      },
      nights: async () => [],
      device: async () => null,
    };
    await syncStep(env, stepsOnlyId, NOW, stepsOnlySource);
    expect(heartCalls).toBe(0);
    expect(stepsOnlyCalls).toEqual([[NOW_MINUTE - 60, NOW_MINUTE]]);
    let state = await getSyncState(env.DB, stepsOnlyId);
    expect(state?.hr_through_minute).toBeNull();
    expect(state?.steps_through_minute).toBe(NOW_MINUTE - 4);
    let parts = await getSyncParts(env.DB, stepsOnlyId);
    expect(parts.find((part) => part.part === "hr")?.last_error).toBe(
      "not_granted",
    );

    const secondNow = NOW + SYNC_FAST_INTERVAL_MINUTES * MS_PER_MINUTE;
    const secondMinute = Math.floor(secondNow / MS_PER_MINUTE);
    await syncStep(env, stepsOnlyId, secondNow, stepsOnlySource);
    expect(heartCalls).toBe(0);
    expect(stepsOnlyCalls).toHaveLength(2);
    expect(stepsOnlyCalls[1]).toEqual([NOW_MINUTE - 4 - 30, secondMinute]);
    expect(stepsOnlyCalls[1]?.[0]).not.toBe(secondMinute - 24 * 60);
    state = await getSyncState(env.DB, stepsOnlyId);
    expect(state?.steps_through_minute).toBe(secondMinute - 4);
    parts = await getSyncParts(env.DB, stepsOnlyId);
    expect(parts.find((part) => part.part === "steps")?.last_error).toBeNull();
  });
});
