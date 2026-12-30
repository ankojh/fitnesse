import { useState } from "react";
import type { Me, ScopeGroup } from "../../shared/types";
import { DisclosureDialog } from "./DisclosureDialog";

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

export const CONNECT_RESPONSE_COPY: Record<string, string> = {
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

export function ConnectControl({ me }: { me: Me }) {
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
