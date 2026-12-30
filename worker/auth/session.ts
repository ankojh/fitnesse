import {
  MS_PER_DAY,
  SESSION_TTL_DAYS,
} from "../../shared/constants";
import {
  deleteSessionByIdHash,
  deleteSessionsForUser,
  findSession,
  insertSession,
} from "../db/sessions";
import type { Env } from "../env";
import { isEmailAllowed } from "./config";
import { randomToken, sha256Hex } from "./crypto";

export const SESSION_COOKIE_NAME = "__Host-fitnesse";
export const SESSION_DEV_COOKIE_NAME = "fitnesse_dev";
export const STATE_COOKIE_NAME = "__Host-fitnesse-state";
export const STATE_DEV_COOKIE_NAME = "fitnesse_state_dev";

export const SESSION_TTL_MS = SESSION_TTL_DAYS * MS_PER_DAY;

export function isLocalHttp(request: Request): boolean {
  const url = new URL(request.url);
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
}

export function sessionCookieName(request: Request): string {
  return isLocalHttp(request) ? SESSION_DEV_COOKIE_NAME : SESSION_COOKIE_NAME;
}

export function stateCookieName(request: Request): string {
  return isLocalHttp(request) ? STATE_DEV_COOKIE_NAME : STATE_COOKIE_NAME;
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    if (trimmed.slice(0, separator) !== name) continue;
    const value = trimmed.slice(separator + 1);
    return value.length > 0 ? value : null;
  }
  return null;
}

export function serializeCookie(
  request: Request,
  name: string,
  value: string,
  maxAgeSeconds: number,
): string {
  const parts = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (maxAgeSeconds === 0) {
    parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  }
  if (!isLocalHttp(request)) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function sessionCookie(request: Request, token: string): string {
  return serializeCookie(
    request,
    sessionCookieName(request),
    token,
    SESSION_TTL_DAYS * 24 * 60 * 60,
  );
}

export function clearSessionCookie(request: Request): string {
  return serializeCookie(request, sessionCookieName(request), "", 0);
}

export interface CreatedSession {
  token: string;
  idHash: string;
  expiresAt: number;
  cookie: string;
}

export async function createSession(
  db: D1Database,
  userId: string,
  request: Request,
  now = Date.now(),
): Promise<CreatedSession> {
  const token = randomToken();
  const idHash = await sha256Hex(token);
  const expiresAt = now + SESSION_TTL_MS;
  await insertSession(db, {
    idHash,
    userId,
    createdAt: now,
    expiresAt,
  });
  return {
    token,
    idHash,
    expiresAt,
    cookie: sessionCookie(request, token),
  };
}

export interface ResolvedSession {
  sessionHash: string;
  userId: string;
  email: string | null;
  expiresAt: number;
}

export async function resolveSession(
  db: D1Database,
  request: Request,
  env: Pick<Env, "ALLOWED_EMAILS">,
  now = Date.now(),
): Promise<ResolvedSession | null> {
  const token = readCookie(request, sessionCookieName(request));
  if (!token) return null;
  const idHash = await sha256Hex(token);
  const row = await findSession(db, idHash);
  if (!row) return null;
  if (row.expires_at <= now) return null;
  if (!isEmailAllowed(env.ALLOWED_EMAILS, row.email)) return null;
  return {
    sessionHash: row.id_hash,
    userId: row.user_id,
    email: row.email,
    expiresAt: row.expires_at,
  };
}

export async function deleteSession(
  db: D1Database,
  sessionHash: string,
): Promise<void> {
  await deleteSessionByIdHash(db, sessionHash);
}

export async function deleteAllSessions(
  db: D1Database,
  userId: string,
): Promise<void> {
  await deleteSessionsForUser(db, userId);
}
