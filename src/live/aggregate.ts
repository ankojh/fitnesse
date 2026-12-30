import {
  LIVE_BREATHING_MAX_HZ,
  LIVE_BREATHING_MIN_HZ,
  LIVE_BREATHING_MIN_SPAN_RATIO,
  LIVE_BREATHING_PEAK_POWER_RATIO,
  LIVE_BREATHING_SAMPLE_HZ,
  LIVE_BREATHING_WINDOW_MINUTES,
  LIVE_HR_MAX,
  LIVE_HR_MIN,
  LIVE_MIN_HR_SAMPLES,
  LIVE_RESP_MAX,
  LIVE_RESP_MIN,
  LIVE_RMSSD_MAX,
  LIVE_RMSSD_MIN,
  LIVE_RMSSD_MIN_INTERVALS,
  LIVE_RMSSD_MIN_KEPT_RATIO,
  LIVE_RMSSD_WINDOW_MINUTES,
  LIVE_RR_MAX_MS,
  LIVE_RR_MIN_MS,
  LIVE_RR_OUTLIER_RATIO,
  MS_PER_MINUTE,
} from "../../shared/constants";
import type { HeartRateMeasurement } from "./hrm";

export interface RrPoint {
  at: number;
  ms: number;
  segment: number;
}

export interface LiveMinuteRecord {
  minute: number;
  hr: number;
  rmssd: number | null;
  resp: number | null;
}

export interface RmssdStats {
  value: number | null;
  goodIntervals: number;
  totalIntervals: number;
  keptRatio: number;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) return null;
  return (low + high) / 2;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function rmssdStats(
  segments: readonly (readonly number[])[],
): RmssdStats {
  let totalIntervals = 0;
  let goodIntervals = 0;
  const keptRuns: number[][] = [];
  for (const segment of segments) {
    totalIntervals += segment.length;
    const rangeIndices: number[] = [];
    const rangeValues: number[] = [];
    segment.forEach((value, index) => {
      if (
        Number.isFinite(value) &&
        value >= LIVE_RR_MIN_MS &&
        value <= LIVE_RR_MAX_MS
      ) {
        rangeIndices.push(index);
        rangeValues.push(value);
      }
    });
    const keptFlags = new Array<boolean>(segment.length).fill(false);
    for (let index = 0; index < rangeValues.length; index += 1) {
      const value = rangeValues[index]!;
      const neighbours: number[] = [];
      for (let offset = 1; offset <= 3; offset += 1) {
        const before = rangeValues[index - offset];
        const after = rangeValues[index + offset];
        if (before !== undefined) neighbours.push(before);
        if (after !== undefined) neighbours.push(after);
      }
      const neighbourMedian = median(neighbours);
      const keep =
        neighbourMedian === null || neighbourMedian <= 0
          ? true
          : Math.abs(value - neighbourMedian) <=
            LIVE_RR_OUTLIER_RATIO * neighbourMedian;
      if (keep) {
        keptFlags[rangeIndices[index]!] = true;
        goodIntervals += 1;
      }
    }
    let run: number[] = [];
    for (let index = 0; index < segment.length; index += 1) {
      if (keptFlags[index]) {
        run.push(segment[index]!);
      } else if (run.length > 0) {
        keptRuns.push(run);
        run = [];
      }
    }
    if (run.length > 0) keptRuns.push(run);
  }
  const keptRatio =
    totalIntervals > 0 ? goodIntervals / totalIntervals : 0;
  if (
    goodIntervals < LIVE_RMSSD_MIN_INTERVALS ||
    keptRatio < LIVE_RMSSD_MIN_KEPT_RATIO
  ) {
    return {
      value: null,
      goodIntervals,
      totalIntervals,
      keptRatio,
    };
  }
  let sumSquares = 0;
  let differences = 0;
  for (const kept of keptRuns) {
    for (let index = 1; index < kept.length; index += 1) {
      const difference = kept[index]! - kept[index - 1]!;
      sumSquares += difference * difference;
      differences += 1;
    }
  }
  if (differences === 0) {
    return {
      value: null,
      goodIntervals,
      totalIntervals,
      keptRatio,
    };
  }
  return {
    value: Math.sqrt(sumSquares / differences),
    goodIntervals,
    totalIntervals,
    keptRatio,
  };
}

export function computeRmssd(
  input: readonly number[] | readonly (readonly number[])[],
): number | null {
  if (input.length === 0) return null;
  const segments: readonly (readonly number[])[] =
    typeof input[0] === "number"
      ? [input as readonly number[]]
      : (input as readonly (readonly number[])[]);
  return rmssdStats(segments).value;
}

export function estimateBreathing(
  input: readonly RrPoint[] | readonly number[],
  windowEndMs?: number,
): number | null {
  if (input.length === 0) return null;
  let points: RrPoint[];
  if (typeof input[0] === "number") {
    points = [];
    let at = 0;
    for (const ms of input as readonly number[]) {
      if (!Number.isFinite(ms) || ms <= 0) continue;
      at += ms;
      points.push({ at, ms, segment: 0 });
    }
  } else {
    points = [...(input as readonly RrPoint[])];
  }
  points = points
    .filter(
      (point) =>
        Number.isFinite(point.at) &&
        Number.isFinite(point.ms) &&
        point.ms > 0,
    )
    .sort((a, b) => a.at - b.at);
  if (points.length < 10) return null;

  const windowMs =
    LIVE_BREATHING_WINDOW_MINUTES * MS_PER_MINUTE;
  const lastAt = points[points.length - 1]!.at;
  const end = windowEndMs ?? lastAt;
  const start = end - windowMs;
  const inWindow = points.filter(
    (point) => point.at > start && point.at <= end,
  );
  if (inWindow.length < 10) return null;
  const latestSegment = inWindow[inWindow.length - 1]!.segment;
  const segmentPoints = inWindow.filter(
    (point) => point.segment === latestSegment,
  );
  if (segmentPoints.length < 10) return null;
  const span =
    segmentPoints[segmentPoints.length - 1]!.at -
    segmentPoints[0]!.at;
  if (span < windowMs * LIVE_BREATHING_MIN_SPAN_RATIO) return null;

  const sampleRate = LIVE_BREATHING_SAMPLE_HZ;
  const sampleCount = Math.round((windowMs / 1000) * sampleRate);
  if (sampleCount < 16) return null;
  const sampleStepMs = 1000 / sampleRate;
  const resampled = new Float64Array(sampleCount);
  let cursor = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const time = start + index * sampleStepMs;
    while (
      cursor < segmentPoints.length - 1 &&
      segmentPoints[cursor + 1]!.at < time
    ) {
      cursor += 1;
    }
    const current = segmentPoints[cursor]!;
    const next = segmentPoints[cursor + 1];
    if (!next || time <= current.at) {
      resampled[index] = current.ms;
    } else if (time >= next.at) {
      resampled[index] = next.ms;
    } else {
      const ratio = (time - current.at) / (next.at - current.at);
      resampled[index] =
        current.ms + (next.ms - current.ms) * ratio;
    }
  }

  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const x = (index * sampleStepMs) / 1000;
    const y = resampled[index]!;
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }
  const denominator = sampleCount * sumXX - sumX * sumX;
  const slope =
    denominator === 0
      ? 0
      : (sampleCount * sumXY - sumX * sumY) / denominator;
  const intercept = (sumY - slope * sumX) / sampleCount;
  const windowed = new Float64Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const x = (index * sampleStepMs) / 1000;
    const detrended = resampled[index]! - (intercept + slope * x);
    const hann =
      sampleCount > 1
        ? 0.5 *
          (1 - Math.cos((2 * Math.PI * index) / (sampleCount - 1)))
        : 1;
    windowed[index] = detrended * hann;
  }

  const durationSeconds = windowMs / 1000;
  const minK = Math.ceil(LIVE_BREATHING_MIN_HZ * durationSeconds);
  const maxK = Math.floor(LIVE_BREATHING_MAX_HZ * durationSeconds);
  if (maxK < minK) return null;
  const powers = new Float64Array(maxK + 2);
  for (let k = 0; k <= maxK + 1; k += 1) {
    let real = 0;
    let imaginary = 0;
    const step = (-2 * Math.PI * k) / sampleCount;
    for (let index = 0; index < sampleCount; index += 1) {
      const angle = step * index;
      real += windowed[index]! * Math.cos(angle);
      imaginary += windowed[index]! * Math.sin(angle);
    }
    powers[k] = real * real + imaginary * imaginary;
  }
  let bandPower = 0;
  let peakK = minK;
  let peakPower = -1;
  for (let k = minK; k <= maxK; k += 1) {
    const power = powers[k]!;
    bandPower += power;
    if (power > peakPower) {
      peakPower = power;
      peakK = k;
    }
  }
  if (bandPower <= 0) return null;
  const leftNeighbour = powers[peakK - 1] ?? 0;
  const rightNeighbour = powers[peakK + 1] ?? 0;
  if (!(peakPower > leftNeighbour && peakPower > rightNeighbour)) {
    return null;
  }
  let peakWithNeighbours = powers[peakK]!;
  if (peakK - 1 >= minK) peakWithNeighbours += powers[peakK - 1]!;
  if (peakK + 1 <= maxK) peakWithNeighbours += powers[peakK + 1]!;
  if (
    peakWithNeighbours / bandPower <
    LIVE_BREATHING_PEAK_POWER_RATIO
  ) {
    return null;
  }
  const frequency = peakK / durationSeconds;
  return round1(frequency * 60);
}

function segmentsFromPoints(
  points: readonly RrPoint[],
  start: number,
  end: number,
): number[][] | null {
  const inWindow = points
    .filter((point) => point.at > start && point.at <= end)
    .sort((a, b) => a.at - b.at);
  if (inWindow.length === 0) return null;
  const segments: number[][] = [];
  let segmentId: number | null = null;
  let current: number[] = [];
  for (const point of inWindow) {
    if (point.segment !== segmentId) {
      if (current.length > 0) segments.push(current);
      current = [];
      segmentId = point.segment;
    }
    current.push(point.ms);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export class LiveAggregator {
  private samples: { at: number; hr: number }[] = [];
  private rrPoints: RrPoint[] = [];
  private segment = 0;
  private finalized = new Set<number>();

  markDiscontinuity(): void {
    this.segment += 1;
  }

  addMeasurement(
    measurement: HeartRateMeasurement,
    serverNow: number,
  ): void {
    const contactLost =
      measurement.contactSupported && !measurement.contactDetected;
    if (contactLost) {
      this.segment += 1;
      return;
    }
    if (
      Number.isFinite(measurement.heartRate) &&
      measurement.heartRate >= LIVE_HR_MIN &&
      measurement.heartRate <= LIVE_HR_MAX
    ) {
      this.samples.push({
        at: serverNow,
        hr: measurement.heartRate,
      });
    }
    if (measurement.rrIntervals.length > 0) {
      let end = serverNow;
      const added: RrPoint[] = [];
      for (let index = measurement.rrIntervals.length - 1; index >= 0; index -= 1) {
        const ms = measurement.rrIntervals[index]!;
        if (!Number.isFinite(ms) || ms <= 0) continue;
        added.push({ at: end, ms, segment: this.segment });
        end -= ms;
      }
      added.reverse();
      this.rrPoints.push(...added);
    }
    this.prune(serverNow);
  }

  flush(serverNow: number): LiveMinuteRecord[] {
    const currentMinute = Math.floor(serverNow / MS_PER_MINUTE);
    const minutes = new Set<number>();
    for (const sample of this.samples) {
      const minute = Math.floor(sample.at / MS_PER_MINUTE);
      if (minute < currentMinute && !this.finalized.has(minute)) {
        minutes.add(minute);
      }
    }
    const records: LiveMinuteRecord[] = [];
    for (const minute of [...minutes].sort((a, b) => a - b)) {
      this.finalized.add(minute);
      const start = minute * MS_PER_MINUTE;
      const end = start + MS_PER_MINUTE;
      const hrSamples = this.samples.filter(
        (sample) => sample.at >= start && sample.at < end,
      );
      if (hrSamples.length < LIVE_MIN_HR_SAMPLES) continue;
      const medianHr = median(hrSamples.map((sample) => sample.hr));
      if (medianHr === null) continue;

      const rmssdSegments = segmentsFromPoints(
        this.rrPoints,
        end - LIVE_RMSSD_WINDOW_MINUTES * MS_PER_MINUTE,
        end,
      );
      const rmssdValue = rmssdSegments
        ? rmssdStats(rmssdSegments).value
        : null;
      const breathing = estimateBreathing(
        this.rrPoints.filter(
          (point) =>
            point.at >
              end -
                LIVE_BREATHING_WINDOW_MINUTES * MS_PER_MINUTE &&
            point.at <= end,
        ),
        end,
      );
      records.push({
        minute,
        hr: round1(medianHr),
        rmssd:
          rmssdValue !== null &&
          rmssdValue >= LIVE_RMSSD_MIN &&
          rmssdValue <= LIVE_RMSSD_MAX
            ? round1(rmssdValue)
            : null,
        resp:
          breathing !== null &&
          breathing >= LIVE_RESP_MIN &&
          breathing <= LIVE_RESP_MAX
            ? round1(breathing)
            : null,
      });
    }
    this.prune(serverNow);
    return records;
  }

  reset(): void {
    this.samples = [];
    this.rrPoints = [];
    this.segment = 0;
    this.finalized.clear();
  }

  private prune(serverNow: number): void {
    const cutoff = serverNow - 10 * MS_PER_MINUTE;
    this.samples = this.samples.filter((sample) => sample.at >= cutoff);
    this.rrPoints = this.rrPoints.filter((point) => point.at >= cutoff);
    const minMinute = Math.floor(cutoff / MS_PER_MINUTE) - 1;
    for (const minute of this.finalized) {
      if (minute < minMinute) this.finalized.delete(minute);
    }
  }
}
