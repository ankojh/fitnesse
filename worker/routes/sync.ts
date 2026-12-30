import { Hono } from "hono";
import { errorResponse, type AppEnv } from "../context";
import { getSyncState, queueRepair } from "../db/sync";
import {
  createHealthSource,
  syncStep,
} from "../health/sync";
import { runNudge } from "../nudge/run";
import { runCron } from "../run/cron";
import { evaluate } from "../run/evaluate";
import { buildSyncSummary } from "../run/sync-summary";
import { rejectInvalidEmptyBody } from "./helpers";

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
  const evaluated = await evaluate(c.env, user.id, now);
  const view = await runNudge(c.env, user.id, evaluated);
  return c.json(view);
});
