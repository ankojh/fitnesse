import type { Readiness } from "../../shared/types";

const BAND_COPY: Record<Readiness["band"], string> = {
  high: "Longer blocks today",
  normal: "Usual blocks today",
  low: "Shorter blocks today",
  very_low: "Much shorter blocks today",
};

export function ReadinessCard({
  readiness,
}: {
  readiness: Readiness | null;
}) {
  return (
    <section className="card readiness-card" aria-labelledby="readiness-title">
      <h2 id="readiness-title">Readiness</h2>
      {readiness === null ? (
        <p>No sleep data for last night yet.</p>
      ) : (
        <>
          <p className="readiness-band">{BAND_COPY[readiness.band]}</p>
          <p className="readiness-summary">
            Readiness {readiness.score} · {readiness.blockMin} min blocks
          </p>
          <ul className="readiness-parts">
            {readiness.parts.map((part) => (
              <li key={part.key}>{part.text}</li>
            ))}
          </ul>
          {readiness.learning && (
            <p className="readiness-learning">
              Learning your normal: {readiness.learning.nights} of{" "}
              {readiness.learning.needed} nights
            </p>
          )}
          <h3>Last night</h3>
          {readiness.overnight.length > 0 ? (
            <ul className="overnight-list">
              {readiness.overnight.map((row) => (
                <li key={row.key}>
                  {row.text}
                  {row.unusual && (
                    <span className="unusual-flag"> Unusual for you</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No overnight values last night.</p>
          )}
          <p className="readiness-note">
            These overnight notes don&apos;t affect your timing.
          </p>
        </>
      )}
    </section>
  );
}
