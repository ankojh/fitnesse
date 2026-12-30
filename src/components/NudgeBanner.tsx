import type { Reason } from "../../shared/types";

export type NudgeAnswer = "taken" | "snoozed" | "flow" | "dismissed";

export function NudgeBanner({
  nudge,
  reasons,
  busy,
  onAnswer,
}: {
  nudge: { id: string; plannedMin: number; at: number };
  reasons: readonly Reason[];
  busy: boolean;
  onAnswer: (action: NudgeAnswer) => void;
}) {
  return (
    <section
      className="card nudge-banner"
      aria-labelledby="nudge-banner-title"
    >
      <p className="main-card__eyebrow">A nudge</p>
      <h2 id="nudge-banner-title">Ready for a short break?</h2>
      {reasons.length > 0 ? (
        <ul className="reasons-list nudge-banner__reasons">
          {reasons.map((reason) => (
            <li key={reason.key}>{reason.text}</li>
          ))}
        </ul>
      ) : (
        <p className="nudge-banner__text">
          A {nudge.plannedMin} minute break would be well timed now.
        </p>
      )}
      <div className="nudge-banner__actions">
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={() => onAnswer("taken")}
        >
          Take a break
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy}
          onClick={() => onAnswer("snoozed")}
        >
          10 more min
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy}
          onClick={() => onAnswer("flow")}
        >
          I&apos;m in the flow
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy}
          onClick={() => onAnswer("dismissed")}
        >
          Not now
        </button>
      </div>
    </section>
  );
}
