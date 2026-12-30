import { buildPushHTTPRequest } from "@pushforge/builder";
import {
  PUSH_BODY,
  PUSH_MAX_DEVICES,
  PUSH_TIMEOUT_MS,
  PUSH_TITLE,
  PUSH_TOPIC,
  PUSH_TTL_SECONDS,
  PUSH_URGENCY,
} from "../../shared/constants";
import {
  deletePushSubscription,
  getPushSubscriptionById,
  listPushSubscriptionsForUser,
  markPushSubscriptionOk,
  type PushSubscriptionRow,
} from "../db/push";
import type { Env } from "../env";

const EXACT_PUSH_HOSTS = new Set(["fcm.googleapis.com"]);
const PUSH_HOST_SUFFIXES = [
  ".push.apple.com",
  ".push.services.mozilla.com",
  ".notify.windows.com",
] as const;

export type PushPayload = {
  id: string;
  title: string;
  body: string;
};

export function buildPushPayload(id: string): PushPayload {
  return { id, title: PUSH_TITLE, body: PUSH_BODY };
}

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "") return false;
  if (url.hash !== "" || endpoint.includes("#")) return false;
  const authorityMatch = /^https:\/\/([^/?#]*)/i.exec(endpoint);
  if (!authorityMatch) return false;
  const authority = authorityMatch[1] ?? "";
  if (authority.includes("@") || authority.includes(":")) return false;
  const host = url.hostname.toLowerCase();
  if (EXACT_PUSH_HOSTS.has(host)) return true;
  if (host === "jmt17.google.com") {
    return url.pathname.startsWith("/fcm/send/");
  }
  return PUSH_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
}

export function pushSendConfigured(
  env: Pick<Env, "VAPID_PRIVATE_JWK" | "PUSH_CONTACT">,
): boolean {
  return Boolean(
    env.VAPID_PRIVATE_JWK?.trim() && env.PUSH_CONTACT?.trim(),
  );
}

export type PushDeliveryReason =
  | "ok"
  | "removed"
  | "http"
  | "network"
  | "build"
  | "unconfigured"
  | "missing";

export interface PushDeliveryResult {
  ok: boolean;
  status: number | null;
  removed: boolean;
  reason: PushDeliveryReason;
}

export interface PushSendSummary {
  attempted: number;
  sent: number;
  removed: number;
  failed: number;
  skipped: "unconfigured" | null;
}

type PushEnv = Pick<
  Env,
  "DB" | "VAPID_PRIVATE_JWK" | "PUSH_CONTACT"
>;

export async function sendPushToSubscription(
  env: PushEnv,
  subscription: Pick<
    PushSubscriptionRow,
    "id" | "user_id" | "endpoint" | "p256dh" | "auth"
  >,
  payload: PushPayload,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  now: number = Date.now(),
): Promise<PushDeliveryResult> {
  if (!pushSendConfigured(env)) {
    return {
      ok: false,
      status: null,
      removed: false,
      reason: "unconfigured",
    };
  }

  let request: Awaited<ReturnType<typeof buildPushHTTPRequest>>;
  try {
    request = await buildPushHTTPRequest({
      privateJWK: env.VAPID_PRIVATE_JWK as string,
      message: {
        payload,
        adminContact: env.PUSH_CONTACT as string,
        options: {
          ttl: PUSH_TTL_SECONDS,
          urgency: PUSH_URGENCY,
          topic: PUSH_TOPIC,
        },
      },
      subscription: {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        },
      },
    });
  } catch {
    console.warn("[push] build failed");
    return { ok: false, status: null, removed: false, reason: "build" };
  }

  try {
    const response = await fetchImpl(request.endpoint, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "manual",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (response.ok) {
      try {
        await markPushSubscriptionOk(
          env.DB,
          subscription.user_id,
          subscription.id,
          now,
        );
      } catch {
        // Delivery succeeded even if the timestamp update failed.
      }
      return {
        ok: true,
        status: response.status,
        removed: false,
        reason: "ok",
      };
    }
    if (response.status === 404 || response.status === 410) {
      try {
        await deletePushSubscription(
          env.DB,
          subscription.user_id,
          subscription.id,
        );
      } catch {
        // The subscription will be tried again on a later nudge.
      }
      return {
        ok: false,
        status: response.status,
        removed: true,
        reason: "removed",
      };
    }
    console.warn("[push] delivery status", response.status);
    return {
      ok: false,
      status: response.status,
      removed: false,
      reason: "http",
    };
  } catch {
    console.warn("[push] delivery failed");
    return { ok: false, status: null, removed: false, reason: "network" };
  }
}

export async function sendNudgePush(
  env: PushEnv,
  userId: string,
  nudgeId: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  now: number = Date.now(),
): Promise<PushSendSummary> {
  if (!pushSendConfigured(env)) {
    return {
      attempted: 0,
      sent: 0,
      removed: 0,
      failed: 0,
      skipped: "unconfigured",
    };
  }
  const subscriptions = await listPushSubscriptionsForUser(
    env.DB,
    userId,
    PUSH_MAX_DEVICES,
  );
  const payload = buildPushPayload(nudgeId);
  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (const subscription of subscriptions) {
    try {
      const result = await sendPushToSubscription(
        env,
        subscription,
        payload,
        fetchImpl,
        now,
      );
      if (result.ok) sent += 1;
      else if (result.removed) removed += 1;
      else failed += 1;
    } catch {
      failed += 1;
      console.warn("[push] delivery error");
    }
  }
  return {
    attempted: subscriptions.length,
    sent,
    removed,
    failed,
    skipped: null,
  };
}

export async function sendTestPush(
  env: PushEnv,
  userId: string,
  subscriptionId: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  now: number = Date.now(),
): Promise<PushDeliveryResult> {
  if (!pushSendConfigured(env)) {
    return {
      ok: false,
      status: null,
      removed: false,
      reason: "unconfigured",
    };
  }
  const subscription = await getPushSubscriptionById(
    env.DB,
    userId,
    subscriptionId,
  );
  if (!subscription) {
    return { ok: false, status: null, removed: false, reason: "missing" };
  }
  return sendPushToSubscription(
    env,
    subscription,
    buildPushPayload("test"),
    fetchImpl,
    now,
  );
}
