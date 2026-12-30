import { Hono } from "hono";
import type { Me } from "../../shared/types";
import type { AppEnv } from "../context";
import { getSettings } from "../db/settings";

export const meRoutes = new Hono<AppEnv>();

meRoutes.get("/api/me", async (c) => {
  const mode = c.get("mode");
  const user = c.get("user");
  const me: Me = {
    mode,
    user: user ? { email: user.email } : null,
    settings: user ? await getSettings(c.env.DB, user.id) : null,
    connection: null,
    signInReady: false,
  };
  return c.json(me);
});
