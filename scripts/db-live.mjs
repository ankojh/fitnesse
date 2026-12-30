import { spawnSync } from "node:child_process";
import {
  LIVE_CONFIG_NAME,
  loadLiveConfig,
  wranglerCommand,
} from "./live-config.mjs";

try {
  loadLiveConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid live config.");
  process.exit(1);
}

const result = spawnSync(
  wranglerCommand(),
  [
    "d1",
    "migrations",
    "apply",
    "DB",
    "--remote",
    "--config",
    LIVE_CONFIG_NAME,
  ],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
