import {
  BASELINE_SYNC_INTERVAL_HOURS,
  DATA_RETENTION_DAYS,
  DEVICE_SYNC_INTERVAL_HOURS,
  MINUTES_BACKFILL_DAYS,
  MINUTES_BACKFILL_SLICE_HOURS,
  MINUTES_REFRESH_HOURS,
  MINUTES_REFRESH_INTERVAL_HOURS,
  MINUTES_RETENTION_DAYS,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  NIGHTS_BACKFILL_DAYS,
  NIGHTS_BACKFILL_PER_RUN,
  NIGHTS_SYNC_ACTIVE_INTERVAL_MINUTES,
  NIGHTS_SYNC_DATES,
  NIGHTS_SYNC_SETTLED_INTERVAL_HOURS,
  NIGHTS_SYNC_UNTIL_LOCAL_HOUR,
  PRUNE_BATCH_ROWS,
  PRUNE_SYNC_INTERVAL_HOURS,
  SCOPE_MISSING_RETRY_HOURS,
  SYNC_FAST_INTERVAL_MINUTES,
  SYNC_FIRST_WINDOW_MINUTES,
  SYNC_LEASE_MINUTES,
  SYNC_MAX_BACKFILL_HOURS,
  SYNC_OVERLAP_MINUTES,
  SYNC_REPAIR_DAYS,
  SYNC_RETRY_BASE_MINUTES,
  SYNC_RETRY_EXPONENT_BASE,
  SYNC_RETRY_MAX_HOURS,
} from "../../shared/constants";
import type { ScopeGroup } from "../../shared/types";
import { GoogleOAuthError } from "../auth/google";
import { randomToken } from "../auth/crypto";
import { ReauthNeeded } from "../auth/tokens";
import { getConnection } from "../db/connections";
import {
  getSyncParts,
  getSyncState,
  markPartFailure,
  markPartNotGranted,
  markPartSuccess,
  queueGapBackfills,
  releaseLease,
  setBackfillRange,
  setPartDue,
  tryAcquireLease,
  updateDevice,
  updateWatermark,
  type SyncPartName,
  type SyncPartRow,
} from "../db/sync";
import {
  pruneMinutes,
  upsertHeartRate,
  upsertNights,
  upsertSteps,
} from "../db/minutes";
import { pruneOldData } from "../db/prune";
import { getSettings } from "../db/settings";
import type { Env, Mode } from "../env";
import { addDays, localDate, localHour } from "../lib/time";
import { DemoSource } from "./demo-source";
import { GoogleSource, HealthApiError } from "./google-source";
import type { HealthSource, MinutePoint } from "./source";
import { refreshBaseline } from "../run/baseline";

const ALL_PARTS: readonly SyncPartName[] = [
  "hr",
  "steps",
  "nights",
  "device",
  "minutes_backfill",
  "nights_backfill",
  "baseline",
  "prune",
];

const OTHER_PRIORITY: readonly SyncPartName[] = [
  "minutes_backfill",
  "nights_backfill",
  "nights",
  "baseline",
  "device",
  "prune",
];

const BACKFILL_IDLE_MS = 365 * MS_PER_DAY;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function partGranted(part: SyncPartName, granted: Set<ScopeGroup>): boolean {
  switch (part) {
    case "hr":
      return granted.has("vitals");
    case "steps":
      return granted.has("activity");
    case "nights":
    case "nights_backfill":
      return granted.has("sleep");
    case "device":
      return granted.has("device");
    case "minutes_backfill":
      return granted.has("vitals") || granted.has("activity");
    case "prune":
      return true;
    case "baseline":
      return granted.has("vitals") && granted.has("activity");
  }
}

function retryDelayMs(failCount: number): number {
  const delay =
    SYNC_RETRY_BASE_MINUTES *
    MS_PER_MINUTE *
    Math.pow(SYNC_RETRY_EXPONENT_BASE, failCount - 1);
  return Math.min(delay, SYNC_RETRY_MAX_HOURS * MS_PER_HOUR);
}

function errorCode(error: unknown): string {
  if (error instanceof HealthApiError) return error.code;
  if (error instanceof ReauthNeeded) return "invalid_grant";
  if (error instanceof GoogleOAuthError) return error.code;
  return "error";
}

export async function createHealthSource(
  env: Env,
  mode: Mode,
  userId: string,
  now: number,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<HealthSource | null> {
  if (mode === "demo") {
    const settings = await getSettings(env.DB, userId);
    return new DemoSource(now, settings.timeZone ?? "UTC");
  }
  const connection = await getConnection(env.DB, userId);
  if (!connection || connection.status !== "active") return null;
  return new GoogleSource({
    env,
    userId,
    scopes: connection.scopes,
    fetchImpl,
    now,
  });
}

export function computeImportProgress(
  parts: SyncPartRow[],
  granted: Set<ScopeGroup>,
): number | null {
  const minutes = parts.find(
    (part) =>
      part.part === "minutes_backfill" &&
      (granted.has("vitals") || granted.has("activity")),
  );
  const nights = parts.find(
    (part) => part.part === "nights_backfill" && granted.has("sleep"),
  );
  if (!minutes && !nights) return null;
  const fractions: number[] = [];

  if (minutes) {
    if (
      minutes.cursor === null ||
      minutes.range_end === null ||
      minutes.cursor >= minutes.range_end
    ) {
      fractions.push(1);
    } else {
      const remaining = minutes.range_end - minutes.cursor;
      if (
        minutes.last_ok_at !== null &&
        remaining <= MINUTES_REFRESH_HOURS * MS_PER_HOUR
      ) {
        fractions.push(1);
      } else {
        const total = MINUTES_BACKFILL_DAYS * MS_PER_DAY;
        fractions.push(clamp(1 - remaining / total, 0, 1));
      }
    }
  }

  if (nights) {
    if (
      nights.cursor === null ||
      nights.range_end === null ||
      nights.cursor >= nights.range_end
    ) {
      fractions.push(1);
    } else {
      const remaining = nights.range_end - nights.cursor;
      const totalDays =
        nights.last_ok_at === null ? NIGHTS_BACKFILL_DAYS : SYNC_REPAIR_DAYS;
      fractions.push(clamp(1 - remaining / (totalDays * MS_PER_DAY), 0, 1));
    }
  }

  if (fractions.length === 0) return null;
  return Math.min(...fractions);
}

function filterMinutePoints(
  points: MinutePoint[],
  fromMinute: number,
  toMinute: number,
): MinutePoint[] {
  return points.filter(
    (point) =>
      Number.isFinite(point.minute) &&
      point.minute >= fromMinute &&
      point.minute < toMinute,
  );
}

function newestMinute(points: MinutePoint[]): number | null {
  let newest: number | null = null;
  for (const point of points) {
    if (newest === null || point.minute > newest) newest = point.minute;
  }
  return newest;
}

export async function syncStep(
  env: Env,
  userId: string,
  now: number,
  source: HealthSource,
): Promise<void> {
  const db = env.DB;
  const lockToken = randomToken();
  const acquired = await tryAcquireLease(
    db,
    userId,
    lockToken,
    now,
    now + SYNC_LEASE_MINUTES * MS_PER_MINUTE,
  );
  if (!acquired) return;

  let ranPart = false;
  let hadFailure = false;
  try {
    const state = await getSyncState(db, userId);
    if (!state) return;
    const partRows = await getSyncParts(db, userId);
    const parts = new Map<SyncPartName, SyncPartRow>();
    for (const row of partRows) parts.set(row.part, row);
    const settings = await getSettings(db, userId);
    const timeZone = settings.timeZone ?? "UTC";

    const failPart = async (
      part: SyncPartName,
      row: SyncPartRow,
      error: unknown,
    ): Promise<void> => {
      if (error instanceof HealthApiError && error.code === "MISSING_OAUTH_SCOPE") {
        await markPartNotGranted(db, {
          userId,
          part,
          lockToken,
          dueAt: now + SCOPE_MISSING_RETRY_HOURS * MS_PER_HOUR,
        });
        return;
      }
      const failCount = row.fail_count + 1;
      await markPartFailure(db, {
        userId,
        part,
        lockToken,
        dueAt: now + retryDelayMs(failCount),
        failCount,
        lastError: errorCode(error),
      });
      hadFailure = true;
    };

    for (const part of ALL_PARTS) {
      const row = parts.get(part);
      if (!row || row.due_at > now) continue;
      if (!partGranted(part, source.granted)) {
        await markPartNotGranted(db, {
          userId,
          part,
          lockToken,
          dueAt: now + SCOPE_MISSING_RETRY_HOURS * MS_PER_HOUR,
        });
      }
    }

    const dueRow = (part: SyncPartName): SyncPartRow | null => {
      const row = parts.get(part);
      if (!row || row.due_at > now) return null;
      if (!partGranted(part, source.granted)) return null;
      return row;
    };

    const nowMinute = Math.floor(now / MS_PER_MINUTE);
    const gapWatermarks: number[] = [];

    const hrRow = dueRow("hr");
    if (hrRow) {
      ranPart = true;
      try {
        let fromMinute =
          state.hr_through_minute === null
            ? nowMinute - SYNC_FIRST_WINDOW_MINUTES
            : state.hr_through_minute - SYNC_OVERLAP_MINUTES;
        const toMinute = nowMinute;
        const earliest = toMinute - SYNC_MAX_BACKFILL_HOURS * 60;
        const wasCut = fromMinute < earliest;
        if (wasCut) fromMinute = earliest;
        const raw =
          fromMinute < toMinute
            ? await source.heartRate(fromMinute, toMinute)
            : [];
        const points = filterMinutePoints(raw, fromMinute, toMinute).filter(
          (point) => point.hr !== undefined && Number.isFinite(point.hr),
        );
        if (wasCut && points.length > 0 && state.hr_through_minute !== null) {
          gapWatermarks.push(state.hr_through_minute);
        }
        await upsertHeartRate(
          db,
          userId,
          lockToken,
          points.map((point) => ({ minute: point.minute, hr: point.hr as number })),
        );
        const newest = newestMinute(points);
        if (newest !== null) {
          await updateWatermark(db, {
            userId,
            lockToken,
            kind: "hr",
            minute: newest,
          });
        }
        await markPartSuccess(db, {
          userId,
          part: "hr",
          lockToken,
          dueAt: now + SYNC_FAST_INTERVAL_MINUTES * MS_PER_MINUTE,
          lastOkAt: now,
          cursor: hrRow.cursor,
          rangeEnd: hrRow.range_end,
        });
      } catch (error) {
        await failPart("hr", hrRow, error);
      }
    }

    const stepsRow = dueRow("steps");
    if (stepsRow) {
      ranPart = true;
      try {
        let fromMinute =
          state.steps_through_minute === null
            ? nowMinute - SYNC_FIRST_WINDOW_MINUTES
            : state.steps_through_minute - SYNC_OVERLAP_MINUTES;
        const toMinute = nowMinute;
        const earliest = toMinute - SYNC_MAX_BACKFILL_HOURS * 60;
        const wasCut = fromMinute < earliest;
        if (wasCut) fromMinute = earliest;
        const raw =
          fromMinute < toMinute
            ? await source.steps(fromMinute, toMinute)
            : [];
        const points = filterMinutePoints(raw, fromMinute, toMinute).filter(
          (point) =>
            point.steps !== undefined && Number.isFinite(point.steps),
        );
        if (
          wasCut &&
          points.length > 0 &&
          state.steps_through_minute !== null
        ) {
          gapWatermarks.push(state.steps_through_minute);
        }
        await upsertSteps(
          db,
          userId,
          lockToken,
          points.map((point) => ({
            minute: point.minute,
            steps: point.steps as number,
          })),
        );
        const newest = newestMinute(points);
        if (newest !== null) {
          await updateWatermark(db, {
            userId,
            lockToken,
            kind: "steps",
            minute: newest,
          });
        }
        await markPartSuccess(db, {
          userId,
          part: "steps",
          lockToken,
          dueAt: now + SYNC_FAST_INTERVAL_MINUTES * MS_PER_MINUTE,
          lastOkAt: now,
          cursor: stepsRow.cursor,
          rangeEnd: stepsRow.range_end,
        });
      } catch (error) {
        await failPart("steps", stepsRow, error);
      }
    }

    if (gapWatermarks.length > 0) {
      const earliestWatermark = Math.min(...gapWatermarks);
      const minutesStart = Math.max(
        earliestWatermark * MS_PER_MINUTE,
        now - MINUTES_BACKFILL_DAYS * MS_PER_DAY,
      );
      const backfillsRunning = (
        ["minutes_backfill", "nights_backfill"] as const
      ).some((part) => {
        const row = parts.get(part);
        return (
          row !== undefined &&
          row.cursor !== null &&
          row.range_end !== null &&
          row.cursor < row.range_end
        );
      });
      if (minutesStart < now && !backfillsRunning) {
        const spanDays = Math.min(
          NIGHTS_BACKFILL_DAYS,
          Math.max(1, Math.ceil((now - minutesStart) / MS_PER_DAY)),
        );
        const nightsStart = source.granted.has("sleep")
          ? now - spanDays * MS_PER_DAY
          : null;
        await queueGapBackfills(db, {
          userId,
          lockToken,
          minutesStart,
          rangeEnd: now,
          nightsStart,
        });
        const setQueuedPart = (
          part: "minutes_backfill" | "nights_backfill",
          cursor: number,
          rangeEnd: number,
        ): void => {
          const existing = parts.get(part);
          if (existing) {
            existing.cursor = cursor;
            existing.range_end = rangeEnd;
            existing.due_at = now;
            existing.fail_count = 0;
            existing.last_error = null;
          } else {
            parts.set(part, {
              user_id: userId,
              part,
              due_at: now,
              fail_count: 0,
              last_ok_at: null,
              last_error: null,
              cursor,
              range_end: rangeEnd,
            });
          }
        };
        setQueuedPart("minutes_backfill", minutesStart, now);
        if (nightsStart !== null) {
          setQueuedPart("nights_backfill", nightsStart, now);
        }
      }
    }

    const otherCandidates: { part: SyncPartName; row: SyncPartRow }[] = [];
    for (const part of OTHER_PRIORITY) {
      const row = dueRow(part);
      if (row) otherCandidates.push({ part, row });
    }
    otherCandidates.sort(
      (a, b) =>
        a.row.due_at - b.row.due_at ||
        OTHER_PRIORITY.indexOf(a.part) - OTHER_PRIORITY.indexOf(b.part),
    );
    const other = otherCandidates[0];

    if (other) {
      ranPart = true;
      const { part, row } = other;
      try {
        if (part === "minutes_backfill") {
          let cursor = row.cursor;
          let rangeEnd = row.range_end;
          const runSlice = async (): Promise<void> => {
            if (cursor === null || rangeEnd === null) {
              await markPartSuccess(db, {
                userId,
                part,
                lockToken,
                dueAt: now + MINUTES_REFRESH_INTERVAL_HOURS * MS_PER_HOUR,
                lastOkAt: now,
                cursor,
                rangeEnd,
              });
              return;
            }
            const sliceStart = cursor;
            const sliceEnd = Math.min(
              cursor + MINUTES_BACKFILL_SLICE_HOURS * MS_PER_HOUR,
              rangeEnd,
            );
            const fromMinute = Math.floor(sliceStart / MS_PER_MINUTE);
            const toMinute = Math.floor(sliceEnd / MS_PER_MINUTE);
            const hrPoints =
              source.granted.has("vitals") && toMinute > fromMinute
                ? filterMinutePoints(
                    await source.heartRate(fromMinute, toMinute),
                    fromMinute,
                    toMinute,
                  ).filter(
                    (point) =>
                      point.hr !== undefined && Number.isFinite(point.hr),
                  )
                : [];
            const stepPoints =
              source.granted.has("activity") && toMinute > fromMinute
                ? filterMinutePoints(
                    await source.steps(fromMinute, toMinute),
                    fromMinute,
                    toMinute,
                  ).filter(
                    (point) =>
                      point.steps !== undefined &&
                      Number.isFinite(point.steps),
                  )
                : [];
            await upsertHeartRate(
              db,
              userId,
              lockToken,
              hrPoints.map((point) => ({
                minute: point.minute,
                hr: point.hr as number,
              })),
            );
            await upsertSteps(
              db,
              userId,
              lockToken,
              stepPoints.map((point) => ({
                minute: point.minute,
                steps: point.steps as number,
              })),
            );
            const finished = sliceEnd >= rangeEnd;
            await markPartSuccess(db, {
              userId,
              part,
              lockToken,
              dueAt: finished
                ? now + MINUTES_REFRESH_INTERVAL_HOURS * MS_PER_HOUR
                : now,
              lastOkAt: finished ? now : row.last_ok_at,
              cursor: finished ? rangeEnd : sliceEnd,
              rangeEnd,
            });
            if (finished) {
              await setPartDue(db, {
                userId,
                part: "baseline",
                lockToken,
                dueAt: now,
              });
            }
          };

          if (cursor !== null && rangeEnd !== null && cursor >= rangeEnd) {
            const nightsBackfill = parts.get("nights_backfill");
            const nightsDone =
              !source.granted.has("sleep") ||
              !nightsBackfill ||
              nightsBackfill.cursor === null ||
              nightsBackfill.range_end === null ||
              nightsBackfill.cursor >= nightsBackfill.range_end;
            if (!nightsDone) {
              await markPartSuccess(db, {
                userId,
                part,
                lockToken,
                dueAt: now + MS_PER_HOUR,
                lastOkAt: row.last_ok_at,
                cursor,
                rangeEnd,
              });
            } else {
              cursor = now - MINUTES_REFRESH_HOURS * MS_PER_HOUR;
              rangeEnd = now;
              await setBackfillRange(db, {
                userId,
                part,
                lockToken,
                cursor,
                rangeEnd,
                now,
              });
              await runSlice();
            }
          } else {
            await runSlice();
          }
        } else if (part === "nights_backfill") {
          const cursor = row.cursor;
          const rangeEnd = row.range_end;
          if (cursor === null || rangeEnd === null || cursor >= rangeEnd) {
            await markPartSuccess(db, {
              userId,
              part,
              lockToken,
              dueAt: now + BACKFILL_IDLE_MS,
              lastOkAt: row.last_ok_at,
              cursor,
              rangeEnd,
            });
          } else {
            const endDate = localDate(rangeEnd, timeZone);
            const firstDate = addDays(
              endDate,
              -(NIGHTS_BACKFILL_DAYS - 1),
            );
            const totalSpan = NIGHTS_BACKFILL_DAYS * MS_PER_DAY;
            const doneRaw = Math.round(
              (cursor - (rangeEnd - totalSpan)) / MS_PER_DAY,
            );
            const daysDone = clamp(
              doneRaw,
              0,
              NIGHTS_BACKFILL_DAYS,
            );
            const remaining = NIGHTS_BACKFILL_DAYS - daysDone;
            if (remaining <= 0) {
              await markPartSuccess(db, {
                userId,
                part,
                lockToken,
                dueAt: now + BACKFILL_IDLE_MS,
                lastOkAt: now,
                cursor: rangeEnd,
                rangeEnd,
              });
            } else {
              const count = Math.min(NIGHTS_BACKFILL_PER_RUN, remaining);
              const batchFrom = addDays(firstDate, daysDone);
              const batchTo = addDays(batchFrom, count - 1);
              const nights = await source.nights(batchFrom, batchTo);
              await upsertNights(db, userId, lockToken, nights, now);
              const newCursor = Math.min(
                rangeEnd,
                cursor + count * MS_PER_DAY,
              );
              const finished =
                newCursor >= rangeEnd ||
                daysDone + count >= NIGHTS_BACKFILL_DAYS;
              await markPartSuccess(db, {
                userId,
                part,
                lockToken,
                dueAt: finished ? now + BACKFILL_IDLE_MS : now,
                lastOkAt: finished ? now : row.last_ok_at,
                cursor: finished ? rangeEnd : newCursor,
                rangeEnd,
              });
              if (finished) {
                await setPartDue(db, {
                  userId,
                  part: "baseline",
                  lockToken,
                  dueAt: now,
                });
              }
            }
          }
        } else if (part === "nights") {
          const today = localDate(now, timeZone);
          const fromDate = addDays(today, -(NIGHTS_SYNC_DATES - 1));
          const nights = await source.nights(fromDate, today);
          await upsertNights(db, userId, lockToken, nights, now);
          const todays = nights.find((night) => night.date === today);
          const sleepPresent =
            todays !== undefined &&
            todays.sleepStart !== undefined &&
            todays.sleepEnd !== undefined &&
            todays.asleepMin !== undefined;
          const dailyPresent =
            !source.granted.has("vitals") ||
            (todays !== undefined &&
              todays.hrvMs !== undefined &&
              todays.rhr !== undefined &&
              todays.respRate !== undefined &&
              todays.spo2Avg !== undefined &&
              todays.tempDeltaC !== undefined);
          const settled =
            (sleepPresent && dailyPresent) ||
            localHour(now, timeZone) >= NIGHTS_SYNC_UNTIL_LOCAL_HOUR;
          await markPartSuccess(db, {
            userId,
            part,
            lockToken,
            dueAt:
              now +
              (settled
                ? NIGHTS_SYNC_SETTLED_INTERVAL_HOURS * MS_PER_HOUR
                : NIGHTS_SYNC_ACTIVE_INTERVAL_MINUTES * MS_PER_MINUTE),
            lastOkAt: now,
            cursor: row.cursor,
            rangeEnd: row.range_end,
          });
        } else if (part === "device") {
          const info = await source.device();
          await updateDevice(db, {
            userId,
            lockToken,
            name: info?.name ?? null,
            battery: info?.battery ?? null,
            syncedAt: info?.syncedAt ?? null,
          });
          await markPartSuccess(db, {
            userId,
            part,
            lockToken,
            dueAt: now + DEVICE_SYNC_INTERVAL_HOURS * MS_PER_HOUR,
            lastOkAt: now,
            cursor: row.cursor,
            rangeEnd: row.range_end,
          });
        } else if (part === "baseline") {
          await refreshBaseline(env, userId, now, settings);
          await markPartSuccess(db, {
            userId,
            part,
            lockToken,
            dueAt: now + BASELINE_SYNC_INTERVAL_HOURS * MS_PER_HOUR,
            lastOkAt: now,
            cursor: row.cursor,
            rangeEnd: row.range_end,
          });
        } else if (part === "prune") {
          const cutoffMinute = Math.floor(
            (now - MINUTES_RETENTION_DAYS * MS_PER_DAY) / MS_PER_MINUTE,
          );
          await pruneMinutes(
            db,
            userId,
            cutoffMinute,
            PRUNE_BATCH_ROWS,
            lockToken,
          );
          const retentionCutoffMs =
            now - DATA_RETENTION_DAYS * MS_PER_DAY;
          await pruneOldData(
            db,
            userId,
            retentionCutoffMs,
            localDate(retentionCutoffMs, timeZone),
            PRUNE_BATCH_ROWS,
            lockToken,
          );
          await markPartSuccess(db, {
            userId,
            part,
            lockToken,
            dueAt: now + PRUNE_SYNC_INTERVAL_HOURS * MS_PER_HOUR,
            lastOkAt: now,
            cursor: row.cursor,
            rangeEnd: row.range_end,
          });
        }
      } catch (error) {
        await failPart(part, row, error);
      }
    }
  } catch {
    hadFailure = true;
  } finally {
    await releaseLease(
      db,
      userId,
      lockToken,
      now,
      ranPart && !hadFailure,
    ).catch(() => {});
  }
}
