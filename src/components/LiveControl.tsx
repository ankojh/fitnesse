import { useEffect, useState } from "react";
import {
  LIVE_NO_BEAT_PANEL_MINUTES,
  LIVE_SIGNAL_STALE_SECONDS,
} from "../../shared/constants";
import { useLive } from "../live/LiveProvider";

export function LiveControl() {
  const live = useLive();
  const [expanded, setExpanded] = useState(false);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    if (live.status === "idle") return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live.status]);

  if (!live.supported) {
    return (
      <div className="live-control live-control--unsupported">
        <span className="live-control__label">Live</span>
        <span className="live-control__note">
          Live heart rate needs Chrome or Edge on a computer or Android, not
          an iPhone or iPad.
        </span>
      </div>
    );
  }

  const liveActive = live.status === "live";
  const signalAge =
    live.lastHrAt !== null
      ? clock - live.lastHrAt
      : live.liveSinceDevice !== null
        ? clock - live.liveSinceDevice
        : null;
  const freshSignal =
    live.currentHr !== null &&
    live.lastHrAt !== null &&
    clock - live.lastHrAt <= LIVE_SIGNAL_STALE_SECONDS * 1000;
  const noSignal =
    liveActive &&
    signalAge !== null &&
    signalAge > LIVE_SIGNAL_STALE_SECONDS * 1000;
  const noBeatTiming =
    liveActive &&
    !live.hasBeatTiming &&
    live.liveSinceDevice !== null &&
    clock - live.liveSinceDevice >=
      LIVE_NO_BEAT_PANEL_MINUTES * 60_000;

  return (
    <div className="live-control">
      <div className="live-control__bar">
        <span className="live-control__label">Live</span>
        {liveActive && (
          <>
            {live.fakeBand && (
              <span className="live-control__fake">Fake band (demo)</span>
            )}
            {freshSignal && live.currentHr !== null && (
              <span className="live-control__bpm">
                <strong>{Math.round(live.currentHr)}</strong> bpm
              </span>
            )}
            {noSignal && (
              <span className="live-control__no-signal">No signal</span>
            )}
            {live.hasBeatTiming ? (
              <>
                <span>
                  HRV{" "}
                  {live.latestRmssd !== null
                    ? `${Math.round(live.latestRmssd)} ms`
                    : "collecting"}
                </span>
                <span>
                  Estimated breathing{" "}
                  {live.latestResp !== null
                    ? `${live.latestResp.toFixed(1)} a minute`
                    : "collecting"}
                </span>
              </>
            ) : noBeatTiming ? (
              <span className="live-control__note">
                Your band shares heart rate only, so live HRV and breathing
                aren&apos;t available.
              </span>
            ) : null}
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={live.disconnect}
            >
              Disconnect
            </button>
          </>
        )}
        {live.status === "connecting" && (
          <>
            <span>Connecting…</span>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={live.disconnect}
            >
              Disconnect
            </button>
          </>
        )}
        {live.status === "reconnecting" && (
          <>
            <span>
              Reconnecting…
              {live.nextRetryAt !== null &&
              live.nextRetryAt > clock
                ? ` (${Math.ceil((live.nextRetryAt - clock) / 1000)} s)`
                : ""}
            </span>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={live.disconnect}
            >
              Disconnect
            </button>
          </>
        )}
        {live.status === "reconnect" && (
          <>
            <span>Live connection lost.</span>
            <button
              type="button"
              className="button button--primary button--small"
              onClick={() => {
                void live.reconnect();
              }}
            >
              Reconnect
            </button>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={live.disconnect}
            >
              Disconnect
            </button>
          </>
        )}
        {live.status === "idle" && (
          <>
            {live.error && (
              <span className="field-error" role="status">
                {live.error}
              </span>
            )}
            <button
              type="button"
              className="button button--ghost button--small"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "Hide" : "Connect a band"}
            </button>
          </>
        )}
      </div>

      {live.status === "idle" && expanded && (
        <div className="live-control__panel">
          <p>
            In the Google Health app, tap the device, then{" "}
            <strong>Share heart rate</strong>. Turn on{" "}
            <strong>Always visible</strong> if it should reconnect by itself.
            Keep this tab open, and expect more band battery use.
          </p>
          <p>
            Your browser may pause a hidden tab. The timer and normal sync
            carry on regardless.
          </p>
          {live.fakeBand && (
            <p className="field-help">
              Demo fake band: it runs through the same parser and minute
              aggregator as a real band.
            </p>
          )}
          <button
            type="button"
            className="button button--primary button--small"
            onClick={() => {
              void live.connect();
            }}
          >
            Connect live heart rate
          </button>
        </div>
      )}

      {live.status === "reconnect" && live.error && (
        <p className="live-control__error field-error" role="status">
          {live.error}
        </p>
      )}
    </div>
  );
}
