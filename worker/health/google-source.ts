import { GOOGLE_REQUEST_TIMEOUT_MS, MAIN_SLEEP_MIN_MINUTES } from "../../shared/constants";
import type { ScopeGroup } from "../../shared/types";
import { scopeGroupsFromScopes } from "../auth/google";
import { getAccessToken } from "../auth/tokens";
import type { Env } from "../env";
import { addDays } from "../lib/time";
import type {
  DeviceInfo,
  HealthSource,
  MinutePoint,
  NightPoint,
} from "./source";

const HEALTH_API_BASE = "https://health.googleapis.com/v4";
const DATA_SOURCE_FAMILY = "users/me/dataSourceFamilies/google-wearables";
const MAX_PAGES = 10;
const ROLLUP_PAGE_SIZE = 1500;
const SLEEP_PAGE_SIZE = 25;
const DAILY_PAGE_SIZE = 1000;
const DEVICE_PAGE_SIZE = 100;

// Filter field names live here so a Google docs change is one edit.
const FILTER_FIELDS = {
  sleepEndCivil: "sleep.interval.civil_end_time",
  daily: {
    hrv: "daily_heart_rate_variability",
    rhr: "daily_resting_heart_rate",
    resp: "daily_respiratory_rate",
    spo2: "daily_oxygen_saturation",
    temp: "daily_sleep_temperature_derivations",
  },
} as const;

type DailyKey = keyof typeof FILTER_FIELDS.daily;

const DAILY_TYPES: readonly {
  key: DailyKey;
  dataType: string;
  field: string;
}[] = [
  {
    key: "hrv",
    dataType: "daily-heart-rate-variability",
    field: "dailyHeartRateVariability",
  },
  {
    key: "rhr",
    dataType: "daily-resting-heart-rate",
    field: "dailyRestingHeartRate",
  },
  {
    key: "resp",
    dataType: "daily-respiratory-rate",
    field: "dailyRespiratoryRate",
  },
  {
    key: "spo2",
    dataType: "daily-oxygen-saturation",
    field: "dailyOxygenSaturation",
  },
  {
    key: "temp",
    dataType: "daily-sleep-temperature-derivations",
    field: "dailySleepTemperatureDerivations",
  },
];

export class HealthApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super(code);
    this.name = "HealthApiError";
    this.code = code;
    this.retryable = retryable;
  }
}

export interface GoogleSourceOptions {
  env: Env;
  userId: string;
  scopes: string;
  fetchImpl: typeof fetch;
  now: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidShape(): never {
  throw new HealthApiError("invalid_response", false);
}

function finiteNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalInteger(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  if (parsed === undefined) return undefined;
  return Math.trunc(parsed);
}

function parseTimestamp(value: unknown): number {
  if (typeof value !== "string") invalidShape();
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) invalidShape();
  return ms;
}

function optionalTimestamp(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function parseDurationSeconds(value: unknown): number {
  if (typeof value !== "string") invalidShape();
  const match = /^([+-]?\d+(?:\.\d+)?)s$/.exec(value);
  if (!match) invalidShape();
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds)) invalidShape();
  return seconds;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function utcDate(ms: number): string {
  const date = new Date(ms);
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function dateObjectString(value: unknown): string {
  if (!isRecord(value)) invalidShape();
  const { year, month, day } = value;
  if (
    typeof year !== "number" ||
    typeof month !== "number" ||
    typeof day !== "number" ||
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    invalidShape();
  }
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

function errorReason(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body.error;
  if (isRecord(error)) {
    if (Array.isArray(error.details)) {
      for (const detail of error.details) {
        if (isRecord(detail) && typeof detail.reason === "string") {
          return detail.reason;
        }
      }
    }
    if (Array.isArray(error.errors)) {
      for (const detail of error.errors) {
        if (isRecord(detail) && typeof detail.reason === "string") {
          return detail.reason;
        }
      }
    }
    if (typeof error.reason === "string") return error.reason;
    if (typeof error.status === "string") return error.status;
  }
  if (typeof body.reason === "string") return body.reason;
  return null;
}

interface PageOptions<T> {
  scopeGroup: ScopeGroup;
  method: "GET" | "POST";
  urlForPage: (pageToken: string | null) => string;
  bodyForPage?: (pageToken: string | null) => unknown;
  listField: string;
  parse: (item: unknown) => T;
  removeScopeOnMissing?: boolean;
}

interface SleepSession {
  wakeDate: string;
  startMs: number;
  endMs: number;
  mainSleep: boolean | undefined;
  asleepMin: number | undefined;
  awakeMin: number | undefined;
}

interface DailyTemp {
  delta: number | undefined;
  sd: number | undefined;
}

export class GoogleSource implements HealthSource {
  readonly granted: Set<ScopeGroup>;
  private readonly env: Env;
  private readonly userId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: number;
  private accessToken: string | null = null;
  private readonly deniedDaily = new Set<DailyKey>();

  constructor(options: GoogleSourceOptions) {
    this.env = options.env;
    this.userId = options.userId;
    this.fetchImpl = options.fetchImpl;
    this.now = options.now;
    this.granted = scopeGroupsFromScopes(options.scopes);
  }

  private async token(force: boolean): Promise<string> {
    if (!force && this.accessToken) return this.accessToken;
    const token = await getAccessToken(this.env, this.userId, {
      force,
      fetch: this.fetchImpl,
      now: this.now,
    });
    this.accessToken = token;
    return token;
  }

  private async send(
    url: string,
    init: { method: "GET" | "POST"; body?: string },
    scopeGroup: ScopeGroup,
    removeScopeOnMissing = true,
    retried401 = false,
  ): Promise<unknown> {
    const accessToken = await this.token(false);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const signal = AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method,
        headers,
        body: init.body,
        signal,
      });
    } catch {
      if (signal.aborted) {
        throw new HealthApiError("timeout", true);
      }
      throw new HealthApiError("network", true);
    }

    if (response.status === 401) {
      if (retried401) {
        throw new HealthApiError("UNAUTHENTICATED", false);
      }
      this.accessToken = await this.token(true);
      return this.send(url, init, scopeGroup, removeScopeOnMissing, true);
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      if (signal.aborted) {
        throw new HealthApiError("timeout", true);
      }
      throw new HealthApiError("network", true);
    }
    let body: unknown = null;
    let parsed = false;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as unknown;
        parsed = true;
      } catch {
        parsed = false;
      }
    }

    if (!response.ok) {
      const reason = errorReason(body);
      if (response.status === 403 && reason === "MISSING_OAUTH_SCOPE") {
        if (removeScopeOnMissing) this.granted.delete(scopeGroup);
        throw new HealthApiError("MISSING_OAUTH_SCOPE", false);
      }
      if (response.status === 429) {
        throw new HealthApiError("http_429", true);
      }
      if (response.status >= 500) {
        throw new HealthApiError(`http_${response.status}`, true);
      }
      throw new HealthApiError(`http_${response.status}`, false);
    }

    if (!parsed) {
      throw new HealthApiError("invalid_json", false);
    }
    return body;
  }

  private async fetchPages<T>(options: PageOptions<T>): Promise<T[]> {
    const items: T[] = [];
    let pageToken: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = options.urlForPage(pageToken);
      const body =
        options.method === "POST" && options.bodyForPage
          ? JSON.stringify(options.bodyForPage(pageToken))
          : undefined;
      const response = await this.send(
        url,
        { method: options.method, body },
        options.scopeGroup,
        options.removeScopeOnMissing ?? true,
      );
      if (!isRecord(response)) invalidShape();
      const rawList = response[options.listField];
      if (rawList === undefined) return items;
      if (!Array.isArray(rawList)) invalidShape();
      for (const item of rawList) {
        items.push(options.parse(item));
      }
      const next = response.nextPageToken;
      if (next === undefined || next === null || next === "") return items;
      if (typeof next !== "string") invalidShape();
      pageToken = next;
      if (page === MAX_PAGES - 1) {
        throw new HealthApiError("page_limit", false);
      }
    }
    throw new HealthApiError("page_limit", false);
  }

  private reconcileUrl(
    dataType: string,
    filter: string,
    pageSize: number,
    pageToken: string | null,
  ): string {
    const search = new URLSearchParams();
    search.set("filter", filter);
    search.set("pageSize", String(pageSize));
    search.set("dataSourceFamily", DATA_SOURCE_FAMILY);
    if (pageToken) search.set("pageToken", pageToken);
    return `${HEALTH_API_BASE}/users/me/dataTypes/${dataType}/dataPoints:reconcile?${search.toString()}`;
  }

  private rollupUrl(dataType: string): string {
    return `${HEALTH_API_BASE}/users/me/dataTypes/${dataType}/dataPoints:rollUp`;
  }

  private async rollup(
    dataType: "heart-rate" | "steps",
    field: "heartRate" | "steps",
    valueField: "beatsPerMinuteAvg" | "countSum",
    fromMinute: number,
    toMinute: number,
    scopeGroup: ScopeGroup,
  ): Promise<MinutePoint[]> {
    const from = Math.floor(fromMinute);
    const to = Math.ceil(toMinute);
    if (to <= from) return [];
    const points = await this.fetchPages<MinutePoint>({
      scopeGroup,
      method: "POST",
      urlForPage: () => this.rollupUrl(dataType),
      bodyForPage: (pageToken) => {
        const body: Record<string, unknown> = {
          range: {
            startTime: new Date(from * 60_000).toISOString(),
            endTime: new Date(to * 60_000).toISOString(),
          },
          windowSize: "60s",
          pageSize: ROLLUP_PAGE_SIZE,
          dataSourceFamily: DATA_SOURCE_FAMILY,
        };
        if (pageToken) body.pageToken = pageToken;
        return body;
      },
      listField: "rollupDataPoints",
      parse: (item) => {
        if (!isRecord(item)) invalidShape();
        const minute = Math.floor(parseTimestamp(item.startTime) / 60_000);
        const container = item[field];
        if (container !== undefined && !isRecord(container)) invalidShape();
        const rawValue = isRecord(container) ? container[valueField] : undefined;
        const value = finiteNumber(rawValue);
        return field === "heartRate"
          ? { minute, ...(value !== undefined ? { hr: value } : {}) }
          : { minute, ...(value !== undefined ? { steps: value } : {}) };
      },
    });
    const byMinute = new Map<number, MinutePoint>();
    for (const point of points) {
      if (point.minute < from || point.minute >= to) continue;
      if (field === "heartRate") {
        if (point.hr === undefined) continue;
        byMinute.set(point.minute, { minute: point.minute, hr: point.hr });
      } else {
        if (point.steps === undefined) continue;
        byMinute.set(point.minute, {
          minute: point.minute,
          steps: point.steps,
        });
      }
    }
    return [...byMinute.values()].sort((a, b) => a.minute - b.minute);
  }

  heartRate(fromMinute: number, toMinute: number): Promise<MinutePoint[]> {
    if (!this.granted.has("vitals")) return Promise.resolve([]);
    return this.rollup(
      "heart-rate",
      "heartRate",
      "beatsPerMinuteAvg",
      fromMinute,
      toMinute,
      "vitals",
    );
  }

  steps(fromMinute: number, toMinute: number): Promise<MinutePoint[]> {
    if (!this.granted.has("activity")) return Promise.resolve([]);
    return this.rollup(
      "steps",
      "steps",
      "countSum",
      fromMinute,
      toMinute,
      "activity",
    );
  }

  private async fetchSleep(fromDate: string, toDate: string): Promise<SleepSession[]> {
    const filter = `${FILTER_FIELDS.sleepEndCivil} >= "${fromDate}" AND ${FILTER_FIELDS.sleepEndCivil} < "${addDays(toDate, 1)}"`;
    return this.fetchPages<SleepSession>({
      scopeGroup: "sleep",
      method: "GET",
      urlForPage: (pageToken) =>
        this.reconcileUrl("sleep", filter, SLEEP_PAGE_SIZE, pageToken),
      listField: "dataPoints",
      parse: (item) => {
        if (!isRecord(item)) invalidShape();
        const sleep = item.sleep;
        if (!isRecord(sleep)) invalidShape();
        const interval = sleep.interval;
        if (!isRecord(interval)) invalidShape();
        const startMs = parseTimestamp(interval.startTime);
        const endMs = parseTimestamp(interval.endTime);
        const offsetSeconds = parseDurationSeconds(interval.endUtcOffset);
        const wakeDate = utcDate(endMs + offsetSeconds * 1000);

        let mainSleep: boolean | undefined;
        const metadata = sleep.metadata;
        if (metadata !== undefined && metadata !== null) {
          if (!isRecord(metadata)) invalidShape();
          if (typeof metadata.mainSleep === "boolean") {
            mainSleep = metadata.mainSleep;
          } else if (metadata.nap === true) {
            mainSleep = false;
          }
        }

        let asleepMin: number | undefined;
        let awakeMin: number | undefined;
        const summary = sleep.summary;
        if (summary !== undefined && summary !== null) {
          if (!isRecord(summary)) invalidShape();
          asleepMin = optionalInteger(summary.minutesAsleep);
          awakeMin = optionalInteger(summary.minutesAwake);
        }

        return { wakeDate, startMs, endMs, mainSleep, asleepMin, awakeMin };
      },
    });
  }

  private chooseSleep(
    sessions: SleepSession[],
    fromDate: string,
    toDate: string,
  ): NightPoint[] {
    const byDate = new Map<string, SleepSession[]>();
    for (const session of sessions) {
      if (session.wakeDate < fromDate || session.wakeDate > toDate) continue;
      const list = byDate.get(session.wakeDate);
      if (list) list.push(session);
      else byDate.set(session.wakeDate, [session]);
    }
    const chosen: NightPoint[] = [];
    const dates = [...byDate.keys()].sort();
    for (const date of dates) {
      const list = byDate.get(date) ?? [];
      const main = list.filter((session) => session.mainSleep === true);
      let selected: SleepSession | undefined;
      if (main.length > 0) {
        selected = [...main].sort(
          (a, b) => b.endMs - b.startMs - (a.endMs - a.startMs) || b.endMs - a.endMs,
        )[0];
      } else if (list.every((session) => session.mainSleep === undefined)) {
        const longEnough = list.filter(
          (session) =>
            session.endMs - session.startMs >= MAIN_SLEEP_MIN_MINUTES * 60_000,
        );
        selected = [...longEnough].sort(
          (a, b) => b.endMs - b.startMs - (a.endMs - a.startMs) || b.endMs - a.endMs,
        )[0];
      }
      if (!selected) continue;
      chosen.push({
        date,
        sleepStart: selected.startMs,
        sleepEnd: selected.endMs,
        ...(selected.asleepMin !== undefined
          ? { asleepMin: selected.asleepMin }
          : {}),
        ...(selected.awakeMin !== undefined
          ? { awakeMin: selected.awakeMin }
          : {}),
      });
    }
    return chosen;
  }

  private async fetchDaily<T>(
    dataType: string,
    field: string,
    filterField: string,
    fromDate: string,
    toDate: string,
    parse: (value: Record<string, unknown>) => { date: string; value: T },
  ): Promise<Map<string, T>> {
    const filter = `${filterField}.date >= "${fromDate}" AND ${filterField}.date < "${addDays(toDate, 1)}"`;
    const items = await this.fetchPages<{ date: string; value: T }>({
      scopeGroup: "vitals",
      method: "GET",
      urlForPage: (pageToken) =>
        this.reconcileUrl(dataType, filter, DAILY_PAGE_SIZE, pageToken),
      listField: "dataPoints",
      removeScopeOnMissing: false,
      parse: (item) => {
        if (!isRecord(item)) invalidShape();
        const container = item[field];
        if (!isRecord(container)) invalidShape();
        return parse(container);
      },
    });
    const map = new Map<string, T>();
    for (const item of items) map.set(item.date, item.value);
    return map;
  }

  private async fetchDailyValues(
    fromDate: string,
    toDate: string,
  ): Promise<{
    hrv: Map<string, number>;
    rhr: Map<string, number>;
    resp: Map<string, number>;
    spo2: Map<string, number>;
    temp: Map<string, DailyTemp>;
  }> {
    const hrv = new Map<string, number>();
    const rhr = new Map<string, number>();
    const resp = new Map<string, number>();
    const spo2 = new Map<string, number>();
    const temp = new Map<string, DailyTemp>();

    for (const type of DAILY_TYPES) {
      if (!this.granted.has("vitals") || this.deniedDaily.has(type.key)) continue;
      const isSpo2 = type.key === "spo2";
      const queryFrom = isSpo2 ? addDays(fromDate, -1) : fromDate;
      const queryTo = isSpo2 ? addDays(toDate, 1) : toDate;
      try {
        if (type.key === "hrv") {
          const values = await this.fetchDaily(
            type.dataType,
            type.field,
            FILTER_FIELDS.daily.hrv,
            queryFrom,
            queryTo,
            (value) => ({
              date: dateObjectString(value.date),
              value: finiteNumber(value.averageHeartRateVariabilityMilliseconds),
            }),
          );
          for (const [date, value] of values) {
            if (value !== undefined) hrv.set(date, value);
          }
        } else if (type.key === "rhr") {
          const values = await this.fetchDaily(
            type.dataType,
            type.field,
            FILTER_FIELDS.daily.rhr,
            queryFrom,
            queryTo,
            (value) => ({
              date: dateObjectString(value.date),
              value: finiteNumber(value.beatsPerMinute),
            }),
          );
          for (const [date, value] of values) {
            if (value !== undefined) rhr.set(date, value);
          }
        } else if (type.key === "resp") {
          const values = await this.fetchDaily(
            type.dataType,
            type.field,
            FILTER_FIELDS.daily.resp,
            queryFrom,
            queryTo,
            (value) => ({
              date: dateObjectString(value.date),
              value: finiteNumber(value.breathsPerMinute),
            }),
          );
          for (const [date, value] of values) {
            if (value !== undefined) resp.set(date, value);
          }
        } else if (type.key === "spo2") {
          const values = await this.fetchDaily(
            type.dataType,
            type.field,
            FILTER_FIELDS.daily.spo2,
            queryFrom,
            queryTo,
            (value) => ({
              date: dateObjectString(value.date),
              value: finiteNumber(value.averagePercentage),
            }),
          );
          for (const [date, value] of values) {
            if (value !== undefined) spo2.set(date, value);
          }
        } else {
          const values = await this.fetchDaily<DailyTemp>(
            type.dataType,
            type.field,
            FILTER_FIELDS.daily.temp,
            queryFrom,
            queryTo,
            (value) => {
              const nightly = finiteNumber(value.nightlyTemperatureCelsius);
              const baseline = finiteNumber(value.baselineTemperatureCelsius);
              const sd = finiteNumber(value.relativeNightlyStddev30dCelsius);
              const delta =
                nightly !== undefined && baseline !== undefined
                  ? nightly - baseline
                  : undefined;
              return {
                date: dateObjectString(value.date),
                value: { delta, sd },
              };
            },
          );
          for (const [date, value] of values) temp.set(date, value);
        }
      } catch (error) {
        if (error instanceof HealthApiError && error.code === "MISSING_OAUTH_SCOPE") {
          this.deniedDaily.add(type.key);
          continue;
        }
        throw error;
      }
    }

    return { hrv, rhr, resp, spo2, temp };
  }

  async nights(fromDate: string, toDate: string): Promise<NightPoint[]> {
    if (!this.granted.has("sleep")) return [];
    if (toDate < fromDate) return [];
    const sessions = await this.fetchSleep(fromDate, toDate);
    const chosen = this.chooseSleep(sessions, fromDate, toDate);
    if (chosen.length === 0) return [];
    if (!this.granted.has("vitals")) return chosen;

    const daily = await this.fetchDailyValues(fromDate, toDate);
    const spo2Counts = new Map<string, number>();
    for (const night of chosen) {
      if (night.sleepEnd === undefined) continue;
      const key = utcDate(night.sleepEnd);
      spo2Counts.set(key, (spo2Counts.get(key) ?? 0) + 1);
    }

    return chosen.map((night) => {
      const result: NightPoint = { ...night };
      const hrv = daily.hrv.get(night.date);
      if (hrv !== undefined) result.hrvMs = hrv;
      const rhr = daily.rhr.get(night.date);
      if (rhr !== undefined) result.rhr = rhr;
      const resp = daily.resp.get(night.date);
      if (resp !== undefined) result.respRate = resp;
      const temp = daily.temp.get(night.date);
      if (temp?.delta !== undefined) result.tempDeltaC = temp.delta;
      if (temp?.sd !== undefined) result.tempSdC = temp.sd;
      if (night.sleepEnd !== undefined) {
        const spo2Date = utcDate(night.sleepEnd);
        if (spo2Counts.get(spo2Date) === 1) {
          const spo2 = daily.spo2.get(spo2Date);
          if (spo2 !== undefined) result.spo2Avg = spo2;
        }
      }
      return result;
    });
  }

  async device(): Promise<DeviceInfo | null> {
    if (!this.granted.has("device")) return null;
    const devices = await this.fetchPages<{
      name: string | null;
      battery: number | null;
      syncedAt: number | null;
    } | null>({
      scopeGroup: "device",
      method: "GET",
      urlForPage: (pageToken) => {
        const search = new URLSearchParams();
        search.set("pageSize", String(DEVICE_PAGE_SIZE));
        if (pageToken) search.set("pageToken", pageToken);
        return `${HEALTH_API_BASE}/users/me/pairedDevices?${search.toString()}`;
      },
      listField: "pairedDevices",
      parse: (item) => {
        if (!isRecord(item)) invalidShape();
        if (item.deviceType !== "TRACKER") return null;
        const name =
          typeof item.deviceVersion === "string" && item.deviceVersion.length > 0
            ? item.deviceVersion
            : null;
        const batteryValue = finiteNumber(item.batteryLevel);
        const battery =
          batteryValue !== undefined ? Math.trunc(batteryValue) : null;
        return {
          name,
          battery,
          syncedAt: optionalTimestamp(item.lastSyncTime),
        };
      },
    });
    const trackers = devices.filter(
      (
        device,
      ): device is {
        name: string | null;
        battery: number | null;
        syncedAt: number | null;
      } => device !== null,
    );
    if (trackers.length === 0) return null;
    const preferred = trackers.filter((device) =>
      (device.name ?? "").toLowerCase().includes("air"),
    );
    const pool = preferred.length > 0 ? preferred : trackers;
    const sorted = [...pool].sort(
      (a, b) => (b.syncedAt ?? -Infinity) - (a.syncedAt ?? -Infinity),
    );
    return sorted[0] ?? null;
  }
}


