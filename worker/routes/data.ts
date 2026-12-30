import { Hono } from "hono";
import {
  DELETE_REVOKE_TIMEOUT_MS,
} from "../../shared/constants";
import { deleteDataSchema } from "../../shared/schemas";
import { authConfig } from "../auth/config";
import { decrypt } from "../auth/crypto";
import { GOOGLE_REVOKE_ENDPOINT } from "../auth/google";
import { clearSessionCookie } from "../auth/session";
import { errorResponse, type AppEnv } from "../context";
import { getConnection } from "../db/connections";
import {
  exportTablePage,
  InvalidExportAfterError,
  isExportTable,
} from "../db/export";
import {
  deleteUserData,
  ensureUser,
} from "../db/users";
import { DEMO_USER_ID } from "../env";
import {
  parseJsonBody,
  withSetCookie,
} from "./helpers";

export const dataRoutes = new Hono<AppEnv>();

dataRoutes.get("/api/export", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const table = c.req.query("table") ?? "";
  if (!isExportTable(table)) {
    return errorResponse(400, "invalid_table", "Unknown export table");
  }
  const afterRaw = c.req.query("after");
  const after = afterRaw === undefined || afterRaw === "" ? null : afterRaw;
  try {
    const page = await exportTablePage(c.env.DB, user.id, table, after);
    return c.json(page);
  } catch (error) {
    if (error instanceof InvalidExportAfterError) {
      return errorResponse(400, "invalid_after", "Invalid after key");
    }
    throw error;
  }
});

dataRoutes.delete("/api/data", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, deleteDataSchema);
  if (!parsed.ok) return parsed.response;
  const mode = c.get("mode");

  let refreshToken: string | null = null;
  if (mode === "live") {
    const connection = await getConnection(c.env.DB, user.id);
    const encrypted = connection?.refresh_token_enc ?? null;
    const config = authConfig(c.env);
    if (encrypted && config) {
      try {
        refreshToken = await decrypt(
          encrypted,
          user.id,
          config.tokenKey,
        );
      } catch {
        refreshToken = null;
      }
    }
    if (encrypted && refreshToken === null) {
      // Mark that there was a token but it could not be read for revocation.
      refreshToken = "";
    }
  }

  await deleteUserData(c.env.DB, user.id);

  let response: Response;
  if (mode === "demo") {
    await ensureUser(c.env.DB, DEMO_USER_ID, null);
    response = c.json({ ok: true });
  } else {
    let revoked = true;
    if (refreshToken !== null && refreshToken.length > 0) {
      try {
        const revocation = await c.var.googleFetch(
          GOOGLE_REVOKE_ENDPOINT,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: new URLSearchParams({
              token: refreshToken,
            }).toString(),
            signal: AbortSignal.timeout(DELETE_REVOKE_TIMEOUT_MS),
          },
        );
        revoked = revocation.ok;
      } catch {
        revoked = false;
      }
    } else if (refreshToken === "") {
      revoked = false;
    }
    response = revoked
      ? c.json({ ok: true })
      : c.json({
          ok: true,
          revoked: false,
          message:
            "Your data was deleted, but Google could not be told to revoke access. Remove Fitnesse's access at https://myaccount.google.com/connections.",
        });
  }
  return withSetCookie(response, clearSessionCookie(c.req.raw));
});
