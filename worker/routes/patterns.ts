import { Hono } from "hono";
import { errorResponse, type AppEnv } from "../context";
import { loadPatterns } from "../run/patterns";

export const patternRoutes = new Hono<AppEnv>();

patternRoutes.get("/api/patterns", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  return c.json(await loadPatterns(c.env, user.id, Date.now()));
});
