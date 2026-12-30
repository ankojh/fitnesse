import { Hono } from "hono";
import type { Me } from "../../shared/types";
import { isSignInReady } from "../auth/config";
import { ALL_SCOPE_GROUPS, missingScopeGroups } from "../auth/google";
import type { AppEnv, AppUser } from "../context";
import { getConnection } from "../db/connections";
import { getSettings } from "../db/settings";
import type { Env, Mode } from "../env";

export async function buildMe(
  env: Env,
  mode: Mode,
  user: AppUser | null,
): Promise<Me> {
  const signInReady = mode === "live" && isSignInReady(env);
  if (!user) {
    return {
      mode,
      user: null,
      settings: null,
      connection: null,
      signInReady,
    };
  }

  const settings = await getSettings(env.DB, user.id);
  if (mode === "demo") {
    return {
      mode,
      user: { email: user.email },
      settings,
      connection: null,
      signInReady: false,
    };
  }

  const row = await getConnection(env.DB, user.id);
  const connection = row
    ? { status: row.status, missing: missingScopeGroups(row.scopes) }
    : { status: "none" as const, missing: [...ALL_SCOPE_GROUPS] };

  return {
    mode,
    user: { email: user.email },
    settings,
    connection,
    signInReady,
  };
}

export const meRoutes = new Hono<AppEnv>();

meRoutes.get("/api/me", async (c) => {
  return c.json(await buildMe(c.env, c.get("mode"), c.get("user")));
});
