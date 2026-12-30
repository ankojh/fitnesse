import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  liveConfigPath,
  loadLiveConfig,
  runWrangler,
} from "./live-config.mjs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

let productionConfig;
try {
  productionConfig = loadLiveConfig();
} catch (error) {
  fail(error instanceof Error ? error.message : "Invalid live config.");
}

const build = spawnSync("npm", ["run", "build"], {
  stdio: "inherit",
  env: { ...process.env, FITNESSE_CONFIG: liveConfigPath() },
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const deployConfigPath = path.join(
  process.cwd(),
  ".wrangler",
  "deploy",
  "config.json",
);
let generatedPath;
try {
  const deployConfig = JSON.parse(
    fs.readFileSync(deployConfigPath, "utf8"),
  );
  if (typeof deployConfig.configPath !== "string") {
    throw new Error("missing configPath");
  }
  generatedPath = path.resolve(
    path.dirname(deployConfigPath),
    deployConfig.configPath,
  );
} catch {
  fail(
    "Could not find the generated Worker config from the build. Run the build again.",
  );
}

let generated;
try {
  generated = JSON.parse(fs.readFileSync(generatedPath, "utf8"));
} catch {
  fail("Could not read the generated Worker config from the build.");
}

const productionVars = productionConfig.vars;
const generatedVars = generated?.vars ?? {};
if (generatedVars.APP_MODE !== "live") {
  fail(
    "Refusing to deploy: the generated build is not in live mode (APP_MODE must be live).",
  );
}
if (generatedVars.APP_ORIGIN !== productionVars.APP_ORIGIN) {
  fail(
    "Refusing to deploy: the generated build APP_ORIGIN does not match wrangler.production.jsonc.",
  );
}
const productionDatabases = Array.isArray(productionConfig.d1_databases)
  ? productionConfig.d1_databases
  : [];
const generatedDatabases = Array.isArray(generated?.d1_databases)
  ? generated.d1_databases
  : [];
const productionDb =
  productionDatabases.find((database) => database.binding === "DB") ??
  productionDatabases[0];
const generatedDb =
  generatedDatabases.find((database) => database.binding === "DB") ??
  generatedDatabases[0];
if (
  !productionDb ||
  !generatedDb ||
  typeof productionDb.database_id !== "string" ||
  productionDb.database_id.length === 0 ||
  generatedDb.database_id !== productionDb.database_id
) {
  fail(
    "Refusing to deploy: the generated build D1 database id does not match wrangler.production.jsonc.",
  );
}

const deploy = runWrangler(
  ["deploy", ...process.argv.slice(2)],
  { stdio: "inherit" },
);
process.exit(deploy.status ?? 1);
