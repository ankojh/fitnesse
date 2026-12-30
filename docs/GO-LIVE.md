# Going live with Fitnesse

Follow these steps in order. Replace every `<...>` placeholder with your own value. Never commit `wrangler.production.jsonc`, `.dev.vars`, credentials, tokens, or your real addresses. Screen and menu names can change; where a label is uncertain it is marked **unconfirmed**.

## 1. Cloudflare: account, database, hostname, config and migrations

1. Sign in to the Cloudflare dashboard and choose the account that owns your domain (or the account where you want the Worker).
2. Create the D1 database. Run:
   ```sh
   npx wrangler login
   npx wrangler d1 create fitnesse
   ```
   `wrangler d1 create` may offer to write the new database into `wrangler.jsonc`. Answer **no**: `wrangler.jsonc` is tracked in a public repository. Copy the database ID from the output instead. You can also use **Workers & Pages → D1 SQL Database → Create** in the dashboard (**unconfirmed** label).
3. Decide the final HTTPS hostname:
   - With your own domain, use a hostname such as `<your-host>` in a DNS zone in the same Cloudflare account. `setup:live` adds a custom-domain route for it.
   - Without your own domain, use `fitnesse.<account-subdomain>.workers.dev`. Find `<account-subdomain>` in the Cloudflare dashboard under **Workers & Pages** (the account's `workers.dev` subdomain is shown there; exact label **unconfirmed**). `setup:live` omits the custom-domain route for `.workers.dev` hostnames.
4. If you plan to enable push notifications, generate the VAPID keys **before** `setup:live`, because it asks for the public key:
   ```sh
   npm run vapid
   ```
   Keep `VAPID_PUBLIC_KEY` ready for the prompt and save `VAPID_PRIVATE_JWK` for section 4. If you skip push, leave the public key blank.
5. From the repository root, install dependencies and generate the ignored production config:
   ```sh
   npm ci
   npm run setup:live
   ```
   The prompts ask for:
   - hostname: `<your-host>` or `fitnesse.<account-subdomain>.workers.dev` (no scheme, port or path);
   - D1 database id: `<your-d1-database-id>`;
   - push contact address: `https://<your-host>/privacy` or `mailto:<your-contact-address>` (optional; must be `https:` or `mailto:`). If you gave a VAPID public key and leave this blank, the script uses `https://<your-host>/privacy`;
   - VAPID public key: the value from `npm run vapid`, or blank if push is off.
   `setup:live` writes `wrangler.production.jsonc`, sets `APP_MODE` to `live`, sets `APP_ORIGIN` to `https://<your-host>`, and adds a custom-domain route unless the hostname ends in `.workers.dev`. Confirm it is ignored:
   ```sh
   git check-ignore wrangler.production.jsonc
   ```
6. Apply the database migrations to the production database:
   ```sh
   npm run db:live
   ```
   Confirm the migration prompt. `db:live` uses `wrangler.production.jsonc` and `--remote`.

## 2. Google Cloud: project, API, Google Auth Platform, scopes and client

These are the steps in the Google Cloud console (`console.cloud.google.com`). Sign in with the Google account that owns the Health data. The console calls this area **Google Auth Platform**; exact labels can change (**unconfirmed** for future console revisions).

1. Create a new project (project selector → **New Project**) named `<your-project-name>`.
2. Enable the API: **APIs & Services → Library**, search for **Google Health API**, open it, and click **Enable**.
3. Open **Google Auth Platform** and configure its pages:
   - **Branding**: App name `Fitnesse`; user support email and developer contact: your own address; privacy policy URL `https://<your-host>/privacy`; authorized domain: `<your-domain>` (the registered domain, for example `example.com`, never the full hostname such as `fitnesse.example.com`; for a `workers.dev` address, `<account-subdomain>.workers.dev`, **unconfirmed**).
   - **Audience**: User type **External**. Add the allowed Google account under test users while you are testing.
   - **Data Access**: Add or ensure these scopes:
     - `openid`
     - `email`
     - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
     - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
     - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
     - `https://www.googleapis.com/auth/googlehealth.settings.readonly`
   - **Clients**: click **Create client** / **Create OAuth client** → **Web application**, name `Fitnesse`:
     - Authorized JavaScript origins: `https://<your-host>` (if the console requests one).
     - Authorized redirect URIs:
       - `https://<your-host>/api/auth/google/callback`
       - `https://<your-host>/api/connect/callback`
     - Copy the Client ID and Client secret; keep them out of the repository.

## 3. Publish the app to "In production"

1. In **Google Auth Platform → Audience**, click **Publish app** to move the app from **Testing** to **In production**.
2. In **Testing**, Google refresh tokens expire after 7 days. Publishing avoids that.
3. An **unverified app** warning is expected for a private app with one user. Keep the app private; do not submit for public verification unless you need more users.
4. **Unconfirmed:** Google can change **Google Auth Platform** labels and may require additional warnings for the Health API; if a page differs, use its closest equivalent and keep the four read-only scopes above.

## 4. Set the secrets (and push variables)

Generate a new token key: **32 random bytes in base64**:
```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```
If you did not generate VAPID keys before `setup:live`, run `npm run vapid` now. `VAPID_PUBLIC_KEY` and `PUSH_CONTACT` are **vars** written to `wrangler.production.jsonc` by `setup:live`; if you add push later, rerun `setup:live` (or edit the ignored config) and deploy again. Never commit the keys.

Set the secrets one at a time; `wrangler` prompts for each value without echoing it:
```sh
npx wrangler secret put GOOGLE_CLIENT_ID --config wrangler.production.jsonc
npx wrangler secret put GOOGLE_CLIENT_SECRET --config wrangler.production.jsonc
npx wrangler secret put ALLOWED_EMAILS --config wrangler.production.jsonc
npx wrangler secret put TOKEN_KEY --config wrangler.production.jsonc
npx wrangler secret put VAPID_PRIVATE_JWK --config wrangler.production.jsonc
```
- The **first** `secret put` runs before the Worker exists, so wrangler asks whether to create a Worker. Answer **yes**.
- `ALLOWED_EMAILS` is one or more comma- or space-separated Gmail addresses (`<your-allowed-address>`). Only `@gmail.com` or `@googlemail.com` addresses with a verified email are accepted. An empty allow list lets nobody in.
- `VAPID_PRIVATE_JWK` is the private key (one-line JSON from `npm run vapid`). Push is optional: if you are not using push, leave `VAPID_PUBLIC_KEY` and `PUSH_CONTACT` blank and do not set this secret. In-app nudges still work.

Check which secrets are present without revealing values:
```sh
npm run check:live
```
`check:live` calls `wrangler secret list --config wrangler.production.jsonc --format json` and prints only missing names. It never prints a secret value.

## 5. Deploy, sign in, connect, import, install and test nudges

1. Deploy:
   ```sh
   npm run deploy
   ```
   `deploy` first validates `wrangler.production.jsonc` (it refuses if the file is missing, `APP_MODE` is not `live`, or `APP_ORIGIN` is not `https:`). It builds with `FITNESSE_CONFIG` pointing at the production file, then reads the generated Worker config referenced by `.wrangler/deploy/config.json` and refuses unless the generated build has `APP_MODE` live and the same `APP_ORIGIN` and D1 database id as the production file. Finally it runs `wrangler deploy` **without** `--config`, so wrangler follows `.wrangler/deploy/config.json` to the generated build (`dist/fitnesse/wrangler.json`). This prevents a stale or demo build from being deployed.
2. Run `npm run check:live` again and confirm the required secrets are set.
3. Open `https://<your-host>` in a browser.
4. Click **Sign in with Google**, choose `<your-allowed-address>`, and approve `openid` and `email`. If sign-in is refused, check that `ALLOWED_EMAILS` contains the address, it is a Gmail address, and the account's email is verified.
5. Connect Google Health:
   - Open **Settings → Connect your Fitbit data**.
   - Click **Connect Fitbit data**. Read the disclosure dialog and click **Agree and continue** to go to Google.
   - Approve the four read-only Google Health scopes and finish the consent flow.
   - Settings should show **Your Fitbit data is connected** and **Active**.
6. Wait for the history import. The first connection queues 14 days of 12-hour minute slices and 42 nights; with one slice advanced per cron run (`*/5 * * * *`), expect about **two and a half hours**. Watch **Settings → Data sync** for **Importing history** and **History import complete**. You can press **Sync now** to run one sync step manually, but the cron continues on its own.
7. Install the app on your phone:
   - Android Chrome: menu → **Install app** / **Add to Home screen**; open Fitnesse from the home screen.
   - iPhone/iPad Safari (iOS 16.4 or later for push): **Share → Add to Home Screen**, then open Fitnesse from the home screen. On iPhone and iPad, push notifications work only in the installed Home Screen app.
8. Turn on nudges in **Settings → Break nudges**:
   - Leave **Send break nudges** checked.
   - Under **This device**, click **Enable on this device** (the browser asks for notification permission only when you click).
   - Once allowed, the device row appears with **This device**, and **Enable on this device** is no longer offered for that browser.
   - Click **Send a test** on that device (once per 30 seconds) and confirm the test notification arrives; test notifications have no action buttons.
   - Set **Maximum nudges in 24 hours** if the default of 8 is not right.
   - If notifications are blocked, follow the on-screen instructions to allow notifications for `https://<your-host>` in the browser's site settings and reload.

## 6. Google Health background sync and live heart rate

- In the Google Health app, keep **background sync** on for the band so cloud data continues to arrive.
- For live heart rate, open the Google Health app → tap the device → turn on **Share heart rate**. Turn on **Always visible** if it should reconnect by itself.
- On the Now page, under **Live**, click **Connect a band**, then in the panel click **Connect live heart rate** in Chrome or Edge on a computer or Android. Keep the tab open; expect more band battery use. The browser may pause a hidden tab, and the timer and normal cloud sync continue regardless.
- iPhone and iPad browsers do not support Web Bluetooth; use Chrome or Edge on a computer or Android for live mode.

## 7. Connection statuses, sync troubleshooting, and CPU/plan limits

### What each connection status means

- **none** (Settings says "Connect your Fitbit data..."): no Google Health connection yet. Click **Connect Fitbit data**, read the disclosure, and click **Agree and continue**. If Google sign-in is not configured, the page says sign-in is not set up; finish steps 2–4.
- **active**: connected and syncing. If **Missing permissions** appears, click **Grant missing permissions** and approve the missing scopes; the missing group stops working until then (activity → sitting/auto-detect, vitals → HR/body/HRV/readiness/overnight notes, sleep → sleep readiness, device → device name/battery).
- **needs_reauth**: Google Health needs reconnecting (for example an expired or revoked token, or a 7-day Testing token). Click **Reconnect** and approve access again. Syncing is paused until reconnected; the timer still works.
- **not_linked**: the signed-in Google account is not linked to Google Health. Open the Google Health app, sign in with the same account, then click **Try connecting again**.
- **disconnected**: Fitnesse cleared its local tokens but kept your stored data. Click **Connect Fitbit data** to reconnect, or use **Settings → Your data** to delete it.
- Sync errors show their message in the Freshness line and Data sync panel; use **Sync now** or **Refetch the last 14 days** when appropriate. Data age is always shown on the dashboard.

### Checking CPU use and the paid plan

- Free-plan limits include 10 ms CPU per Worker request or cron run, 50 external fetches per run, 5 million D1 rows read per day and 100,000 rows written per day. The design's bounded sync and query budgets are intended to fit, but this is unproven until measured on your account.
- To inspect CPU use in the Cloudflare dashboard, open **Workers & Pages → fitnesse → Metrics** (or the Worker's **Observability / Logs** area; dashboard names are **unconfirmed** and can change). Look at CPU time per request and cron invocation, errors, and D1 read/write counts.
- If runs regularly exceed 10 ms CPU, or you need more D1 reads/writes, the fallback is the paid Cloudflare plan: open **Billing → Plans** in the Cloudflare dashboard and upgrade the Workers Paid plan. Pricing and included limits are **unconfirmed**; check Cloudflare's current plan page before upgrading.

## 8. Restoring from a backup

Cloudflare D1 backups / Time Travel can restore data that was deleted. If you restore a database backup, sign in again (or open demo mode) and delete your data again in **Settings → Your data → type `delete my data` → Delete all my data**, so the restored rows are removed. Restoring a backup can also bring back an older Google refresh token; disconnect or delete again and check **myaccount.google.com/connections** if you want to be certain Google access is removed.

## What this document could not confirm

- No live deployment, Cloudflare login, DNS change, Google Cloud project, OAuth client, or real account was used while preparing this checklist.
- Exact Cloudflare dashboard screen names, menu paths, plan prices, and limits can change; items marked **unconfirmed** should be matched to the closest current screen.
- Google Health API access for a private unverified app and real Fitbit Air cloud/live/RR behavior were not tested here. The app warns that live RR intervals are optional on the band.
- `npm run db:live`, `npm run deploy` and `npm run check:live` were validated for their local refusal paths and offline build/deploy dry-run only; they were not run against Cloudflare (no login, deployment, remote database, or secrets were created).
