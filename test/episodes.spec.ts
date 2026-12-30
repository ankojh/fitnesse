import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, MS_PER_MINUTE } from "../shared/constants";
import { breakNeed } from "../worker/engine/need";
import {
  currentEpisode,
  gapResets,
  movementResets,
  type EpisodeMinute,
  type EpisodeSpan,
} from "../worker/engine/episodes";

const DAY = "2026-12-30";
const SETTINGS = { ...DEFAULT_SETTINGS, timeZone: "UTC" };

function minuteAt(time: string): number {
  return Math.floor(Date.parse(`${DAY}T${time}:00Z`) / MS_PER_MINUTE);
}

function msAt(minute: number): number {
  return minute * MS_PER_MINUTE;
}

function quiet(start: string, end: string, steps = 0): EpisodeMinute[] {
  const rows: EpisodeMinute[] = [];
  for (let minute = minuteAt(start); minute <= minuteAt(end); minute += 1) {
    rows.push({ minute, steps });
  }
  return rows;
}

function blockSpan(
  id: string,
  start: string,
  overrides: Partial<EpisodeSpan> = {},
): EpisodeSpan {
  return {
    id,
    kind: "block",
    startedAt: msAt(minuteAt(start)),
    endedAt: null,
    endReason: null,
    targetMin: 50,
    ...overrides,
  };
}

describe("episodes", () => {
  it("quiet since 07:50, shift from 09:00: nothing at 09:00, first auto episode at 09:10 with 10 minutes", () => {
    const atNine = currentEpisode({
      now: msAt(minuteAt("09:00")),
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: quiet("07:50", "09:00"),
      spans: [],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(atNine).toBeNull();

    const atNineTen = currentEpisode({
      now: msAt(minuteAt("09:10")),
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: quiet("07:50", "09:10"),
      spans: [],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(atNineTen).not.toBeNull();
    expect(atNineTen?.kind).toBe("auto");
    expect(atNineTen?.startedAt).toBe(msAt(minuteAt("09:00")));
    expect(atNineTen?.elapsedMin).toBe(10);
    expect(atNineTen?.asOf).toBe(msAt(minuteAt("09:10")));
    expect(atNineTen?.ticking).toBe(false);
    expect(atNineTen?.targetMin).toBe(50);
    expect(atNineTen?.key).toBe(`a:${minuteAt("09:00")}`);
  });

  it("a walk that arrives late makes a block episode fall from 65 to 15 minutes and changes the key", () => {
    const span = blockSpan("block-1", "09:00");
    const walk = quiet("09:00", "09:44");
    for (let minute = minuteAt("09:45"); minute <= minuteAt("09:49"); minute += 1) {
      walk.push({ minute, steps: 40 });
    }
    walk.push(...quiet("09:50", "10:04"));
    const now = msAt(minuteAt("10:05"));
    const beforeWalk = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: quiet("09:00", "10:04"),
      spans: [span],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    const afterWalk = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: walk,
      spans: [span],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(beforeWalk?.kind).toBe("block");
    expect(beforeWalk?.elapsedMin).toBe(65);
    expect(beforeWalk?.key).toBe("b:block-1:0");
    expect(beforeWalk?.ticking).toBe(true);
    expect(afterWalk?.kind).toBe("block");
    expect(afterWalk?.startedAt).toBe(msAt(minuteAt("09:50")));
    expect(afterWalk?.elapsedMin).toBe(15);
    expect(afterWalk?.key).toBe(`b:block-1:${minuteAt("09:50")}`);
    expect(afterWalk?.key).not.toBe(beforeWalk?.key);
  });

  it("scattered slow steps do not reset; a 12-minute gap resets auto and not a block", () => {
    expect(
      movementResets(
        quiet("10:00", "10:04", 20),
      ),
    ).toEqual([]);

    const gapMinutes = [
      ...quiet("09:00", "09:05"),
      ...quiet("09:18", "09:28"),
    ];
    expect(gapResets(gapMinutes)).toEqual([minuteAt("09:18")]);

    const now = msAt(minuteAt("09:28"));
    const auto = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: gapMinutes,
      spans: [],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(auto?.kind).toBe("auto");
    expect(auto?.startedAt).toBe(msAt(minuteAt("09:18")));
    expect(auto?.elapsedMin).toBe(10);
    expect(auto?.key).toBe(`a:${minuteAt("09:18")}`);

    const block = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: gapMinutes,
      spans: [blockSpan("block-gap", "09:00")],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(block?.kind).toBe("block");
    expect(block?.startedAt).toBe(msAt(minuteAt("09:00")));
    expect(block?.elapsedMin).toBe(28);
    expect(block?.key).toBe("b:block-gap:0");
  });

  it("steps 31 minutes old give no auto episode, while a block still works with missing sitting and coverage not good", () => {
    const now = msAt(minuteAt("09:05"));
    const oldMinutes = quiet("08:00", "08:34");
    const auto = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: oldMinutes,
      spans: [],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(auto).toBeNull();

    const block = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: oldMinutes,
      spans: [blockSpan("block-old-steps", "09:00")],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(block?.kind).toBe("block");
    expect(block?.elapsedMin).toBe(5);

    const need = breakNeed({
      elapsedMin: block!.elapsedMin,
      targetMin: block!.targetMin,
      sittingMin: null,
      readinessScore: 75,
      sleepAsleepMin: 420,
      dayFocusedMin: 0,
      body: {
        minutes: [],
        episodeStartMinute: minuteAt("09:00"),
        nowMinute: minuteAt("09:05"),
        live: false,
        seated: null,
      },
    });
    expect(need.missing).toContain("sitting");
    expect(need.coverage).not.toBe("good");
  });

  it("finishing a block without moving starts no auto episode", () => {
    const now = msAt(minuteAt("09:50"));
    const episode = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: quiet("09:00", "09:50"),
      spans: [
        blockSpan("block-done", "09:00", {
          endedAt: msAt(minuteAt("09:30")),
          endReason: "done",
        }),
      ],
      lastNightSleepEnd: null,
      stepsGranted: true,
    });
    expect(episode).toBeNull();
  });

  it("a block with no band data at all becomes break with coverage timer_only", () => {
    const now = msAt(minuteAt("10:00"));
    const episode = currentEpisode({
      now,
      settings: SETTINGS,
      nextTargetMin: 50,
      minutes: [],
      spans: [blockSpan("block-no-data", "09:00")],
      lastNightSleepEnd: null,
      stepsGranted: false,
    });
    expect(episode?.kind).toBe("block");
    expect(episode?.elapsedMin).toBe(60);
    const need = breakNeed({
      elapsedMin: episode!.elapsedMin,
      targetMin: episode!.targetMin,
      sittingMin: null,
      readinessScore: null,
      sleepAsleepMin: null,
      dayFocusedMin: 0,
      body: {
        minutes: [],
        episodeStartMinute: minuteAt("09:00"),
        nowMinute: minuteAt("10:00"),
        live: false,
        seated: null,
      },
    });
    expect(need.level).toBe("break");
    expect(need.coverage).toBe("timer_only");
    expect(need.breakMin).toBe(10);
    expect(need.missing).toEqual(["sitting", "sleep"]);
  });
});
