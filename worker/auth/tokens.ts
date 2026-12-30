import { ACCESS_TOKEN_REFRESH_MARGIN_MINUTES } from "../../shared/constants";
import type { Env } from "../env";
import {
  getConnection,
  markNeedsReauth,
  updateConnectionTokens,
} from "../db/connections";
import { authConfig } from "./config";
import { decrypt, encrypt } from "./crypto";
import {
  expiresInSeconds,
  GoogleOAuthError,
  refreshAccessToken,
  type GoogleTokenResponse,
} from "./google";

export class ReauthNeeded extends Error {
  constructor(message = "Google Health needs to be reconnected") {
    super(message);
    this.name = "ReauthNeeded";
  }
}

export interface GetAccessTokenOptions {
  force?: boolean;
  fetch?: typeof fetch;
  now?: number;
}

export async function getAccessToken(
  env: Env,
  userId: string,
  options: GetAccessTokenOptions = {},
): Promise<string> {
  const config = authConfig(env);
  if (!config) {
    throw new Error("Google OAuth is not configured");
  }
  const now = options.now ?? Date.now();
  const connection = await getConnection(env.DB, userId);
  if (
    !connection ||
    connection.status !== "active" ||
    !connection.refresh_token_enc
  ) {
    throw new ReauthNeeded();
  }

  const freshUntil =
    now + ACCESS_TOKEN_REFRESH_MARGIN_MINUTES * 60_000;
  if (
    !options.force &&
    connection.access_token_enc &&
    connection.access_expires_at !== null &&
    connection.access_expires_at > freshUntil
  ) {
    try {
      return await decrypt(
        connection.access_token_enc,
        userId,
        config.tokenKey,
      );
    } catch {
      await markNeedsReauth(env.DB, {
        userId,
        rev: connection.rev,
        now,
      });
      throw new ReauthNeeded();
    }
  }

  let refreshToken: string;
  try {
    refreshToken = await decrypt(
      connection.refresh_token_enc,
      userId,
      config.tokenKey,
    );
  } catch {
    await markNeedsReauth(env.DB, {
      userId,
      rev: connection.rev,
      now,
    });
    throw new ReauthNeeded();
  }

  const fetchImpl: typeof fetch =
    options.fetch ?? ((input, init) => fetch(input, init));

  let refreshed: GoogleTokenResponse;
  try {
    refreshed = await refreshAccessToken(fetchImpl, {
      refreshToken,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
    });
  } catch (error) {
    if (error instanceof GoogleOAuthError && error.code === "invalid_grant") {
      await markNeedsReauth(env.DB, {
        userId,
        rev: connection.rev,
        now,
      });
      throw new ReauthNeeded();
    }
    throw error;
  }

  const accessToken =
    typeof refreshed.access_token === "string" &&
    refreshed.access_token.length > 0
      ? refreshed.access_token
      : null;
  const expiresIn = expiresInSeconds(refreshed.expires_in);
  if (!accessToken || expiresIn === null) {
    throw new GoogleOAuthError(
      "invalid_response",
      "Google token response was incomplete",
    );
  }

  const nextRefreshTokenEnc =
    typeof refreshed.refresh_token === "string" &&
    refreshed.refresh_token.length > 0
      ? await encrypt(refreshed.refresh_token, userId, config.tokenKey)
      : connection.refresh_token_enc;
  const nextAccessTokenEnc = await encrypt(
    accessToken,
    userId,
    config.tokenKey,
  );

  const updated = await updateConnectionTokens(env.DB, {
    userId,
    rev: connection.rev,
    accessTokenEnc: nextAccessTokenEnc,
    accessExpiresAt: now + expiresIn * 1000,
    refreshTokenEnc: nextRefreshTokenEnc,
    now,
  });
  if (!updated) {
    throw new ReauthNeeded("Connection changed during refresh");
  }
  return accessToken;
}
