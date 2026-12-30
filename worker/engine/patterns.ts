import {
  MS_PER_MINUTE,
  PATTERNS_BREAK_AFTER_MINUTES,
  PATTERNS_BREAK_BEFORE_MINUTES,
  PATTERNS_BUCKET_MIN,
  PATTERNS_COMPARISON_MIN,
  PATTERNS_SLEEP_SHORT_RATIO,
  PATTERNS_SUGGESTION_HIGH_EARLIER_MINUTES,
  PATTERNS_SUGGESTION_MAX_BLOCK,
  PATTERNS_SUGGESTION_MIN_BLOCK,
  PATTERNS_SUGGESTION_MIN_DAYS,
  PATTERNS_SUGGESTION_MIN_DIFFERENCE,
  PATTERNS_SUGGESTION_MIN_ELAPSED,
  PATTERNS_SUGGESTION_MIN_HIGH,
  PATTERNS_SUGGESTION_MIN_LOW,
  PATTERNS_SUGGESTION_ROUND_MINUTES,
  PATTERNS_TIME_BUCKET_HOURS,
  PATTERNS_WINDOW_DAYS,
  MS_PER_DAY,
} from "../../shared/constants";
import type { Bucket, PatternsView, Settings } from "../../shared/types";
import { localDate, localHour } from "../lib/time";

export interface PatternCheckin {
  id?: string;
  at: number;
  focus: number;
  source: string;
  spanId?: string | null;
  elapsedMin?: number | null;
  asleepMin?: number | null;
}

export interface PatternBreak {
  startedAt: number;
  endedAt: number | null;
}

export interface PatternsInput {
  now: number;
  settings: Pick<Settings, "timeZone" | "sleepNeedMin" | "baseBlockMin">;
  checkins: readonly PatternCheckin[];
  breaks: readonly PatternBreak[];
}

const TIME_LABELS = [
  "00–04",
  "04–08",
  "08–12",
  "12–16",
  "16–20",
  "20–24",
] as const;

const ELAPSED_LABELS = [
  "0–24 min",
  "25–49 min",
  "50–74 min",
  "75+ min",
] as const;

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) return null;
  return (low + high) / 2;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function bucketFor(
  label: string,
  values: readonly number[],
  minimum: number,
): Bucket {
  const n = values.length;
  const needed = Math.max(0, minimum - n);
  return {
    label,
    n,
    median: needed > 0 ? null : median(values),
    needed,
  };
}

function buildSuggestion(
  checkins: readonly PatternCheckin[],
  settings: Pick<Settings, "timeZone" | "baseBlockMin">,
): PatternsView["suggestion"] {
  const low: PatternCheckin[] = [];
  const high: PatternCheckin[] = [];
  for (const checkin of checkins) {
    if (checkin.spanId === null || checkin.spanId === undefined) continue;
    if (
      checkin.elapsedMin === null ||
      checkin.elapsedMin === undefined ||
      !Number.isFinite(checkin.elapsedMin) ||
      checkin.elapsedMin < PATTERNS_SUGGESTION_MIN_ELAPSED
    ) {
      continue;
    }
    if (checkin.focus === 1 || checkin.focus === 2) low.push(checkin);
    else if (checkin.focus === 4 || checkin.focus === 5) high.push(checkin);
  }
  if (
    low.length < PATTERNS_SUGGESTION_MIN_LOW ||
    high.length < PATTERNS_SUGGESTION_MIN_HIGH
  ) {
    return null;
  }
  const timeZone = settings.timeZone ?? "UTC";
  const lowDays = new Set(
    low.map((checkin) => localDate(checkin.at, timeZone)),
  );
  if (lowDays.size < PATTERNS_SUGGESTION_MIN_DAYS) return null;
  const lowElapsed = low.map((checkin) => checkin.elapsedMin as number);
  const highElapsed = high.map(
    (checkin) => checkin.elapsedMin as number,
  );
  const lowMedian = median(lowElapsed);
  const highMedian = median(highElapsed);
  if (lowMedian === null || highMedian === null) return null;
  if (
    highMedian >
    lowMedian - PATTERNS_SUGGESTION_HIGH_EARLIER_MINUTES
  ) {
    return null;
  }
  const rounded =
    Math.round(lowMedian / PATTERNS_SUGGESTION_ROUND_MINUTES) *
    PATTERNS_SUGGESTION_ROUND_MINUTES;
  const suggested = Math.max(
    PATTERNS_SUGGESTION_MIN_BLOCK,
    Math.min(PATTERNS_SUGGESTION_MAX_BLOCK, rounded),
  );
  if (
    Math.abs(suggested - settings.baseBlockMin) <
    PATTERNS_SUGGESTION_MIN_DIFFERENCE
  ) {
    return null;
  }
  return {
    baseBlockMin: settings.baseBlockMin,
    text: `Your low-focus ratings tend to come about ${suggested} minutes in. Try ${suggested}-minute blocks?`,
  };
}

export function buildPatterns(input: PatternsInput): PatternsView {
  const { now, settings } = input;
  const cutoff = now - PATTERNS_WINDOW_DAYS * MS_PER_DAY;
  const timeZone = settings.timeZone ?? "UTC";

  const checkins = input.checkins
    .filter(
      (checkin) =>
        checkin.source !== "nudge" &&
        Number.isFinite(checkin.at) &&
        checkin.at >= cutoff &&
        checkin.at <= now,
    )
    .sort((a, b) => a.at - b.at);

  const timeValues: number[][] = TIME_LABELS.map(() => []);
  for (const checkin of checkins) {
    const hour = localHour(checkin.at, timeZone);
    const index = Math.max(
      0,
      Math.min(
        TIME_LABELS.length - 1,
        Math.floor(hour / PATTERNS_TIME_BUCKET_HOURS),
      ),
    );
    timeValues[index]!.push(checkin.focus);
  }
  const byTime = TIME_LABELS.map((label, index) =>
    bucketFor(label, timeValues[index]!, PATTERNS_BUCKET_MIN),
  );

  const elapsedValues: number[][] = ELAPSED_LABELS.map(() => []);
  for (const checkin of checkins) {
    if (
      checkin.elapsedMin === null ||
      checkin.elapsedMin === undefined ||
      !Number.isFinite(checkin.elapsedMin) ||
      checkin.elapsedMin < 0
    ) {
      continue;
    }
    const elapsed = checkin.elapsedMin;
    const index =
      elapsed < 25 ? 0 : elapsed < 50 ? 1 : elapsed < 75 ? 2 : 3;
    elapsedValues[index]!.push(checkin.focus);
  }
  const byElapsed = ELAPSED_LABELS.map((label, index) =>
    bucketFor(label, elapsedValues[index]!, PATTERNS_BUCKET_MIN),
  );

  const shortSleepValues: number[] = [];
  const otherSleepValues: number[] = [];
  const shortThreshold =
    settings.sleepNeedMin * PATTERNS_SLEEP_SHORT_RATIO;
  for (const checkin of checkins) {
    if (
      checkin.asleepMin === null ||
      checkin.asleepMin === undefined ||
      !Number.isFinite(checkin.asleepMin)
    ) {
      continue;
    }
    if (checkin.asleepMin < shortThreshold) {
      shortSleepValues.push(checkin.focus);
    } else {
      otherSleepValues.push(checkin.focus);
    }
  }
  const sleep = {
    short: bucketFor("Short sleep", shortSleepValues, PATTERNS_COMPARISON_MIN),
    other: bucketFor("Other nights", otherSleepValues, PATTERNS_COMPARISON_MIN),
  };

  const used = new Set<number>();
  const changes: number[] = [];
  const beforeWindow = PATTERNS_BREAK_BEFORE_MINUTES * MS_PER_MINUTE;
  const afterWindow = PATTERNS_BREAK_AFTER_MINUTES * MS_PER_MINUTE;
  const finishedBreaks = input.breaks
    .filter(
      (span) =>
        span.endedAt !== null &&
        Number.isFinite(span.startedAt) &&
        Number.isFinite(span.endedAt) &&
        span.startedAt >= cutoff &&
        span.endedAt <= now &&
        span.endedAt >= span.startedAt,
    )
    .sort((a, b) => a.startedAt - b.startedAt);

  for (const span of finishedBreaks) {
    const start = span.startedAt;
    const end = span.endedAt as number;
    let beforeIndex = -1;
    for (let index = 0; index < checkins.length; index += 1) {
      if (used.has(index)) continue;
      const at = checkins[index]!.at;
      if (at >= start - beforeWindow && at < start) {
        if (
          beforeIndex === -1 ||
          at >= checkins[beforeIndex]!.at
        ) {
          beforeIndex = index;
        }
      }
    }
    let afterIndex = -1;
    for (let index = 0; index < checkins.length; index += 1) {
      if (used.has(index) || index === beforeIndex) continue;
      const at = checkins[index]!.at;
      if (at > end && at <= end + afterWindow) {
        if (
          afterIndex === -1 ||
          at < checkins[afterIndex]!.at
        ) {
          afterIndex = index;
        }
      }
    }
    if (beforeIndex === -1 || afterIndex === -1) continue;
    used.add(beforeIndex);
    used.add(afterIndex);
    changes.push(
      checkins[afterIndex]!.focus - checkins[beforeIndex]!.focus,
    );
  }
  const breakPairs = changes.length;
  const breakChange =
    breakPairs >= PATTERNS_COMPARISON_MIN
      ? round2(
          changes.reduce((sum, value) => sum + value, 0) / breakPairs,
        )
      : null;
  const breaks = {
    pairs: breakPairs,
    change: breakChange,
    needed: Math.max(0, PATTERNS_COMPARISON_MIN - breakPairs),
  };

  return {
    checkins: checkins.length,
    byTime,
    byElapsed,
    sleep,
    breaks,
    suggestion: buildSuggestion(checkins, settings),
  };
}
