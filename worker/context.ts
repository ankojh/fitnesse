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
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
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
