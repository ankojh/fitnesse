import { describe, expect, it } from "vitest";
import { NEED_BODY_WEIGHT } from "../shared/constants";
import {
  breakNeed,
  type BodyInput,
  type BodyMinute,
} from "../worker/engine/need";

function emptyBody(nowMinute = 0): BodyInput {
  return {
    minutes: [],
    episodeStartMinute: 0,
    nowMinute,
    live: false,
    seated: null,
  };
}

describe("breakNeed", () => {
  it.each([
    { elapsed: 10, p: 0.03, level: "steady" },
    { elapsed: 25, p: 0.1, level: "steady" },
    { elapsed: 50, p: 0.45, level: "fading" },
    { elapsed: 60, p: 0.65, level: "break" },
    { elapsed: 70, p: 0.81, level: "break" },
  ])(
    "matches the reference row at $elapsed minutes",
    ({ elapsed, p, level }) => {
      const result = breakNeed({
        elapsedMin: elapsed,
        targetMin: 50,
        sittingMin: elapsed,
        readinessScore: 75,
        sleepAsleepMin: 420,
        dayFocusedMin: 0,
        body: emptyBody(),
      });
      expect(result.p).toBe(p);
      expect(result.level).toBe(level);
    },
  );

  it("gives 0.27 at 35 minutes with maximum body", () => {
    const minutes: BodyMinute[] = [];
    for (let minute = 0; minute <= 34; minute += 1) {
      minutes.push({
        minute,
        hr: minute <= 20 ? 60 : 69,
        steps: 0,
      });
    }
    const result = breakNeed({
      elapsedMin: 35,
      targetMin: 50,
      sittingMin: 35,
      readinessScore: 75,
      sleepAsleepMin: 420,
      dayFocusedMin: 0,
      body: {
        minutes,
        episodeStartMinute: 0,
        nowMinute: 35,
        live: false,
        seated: { seatedHr: 60, seatedScale: 3 },
      },
    });
    expect(result.p).toBe(0.27);
    expect(result.level).toBe("steady");
    const bodyReason = result.reasons.find((reason) => reason.key === "body");
    expect(bodyReason?.impact).toBeCloseTo(NEED_BODY_WEIGHT, 10);
  });

  it("caps all body signals together at 0.4 even when every signal is extreme", () => {
    const minutes: BodyMinute[] = [];
    for (let minute = 0; minute <= 59; minute += 1) {
      minutes.push({
        minute,
        hr: minute <= 20 ? 60 : 69,
        steps: 0,
        rmssd: minute >= 5 && minute <= 20 ? 10 : minute >= 45 ? 100 : 10,
      });
    }
    const result = breakNeed({
      elapsedMin: 60,
      targetMin: 50,
      sittingMin: 60,
      readinessScore: 75,
      sleepAsleepMin: 420,
      dayFocusedMin: 0,
      body: {
        minutes,
        episodeStartMinute: 0,
        nowMinute: 60,
        live: true,
        seated: { seatedHr: 60, seatedScale: 3 },
      },
    });
    const bodyReasons = result.reasons.filter((reason) => reason.key === "body");
    expect(bodyReasons).toHaveLength(1);
    expect(bodyReasons[0]?.impact).toBeLessThanOrEqual(NEED_BODY_WEIGHT + 1e-9);
    expect(bodyReasons[0]?.impact).toBeCloseTo(NEED_BODY_WEIGHT, 10);
  });
});
