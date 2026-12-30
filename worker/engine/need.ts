import {
  BODY_EARLY_END_MINUTE,
  BODY_EARLY_START_MINUTE,
  BODY_MIN_ELAPSED_MINUTES,
  BODY_MIN_USABLE_MINUTES,
  BODY_NORMAL_Z_OFFSET,
  BODY_RECENT_MINUTES,
  BODY_SIGNAL_MAX,
  BODY_SIGNAL_MIN,
  BODY_Z_DIVISOR,
  BODY_Z_MAX,
  BREAK_LONG_AFTER_ELAPSED_MINUTES,
  BREAK_LONG_MINUTES,
  BREAK_MEDIUM_MINUTES,
  BREAK_SHORT_MINUTES,
  BREAK_SHORT_UNTIL_ELAPSED_MINUTES,
  HR_MAX_AGE_MINUTES,
  HRV_LOG_RATIO_STEP,
  LEVEL_BREAK_MIN,
  LEVEL_FADING_MIN,
  LOW_LOAD_CAP,
  LOW_LOAD_MAX_ELAPSED_MINUTES,
  LOW_LOAD_THRESHOLD,
  NEED_BODY_WEIGHT,
  NEED_DAY_LOAD_FULL_MINUTES,
  NEED_DAY_LOAD_MAX,
  NEED_DAY_LOAD_WEIGHT,
  NEED_LOAD_MAX,
  NEED_LOAD_WEIGHT,
  NEED_LOGIT_BASE,
  NEED_SITTING_FULL_MINUTES,
  NEED_SITTING_MAX,
  NEED_SITTING_WEIGHT,
  NEED_SLEEP_MISSING,
  NEED_SLEEP_WEIGHT,
  OVERDUE_MIN_PROBABILITY,
  OVERDUE_RATIO,
  REASON_MAX_COUNT,
  REASON_MIN_IMPACT,
} from "../../shared/constants";
import type {
  DataCoverage,
  FeatureKey,
  Level,
  Reason,
} from "../../shared/types";
import { formatDuration } from "./readiness";
import { clamp, median, sigmoid } from "./stats";

export interface BodyMinute {
  minute: number;
  hr: number | null | undefined;
  steps: number | null | undefined;
  rmssd?: number | null;
  live?: boolean;
}

export interface BodyInput {
  minutes: readonly BodyMinute[];
  episodeStartMinute: number;
  nowMinute: number;
  live: boolean;
  seated: { seatedHr: number; seatedScale: number } | null;
}

export interface BodyState {
  s: number;
  hrUsable: boolean;
  aboveNormal: number | null;
  drift: number | null;
  hrvRise: number | null;
  recentHr: number | null;
  earlyHr: number | null;
  stepsUnknown: boolean;
}

export interface BreakNeedInput {
  elapsedMin: number;
  targetMin: number;
  sittingMin: number | null;
  readinessScore: number | null;
  sleepAsleepMin: number | null;
  dayFocusedMin: number;
  body: BodyInput;
}

export interface BreakNeedResult {
  p: number;
  level: Level;
  coverage: DataCoverage;
  reasons: Reason[];
  missing: FeatureKey[];
  breakMin: number;
  bodyState: BodyState;
}

function usable(row: BodyMinute, globalLive: boolean): boolean {
  if (
    row.hr === null ||
    row.hr === undefined ||
    !Number.isFinite(row.hr)
  ) {
    return false;
  }
  if (row.steps === 0) return true;
  if (row.steps === null || row.steps === undefined) {
    return row.live === true || (row.live === undefined && globalLive);
  }
  return false;
}

function bodyState(input: BodyInput, elapsedMin: number): BodyState {
  const byMinute = new Map<number, BodyMinute>();
  for (const row of input.minutes) {
    if (!Number.isFinite(row.minute)) continue;
    const minute = Math.trunc(row.minute);
    if (minute > input.nowMinute) continue;
    byMinute.set(minute, row);
  }
  const rows = [...byMinute.values()].sort((a, b) => a.minute - b.minute);
  const hrRows = rows.filter(
    (row) =>
      row.hr !== null &&
      row.hr !== undefined &&
      Number.isFinite(row.hr),
  );
  const newestHr = hrRows[hrRows.length - 1];
  const empty: BodyState = {
    s: 0,
    hrUsable: false,
    aboveNormal: null,
    drift: null,
    hrvRise: null,
    recentHr: null,
    earlyHr: null,
    stepsUnknown: false,
  };
  if (!newestHr) return empty;
  const newestHrMinute = Math.trunc(newestHr.minute);
  const hrAge = input.nowMinute - newestHrMinute;
  if (hrAge < 0 || hrAge > HR_MAX_AGE_MINUTES) return empty;

  const recentStart = newestHrMinute - (BODY_RECENT_MINUTES - 1);
  const recentUsable = rows.filter(
    (row) =>
      Math.trunc(row.minute) >= recentStart &&
      Math.trunc(row.minute) >= input.episodeStartMinute &&
      Math.trunc(row.minute) <= newestHrMinute &&
      usable(row, input.live),
  );
  const earlyUsable = rows.filter((row) => {
    const offset = Math.trunc(row.minute) - input.episodeStartMinute;
    return (
      offset >= BODY_EARLY_START_MINUTE &&
      offset <= BODY_EARLY_END_MINUTE &&
      usable(row, input.live)
    );
  });

  if (recentUsable.length < BODY_MIN_USABLE_MINUTES) return empty;
  const recentValues = recentUsable.map((row) => row.hr as number);
  const recentHr = median(recentValues);
  if (recentHr === null) return empty;
  const earlyValues = earlyUsable.map((row) => row.hr as number);
  const earlyHr =
    earlyUsable.length >= BODY_MIN_USABLE_MINUTES ? median(earlyValues) : null;

  const missingSteps = [...recentUsable, ...earlyUsable].some(
    (row) => row.steps === null || row.steps === undefined,
  );

  const seated = input.seated;
  const baselineReady =
    seated !== null &&
    Number.isFinite(seated.seatedHr) &&
    Number.isFinite(seated.seatedScale) &&
    seated.seatedScale > 0;

  let aboveNormal: number | null = null;
  if (baselineReady) {
    const z = (recentHr - seated.seatedHr) / seated.seatedScale;
    aboveNormal =
      clamp(z - BODY_NORMAL_Z_OFFSET, BODY_SIGNAL_MIN, BODY_Z_MAX) /
      BODY_Z_DIVISOR;
  }

  let drift: number | null = null;
  if (
    baselineReady &&
    elapsedMin >= BODY_MIN_ELAPSED_MINUTES &&
    earlyHr !== null
  ) {
    const d = (recentHr - earlyHr) / seated.seatedScale;
    drift =
      clamp(
        Math.abs(d) - BODY_NORMAL_Z_OFFSET,
        BODY_SIGNAL_MIN,
        BODY_Z_MAX,
      ) / BODY_Z_DIVISOR;
  }

  let hrvRise: number | null = null;
  if (
    baselineReady &&
    input.live &&
    elapsedMin >= BODY_MIN_ELAPSED_MINUTES &&
    recentUsable.length >= BODY_MIN_USABLE_MINUTES &&
    earlyUsable.length >= BODY_MIN_USABLE_MINUTES
  ) {
    const recentRmssdValues = recentUsable
      .map((row) => row.rmssd)
      .filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value) && value > 0,
      );
    const earlyRmssdValues = earlyUsable
      .map((row) => row.rmssd)
      .filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value) && value > 0,
      );
    if (
      recentRmssdValues.length >= BODY_MIN_USABLE_MINUTES &&
      earlyRmssdValues.length >= BODY_MIN_USABLE_MINUTES
    ) {
      const recentRmssd = median(recentRmssdValues);
      const earlyRmssd = median(earlyRmssdValues);
      if (
        recentRmssd !== null &&
        earlyRmssd !== null &&
        recentRmssd > 0 &&
        earlyRmssd > 0
      ) {
        hrvRise =
          clamp(
            Math.log(recentRmssd / earlyRmssd) / HRV_LOG_RATIO_STEP -
              BODY_NORMAL_Z_OFFSET,
            BODY_SIGNAL_MIN,
            BODY_Z_MAX,
          ) / BODY_Z_DIVISOR;
      }
    }
  }

  const available = [aboveNormal, drift, hrvRise].filter(
    (value): value is number => value !== null,
  );
  let s = available.length > 0 ? Math.max(...available) : 0;
  if (missingSteps) s /= 2;
  s = clamp(s, BODY_SIGNAL_MIN, BODY_SIGNAL_MAX);

  return {
    s,
    hrUsable: true,
    aboveNormal,
    drift,
    hrvRise,
    recentHr,
    earlyHr,
    stepsUnknown: missingSteps,
  };
}

function formatMinutes(value: number): string {
  return String(Math.round(value));
}

export function breakNeed(input: BreakNeedInput): BreakNeedResult {
  const elapsed = input.elapsedMin;
  const target = input.targetMin;
  const sittingKnown =
    input.sittingMin !== null && Number.isFinite(input.sittingMin);
  const sleepPresent =
    input.readinessScore !== null && Number.isFinite(input.readinessScore);

  const loadContribution =
    NEED_LOAD_WEIGHT * clamp(target > 0 ? elapsed / target : 0, 0, NEED_LOAD_MAX);
  const sittingContribution = sittingKnown
    ? NEED_SITTING_WEIGHT *
      clamp(
        input.sittingMin! / NEED_SITTING_FULL_MINUTES,
        0,
        NEED_SITTING_MAX,
      )
    : NEED_SITTING_WEIGHT *
      clamp(elapsed / NEED_SITTING_FULL_MINUTES, 0, NEED_SITTING_MAX);
  const sleepContribution = sleepPresent
    ? NEED_SLEEP_WEIGHT * (1 - clamp(input.readinessScore! / 100, 0, 1))
    : NEED_SLEEP_MISSING;
  const dayLoadContribution =
    NEED_DAY_LOAD_WEIGHT *
    clamp(input.dayFocusedMin / NEED_DAY_LOAD_FULL_MINUTES, 0, NEED_DAY_LOAD_MAX);
  const body = bodyState(input.body, elapsed);
  const bodyContribution =
    NEED_BODY_WEIGHT * clamp(body.s, BODY_SIGNAL_MIN, BODY_SIGNAL_MAX);

  const logit =
    NEED_LOGIT_BASE +
    loadContribution +
    sittingContribution +
    sleepContribution +
    dayLoadContribution +
    bodyContribution;
  let finalP = sigmoid(logit);
  if (
    elapsed < LOW_LOAD_MAX_ELAPSED_MINUTES ||
    loadContribution < LOW_LOAD_THRESHOLD
  ) {
    finalP = Math.min(finalP, LOW_LOAD_CAP);
  }
  if (target > 0 && elapsed / target >= OVERDUE_RATIO) {
    finalP = Math.max(finalP, OVERDUE_MIN_PROBABILITY);
  }
  const p = Math.round(finalP * 100) / 100;
  const level: Level =
    p < LEVEL_FADING_MIN
      ? "steady"
      : p < LEVEL_BREAK_MIN
        ? "fading"
        : "break";

  const missing: FeatureKey[] = [];
  if (!sittingKnown) missing.push("sitting");
  if (!sleepPresent) missing.push("sleep");

  const presentCount =
    (sittingKnown ? 1 : 0) + (body.hrUsable ? 1 : 0) + (sleepPresent ? 1 : 0);
  const coverage: DataCoverage =
    presentCount === 0
      ? "timer_only"
      : presentCount === 3
        ? "good"
        : "partial";

  const reasons: Reason[] = [];
  if (loadContribution >= REASON_MIN_IMPACT) {
    reasons.push({
      key: "load",
      text: `${formatMinutes(elapsed)} min on task, your target today is ${formatMinutes(target)}`,
      impact: loadContribution,
    });
  }
  if (sittingKnown && sittingContribution >= REASON_MIN_IMPACT) {
    reasons.push({
      key: "sitting",
      text: `Little movement for ${formatMinutes(input.sittingMin!)} min`,
      impact: sittingContribution,
    });
  }
  if (
    sleepPresent &&
    sleepContribution >= REASON_MIN_IMPACT &&
    input.sleepAsleepMin !== null &&
    Number.isFinite(input.sleepAsleepMin)
  ) {
    reasons.push({
      key: "sleep",
      text: `You slept ${formatDuration(input.sleepAsleepMin)}`,
      impact: sleepContribution,
    });
  }
  if (dayLoadContribution >= REASON_MIN_IMPACT) {
    reasons.push({
      key: "day_load",
      text: `${formatMinutes(input.dayFocusedMin)} min focused in the last 12 h`,
      impact: dayLoadContribution,
    });
  }
  if (bodyContribution >= REASON_MIN_IMPACT) {
    const largest = Math.max(
      body.aboveNormal ?? Number.NEGATIVE_INFINITY,
      body.drift ?? Number.NEGATIVE_INFINITY,
      body.hrvRise ?? Number.NEGATIVE_INFINITY,
    );
    const text =
      body.aboveNormal !== null && body.aboveNormal === largest
        ? "Heart rate is above your usual at your desk"
        : body.drift !== null && body.drift === largest
          ? "Heart rate has shifted from the start of this stretch"
          : "Heart rate variability has risen since the start of this stretch";
    reasons.push({
      key: "body",
      text,
      impact: bodyContribution,
    });
  }
  reasons.sort((a, b) => b.impact - a.impact);
  const topReasons = reasons.slice(0, REASON_MAX_COUNT);

  const breakMin =
    elapsed <= BREAK_SHORT_UNTIL_ELAPSED_MINUTES
      ? BREAK_SHORT_MINUTES
      : elapsed > BREAK_LONG_AFTER_ELAPSED_MINUTES
        ? BREAK_LONG_MINUTES
        : BREAK_MEDIUM_MINUTES;

  return {
    p,
    level,
    coverage,
    reasons: topReasons,
    missing,
    breakMin,
    bodyState: body,
  };
}
