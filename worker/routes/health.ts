import { Hono } from "hono";
import type { AppEnv } from "../context";

export const healthRoutes = new Hono<AppEnv>();

healthRoutes.get("/api/healthz", (c) => c.json({ ok: true }));
