import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import type { Me, ScopeGroup } from "../shared/types";
import { DisclosureDialog } from "./components/DisclosureDialog";
import { SyncPanel } from "./components/SyncPanel";
import { api, ApiError } from "./lib/api";

const MISSING_GROUP_COPY: Record<
  ScopeGroup,
  { title: string; stops: string }
> = {
  activity: {
    title: "Steps and activity",
    stops:
      "Sitting time and automatic work detection stop working. The timer still works.",
  },
  vitals: {
    title: "Heart rate and vitals",
    stops:
      "Heart-rate body signals, HRV and resting-heart-rate readiness, and unusual-night breathing, oxygen and temperature notes stop working.",
  },
  sleep: {
    title: "Sleep",
    stops: "Sleep readiness and sleep-based block lengths stop working.",
  },
  device: {
    title: "Device",
    stops: "Paired device name and battery details stop updating.",
  },
};

const CONNECT_RESPONSE_COPY: Record<string, string> = {
  connected: "Fitbit data is connected.",
  declined: "You declined. Nothing was changed.",
  wrong_account: "You chose a different Google account.",
  not_linked:
    "This Google Account isn't linked to Google Health yet. Open the Google Health app, sign in with this Google Account, then try again.",
  missing_scope:
    "No health data permission was granted, so nothing was connected.",
  wrong_health_user:
    "That Google Account is linked to a different Fitbit profile, so nothing was changed.",
  failed: "Couldn't finish connecting to Google Health. Try again.",
};

function connectStatusText(connection: Me["connection"]): string {
  if (!connection || connection.status === "none") {
    return "Connect your Fitbit data so Fitnesse can suggest breaks from your own signals.";
  }
  switch (connection.status) {
    case "active":
      return connection.missing.length > 0
        ? "Connected, but some permissions are missing."
        : "Your Fitbit data is connected.";
    case "needs_reauth":
      return "Google Health needs to be reconnected. Until then, syncing is paused.";
    case "not_linked":
      return "Open the Google Health app, sign in with this Google Account, then try again.";
    case "disconnected":
      return "Disconnected. Your stored data stays in Fitnesse until you delete it.";
  }
}

function connectButtonText(connection: Me["connection"]): string {
  if (!connection || connection.status === "none") {
    return "Connect Fitbit data";
  }
  if (connection.status === "active" && connection.missing.length > 0) {
    return "Grant missing permissions";
  }
  if (connection.status === "active") return "Reconnect";
  if (connection.status === "needs_reauth") return "Reconnect";
  if (connection.status === "not_linked") return "Try connecting again";
  return "Connect Fitbit data";
}

function MissingGroups({ groups }: { groups: ScopeGroup[] }) {
  return (
    <div className="missing-groups">
      <h3>Missing permissions</h3>
      <ul>
        {groups.map((group) => (
          <li key={group}>
            <strong>{MISSING_GROUP_COPY[group].title}:</strong>{" "}
            {MISSING_GROUP_COPY[group].stops}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConnectControl({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const connection = me.connection;
  const showMissing =
    connection?.status === "active" && connection.missing.length > 0;

  return (
    <div className="connect-control">
      <p>{connectStatusText(connection)}</p>
      {showMissing && connection && (
        <MissingGroups groups={connection.missing} />
      )}
      <div className="connect-control__actions">
        <button
          type="button"
          className="button button--primary"
          onClick={() => setOpen(true)}
        >
          {connectButtonText(connection)}
        </button>
      </div>
      <DisclosureDialog
        open={open}
        onClose={() => setOpen(false)}
        onAgree={() => {
          window.location.assign("/api/connect/start");
        }}
      />
    </div>
  );
}

export function SignedOutPage({ me }: { me: Me }) {
  const location = useLocation();
  const result = new URLSearchParams(location.search).get("signin");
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

export function HomePage({ me }: { me: Me }) {
  if (me.mode === "demo") {
    return (
      <section>
        <h1>Now</h1>
        <p className="placeholder">
          Your break suggestions will appear here.
        </p>
        <p className="demo-note">
          Demo mode uses generated data on this computer. Google sign-in and
          Fitbit connection are turned off in demo mode.
        </p>
        <SyncPanel mode="demo" />
      </section>
    );
  }

  const fullyConnected =
    me.connection?.status === "active" &&
    me.connection.missing.length === 0;

  return (
    <section>
      <h1>Now</h1>
      <p className="placeholder">
        Your break suggestions will appear here.
      </p>
      <section className="card">
        <h2>
          {fullyConnected
            ? "Fitbit data connected"
            : "Connect your Fitbit data"}
        </h2>
        <ConnectControl me={me} />
      </section>
      <SyncPanel mode="live" />
    </section>
  );
}

export function PatternsPage() {
  return (
    <section>
      <h1>Patterns</h1>
      <p className="placeholder">
        Patterns from your check-ins will appear here.
      </p>
    </section>
  );
}

export function SettingsPage({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const [disconnectError, setDisconnectError] = useState<string | null>(
    null,
  );
  const [showConnectionsLink, setShowConnectionsLink] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const connectResult = new URLSearchParams(location.search).get(
    "connect",
  );
  const resultMessage = connectResult
    ? CONNECT_RESPONSE_COPY[connectResult]
    : undefined;

  if (me.mode === "demo") {
    return (
      <section>
        <h1>Settings</h1>
        <p className="demo-note">
          Google sign-in and Fitbit connection are turned off in demo mode
          because demo mode runs on generated data on localhost.
        </p>
      </section>
    );
  }

  const connection = me.connection;
  const canDisconnect =
    connection !== null &&
    connection.status !== "none" &&
    connection.status !== "disconnected";

  async function handleDisconnect() {
    setDisconnecting(true);
    setDisconnectError(null);
    setShowConnectionsLink(false);
    try {
      const next = await api.disconnect();
      queryClient.setQueryData<Me>(["me"], next);
    } catch (error) {
      if (error instanceof ApiError && error.code === "revoke_failed") {
        setDisconnectError(
          "Fitnesse disconnected locally, but Google could not be told. Remove Fitnesse's access at",
        );
        setShowConnectionsLink(true);
        void queryClient.invalidateQueries({ queryKey: ["me"] });
      } else {
        setDisconnectError("Couldn't disconnect. Try again.");
      }
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <section>
      <h1>Settings</h1>
      {resultMessage && (
        <p
          className={
            connectResult === "connected" ? "notice notice--good" : "notice"
          }
          role="status"
        >
          {resultMessage}
        </p>
      )}
      <section className="card">
        <h2>Connect your Fitbit data</h2>
        <ConnectControl me={me} />
        {canDisconnect && (
          <div className="connect-control__disconnect">
            <button
              type="button"
              className="button button--ghost"
              disabled={disconnecting}
              onClick={() => {
                void handleDisconnect();
              }}
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        )}
        {disconnectError && (
          <p className="notice" role="status">
            {disconnectError}{" "}
            {showConnectionsLink && (
              <a
                href="https://myaccount.google.com/connections"
                rel="noreferrer"
              >
                myaccount.google.com/connections
              </a>
            )}
          </p>
        )}
      </section>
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
        Minute-level data is kept for 30 days and pruned daily. Everything
        else — settings, sleep, check-ins, spans, nudges, push subscriptions
        and connection details — is kept for up to 400 days. Sign-in sessions
        last 30 days, and OAuth state expires after 10 minutes.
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
