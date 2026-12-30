import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { LIVE_CONFIG_NAME } from "./live-config.mjs";

const template = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "wrangler.jsonc"), "utf8"),
);
const rl = readline.createInterface({
  input,
  output,
  terminal: Boolean(input.isTTY),
});
const lines = rl[Symbol.asyncIterator]();

async function ask(prompt) {
  output.write(prompt);
  const next = await lines.next();
  if (next.done) {
    rl.close();
    console.error("Input ended before setup was complete.");
    process.exit(1);
  }
  return String(next.value).trim();
}

function normalizeHostname(value) {
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

function validContactAddress(value) {
  if (value.length === 0) return true;
  if (value.startsWith("mailto:")) {
    return value.length > "mailto:".length && !/\s/.test(value);
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname);
  } catch {
    return false;
  }
}

let hostname = "";
while (hostname.length === 0) {
  hostname = normalizeHostname(
    await ask("Hostname (for example focus.example.com): "),
  );
  if (!/^[a-z0-9.-]+$/.test(hostname)) {
    console.log(
      "Enter a hostname without a scheme, port or path.",
    );
    hostname = "";
  }
}

let databaseId = "";
while (databaseId.length === 0) {
  databaseId = await ask("D1 database id: ");
  if (!/^[0-9a-fA-F-]{8,}$/.test(databaseId)) {
    console.log("Enter the database id shown by wrangler d1 create.");
    databaseId = "";
  }
}

let contactAddress = "";
while (true) {
  contactAddress = await ask(
    "Push contact address (https: URL or mailto:, optional): ",
  );
  if (validContactAddress(contactAddress)) break;
  console.log(
    "Enter an https: URL or a mailto: address, or leave it empty.",
  );
}
const vapidPublicKey = await ask("VAPID public key (optional): ");
rl.close();
if (vapidPublicKey.length > 0 && contactAddress.length === 0) {
  contactAddress = `https://${hostname}/privacy`;
}

const config = {
  ...template,
  d1_databases: (template.d1_databases ?? []).map((database, index) =>
    index === 0 ? { ...database, database_id: databaseId } : database,
  ),
  vars: {
    ...(template.vars ?? {}),
    APP_MODE: "live",
    APP_ORIGIN: `https://${hostname}`,
    VAPID_PUBLIC_KEY: vapidPublicKey,
    PUSH_CONTACT: contactAddress,
  },
};
if (hostname.endsWith(".workers.dev")) {
  delete config.routes;
} else {
  config.routes = [{ pattern: hostname, custom_domain: true }];
}

const target = path.join(process.cwd(), LIVE_CONFIG_NAME);
fs.writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`, "utf8");
console.log(
  `Wrote ${LIVE_CONFIG_NAME}. It is git-ignored; never commit it.`,
);
