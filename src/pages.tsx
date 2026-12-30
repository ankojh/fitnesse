import { Link, useLocation } from "react-router";
import type { Me } from "../shared/types";

export function SignedOutPage({ me }: { me: Me }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const result = params.get("signin");
  const deleted = params.get("deleted");
  const message =
    result === "declined"
      ? "Sign-in was cancelled."
      : result === "failed"
        ? "Sign-in could not be completed. Try again."
        : null;

  return (
    <section className="signed-out">
      <h1>Fitnesse</h1>
      <p>A private app that suggests when to take a break.</p>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {deleted === "1" && (
        <p className="notice notice--good" role="status">
          Your data was deleted.
        </p>
      )}
      {deleted === "revoke_failed" && (
        <p className="notice" role="status">
          Your data was deleted, but Google could not be told to revoke
          access. Remove Fitnesse&apos;s access at{" "}
          <a
            href="https://myaccount.google.com/connections"
            rel="noreferrer"
          >
            myaccount.google.com/connections
          </a>
          .
        </p>
      )}
      {!me.signInReady && (
        <p className="notice">Google sign-in isn&apos;t set up yet</p>
      )}
      <div className="signed-out__actions">
        <button
          type="button"
          className="button button--primary"
          disabled={!me.signInReady}
          onClick={() => {
            window.location.assign("/api/auth/google/start");
          }}
        >
          Sign in with Google
        </button>
        <Link to="/privacy">Privacy</Link>
      </div>
    </section>
  );
}

export function PrivacyPage() {
  return (
    <article className="privacy">
      <h1>Privacy</h1>
      <p>
        Fitnesse is a private break-suggestion app. This page explains what
        data it uses, why, where it is stored, how long it is kept, and how
        you stay in control.
      </p>

      <h2>What Fitnesse reads</h2>
      <p>
        When you connect Google Health, Fitnesse asks for read-only access to
        activity and fitness, health metrics and measurements, sleep, and
        settings. That covers steps, heart rate, heart-rate variability,
        resting heart rate, breathing rate, blood oxygen, skin temperature,
        sleep, and paired device name and battery. It also reads your Google
        account email address and account identifier to sign you in and keep
        the address on the allow list.
      </p>

      <h2>What it is used for</h2>
      <p>
        Only to suggest when to take a break and to show your own patterns
        from your check-ins. Fitnesse is not a health dashboard and does not
        give diagnoses. Data is not used for advertising, is not sold, and is
        not used for any other purpose.
      </p>

      <h2>Where it is stored</h2>
      <p>
        In a Cloudflare Worker and its D1 database. Google OAuth tokens are
        encrypted at rest with AES-256-GCM and are never logged. Session
        cookies contain a random token and only its hash is stored.
      </p>

      <h2>Who else receives anything</h2>
      <p>
        Push services receive only fixed message text and an id — never health
        information and never numbers. Google receives OAuth requests and
        token revocations when you connect or disconnect. No one else receives
        your data.
      </p>

      <h2>How long it is kept</h2>
      <p>
        Minute-level data is kept for 30 days and pruned daily. Nights, spans,
        check-ins and nudges are kept for 400 days and pruned daily. Settings,
        connection details, the baseline and push subscriptions have no age
        limit: they stay until you disconnect, remove the device or delete the
        data, whichever applies. Sign-in sessions last 30 days, and OAuth
        state expires after 10 minutes.
      </p>
      <p>
        When you delete your data, Fitnesse deletes your rows immediately.
        Cloudflare D1&apos;s own recovery window can retain deleted records
        for up to 7 days on the free plan (30 days on paid plans).
      </p>

      <h2>Disconnecting, export and deletion</h2>
      <p>
        You can disconnect in Settings at any time. Disconnecting clears the
        stored Google tokens and stops syncing; your stored data stays until
        you delete it. You can also export your data or delete it in Settings.
        To remove Fitnesse&apos;s access from Google&apos;s side as well, use{" "}
        <a href="https://myaccount.google.com/connections">
          Google Account connections
        </a>
        .
      </p>

      <h2>Google Health API Limited Use</h2>
      <p>
        Fitnesse&apos;s use of information received from Google Health API
        will adhere to the Google Health API Developer User Data Policy,
        including the Limited Use requirements.
      </p>
    </article>
  );
}
