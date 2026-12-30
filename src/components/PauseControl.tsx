import {
  MS_PER_HOUR,
  PAUSE_SHORT_HOURS,
} from "../../shared/constants";
import type { Settings } from "../../shared/types";
import {
  formatClockDay,
  nextShiftStartAfter,
} from "../lib/dashboard";

export function PauseControl({
  pausedUntil,
  settings,
  serverNow,
  busy,
  error,
  onPause,
}: {
  pausedUntil: number | null;
  settings: Settings;
  serverNow: number;
  busy: boolean;
  error: string | null;
  onPause: (until: number | null) => void;
}) {
  const timeZone = settings.timeZone ?? "UTC";
  if (pausedUntil !== null) {
    return (
      <div className="pause-control">
        <p className="pause-control__status">
          Suggestions paused until{" "}
          {formatClockDay(pausedUntil, timeZone, serverNow)}.
        </p>
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={busy}
          onClick={() => onPause(null)}
        >
          End pause
        </button>
        {error && <p className="field-error">{error}</p>}
      </div>
    );
  }
  const nextShift = nextShiftStartAfter(serverNow, settings);
  return (
    <div className="pause-control">
      <details className="pause-menu">
        <summary className="button button--ghost button--small">
          Pause suggestions
        </summary>
        <div className="pause-menu__actions">
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={busy}
            onClick={() => onPause(serverNow + PAUSE_SHORT_HOURS * MS_PER_HOUR)}
          >
            For 1 hour
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={busy || nextShift === null}
            onClick={() => {
              if (nextShift !== null) onPause(nextShift);
            }}
          >
            Until next shift
            {nextShift !== null
              ? ` (${formatClockDay(nextShift, timeZone, serverNow)})`
              : ""}
          </button>
        </div>
      </details>
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}
