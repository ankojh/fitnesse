import type {
  ApiError as ApiErrorPayload,
  DayView,
  LiveMinute,
  Me,
  NowView,
  PatternsView,
  PushState,
  Settings,
  SyncSummary,
} from "../../shared/types";

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly view?: ApiErrorPayload["view"];

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message);
    this.name = "ApiError";
    this.code = payload.code;
    this.status = status;
    this.view = payload.view;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    let payload: ApiErrorPayload = {
      code: "request_failed",
      message: `Request failed (${response.status})`,
    };
    try {
      const body = (await response.json()) as {
        error?: Partial<ApiErrorPayload>;
      };
      if (body.error?.code && body.error.message) {
        payload = {
          code: body.error.code,
          message: body.error.message,
          ...(body.error.view ? { view: body.error.view } : {}),
        };
      }
    } catch {
      // Keep the fallback payload.
    }
    if (response.status === 401) {
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, payload);
  }
  return (await response.json()) as T;
}

const jsonPost = (body: unknown = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  getMe: () => request<Me>("/api/me"),
  patchSettings: (patch: Partial<Settings>) =>
    request<Settings>("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  logout: () => request<{ ok: true }>("/api/auth/logout", jsonPost()),
  disconnect: () =>
    request<Me>("/api/connect/disconnect", jsonPost()),
  getSync: () => request<SyncSummary>("/api/sync"),
  syncNow: () => request<SyncSummary>("/api/sync", jsonPost()),
  repairSync: () => request<SyncSummary>("/api/sync/repair", jsonPost()),
  demoTick: () => request<NowView>("/api/demo/tick", jsonPost()),
  getNow: () => request<NowView>("/api/now"),
  getDay: (date: string) =>
    request<DayView>(`/api/day?date=${encodeURIComponent(date)}`),
  startBlock: (targetMin: number | undefined, expectedSpanId: string | null) =>
    request<NowView>(
      "/api/blocks/start",
      jsonPost({
        ...(targetMin !== undefined ? { targetMin } : {}),
        expectedSpanId,
      }),
    ),
  startBreak: (
    plannedMin: number | undefined,
    expectedSpanId: string | null,
    expectedEpisode?: string,
  ) =>
    request<NowView>(
      "/api/breaks/start",
      jsonPost({
        ...(plannedMin !== undefined ? { plannedMin } : {}),
        expectedSpanId,
        ...(expectedEpisode !== undefined ? { expectedEpisode } : {}),
      }),
    ),
  stopSpan: (id: string) =>
    request<NowView>(
      `/api/spans/${encodeURIComponent(id)}/stop`,
      jsonPost(),
    ),
  postCheckin: (input: {
    id: string;
    focus: number;
    spanId?: string;
  }) => request<{ id: string }>("/api/checkins", jsonPost(input)),
  deleteCheckin: (id: string) =>
    request<{ ok: true }>(
      `/api/checkins/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    ),
  nudgeAction: (
    id: string,
    action: "taken" | "snoozed" | "flow" | "dismissed",
  ) =>
    request<NowView>(
      `/api/nudges/${encodeURIComponent(id)}/action`,
      jsonPost({ action }),
    ),
  getPush: () => request<PushState>("/api/push"),
  subscribePush: (input: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    label: string;
  }) => request<{ id: string }>("/api/push/subscribe", jsonPost(input)),
  deletePush: (id: string) =>
    request<{ ok: true }>(
      `/api/push/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    ),
  testPush: (id: string) =>
    request<{ ok: true }>(
      `/api/push/${encodeURIComponent(id)}/test`,
      jsonPost(),
    ),
  postLive: (minutes: LiveMinute[]) =>
    request<NowView>("/api/live", jsonPost({ minutes })),
  getPatterns: () => request<PatternsView>("/api/patterns"),
  exportPage: (table: string, after: string | null) =>
    request<{ rows: Record<string, unknown>[]; next: string | null }>(
      `/api/export?table=${encodeURIComponent(table)}${
        after !== null ? `&after=${encodeURIComponent(after)}` : ""
      }`,
    ),
  deleteData: (confirm: string) =>
    request<{ ok: true; revoked?: false; message?: string }>(
      "/api/data",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm }),
      },
    ),
};
