import { Hono } from "hono";
import {
  LIVE_ACCEPT_AGE_MINUTES,
  MS_PER_MINUTE,
} from "../../shared/constants";
import { liveSchema } from "../../shared/schemas";
import { errorResponse, type AppEnv } from "../context";
import { upsertLiveMinutes } from "../db/minutes";
import { runNudge } from "../nudge/run";
import { evaluate } from "../run/evaluate";
import { parseJsonBody } from "./helpers";

export const liveRoutes = new Hono<AppEnv>();

liveRoutes.post("/api/live", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, liveSchema);
  if (!parsed.ok) return parsed.response;
  const now = Date.now();
  const currentMinute = Math.floor(now / MS_PER_MINUTE);
  const oldestMinute = currentMinute - LIVE_ACCEPT_AGE_MINUTES;
  for (const entry of parsed.data.minutes) {
    if (entry.minute > currentMinute || entry.minute < oldestMinute) {
      return errorResponse(
        400,
        "invalid_minutes",
        "Minutes must be within the last 60 and not in the future",
      );
    }
  }
  await upsertLiveMinutes(c.env.DB, user.id, parsed.data.minutes);
  const evaluated = await evaluate(c.env, user.id, now);
  const view = await runNudge(c.env, user.id, evaluated);
  return c.json(view);
});
