import { describe, expect, it } from "vitest";
import { MS_PER_MINUTE } from "../shared/constants";
import { HEALTH_SCOPE_BY_GROUP } from "../worker/auth/google";
import { getBaseline } from "../worker/db/baselines";
import { getSettings } from "../worker/db/settings";
import { ensureUser } from "../worker/db/users";
import { createApp } from "../worker/index";
import { refreshBaseline } from "../worker/run/baseline";
import { evaluate } from "../worker/run/evaluate";
import {
  ALLOWED_EMAIL,
  LIVE_ORIGIN,
  createFixtureSession,
  testEnv,
} from "./oauth-fixtures";

async function post(
  app: ReturnType<typeof createApp>,
  env: ReturnType<typeof testEnv>,
  path: string,
  cookie: string,
  body: unknown = {},
): Promise<Response> {
  return await app.fetch(
    new Request(`${LIVE_ORIGIN}${path}`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: LIVE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    env,
  );
}

describe("engine routes", () => {
  it("two simultaneous block starts give one open span", async () => {
    const env = testEnv();
    const userId = "engine-two-starts";
    const session = await createFixtureSession(env, userId, ALLOWED_EMAIL);
    const app = createApp();
    const responses = await Promise.all([
      post(app, env, "/api/blocks/start", session.cookiePair, {
        expectedSpanId: null,
      }),
      post(app, env, "/api/blocks/start", session.cookiePair, {
        expectedSpanId: null,
      }),
    ]);
    expect(responses.some((response) => response.status === 200)).toBe(true);
    expect(
      responses.every(
        (response) => response.status === 200 || response.status === 409,
      ),
    ).toBe(true);
    const open = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM spans WHERE user_id = ?1 AND ended_at IS NULL",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(open?.n).toBe(1);
    const row = await env.DB.prepare(
      "SELECT kind, target_min FROM spans WHERE user_id = ?1 AND ended_at IS NULL",
    )
      .bind(userId)
      .first<{ kind: string; target_min: number }>();
    expect(row?.kind).toBe("block");
    expect(row?.target_min).toBe(50);
  });

  it("crossing block and break starts give one 200, one 409, and one open span", async () => {
    const env = testEnv();
    const userId = "engine-crossing-starts";
    const session = await createFixtureSession(env, userId, ALLOWED_EMAIL);
    const app = createApp();
    const [blockResponse, breakResponse] = await Promise.all([
      post(app, env, "/api/blocks/start", session.cookiePair, {
        expectedSpanId: null,
      }),
      post(app, env, "/api/breaks/start", session.cookiePair, {
        expectedSpanId: null,
      }),
    ]);
    expect([blockResponse.status, breakResponse.status].sort()).toEqual([
      200, 409,
    ]);
    const failed = blockResponse.status === 409 ? blockResponse : breakResponse;
    const failedBody = (await failed.json()) as {
      error: {
        code: string;
        view: { span: { kind: string } | null };
      };
    };
    expect(failedBody.error.code).toBe("state_changed");
    const open = await env.DB.prepare(
      "SELECT kind FROM spans WHERE user_id = ?1 AND ended_at IS NULL",
    )
      .bind(userId)
      .all<{ kind: string }>();
    expect(open.results).toHaveLength(1);
    const openKind = open.results[0]?.kind;
    expect(failedBody.error.view.span?.kind).toBe(openKind);
    expect(openKind).toBe(blockResponse.status === 200 ? "block" : "break");
  });

  it("sittingMin starts from the later of the last movement reset and gap reset", async () => {
    const env = testEnv();
    const userId = "engine-sitting-gap";
    await ensureUser(env.DB, userId, null);
    await env.DB.prepare(
      `INSERT INTO connections (user_id, rev, scopes, status, updated_at)
       VALUES (?1, 1, ?2, 'active', ?3)`,
    )
      .bind(
        userId,
        HEALTH_SCOPE_BY_GROUP.activity,
        Date.parse("2026-12-30T08:00:00Z"),
      )
      .run();
    const at = (time: string): number =>
      Math.floor(Date.parse(`2026-12-30T${time}:00Z`) / MS_PER_MINUTE);
    const rows: { minute: number; steps: number }[] = [];
    for (let minute = at("09:10"); minute <= at("09:14"); minute += 1) {
      rows.push({ minute, steps: 40 });
    }
    for (let minute = at("09:15"); minute <= at("09:20"); minute += 1) {
      rows.push({ minute, steps: 0 });
    }
    for (let minute = at("09:41"); minute <= at("10:55"); minute += 1) {
      rows.push({ minute, steps: 0 });
    }
    await env.DB.batch(
      rows.map((row) =>
        env.DB.prepare(
          "INSERT INTO minutes (user_id, minute, steps) VALUES (?1, ?2, ?3)",
        ).bind(userId, row.minute, row.steps),
      ),
    );
    const now = Date.parse("2026-12-30T11:00:00Z");
    await env.DB.prepare(
      "INSERT INTO spans (id, user_id, kind, started_at, target_min) VALUES (?1, ?2, 'block', ?3, 50)",
    )
      .bind("span-sitting-gap", userId, now - 10 * MS_PER_MINUTE)
      .run();
    const { view } = await evaluate(env, userId, now);
    expect(view.signals.sittingMin).toBe(79);
  });

  it("focused minutes count the open block before its last movement reset", async () => {
    const env = testEnv();
    const userId = "engine-focused-open-block";
    await ensureUser(env.DB, userId, null);
    const at = (time: string): number =>
      Math.floor(Date.parse(`2026-12-30T${time}:00Z`) / MS_PER_MINUTE);
    const rows: { minute: number; steps: number }[] = [];
    for (let minute = at("09:00"); minute <= at("10:59"); minute += 1) {
      rows.push({
        minute,
        steps:
          minute >= at("09:55") && minute <= at("09:59") ? 40 : 0,
      });
    }
    await env.DB.batch(
      rows.map((row) =>
        env.DB.prepare(
          "INSERT INTO minutes (user_id, minute, steps) VALUES (?1, ?2, ?3)",
        ).bind(userId, row.minute, row.steps),
      ),
    );
    await env.DB.prepare(
      "INSERT INTO spans (id, user_id, kind, started_at, target_min) VALUES (?1, ?2, 'block', ?3, 50)",
    )
      .bind(
        "span-focused",
        userId,
        at("09:00") * MS_PER_MINUTE,
      )
      .run();
    const { view } = await evaluate(
      env,
      userId,
      Date.parse("2026-12-30T11:00:00Z"),
    );
    expect(
      view.need?.reasons.some(
        (reason) =>
          reason.key === "day_load" &&
          reason.text === "60 min focused in the last 12 h",
      ),
    ).toBe(true);
  });

  it("a stale stop does not end a newer span", async () => {
    const env = testEnv();
    const userId = "engine-stale-stop";
    const session = await createFixtureSession(env, userId, ALLOWED_EMAIL);
    const app = createApp();
    const firstResponse = await post(app, env, "/api/blocks/start", session.cookiePair, {
      expectedSpanId: null,
    });
    expect(firstResponse.status).toBe(200);
    const firstView = (await firstResponse.json()) as {
      span: { id: string };
    };
    const firstId = firstView.span.id;
    const stopFirst = await post(
      app,
      env,
      `/api/spans/${firstId}/stop`,
      session.cookiePair,
    );
    expect(stopFirst.status).toBe(200);
    expect(
      ((await stopFirst.json()) as { span: unknown }).span,
    ).toBeNull();

    const secondResponse = await post(app, env, "/api/blocks/start", session.cookiePair, {
      expectedSpanId: null,
    });
    expect(secondResponse.status).toBe(200);
    const secondView = (await secondResponse.json()) as {
      span: { id: string };
    };
    const secondId = secondView.span.id;
    expect(secondId).not.toBe(firstId);

    const staleStop = await post(
      app,
      env,
      `/api/spans/${firstId}/stop`,
      session.cookiePair,
    );
    expect(staleStop.status).toBe(200);
    const staleView = (await staleStop.json()) as {
      span: { id: string } | null;
    };
    expect(staleView.span?.id).toBe(secondId);
    const open = await env.DB.prepare(
      "SELECT id FROM spans WHERE user_id = ?1 AND ended_at IS NULL",
    )
      .bind(userId)
      .first<{ id: string }>();
    expect(open?.id).toBe(secondId);
  });

  it("seated baseline SQL counts only shift minutes with six quiet minutes and handles shift edges", async () => {
    const env = testEnv();
    const userId = "engine-baseline";
    await ensureUser(env.DB, userId, null);
    const settings = await getSettings(env.DB, userId);
    const now = Date.parse("2026-12-30T20:00:00Z");
    const at = (time: string): number =>
      Math.floor(Date.parse(`2026-12-30T${time}:00Z`) / MS_PER_MINUTE);
    const rows: { minute: number; hr: number | null; steps: number }[] = [];
    const add = (time: string, hr: number | null, steps: number): void => {
      rows.push({ minute: at(time), hr, steps });
    };
    add("08:54", 65, 10);
    for (let minute = at("08:55"); minute <= at("08:59"); minute += 1) {
      rows.push({ minute, hr: 65, steps: 0 });
    }
    for (let minute = at("09:00"); minute <= at("09:10"); minute += 1) {
      rows.push({ minute, hr: 60, steps: 0 });
    }
    add("10:00", 70, 200);
    for (let minute = at("10:01"); minute <= at("10:06"); minute += 1) {
      rows.push({ minute, hr: 70, steps: 0 });
    }
    for (let minute = at("17:54"); minute <= at("18:00"); minute += 1) {
      rows.push({ minute, hr: 80, steps: 0 });
    }
    await env.DB.batch(
      rows.map((row) =>
        env.DB.prepare(
          "INSERT INTO minutes (user_id, minute, hr, steps) VALUES (?1, ?2, ?3, ?4)",
        ).bind(userId, row.minute, row.hr, row.steps),
      ),
    );
    await refreshBaseline(env, userId, now, settings);
    const baseline = await getBaseline(env.DB, userId);
    expect(baseline).toMatchObject({
      seated_hr: 60,
      seated_scale: 3,
      seated_n: 13,
    });
  });
});
