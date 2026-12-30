import { OAUTH_STATE_TTL_MINUTES } from "../../shared/constants";
import {
  consumeOAuthState,
  countUnexpiredStates,
  insertOAuthState,
  type OAuthPurpose,
  type OAuthStateRow,
} from "../db/oauth-states";
import {
  createPkcePair,
  randomToken,
  sha256Hex,
  timingSafeEqualString,
} from "./crypto";
import {
  readCookie,
  serializeCookie,
  stateCookieName,
} from "./session";

export const OAUTH_STATE_TTL_MS = OAUTH_STATE_TTL_MINUTES * 60_000;

export interface CreatedOAuthState {
  state: string;
  verifier: string;
  nonce: string;
  challenge: string;
  expiresAt: number;
  cookie: string;
}

export function stateCookie(request: Request, state: string): string {
  return serializeCookie(
    request,
    stateCookieName(request),
    state,
    OAUTH_STATE_TTL_MINUTES * 60,
  );
}

export function clearStateCookie(request: Request): string {
  return serializeCookie(request, stateCookieName(request), "", 0);
}

export async function createOAuthState(
  db: D1Database,
  request: Request,
  input: {
    purpose: OAuthPurpose;
    sessionHash: string | null;
    now?: number;
  },
): Promise<CreatedOAuthState> {
  const now = input.now ?? Date.now();
  const state = randomToken();
  const nonce = randomToken();
  const pkce = await createPkcePair();
  const expiresAt = now + OAUTH_STATE_TTL_MS;
  await insertOAuthState(db, {
    stateHash: await sha256Hex(state),
    purpose: input.purpose,
    verifier: pkce.verifier,
    nonce,
    sessionHash: input.sessionHash,
    expiresAt,
  });
  return {
    state,
    verifier: pkce.verifier,
    nonce,
    challenge: pkce.challenge,
    expiresAt,
    cookie: stateCookie(request, state),
  };
}

export async function unexpiredStateCount(
  db: D1Database,
  now = Date.now(),
): Promise<number> {
  return countUnexpiredStates(db, now);
}

export async function consumeOAuthStateFromRequest(
  db: D1Database,
  request: Request,
  input: {
    state: string | null;
    purpose: OAuthPurpose;
    sessionHash: string | null;
    now?: number;
  },
): Promise<OAuthStateRow | null> {
  if (!input.state) return null;
  const cookie = readCookie(request, stateCookieName(request));
  if (!cookie || !timingSafeEqualString(cookie, input.state)) return null;
  return consumeOAuthState(db, {
    stateHash: await sha256Hex(input.state),
    purpose: input.purpose,
    sessionHash: input.sessionHash,
    now: input.now ?? Date.now(),
  });
}
