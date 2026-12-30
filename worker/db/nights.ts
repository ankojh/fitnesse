import { MS_PER_HOUR, READINESS_NIGHT_MAX_AGE_HOURS } from "../../shared/constants";
import type { NightPoint } from "../health/source";

export interface NightRow {
  date: string;
  sleep_start: number | null;
  sleep_end: number | null;
  asleep_min: number | null;
  awake_min: number | null;
  hrv_ms: number | null;
  rhr: number | null;
  resp_rate: number | null;
  spo2_avg: number | null;
  temp_delta_c: number | null;
  temp_sd_c: number | null;
}

export function rowToNight(row: NightRow): NightPoint {
  const night: NightPoint = { date: row.date };
  if (row.sleep_start !== null) night.sleepStart = row.sleep_start;
  if (row.sleep_end !== null) night.sleepEnd = row.sleep_end;
  if (row.asleep_min !== null) night.asleepMin = row.asleep_min;
  if (row.awake_min !== null) night.awakeMin = row.awake_min;
  if (row.hrv_ms !== null) night.hrvMs = row.hrv_ms;
  if (row.rhr !== null) night.rhr = row.rhr;
  if (row.resp_rate !== null) night.respRate = row.resp_rate;
  if (row.spo2_avg !== null) night.spo2Avg = row.spo2_avg;
  if (row.temp_delta_c !== null) night.tempDeltaC = row.temp_delta_c;
  if (row.temp_sd_c !== null) night.tempSdC = row.temp_sd_c;
  return night;
}

export async function getRecentNights(
  db: D1Database,
  userId: string,
  limit: number,
): Promise<NightPoint[]> {
  const result = await db
    .prepare(
      `SELECT date, sleep_start, sleep_end, asleep_min, awake_min,
              hrv_ms, rhr, resp_rate, spo2_avg, temp_delta_c, temp_sd_c
       FROM nights WHERE user_id = ?1 ORDER BY date DESC LIMIT ?2`,
    )
    .bind(userId, limit)
    .all<NightRow>();
  return result.results.map(rowToNight);
}

export async function latestRecentNightAsleepMin(
  db: D1Database,
  userId: string,
  now: number,
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT asleep_min FROM nights
       WHERE user_id = ?1 AND sleep_end IS NOT NULL
         AND sleep_end <= ?2 AND sleep_end >= ?3
       ORDER BY sleep_end DESC LIMIT 1`,
    )
    .bind(
      userId,
      now,
      now - READINESS_NIGHT_MAX_AGE_HOURS * MS_PER_HOUR,
    )
    .first<{ asleep_min: number | null }>();
  return row?.asleep_min ?? null;
}
