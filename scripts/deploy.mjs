import { spawnSync } from "node:child_process";
import {
  LIVE_CONFIG_NAME,
  liveConfigPath,
  loadLiveConfig,
  wranglerCommand,
} from "./live-config.mjs";

try {
  loadLiveConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid live config.");
  process.exit(1);
}

const build = spawnSync("npm", ["run", "build"], {
  stdio: "inherit",
  env: { ...process.env, FITNESSE_CONFIG: liveConfigPath() },
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const deploy = spawnSync(
  wranglerCommand(),
  ["deploy", "--config", LIVE_CONFIG_NAME],
  { stdio: "inherit" },
);
process.exit(deploy.status ?? 1);
