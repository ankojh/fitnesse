import { describe, expect, it } from "vitest";
import {
  buildHeartRateChart,
  clockOffsetMs,
  correctedServerNow,
  elapsedMinutesSince,
  tickingElapsedMin,
} from "../src/lib/dashboard";

describe("dashboard helpers", () => {
  it("buckets heart rate into 5-minute medians and breaks the line at gaps over 10 minutes", () => {
    const chart = buildHeartRateChart([
      [0, 60, 1],
      [1, 62, 2],
      [4, 64, 0],
      [5, 70, 0],
      [6, 72, 1],
      [20, 80, 0],
      [21, 82, 0],
      [24, 84, 0],
    ]);
    expect(chart.buckets).toEqual([
      { offset: 0, hr: 62, steps: 3 },
      { offset: 5, hr: 71, steps: 1 },
      { offset: 20, hr: 82, steps: 0 },
    ]);
    expect(chart.segments.map((segment) => segment.map((bucket) => bucket.offset))).toEqual([
      [0, 5],
      [20],
    ]);
  });

  it("uses the server clock to correct elapsed time when the device clock changed", () => {
    const startedAt = 1_000_000;
    const serverNow = 1_000_000 + 30 * 60_000;
    const deviceNow = serverNow + 3 * 60 * 60_000;
    const offset = clockOffsetMs(serverNow, deviceNow);
    const corrected = correctedServerNow(deviceNow, offset);
    expect(corrected).toBe(serverNow);
    expect(elapsedMinutesSince(startedAt, corrected)).toBe(30);
    expect(
      tickingElapsedMin(
        { startedAt, elapsedMin: 30, ticking: true },
        corrected,
      ),
    ).toBe(30);
    expect(
      tickingElapsedMin(
        { startedAt, elapsedMin: 12, ticking: false },
        corrected,
      ),
    ).toBe(12);
  });
});
