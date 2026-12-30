import {
  EPISODE_LOAD_BEFORE_MINUTES,
  EPISODE_LOOKBACK_MINUTES,
  FOCUSED_WINDOW_HOURS,
  HR_MAX_AGE_MINUTES,
  LIVE_MAX_AGE_MINUTES,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  NUDGE_PENDING_TTL_MINUTES,
  SEATED_READY_MINUTES,
  STEPS_MAX_AGE_MINUTES,
} from "../../shared/constants";
import type {
  NowView,
  ScopeGroup,
  Signal,
  StreamState,
  SyncSummary,
} from "../../shared/types";
import { ALL_SCOPE_GROUPS, scopeGroupsFromScopes } from "../auth/google";
import { loadEvaluateBase } from "../db/evaluate";
import { getMinutesRange, type MinuteRow } from "../db/minutes";
import { DEMO_USER_ID, type Env, type Mode } from "../env";
import {
  currentEpisode,
  effectiveOpenSpan,
  effectiveSpanEnd,
  gapResets,
  movementResets,
  spanTimeoutMs,
} from "../engine/episodes";
import {
  breakNeed,
  type BodyInput,
  type BodyMinute,
} from "../engine/need";
import { computeReadiness } from "../engine/readiness";
import type { EpisodeSpan } from "../engine/episodes";
import { localDate, shiftAt, shiftForDate } from "../lib/time";
import { buildSyncSummaryFromData } from "./sync-summary";

function latestSleepEnd(
  nights: { sleepEnd?: number }[],
): number | null {
  let latest: number | null = null;
  for (const night of nights) {
    if (night.sleepEnd === undefined || !Number.isFinite(night.sleepEnd)) {
      continue;
    }
    if (latest === null || night.sleepEnd > latest) latest = night.sleepEnd;
  }
  return latest;
}

function newestRowWhere(
  rows: readonly MinuteRow[],
  pick: (row: MinuteRow) => number | null,
): { minute: number; value: number } | null {
  let newest: { minute: number; value: number } | null = null;
  for (const row of rows) {
    const value = pick(row);
    if (value === null || !Number.isFinite(value)) continue;
    if (newest === null || row.minute > newest.minute) {
      newest = { minute: row.minute, value };
    }
  }
  return newest;
}

function effectiveHeartRate(row: MinuteRow): number | null {
  return row.live_hr ?? row.hr;
}

function signalFor(
  granted: boolean,
  row: { minute: number; value: number } | null,
  now: number,
  maxAgeMinutes: number,
): Signal {
  if (!row) {
    return granted
      ? { value: null, at: null, state: "empty" }
      : { value: null, at: null, state: "not_granted" };
  }
  const at = row.minute * MS_PER_MINUTE;
  const state: StreamState =
    now - at >= 0 && now - at <= maxAgeMinutes * MS_PER_MINUTE
      ? "ok"
      : "stale";
  return { value: row.value, at, state };
}

function focusedMinutes(
  spans: readonly EpisodeSpan[],
  now: number,
  episode: ReturnType<typeof currentEpisode>,
): number {
  const windowStart = now - FOCUSED_WINDOW_HOURS * MS_PER_HOUR;
  let totalMs = 0;
  for (const span of spans) {
    if (span.kind !== "block") continue;
    const isOpen =
      span.endedAt === null &&
      now < span.startedAt + spanTimeoutMs("block");
    let stop: number;
    if (isOpen) {
      if (
        !episode ||
        episode.kind !== "block" ||
        !episode.key.startsWith(`b:${span.id}:`)
      ) {
        continue;
      }
      stop = episode.startedAt;
      if (stop <= span.startedAt) continue;
    } else {
      const end = effectiveSpanEnd(span, now);
      if (end === null) continue;
      stop = end;
    }
    const start = Math.max(span.startedAt, windowStart);
    const end = Math.min(stop, now);
    if (end > start) totalMs += end - start;
  }
  return totalMs / MS_PER_MINUTE;
}

export async function evaluate(
  env: Env,
  userId: string,
  now: number,
): Promise<{ view: NowView; episodeKey: string | null }> {
  const base = await loadEvaluateBase(env.DB, userId, now);
  const { settings } = base;
  const mode: Mode = userId === DEMO_USER_ID ? "demo" : "live";
  const granted: Set<ScopeGroup> =
    mode === "demo"
      ? new Set(ALL_SCOPE_GROUPS)
      : base.connection?.status === "active"
        ? scopeGroupsFromScopes(base.connection.scopes)
        : new Set();

  const readiness = computeReadiness(base.nights, settings, now);
  const nextTargetMin = readiness?.blockMin ?? settings.baseBlockMin;
  const openSpan = effectiveOpenSpan(base.spans, now);
  const openBlock = openSpan?.kind === "block" ? openSpan : null;
  const lookbackStart = now - EPISODE_LOOKBACK_MINUTES * MS_PER_MINUTE;
  let shiftStart: number | null = shiftAt(now, settings)?.start ?? null;
  if (shiftStart === null) {
    const todayShift = shiftForDate(
      localDate(now, settings.timeZone ?? "UTC"),
      settings,
    );
    if (todayShift && todayShift.start <= now) shiftStart = todayShift.start;
  }
  let startMs: number;
  if (shiftStart !== null) {
    const baseStart = openBlock
      ? Math.min(shiftStart, openBlock.startedAt)
      : shiftStart;
    startMs = baseStart - EPISODE_LOAD_BEFORE_MINUTES * MS_PER_MINUTE;
  } else {
    startMs = lookbackStart;
  }
  startMs = Math.max(startMs, lookbackStart);

  const nowMinute = Math.floor(now / MS_PER_MINUTE);
  const minuteRows = await getMinutesRange(
    env.DB,
    userId,
    Math.floor(startMs / MS_PER_MINUTE),
    nowMinute + 1,
  );

  const bodyMinutes: BodyMinute[] = minuteRows.map((row) => ({
    minute: row.minute,
    hr: effectiveHeartRate(row),
    steps: row.steps,
    rmssd: row.live_rmssd,
    live:
      (row.live_hr !== null && Number.isFinite(row.live_hr)) ||
      (row.live_rmssd !== null && Number.isFinite(row.live_rmssd)) ||
      (row.live_resp !== null && Number.isFinite(row.live_resp)),
  }));
  const episodeMinutes = minuteRows.map((row) => ({
    minute: row.minute,
    steps: row.steps,
  }));

  const stepsGranted = granted.has("activity");
  const episode = currentEpisode({
    now,
    settings,
    nextTargetMin,
    minutes: episodeMinutes,
    spans: base.spans,
    lastNightSleepEnd: latestSleepEnd(base.nights),
    stepsGranted,
  });

  const liveNewest = newestRowWhere(minuteRows, (row) => {
    if (row.live_hr !== null && Number.isFinite(row.live_hr)) {
      return row.live_hr;
    }
    if (row.live_rmssd !== null && Number.isFinite(row.live_rmssd)) {
      return row.live_rmssd;
    }
    if (row.live_resp !== null && Number.isFinite(row.live_resp)) {
      return row.live_resp;
    }
    return null;
  });
  const live =
    liveNewest !== null &&
    now - liveNewest.minute * MS_PER_MINUTE >= 0 &&
    now - liveNewest.minute * MS_PER_MINUTE <=
      LIVE_MAX_AGE_MINUTES * MS_PER_MINUTE;

  const seatedReady =
    base.baseline !== null &&
    base.baseline.seated_n >= SEATED_READY_MINUTES &&
    base.baseline.seated_hr !== null &&
    base.baseline.seated_scale !== null &&
    Number.isFinite(base.baseline.seated_hr) &&
    Number.isFinite(base.baseline.seated_scale) &&
    base.baseline.seated_scale > 0;
  const seated = seatedReady
    ? {
        seatedHr: base.baseline!.seated_hr as number,
        seatedScale: base.baseline!.seated_scale as number,
      }
    : null;

  const episodeStartMinute = episode
    ? Math.floor(episode.startedAt / MS_PER_MINUTE)
    : nowMinute;
  const bodyInput: BodyInput = {
    minutes: bodyMinutes,
    episodeStartMinute,
    nowMinute,
    live,
    seated,
  };

  const newestSteps = newestRowWhere(minuteRows, (row) => row.steps);
  const stepsFresh =
    stepsGranted &&
    newestSteps !== null &&
    now - newestSteps.minute * MS_PER_MINUTE >= 0 &&
    now - newestSteps.minute * MS_PER_MINUTE <=
      STEPS_MAX_AGE_MINUTES * MS_PER_MINUTE;
  let sittingMin: number | null = null;
  if (stepsFresh && newestSteps !== null) {
    const asOf = episode?.asOf ?? now;
    const resets = movementResets(episodeMinutes)
      .map((minute) => minute * MS_PER_MINUTE)
      .filter((ms) => ms <= asOf);
    const gapResetsMs = gapResets(episodeMinutes)
      .map((minute) => minute * MS_PER_MINUTE)
      .filter((ms) => ms <= asOf);
    const lastReset = resets.at(-1);
    const lastGap = gapResetsMs.at(-1);
    const lastKnownReset = Math.max(
      lastReset ?? Number.NEGATIVE_INFINITY,
      lastGap ?? Number.NEGATIVE_INFINITY,
    );
    if (Number.isFinite(lastKnownReset)) {
      sittingMin = Math.max(
        0,
        Math.floor((asOf - lastKnownReset) / MS_PER_MINUTE),
      );
    } else {
      const known = episodeMinutes
        .filter((row) => row.steps !== null && Number.isFinite(row.steps))
        .map((row) => row.minute * MS_PER_MINUTE);
      const first = known.length > 0 ? Math.min(...known) : null;
      if (first !== null) {
        sittingMin = Math.max(0, Math.floor((asOf - first) / MS_PER_MINUTE));
      }
    }
  }

  const sleepAsleepMin = readiness
    ? (base.nights.find((night) => night.sleepEnd === readiness.sleepEnd)
        ?.asleepMin ?? null)
    : null;
  const needResult = episode
    ? breakNeed({
        elapsedMin: episode.elapsedMin,
        targetMin: episode.targetMin,
        sittingMin,
        readinessScore: readiness?.score ?? null,
        sleepAsleepMin,
        dayFocusedMin: focusedMinutes(base.spans, now, episode),
        body: bodyInput,
      })
    : null;
  const need = needResult
    ? {
        p: needResult.p,
        level: needResult.level,
        coverage: needResult.coverage,
        reasons: needResult.reasons,
        missing: needResult.missing,
        breakMin: needResult.breakMin,
      }
    : null;

  const newestHr = newestRowWhere(minuteRows, effectiveHeartRate);
  const newestLiveRmssd = newestRowWhere(
    minuteRows,
    (row) => row.live_rmssd,
  );
  const newestLiveResp = newestRowWhere(minuteRows, (row) => row.live_resp);

  const sync: SyncSummary = buildSyncSummaryFromData(mode, {
    state: base.state,
    parts: base.parts,
    nights: base.nightsCount,
    connection: base.connection,
  });

  const state =
    openSpan === null
      ? "idle"
      : openSpan.kind === "block"
        ? "working"
        : "on_break";

  const pendingNudge =
    base.pendingNudge !== null &&
    settings.nudgesEnabled &&
    !(settings.pausedUntil !== null && settings.pausedUntil > now) &&
    episode !== null &&
    base.pendingNudge.episode_key === episode.key &&
    base.pendingNudge.at >
      now - NUDGE_PENDING_TTL_MINUTES * MS_PER_MINUTE
      ? {
          id: base.pendingNudge.id,
          plannedMin: base.pendingNudge.planned_min,
          at: base.pendingNudge.at,
        }
      : null;

  const view: NowView = {
    now,
    state,
    nextTargetMin,
    span: openSpan
      ? {
          id: openSpan.id,
          kind: openSpan.kind,
          startedAt: openSpan.startedAt,
          targetMin: openSpan.targetMin,
        }
      : null,
    episode,
    need,
    readiness,
    signals: {
      hr: signalFor(
        granted.has("vitals"),
        newestHr,
        now,
        HR_MAX_AGE_MINUTES,
      ),
      hrAboveNormal: needResult?.bodyState.aboveNormal ?? null,
      steps: signalFor(
        stepsGranted,
        newestSteps,
        now,
        STEPS_MAX_AGE_MINUTES,
      ),
      sittingMin,
      rmssd: signalFor(
        true,
        newestLiveRmssd,
        now,
        LIVE_MAX_AGE_MINUTES,
      ),
      respiration: signalFor(
        true,
        newestLiveResp,
        now,
        LIVE_MAX_AGE_MINUTES,
      ),
      live,
    },
    nudge: pendingNudge,
    pausedUntil:
      settings.pausedUntil !== null && settings.pausedUntil > now
        ? settings.pausedUntil
        : null,
    sync,
  };

  return { view, episodeKey: episode?.key ?? null };
}
