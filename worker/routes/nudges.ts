import { Hono } from "hono";
import {
  MS_PER_MINUTE,
  NUDGE_PENDING_TTL_MINUTES,
} from "../../shared/constants";
import { nudgeActionSchema } from "../../shared/schemas";
import type { NowView } from "../../shared/types";
import { errorResponse, type AppEnv } from "../context";
import { latestRecentNightAsleepMin } from "../db/nights";
import {
  flowNudgeAction,
  getNudgeById,
  markNudgeExpired,
  takeNudgeAction,
  updateSimpleNudgeAction,
} from "../db/nudges";
import { evaluate } from "../run/evaluate";
import { parseJsonBody } from "./helpers";

export const nudgeRoutes = new Hono<AppEnv>();

function nudgeExpired(view: NowView): Response {
  return errorResponse(
    409,
    "nudge_expired",
    "This suggestion is out of date",
    { view },
  );
}

function stateChanged(view: NowView): Response {
  return errorResponse(
    409,
    "state_changed",
    "This changed on another device",
    { view },
  );
}

nudgeRoutes.post("/api/nudges/:id/action", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, nudgeActionSchema);
  if (!parsed.ok) return parsed.response;

  const id = c.req.param("id");
  const now = Date.now();
  const nudge = await getNudgeById(c.env.DB, user.id, id);
  if (!nudge) {
    return errorResponse(404, "not_found", "Nudge not found");
  }
  if (nudge.status === "expired") {
    const { view } = await evaluate(c.env, user.id, now);
    return nudgeExpired(view);
  }
  if (nudge.status !== "pending") {
    const { view } = await evaluate(c.env, user.id, now);
    return c.json(view);
  }

  const { view: currentView, episodeKey } = await evaluate(
    c.env,
    user.id,
    now,
  );
  const active =
    episodeKey !== null &&
    nudge.episodeKey === episodeKey &&
    nudge.at > now - NUDGE_PENDING_TTL_MINUTES * MS_PER_MINUTE;
  if (!active) {
    await markNudgeExpired(c.env.DB, user.id, id);
    return nudgeExpired(currentView);
  }

  const action = parsed.data.action;
  let changed = false;
  if (action === "taken") {
    changed = await takeNudgeAction(c.env.DB, {
      id,
      userId: user.id,
      episodeKey,
      now,
      plannedMin: nudge.plannedMin,
      breakId: crypto.randomUUID(),
    });
  } else if (action === "flow") {
    const spanId =
      currentView.span?.kind === "block" ? currentView.span.id : null;
    const elapsedMin = currentView.episode?.elapsedMin ?? null;
    const asleepMin = await latestRecentNightAsleepMin(
      c.env.DB,
      user.id,
      now,
    );
    changed = await flowNudgeAction(c.env.DB, {
      id,
      userId: user.id,
      episodeKey,
      now,
      checkinId: id,
      spanId,
      elapsedMin,
      asleepMin,
    });
  } else {
    changed = await updateSimpleNudgeAction(c.env.DB, {
      id,
      userId: user.id,
      episodeKey,
      now,
      status: action,
    });
  }

  if (changed) {
    const { view } = await evaluate(c.env, user.id, now);
    return c.json(view);
  }

  const latest = await getNudgeById(c.env.DB, user.id, id);
  const { view } = await evaluate(c.env, user.id, now);
  if (latest && latest.status !== "pending") {
    if (latest.status === "expired") return nudgeExpired(view);
    return c.json(view);
  }
  await markNudgeExpired(c.env.DB, user.id, id);
  return stateChanged(view);
});
