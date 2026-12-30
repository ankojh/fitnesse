import { describe, expect, it } from "vitest";
import { MS_PER_DAY } from "../shared/constants";
import { ReauthNeeded, getAccessToken } from "../worker/auth/tokens";
import { decrypt, encrypt } from "../worker/auth/crypto";
import {
  CONNECT_SCOPES,
  HEALTH_SCOPES,
} from "../worker/auth/google";
import { disconnectConnection } from "../worker/db/connections";
import { createApp } from "../worker/index";
import {
  ALLOWED_EMAIL,
  FAKE_CLIENT_ID,
  FAKE_CODE,
  FAKE_TOKEN_KEY,
  LIVE_ORIGIN,
  STATE_COOKIE,
  createFixtureSession,
  defaultClaims,
  fakeIdToken,
  startOAuth,
  testEnv,
} from "./oauth-fixtures";

const FULL_GRANTED_SCOPE = ["openid", ...HEALTH_SCOPES].join(" ");

describe("connect", () => {
  it("stores encrypted tokens and creates token backfills on a full successful exchange", async () => {
    const testEnvironment = testEnv();
    const userId = "connect-fixture-success";
    const session = await createFixtureSession(
      testEnvironment,
      userId,
      ALLOWED_EMAIL,
    );
    let nonce = "";

    const googleFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        const body = typeof init?.body === "string" ? init.body : "";
        expect(body).toContain("grant_type=authorization_code");
        return Response.json({
          access_token: "fixture-access-token",
          refresh_token: "fixture-refresh-token",
          expires_in: 3600,
          scope: FULL_GRANTED_SCOPE,
          token_type: "Bearer",
          id_token: fakeIdToken(
            defaultClaims({
              sub: userId,
              nonce,
              aud: FAKE_CLIENT_ID,
            }),
          ),
        });
      }
      if (url === "https://health.googleapis.com/v4/users/me/identity") {
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe(
          "Bearer fixture-access-token",
        );
        return Response.json({
          name: "users/me/identity",
          healthUserId: "health-fixture-user",
        });
      }
      throw new Error(`Unexpected Google call: ${url}`);
    };

    const app = createApp(googleFetch);
    const start = await startOAuth(
      app,
      testEnvironment,
      "/api/connect/start",
      session.cookiePair,
    );
    nonce = start.nonce;
    expect(start.location.searchParams.get("scope")).toBe(
      CONNECT_SCOPES.join(" "),
    );
    expect(start.location.searchParams.get("access_type")).toBe("offline");
    expect(start.location.searchParams.get("prompt")).toBe("consent");
    expect(start.location.searchParams.get("include_granted_scopes")).toBe(
      "false",
    );
    expect(start.location.searchParams.get("login_hint")).toBe(
      ALLOWED_EMAIL,
    );

    const response = await app.fetch(
      new Request(
        `${LIVE_ORIGIN}/api/connect/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
        {
          headers: {
            Cookie: `${session.cookiePair}; ${start.statePair}`,
          },
        },
      ),
      testEnvironment,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "/settings?connect=connected",
    );
    expect(
      response.headers
        .getSetCookie()
        .some(
          (cookie) =>
            cookie.startsWith(`${STATE_COOKIE}=`) &&
            cookie.includes("Max-Age=0"),
        ),
    ).toBe(true);

    const connection = await testEnvironment.DB.prepare(
      "SELECT * FROM connections WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{
        rev: number;
        health_user_id: string | null;
        refresh_token_enc: string | null;
        access_token_enc: string | null;
        access_expires_at: number | null;
        scopes: string;
        status: string;
        connected_at: number | null;
      }>();

    expect(connection?.status).toBe("active");
    expect(connection?.rev).toBe(1);
    expect(connection?.health_user_id).toBe("health-fixture-user");
    expect(connection?.scopes).toBe(FULL_GRANTED_SCOPE);
    expect(connection?.refresh_token_enc).not.toBe("fixture-refresh-token");
    expect(connection?.access_token_enc).not.toBe("fixture-access-token");
    expect(connection?.refresh_token_enc?.startsWith("v1.")).toBe(true);
    expect(connection?.access_token_enc?.startsWith("v1.")).toBe(true);
    expect(
      connection?.refresh_token_enc &&
        (await decrypt(
          connection.refresh_token_enc,
          userId,
          FAKE_TOKEN_KEY,
        )),
    ).toBe("fixture-refresh-token");
    expect(
      connection?.access_token_enc &&
        (await decrypt(
          connection.access_token_enc,
          userId,
          FAKE_TOKEN_KEY,
        )),
    ).toBe("fixture-access-token");
    const now = Date.now();
    expect(connection?.access_expires_at).toBeGreaterThan(
      now + 3500 * 1000,
    );
    expect(connection?.access_expires_at).toBeLessThanOrEqual(
      now + 3600 * 1000 + 1000,
    );

    const parts = await testEnvironment.DB.prepare(
      "SELECT part, due_at, cursor, range_end, last_ok_at FROM sync_parts WHERE user_id = ?1 AND part IN ('minutes_backfill', 'nights_backfill') ORDER BY part",
    )
      .bind(userId)
      .all<{
        part: string;
        due_at: number;
        cursor: number | null;
        range_end: number | null;
        last_ok_at: number | null;
      }>();

    expect(parts.results).toHaveLength(2);
    const minutes = parts.results.find(
      (row) => row.part === "minutes_backfill",
    );
    const nights = parts.results.find(
      (row) => row.part === "nights_backfill",
    );
    expect(minutes?.last_ok_at).toBeNull();
    expect(nights?.last_ok_at).toBeNull();
    expect(minutes?.range_end).toBe(minutes?.due_at);
    expect(nights?.range_end).toBe(nights?.due_at);
    expect((minutes?.range_end ?? 0) - (minutes?.cursor ?? 0)).toBe(
      14 * MS_PER_DAY,
    );
    expect((nights?.range_end ?? 0) - (nights?.cursor ?? 0)).toBe(
      42 * MS_PER_DAY,
    );
  });

  it("stores nothing and leaves an existing connection untouched for a different sub", async () => {
    const testEnvironment = testEnv();
    const userId = "connect-fixture-existing";
    const session = await createFixtureSession(
      testEnvironment,
      userId,
      ALLOWED_EMAIL,
    );
    const existingRefreshEnc = await encrypt(
      "fixture-existing-refresh",
      userId,
      FAKE_TOKEN_KEY,
    );
    const existingAccessEnc = await encrypt(
      "fixture-existing-access",
      userId,
      FAKE_TOKEN_KEY,
    );
    await testEnvironment.DB.prepare(
      `INSERT INTO connections
        (user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at)
       VALUES (?1, 2, 'health-existing', ?2, ?3, 123456, 'fixture-existing-scopes', 'active', 111, 222)`,
    )
      .bind(userId, existingRefreshEnc, existingAccessEnc)
      .run();

    let nonce = "";
    const calls: string[] = [];
    const googleFetch: typeof fetch = async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      calls.push(url);
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({
          access_token: "fixture-new-access",
          refresh_token: "fixture-new-refresh",
          expires_in: 3600,
          scope: FULL_GRANTED_SCOPE,
          token_type: "Bearer",
          id_token: fakeIdToken(
            defaultClaims({
              sub: "connect-fixture-different-sub",
              nonce,
            }),
          ),
        });
      }
      throw new Error(`Unexpected Google call: ${url}`);
    };

    const app = createApp(googleFetch);
    const start = await startOAuth(
      app,
      testEnvironment,
      "/api/connect/start",
      session.cookiePair,
    );
    nonce = start.nonce;
    const response = await app.fetch(
      new Request(
        `${LIVE_ORIGIN}/api/connect/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
        {
          headers: {
            Cookie: `${session.cookiePair}; ${start.statePair}`,
          },
        },
      ),
      testEnvironment,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "/settings?connect=wrong_account",
    );
    expect(calls).toEqual(["https://oauth2.googleapis.com/token"]);

    const connection = await testEnvironment.DB.prepare(
      "SELECT rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at FROM connections WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{
        rev: number;
        health_user_id: string | null;
        refresh_token_enc: string | null;
        access_token_enc: string | null;
        access_expires_at: number | null;
        scopes: string;
        status: string;
        connected_at: number | null;
        updated_at: number;
      }>();

    expect(connection).toEqual({
      rev: 2,
      health_user_id: "health-existing",
      refresh_token_enc: existingRefreshEnc,
      access_token_enc: existingAccessEnc,
      access_expires_at: 123456,
      scopes: "fixture-existing-scopes",
      status: "active",
      connected_at: 111,
      updated_at: 222,
    });

    const backfills = await testEnvironment.DB.prepare(
      "SELECT COUNT(*) AS n FROM sync_parts WHERE user_id = ?1 AND part IN ('minutes_backfill', 'nights_backfill')",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(backfills?.n).toBe(0);
  });

  it("sets needs_reauth and throws ReauthNeeded on invalid_grant", async () => {
    const testEnvironment = testEnv();
    const userId = "refresh-fixture-invalid";
    await createFixtureSession(
      testEnvironment,
      userId,
      ALLOWED_EMAIL,
    );
    const refreshEnc = await encrypt(
      "fixture-refresh-token",
      userId,
      FAKE_TOKEN_KEY,
    );
    const accessEnc = await encrypt(
      "fixture-access-token",
      userId,
      FAKE_TOKEN_KEY,
    );
    await testEnvironment.DB.prepare(
      `INSERT INTO connections
        (user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at)
       VALUES (?1, 1, 'health-fixture', ?2, ?3, 0, 'fixture-scopes', 'active', 111, 111)`,
    )
      .bind(userId, refreshEnc, accessEnc)
      .run();

    const googleFetch: typeof fetch = async () =>
      Response.json(
        { error: "invalid_grant", error_description: "fixture" },
        { status: 400 },
      );

    await expect(
      getAccessToken(testEnvironment, userId, {
        fetch: googleFetch,
        force: true,
        now: 1_800_000_000_000,
      }),
    ).rejects.toBeInstanceOf(ReauthNeeded);

    const connection = await testEnvironment.DB.prepare(
      "SELECT status, rev FROM connections WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{ status: string; rev: number }>();
    expect(connection?.status).toBe("needs_reauth");
    expect(connection?.rev).toBe(1);
  });

  it("does not bring tokens back when a refresh finishes after a disconnect", async () => {
    const testEnvironment = testEnv();
    const userId = "refresh-fixture-race";
    await createFixtureSession(
      testEnvironment,
      userId,
      ALLOWED_EMAIL,
    );
    const refreshEnc = await encrypt(
      "fixture-refresh-token",
      userId,
      FAKE_TOKEN_KEY,
    );
    const accessEnc = await encrypt(
      "fixture-access-token",
      userId,
      FAKE_TOKEN_KEY,
    );
    await testEnvironment.DB.prepare(
      `INSERT INTO connections
        (user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at)
       VALUES (?1, 1, 'health-fixture', ?2, ?3, 0, 'fixture-scopes', 'active', 111, 111)`,
    )
      .bind(userId, refreshEnc, accessEnc)
      .run();

    let releaseResponse: (response: Response) => void = () => {};
    const responsePromise = new Promise<Response>((resolve) => {
      releaseResponse = resolve;
    });
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const googleFetch: typeof fetch = async () => {
      markStarted();
      return responsePromise;
    };

    const accessTokenPromise = getAccessToken(
      testEnvironment,
      userId,
      {
        fetch: googleFetch,
        force: true,
        now: 1_800_000_000_000,
      },
    );

    await started;
    await disconnectConnection(testEnvironment.DB, {
      userId,
      now: 1_800_000_000_001,
    });
    releaseResponse(
      Response.json({
        access_token: "fixture-refreshed-access",
        refresh_token: "fixture-refreshed-refresh",
        expires_in: 3600,
        token_type: "Bearer",
      }),
    );

    await expect(accessTokenPromise).rejects.toBeInstanceOf(ReauthNeeded);

    const connection = await testEnvironment.DB.prepare(
      "SELECT status, rev, refresh_token_enc, access_token_enc, access_expires_at FROM connections WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{
        status: string;
        rev: number;
        refresh_token_enc: string | null;
        access_token_enc: string | null;
        access_expires_at: number | null;
      }>();
    expect(connection).toEqual({
      status: "disconnected",
      rev: 2,
      refresh_token_enc: null,
      access_token_enc: null,
      access_expires_at: null,
    });
  });
});
