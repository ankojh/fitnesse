import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  MS_PER_DAY,
  PATTERNS_COMPARISON_MIN,
  PATTERNS_DISMISS_DAYS,
} from "../../shared/constants";
import type { Bucket, Me, PatternsView } from "../../shared/types";
import { api, ApiError } from "../lib/api";

const DISMISS_KEY = "fitnesse.suggestionDismissed";

function readDismissed(): number | null {
  try {
    const raw = window.localStorage.getItem(DISMISS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "number") return parsed;
    if (
      parsed &&
      typeof parsed === "object" &&
      "until" in parsed &&
      typeof (parsed as { until?: unknown }).until === "number"
    ) {
      return (parsed as { until: number }).until;
    }
    return null;
  } catch {
    return null;
  }
}

function formatMedian(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function bucketSentence(
  kind: "time" | "elapsed" | "sleep",
  buckets: readonly Bucket[],
  sleep?: { short: Bucket; other: Bucket },
): string {
  if (kind === "sleep" && sleep) {
    if (sleep.short.median === null || sleep.other.median === null) {
      return "Not enough check-ins on both sides of short sleep yet to compare.";
    }
    if (sleep.short.median < sleep.other.median) {
      return "Your focus tends to be lower after short sleep than on other nights.";
    }
    if (sleep.short.median > sleep.other.median) {
      return "Your focus tends to be higher after short sleep than on other nights.";
    }
    return "Your focus tends to be similar after short sleep and on other nights.";
  }
  const eligible = buckets.filter(
    (bucket) =>
      bucket.median !== null && bucket.n >= PATTERNS_COMPARISON_MIN,
  );
  if (eligible.length < 2) {
    return kind === "time"
      ? "Not enough check-ins across times of day yet to compare."
      : "Not enough check-ins at different times into a block yet to compare.";
  }
  const highest = eligible.reduce((best, bucket) =>
    (bucket.median as number) > (best.median as number) ? bucket : best,
  );
  const lowest = eligible.reduce((best, bucket) =>
    (bucket.median as number) < (best.median as number) ? bucket : best,
  );
  if (highest.median === lowest.median) {
    return kind === "time"
      ? "Your focus tends to be similar across times of day."
      : "Your focus tends to be similar at different times into a block.";
  }
  if (kind === "time") {
    return `Your focus tends to be highest in the ${highest.label} hours and lowest in the ${lowest.label} hours.`;
  }
  return `Your focus tends to be highest ${highest.label} into a block and lowest ${lowest.label} into a block.`;
}

function BucketBars({ buckets }: { buckets: readonly Bucket[] }) {
  return (
    <div className="patterns-bars">
      {buckets.map((bucket) => {
        const median = bucket.median;
        const tooltip =
          median !== null
            ? `${bucket.label}: median focus ${formatMedian(median)} from ${bucket.n} check-ins`
            : `${bucket.label}: needs ${bucket.needed} more check-ins`;
        return (
          <div
            key={bucket.label}
            className="patterns-bar"
            title={tooltip}
          >
            <span className="patterns-bar__label">
              {bucket.label}{" "}
              <span className="patterns-bar__count">
                {bucket.n}
              </span>
            </span>
            {median !== null ? (
              <>
                <span className="patterns-bar__track" aria-hidden="true">
                  <span
                    className="patterns-bar__fill"
                    style={{
                      width: `${Math.max(
                        4,
                        Math.min(100, (median / 5) * 100),
                      )}%`,
                    }}
                  />
                </span>
                <span className="patterns-bar__value">
                  {formatMedian(median)}
                </span>
              </>
            ) : (
              <span className="patterns-bar__need">
                Needs {bucket.needed} more{" "}
                {bucket.needed === 1 ? "check-in" : "check-ins"}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SuggestionCard({
  suggestion,
  onNotice,
}: {
  suggestion: NonNullable<PatternsView["suggestion"]>;
  onNotice: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [dismissedUntil, setDismissedUntil] = useState<number | null>(
    () => readDismissed(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggestedMin = suggestion.baseBlockMin;

  if (dismissedUntil !== null && dismissedUntil > Date.now()) {
    return null;
  }

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const settings = await api.patchSettings({
        baseBlockMin: suggestedMin,
      });
      queryClient.setQueryData<Me>(["me"], (old) =>
        old ? { ...old, settings } : old,
      );
      onNotice(`Block length updated to ${suggestedMin} minutes.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["patterns"] }),
        queryClient.invalidateQueries({ queryKey: ["now"] }),
        queryClient.invalidateQueries({ queryKey: ["day"] }),
      ]);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't update the block length. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function dismiss() {
    const until = Date.now() + PATTERNS_DISMISS_DAYS * MS_PER_DAY;
    try {
      window.localStorage.setItem(
        DISMISS_KEY,
        JSON.stringify({ until }),
      );
    } catch {
      // Still hide it for this view.
    }
    setDismissedUntil(until);
    onNotice("Suggestion dismissed for 30 days.");
  }

  return (
    <section className="card patterns-suggestion" aria-labelledby="suggestion-title">
      <h2 id="suggestion-title">A possible change</h2>
      <p className="patterns-finding__sentence">{suggestion.text}</p>
      <div className="patterns-suggestion__actions">
        <button
          type="button"
          className="button button--primary button--small"
          disabled={busy}
          onClick={() => {
            void accept();
          }}
        >
          {busy ? "Saving…" : `Accept ${suggestedMin}-minute blocks`}
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={busy}
          onClick={dismiss}
        >
          Dismiss
        </button>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function PatternsPage() {
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(
    null,
  );
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["patterns"],
    queryFn: api.getPatterns,
    refetchOnWindowFocus: false,
  });

  if (!data) {
    return (
      <section className="patterns-page">
        <h1>Patterns</h1>
        <p className="patterns-disclaimer">
          These are patterns in your own check-ins, not a medical assessment.
        </p>
        {isError ? (
          <div role="alert">
            <p>Couldn&apos;t load patterns. Check your connection and try again.</p>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() => {
                void refetch();
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <p className="placeholder">
            {isLoading ? "Loading patterns…" : "No patterns yet."}
          </p>
        )}
      </section>
    );
  }

  const { breaks } = data;

  return (
    <section className="patterns-page">
      <h1>Patterns</h1>
      <p className="patterns-disclaimer">
        These are patterns in your own check-ins, not a medical assessment.
      </p>
      {suggestionNotice && (
        <p className="notice notice--good" role="status">
          {suggestionNotice}
        </p>
      )}

      {data.checkins === 0 ? (
        <section className="card patterns-empty">
          <h2>What will appear here</h2>
          <p>
            You have no check-ins in the last 60 days. As you rate your focus
            during or right after focus blocks, Fitnesse will show patterns
            from your own check-ins:
          </p>
          <ul>
            <li>focus at different times of day;</li>
            <li>focus at different times into a block;</li>
            <li>focus after short sleep compared with other nights;</li>
            <li>how focus tends to change after a break.</li>
          </ul>
          <p>
            Open the Now page and tap a number in the check-in card while you
            work. Groups need at least 5 check-ins, and comparisons need at
            least 8 on each side or 8 break pairs before anything is shown.
          </p>
        </section>
      ) : (
        <>
          {data.suggestion && (
            <SuggestionCard
              suggestion={data.suggestion}
              onNotice={setSuggestionNotice}
            />
          )}

          <section className="card patterns-finding" aria-labelledby="patterns-time-title">
            <h2 id="patterns-time-title">Time of day</h2>
            <p className="patterns-finding__sentence">
              {bucketSentence("time", data.byTime)}
            </p>
            <BucketBars buckets={data.byTime} />
          </section>

          <section className="card patterns-finding" aria-labelledby="patterns-elapsed-title">
            <h2 id="patterns-elapsed-title">Time into a block</h2>
            <p className="patterns-finding__sentence">
              {bucketSentence("elapsed", data.byElapsed)}
            </p>
            <BucketBars buckets={data.byElapsed} />
          </section>

          <section className="card patterns-finding" aria-labelledby="patterns-sleep-title">
            <h2 id="patterns-sleep-title">Short sleep</h2>
            <p className="patterns-finding__sentence">
              {bucketSentence("sleep", [], data.sleep)}
            </p>
            <BucketBars buckets={[data.sleep.short, data.sleep.other]} />
          </section>

          <section className="card patterns-finding" aria-labelledby="patterns-break-title">
            <h2 id="patterns-break-title">After a break</h2>
            <p className="patterns-finding__sentence">
              {breaks.change !== null
                ? `After a break, focus tends to be ${
                    breaks.change > 0
                      ? `higher by ${Math.abs(breaks.change).toFixed(1)} points`
                      : breaks.change < 0
                        ? `lower by ${Math.abs(breaks.change).toFixed(1)} points`
                        : "about the same"
                  } on average (${breaks.pairs} check-in pairs).`
                : "Not enough break pairs yet to compare focus before and after a break."}
            </p>
            {breaks.change === null ? (
              <p className="patterns-chart__need">
                Needs {breaks.needed} more{" "}
                {breaks.needed === 1 ? "break pair" : "break pairs"}
              </p>
            ) : (
              <div className="patterns-breaks">
                <span className="patterns-breaks__value">
                  {breaks.change > 0 ? "+" : ""}
                  {breaks.change.toFixed(1)}
                </span>
                <span className="patterns-breaks__label">
                  change in focus · {breaks.pairs} pairs
                </span>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
