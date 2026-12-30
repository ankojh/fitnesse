import {
  GOOGLE_REQUEST_TIMEOUT_MS,
} from "../../shared/constants";
import type { ScopeGroup } from "../../shared/types";
import { base64UrlToBytes } from "./crypto";

export const GOOGLE_AUTH_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_HEALTH_IDENTITY_ENDPOINT =
  "https://health.googleapis.com/v4/users/me/identity";

export const SIGN_IN_SCOPES = ["openid", "email"] as const;

export const HEALTH_SCOPE_BY_GROUP: Record<ScopeGroup, string> = {
  activity:
    "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  vitals:
    "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  sleep:
    "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  device:
    "https://www.googleapis.com/auth/googlehealth.settings.readonly",
};

export const ALL_SCOPE_GROUPS: ScopeGroup[] = [
  "activity",
  "vitals",
  "sleep",
  "device",
];

export const HEALTH_SCOPES: readonly string[] = ALL_SCOPE_GROUPS.map(
  (group) => HEALTH_SCOPE_BY_GROUP[group],
);

export const CONNECT_SCOPES: readonly string[] = [
  "openid",
  ...HEALTH_SCOPES,
];

export class GoogleOAuthError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "GoogleOAuthError";
    this.code = code;
  }
}

export class InvalidIdTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidIdTokenError";
  }
}

export class HealthAccountNotLinkedError extends Error {
  constructor() {
    super("Google account is not linked to Google Health");
    this.name = "HealthAccountNotLinkedError";
  }
}

export interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  token_type?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseScopes(scope: string): Set<string> {
  return new Set(scope.split(/\s+/).filter((value) => value.length > 0));
}

export function grantedHealthScopes(scope: string): string[] {
  const granted = parseScopes(scope);
  return HEALTH_SCOPES.filter((needed) => granted.has(needed));
}

export function missingScopeGroups(scopes: string): ScopeGroup[] {
  const granted = parseScopes(scopes);
  return ALL_SCOPE_GROUPS.filter(
    (group) => !granted.has(HEALTH_SCOPE_BY_GROUP[group]),
  );
}

export function scopeGroupsFromScopes(scope: string): Set<ScopeGroup> {
  const granted = parseScopes(scope);
  return new Set(
    ALL_SCOPE_GROUPS.filter((group) =>
      granted.has(HEALTH_SCOPE_BY_GROUP[group]),
    ),
  );
}

export function expiresInSeconds(value: unknown): number | null {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

async function timedFetch(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const signal = AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal });
  } catch (error) {
    if (signal.aborted) {
      throw new GoogleOAuthError("timeout", "Google request timed out");
    }
    throw error;
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function googleErrorCode(body: unknown, fallback: string): string {
  if (isRecord(body) && typeof body.error === "string" && body.error) {
    return body.error;
  }
  return fallback;
}

function googleErrorReason(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body.error;
  if (isRecord(error)) {
    if (Array.isArray(error.details)) {
      for (const detail of error.details) {
        if (isRecord(detail) && typeof detail.reason === "string") {
          return detail.reason;
        }
      }
    }
    if (Array.isArray(error.errors)) {
      for (const detail of error.errors) {
        if (isRecord(detail) && typeof detail.reason === "string") {
          return detail.reason;
        }
      }
    }
    if (typeof error.reason === "string") return error.reason;
    if (typeof error.status === "string") return error.status;
  }
  if (typeof body.reason === "string") return body.reason;
  return null;
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  params: Record<string, string>,
): Promise<GoogleTokenResponse> {
  const response = await timedFetch(fetchImpl, url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams(params).toString(),
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new GoogleOAuthError(
      googleErrorCode(body, `http_${response.status}`),
      `Google token request failed (${response.status})`,
    );
  }
  if (!isRecord(body)) {
    throw new GoogleOAuthError(
      "invalid_response",
      "Google returned an invalid response",
    );
  }
  return body as GoogleTokenResponse;
}

export interface AuthUrlParams {
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  state: string;
  codeChallenge: string;
  nonce: string;
  loginHint?: string | null;
  offline?: boolean;
}

export function buildAuthUrl(params: AuthUrlParams): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", params.scopes.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (params.offline) {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "false");
    if (params.loginHint) {
      url.searchParams.set("login_hint", params.loginHint);
    }
  }
  return url.toString();
}

export async function exchangeCode(
  fetchImpl: typeof fetch,
  input: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    codeVerifier: string;
  },
): Promise<GoogleTokenResponse> {
  return postForm(fetchImpl, GOOGLE_TOKEN_ENDPOINT, {
    grant_type: "authorization_code",
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
  });
}

export async function refreshAccessToken(
  fetchImpl: typeof fetch,
  input: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
  },
): Promise<GoogleTokenResponse> {
  return postForm(fetchImpl, GOOGLE_TOKEN_ENDPOINT, {
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    client_secret: input.clientSecret,
  });
}

export async function revokeToken(
  fetchImpl: typeof fetch,
  token: string,
): Promise<void> {
  const response = await timedFetch(fetchImpl, GOOGLE_REVOKE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({ token }).toString(),
  });
  if (!response.ok) {
    const body = await readJson(response);
    throw new GoogleOAuthError(
      googleErrorCode(body, `http_${response.status}`),
      `Google revoke failed (${response.status})`,
    );
  }
}

export interface IdTokenClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  aud: string | string[];
  iss: string;
  exp: number;
  nonce: string;
  [key: string]: unknown;
}

export function readIdToken(
  token: string,
  options: { aud: string; nonce: string; now?: number },
): IdTokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) {
    throw new InvalidIdTokenError("Malformed ID token");
  }
  let payload: unknown;
  try {
    const bytes = base64UrlToBytes(parts[1]);
    payload = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new InvalidIdTokenError("Malformed ID token payload");
  }
  if (!isRecord(payload)) {
    throw new InvalidIdTokenError("Malformed ID token payload");
  }

  const iss = payload.iss;
  if (
    iss !== "https://accounts.google.com" &&
    iss !== "accounts.google.com"
  ) {
    throw new InvalidIdTokenError("Invalid issuer");
  }

  const aud = payload.aud;
  const audValid =
    typeof aud === "string"
      ? aud === options.aud
      : Array.isArray(aud) && aud.includes(options.aud);
  if (!audValid) {
    throw new InvalidIdTokenError("Invalid audience");
  }

  const exp = payload.exp;
  const now = options.now ?? Date.now();
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp * 1000 <= now) {
    throw new InvalidIdTokenError("Token expired");
  }

  if (payload.nonce !== options.nonce) {
    throw new InvalidIdTokenError("Invalid nonce");
  }

  const sub = payload.sub;
  if (typeof sub !== "string" || sub.trim().length === 0) {
    throw new InvalidIdTokenError("Missing subject");
  }

  return payload as IdTokenClaims;
}

export async function getHealthIdentity(
  fetchImpl: typeof fetch,
  accessToken: string,
): Promise<{ healthUserId: string }> {
  const response = await timedFetch(
    fetchImpl,
    GOOGLE_HEALTH_IDENTITY_ENDPOINT,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    },
  );
  const body = await readJson(response);
  if (response.status === 400 && googleErrorReason(body) === "ACCOUNT_NOT_LINKED") {
    throw new HealthAccountNotLinkedError();
  }
  if (!response.ok) {
    throw new GoogleOAuthError(
      "identity_failed",
      `Google Health identity request failed (${response.status})`,
    );
  }
  const healthUserId =
    isRecord(body) && typeof body.healthUserId === "string"
      ? body.healthUserId.trim()
      : "";
  if (!healthUserId) {
    throw new GoogleOAuthError(
      "identity_failed",
      "Google Health identity response had no healthUserId",
    );
  }
  return { healthUserId };
}
