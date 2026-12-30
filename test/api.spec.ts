import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { app } from "../worker/index";

const liveEnv: Env = {
  ...env,
  APP_MODE: "live",
  APP_ORIGIN: "https://fitnesse.test",
};

describe("api guards", () => {
  it("returns 401 for PATCH /api/settings in live mode without a session", async () => {
    const response = await app.fetch(
      new Request("https://fitnesse.test/api/settings", {
        method: "PATCH",
        headers: {
          Origin: "https://fitnesse.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ baseBlockMin: 40 }),
      }),
      liveEnv,
    );
    expect(response.status).toBe(401);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("unauthenticated");
  });

  it.each([
    ["missing origin", undefined],
    ["foreign origin", "https://foreign.test"],
  ])("refuses a mutation with %s", async (_label, origin) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (origin) headers.Origin = origin;
    const response = await app.fetch(
      new Request("https://fitnesse.test/api/settings", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ baseBlockMin: 40 }),
      }),
      liveEnv,
    );
    expect(response.status).toBe(403);
  });
});
