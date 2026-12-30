import { Hono } from "hono";
import {
  ALL_SCOPE_GROUPS,
  scopeGroupsFromScopes,
} from "../auth/google";
import type { ScopeGroup, SyncSummary } from "../../shared/types";
import { errorResponse, type AppEnv } from "../context";
import { getConnection } from "../db/connections";
import {
  countNights,
  getSyncParts,
  getSyncState,
  queueRepair,
} from "../db/sync";
import type { Env, Mode } from "../env";
import {
  computeImportProgress,
  createHealthSource,
  syncStep,
} from "../health/sync";
import { runCron } from "../run/cron";
import { rejectInvalidEmptyBody } from "./helpers";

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

export const syncRoutes = new Hono<AppEnv>();

syncRoutes.get("/api/sync", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  return c.json(
    await buildSyncSummary(c.env, c.get("mode"), user.id, Date.now()),
  );
});

syncRoutes.post("/api/sync", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;
  const mode = c.get("mode");
  const now = Date.now();
  if (mode === "live") {
    const state = await getSyncState(c.env.DB, user.id);
    if (
      state?.last_attempt_at !== null &&
      state?.last_attempt_at !== undefined &&
      now - state.last_attempt_at < 30_000
    ) {
      return errorResponse(
        429,
        "rate_limited",
        "Sync ran recently. Try again in a moment.",
      );
    }
  }
  const source = await createHealthSource(
    c.env,
    mode,
    user.id,
    now,
    c.var.googleFetch,
  );
  if (source) {
    await syncStep(c.env, user.id, now, source);
  }
  return c.json(
    await buildSyncSummary(c.env, mode, user.id, Date.now()),
  );
});

syncRoutes.post("/api/sync/repair", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;
  const now = Date.now();
  await queueRepair(c.env.DB, user.id, now);
  return c.json(
    await buildSyncSummary(c.env, c.get("mode"), user.id, Date.now()),
  );
});

syncRoutes.post("/api/demo/tick", async (c) => {
  if (c.get("mode") !== "demo") {
    return errorResponse(404, "not_found", "Not found");
  }
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;
  const now = Date.now();
  await runCron(c.env, now);
  // The engine ticket replaces this with NowView. Until then the panel
  // gets the fresh sync summary it needs.
  return c.json(await buildSyncSummary(c.env, "demo", user.id, Date.now()));
});
