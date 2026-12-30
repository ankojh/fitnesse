import { Hono } from "hono";
import {
  CHECKIN_CONTEXT_MINUTES,
  CHECKIN_UNDO_MINUTES,
  MS_PER_MINUTE,
} from "../../shared/constants";
import { checkinSchema } from "../../shared/schemas";
import { errorResponse, type AppEnv } from "../context";
import { deleteCheckin, insertCheckin } from "../db/checkins";
import { latestRecentNightAsleepMin } from "../db/nights";
import {
  getOwnSpanById,
  storeTimeouts,
} from "../db/spans";
import { effectiveSpanEnd } from "../engine/episodes";
import { evaluate } from "../run/evaluate";
import { parseJsonBody } from "./helpers";

export const checkinRoutes = new Hono<AppEnv>();

async function currentContext(
  env: AppEnv["Bindings"],
  userId: string,
  now: number,
  spanId: string | undefined,
): Promise<{ spanId: string | null; elapsedMin: number | null }> {
  if (spanId) {
    const span = await getOwnSpanById(env.DB, userId, spanId);
    if (span && span.kind === "block") {
      const end = effectiveSpanEnd(span, now);
      if (end !== null && now - end >= 0) {
        if (now - end <= CHECKIN_CONTEXT_MINUTES * MS_PER_MINUTE) {
          return {
            spanId: span.id,
            elapsedMin: Math.max(
              0,
              Math.floor((end - span.startedAt) / MS_PER_MINUTE),
            ),
          };
        }
      } else if (span.endedAt === null) {
        return {
          spanId: span.id,
          elapsedMin: Math.max(
            0,
            Math.floor((now - span.startedAt) / MS_PER_MINUTE),
          ),
        };
      }
    }
  }
  const { view } = await evaluate(env, userId, now);
  if (view.span?.kind === "block") {
    return {
      spanId: view.span.id,
      elapsedMin:
        view.episode?.elapsedMin ??
        Math.max(
          0,
          Math.floor((now - view.span.startedAt) / MS_PER_MINUTE),
        ),
    };
  }
  if (view.episode?.kind === "auto") {
    return { spanId: null, elapsedMin: view.episode.elapsedMin };
  }
  return { spanId: null, elapsedMin: null };
}

checkinRoutes.post("/api/checkins", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, checkinSchema);
  if (!parsed.ok) return parsed.response;
  const now = Date.now();
  await storeTimeouts(c.env.DB, user.id, now);
  const context = await currentContext(
    c.env,
    user.id,
    now,
    parsed.data.spanId,
  );
  const asleepMin = await latestRecentNightAsleepMin(
    c.env.DB,
    user.id,
    now,
  );
  await insertCheckin(c.env.DB, {
    id: parsed.data.id,
    userId: user.id,
    at: now,
    focus: parsed.data.focus,
    spanId: context.spanId,
    elapsedMin: context.elapsedMin,
    asleepMin,
  });
  return c.json({ id: parsed.data.id });
});

checkinRoutes.delete("/api/checkins/:id", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const id = c.req.param("id");
  const now = Date.now();
  const cutoff = now - CHECKIN_UNDO_MINUTES * MS_PER_MINUTE;
  const deleted = await deleteCheckin(c.env.DB, id, user.id, cutoff);
  if (!deleted) {
    return errorResponse(
      404,
      "not_found",
      "Check-in not found or can no longer be undone",
    );
  }
  return c.json({ ok: true });
});
