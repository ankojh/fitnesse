import { ROBUST_SCALE_FACTOR } from "../../shared/constants";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const low = sorted[mid - 1];
  const high = sorted[mid];
  if (low === undefined || high === undefined) return null;
  return (low + high) / 2;
}

export function mad(values: number[]): number | null {
  const center = median(values);
  if (center === null) return null;
  return median(values.map((value) => Math.abs(value - center)));
}

export function robustScale(values: number[], floor: number): number | null {
  const deviation = mad(values);
  if (deviation === null) return null;
  return Math.max(ROBUST_SCALE_FACTOR * deviation, floor);
}

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export interface HistogramEntry {
  value: number;
  count: number;
}

export function medianFromHistogram(
  entries: readonly HistogramEntry[],
): number | null {
  const rows = entries
    .filter((entry) => entry.count > 0 && Number.isFinite(entry.value))
    .sort((a, b) => a.value - b.value);
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (total === 0) return null;
  const position = (index: number): number => {
    let seen = 0;
    for (const row of rows) {
      seen += row.count;
      if (index < seen) return row.value;
    }
    return rows[rows.length - 1]?.value ?? 0;
  };
  const mid = Math.floor(total / 2);
  if (total % 2 === 1) return position(mid);
  return (position(mid - 1) + position(mid)) / 2;
}

export function scaleFromHistogram(
  entries: readonly HistogramEntry[],
  floor: number,
): number | null {
  const center = medianFromHistogram(entries);
  if (center === null) return null;
  const deviations = entries
    .filter((entry) => entry.count > 0 && Number.isFinite(entry.value))
    .map((entry) => ({
      value: Math.abs(entry.value - center),
      count: entry.count,
    }));
  const deviation = medianFromHistogram(deviations) ?? 0;
  return Math.max(ROBUST_SCALE_FACTOR * deviation, floor);
}
