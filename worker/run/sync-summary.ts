import type { ScopeGroup, SyncSummary } from "../../shared/types";
import { ALL_SCOPE_GROUPS, scopeGroupsFromScopes } from "../auth/google";
import type { ConnectionRow } from "../db/connections";
import { getConnection } from "../db/connections";
import {
  countNights,
  getSyncParts,
  getSyncState,
  type SyncPartRow,
  type SyncStateRow,
} from "../db/sync";
import type { Env, Mode } from "../env";
import { computeImportProgress } from "../health/sync";

function plainError(code: string): string {
  if (code === "invalid_grant" || code === "UNAUTHENTICATED") {
    return "Google Health needs to be reconnected. Syncing is paused.";
  }
  if (code === "http_429") {
    return "Google Health is busy. Fitnesse will try again shortly.";
  }
  if (code === "timeout" || code === "network" || /^http_5\d\d$/.test(code)) {
    return "Couldn't reach Google Health. Fitnesse will try again.";
  }
  if (
    code === "invalid_json" ||
    code === "invalid_response" ||
    code === "page_limit" ||
    code.startsWith("http_")
  ) {
    return "Google Health sent an unexpected answer. Fitnesse will try again.";
  }
  return "Sync hit a problem. Fitnesse will try again.";
}

export interface SyncSummaryData {
  state: SyncStateRow | null;
  parts: SyncPartRow[];
  nights: number;
  connection: ConnectionRow | null;
}

export function buildSyncSummaryFromData(
  mode: Mode,
  data: SyncSummaryData,
): SyncSummary {
  const { state, parts, nights: nightsCount, connection } = data;
  const granted: Set<ScopeGroup> =
    mode === "demo"
      ? new Set(ALL_SCOPE_GROUPS)
      : connection?.status === "active"
        ? scopeGroupsFromScopes(connection.scopes)
        : new Set();
  const importProgress = computeImportProgress(parts, granted);
  const failurePart = parts.find(
    (part) => part.last_error !== null && part.last_error !== "not_granted",
  );
  const notGrantedPart = parts.find((part) => part.last_error === "not_granted");

  let message: string | null = null;
  if (mode === "live") {
    if (!connection || connection.status === "not_linked") {
      message = "Connect Fitbit data to start syncing.";
    } else if (connection.status === "needs_reauth") {
      message = "Google Health needs to be reconnected. Syncing is paused.";
    } else if (connection.status === "disconnected") {
      message = "Disconnected. Syncing is paused.";
    }
  }
  if (message === null) {
    if (failurePart?.last_error) {
      message = plainError(failurePart.last_error);
    } else if (notGrantedPart) {
      message = "Some permissions are missing, so part of syncing is paused.";
    }
  }

  const lastAttemptAt = state?.last_attempt_at ?? null;
  const lastSuccessAt = state?.last_success_at ?? null;
  const hasFailure =
    failurePart !== undefined ||
    (mode === "live" && connection?.status === "needs_reauth");

  let status: SyncSummary["status"];
  if (lastAttemptAt === null) {
    status = "never";
  } else if (importProgress !== null && importProgress < 1) {
    status = "importing";
  } else if (hasFailure) {
    status = "error";
  } else if (lastSuccessAt !== null) {
    status = "ok";
  } else {
    status = "error";
  }

  const hasDevice =
    state !== null &&
    (state.device_name !== null ||
      state.device_battery !== null ||
      state.device_synced_at !== null);

  return {
    status,
    lastAttemptAt,
    lastSuccessAt,
    hrThroughAt:
      state?.hr_through_minute !== null && state?.hr_through_minute !== undefined
        ? state.hr_through_minute * 60_000
        : null,
    stepsThroughAt:
      state?.steps_through_minute !== null &&
      state?.steps_through_minute !== undefined
        ? state.steps_through_minute * 60_000
        : null,
    importProgress,
    nights: nightsCount,
    device: hasDevice
      ? {
          name: state.device_name,
          battery: state.device_battery,
          syncedAt: state.device_synced_at,
        }
      : null,
    message,
  };
}

export async function buildSyncSummary(
  env: Env,
  mode: Mode,
  userId: string,
  _now = Date.now(),
): Promise<SyncSummary> {
  const [state, parts, nightsCount, connection] = await Promise.all([
    getSyncState(env.DB, userId),
    getSyncParts(env.DB, userId),
    countNights(env.DB, userId),
    getConnection(env.DB, userId),
  ]);
  return buildSyncSummaryFromData(mode, {
    state,
    parts,
    nights: nightsCount,
    connection,
  });
}
