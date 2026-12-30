import { Hono } from "hono";
import { blockStartSchema, breakStartSchema } from "../../shared/schemas";
import { errorResponse, type AppEnv } from "../context";
import {
  startBlockSpan,
  startBreakSpan,
  stopSpan,
} from "../db/spans";
import { evaluate } from "../run/evaluate";
import { parseJsonBody, rejectInvalidEmptyBody } from "./helpers";

export const nowRoutes = new Hono<AppEnv>();

function stateChanged(view: Awaited<ReturnType<typeof evaluate>>["view"]): Response {
  return errorResponse(
    409,
    "state_changed",
    "This changed on another device",
    { view },
  );
}

nowRoutes.get("/api/now", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const { view } = await evaluate(c.env, user.id, Date.now());
  return c.json(view);
});

nowRoutes.post("/api/blocks/start", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, blockStartSchema);
  if (!parsed.ok) return parsed.response;
  const now = Date.now();
  const { view: current } = await evaluate(c.env, user.id, now);
  const currentSpanId = current.span?.id ?? null;
  if (parsed.data.expectedSpanId !== currentSpanId) {
    return stateChanged(current);
  }
  if (current.span?.kind === "block") {
    return c.json(current);
  }
  const targetMin = parsed.data.targetMin ?? current.nextTargetMin;
  const id = crypto.randomUUID();
  await startBlockSpan(c.env.DB, {
    id,
    userId: user.id,
    now,
    targetMin,
    expectedSpanId: parsed.data.expectedSpanId,
  });
  const { view } = await evaluate(c.env, user.id, Date.now());
  if (view.span?.kind !== "block") return stateChanged(view);
  return c.json(view);
});

nowRoutes.post("/api/breaks/start", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, breakStartSchema);
  if (!parsed.ok) return parsed.response;
  const now = Date.now();
  const { view: current } = await evaluate(c.env, user.id, now);
  const currentSpanId = current.span?.id ?? null;
  if (parsed.data.expectedSpanId !== currentSpanId) {
    return stateChanged(current);
  }
  if (
    parsed.data.expectedEpisode !== undefined &&
    current.episode?.key !== parsed.data.expectedEpisode
  ) {
    return stateChanged(current);
  }
  if (current.span?.kind === "break") {
    return c.json(current);
  }
  const plannedMin = parsed.data.plannedMin ?? current.need?.breakMin ?? 5;
  const id = crypto.randomUUID();
  await startBreakSpan(c.env.DB, {
    id,
    userId: user.id,
    now,
    plannedMin,
    expectedSpanId: parsed.data.expectedSpanId,
  });
  const { view } = await evaluate(c.env, user.id, Date.now());
  if (view.span?.kind !== "break") return stateChanged(view);
  return c.json(view);
});

nowRoutes.post("/api/spans/:id/stop", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;
  const id = c.req.param("id");
  await stopSpan(c.env.DB, { id, userId: user.id, now: Date.now() });
  const { view } = await evaluate(c.env, user.id, Date.now());
  return c.json(view);
});
