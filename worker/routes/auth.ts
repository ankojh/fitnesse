import { Hono } from "hono";
import { MAX_ACTIVE_OAUTH_STATES } from "../../shared/constants";
import { authConfig, isEmailAllowed } from "../auth/config";
import {
  buildAuthUrl,
  exchangeCode,
  readIdToken,
  SIGN_IN_SCOPES,
  type GoogleTokenResponse,
  type IdTokenClaims,
} from "../auth/google";
import {
  createSession,
  clearSessionCookie,
  deleteSession,
} from "../auth/session";
import {
  consumeOAuthStateFromRequest,
  createOAuthState,
  unexpiredStateCount,
} from "../auth/state";
import { errorResponse, type AppEnv } from "../context";
import { ensureUser } from "../db/users";
import {
  htmlResponse,
  redirectResponse,
  rejectInvalidEmptyBody,
  withSetCookie,
} from "./helpers";

export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/api/auth/google/start", async (c) => {
  if (c.get("mode") === "demo") {
    return errorResponse(404, "not_found", "Not found");
  }
  const config = authConfig(c.env);
  if (!config) {
    return errorResponse(
      503,
      "not_configured",
      "Google sign-in isn't set up yet",
    );
  }

  const now = Date.now();
  if (
    (await unexpiredStateCount(c.env.DB, now)) > MAX_ACTIVE_OAUTH_STATES
  ) {
    return errorResponse(
      429,
      "rate_limited",
      "Too many sign-in attempts. Try again later.",
    );
  }

  const created = await createOAuthState(c.env.DB, c.req.raw, {
    purpose: "signin",
    sessionHash: null,
    now,
  });
  const url = buildAuthUrl({
    clientId: config.clientId,
    redirectUri: `${config.origin}/api/auth/google/callback`,
    scopes: SIGN_IN_SCOPES,
    state: created.state,
    codeChallenge: created.challenge,
    nonce: created.nonce,
  });
  return redirectResponse(url, [created.cookie]);
});

authRoutes.get("/api/auth/google/callback", async (c) => {
  if (c.get("mode") === "demo") {
    return errorResponse(404, "not_found", "Not found");
  }

  const request = c.req.raw;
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
    purpose: "signin",
    sessionHash: null,
  });
  if (!consumed) {
    return htmlResponse(
      400,
      "Sign-in could not be completed. Please try again.",
    );
  }

  const oauthError = query.get("error");
  if (oauthError) {
    const code = oauthError === "access_denied" ? "declined" : "failed";
    return redirectResponse(`/?signin=${code}`);
  }

  const code = query.get("code");
  if (!code) {
    return htmlResponse(
      400,
      "Sign-in could not be completed. Please try again.",
    );
  }

  let tokens: GoogleTokenResponse;
  try {
    tokens = await exchangeCode(c.var.googleFetch, {
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: `${config.origin}/api/auth/google/callback`,
      codeVerifier: consumed.verifier,
    });
  } catch {
    return htmlResponse(
      400,
      "Sign-in could not be completed. Please try again.",
    );
  }

  if (!tokens.id_token) {
    return htmlResponse(
      400,
      "Sign-in could not be completed. Please try again.",
    );
  }

  let claims: IdTokenClaims;
  try {
    claims = readIdToken(tokens.id_token, {
      aud: config.clientId,
      nonce: consumed.nonce,
    });
  } catch {
    return htmlResponse(
      400,
      "Sign-in could not be completed. Please try again.",
    );
  }

  const email =
    typeof claims.email === "string"
      ? claims.email.trim().toLowerCase()
      : "";
  if (
    claims.email_verified !== true ||
    !isEmailAllowed(c.env.ALLOWED_EMAILS, email)
  ) {
    return htmlResponse(403, "This is a private app.");
  }

  await ensureUser(c.env.DB, claims.sub, email);
  const session = await createSession(c.env.DB, claims.sub, request);
  return redirectResponse("/", [session.cookie]);
});

authRoutes.post("/api/auth/logout", async (c) => {
  if (c.get("mode") === "demo") {
    return errorResponse(404, "not_found", "Not found");
  }
  const user = c.get("user");
  const sessionHash = c.get("sessionHash");
  if (!user || !sessionHash) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;

  await deleteSession(c.env.DB, sessionHash);
  const response = c.json({ ok: true });
  return withSetCookie(response, clearSessionCookie(c.req.raw));
});
