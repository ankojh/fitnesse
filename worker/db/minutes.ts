import type { NightPoint } from "../health/source";

export interface MinuteRow {
  minute: number;
  hr: number | null;
  steps: number | null;
  live_hr: number | null;
  live_rmssd: number | null;
  live_resp: number | null;
}

export async function getMinutesRange(
  db: D1Database,
  userId: string,
  fromMinute: number,
  toMinuteExclusive: number,
): Promise<MinuteRow[]> {
  const result = await db
    .prepare(
      `SELECT minute, hr, steps, live_hr, live_rmssd, live_resp
       FROM minutes
       WHERE user_id = ?1 AND minute >= ?2 AND minute < ?3
       ORDER BY minute ASC`,
    )
    .bind(userId, fromMinute, toMinuteExclusive)
    .all<MinuteRow>();
  return result.results;
}

export async function upsertHeartRate(
  db: D1Database,
  userId: string,
  lockToken: string,
  points: { minute: number; hr: number }[],
): Promise<number> {
  const rows = points
    .filter(
      (point) =>
        Number.isFinite(point.minute) &&
        Number.isFinite(point.hr),
    )
    .map((point) => ({
      minute: Math.trunc(point.minute),
      hr: Math.round(point.hr * 10) / 10,
    }));
  if (rows.length === 0) return 0;
  const result = await db
    .prepare(
      `INSERT INTO minutes (user_id, minute, hr)
       SELECT ?1, value ->> 'minute', value ->> 'hr' FROM json_each(?2)
       WHERE EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?3)
       ON CONFLICT (user_id, minute) DO UPDATE SET hr = excluded.hr WHERE minutes.hr IS NOT excluded.hr`,
    )
    .bind(userId, JSON.stringify(rows), lockToken)
    .run();
  return result.meta.changes ?? 0;
}

export async function upsertSteps(
  db: D1Database,
  userId: string,
  lockToken: string,
  points: { minute: number; steps: number }[],
): Promise<number> {
  const rows = points
    .filter(
      (point) =>
        Number.isFinite(point.minute) &&
        Number.isFinite(point.steps),
    )
    .map((point) => ({
      minute: Math.trunc(point.minute),
      steps: Math.round(point.steps),
    }));
  if (rows.length === 0) return 0;
  const result = await db
    .prepare(
      `INSERT INTO minutes (user_id, minute, steps)
       SELECT ?1, value ->> 'minute', value ->> 'steps' FROM json_each(?2)
       WHERE EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?3)
       ON CONFLICT (user_id, minute) DO UPDATE SET steps = excluded.steps WHERE minutes.steps IS NOT excluded.steps`,
    )
    .bind(userId, JSON.stringify(rows), lockToken)
    .run();
  return result.meta.changes ?? 0;
}

export async function upsertLiveMinutes(
  db: D1Database,
  userId: string,
  minutes: {
    minute: number;
    hr: number;
    rmssd: number | null;
    resp: number | null;
  }[],
): Promise<void> {
  if (minutes.length === 0) return;
  const rows = minutes.map((entry) => ({
    minute: Math.trunc(entry.minute),
    live_hr: entry.hr,
    live_rmssd: entry.rmssd,
    live_resp: entry.resp,
  }));
  const maxMinute = Math.max(...rows.map((row) => row.minute));
  await db.batch([
    db
      .prepare(
        `INSERT INTO minutes (user_id, minute, live_hr, live_rmssd, live_resp)
         SELECT ?1,
           value ->> 'minute',
           value ->> 'live_hr',
           value ->> 'live_rmssd',
           value ->> 'live_resp'
         FROM json_each(?2)
         WHERE 1
         ON CONFLICT (user_id, minute) DO UPDATE SET
           live_hr = excluded.live_hr,
           live_rmssd = excluded.live_rmssd,
           live_resp = excluded.live_resp
         WHERE minutes.live_hr IS NOT excluded.live_hr
            OR minutes.live_rmssd IS NOT excluded.live_rmssd
            OR minutes.live_resp IS NOT excluded.live_resp`,
      )
      .bind(userId, JSON.stringify(rows)),
    db
      .prepare(
        `UPDATE sync_state
         SET live_through_minute = CASE
           WHEN live_through_minute IS NULL OR live_through_minute < ?2 THEN ?2
           ELSE live_through_minute
         END
         WHERE user_id = ?1`,
      )
      .bind(userId, maxMinute),
  ]);
}

export async function upsertNights(
  db: D1Database,
  userId: string,
  lockToken: string,
  nights: NightPoint[],
  now: number,
): Promise<number> {
  if (nights.length === 0) return 0;
  const rows = nights.map((night) => {
    const row: Record<string, unknown> = { date: night.date };
    if (night.sleepStart !== undefined) row.sleep_start = night.sleepStart;
    if (night.sleepEnd !== undefined) row.sleep_end = night.sleepEnd;
    if (night.asleepMin !== undefined) row.asleep_min = night.asleepMin;
    if (night.awakeMin !== undefined) row.awake_min = night.awakeMin;
    if (night.hrvMs !== undefined) row.hrv_ms = night.hrvMs;
    if (night.rhr !== undefined) row.rhr = night.rhr;
    if (night.respRate !== undefined) row.resp_rate = night.respRate;
    if (night.spo2Avg !== undefined) row.spo2_avg = night.spo2Avg;
    if (night.tempDeltaC !== undefined) row.temp_delta_c = night.tempDeltaC;
    if (night.tempSdC !== undefined) row.temp_sd_c = night.tempSdC;
    return row;
  });
  const replace =
    "nights.sleep_start IS NOT excluded.sleep_start OR nights.sleep_end IS NOT excluded.sleep_end";
  const result = await db
    .prepare(
      `INSERT INTO nights
        (user_id, date, sleep_start, sleep_end, asleep_min, awake_min,
         hrv_ms, rhr, resp_rate, spo2_avg, temp_delta_c, temp_sd_c, updated_at)
       SELECT ?1,
         value ->> 'date',
         value ->> 'sleep_start',
         value ->> 'sleep_end',
         value ->> 'asleep_min',
         value ->> 'awake_min',
         value ->> 'hrv_ms',
         value ->> 'rhr',
         value ->> 'resp_rate',
         value ->> 'spo2_avg',
         value ->> 'temp_delta_c',
         value ->> 'temp_sd_c',
         ?4
       FROM json_each(?2)
       WHERE EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?3)
       ON CONFLICT (user_id, date) DO UPDATE SET
         sleep_start = excluded.sleep_start,
         sleep_end = excluded.sleep_end,
         asleep_min = CASE WHEN ${replace} THEN excluded.asleep_min ELSE COALESCE(excluded.asleep_min, nights.asleep_min) END,
         awake_min = CASE WHEN ${replace} THEN excluded.awake_min ELSE COALESCE(excluded.awake_min, nights.awake_min) END,
         hrv_ms = CASE WHEN ${replace} THEN excluded.hrv_ms ELSE COALESCE(excluded.hrv_ms, nights.hrv_ms) END,
         rhr = CASE WHEN ${replace} THEN excluded.rhr ELSE COALESCE(excluded.rhr, nights.rhr) END,
         resp_rate = CASE WHEN ${replace} THEN excluded.resp_rate ELSE COALESCE(excluded.resp_rate, nights.resp_rate) END,
         spo2_avg = CASE WHEN ${replace} THEN excluded.spo2_avg ELSE COALESCE(excluded.spo2_avg, nights.spo2_avg) END,
         temp_delta_c = CASE WHEN ${replace} THEN excluded.temp_delta_c ELSE COALESCE(excluded.temp_delta_c, nights.temp_delta_c) END,
         temp_sd_c = CASE WHEN ${replace} THEN excluded.temp_sd_c ELSE COALESCE(excluded.temp_sd_c, nights.temp_sd_c) END,
         updated_at = excluded.updated_at
       WHERE nights.sleep_start IS NOT excluded.sleep_start
          OR nights.sleep_end IS NOT excluded.sleep_end
          OR nights.asleep_min IS NOT excluded.asleep_min
          OR nights.awake_min IS NOT excluded.awake_min
          OR nights.hrv_ms IS NOT excluded.hrv_ms
          OR nights.rhr IS NOT excluded.rhr
          OR nights.resp_rate IS NOT excluded.resp_rate
          OR nights.spo2_avg IS NOT excluded.spo2_avg
          OR nights.temp_delta_c IS NOT excluded.temp_delta_c
          OR nights.temp_sd_c IS NOT excluded.temp_sd_c`,
    )
    .bind(userId, JSON.stringify(rows), lockToken, now)
    .run();
  return result.meta.changes ?? 0;
}

export async function pruneMinutes(
  db: D1Database,
  userId: string,
  cutoffMinute: number,
  limit: number,
  lockToken: string,
): Promise<number> {
  const result = await db
    .prepare(
      `DELETE FROM minutes
       WHERE user_id = ?1 AND minute < ?2
         AND EXISTS (SELECT 1 FROM sync_state WHERE user_id = ?1 AND lock_token = ?4)
         AND minute IN (
           SELECT minute FROM minutes
           WHERE user_id = ?1 AND minute < ?2
           ORDER BY minute LIMIT ?3
         )`,
    )
    .bind(userId, cutoffMinute, limit, lockToken)
    .run();
  return result.meta.changes ?? 0;
}
