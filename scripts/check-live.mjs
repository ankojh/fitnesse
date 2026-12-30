import { spawnSync } from "node:child_process";
import {
  LIVE_CONFIG_NAME,
  loadLiveConfig,
  wranglerCommand,
} from "./live-config.mjs";

const REQUIRED_SECRETS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "ALLOWED_EMAILS",
  "TOKEN_KEY",
];
const OPTIONAL_PUSH_SECRET = "VAPID_PRIVATE_JWK";

try {
  loadLiveConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid live config.");
  process.exit(1);
}

const result = spawnSync(
  wranglerCommand(),
  ["secret", "list", "--config", LIVE_CONFIG_NAME, "--format", "json"],
  { encoding: "utf8" },
);
if (result.status !== 0) {
  console.error(
    "Could not read the Worker secret list. Run \`npx wrangler login\` and try again.",
  );
  process.exit(result.status ?? 1);
}

let parsed;
try {
  parsed = JSON.parse(result.stdout);
} catch {
  console.error("Could not parse the Worker secret list.");
  process.exit(1);
}
const entries = Array.isArray(parsed)
  ? parsed
  : Array.isArray(parsed?.result)
    ? parsed.result
    : [];
const names = new Set(
  entries
    .map((entry) => (entry && typeof entry.name === "string" ? entry.name : ""))
    .filter((name) => name.length > 0),
);

const missingRequired = REQUIRED_SECRETS.filter((name) => !names.has(name));
if (missingRequired.length > 0) {
  console.log("Missing required secrets:");
  for (const name of missingRequired) console.log(`- ${name}`);
} else {
  console.log("All required secrets are set.");
}

if (!names.has(OPTIONAL_PUSH_SECRET)) {
  console.log("Missing optional push secret:");
  console.log(`- ${OPTIONAL_PUSH_SECRET}`);
  console.log(
    "Push notifications are off until it is set; in-app nudges still work.",
  );
} else {
  console.log("Optional push secret VAPID_PRIVATE_JWK is set.");
}

process.exit(missingRequired.length > 0 ? 1 : 0);
