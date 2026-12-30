import { Hono } from "hono";
import {
  MS_PER_MINUTE,
  SEATED_READY_MINUTES,
} from "../../shared/constants";
import type { DayView } from "../../shared/types";
import { errorResponse, type AppEnv } from "../context";
import { getBaseline } from "../db/baselines";
import { getCheckinsForDay } from "../db/checkins";
import { getMinutesRange } from "../db/minutes";
import { getSettings } from "../db/settings";
import { getSpansForDay } from "../db/spans";
import { effectiveSpanEnd } from "../engine/episodes";
import { dayBounds, shiftForDate } from "../lib/time";

export const dayRoutes = new Hono<AppEnv>();

function isValidDate(date: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const value = new Date(Date.UTC(year, month - 1, day));
  return (
    value.getUTCFullYear() === year &&
    value.getUTCMonth() === month - 1 &&
    value.getUTCDate() === day
  );
}

dayRoutes.get("/api/day", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const date = c.req.query("date") ?? "";
  if (!isValidDate(date)) {
    return errorResponse(400, "invalid_date", "Expected date=YYYY-MM-DD");
  }
  const now = Date.now();
  const settings = await getSettings(c.env.DB, user.id);
  const timeZone = settings.timeZone ?? "UTC";
  const bounds = dayBounds(date, timeZone);
  const shift = shiftForDate(date, settings);
  const fromMinute = Math.ceil(bounds.start / MS_PER_MINUTE);
  const toMinute = Math.ceil(bounds.end / MS_PER_MINUTE);
  const [baseline, minuteRows, spanRows, checkinRows] = await Promise.all([
    getBaseline(c.env.DB, user.id),
    getMinutesRange(c.env.DB, user.id, fromMinute, toMinute),
    getSpansForDay(c.env.DB, user.id, bounds.start, bounds.end),
    getCheckinsForDay(c.env.DB, user.id, bounds.start, bounds.end),
  ]);

  const minutes: DayView["minutes"] = minuteRows.map((row) => [
    (row.minute * MS_PER_MINUTE - bounds.start) / MS_PER_MINUTE,
    row.live_hr ?? row.hr,
    row.steps,
  ]);

  const spans: DayView["spans"] = [];
  for (const span of spanRows) {
    const start = Math.max(span.startedAt, bounds.start);
    if (start >= bounds.end) continue;
    const effectiveEnd = effectiveSpanEnd(span, now);
    let end: number | null;
    if (effectiveEnd === null) {
      end = null;
    } else {
      end = Math.min(effectiveEnd, bounds.end);
      if (end <= bounds.start) continue;
    }
    spans.push({
      id: span.id,
      kind: span.kind,
      start,
      end,
      targetMin: span.targetMin,
    });
  }

  const seatedReady =
    baseline !== null &&
    baseline.seated_n >= SEATED_READY_MINUTES &&
    baseline.seated_hr !== null &&
    baseline.seated_scale !== null &&
    Number.isFinite(baseline.seated_hr) &&
    Number.isFinite(baseline.seated_scale);
  const view: DayView = {
    date,
    start: bounds.start,
    end: bounds.end,
    shift: shift ? { start: shift.start, end: shift.end } : null,
    minutes,
    seated: seatedReady
      ? {
          low: (baseline!.seated_hr as number) - (baseline!.seated_scale as number),
          high: (baseline!.seated_hr as number) + (baseline!.seated_scale as number),
        }
      : null,
    spans,
    checkins: checkinRows,
  };
  return c.json(view);
});
