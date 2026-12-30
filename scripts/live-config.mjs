import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const LIVE_CONFIG_NAME = "wrangler.production.jsonc";

export function liveConfigPath() {
  return path.join(process.cwd(), LIVE_CONFIG_NAME);
}

export function loadLiveConfig() {
  const file = liveConfigPath();
  if (!fs.existsSync(file)) {
    throw new Error(
      `Missing ${LIVE_CONFIG_NAME}. Run "npm run setup:live" first.`,
    );
  }
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${LIVE_CONFIG_NAME} is not valid JSON.`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`${LIVE_CONFIG_NAME} must be a JSON object.`);
  }
  const vars = config.vars;
  if (!vars || typeof vars !== "object") {
    throw new Error(`${LIVE_CONFIG_NAME}: missing vars.`);
  }
  if (vars.APP_MODE !== "live") {
    throw new Error(
      `${LIVE_CONFIG_NAME}: vars.APP_MODE must be "live".`,
    );
  }
  if (typeof vars.APP_ORIGIN !== "string") {
    throw new Error(
      `${LIVE_CONFIG_NAME}: vars.APP_ORIGIN must be an https: address.`,
    );
  }
  let origin;
  try {
    origin = new URL(vars.APP_ORIGIN);
  } catch {
    throw new Error(
      `${LIVE_CONFIG_NAME}: vars.APP_ORIGIN must be an https: address.`,
    );
  }
  if (origin.protocol !== "https:" || !origin.hostname) {
    throw new Error(
      `${LIVE_CONFIG_NAME}: vars.APP_ORIGIN must be an https: address.`,
    );
  }
  return config;
}

export function wranglerCommand() {
  return process.platform === "win32" ? "wrangler.cmd" : "wrangler";
}

export function runWrangler(args, options = {}) {
  const first = spawnSync(wranglerCommand(), args, options);
  if (first.error && first.error.code === "ENOENT") {
    const suffix = process.platform === "win32" ? ".cmd" : "";
    const local = path.join(
      process.cwd(),
      "node_modules",
      ".bin",
      `wrangler${suffix}`,
    );
    return spawnSync(local, args, options);
  }
  return first;
}
