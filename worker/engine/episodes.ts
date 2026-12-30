import {
  AUTO_EPISODE_MIN_MINUTES,
  BLOCK_TIMEOUT_MINUTES,
  BREAK_TIMEOUT_MINUTES,
  GAP_RESET_MINUTES,
  MOVEMENT_RESET_MINUTES,
  MOVEMENT_RESET_STEPS,
  MS_PER_MINUTE,
  STEPS_MAX_AGE_MINUTES,
} from "../../shared/constants";
import type { Settings } from "../../shared/types";
import { shiftAt } from "../lib/time";

export interface EpisodeMinute {
  minute: number;
  steps: number | null | undefined;
}

export interface EpisodeSpan {
  id: string;
  kind: "block" | "break";
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  targetMin: number;
}

export interface Episode {
  key: string;
  kind: "block" | "auto";
  startedAt: number;
  elapsedMin: number;
  asOf: number;
  ticking: boolean;
  targetMin: number;
}

export interface CurrentEpisodeInput {
  now: number;
  settings: Settings;
  nextTargetMin: number;
  minutes: readonly EpisodeMinute[];
  spans: readonly EpisodeSpan[];
  lastNightSleepEnd: number | null;
  stepsGranted: boolean;
}

function stepsByMinute(
  minutes: readonly EpisodeMinute[],
): Map<number, number> {
  const map = new Map<number, number>();
  for (const row of minutes) {
    if (
      !Number.isFinite(row.minute) ||
      row.steps === null ||
      row.steps === undefined ||
      !Number.isFinite(row.steps)
    ) {
      continue;
    }
    map.set(Math.trunc(row.minute), row.steps);
  }
  return map;
}

export function movementResets(minutes: readonly EpisodeMinute[]): number[] {
  const steps = stepsByMinute(minutes);
  const known = [...steps.keys()].sort((a, b) => a - b);
  const windows: { start: number; end: number }[] = [];
  for (const start of known) {
    let sum = 0;
    let complete = true;
    for (let offset = 0; offset < MOVEMENT_RESET_MINUTES; offset += 1) {
      const value = steps.get(start + offset);
      if (value === undefined) {
        complete = false;
        break;
      }
      sum += value;
    }
    if (complete && sum >= MOVEMENT_RESET_STEPS) {
      windows.push({ start, end: start + MOVEMENT_RESET_MINUTES - 1 });
    }
  }
  const merged: { start: number; end: number }[] = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end) {
      last.end = Math.max(last.end, window.end);
    } else {
      merged.push({ ...window });
    }
  }
  const resets: number[] = [];
  for (const run of merged) {
    let lastPositive = run.end;
    while (lastPositive >= run.start) {
      const value = steps.get(lastPositive);
      if (value !== undefined && value > 0) break;
      lastPositive -= 1;
    }
    if (lastPositive >= run.start) {
      resets.push(lastPositive + 1);
    }
  }
  return resets.sort((a, b) => a - b);
}

export function gapResets(minutes: readonly EpisodeMinute[]): number[] {
  const known = [...stepsByMinute(minutes).keys()].sort((a, b) => a - b);
  const resets: number[] = [];
  for (let index = 1; index < known.length; index += 1) {
    const previous = known[index - 1]!;
    const current = known[index]!;
    if (current - previous - 1 >= GAP_RESET_MINUTES) {
      resets.push(current);
    }
  }
  return resets;
}

export function spanTimeoutMs(kind: "block" | "break"): number {
  return (
    (kind === "block" ? BLOCK_TIMEOUT_MINUTES : BREAK_TIMEOUT_MINUTES) *
    MS_PER_MINUTE
  );
}

export function effectiveSpanEnd(
  span: EpisodeSpan,
  now: number,
): number | null {
  const timeoutEnd = span.startedAt + spanTimeoutMs(span.kind);
  if (span.endedAt !== null) return Math.min(span.endedAt, timeoutEnd);
  return now >= timeoutEnd ? timeoutEnd : null;
}

export function effectiveOpenSpan(
  spans: readonly EpisodeSpan[],
  now: number,
): EpisodeSpan | null {
  const open = spans
    .filter(
      (span) => span.endedAt === null && now < span.startedAt + spanTimeoutMs(span.kind),
    )
    .sort((a, b) => b.startedAt - a.startedAt);
  return open[0] ?? null;
}

export function currentEpisode(input: CurrentEpisodeInput): Episode | null {
  const resets = movementResets(input.minutes);
  const gaps = gapResets(input.minutes);
  const resetTimesMs = resets.map((minute) => minute * MS_PER_MINUTE);
  const gapTimesMs = gaps.map((minute) => minute * MS_PER_MINUTE);

  const open = effectiveOpenSpan(input.spans, input.now);
  if (open) {
    if (open.kind === "break") return null;
    const inside = resetTimesMs.filter(
      (ms) => ms > open.startedAt && ms <= input.now,
    );
    const lastResetMs = inside.length > 0 ? inside[inside.length - 1]! : null;
    const startedAt = lastResetMs ?? open.startedAt;
    const resetMinute =
      lastResetMs !== null ? Math.round(lastResetMs / MS_PER_MINUTE) : 0;
    return {
      key: `b:${open.id}:${resetMinute}`,
      kind: "block",
      startedAt,
      elapsedMin: Math.max(
        0,
        Math.floor((input.now - startedAt) / MS_PER_MINUTE),
      ),
      asOf: input.now,
      ticking: true,
      targetMin: open.targetMin,
    };
  }

  if (!input.settings.autoDetect) return null;
  if (
    input.settings.pausedUntil !== null &&
    input.settings.pausedUntil > input.now
  ) {
    return null;
  }
  if (!input.stepsGranted) return null;
  const shift = shiftAt(input.now, input.settings);
  if (!shift) return null;

  const steps = stepsByMinute(input.minutes);
  const known = [...steps.keys()].sort((a, b) => a - b);
  if (known.length === 0) return null;
  const newestMinute = known[known.length - 1]!;
  const firstMinute = known[0]!;
  const asOf = newestMinute * MS_PER_MINUTE;
  const ageMs = input.now - asOf;
  if (ageMs < 0 || ageMs > STEPS_MAX_AGE_MINUTES * MS_PER_MINUTE) {
    return null;
  }

  const sortedSpans = [...input.spans].sort(
    (a, b) => b.startedAt - a.startedAt,
  );
  const lastSpan = sortedSpans[0] ?? null;
  const lastSpanEnd = lastSpan ? effectiveSpanEnd(lastSpan, input.now) : null;
  if (
    lastSpan &&
    lastSpan.kind === "block" &&
    lastSpan.endReason === "done" &&
    (lastSpanEnd === null ||
      !resetTimesMs.some((ms) => ms > lastSpanEnd))
  ) {
    return null;
  }

  const lastResetMs = resetTimesMs.filter((ms) => ms <= input.now).at(-1);
  const lastGapMs = gapTimesMs.filter((ms) => ms <= input.now).at(-1);
  const candidates = [
    shift.start,
    lastSpanEnd ?? Number.NEGATIVE_INFINITY,
    lastResetMs ?? Number.NEGATIVE_INFINITY,
    lastGapMs ?? Number.NEGATIVE_INFINITY,
    input.lastNightSleepEnd !== null &&
    Number.isFinite(input.lastNightSleepEnd) &&
    input.lastNightSleepEnd <= input.now
      ? input.lastNightSleepEnd
      : Number.NEGATIVE_INFINITY,
    firstMinute * MS_PER_MINUTE,
  ];
  const startedAt = Math.max(...candidates);
  const elapsedMin = Math.floor((asOf - startedAt) / MS_PER_MINUTE);
  if (elapsedMin < AUTO_EPISODE_MIN_MINUTES) return null;
  return {
    key: `a:${Math.floor(startedAt / MS_PER_MINUTE)}`,
    kind: "auto",
    startedAt,
    elapsedMin,
    asOf,
    ticking: false,
    targetMin: input.nextTargetMin,
  };
}
