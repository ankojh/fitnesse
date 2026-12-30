import { Hono } from "hono";
import {
  CHECKIN_CONTEXT_MINUTES,
  CHECKIN_UNDO_MINUTES,
  MOVEMENT_RESET_MINUTES,
  MS_PER_MINUTE,
} from "../../shared/constants";
import { checkinSchema } from "../../shared/schemas";
import { errorResponse, type AppEnv } from "../context";
import { deleteCheckin, insertCheckin } from "../db/checkins";
import { getMinutesRange } from "../db/minutes";
import { latestRecentNightAsleepMin } from "../db/nights";
import {
  getOwnSpanById,
  storeTimeouts,
} from "../db/spans";
import { effectiveSpanEnd, movementResets } from "../engine/episodes";
import { evaluate } from "../run/evaluate";
import { parseJsonBody } from "./helpers";

export const checkinRoutes = new Hono<AppEnv>();

async function endedBlockContext(
  env: AppEnv["Bindings"],
  userId: string,
  span: {
    id: string;
    startedAt: number;
  },
  end: number,
  now: number,
): Promise<{ spanId: string; elapsedMin: number } | null> {
  if (now - end < 0 || now - end > CHECKIN_CONTEXT_MINUTES * MS_PER_MINUTE) {
    return null;
  }
  const fromMinute =
    Math.floor(span.startedAt / MS_PER_MINUTE) -
    (MOVEMENT_RESET_MINUTES - 1);
  const toMinuteExclusive = Math.ceil(end / MS_PER_MINUTE);
  const rows = await getMinutesRange(
    env.DB,
    userId,
    fromMinute,
    toMinuteExclusive,
  );
  const resets = movementResets(
    rows.map((row) => ({ minute: row.minute, steps: row.steps })),
  )
    .map((minute) => minute * MS_PER_MINUTE)
    .filter((resetMs) => resetMs > span.startedAt && resetMs <= end);
  const lastReset = resets.at(-1);
  const startedAt = Math.max(span.startedAt, lastReset ?? span.startedAt);
  return {
    spanId: span.id,
    elapsedMin: Math.max(
      0,
      Math.floor((end - startedAt) / MS_PER_MINUTE),
    ),
  };
}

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
      if (end === null) {
        const { view } = await evaluate(env, userId, now);
        if (view.span?.kind === "block" && view.span.id === span.id) {
          return {
            spanId: span.id,
            elapsedMin: view.episode?.elapsedMin ?? 0,
          };
        }
      } else {
        const context = await endedBlockContext(
          env,
          userId,
          span,
          end,
          now,
        );
        if (context) return context;
      }
    }
  }
  const { view } = await evaluate(env, userId, now);
  return {
    spanId: view.span?.kind === "block" ? view.span.id : null,
    elapsedMin: view.episode?.elapsedMin ?? null,
  };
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
