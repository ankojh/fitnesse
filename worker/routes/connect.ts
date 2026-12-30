import { Hono } from "hono";
import { authConfig } from "../auth/config";
import { decrypt, encrypt } from "../auth/crypto";
import {
  buildAuthUrl,
  CONNECT_SCOPES,
  exchangeCode,
  expiresInSeconds,
  getHealthIdentity,
  grantedHealthScopes,
  HealthAccountNotLinkedError,
  readIdToken,
  revokeToken,
  type GoogleTokenResponse,
  type IdTokenClaims,
} from "../auth/google";
import {
  consumeOAuthStateFromRequest,
  createOAuthState,
} from "../auth/state";
import { errorResponse, type AppEnv } from "../context";
import {
  disconnectConnection,
  getConnection,
  markNotLinked,
  saveConnected,
} from "../db/connections";
import { buildMe } from "./me";
import {
  htmlResponse,
  redirectResponse,
  rejectInvalidEmptyBody,
} from "./helpers";

export const connectRoutes = new Hono<AppEnv>();

connectRoutes.get("/api/connect/start", async (c) => {
  if (c.get("mode") === "demo") {
    return errorResponse(404, "not_found", "Not found");
  }
  const user = c.get("user");
  const sessionHash = c.get("sessionHash");
  if (!user || !sessionHash) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const config = authConfig(c.env);
  if (!config) {
    return errorResponse(
      503,
      "not_configured",
      "Google sign-in isn't set up yet",
    );
  }

  const created = await createOAuthState(c.env.DB, c.req.raw, {
    purpose: "connect",
    sessionHash,
  });
  const url = buildAuthUrl({
    clientId: config.clientId,
    redirectUri: `${config.origin}/api/connect/callback`,
    scopes: CONNECT_SCOPES,
    state: created.state,
    codeChallenge: created.challenge,
    nonce: created.nonce,
    loginHint: user.email,
    offline: true,
  });
  return redirectResponse(url, [created.cookie]);
});

connectRoutes.get("/api/connect/callback", async (c) => {
  if (c.get("mode") === "demo") {
    return errorResponse(404, "not_found", "Not found");
  }

  const request = c.req.raw;
  const user = c.get("user");
  const sessionHash = c.get("sessionHash");
  if (!user || !sessionHash) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }

  const config = authConfig(c.env);
  if (!config) {
    return errorResponse(
      503,
      "not_configured",
      "Google sign-in isn't set up yet",
    );
  }

  const query = new URL(request.url).searchParams;
  const state = query.get("state");
  const consumed = await consumeOAuthStateFromRequest(c.env.DB, request, {
    state,
    purpose: "connect",
    sessionHash,
  });
  if (!consumed) {
    return htmlResponse(
      400,
      "Connection could not be completed. Please try again.",
    );
  }

  const oauthError = query.get("error");
  if (oauthError) {
    const code = oauthError === "access_denied" ? "declined" : "failed";
    return redirectResponse(`/settings?connect=${code}`);
  }

  const code = query.get("code");
  if (!code) {
    return redirectResponse("/settings?connect=failed");
  }

  let tokens: GoogleTokenResponse;
  try {
    tokens = await exchangeCode(c.var.googleFetch, {
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: `${config.origin}/api/connect/callback`,
      codeVerifier: consumed.verifier,
    });
  } catch {
    return redirectResponse("/settings?connect=failed");
  }

  if (!tokens.id_token) {
    return redirectResponse("/settings?connect=failed");
  }

  let claims: IdTokenClaims;
  try {
    claims = readIdToken(tokens.id_token, {
      aud: config.clientId,
      nonce: consumed.nonce,
    });
  } catch {
    return redirectResponse("/settings?connect=failed");
  }

  if (claims.sub !== user.id) {
    return redirectResponse("/settings?connect=wrong_account");
  }

  const grantedScope =
    typeof tokens.scope === "string" ? tokens.scope.trim() : "";
  if (grantedHealthScopes(grantedScope).length === 0) {
    return redirectResponse("/settings?connect=missing_scope");
  }

  if (
    typeof tokens.refresh_token !== "string" ||
    tokens.refresh_token.length === 0 ||
    typeof tokens.access_token !== "string" ||
    tokens.access_token.length === 0
  ) {
    return redirectResponse("/settings?connect=failed");
  }

  const expiresIn = expiresInSeconds(tokens.expires_in);
  if (expiresIn === null) {
    return redirectResponse("/settings?connect=failed");
  }

  const existing = await getConnection(c.env.DB, user.id);

  let identity: { healthUserId: string };
  try {
    identity = await getHealthIdentity(c.var.googleFetch, tokens.access_token);
  } catch (error) {
    if (error instanceof HealthAccountNotLinkedError) {
      if (!(existing && existing.status === "active")) {
        await markNotLinked(c.env.DB, { userId: user.id, now: Date.now() });
      }
      return redirectResponse("/settings?connect=not_linked");
    }
    return redirectResponse("/settings?connect=failed");
  }

  if (
    existing?.health_user_id &&
    existing.health_user_id !== identity.healthUserId
  ) {
    return redirectResponse("/settings?connect=wrong_health_user");
  }

  const now = Date.now();
  const refreshTokenEnc = await encrypt(
    tokens.refresh_token,
    user.id,
    config.tokenKey,
  );
  const accessTokenEnc = await encrypt(
    tokens.access_token,
    user.id,
    config.tokenKey,
  );

  await saveConnected(c.env.DB, {
    userId: user.id,
    healthUserId: identity.healthUserId,
    refreshTokenEnc,
    accessTokenEnc,
    accessExpiresAt: now + expiresIn * 1000,
    scopes: grantedScope,
    now,
  });

  return redirectResponse("/settings?connect=connected");
});

connectRoutes.post("/api/connect/disconnect", async (c) => {
  if (c.get("mode") === "demo") {
    return errorResponse(404, "not_found", "Not found");
  }
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;

  const existing = await getConnection(c.env.DB, user.id);
  await disconnectConnection(c.env.DB, { userId: user.id, now: Date.now() });

  if (existing) {
    const encryptedToken =
      existing.refresh_token_enc ?? existing.access_token_enc;
    if (encryptedToken) {
      let revoked = false;
      const config = authConfig(c.env);
      if (config) {
        try {
          const token = await decrypt(
            encryptedToken,
            user.id,
            config.tokenKey,
          );
          await revokeToken(c.var.googleFetch, token);
          revoked = true;
        } catch {
          revoked = false;
        }
      }
      if (!revoked) {
        return errorResponse(
          502,
          "revoke_failed",
          "Fitnesse disconnected locally, but Google could not be told. Remove Fitnesse's access at https://myaccount.google.com/connections.",
        );
      }
    }
  }

  return c.json(await buildMe(c.env, c.get("mode"), user));
});
