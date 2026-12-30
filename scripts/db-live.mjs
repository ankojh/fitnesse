import {
  LIVE_CONFIG_NAME,
  loadLiveConfig,
  runWrangler,
} from "./live-config.mjs";

try {
  loadLiveConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid live config.");
  process.exit(1);
}

const result = runWrangler(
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
