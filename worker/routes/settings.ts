import { Hono } from "hono";
import { settingsPatchSchema } from "../../shared/schemas";
import type { Settings } from "../../shared/types";
import type { AppEnv } from "../context";
import { getSettings, saveSettings } from "../db/settings";

export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.patch("/api/settings", async (c) => {
  const user = c.get("user");
  if (!user) {
    return c.json(
      { error: { code: "unauthenticated", message: "Authentication required" } },
      401,
    );
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      { error: { code: "invalid_json", message: "Expected a JSON body" } },
      400,
    );
  }

  const parsed = settingsPatchSchema.safeParse(body);
  if (!parsed.success) {
    const message =
      parsed.error.issues[0]?.message ?? "Invalid settings";
    return c.json(
      { error: { code: "invalid_settings", message } },
      400,
    );
  }

  const current = await getSettings(c.env.DB, user.id);
  const next: Settings = { ...current, ...parsed.data };
  await saveSettings(c.env.DB, user.id, next);
  return c.json(next);
});
