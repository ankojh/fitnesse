import type { Settings } from "../../shared/types";

export interface DayBounds {
  start: number;
  end: number;
}

export type ShiftSettings = Pick<
  Settings,
  "timeZone" | "workDays" | "workStart" | "workEnd"
>;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partNumber(
  parts: Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): number {
  const value = parts.find((part) => part.type === type)?.value;
  if (value === undefined) throw new Error(`Missing ${type}`);
  return Number(value);
}

function wallParts(ms: number, timeZone: string): WallParts {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  let hour = partNumber(parts, "hour");
  if (hour === 24) hour = 0;
  return {
    year: partNumber(parts, "year"),
    month: partNumber(parts, "month"),
    day: partNumber(parts, "day"),
    hour,
    minute: partNumber(parts, "minute"),
    second: partNumber(parts, "second"),
  };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function wallScalar(ms: number, timeZone: string): number {
  const p = wallParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

function offsetAt(ms: number, timeZone: string): number {
  const truncated = Math.floor(ms / 1000) * 1000;
  return wallScalar(truncated, timeZone) - truncated;
}

function parseDate(date: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error("Invalid date");
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function parseTime(time: string): [number, number] {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) throw new Error("Invalid time");
  return [Number(match[1]), Number(match[2])];
}

function formatDate(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = parseDate(date);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return formatDate(
    value.getUTCFullYear(),
    value.getUTCMonth() + 1,
    value.getUTCDate(),
  );
}

function isoWeekday(date: string): number {
  const [year, month, day] = parseDate(date);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

function tzOf(settings: Pick<Settings, "timeZone">): string {
  return settings.timeZone ?? "UTC";
}

export function localDate(ms: number, timeZone: string): string {
  const p = wallParts(ms, timeZone);
  return formatDate(p.year, p.month, p.day);
}

export function localHour(ms: number, timeZone: string): number {
  return wallParts(ms, timeZone).hour;
}

export function zonedToUtc(date: string, time: string, timeZone: string): number {
  const [year, month, day] = parseDate(date);
  const [hour, minute] = parseTime(time);
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  const offsets = new Set<number>();
  for (const hours of [-24, -12, 0, 12, 24]) {
    offsets.add(offsetAt(wall + hours * 3_600_000, timeZone));
  }

  const exact: number[] = [];
  const forward: { diff: number; utc: number }[] = [];
  for (const offset of offsets) {
    const utc = wall - offset;
    const diff = wallScalar(utc, timeZone) - wall;
    if (diff === 0) {
      exact.push(utc);
    } else if (diff > 0) {
      forward.push({ diff, utc });
    }
  }

  if (exact.length > 0) return Math.min(...exact);
  if (forward.length > 0) {
    forward.sort((a, b) => a.diff - b.diff || a.utc - b.utc);
    return forward[0]!.utc;
  }

  return wall - offsetAt(wall, timeZone);
}

export function dayBounds(date: string, timeZone: string): DayBounds {
  return {
    start: zonedToUtc(date, "00:00", timeZone),
    end: zonedToUtc(addDays(date, 1), "00:00", timeZone),
  };
}

function shiftInterval(
  date: string,
  settings: ShiftSettings,
): DayBounds | null {
  if (!settings.workDays.includes(isoWeekday(date))) return null;
  const timeZone = tzOf(settings);
  const start = zonedToUtc(date, settings.workStart, timeZone);
  const endDate =
    settings.workEnd > settings.workStart ? date : addDays(date, 1);
  const end = zonedToUtc(endDate, settings.workEnd, timeZone);
  return { start, end };
}

export function shiftForDate(
  date: string,
  settings: ShiftSettings,
): DayBounds | null {
  return shiftInterval(date, settings);
}

export function shiftAt(
  ms: number,
  settings: ShiftSettings,
): DayBounds | null {
  const timeZone = tzOf(settings);
  const today = localDate(ms, timeZone);
  for (const date of [addDays(today, -1), today]) {
    const shift = shiftInterval(date, settings);
    if (shift && shift.start <= ms && ms < shift.end) return shift;
  }
  return null;
}

export function shiftsBetween(
  from: number,
  to: number,
  settings: ShiftSettings,
): DayBounds[] {
  if (to <= from) return [];
  const timeZone = tzOf(settings);
  const firstDate = addDays(localDate(from, timeZone), -1);
  const lastDate = localDate(to, timeZone);
  const shifts: DayBounds[] = [];
  for (let date = firstDate; date <= lastDate; date = addDays(date, 1)) {
    const shift = shiftInterval(date, settings);
    if (shift && shift.start < to && shift.end > from) shifts.push(shift);
  }
  return shifts;
}
