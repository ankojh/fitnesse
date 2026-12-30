import { Hono } from "hono";
import type { AppEnv } from "./context";
import { applySecurityHeaders, errorResponse } from "./context";
import { ensureUser, userExists } from "./db/users";
import {
  DEMO_USER_ID,
  modeForRequest,
  type Env,
} from "./env";
import { runCron } from "./run/cron";
import { healthRoutes } from "./routes/health";
import { meRoutes } from "./routes/me";
import { settingsRoutes } from "./routes/settings";

export const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  await next();
  applySecurityHeaders(c.res);
});

app.use("*", async (c, next) => {
  try {
    await next();
  } catch {
    c.res = errorResponse(500, "internal_error", "Internal server error");
  }
});

app.use("/api/*", async (c, next) => {
  if (c.req.method !== "GET") {
    const mode = modeForRequest(c.env, c.req.raw);
    const expectedOrigin =
      mode === "demo" ? new URL(c.req.url).origin : c.env.APP_ORIGIN;
    const origin = c.req.header("Origin");
    if (!origin || !expectedOrigin || origin !== expectedOrigin) {
      return c.json(
        { error: { code: "forbidden_origin", message: "Origin not allowed" } },
        403,
      );
    }
    const contentType = (c.req.header("Content-Type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== "application/json") {
      return c.json(
        {
          error: {
            code: "invalid_content_type",
            message: "Expected application/json",
          },
        },
        415,
      );
    }
  }
  await next();
});

app.use("/api/*", async (c, next) => {
  const mode = modeForRequest(c.env, c.req.raw);
  c.set("mode", mode);
  if (mode === "demo") {
    if (!(await userExists(c.env.DB, DEMO_USER_ID))) {
      await ensureUser(c.env.DB, DEMO_USER_ID, null);
    }
    c.set("user", { id: DEMO_USER_ID, email: null });
  } else {
    c.set("user", null);
  }
  await next();
});

app.route("/", healthRoutes);
app.route("/", meRoutes);
app.route("/", settingsRoutes);

app.notFound((c) => {
  if (new URL(c.req.url).pathname.startsWith("/api/")) {
    return errorResponse(404, "not_found", "Not found");
  }
  return new Response("Not found", { status: 404 });
});

app.onError(() => {
  return errorResponse(500, "internal_error", "Internal server error");
});

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, _ctx) {
    await runCron(env, Date.now());
  },
} satisfies ExportedHandler<Env>;
