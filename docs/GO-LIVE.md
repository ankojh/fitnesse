# Going live with Fitnesse

Follow these steps in order. Replace every `<...>` placeholder with your own value. Never commit `wrangler.production.jsonc`, `.dev.vars`, credentials, tokens, or your real addresses. Screen and menu names can change; where a label is uncertain it is marked **unconfirmed**.

## 1. Cloudflare: account, database, hostname, config and migrations

1. Sign in to the Cloudflare dashboard and choose the account that owns your domain. The domain must be in the same Cloudflare account for the generated custom-domain route to work.
2. Open **Workers & Pages → D1 SQL Database → Create** (or run the command below), create a database named `fitnesse`, and copy its database ID:
   ```sh
   npx wrangler login
   npx wrangler d1 create fitnesse
   ```
3. Decide the final HTTPS hostname, for example `<your-host>`. Do not include `https://` when prompted. If you use a custom hostname, make sure its DNS zone is active in Cloudflare.
4. From the repository root, install dependencies and generate the ignored production config:
   ```sh
   npm ci
   npm run setup:live
   ```
   The prompts ask for:
   - hostname: `<your-host>`;
   - D1 database id: `<your-d1-database-id>`;
   - push contact address: `https://<your-host>/privacy` or `mailto:<your-contact-address>` (optional);
   - VAPID public key: leave blank if you are not enabling push notifications yet (optional).
   The script writes `wrangler.production.jsonc`, sets `APP_MODE` to `live`, sets `APP_ORIGIN` to `https://<your-host>`, and adds a Cloudflare custom-domain route unless the hostname ends in `.workers.dev`. Confirm it is ignored:
   ```sh
   git check-ignore wrangler.production.jsonc
   ```
5. Apply the database migrations to the production database:
   ```sh
   npm run db:live
   ```
   Confirm the migration prompt. `db:live` uses `wrangler.production.jsonc` and `--remote`.

## 2. Google Cloud: project, API, consent screen and OAuth client

These are the steps in the Google Cloud console (`console.cloud.google.com`). Sign in with the Google account that owns the Health data. Console labels can change; the bold names below match the current console at the time of writing (**unconfirmed** for future console revisions).

1. Create a new project (project selector → **New Project**) named `<your-project-name>`.
2. Enable the API: **APIs & Services → Library**, search for **Google Health API**, open it, and click **Enable**.
3. Configure the consent screen: **APIs & Services → OAuth consent screen**:
   - User type: **External**.
   - App name: `Fitnesse`; user support email and developer contact: your own address.
   - Authorized domain: `<your-host>` if prompted.
   - Add scopes:
     - `openid`
     - `email`
     - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
     - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
     - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
     - `https://www.googleapis.com/auth/googlehealth.settings.readonly`
   - Privacy policy URL: `https://<your-host>/privacy`.
   - While testing, add the allowed Google account under **Test users**.
4. Create the OAuth client: **APIs & Services → Credentials → Create Credentials → OAuth client ID → Web application**:
   - Name: `Fitnesse`.
   - Authorized JavaScript origins: `https://<your-host>` (if the console requests one).
   - Authorized redirect URIs:
     - `https://<your-host>/api/auth/google/callback`
     - `https://<your-host>/api/connect/callback`
   - Copy the Client ID and Client secret; keep them out of the repository.

## 3. Publish the consent screen to "In production"

1. In **APIs & Services → OAuth consent screen**, open **Publishing status** and click **Publish app** to move from **Testing** to **In production**.
2. In **Testing**, Google refresh tokens expire after 7 days. Publishing avoids that.
3. An **unverified app** warning is expected for a private app with one user. Keep the app private; do not submit for public verification unless you need more users.
4. **Unconfirmed:** Google can change consent-screen labels and may require a review or additional warnings for the Health API; if a screen differs, follow its closest equivalent and keep the four read-only scopes above.

## 4. Set the five secrets and push variables

Generate a new token key (64 hex/base64-ish random bytes represented as base64 is what Fitnesse expects; use the exact command):
```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```
Generate a VAPID key pair for push (optional if you only want in-app nudges):
```sh
npm run vapid
```
Paste the printed `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_JWK` values as needed. Never commit them or paste them into a shell log you keep.

Set the secrets one at a time; `wrangler` prompts for each value without echoing it:
```sh
npx wrangler secret put GOOGLE_CLIENT_ID --config wrangler.production.jsonc
npx wrangler secret put GOOGLE_CLIENT_SECRET --config wrangler.production.jsonc
npx wrangler secret put ALLOWED_EMAILS --config wrangler.production.jsonc
npx wrangler secret put TOKEN_KEY --config wrangler.production.jsonc
npx wrangler secret put VAPID_PRIVATE_JWK --config wrangler.production.jsonc
```
- `ALLOWED_EMAILS`: one or more comma- or space-separated Gmail addresses (`<your-allowed-address>`). Only `@gmail.com` or `@googlemail.com` addresses with a verified email are accepted. An empty allow list lets nobody in.
- `VAPID_PUBLIC_KEY` and `PUSH_CONTACT` are **vars** in `wrangler.production.jsonc`, not secrets; `setup:live` writes them. Push is optional: leave both blank if you skip push, and in-app nudges still work. If you change your mind later, rerun `setup:live` or edit the ignored config, then deploy again.
- `VAPID_PRIVATE_JWK` is the private key (one-line JSON from `npm run vapid`). If you skip push, do not set it.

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
   `deploy` refuses to run if `wrangler.production.jsonc` is missing, `vars.APP_MODE` is not `live`, or `vars.APP_ORIGIN` is not an `https:` address. It builds with `FITNESSE_CONFIG` pointing at `wrangler.production.jsonc` and then runs `wrangler deploy --config wrangler.production.jsonc`.
2. Run `npm run check:live` again and confirm the required secrets are set.
3. Open `https://<your-host>` in a browser.
4. Click **Sign in with Google**, choose `<your-allowed-address>`, and approve `openid` and `email`. If sign-in is refused, check that `ALLOWED_EMAILS` contains the address, it is a Gmail address, and the account's email is verified.
5. Connect Google Health:
   - Open **Settings → Connect your Fitbit data**.
   - Read the disclosure dialog and click **Agree** to continue to Google.
   - Approve the four read-only Google Health scopes and finish the consent flow.
   - Settings should show **Your Fitbit data is connected** and **Active**.
6. Wait for the history import. The first connection queues 14 days of 12-hour minute slices and 42 nights; with one slice advanced per cron run (`*/5 * * * *`), expect about **two and a half hours**. Watch **Settings → Data sync** for the import progress and leave the Worker deployed. You can press **Sync now** to run one sync step manually, but the cron continues on its own.
7. Install the app on your phone:
   - Android Chrome: menu → **Install app** / **Add to Home screen**; open Fitnesse from the home screen.
   - iPhone/iPad Safari (iOS 16.4 or later for push): **Share → Add to Home Screen**, then open Fitnesse from the home screen. On iPhone and iPad, push notifications work only in the installed Home Screen app.
8. Turn on nudges in **Settings → Break nudges**:
   - Leave **Send break nudges** checked.
   - Under **This device**, click **Connect a band** / **Enable on this device** (the browser asks for notification permission only when you click).
   - Once allowed, the device row appears with **This device**, and **Enable on this device** is no longer offered for that browser.
   - Click **Send a test** on that device (once per 30 seconds) and confirm the test notification arrives; test notifications have no action buttons.
   - Set **Maximum nudges in 24 hours** if the default of 8 is not right.
   - If notifications are blocked, follow the on-screen instructions to allow notifications for `https://<your-host>` in the browser's site settings and reload.

## 6. Google Health background sync and live heart rate

- In the Google Health app, keep **background sync** on for the band so cloud data continues to arrive.
- For live heart rate, open the Google Health app → tap the device → turn on **Share heart rate**. Turn on **Always visible** if it should reconnect by itself.
- On the Now page, use **Live → Connect a band** in Chrome or Edge on a computer or Android. Keep the tab open; expect more band battery use. The browser may pause a hidden tab, and the timer and normal cloud sync continue regardless.
- iPhone and iPad browsers do not support Web Bluetooth; use Chrome or Edge on a computer or Android for live mode.
- Optional development preview in demo mode: `/?fakeband=1` runs a fake band through the same parser and minute aggregator. It is only for local development.

## 7. Connection statuses, sync troubleshooting, and CPU/plan limits

### What each connection status means

- **none** (Settings says "Connect your Fitbit data..."): no Google Health connection yet. Click **Connect Fitbit data**, read the disclosure, and agree. If Google sign-in is not configured, the page says sign-in is not set up; finish steps 2–4.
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
- Exact Google Cloud console and Cloudflare dashboard screen names, menu paths, plan prices, and limits can change; labels marked **unconfirmed** should be matched to the closest current screen.
- Google Health API access for a private unverified app, consent-screen publication behavior, and real Fitbit Air cloud/live/RR behavior were not tested here. The app warns that live RR intervals are optional on the band.
- `npm run db:live`, `npm run deploy` and `npm run check:live` were validated for their local refusal paths only; they were not run against Cloudflare (no login, deploy, database, or secrets were created).
