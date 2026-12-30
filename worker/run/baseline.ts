import {
  MS_PER_DAY,
  MS_PER_MINUTE,
  SEATED_BASELINE_DAYS,
  SEATED_LOOKBACK_MINUTES,
  SEATED_SCALE_FLOOR,
} from "../../shared/constants";
import type { Settings } from "../../shared/types";
import { saveBaseline, seatedHistogram } from "../db/baselines";
import { scaleFromHistogram, medianFromHistogram } from "../engine/stats";
import type { Env } from "../env";
import { shiftsBetween } from "../lib/time";

export interface BaselineResult {
  seatedHr: number | null;
  seatedScale: number | null;
  seatedN: number;
}

export async function refreshBaseline(
  env: Env,
  userId: string,
  now: number,
  settings: Settings,
): Promise<BaselineResult> {
  const windowStart = now - SEATED_BASELINE_DAYS * MS_PER_DAY;
  const shifts = shiftsBetween(windowStart, now, settings)
    .map((shift) => ({
      from: Math.floor(Math.max(shift.start, windowStart) / MS_PER_MINUTE),
      to: Math.ceil(Math.min(shift.end, now) / MS_PER_MINUTE),
    }))
    .filter((shift) => shift.to > shift.from);
  const histogram = await seatedHistogram(
    env.DB,
    userId,
    Math.floor(windowStart / MS_PER_MINUTE) - SEATED_LOOKBACK_MINUTES,
    JSON.stringify(shifts),
  );
  const seatedN = histogram.reduce((sum, row) => sum + row.count, 0);
  const seatedHr = seatedN > 0 ? medianFromHistogram(histogram) : null;
  const seatedScale =
    seatedN > 0 ? scaleFromHistogram(histogram, SEATED_SCALE_FLOOR) : null;
  await saveBaseline(env.DB, {
    userId,
    seatedHr,
    seatedScale,
    seatedN,
    computedAt: now,
  });
  return { seatedHr, seatedScale, seatedN };
}
