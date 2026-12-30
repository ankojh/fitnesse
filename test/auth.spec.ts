import { describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { createApp } from "../worker/index";
import { decrypt, encrypt, sha256Hex } from "../worker/auth/crypto";
import {
  ALLOWED_EMAIL,
  FAKE_CODE,
  FAKE_TOKEN_KEY,
  LIVE_ORIGIN,
  NON_GMAIL_EMAIL,
  OTHER_EMAIL,
  SESSION_COOKIE,
  STATE_COOKIE,
  cookiePair,
  createFixtureSession,
  defaultClaims,
  fakeIdToken,
  startOAuth,
  testEnv,
} from "./oauth-fixtures";

interface SignInCase {
  id: string;
  env: Partial<Env>;
  claims: Record<string, unknown>;
  expectedStatus: number;
  expectSession: boolean;
}

const SIGN_IN_CASES: SignInCase[] = [
  {
    id: "allowed-gmail",
    env: {},
    claims: {},
    expectedStatus: 302,
    expectSession: true,
  },
  {
    id: "other-address",
    env: {},
    claims: { email: OTHER_EMAIL },
    expectedStatus: 403,
    expectSession: false,
  },
  {
    id: "unverified-email",
    env: {},
    claims: { email_verified: false },
    expectedStatus: 403,
    expectSession: false,
  },
  {
    id: "allowed-non-gmail",
    env: { ALLOWED_EMAILS: NON_GMAIL_EMAIL },
    claims: { email: NON_GMAIL_EMAIL },
    expectedStatus: 403,
    expectSession: false,
  },
  {
    id: "wrong-aud",
    env: {},
    claims: { aud: "wrong-fixture-audience" },
    expectedStatus: 400,
    expectSession: false,
  },
  {
    id: "wrong-nonce",
    env: {},
    claims: { nonce: "wrong-fixture-nonce" },
    expectedStatus: 400,
    expectSession: false,
  },
  {
    id: "empty-allow-list",
    env: { ALLOWED_EMAILS: "" },
    claims: {},
    expectedStatus: 403,
    expectSession: false,
  },
];

describe("auth", () => {
  it.each(SIGN_IN_CASES)(
    "sign-in $id",
    async ({
      id,
      env: envOverrides,
      claims: claimOverrides,
      expectedStatus,
      expectSession,
    }) => {
      const testEnvironment = testEnv(envOverrides);
      const sub = `signin-fixture-${id}`;
      const tokenRequests: string[] = [];
      let signInNonce = "";

      const googleFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        tokenRequests.push(url);
        if (url === "https://oauth2.googleapis.com/token") {
          const body = typeof init?.body === "string" ? init.body : "";
          expect(body).toContain(`code=${FAKE_CODE}`);
          return Response.json({
            access_token: "fixture-access-token",
            expires_in: 3600,
            scope: "openid email",
            token_type: "Bearer",
            id_token: fakeIdToken(
              defaultClaims({
                sub,
                nonce: signInNonce,
                ...claimOverrides,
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
        "/api/auth/google/start",
      );
      signInNonce = start.nonce;

      const response = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/auth/google/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
          {
            headers: {
              Cookie: start.statePair,
            },
          },
        ),
        testEnvironment,
      );

      expect(response.status).toBe(expectedStatus);
      expect(response.headers.get("Cache-Control")).toBe("no-store");

      const count = await testEnvironment.DB.prepare(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?1",
      )
        .bind(sub)
        .first<{ n: number }>();

      const clearedStateCookie = response.headers
        .getSetCookie()
        .some(
          (cookie) =>
            cookie.startsWith(`${STATE_COOKIE}=`) &&
            cookie.includes("Max-Age=0"),
        );
      expect(clearedStateCookie).toBe(true);

      if (expectSession) {
        expect(response.headers.get("Location")).toBe("/");
        expect(count?.n).toBe(1);
        const sessionPair = cookiePair(response, SESSION_COOKIE);
        const token = sessionPair.split("=")[1] ?? "";
        const stored = await testEnvironment.DB.prepare(
          "SELECT id_hash FROM sessions WHERE user_id = ?1",
        )
          .bind(sub)
          .first<{ id_hash: string }>();
        expect(stored?.id_hash).toBe(await sha256Hex(token));
      } else {
        expect(count?.n).toBe(0);
      }
      expect(tokenRequests).toEqual(["https://oauth2.googleapis.com/token"]);
    },
  );

  it.each([
    "reused",
    "expired",
    "without cookie",
    "wrong purpose",
    "from another session",
  ] as const)("state is refused when %s", async (scenario) => {
    const testEnvironment = testEnv();
    let expectedNonce = "";
    let expectedSub = "state-fixture-other";
    const googleFetch: typeof fetch = async () =>
      Response.json({
        access_token: "fixture-access",
        expires_in: 3600,
        scope: "openid email",
        token_type: "Bearer",
        id_token: fakeIdToken(
          defaultClaims({
            sub: expectedSub,
            nonce: expectedNonce || "fixture-nonce",
          }),
        ),
      });
    const app = createApp(googleFetch);

    if (scenario === "reused") {
      const sub = "state-fixture-reused";
      expectedSub = sub;
      expectedNonce = "";
      const start = await startOAuth(
        app,
        testEnvironment,
        "/api/auth/google/start",
      );
      expectedNonce = start.nonce;
      const first = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/auth/google/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
          { headers: { Cookie: start.statePair } },
        ),
        testEnvironment,
      );
      expect(first.status).toBe(302);
      const second = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/auth/google/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
          { headers: { Cookie: start.statePair } },
        ),
        testEnvironment,
      );
      expect(second.status).toBe(400);
      const count = await testEnvironment.DB.prepare(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?1",
      )
        .bind(sub)
        .first<{ n: number }>();
      expect(count?.n).toBe(1);
      return;
    }

    if (scenario === "expired") {
      const start = await startOAuth(
        app,
        testEnvironment,
        "/api/auth/google/start",
      );
      await testEnvironment.DB.prepare(
        "UPDATE oauth_states SET expires_at = ?2 WHERE state_hash = ?1",
      )
        .bind(await sha256Hex(start.state), Date.now() - 1000)
        .run();
      const response = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/auth/google/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
          { headers: { Cookie: start.statePair } },
        ),
        testEnvironment,
      );
      expect(response.status).toBe(400);
      return;
    }

    if (scenario === "without cookie") {
      const start = await startOAuth(
        app,
        testEnvironment,
        "/api/auth/google/start",
      );
      const response = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/auth/google/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
        ),
        testEnvironment,
      );
      expect(response.status).toBe(400);
      return;
    }

    if (scenario === "wrong purpose") {
      const userId = "state-fixture-purpose";
      const session = await createFixtureSession(
        testEnvironment,
        userId,
        ALLOWED_EMAIL,
      );
      const start = await startOAuth(
        app,
        testEnvironment,
        "/api/connect/start",
        session.cookiePair,
      );
      const response = await app.fetch(
        new Request(
          `${LIVE_ORIGIN}/api/auth/google/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
          { headers: { Cookie: start.statePair } },
        ),
        testEnvironment,
      );
      expect(response.status).toBe(400);
      const stateRow = await testEnvironment.DB.prepare(
        "SELECT purpose FROM oauth_states WHERE state_hash = ?1",
      )
        .bind(await sha256Hex(start.state))
        .first<{ purpose: string }>();
      expect(stateRow?.purpose).toBe("connect");
      return;
    }

    const userA = "state-fixture-session-a";
    const userB = "state-fixture-session-b";
    const sessionA = await createFixtureSession(
      testEnvironment,
      userA,
      ALLOWED_EMAIL,
    );
    const sessionB = await createFixtureSession(
      testEnvironment,
      userB,
      ALLOWED_EMAIL,
    );
    const start = await startOAuth(
      app,
      testEnvironment,
      "/api/connect/start",
      sessionA.cookiePair,
    );
    const response = await app.fetch(
      new Request(
        `${LIVE_ORIGIN}/api/connect/callback?code=${FAKE_CODE}&state=${encodeURIComponent(start.state)}`,
        {
          headers: {
            Cookie: `${sessionB.cookiePair}; ${start.statePair}`,
          },
        },
      ),
      testEnvironment,
    );
    expect(response.status).toBe(400);
    const connectionCount = await testEnvironment.DB.prepare(
      "SELECT COUNT(*) AS n FROM connections WHERE user_id IN (?1, ?2)",
    )
      .bind(userA, userB)
      .first<{ n: number }>();
    expect(connectionCount?.n).toBe(0);
  });

  it("decrypting with another user id fails", async () => {
    const encrypted = await encrypt(
      "fixture-secret-token",
      "user-a",
      FAKE_TOKEN_KEY,
    );
    expect(encrypted.startsWith("v1.")).toBe(true);
    await expect(
      decrypt(encrypted, "user-b", FAKE_TOKEN_KEY),
    ).rejects.toThrow();
    expect(await decrypt(encrypted, "user-a", FAKE_TOKEN_KEY)).toBe(
      "fixture-secret-token",
    );
  });
});
