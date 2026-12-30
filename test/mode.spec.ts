import { describe, expect, it } from "vitest";
import { modeForRequest } from "../worker/env";

describe("mode", () => {
  it.each([
    ["demo", "http://localhost:5173/api/me", "demo"],
    [undefined, "http://localhost:5173/api/me", "live"],
    ["", "http://localhost:5173/api/me", "live"],
    ["Demo", "http://localhost:5173/api/me", "live"],
    ["demo", "https://fitnesse.test/api/me", "live"],
  ] as const)("APP_MODE %s at %s gives %s", (appMode, url, expected) => {
    expect(modeForRequest({ APP_MODE: appMode }, new Request(url))).toBe(
      expected,
    );
  });
});
