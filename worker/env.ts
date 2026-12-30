export interface Env {
  DB: D1Database;
  APP_MODE?: string;
  APP_ORIGIN?: string;
  VAPID_PUBLIC_KEY?: string;
  PUSH_CONTACT?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ALLOWED_EMAILS?: string;
  TOKEN_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
}

export type Mode = "demo" | "live";

export const DEMO_USER_ID = "demo";

export function modeForHost(appMode: string | undefined, host: string): Mode {
  if (appMode === "demo" && (host === "localhost" || host === "127.0.0.1")) {
    return "demo";
  }
  return "live";
}

export function modeForRequest(
  env: Pick<Env, "APP_MODE">,
  request: Request,
): Mode {
  return modeForHost(env.APP_MODE, new URL(request.url).hostname);
}

export function modeForScheduled(
  env: Pick<Env, "APP_MODE" | "APP_ORIGIN">,
): Mode {
  if (env.APP_MODE !== "demo" || !env.APP_ORIGIN) return "live";
  try {
    const host = new URL(env.APP_ORIGIN).hostname;
    const loopback =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1";
    return loopback ? "demo" : "live";
  } catch {
    return "live";
  }
}
