import type { Env, Mode } from "./env";

export interface AppUser {
  id: string;
  email: string | null;
}

export interface AppEnv {
  Bindings: Env;
  Variables: {
    mode: Mode;
    user: AppUser | null;
    sessionHash: string | null;
    googleFetch: typeof fetch;
  };
}

export const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Permissions-Policy": "bluetooth=(self)",
  "Cache-Control": "no-store",
} as const;

export function applySecurityHeaders(response: Response): Response {
  const headers = new Headers();
  const cookies: string[] = [];

  response.headers.forEach((value, name) => {
    if (name.toLowerCase() === "set-cookie") return;
    headers.set(name, value);
  });

  if (typeof response.headers.getSetCookie === "function") {
    cookies.push(...response.headers.getSetCookie());
  } else {
    const single = response.headers.get("Set-Cookie");
    if (single) cookies.push(single);
  }
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }

  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }

  const body =
    response.status === 204 || response.status === 205 || response.status === 304
      ? null
      : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Response {
  return applySecurityHeaders(
    Response.json({ error: { code, message, ...extra } }, { status }),
  );
}
