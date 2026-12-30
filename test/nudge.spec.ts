import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, MS_PER_MINUTE } from "../shared/constants";
import type {
  Level,
  NowView,
  Settings,
} from "../shared/types";
import { takeNudgeAction } from "../worker/db/nudges";
import { ensureUser } from "../worker/db/users";
import { createApp } from "../worker/index";
import {
  decideNudge,
  type RecentNudge,
} from "../worker/nudge/policy";
import {
  isAllowedPushEndpoint,
  sendNudgePush,
  type PushPayload,
} from "../worker/nudge/push";
import { runNudge } from "../worker/nudge/run";
import { runCron } from "../worker/run/cron";
import { evaluate } from "../worker/run/evaluate";
import {
  ALLOWED_EMAIL,
  LIVE_ORIGIN,
  createFixtureSession,
  testEnv,
} from "./oauth-fixtures";

const NOW = Date.parse("2026-12-30T11:30:00Z");

function baseNeed(level: Level): NonNullable<NowView["need"]> {
  return {
    p: level === "break" ? 0.7 : level === "fading" ? 0.5 : 0.2,
    level,
    coverage: "partial",
    reasons: [{ key: "load", text: "80 min on task, your target today is 50", impact: 2 }],
    missing: ["sitting"],
    breakMin: 10,
  };
}

function baseEpisode(overrides: Partial<NonNullable<NowView["episode"]>> = {}): NonNullable<NowView["episode"]> {
  return {
    key: "b:ep1:0",
    kind: "block",
    startedAt: NOW - 80 * MS_PER_MINUTE,
    elapsedMin: 80,
    asOf: NOW,
    ticking: true,
    targetMin: 50,
    ...overrides,
  };
}

function policyView(input: {
  state?: NowView["state"];
  level?: Level;
  episode?: NowView["episode"];
} = {}): NowView {
  const episode = input.episode === undefined ? baseEpisode() : input.episode;
  return {
    now: NOW,
    state: input.state ?? "working",
    nextTargetMin: 50,
    span:
      input.state === "idle"
        ? null
        : {
            id: "ep1",
            kind: "block",
            startedAt: NOW - 80 * MS_PER_MINUTE,
            targetMin: 50,
          },
    episode,
    need: baseNeed(input.level ?? "break"),
    readiness: null,
    signals: {
      hr: { value: null, at: null, state: "empty" },
      hrAboveNormal: null,
      steps: { value: null, at: null, state: "empty" },
      sittingMin: null,
      rmssd: { value: null, at: null, state: "empty" },
      respiration: { value: null, at: null, state: "empty" },
      live: false,
    },
    nudge: null,
    pausedUntil: null,
    sync: {
      status: "ok",
      lastAttemptAt: NOW,
      lastSuccessAt: NOW,
      hrThroughAt: null,
      stepsThroughAt: null,
      importProgress: null,
      nights: 0,
      device: null,
      message: null,
    },
  };
}

interface PolicyCase {
  name: string;
  state?: NowView["state"];
  level?: Level;
  episode?: NowView["episode"];
  episodeKey?: string | null;
  settings?: Partial<Settings>;
  recentNudges?: RecentNudge[];
  expected:
    | { send: true }
    | { send: false; reason: string };
}

describe("nudge policy", () => {
  const cases: PolicyCase[] = [
    {
      name: "allows a break nudge when every rule holds",
      expected: { send: true },
    },
    {
      name: "allows an auto episode while state is idle",
      state: "idle",
      episode: baseEpisode({
        key: "a:1000",
        kind: "auto",
        ticking: false,
        elapsedMin: 30,
      }),
      expected: { send: true },
    },
    {
      name: "blocks when nudges are disabled",
      settings: { nudgesEnabled: false },
      expected: { send: false, reason: "nudges_disabled" },
    },
    {
      name: "blocks while paused",
      settings: { pausedUntil: NOW + 60_000 },
      expected: { send: false, reason: "paused" },
    },
    {
      name: "blocks below break level",
      level: "fading",
      expected: { send: false, reason: "level_not_break" },
    },
    {
      name: "blocks without a current episode",
      episode: null,
      episodeKey: null,
      expected: { send: false, reason: "no_episode" },
    },
    {
      name: "blocks at the daily cap",
      settings: { maxNudgesPerDay: 2 },
      recentNudges: [
        { id: "n1", at: NOW - 21 * MS_PER_MINUTE, episodeKey: "b:other:0", status: "taken", actedAt: NOW - 21 * MS_PER_MINUTE },
        { id: "n2", at: NOW - 22 * MS_PER_MINUTE, episodeKey: "b:other2:0", status: "taken", actedAt: NOW - 22 * MS_PER_MINUTE },
      ],
      expected: { send: false, reason: "daily_cap" },
    },
    {
      name: "blocks at the per-episode cap",
      recentNudges: [
        { id: "n1", at: NOW - 21 * MS_PER_MINUTE, episodeKey: "b:ep1:0", status: "taken", actedAt: NOW - 21 * MS_PER_MINUTE },
        { id: "n2", at: NOW - 22 * MS_PER_MINUTE, episodeKey: "b:ep1:0", status: "dismissed", actedAt: NOW - 22 * MS_PER_MINUTE },
      ],
      expected: { send: false, reason: "episode_cap" },
    },
    {
      name: "blocks within 20 minutes of the last nudge",
      recentNudges: [
        { id: "n1", at: NOW - 10 * MS_PER_MINUTE, episodeKey: "b:other:0", status: "taken", actedAt: NOW - 10 * MS_PER_MINUTE },
      ],
      expected: { send: false, reason: "too_soon" },
    },
    {
      name: "blocks a snoozed nudge until 10 minutes after acting",
      recentNudges: [
        { id: "n1", at: NOW - 15 * MS_PER_MINUTE, episodeKey: "b:other:0", status: "snoozed", actedAt: NOW - 5 * MS_PER_MINUTE },
      ],
      expected: { send: false, reason: "too_soon" },
    },
    {
      name: "allows again 10 minutes after a snooze replaces the 20-minute rule",
      recentNudges: [
        { id: "n1", at: NOW - 15 * MS_PER_MINUTE, episodeKey: "b:other:0", status: "snoozed", actedAt: NOW - 10 * MS_PER_MINUTE },
      ],
      expected: { send: true },
    },
    {
      name: "blocks after a flow answer for this episode in the last 25 minutes",
      recentNudges: [
        { id: "n1", at: NOW - 22 * MS_PER_MINUTE, episodeKey: "b:ep1:0", status: "flow", actedAt: NOW - 22 * MS_PER_MINUTE },
      ],
      expected: { send: false, reason: "recent_flow" },
    },
  ];

  it.each(cases)("$name", (testCase) => {
    const view = policyView({
      state: testCase.state,
      level: testCase.level,
      episode: testCase.episode,
    });
    const episodeKey =
      testCase.episodeKey !== undefined
        ? testCase.episodeKey
        : view.episode?.key ?? null;
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      ...testCase.settings,
    };
    const decision = decideNudge({
      view,
      episodeKey,
      recentNudges: testCase.recentNudges ?? [],
      settings,
      now: NOW,
    });
    expect(decision).toEqual(testCase.expected);
  });
});

describe("nudge delivery", () => {
  it("a block with a broken connection and no open page still gets its nudge from cron", async () => {
    const env = testEnv();
    const userId = "nudge-cron-broken";
    await ensureUser(env.DB, userId, null);
    await env.DB.prepare(
      `INSERT INTO connections (user_id, rev, scopes, status, updated_at)
       VALUES (?1, 1, '', 'needs_reauth', ?2)`,
    )
      .bind(userId, NOW)
      .run();
    const spanId = "span-cron-broken";
    await env.DB.prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min)
       VALUES (?1, ?2, 'block', ?3, 50)`,
    )
      .bind(spanId, userId, NOW - 80 * MS_PER_MINUTE)
      .run();

    await runCron(env, NOW);

    const rows = await env.DB.prepare(
      `SELECT id, status, episode_key, planned_min
       FROM nudges WHERE user_id = ?1`,
    )
      .bind(userId)
      .all<{
        id: string;
        status: string;
        episode_key: string;
        planned_min: number;
      }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.status).toBe("pending");
    expect(rows.results[0]?.episode_key).toBe(`b:${spanId}:0`);
    expect(rows.results[0]?.planned_min).toBe(10);
    const { view } = await evaluate(env, userId, NOW);
    expect(view.nudge?.id).toBe(rows.results[0]?.id);
  });

  it("a walk that arrives after the nudge expires it, and an old taken does not end a newer block", async () => {
    const env = testEnv();
    const userId = "nudge-walk-old-taken";
    const session = await createFixtureSession(env, userId, ALLOWED_EMAIL);
    const app = createApp();
    const now = Date.now();
    const oldBlockId = "span-old-block";
    await env.DB.prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min)
       VALUES (?1, ?2, 'block', ?3, 50)`,
    )
      .bind(oldBlockId, userId, now - 80 * MS_PER_MINUTE)
      .run();
    await env.DB.prepare(
      `INSERT INTO nudges
        (id, user_id, at, episode_key, planned_min, status)
       VALUES (?1, ?2, ?3, ?4, 10, 'pending')`,
    )
      .bind("nudge-walk", userId, now, `b:${oldBlockId}:0`)
      .run();

    const resetMinute = Math.floor(now / MS_PER_MINUTE) - 10;
    for (let offset = 0; offset < 5; offset += 1) {
      await env.DB.prepare(
        "INSERT INTO minutes (user_id, minute, steps) VALUES (?1, ?2, 40)",
      )
        .bind(userId, resetMinute + offset)
        .run();
    }

    const afterWalk = await evaluate(env, userId, now);
    expect(afterWalk.view.nudge).toBeNull();
    expect(afterWalk.episodeKey).not.toBe(`b:${oldBlockId}:0`);

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE spans SET ended_at = ?2, end_reason = 'done' WHERE id = ?1",
      ).bind(oldBlockId, now),
      env.DB.prepare(
        `INSERT INTO spans (id, user_id, kind, started_at, target_min)
         VALUES (?1, ?2, 'block', ?3, 50)`,
      ).bind("span-newer-block", userId, now),
    ]);

    const response = await app.fetch(
      new Request(`${LIVE_ORIGIN}/api/nudges/nudge-walk/action`, {
        method: "POST",
        headers: {
          Cookie: session.cookiePair,
          Origin: LIVE_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "taken" }),
      }),
      env,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: { code: string; view: NowView };
    };
    expect(body.error.code).toBe("nudge_expired");
    expect(body.error.view.nudge).toBeNull();
    const newer = await env.DB.prepare(
      "SELECT ended_at FROM spans WHERE id = ?1",
    )
      .bind("span-newer-block")
      .first<{ ended_at: number | null }>();
    expect(newer?.ended_at).toBeNull();
    const breaks = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM spans WHERE user_id = ?1 AND kind = 'break'",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(breaks?.n).toBe(0);
  });

  it("takeNudgeAction refuses when a newer block is open", async () => {
    const env = testEnv();
    const userId = "nudge-taken-state-changed";
    await ensureUser(env.DB, userId, null);
    await env.DB.prepare(
      `INSERT INTO spans
        (id, user_id, kind, started_at, ended_at, end_reason, target_min)
       VALUES (?1, ?2, 'block', ?3, ?4, 'done', 50)`,
    )
      .bind(
        "span-old-state",
        userId,
        NOW - 100 * MS_PER_MINUTE,
        NOW - 10 * MS_PER_MINUTE,
      )
      .run();
    await env.DB.prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min)
       VALUES (?1, ?2, 'block', ?3, 50)`,
    )
      .bind("span-newer-state", userId, NOW - 5 * MS_PER_MINUTE)
      .run();
    await env.DB.prepare(
      `INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status)
       VALUES (?1, ?2, ?3, ?4, 10, 'pending')`,
    )
      .bind("nudge-state", userId, NOW, "b:span-old-state:0")
      .run();

    const changed = await takeNudgeAction(env.DB, {
      id: "nudge-state",
      userId,
      episodeKey: "b:span-old-state:0",
      now: NOW,
      plannedMin: 10,
      breakId: "break-state",
    });
    expect(changed).toBe(false);
    const nudge = await env.DB.prepare(
      "SELECT status, acted_at FROM nudges WHERE id = ?1",
    )
      .bind("nudge-state")
      .first<{ status: string; acted_at: number | null }>();
    expect(nudge?.status).toBe("pending");
    expect(nudge?.acted_at).toBeNull();
    const newer = await env.DB.prepare(
      "SELECT ended_at FROM spans WHERE id = ?1",
    )
      .bind("span-newer-state")
      .first<{ ended_at: number | null }>();
    expect(newer?.ended_at).toBeNull();
    const breaks = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM spans WHERE user_id = ?1 AND kind = 'break'",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(breaks?.n).toBe(0);
  });

  it("two runs at the same moment create one nudge", async () => {
    const env = testEnv();
    const userId = "nudge-two-runs";
    await ensureUser(env.DB, userId, null);
    const spanId = "span-two-runs";
    await env.DB.prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min)
       VALUES (?1, ?2, 'block', ?3, 50)`,
    )
      .bind(spanId, userId, NOW - 80 * MS_PER_MINUTE)
      .run();
    const evaluated = await evaluate(env, userId, NOW);
    expect(evaluated.view.need?.level).toBe("break");
    const views = await Promise.all([
      runNudge(env, userId, evaluated),
      runNudge(env, userId, evaluated),
    ]);
    const rows = await env.DB.prepare(
      "SELECT id FROM nudges WHERE user_id = ?1",
    )
      .bind(userId)
      .all<{ id: string }>();
    expect(rows.results).toHaveLength(1);
    expect(
      views.some((view) => view.nudge?.id === rows.results[0]?.id),
    ).toBe(true);
  });

  it("taken ends the block and starts a break of the planned length; flow writes a check-in with focus 5; answering twice changes nothing", async () => {
    const env = testEnv();
    const app = createApp();
    const now = Date.now();

    async function postAction(
      cookie: string,
      id: string,
      action: string,
    ): Promise<Response> {
      return await app.fetch(
        new Request(`${LIVE_ORIGIN}/api/nudges/${id}/action`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: LIVE_ORIGIN,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ action }),
        }),
        env,
      );
    }

    const takenUser = "nudge-taken-user";
    const takenSession = await createFixtureSession(
      env,
      takenUser,
      ALLOWED_EMAIL,
    );
    await env.DB.prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min)
       VALUES (?1, ?2, 'block', ?3, 50)`,
    )
      .bind("span-taken", takenUser, now - 80 * MS_PER_MINUTE)
      .run();
    await env.DB.prepare(
      `INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status)
       VALUES (?1, ?2, ?3, ?4, 15, 'pending')`,
    )
      .bind("nudge-taken", takenUser, now, "b:span-taken:0")
      .run();

    const takenResponse = await postAction(
      takenSession.cookiePair,
      "nudge-taken",
      "taken",
    );
    expect(takenResponse.status).toBe(200);
    const takenView = (await takenResponse.json()) as NowView;
    expect(takenView.state).toBe("on_break");
    expect(takenView.span?.kind).toBe("break");
    expect(takenView.span?.targetMin).toBe(15);
    const oldBlock = await env.DB.prepare(
      "SELECT ended_at, end_reason FROM spans WHERE id = ?1",
    )
      .bind("span-taken")
      .first<{ ended_at: number | null; end_reason: string | null }>();
    expect(oldBlock?.ended_at).not.toBeNull();
    expect(oldBlock?.end_reason).toBe("break");
    const firstBreak = await env.DB.prepare(
      `SELECT id, started_at, target_min FROM spans
       WHERE user_id = ?1 AND kind = 'break' AND ended_at IS NULL`,
    )
      .bind(takenUser)
      .first<{ id: string; started_at: number; target_min: number }>();
    expect(firstBreak?.target_min).toBe(15);
    const firstActed = await env.DB.prepare(
      "SELECT acted_at FROM nudges WHERE id = ?1",
    )
      .bind("nudge-taken")
      .first<{ acted_at: number | null }>();

    await new Promise((resolve) => setTimeout(resolve, 5));
    const takenRepeat = await postAction(
      takenSession.cookiePair,
      "nudge-taken",
      "taken",
    );
    expect(takenRepeat.status).toBe(200);
    const spansAfter = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM spans WHERE user_id = ?1",
    )
      .bind(takenUser)
      .first<{ n: number }>();
    expect(spansAfter?.n).toBe(2);
    const repeatBreak = await env.DB.prepare(
      `SELECT id, started_at FROM spans
       WHERE user_id = ?1 AND kind = 'break'`,
    )
      .bind(takenUser)
      .first<{ id: string; started_at: number }>();
    expect(repeatBreak?.id).toBe(firstBreak?.id);
    expect(repeatBreak?.started_at).toBe(firstBreak?.started_at);
    const repeatActed = await env.DB.prepare(
      "SELECT acted_at FROM nudges WHERE id = ?1",
    )
      .bind("nudge-taken")
      .first<{ acted_at: number | null }>();
    expect(repeatActed?.acted_at).toBe(firstActed?.acted_at);

    const flowUser = "nudge-flow-user";
    const flowSession = await createFixtureSession(
      env,
      flowUser,
      ALLOWED_EMAIL,
    );
    await env.DB.prepare(
      `INSERT INTO spans (id, user_id, kind, started_at, target_min)
       VALUES (?1, ?2, 'block', ?3, 50)`,
    )
      .bind("span-flow", flowUser, now - 80 * MS_PER_MINUTE)
      .run();
    await env.DB.prepare(
      `INSERT INTO nudges (id, user_id, at, episode_key, planned_min, status)
       VALUES (?1, ?2, ?3, ?4, 10, 'pending')`,
    )
      .bind("nudge-flow", flowUser, now, "b:span-flow:0")
      .run();

    const flowResponse = await postAction(
      flowSession.cookiePair,
      "nudge-flow",
      "flow",
    );
    expect(flowResponse.status).toBe(200);
    const flowView = (await flowResponse.json()) as NowView;
    expect(flowView.state).toBe("working");
    const checkins = await env.DB.prepare(
      `SELECT id, focus, source, span_id FROM checkins
       WHERE user_id = ?1`,
    )
      .bind(flowUser)
      .all<{
        id: string;
        focus: number;
        source: string;
        span_id: string | null;
      }>();
    expect(checkins.results).toHaveLength(1);
    expect(checkins.results[0]?.focus).toBe(5);
    expect(checkins.results[0]?.source).toBe("nudge");
    expect(checkins.results[0]?.span_id).toBe("span-flow");
    const flowActed = await env.DB.prepare(
      "SELECT acted_at, status FROM nudges WHERE id = ?1",
    )
      .bind("nudge-flow")
      .first<{ acted_at: number | null; status: string }>();
    expect(flowActed?.status).toBe("flow");

    await new Promise((resolve) => setTimeout(resolve, 5));
    const flowRepeat = await postAction(
      flowSession.cookiePair,
      "nudge-flow",
      "flow",
    );
    expect(flowRepeat.status).toBe(200);
    const checkinCount = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM checkins WHERE user_id = ?1",
    )
      .bind(flowUser)
      .first<{ n: number }>();
    expect(checkinCount?.n).toBe(1);
    const repeatFlowActed = await env.DB.prepare(
      "SELECT acted_at FROM nudges WHERE id = ?1",
    )
      .bind("nudge-flow")
      .first<{ acted_at: number | null }>();
    expect(repeatFlowActed?.acted_at).toBe(flowActed?.acted_at);
    const flowBlock = await env.DB.prepare(
      "SELECT ended_at FROM spans WHERE id = ?1",
    )
      .bind("span-flow")
      .first<{ ended_at: number | null }>();
    expect(flowBlock?.ended_at).toBeNull();
  });

  it("410 deletes the subscription and the payload contains only the id and fixed text", async () => {
    const vapid = await generateVapid();
    const receiver = await generateSubscriptionKeys();
    const env = testEnv({
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_JWK: vapid.privateJwk,
      PUSH_CONTACT: "https://fitnesse.test/contact",
    });
    const userId = "nudge-push-410";
    await ensureUser(env.DB, userId, null);
    await env.DB.prepare(
      `INSERT INTO push_subscriptions
        (id, user_id, endpoint, p256dh, auth, label, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'Test device', ?6)`,
    )
      .bind(
        "sub-410",
        userId,
        "https://fcm.googleapis.com/fcm/send/fixture",
        receiver.p256dh,
        receiver.auth,
        NOW,
      )
      .run();

    const calls: { endpoint: string; init?: RequestInit }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({
        endpoint:
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        init,
      });
      return new Response(null, { status: 410 });
    };

    const nudgeId = "nudge-payload-fixture";
    await sendNudgePush(env, userId, nudgeId, fakeFetch, NOW);

    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(remaining?.n).toBe(0);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.endpoint).toBe(
      "https://fcm.googleapis.com/fcm/send/fixture",
    );
    expect(call.init?.method).toBe("POST");
    expect(call.init?.redirect).toBe("manual");
    expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(call.init?.headers);
    expect(headers.get("TTL")).toBe("600");
    expect(headers.get("Urgency")).toBe("high");
    expect(headers.get("Topic")).toBe("break");
    const plain = await decryptPushPayload(
      call.init?.body as ArrayBuffer,
      headers,
      receiver.privateKey,
      receiver.publicRaw,
      receiver.authBytes,
    );
    const payload = JSON.parse(plain) as PushPayload;
    expect(payload).toEqual({
      id: nudgeId,
      title: "Ready for a short break?",
      body: "Finish your thought first. Open Fitnesse to see why.",
    });
    expect(Object.keys(payload).sort()).toEqual(["body", "id", "title"]);
  });

  it("accepts the Chromium push host only under /fcm/send/ and refuses invalid endpoints", async () => {
    const env = testEnv();
    const userId = "nudge-push-endpoint-cases";
    const session = await createFixtureSession(env, userId, ALLOWED_EMAIL);
    const app = createApp();
    expect(
      isAllowedPushEndpoint("https://jmt17.google.com/fcm/send/fixture"),
    ).toBe(true);
    expect(
      isAllowedPushEndpoint("https://jmt17.google.com/other/fcm/send/fixture"),
    ).toBe(false);
    expect(isAllowedPushEndpoint("https://jmt17.google.com/fcm/send")).toBe(
      false,
    );

    async function subscribe(endpoint: string): Promise<Response> {
      return await app.fetch(
        new Request(`${LIVE_ORIGIN}/api/push/subscribe`, {
          method: "POST",
          headers: {
            Cookie: session.cookiePair,
            Origin: LIVE_ORIGIN,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            endpoint,
            keys: {
              p256dh: "fixture-p256dh-secret",
              auth: "fixture-auth-secret",
            },
            label: "Phone",
          }),
        }),
        env,
      );
    }

    const allowedEndpoint = "https://jmt17.google.com/fcm/send/fixture";
    const allowed = await subscribe(allowedEndpoint);
    expect(allowed.status).toBe(200);
    const allowedBody = (await allowed.json()) as { id?: string };
    expect(Object.keys(allowedBody)).toEqual(["id"]);
    expect(typeof allowedBody.id).toBe("string");

    const endpoints = [
      "https://fcm.googleapis.com.example.com/send/1",
      "https://fcm.googleapis.com:8443/send/1",
      "https://jmt17.google.com/other/fixture",
    ];
    for (const endpoint of endpoints) {
      const response = await subscribe(endpoint);
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(text).not.toContain(endpoint);
      expect(text).not.toContain("fixture-p256dh-secret");
      expect(text).not.toContain("fixture-auth-secret");
    }
    const rows = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?1",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });
});

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.padEnd(
    value.length + ((4 - (value.length % 4 || 4)) % 4),
    "=",
  );
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function generateVapid(): Promise<{
  publicKey: string;
  privateJwk: string;
}> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const x = fromBase64Url(jwk.x as string);
  const y = fromBase64Url(jwk.y as string);
  const raw = new Uint8Array(new ArrayBuffer(65));
  raw[0] = 4;
  raw.set(x, 1);
  raw.set(y, 33);
  return {
    publicKey: toBase64Url(raw),
    privateJwk: JSON.stringify({ ...jwk, alg: "ES256" }),
  };
}

async function generateSubscriptionKeys(): Promise<{
  privateKey: CryptoKey;
  p256dh: string;
  auth: string;
  authBytes: Uint8Array<ArrayBuffer>;
  publicRaw: Uint8Array<ArrayBuffer>;
}> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const publicRaw = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  ) as Uint8Array<ArrayBuffer>;
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    p256dh: toBase64Url(publicRaw),
    auth: toBase64Url(authBytes),
    authBytes,
    publicRaw,
  };
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

async function decryptPushPayload(
  body: ArrayBuffer,
  headers: Headers,
  receiverPrivateKey: CryptoKey,
  receiverPublicRaw: Uint8Array<ArrayBuffer>,
  authBytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const encryption = headers.get("Encryption") ?? "";
  const saltMatch = /salt=([^;]+)/.exec(encryption);
  const cryptoKeyHeader = headers.get("Crypto-Key") ?? "";
  const dhMatch = /(?:^|;\s*)dh=([^;,]+)/.exec(cryptoKeyHeader);
  if (!saltMatch || !dhMatch) throw new Error("Missing push encryption headers");
  const salt = fromBase64Url(saltMatch[1]!);
  const dh = fromBase64Url(dhMatch[1]!);
  const ephemeralPublic = await crypto.subtle.importKey(
    "raw",
    dh,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: ephemeralPublic },
    receiverPrivateKey,
    256,
  );
  const sharedKey = await crypto.subtle.importKey(
    "raw",
    sharedBits,
    { name: "HKDF" },
    false,
    ["deriveBits"],
  );
  const encoder = new TextEncoder();
  const pseudoBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: authBytes,
      info: encoder.encode("Content-Encoding: auth\0"),
    },
    sharedKey,
    256,
  );
  const pseudoKey = await crypto.subtle.importKey(
    "raw",
    pseudoBits,
    "HKDF",
    false,
    ["deriveBits"],
  );
  const context = concatBytes([
    encoder.encode("P-256\0"),
    new Uint8Array([0, receiverPublicRaw.length]),
    receiverPublicRaw,
    new Uint8Array([0, dh.length]),
    dh,
  ]);
  const nonceBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: concatBytes([
        encoder.encode("Content-Encoding: nonce\0"),
        context,
      ]),
    },
    pseudoKey,
    96,
  );
  const cekBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: concatBytes([
        encoder.encode("Content-Encoding: aesgcm\0"),
        context,
      ]),
    },
    pseudoKey,
    128,
  );
  const cek = await crypto.subtle.importKey(
    "raw",
    cekBits,
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(nonceBits) },
      cek,
      body,
    ),
  );
  const paddingLength = new DataView(
    plain.buffer,
    plain.byteOffset,
    plain.byteLength,
  ).getUint16(0);
  return new TextDecoder().decode(plain.slice(2 + paddingLength));
}
