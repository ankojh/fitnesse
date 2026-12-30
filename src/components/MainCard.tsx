import type { ReactNode } from "react";
import {
  BREAK_LONG_MINUTES,
  MS_PER_MINUTE,
  WALK_SUGGEST_SITTING_MINUTES,
} from "../../shared/constants";
import type { Level, NowView, Settings } from "../../shared/types";
import {
  formatClock,
  formatRemainingText,
  headlineForLevel,
  tickingElapsedMin,
} from "../lib/dashboard";
import { PauseControl } from "./PauseControl";

const LEVEL_COPY: Record<Level, string> = {
  steady: "Steady",
  fading: "Fading",
  break: "Break",
};

function LevelIcon({ level }: { level: Level }) {
  if (level === "steady") {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="M5.2 8.2 7.1 10l3.7-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (level === "fading") {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="M5 8h6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M8 4.5v4.2M8 11.2v.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function LevelBadge({ level }: { level: Level }) {
  return (
    <span className={`level-badge level-badge--${level}`}>
      <LevelIcon level={level} />
      <span>{LEVEL_COPY[level]}</span>
    </span>
  );
}

function breakSuggestion(
  level: Level,
  breakMin: number,
  walkSuggested: boolean,
): string | null {
  if (level !== "fading" && level !== "break") return null;
  const word = walkSuggested ? "walk" : "break";
  const length =
    breakMin === BREAK_LONG_MINUTES
      ? `${breakMin} minute ${word}, or longer if you like`
      : `${breakMin} minute ${word}`;
  return level === "fading"
    ? `Finish your thought. A ${length} would be well timed soon.`
    : `A ${length} would be well timed now.`;
}

export function MainCard({
  view,
  settings,
  serverNow,
  targetMin,
  onTargetMinChange,
  busyAction,
  actionError,
  pauseBusy,
  pauseError,
  onStartBlock,
  onStartBreak,
  onStopSpan,
  onPause,
  freshness,
}: {
  view: NowView;
  settings: Settings;
  serverNow: number;
  targetMin: number;
  onTargetMinChange: (value: number) => void;
  busyAction: string | null;
  actionError: string | null;
  pauseBusy: boolean;
  pauseError: string | null;
  onStartBlock: (targetMin: number) => void;
  onStartBreak: () => void;
  onStopSpan: (id: string) => void;
  onPause: (until: number | null) => void;
  freshness: ReactNode;
}) {
  const timeZone = settings.timeZone ?? "UTC";
  const { state, span, episode, need, signals } = view;
  const walkSuggested =
    signals.sittingMin !== null &&
    signals.sittingMin >= WALK_SUGGEST_SITTING_MINUTES;
  const breakWord = walkSuggested ? "walk" : "break";
  const busy = busyAction !== null;
  const level = need?.level ?? null;
  const breakMin = need?.breakMin ?? 5;
  const suggestion =
    level !== null ? breakSuggestion(level, breakMin, walkSuggested) : null;
  const nudgeShown = view.nudge !== null;

  let eyebrow = "";
  let headline = "Ready when you are";
  let elapsed = 0;
  let target = view.nextTargetMin;
  let autoLabel: string | null = null;
  let remainingMs: number | null = null;
  let levelForDisplay: Level | null = level;
  let actions: ReactNode = null;
  let showProgress = false;

  if (state === "on_break" && span) {
    remainingMs =
      span.startedAt + span.targetMin * MS_PER_MINUTE - serverNow;
    eyebrow = `Break · started ${formatClock(span.startedAt, timeZone)}`;
    headline =
      remainingMs > 0 ? formatRemainingText(remainingMs) : "Break's done when you are";
    levelForDisplay = null;
    actions = (
      <>
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={() => onStartBlock(view.nextTargetMin)}
        >
          {busyAction === "startBlock" ? "Starting…" : "Start next block"}
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy}
          onClick={() => onStopSpan(span.id)}
        >
          {busyAction === "stop" ? "Ending…" : "End break"}
        </button>
      </>
    );
  } else if (state === "working" && span && episode) {
    eyebrow = `Focus block · started ${formatClock(span.startedAt, timeZone)}`;
    headline = level ? headlineForLevel(level) : "Good to keep going";
    elapsed = tickingElapsedMin(episode, serverNow);
    target = episode.targetMin;
    showProgress = true;
    actions = (
      <>
        <button
          type="button"
          className={
            !nudgeShown && (level === "break" || level === "fading")
              ? "button button--primary"
              : "button button--ghost"
          }
          disabled={busy}
          onClick={onStartBreak}
        >
          {busyAction === "startBreak"
            ? "Starting…"
            : `Take a ${breakWord}`}
        </button>
        <button
          type="button"
          className={
            level === "steady"
              ? "button button--primary"
              : "button button--ghost"
          }
          disabled={busy}
          onClick={() => onStopSpan(span.id)}
        >
          {busyAction === "stop" ? "Finishing…" : "Finish block"}
        </button>
      </>
    );
  } else if (episode?.kind === "auto") {
    autoLabel = `Little movement since ${formatClock(episode.startedAt, timeZone)}, as of ${formatClock(episode.asOf, timeZone)}`;
    eyebrow = "Little movement";
    headline = level ? headlineForLevel(level) : "Good to keep going";
    elapsed = episode.elapsedMin;
    target = episode.targetMin;
    showProgress = true;
    actions = (
      <>
        <button
          type="button"
          className={
            level === "break" || level === "fading"
              ? "button button--ghost"
              : "button button--primary"
          }
          disabled={busy}
          onClick={() => onStartBlock(view.nextTargetMin)}
        >
          {busyAction === "startBlock"
            ? "Starting…"
            : view.signals.live
              ? "Start a focus block"
              : "Start a block"}
        </button>
        <button
          type="button"
          className={
            !nudgeShown && (level === "break" || level === "fading")
              ? "button button--primary"
              : "button button--ghost"
          }
          disabled={busy}
          onClick={onStartBreak}
        >
          {busyAction === "startBreak"
            ? "Starting…"
            : `Take a ${breakWord}`}
        </button>
      </>
    );
  } else {
    eyebrow = "Focus";
    headline = "Ready when you are";
    actions = (
      <>
        <div className="target-stepper">
          <button
            type="button"
            className="button button--ghost button--small"
            aria-label="Decrease block length by 5 minutes"
            disabled={busy || targetMin <= 20}
            onClick={() => onTargetMinChange(Math.max(20, targetMin - 5))}
          >
            −
          </button>
          <span className="target-stepper__value" aria-live="off">
            {targetMin} min
          </span>
          <button
            type="button"
            className="button button--ghost button--small"
            aria-label="Increase block length by 5 minutes"
            disabled={busy || targetMin >= 90}
            onClick={() => onTargetMinChange(Math.min(90, targetMin + 5))}
          >
            +
          </button>
        </div>
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={() => onStartBlock(targetMin)}
        >
          {busyAction === "startBlock" ? "Starting…" : "Start a focus block"}
        </button>
      </>
    );
  }

  const progressPercent =
    target > 0 ? Math.min(100, Math.max(0, (elapsed / target) * 100)) : 0;

  return (
    <section className="card main-card" aria-labelledby="main-card-title">
      <p className="main-card__eyebrow">{eyebrow}</p>
      <div className="main-card__headline-row">
        <h2 id="main-card-title" className="main-card__headline">
          {headline}
        </h2>
        {levelForDisplay && <LevelBadge level={levelForDisplay} />}
      </div>
      {autoLabel && <p className="main-card__auto-label">{autoLabel}</p>}
      {suggestion && !nudgeShown && (
        <p className="main-card__suggestion">{suggestion}</p>
      )}
      {showProgress && (
        <>
          <div
            className="main-progress"
            role="progressbar"
            aria-label="Block progress"
            aria-valuemin={0}
            aria-valuemax={target}
            aria-valuenow={Math.min(elapsed, target)}
          >
            <div
              className="main-progress__bar"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <p className="main-card__meta">
            {elapsed} min on task · target {target}
          </p>
        </>
      )}
      {need && need.reasons.length > 0 && !nudgeShown && (
        <ul className="reasons-list">
          {need.reasons.map((reason) => (
            <li key={reason.key}>{reason.text}</li>
          ))}
        </ul>
      )}
      {actionError && (
        <p className="notice" role="status">
          {actionError}
        </p>
      )}
      <div className="main-card__actions">{actions}</div>
      <PauseControl
        pausedUntil={view.pausedUntil}
        settings={settings}
        serverNow={serverNow}
        busy={pauseBusy}
        error={pauseError}
        onPause={onPause}
      />
      <div className="main-card__freshness">{freshness}</div>
    </section>
  );
}
