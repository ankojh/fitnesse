import { Hono } from "hono";
import { resolveSession, type ResolvedSession } from "./auth/session";
import { clearStateCookie } from "./auth/state";
import type { AppEnv } from "./context";
import { applySecurityHeaders, errorResponse } from "./context";
import { ensureUser, userExists } from "./db/users";
import {
  DEMO_USER_ID,
  modeForRequest,
  type Env,
} from "./env";
import { authRoutes } from "./routes/auth";
import { checkinRoutes } from "./routes/checkins";
import { connectRoutes } from "./routes/connect";
import { dataRoutes } from "./routes/data";
import { dayRoutes } from "./routes/day";
import { healthRoutes } from "./routes/health";
import { liveRoutes } from "./routes/live";
import { meRoutes } from "./routes/me";
import { nowRoutes } from "./routes/now";
import { nudgeRoutes } from "./routes/nudges";
import { patternRoutes } from "./routes/patterns";
import { pushRoutes } from "./routes/push";
import { settingsRoutes } from "./routes/settings";
import { syncRoutes } from "./routes/sync";
import { runCron } from "./run/cron";

const PUBLIC_LIVE_ROUTES = new Set([
  "/api/healthz",
  "/api/me",
  "/api/auth/google/start",
  "/api/auth/google/callback",
  "/api/connect/start",
  "/api/connect/callback",
]);

const OAUTH_CALLBACK_PATHS = new Set([
  "/api/auth/google/callback",
  "/api/connect/callback",
]);

export function createApp(
  googleFetch: typeof fetch = (input, init) => fetch(input, init),
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("googleFetch", googleFetch);
    await next();
    c.res = applySecurityHeaders(c.res);
  });

  app.use("*", async (c, next) => {
    await next();
    const path = new URL(c.req.url).pathname;
    if (
      OAUTH_CALLBACK_PATHS.has(path) &&
      modeForRequest(c.env, c.req.raw) === "live"
    ) {
      c.header("Set-Cookie", clearStateCookie(c.req.raw), { append: true });
    }
  });

  app.use("*", async (c, next) => {
    try {
      await next();
    } catch {
      c.res = errorResponse(500, "internal_error", "Internal server error");
    }
  });

  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const mode = modeForRequest(c.env, c.req.raw);
      const expectedOrigin =
        mode === "demo" ? new URL(c.req.url).origin : c.env.APP_ORIGIN;
      const origin = c.req.header("Origin");
      if (!origin || !expectedOrigin || origin !== expectedOrigin) {
        return c.json(
          {
            error: {
              code: "forbidden_origin",
              message: "Origin not allowed",
            },
          },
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
    c.set("sessionHash", null);
    if (mode === "demo") {
      if (!(await userExists(c.env.DB, DEMO_USER_ID))) {
        await ensureUser(c.env.DB, DEMO_USER_ID, null);
      }
      c.set("user", { id: DEMO_USER_ID, email: null });
    } else {
      const session: ResolvedSession | null = await resolveSession(
        c.env.DB,
        c.req.raw,
        c.env,
      );
      if (session) {
        c.set("user", { id: session.userId, email: session.email });
        c.set("sessionHash", session.sessionHash);
      } else {
        c.set("user", null);
      }
    }
    await next();
  });

  app.use("/api/*", async (c, next) => {
    if (c.get("mode") === "demo" || c.get("user")) {
      await next();
      return;
    }
    const path = new URL(c.req.url).pathname;
    const method = c.req.method;
    if (
      (method === "GET" || method === "HEAD") &&
      PUBLIC_LIVE_ROUTES.has(path)
    ) {
      await next();
      return;
    }
    return errorResponse(401, "unauthenticated", "Authentication required");
  });

  app.route("/", healthRoutes);
  app.route("/", meRoutes);
  app.route("/", settingsRoutes);
  app.route("/", authRoutes);
  app.route("/", connectRoutes);
  app.route("/", syncRoutes);
  app.route("/", nowRoutes);
  app.route("/", checkinRoutes);
  app.route("/", dayRoutes);
  app.route("/", pushRoutes);
  app.route("/", nudgeRoutes);
  app.route("/", liveRoutes);
  app.route("/", patternRoutes);
  app.route("/", dataRoutes);

  app.notFound((c) => {
    if (new URL(c.req.url).pathname.startsWith("/api/")) {
      return errorResponse(404, "not_found", "Not found");
    }
    return new Response("Not found", { status: 404 });
  });

  app.onError(() => {
    return errorResponse(500, "internal_error", "Internal server error");
  });

  return app;
}

export const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, _ctx) {
    await runCron(env, Date.now());
  },
} satisfies ExportedHandler<Env>;
