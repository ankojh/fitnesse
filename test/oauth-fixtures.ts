import { env } from "cloudflare:workers";
import type { Env } from "../worker/env";
import { createSession } from "../worker/auth/session";
import { ensureUser } from "../worker/db/users";

export const LIVE_ORIGIN = "https://fitnesse.test";
export const FAKE_CLIENT_ID = "fixture-client-id.apps.googleusercontent.com";
export const FAKE_CLIENT_SECRET = "fixture-client-secret-not-real";
export const FAKE_TOKEN_KEY =
  "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
export const ALLOWED_EMAIL = "allowed-fixture@gmail.com";
export const OTHER_EMAIL = "other-fixture@gmail.com";
export const NON_GMAIL_EMAIL = "non-gmail-fixture@example.com";
export const FAKE_CODE = "fixture-authorization-code";
export const SESSION_COOKIE = "__Host-fitnesse";
export const STATE_COOKIE = "__Host-fitnesse-state";

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...env,
    APP_MODE: "live",
    APP_ORIGIN: LIVE_ORIGIN,
    GOOGLE_CLIENT_ID: FAKE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET,
    ALLOWED_EMAILS: ALLOWED_EMAIL,
    TOKEN_KEY: FAKE_TOKEN_KEY,
    ...overrides,
  };
}

export function base64Url(value: string): string {
  return btoa(value)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function fakeIdToken(claims: Record<string, unknown>): string {
  const header = base64Url(JSON.stringify({ alg: "none", typ: "JWT" }));
  const payload = base64Url(JSON.stringify(claims));
  return `${header}.${payload}.fixture-signature`;
}

export function defaultClaims(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    iss: "https://accounts.google.com",
    aud: FAKE_CLIENT_ID,
    sub: "fixture-sub",
    email: ALLOWED_EMAIL,
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce: "fixture-nonce",
    ...overrides,
  };
}

export function cookiePair(response: Response, name: string): string {
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${name}=`));
  if (!cookie) throw new Error(`Missing cookie ${name}`);
  return cookie.split(";")[0] ?? "";
}

export async function createFixtureSession(
  env: Env,
  userId: string,
  email: string,
): Promise<{ cookiePair: string; token: string }> {
  await ensureUser(env.DB, userId, email);
  const session = await createSession(
    env.DB,
    userId,
    new Request(`${LIVE_ORIGIN}/`),
  );
  return {
    cookiePair: session.cookie.split(";")[0] ?? "",
    token: session.token,
  };
}

export async function startOAuth(
  app: { fetch: (request: Request, env: Env) => Response | Promise<Response> },
  env: Env,
  path: string,
  cookie?: string,
): Promise<{
  response: Response;
  location: URL;
  state: string;
  nonce: string;
  statePair: string;
}> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  const response = await app.fetch(
    new Request(`${LIVE_ORIGIN}${path}`, { headers }),
    env,
  );
  if (response.status !== 302) {
    throw new Error(`Expected redirect, got ${response.status}`);
  }
  const locationHeader = response.headers.get("Location");
  if (!locationHeader) throw new Error("Missing Location");
  const location = new URL(locationHeader);
  const state = location.searchParams.get("state");
  const nonce = location.searchParams.get("nonce");
  if (!state || !nonce) throw new Error("Missing state or nonce");
  return {
    response,
    location,
    state,
    nonce,
    statePair: cookiePair(response, STATE_COOKIE),
  };
}
