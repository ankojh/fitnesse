import {
  EXPORT_PAGE_LIMIT,
  EXPORT_TABLES,
} from "../../shared/constants";

export type ExportTable = (typeof EXPORT_TABLES)[number];

interface ExportSpec {
  columns: string;
  key: string;
  numericKey: boolean;
}

const EXPORT_SPECS: Record<ExportTable, ExportSpec> = {
  settings: {
    columns: "json, updated_at",
    key: "updated_at",
    numericKey: true,
  },
  minutes: {
    columns: "minute, hr, steps, live_hr, live_rmssd, live_resp",
    key: "minute",
    numericKey: true,
  },
  nights: {
    columns:
      "date, sleep_start, sleep_end, asleep_min, awake_min, hrv_ms, rhr, resp_rate, spo2_avg, temp_delta_c, temp_sd_c, updated_at",
    key: "date",
    numericKey: false,
  },
  spans: {
    columns:
      "id, kind, started_at, ended_at, target_min, end_reason, nudge_id",
    key: "id",
    numericKey: false,
  },
  checkins: {
    columns:
      "id, at, focus, source, span_id, elapsed_min, asleep_min",
    key: "id",
    numericKey: false,
  },
  nudges: {
    columns: "id, at, episode_key, planned_min, status, acted_at",
    key: "id",
    numericKey: false,
  },
  baselines: {
    columns: "seated_hr, seated_scale, seated_n, computed_at",
    key: "computed_at",
    numericKey: true,
  },
};

export function isExportTable(value: string): value is ExportTable {
  return (EXPORT_TABLES as readonly string[]).includes(value);
}

export class InvalidExportAfterError extends Error {}

export async function exportTablePage(
  db: D1Database,
  userId: string,
  table: ExportTable,
  after: string | null,
): Promise<{ rows: Record<string, unknown>[]; next: string | null }> {
  const spec = EXPORT_SPECS[table];
  let afterValue: string | number | null = null;
  if (after !== null && after.length > 0) {
    if (spec.numericKey) {
      if (!/^\d+$/.test(after)) {
        throw new InvalidExportAfterError("Invalid after key");
      }
      afterValue = Number(after);
    } else {
      afterValue = after;
    }
  }

  const params: (string | number)[] = [userId];
  let where = "user_id = ?1";
  if (afterValue !== null) {
    where += ` AND ${spec.key} > ?2`;
    params.push(afterValue);
  }
  params.push(EXPORT_PAGE_LIMIT + 1);
  const result = await db
    .prepare(
      `SELECT ${spec.columns}
       FROM ${table}
       WHERE ${where}
       ORDER BY ${spec.key} ASC
       LIMIT ?${params.length}`,
    )
    .bind(...params)
    .all<Record<string, unknown>>();
  const all = result.results;
  const rows = all.slice(0, EXPORT_PAGE_LIMIT);
  let next: string | null = null;
  if (all.length > EXPORT_PAGE_LIMIT) {
    const last = rows[rows.length - 1];
    if (last) next = String(last[spec.key]);
  }
  return { rows, next };
}
