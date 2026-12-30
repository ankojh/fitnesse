import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, MS_PER_HOUR } from "../shared/constants";
import type { NightPoint } from "../worker/health/source";
import { computeReadiness } from "../worker/engine/readiness";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const SETTINGS = { ...DEFAULT_SETTINGS, sleepNeedMin: 480, baseBlockMin: 50 };

function night(
  date: string,
  asleepMin: number,
  overrides: Partial<NightPoint> = {},
): NightPoint {
  return {
    date,
    sleepStart: Date.parse(`${date}T00:00:00Z`) - 7.5 * MS_PER_HOUR,
    sleepEnd: Date.parse(`${date}T07:00:00Z`),
    asleepMin,
    awakeMin: 20,
    ...overrides,
  };
}

describe("computeReadiness", () => {
  it("matches the worked example (score 80, block 60)", () => {
    const result = computeReadiness(
      [
        night("2026-12-30", 420),
        night("2026-12-29", 480),
        night("2026-12-28", 480),
      ],
      SETTINGS,
      NOW,
    );
    expect(result).not.toBeNull();
    expect(result?.score).toBe(80);
    expect(result?.band).toBe("high");
    expect(result?.blockMin).toBe(60);
    expect(result?.parts.find((part) => part.key === "sleep")?.score).toBe(75);
    expect(
      result?.parts.find((part) => part.key === "recent_sleep")?.score,
    ).toBe(91.67);
  });

  it("shortens the block for a 4.5 hour night", () => {
    const result = computeReadiness(
      [
        night("2026-12-30", 270),
        night("2026-12-29", 480),
        night("2026-12-28", 480),
      ],
      SETTINGS,
      NOW,
    );
    expect(result).not.toBeNull();
    expect(result?.blockMin).toBeLessThan(SETTINGS.baseBlockMin);
    expect(result?.blockMin).toBe(30);
  });

  it("returns null when the latest night is too old even though older nights exist", () => {
    const old = {
      ...night("2026-12-29", 480),
      sleepEnd: NOW - 21 * MS_PER_HOUR,
    };
    const older = {
      ...night("2026-12-27", 480),
      sleepEnd: NOW - 60 * MS_PER_HOUR,
    };
    expect(computeReadiness([old, older], SETTINGS, NOW)).toBeNull();
  });

  it("leaves out HRV and RHR with 6 baseline nights and includes them with 7", () => {
    const baselineDates = [
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
    ];
    const baseNights: NightPoint[] = baselineDates.map((date, index) =>
      night(date, 480, { hrvMs: 40 + index, rhr: 54 + (index % 2) }),
    );
    const scored = night("2026-12-30", 420, { hrvMs: 52, rhr: 55 });
    const withSix = computeReadiness(
      [scored, ...baseNights.slice(0, 6)],
      SETTINGS,
      NOW,
    );
    expect(withSix?.parts.some((part) => part.key === "hrv")).toBe(false);
    expect(withSix?.parts.some((part) => part.key === "rhr")).toBe(false);
    expect(withSix?.learning).toEqual({ nights: 6, needed: 7 });
    const withSeven = computeReadiness(
      [scored, ...baseNights],
      SETTINGS,
      NOW,
    );
    expect(withSeven?.parts.some((part) => part.key === "hrv")).toBe(true);
    expect(withSeven?.parts.some((part) => part.key === "rhr")).toBe(true);
    expect(withSeven?.learning).toBeNull();
  });

  it("marks a low SpO2 as unusual without changing the score", () => {
    const baseline = [
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
      "2026-12-27",
    ].map((date) => night(date, 480, { spo2Avg: 97 }));
    const normal = computeReadiness(
      [night("2026-12-30", 420, { spo2Avg: 97 }), ...baseline],
      SETTINGS,
      NOW,
    );
    const low = computeReadiness(
      [night("2026-12-30", 420, { spo2Avg: 93 }), ...baseline],
      SETTINGS,
      NOW,
    );
    expect(low?.score).toBe(normal?.score);
    const normalSpo2 = normal?.overnight.find((row) => row.key === "spo2");
    const lowSpo2 = low?.overnight.find((row) => row.key === "spo2");
    expect(normalSpo2?.unusual).toBe(false);
    expect(lowSpo2?.unusual).toBe(true);
    expect(lowSpo2?.value).toBe(93);
    expect(lowSpo2?.usual).toBe(97);
  });
});
