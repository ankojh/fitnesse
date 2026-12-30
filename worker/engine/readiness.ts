import {
  HRV_LOG_SCALE_FLOOR,
  MS_PER_HOUR,
  OVERNIGHT_BASELINE_NIGHTS,
  OVERNIGHT_Z_THRESHOLD,
  READINESS_BAND_HIGH_MIN,
  READINESS_BAND_LOW_MIN,
  READINESS_BAND_NORMAL_MIN,
  READINESS_BASELINE_MIN_VALID,
  READINESS_BASELINE_NIGHTS,
  READINESS_BLOCK_MAX_MINUTES,
  READINESS_BLOCK_MIN_MINUTES,
  READINESS_BLOCK_MULTIPLIERS,
  READINESS_BLOCK_ROUND_TO,
  READINESS_NIGHT_MAX_AGE_HOURS,
  READINESS_SCORE_CENTER,
  READINESS_SCORE_SPREAD,
  READINESS_WEIGHT_HRV,
  READINESS_WEIGHT_RECENT_SLEEP,
  READINESS_WEIGHT_RHR,
  READINESS_WEIGHT_SLEEP,
  RECENT_SLEEP_DAYS,
  RECENT_SLEEP_MIN_DAYS,
  RESPIRATION_SCALE_FLOOR,
  RHR_SCALE_FLOOR,
  SLEEP_SCORE_FLOOR_MINUTES,
  SLEEP_SCORE_MAX,
  SPO2_UNUSUAL_DROP,
} from "../../shared/constants";
import type { Readiness, Settings } from "../../shared/types";
import type { NightPoint } from "../health/source";
import { addDays } from "../lib/time";
import { clamp, median, robustScale } from "./stats";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function validPositive(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function validFinite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function formatDuration(minutes: number): string {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours <= 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}

function sleepPartScore(asleepMin: number, needMin: number): number {
  const span = needMin - SLEEP_SCORE_FLOOR_MINUTES;
  if (span <= 0) return SLEEP_SCORE_MAX;
  return (
    SLEEP_SCORE_MAX *
    clamp((asleepMin - SLEEP_SCORE_FLOOR_MINUTES) / span, 0, 1)
  );
}

function bandFor(score: number): Readiness["band"] {
  if (score >= READINESS_BAND_HIGH_MIN) return "high";
  if (score >= READINESS_BAND_NORMAL_MIN) return "normal";
  if (score >= READINESS_BAND_LOW_MIN) return "low";
  return "very_low";
}

function blockMinutes(baseBlockMin: number, band: Readiness["band"]): number {
  const raw = baseBlockMin * READINESS_BLOCK_MULTIPLIERS[band];
  const rounded =
    Math.round(raw / READINESS_BLOCK_ROUND_TO) * READINESS_BLOCK_ROUND_TO;
  return clamp(
    rounded,
    READINESS_BLOCK_MIN_MINUTES,
    READINESS_BLOCK_MAX_MINUTES,
  );
}

function baselineValues(
  nights: readonly NightPoint[],
  pick: (night: NightPoint) => number | undefined,
  positiveOnly = true,
): number[] {
  const values: number[] = [];
  for (const night of nights) {
    const value = pick(night);
    if (positiveOnly) {
      if (validPositive(value)) values.push(value);
    } else if (validFinite(value)) {
      values.push(value);
    }
  }
  return values;
}

function signed1(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}`;
}

export function computeReadiness(
  nights: readonly NightPoint[],
  settings: Settings,
  now: number,
): Readiness | null {
  let scored: NightPoint | null = null;
  for (const night of nights) {
    if (!validFinite(night.sleepEnd)) continue;
    if (scored === null || night.sleepEnd! > scored.sleepEnd!) scored = night;
  }
  if (!scored || !validFinite(scored.sleepEnd)) return null;
  const sleepEnd = scored.sleepEnd;
  const ageMs = now - sleepEnd;
  if (
    ageMs < 0 ||
    ageMs > READINESS_NIGHT_MAX_AGE_HOURS * MS_PER_HOUR ||
    !validFinite(scored.asleepMin)
  ) {
    return null;
  }

  const before = nights
    .filter((night) => night.date < scored!.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  const baseline = before.slice(-READINESS_BASELINE_NIGHTS);

  const parts: Readiness["parts"] = [];
  const rawParts: { score: number; weight: number }[] = [];
  const addPart = (
    key: Readiness["parts"][number]["key"],
    rawScore: number,
    weight: number,
    text: string,
  ): void => {
    parts.push({ key, score: round2(rawScore), weight, text });
    rawParts.push({ score: rawScore, weight });
  };
  const sleepScore = sleepPartScore(scored.asleepMin, settings.sleepNeedMin);
  addPart(
    "sleep",
    sleepScore,
    READINESS_WEIGHT_SLEEP,
    `You slept ${formatDuration(scored.asleepMin)}.`,
  );

  const byDate = new Map<string, NightPoint>();
  for (const night of nights) byDate.set(night.date, night);
  const recentDates: string[] = [];
  for (let offset = 0; offset < RECENT_SLEEP_DAYS; offset += 1) {
    recentDates.push(addDays(scored.date, -offset));
  }
  const recentSleepValues: number[] = [];
  for (const date of recentDates) {
    const night = byDate.get(date);
    if (night && validFinite(night.asleepMin)) {
      recentSleepValues.push(night.asleepMin);
    }
  }
  if (recentSleepValues.length >= RECENT_SLEEP_MIN_DAYS) {
    const mean =
      recentSleepValues.reduce((sum, value) => sum + value, 0) /
      recentSleepValues.length;
    addPart(
      "recent_sleep",
      sleepPartScore(mean, settings.sleepNeedMin),
      READINESS_WEIGHT_RECENT_SLEEP,
      `Across ${recentSleepValues.length} nights you averaged ${formatDuration(mean)}.`,
    );
  }

  const hrvBaseline = baselineValues(baseline, (night) => night.hrvMs);
  const rhrBaseline = baselineValues(baseline, (night) => night.rhr);

  if (hrvBaseline.length >= READINESS_BASELINE_MIN_VALID && validPositive(scored.hrvMs)) {
    const logs = hrvBaseline.map((value) => Math.log(value));
    const center = median(logs);
    const spread = robustScale(logs, HRV_LOG_SCALE_FLOOR);
    if (center !== null && spread !== null && spread > 0) {
      const z = (Math.log(scored.hrvMs) - center) / spread;
      const score = clamp(
        READINESS_SCORE_CENTER + READINESS_SCORE_SPREAD * z,
        0,
        100,
      );
      const usual = median(hrvBaseline) ?? Math.exp(center);
      addPart(
        "hrv",
        score,
        READINESS_WEIGHT_HRV,
        `HRV was ${scored.hrvMs.toFixed(1)} ms, compared with your usual ${usual.toFixed(1)} ms.`,
      );
    }
  }

  if (rhrBaseline.length >= READINESS_BASELINE_MIN_VALID && validPositive(scored.rhr)) {
    const center = median(rhrBaseline);
    const spread = robustScale(rhrBaseline, RHR_SCALE_FLOOR);
    if (center !== null && spread !== null && spread > 0) {
      const z = (scored.rhr - center) / spread;
      const score = clamp(
        READINESS_SCORE_CENTER - READINESS_SCORE_SPREAD * z,
        0,
        100,
      );
      addPart(
        "rhr",
        score,
        READINESS_WEIGHT_RHR,
        `Resting heart rate was ${Math.round(scored.rhr)} bpm, compared with your usual ${Math.round(center)} bpm.`,
      );
    }
  }

  const totalWeight = rawParts.reduce((sum, part) => sum + part.weight, 0);
  const weighted = rawParts.reduce(
    (sum, part) => sum + part.score * part.weight,
    0,
  );
  const score = totalWeight > 0 ? Math.round(weighted / totalWeight) : 0;
  const band = bandFor(score);

  const learning =
    hrvBaseline.length < READINESS_BASELINE_MIN_VALID ||
    rhrBaseline.length < READINESS_BASELINE_MIN_VALID
      ? {
          nights: Math.min(hrvBaseline.length, rhrBaseline.length),
          needed: READINESS_BASELINE_MIN_VALID,
        }
      : null;

  const overnight: Readiness["overnight"] = [];

  if (validFinite(scored.respRate)) {
    const values = baselineValues(baseline, (night) => night.respRate);
    const usual =
      values.length >= OVERNIGHT_BASELINE_NIGHTS ? median(values) : null;
    const spread =
      usual !== null ? robustScale(values, RESPIRATION_SCALE_FLOOR) : null;
    const unusual =
      usual !== null &&
      spread !== null &&
      spread > 0 &&
      Math.abs((scored.respRate - usual) / spread) > OVERNIGHT_Z_THRESHOLD;
    overnight.push({
      key: "resp",
      value: scored.respRate,
      usual,
      unusual,
      text: `Breathing ${scored.respRate.toFixed(1)} a minute${
        usual !== null ? `, usually ${usual.toFixed(1)}` : ""
      }`,
    });
  }

  if (validFinite(scored.spo2Avg)) {
    const values = baselineValues(baseline, (night) => night.spo2Avg);
    const usual =
      values.length >= OVERNIGHT_BASELINE_NIGHTS ? median(values) : null;
    const unusual =
      usual !== null && scored.spo2Avg < usual - SPO2_UNUSUAL_DROP;
    overnight.push({
      key: "spo2",
      value: scored.spo2Avg,
      usual,
      unusual,
      text: `Blood oxygen ${scored.spo2Avg.toFixed(1)}%${
        usual !== null ? `, usually ${usual.toFixed(1)}%` : ""
      }`,
    });
  }

  if (validFinite(scored.tempDeltaC)) {
    const values = baselineValues(
      baseline,
      (night) => night.tempDeltaC,
      false,
    );
    const usual =
      values.length >= OVERNIGHT_BASELINE_NIGHTS ? median(values) : null;
    const unusual =
      usual !== null &&
      validFinite(scored.tempSdC) &&
      scored.tempSdC > 0 &&
      Math.abs(scored.tempDeltaC / scored.tempSdC) > OVERNIGHT_Z_THRESHOLD;
    overnight.push({
      key: "temp",
      value: scored.tempDeltaC,
      usual,
      unusual,
      text: `Skin temperature ${signed1(scored.tempDeltaC)} °C${
        usual !== null ? `, usually ${signed1(usual)} °C` : ""
      }`,
    });
  }

  return {
    date: scored.date,
    sleepEnd,
    score,
    band,
    blockMin: blockMinutes(settings.baseBlockMin, band),
    parts,
    overnight,
    learning,
  };
}
