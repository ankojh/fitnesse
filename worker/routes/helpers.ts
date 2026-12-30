import type { Context } from "hono";
import { emptyBodySchema } from "../../shared/schemas";
import type { AppEnv } from "../context";

export function htmlResponse(status: number, text: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fitnesse</title></head><body><main><p>${text}</p><p><a href="/">Back to Fitnesse</a></p></main></body></html>`,
    {
      status,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    },
  );
}

export function redirectResponse(
  location: string,
  cookies: readonly string[] = [],
): Response {
  const headers = new Headers({ Location: location });
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
  return new Response(null, { status: 302, headers });
}

export function withSetCookie(response: Response, cookie: string): Response {
  const headers = new Headers();
  const existing: string[] = [];
  response.headers.forEach((value, name) => {
    if (name.toLowerCase() === "set-cookie") return;
    headers.set(name, value);
  });
  if (typeof response.headers.getSetCookie === "function") {
    existing.push(...response.headers.getSetCookie());
  } else {
    const single = response.headers.get("Set-Cookie");
    if (single) existing.push(single);
  }
  for (const value of existing) {
    headers.append("Set-Cookie", value);
  }
  headers.append("Set-Cookie", cookie);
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

export async function parseJsonBody<T>(
  c: Context<AppEnv>,
  schema: {
    safeParse: (
      value: unknown,
    ) =>
      | { success: true; data: T }
      | { success: false; error: { issues: { message?: string }[] } };
  },
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return {
      ok: false,
      response: c.json(
        { error: { code: "invalid_json", message: "Expected a JSON body" } },
        400,
      ),
    };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        {
          error: {
            code: "invalid_body",
            message: parsed.error.issues[0]?.message ?? "Invalid body",
          },
        },
        400,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

export async function rejectInvalidEmptyBody(
  c: Context<AppEnv>,
): Promise<Response | null> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      { error: { code: "invalid_json", message: "Expected a JSON body" } },
      400,
    );
  }
  const parsed = emptyBodySchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: { code: "invalid_body", message: "Expected an empty object" } },
      400,
    );
  }
  return null;
}
