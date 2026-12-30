import { Hono } from "hono";
import {
  PUSH_MAX_DEVICES,
  PUSH_TEST_COOLDOWN_MS,
} from "../../shared/constants";
import { pushSubscribeSchema } from "../../shared/schemas";
import { errorResponse, type AppEnv } from "../context";
import {
  deletePushSubscription,
  findPushSubscriptionOwner,
  getPushSubscriptionById,
  insertPushSubscriptionIfRoom,
  listPushDevices,
  updatePushSubscription,
} from "../db/push";
import {
  buildPushPayload,
  isAllowedPushEndpoint,
  pushSendConfigured,
  sendPushToSubscription,
} from "../nudge/push";
import { parseJsonBody, rejectInvalidEmptyBody } from "./helpers";

const lastTestAt = new Map<string, number>();

function cleanLabel(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 80) : "Device";
}

export const pushRoutes = new Hono<AppEnv>();

pushRoutes.get("/api/push", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const devices = await listPushDevices(c.env.DB, user.id);
  return c.json({
    publicKey: c.env.VAPID_PUBLIC_KEY?.trim() || null,
    devices: devices.map((device) => ({
      id: device.id,
      label: device.label ?? "",
      createdAt: device.created_at,
      lastOkAt: device.last_ok_at,
    })),
  });
});

pushRoutes.post("/api/push/subscribe", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const parsed = await parseJsonBody(c, pushSubscribeSchema);
  if (!parsed.ok) return parsed.response;
  const { endpoint, keys, label } = parsed.data;
  if (!isAllowedPushEndpoint(endpoint)) {
    return errorResponse(400, "invalid_endpoint", "Invalid push endpoint");
  }
  const clean = cleanLabel(label);
  const existing = await findPushSubscriptionOwner(c.env.DB, endpoint);
  if (existing) {
    if (existing.userId !== user.id) {
      return errorResponse(
        409,
        "endpoint_in_use",
        "This push subscription is already in use",
      );
    }
    await updatePushSubscription(c.env.DB, {
      id: existing.id,
      userId: user.id,
      p256dh: keys.p256dh,
      auth: keys.auth,
      label: clean,
    });
    return c.json({ id: existing.id });
  }

  const id = crypto.randomUUID();
  let inserted = false;
  try {
    inserted = await insertPushSubscriptionIfRoom(c.env.DB, {
      id,
      userId: user.id,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      label: clean,
      maxDevices: PUSH_MAX_DEVICES,
      now: Date.now(),
    });
  } catch {
    inserted = false;
  }
  if (inserted) {
    return c.json({ id });
  }

  const raced = await findPushSubscriptionOwner(c.env.DB, endpoint);
  if (raced) {
    if (raced.userId !== user.id) {
      return errorResponse(
        409,
        "endpoint_in_use",
        "This push subscription is already in use",
      );
    }
    await updatePushSubscription(c.env.DB, {
      id: raced.id,
      userId: user.id,
      p256dh: keys.p256dh,
      auth: keys.auth,
      label: clean,
    });
    return c.json({ id: raced.id });
  }
  return errorResponse(
    409,
    "device_limit",
    `At most ${PUSH_MAX_DEVICES} devices can receive nudges`,
  );
});

pushRoutes.delete("/api/push/:id", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const deleted = await deletePushSubscription(
    c.env.DB,
    user.id,
    c.req.param("id"),
  );
  if (!deleted) {
    return errorResponse(404, "not_found", "Device not found");
  }
  return c.json({ ok: true });
});

pushRoutes.post("/api/push/:id/test", async (c) => {
  const user = c.get("user");
  if (!user) {
    return errorResponse(401, "unauthenticated", "Authentication required");
  }
  const invalid = await rejectInvalidEmptyBody(c);
  if (invalid) return invalid;
  const id = c.req.param("id");
  const subscription = await getPushSubscriptionById(c.env.DB, user.id, id);
  if (!subscription) {
    return errorResponse(404, "not_found", "Device not found");
  }
  if (!pushSendConfigured(c.env)) {
    return errorResponse(
      503,
      "push_not_configured",
      "Push notifications aren't set up",
    );
  }
  const now = Date.now();
  const key = `${user.id}:${id}`;
  const previous = lastTestAt.get(key);
  if (previous !== undefined && now - previous < PUSH_TEST_COOLDOWN_MS) {
    return errorResponse(
      429,
      "rate_limited",
      "A test was sent recently. Try again in a moment.",
    );
  }
  lastTestAt.set(key, now);
  const result = await sendPushToSubscription(
    c.env,
    subscription,
    buildPushPayload("test"),
    (input, init) => fetch(input, init),
    now,
  );
  if (!result.ok) {
    return errorResponse(
      502,
      "push_failed",
      "The test notification could not be delivered",
    );
  }
  return c.json({ ok: true });
});
