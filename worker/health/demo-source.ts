import { MS_PER_DAY } from "../../shared/constants";
import type { ScopeGroup } from "../../shared/types";
import { addDays, dayBounds, localDate, zonedToUtc } from "../lib/time";
import type {
  DeviceInfo,
  HealthSource,
  MinutePoint,
  NightPoint,
} from "./source";

const DEMO_SEED = 0x51f15e;
const DATA_LAG_MINUTES = 6;

function hash(seed: number, n: number): number {
  let x = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n, 0xc2b2ae35)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function dayNumber(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error("Invalid date");
  return Math.floor(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) /
      MS_PER_DAY,
  );
}

function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

interface DaySegment {
  date: string;
  start: number;
  end: number;
}

interface SleepWindow {
  wakeDate: string;
  start: number;
  end: number;
  short: boolean;
}

export class DemoSource implements HealthSource {
  readonly granted: Set<ScopeGroup> = new Set([
    "activity",
    "vitals",
    "sleep",
    "device",
  ]);
  private readonly now: number;
  private readonly timeZone: string;
  private readonly endMinute: number;
  private readonly endMs: number;
  private readonly sleepWindows = new Map<string, SleepWindow>();

  constructor(now: number, timeZone: string) {
    this.now = now;
    this.timeZone = timeZone;
    this.endMinute = Math.floor(now / 60_000) - DATA_LAG_MINUTES;
    this.endMs = this.endMinute * 60_000;
  }

  private isShortNight(wakeDate: string): boolean {
    return mod(dayNumber(wakeDate), 5) === 0;
  }

  private sleepWindow(wakeDate: string): SleepWindow {
    const cached = this.sleepWindows.get(wakeDate);
    if (cached) return cached;
    const short = this.isShortNight(wakeDate);
    const start = short
      ? zonedToUtc(wakeDate, "01:30", this.timeZone)
      : zonedToUtc(addDays(wakeDate, -1), "23:30", this.timeZone);
    const end = zonedToUtc(wakeDate, "07:00", this.timeZone);
    const window = { wakeDate, start, end, short };
    this.sleepWindows.set(wakeDate, window);
    return window;
  }

  private daySegments(fromMs: number, toMs: number): DaySegment[] {
    const first = addDays(localDate(fromMs, this.timeZone), -1);
    const last = addDays(localDate(toMs, this.timeZone), 1);
    const segments: DaySegment[] = [];
    for (let date = first; date <= last; date = addDays(date, 1)) {
      const bounds = dayBounds(date, this.timeZone);
      if (bounds.end <= fromMs || bounds.start >= toMs) continue;
      segments.push({ date, start: bounds.start, end: bounds.end });
    }
    return segments;
  }

  private localContext(
    ms: number,
    segments: DaySegment[],
  ): { date: string; minuteOfDay: number } {
    for (const segment of segments) {
      if (ms >= segment.start && ms < segment.end) {
        return {
          date: segment.date,
          minuteOfDay: Math.floor((ms - segment.start) / 60_000),
        };
      }
    }
    const date = localDate(ms, this.timeZone);
    return { date, minuteOfDay: 0 };
  }

  private walkWindows(date: string): { start: number; end: number }[] {
    const day = dayNumber(date);
    const morningStart = 9 * 60 + 15 + Math.floor(hash(DEMO_SEED, day * 31 + 1) * 90);
    const morningLen = 12 + Math.floor(hash(DEMO_SEED, day * 31 + 2) * 12);
    const lunchStart = 12 * 60 + 15 + Math.floor(hash(DEMO_SEED, day * 31 + 3) * 30);
    const lunchLen = 15 + Math.floor(hash(DEMO_SEED, day * 31 + 4) * 10);
    const afternoonStart = 14 * 60 + Math.floor(hash(DEMO_SEED, day * 31 + 5) * 120);
    const afternoonLen = 15 + Math.floor(hash(DEMO_SEED, day * 31 + 6) * 15);
    return [
      { start: morningStart, end: morningStart + morningLen },
      { start: lunchStart, end: lunchStart + lunchLen },
      { start: afternoonStart, end: afternoonStart + afternoonLen },
    ];
  }

  private minuteSample(
    minute: number,
    segments: DaySegment[],
  ):
    | { hr: number; steps: number }
    | { hr: number }
    | { steps: number }
    | null {
    const ms = minute * 60_000;
    const { date, minuteOfDay } = this.localContext(ms, segments);

    // Off-wrist for 30 minutes each evening.
    if (minuteOfDay >= 20 * 60 + 15 && minuteOfDay < 20 * 60 + 45) {
      return null;
    }

    const previousWake = date;
    const nextWake = addDays(date, 1);
    let asleep = false;
    for (const wakeDate of [previousWake, nextWake]) {
      const window = this.sleepWindow(wakeDate);
      if (ms >= window.start && ms < window.end) {
        asleep = true;
        break;
      }
    }

    if (asleep) {
      const noise = hash(DEMO_SEED ^ 0x51, minute) * 2 - 1;
      return { hr: round1(56 + noise * 3 + Math.sin(minute / 180) * 1.5), steps: 0 };
    }

    const walks = this.walkWindows(date);
    const inWalk = walks.some(
      (walk) => minuteOfDay >= walk.start && minuteOfDay < walk.end,
    );
    if (inWalk) {
      const noise = hash(DEMO_SEED ^ 0x77, minute) * 2 - 1;
      const steps = Math.round(92 + noise * 22);
      const hr = round1(104 + noise * 12);
      return { hr, steps };
    }

    const noise = hash(DEMO_SEED ^ 0x33, minute) * 2 - 1;
    const slowDrift = Math.sin((2 * Math.PI * minute) / 720) * 2.5;
    const lunchBump =
      minuteOfDay >= 12 * 60 && minuteOfDay < 13 * 60 ? 2.5 : 0;
    const hr = round1(68 + noise * 3.5 + slowDrift + lunchBump);
    return { hr, steps: 0 };
  }

  async heartRate(fromMinute: number, toMinute: number): Promise<MinutePoint[]> {
    if (!this.granted.has("vitals")) return [];
    const from = Math.floor(fromMinute);
    const to = Math.min(Math.ceil(toMinute), this.endMinute + 1);
    if (to <= from) return [];
    const segments = this.daySegments(from * 60_000, to * 60_000);
    const points: MinutePoint[] = [];
    for (let minute = from; minute < to; minute += 1) {
      const sample = this.minuteSample(minute, segments);
      if (sample && "hr" in sample) {
        points.push({ minute, hr: sample.hr });
      }
    }
    return points;
  }

  async steps(fromMinute: number, toMinute: number): Promise<MinutePoint[]> {
    if (!this.granted.has("activity")) return [];
    const from = Math.floor(fromMinute);
    const to = Math.min(Math.ceil(toMinute), this.endMinute + 1);
    if (to <= from) return [];
    const segments = this.daySegments(from * 60_000, to * 60_000);
    const points: MinutePoint[] = [];
    for (let minute = from; minute < to; minute += 1) {
      const sample = this.minuteSample(minute, segments);
      if (sample && "steps" in sample) {
        points.push({ minute, steps: sample.steps });
      }
    }
    return points;
  }

  async nights(fromDate: string, toDate: string): Promise<NightPoint[]> {
    if (!this.granted.has("sleep")) return [];
    if (toDate < fromDate) return [];
    const nights: NightPoint[] = [];
    let date = fromDate;
    let guard = 0;
    while (date <= toDate && guard < 400) {
      guard += 1;
      const window = this.sleepWindow(date);
      if (window.end <= this.endMs) {
        const day = dayNumber(date);
        const durationMin = Math.round((window.end - window.start) / 60_000);
        const awakeMin =
          10 + Math.floor(hash(DEMO_SEED, day * 17 + 1) * 15) +
          (window.short ? 5 : 0);
        const asleepMin = Math.max(0, durationMin - awakeMin);
        const hrvBase = window.short ? 39 : 45;
        const hrvMs = round1(hrvBase + (hash(DEMO_SEED, day * 17 + 2) * 10 - 5));
        const rhr = Math.round(
          54 + (hash(DEMO_SEED, day * 17 + 3) * 4 - 2) + (window.short ? 2 : 0),
        );
        const respRate = round1(
          14.2 + (hash(DEMO_SEED, day * 17 + 4) * 1.4 - 0.7),
        );
        const spo2Avg = round1(
          96.8 + (hash(DEMO_SEED, day * 17 + 5) * 1.4 - 0.7),
        );
        const tempDeltaC = round2(
          hash(DEMO_SEED, day * 17 + 6) * 0.7 - 0.35,
        );
        const tempSdC = round2(
          0.35 + hash(DEMO_SEED, day * 17 + 7) * 0.1,
        );
        nights.push({
          date,
          sleepStart: window.start,
          sleepEnd: window.end,
          asleepMin,
          awakeMin,
          hrvMs,
          rhr,
          respRate,
          spo2Avg,
          tempDeltaC,
          tempSdC,
        });
      }
      date = addDays(date, 1);
    }
    return nights;
  }

  async device(): Promise<DeviceInfo | null> {
    if (!this.granted.has("device")) return null;
    const day = dayNumber(localDate(this.now, this.timeZone));
    const battery = 68 + Math.floor(hash(DEMO_SEED, day * 13 + 9) * 28);
    return {
      name: "Fitbit Air",
      battery,
      syncedAt: this.endMs,
    };
  }
}
