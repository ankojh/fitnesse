import { describe, expect, it } from "vitest";
import {
  computeRmssd,
  estimateBreathing,
  type RrPoint,
} from "../src/live/aggregate";
import {
  parseHeartRateMeasurement,
  type HeartRateMeasurement,
} from "../src/live/hrm";
import { ensureUser } from "../worker/db/users";
import { createApp } from "../worker/index";
import {
  ALLOWED_EMAIL,
  LIVE_ORIGIN,
  createFixtureSession,
  testEnv,
} from "./oauth-fixtures";

function dataView(bytes: number[]): DataView {
  return new DataView(Uint8Array.from(bytes).buffer);
}

describe("heart rate measurement parser", () => {
  const cases: {
    name: string;
    bytes: number[];
    expected: HeartRateMeasurement | null;
  }[] = [
    {
      name: "8-bit heart rate",
      bytes: [0x06, 72],
      expected: {
        heartRate: 72,
        contactSupported: true,
        contactDetected: true,
        energyExpended: null,
        rrIntervals: [],
      },
    },
    {
      name: "16-bit heart rate",
      bytes: [0x07, 0x4b, 0x00],
      expected: {
        heartRate: 75,
        contactSupported: true,
        contactDetected: true,
        energyExpended: null,
        rrIntervals: [],
      },
    },
    {
      name: "energy field present",
      bytes: [0x0e, 70, 0x34, 0x12],
      expected: {
        heartRate: 70,
        contactSupported: true,
        contactDetected: true,
        energyExpended: 4660,
        rrIntervals: [],
      },
    },
    {
      name: "two RR intervals",
      bytes: [0x16, 70, 0x00, 0x04, 0x00, 0x02],
      expected: {
        heartRate: 70,
        contactSupported: true,
        contactDetected: true,
        energyExpended: null,
        rrIntervals: [1000, 500],
      },
    },
    {
      name: "truncated buffer",
      bytes: [0x16, 70, 0x00],
      expected: null,
    },
  ];

  it.each(cases)("$name", ({ bytes, expected }) => {
    expect(parseHeartRateMeasurement(dataView(bytes))).toEqual(expected);
  });
});

describe("live aggregation", () => {
  it("computes RMSSD on a known series, ignores one false beat, and does not cross a gap", () => {
    const alternating: number[] = Array.from(
      { length: 160 },
      (_, index) => (index % 2 === 0 ? 1000 : 1040),
    );
    expect(computeRmssd(alternating)).toBeCloseTo(40, 5);

    const withFalseBeat = [...alternating];
    withFalseBeat.splice(80, 0, 1600);
    expect(computeRmssd(withFalseBeat)).toBeCloseTo(40, 5);

    const steppedWithFalseBeat = [
      ...Array.from({ length: 80 }, () => 800),
      1600,
      ...Array.from({ length: 80 }, () => 1200),
    ];
    expect(computeRmssd(steppedWithFalseBeat)).toBeCloseTo(0, 5);

    const acrossGap = [
      Array.from({ length: 80 }, () => 800),
      Array.from({ length: 80 }, () => 1200),
    ];
    expect(computeRmssd(acrossGap)).toBeCloseTo(0, 5);
  });

  it("estimates breathing at 15 from a 0.25 Hz series and returns null for noise", () => {
    const breathingPoints: RrPoint[] = [];
    let time = 0;
    while (time < 125_000) {
      const seconds = time / 1000;
      const rr =
        800 + 140 * Math.sin(2 * Math.PI * 0.25 * seconds);
      time += rr;
      breathingPoints.push({ at: time, ms: rr, segment: 0 });
    }
    const estimate = estimateBreathing(breathingPoints);
    expect(estimate).not.toBeNull();
    expect(Math.abs(estimate! - 15)).toBeLessThanOrEqual(1);

    let seed = 123456789;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const noisePoints: RrPoint[] = [];
    let noiseTime = 0;
    while (noiseTime < 125_000) {
      const rr = 650 + 300 * random();
      noiseTime += rr;
      noisePoints.push({ at: noiseTime, ms: rr, segment: 0 });
    }
    expect(estimateBreathing(noisePoints)).toBeNull();
  });

  it("refuses out-of-range and future minutes and never overwrites cloud columns", async () => {
    const env = testEnv();
    const userId = "live-route-fixture";
    const session = await createFixtureSession(env, userId, ALLOWED_EMAIL);
    await ensureUser(env.DB, userId, null);
    const app = createApp();
    const currentMinute = Math.floor(Date.now() / 60_000);
    const minute = currentMinute - 1;
    await env.DB.prepare(
      `INSERT INTO minutes (user_id, minute, hr, steps)
       VALUES (?1, ?2, 65, 12)`,
    )
      .bind(userId, minute)
      .run();

    const post = async (body: unknown): Promise<Response> =>
      await app.fetch(
        new Request(`${LIVE_ORIGIN}/api/live`, {
          method: "POST",
          headers: {
            Cookie: session.cookiePair,
            Origin: LIVE_ORIGIN,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        env,
      );

    const valid = await post({
      minutes: [
        { minute, hr: 120, rmssd: 42.5, resp: 14 },
      ],
    });
    expect(valid.status).toBe(200);
    const view = (await valid.json()) as {
      signals: { live: boolean };
    };
    expect(view.signals.live).toBe(true);
    const row = await env.DB.prepare(
      `SELECT hr, steps, live_hr, live_rmssd, live_resp
       FROM minutes WHERE user_id = ?1 AND minute = ?2`,
    )
      .bind(userId, minute)
      .first<{
        hr: number;
        steps: number;
        live_hr: number;
        live_rmssd: number;
        live_resp: number;
      }>();
    expect(row).toEqual({
      hr: 65,
      steps: 12,
      live_hr: 120,
      live_rmssd: 42.5,
      live_resp: 14,
    });
    const through = await env.DB.prepare(
      "SELECT live_through_minute FROM sync_state WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{ live_through_minute: number | null }>();
    expect(through?.live_through_minute).toBe(minute);

    const invalidBodies: unknown[] = [
      {
        minutes: [
          { minute: currentMinute + 1, hr: 80, rmssd: null, resp: null },
        ],
      },
      {
        minutes: [
          { minute: currentMinute - 61, hr: 80, rmssd: null, resp: null },
        ],
      },
      {
        minutes: [
          { minute, hr: 29, rmssd: null, resp: null },
        ],
      },
      {
        minutes: [
          { minute, hr: 221, rmssd: null, resp: null },
        ],
      },
      {
        minutes: [
          { minute, hr: 80, rmssd: 0.5, resp: null },
        ],
      },
      {
        minutes: [
          { minute, hr: 80, rmssd: null, resp: 36 },
        ],
      },
      {
        minutes: Array.from({ length: 31 }, (_, offset) => ({
          minute: currentMinute - 1 - offset,
          hr: 80,
          rmssd: null,
          resp: null,
        })),
      },
    ];
    for (const body of invalidBodies) {
      const response = await post(body);
      expect(response.status).toBe(400);
    }
    const after = await env.DB.prepare(
      `SELECT hr, steps, live_hr, live_rmssd, live_resp
       FROM minutes WHERE user_id = ?1 AND minute = ?2`,
    )
      .bind(userId, minute)
      .first<{
        hr: number;
        steps: number;
        live_hr: number;
        live_rmssd: number;
        live_resp: number;
      }>();
    expect(after).toEqual(row);
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM minutes WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
    const throughAfter = await env.DB.prepare(
      "SELECT live_through_minute FROM sync_state WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{ live_through_minute: number | null }>();
    expect(throughAfter?.live_through_minute).toBe(minute);
  });
});
