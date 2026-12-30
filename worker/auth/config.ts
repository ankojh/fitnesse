import type { Env } from "../env";
import { isValidTokenKey } from "./crypto";

export type AuthEnv = Pick<
  Env,
  | "GOOGLE_CLIENT_ID"
  | "GOOGLE_CLIENT_SECRET"
  | "ALLOWED_EMAILS"
  | "TOKEN_KEY"
  | "APP_ORIGIN"
>;

export interface AuthConfig {
  clientId: string;
  clientSecret: string;
  tokenKey: string;
  origin: string;
  allowedEmails: string[];
}

export function parseAllowedEmails(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
}

export function isEmailAllowed(
  rawAllowed: string | undefined,
  email: string | null | undefined,
): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (!/^[^@\s]+@(gmail\.com|googlemail\.com)$/.test(normalized)) {
    return false;
  }
  return parseAllowedEmails(rawAllowed).includes(normalized);
}

export function authConfig(env: AuthEnv): AuthConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const tokenKey = env.TOKEN_KEY;
  if (!clientId || !clientSecret || env.ALLOWED_EMAILS === undefined) {
    return null;
  }
  if (!tokenKey || !isValidTokenKey(tokenKey)) return null;
  if (!env.APP_ORIGIN) return null;

  let origin: string;
  try {
    const url = new URL(env.APP_ORIGIN);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    origin = url.origin;
  } catch {
    return null;
  }

  return {
    clientId,
    clientSecret,
    tokenKey,
    origin,
    allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS),
  };
}

export function isSignInReady(env: AuthEnv): boolean {
  return authConfig(env) !== null;
}
