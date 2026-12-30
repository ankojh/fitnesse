import {
  CHART_BUCKET_MINUTES,
  CHART_GAP_MINUTES,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  PAUSE_UNTIL_NEXT_SHIFT_MIN_HOURS,
} from "../../shared/constants";
import type { Level, Settings } from "../../shared/types";
import { addDays, localDate, shiftForDate } from "../../worker/lib/time";

export const SYNC_HINT =
  "Data arrives after your band syncs with your phone. To speed it up, open Google Health near your band, then press Sync now.";

export type DayMinuteTuple = [offset: number, hr: number | null, steps: number | null];

export interface HeartRateBucket {
  offset: number;
  hr: number | null;
  steps: number | null;
}

export interface HeartRateChart {
  buckets: HeartRateBucket[];
  segments: HeartRateBucket[][];
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) return null;
  return (low + high) / 2;
}

interface BucketDraft {
  offset: number;
  hrs: number[];
  stepsSum: number;
  hasSteps: boolean;
  firstHrOffset: number | null;
  lastHrOffset: number | null;
}

export function buildHeartRateChart(
  minutes: readonly DayMinuteTuple[],
  bucketMinutes = CHART_BUCKET_MINUTES,
  gapMinutes = CHART_GAP_MINUTES,
): HeartRateChart {
  const drafts = new Map<number, BucketDraft>();
  for (const [offset, hr, steps] of minutes) {
    if (!Number.isFinite(offset)) continue;
    const key = Math.floor(offset / bucketMinutes) * bucketMinutes;
    let draft = drafts.get(key);
    if (!draft) {
      draft = {
        offset: key,
        hrs: [],
        stepsSum: 0,
        hasSteps: false,
        firstHrOffset: null,
        lastHrOffset: null,
      };
      drafts.set(key, draft);
    }
    if (typeof hr === "number" && Number.isFinite(hr)) {
      draft.hrs.push(hr);
      draft.firstHrOffset =
        draft.firstHrOffset === null
          ? offset
          : Math.min(draft.firstHrOffset, offset);
      draft.lastHrOffset =
        draft.lastHrOffset === null
          ? offset
          : Math.max(draft.lastHrOffset, offset);
    }
    if (typeof steps === "number" && Number.isFinite(steps)) {
      draft.stepsSum += steps;
      draft.hasSteps = true;
    }
  }
  const ordered = [...drafts.values()].sort((a, b) => a.offset - b.offset);
  const buckets: HeartRateBucket[] = ordered.map((draft) => ({
    offset: draft.offset,
    hr: median(draft.hrs),
    steps: draft.hasSteps ? draft.stepsSum : null,
  }));

  const segments: HeartRateBucket[][] = [];
  let current: HeartRateBucket[] = [];
  let previousLastHrOffset: number | null = null;
  for (let index = 0; index < ordered.length; index += 1) {
    const draft = ordered[index]!;
    const bucket = buckets[index]!;
    if (bucket.hr === null || draft.firstHrOffset === null) continue;
    if (
      current.length > 0 &&
      previousLastHrOffset !== null &&
      draft.firstHrOffset - previousLastHrOffset > gapMinutes
    ) {
      segments.push(current);
      current = [];
    }
    current.push(bucket);
    previousLastHrOffset = draft.lastHrOffset;
  }
  if (current.length > 0) segments.push(current);
  return { buckets, segments };
}

export function clockOffsetMs(serverNow: number, deviceNow: number): number {
  return serverNow - deviceNow;
}

export function correctedServerNow(
  deviceNow: number,
  offsetMs: number,
): number {
  return deviceNow + offsetMs;
}

export function elapsedMinutesSince(
  startedAt: number,
  serverNow: number,
): number {
  return Math.max(0, Math.floor((serverNow - startedAt) / MS_PER_MINUTE));
}

export function tickingElapsedMin(
  episode: { startedAt: number; elapsedMin: number; ticking: boolean },
  serverNow: number,
): number {
  return episode.ticking
    ? elapsedMinutesSince(episode.startedAt, serverNow)
    : episode.elapsedMin;
}

export function formatClock(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ms));
}

export function formatClockDay(
  ms: number,
  timeZone: string,
  todayMs: number,
): string {
  const clock = formatClock(ms, timeZone);
  if (localDate(ms, timeZone) === localDate(todayMs, timeZone)) {
    return clock;
  }
  const weekday = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
  }).format(new Date(ms));
  return `${weekday} ${clock}`;
}

export function headlineForLevel(level: Level): string {
  if (level === "break") return "Probably a good time for a break";
  if (level === "fading") return "A break is coming up";
  return "Good to keep going";
}

export function formatDurationText(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours <= 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}

export function formatAgeText(
  timestamp: number | null,
  serverNow: number,
): string {
  if (timestamp === null) return "no data";
  const minutes = Math.max(0, Math.floor((serverNow - timestamp) / MS_PER_MINUTE));
  if (minutes < 1) return "under a minute old";
  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} old`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) {
    return rest > 0
      ? `${hours} h ${rest} min old`
      : `${hours} ${hours === 1 ? "hour" : "hours"} old`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} old`;
}

export function formatRemainingText(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds} s left`;
  if (minutes >= 10) return `${minutes} min left`;
  return `${minutes} min ${seconds} s left`;
}

export function todayInTimeZone(timeZone: string, now = Date.now()): string {
  return localDate(now, timeZone);
}

export function nextShiftStartAfter(
  now: number,
  settings: Settings,
): number | null {
  const timeZone = settings.timeZone ?? "UTC";
  const earliest =
    now + PAUSE_UNTIL_NEXT_SHIFT_MIN_HOURS * MS_PER_HOUR;
  let date = localDate(now, timeZone);
  for (let offset = 0; offset < 21; offset += 1) {
    const shift = shiftForDate(date, settings);
    if (shift && shift.start >= earliest) return shift.start;
    date = addDays(date, 1);
  }
  return null;
}
