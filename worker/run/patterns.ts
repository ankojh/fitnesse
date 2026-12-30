import {
  MS_PER_DAY,
  PATTERNS_WINDOW_DAYS,
} from "../../shared/constants";
import type { PatternsView } from "../../shared/types";
import { getSettings } from "../db/settings";
import { buildPatterns } from "../engine/patterns";
import type { Env } from "../env";

interface CheckinDbRow {
  id: string;
  at: number;
  focus: number;
  source: string;
  span_id: string | null;
  elapsed_min: number | null;
  asleep_min: number | null;
}

interface BreakDbRow {
  started_at: number;
  ended_at: number | null;
}

export async function loadPatterns(
  env: Env,
  userId: string,
  now: number,
): Promise<PatternsView> {
  const cutoff = now - PATTERNS_WINDOW_DAYS * MS_PER_DAY;
  const [settings, checkinResult, breakResult] = await Promise.all([
    getSettings(env.DB, userId),
    env.DB.prepare(
      `SELECT id, at, focus, source, span_id, elapsed_min, asleep_min
       FROM checkins
       WHERE user_id = ?1 AND at >= ?2 AND at <= ?3 AND source <> 'nudge'
       ORDER BY at ASC`,
    )
      .bind(userId, cutoff, now)
      .all<CheckinDbRow>(),
    env.DB.prepare(
      `SELECT started_at, ended_at
       FROM spans
       WHERE user_id = ?1 AND kind = 'break'
         AND started_at >= ?2 AND started_at <= ?3
       ORDER BY started_at ASC`,
    )
      .bind(userId, cutoff, now)
      .all<BreakDbRow>(),
  ]);

  return buildPatterns({
    now,
    settings,
    checkins: checkinResult.results.map((row) => ({
      id: row.id,
      at: row.at,
      focus: row.focus,
      source: row.source,
      spanId: row.span_id,
      elapsedMin: row.elapsed_min,
      asleepMin: row.asleep_min,
    })),
    breaks: breakResult.results.map((row) => ({
      startedAt: row.started_at,
      endedAt: row.ended_at,
    })),
  });
}
