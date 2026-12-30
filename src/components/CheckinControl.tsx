import { useEffect, useState } from "react";
import { api } from "../lib/api";

const FOCUS_OPTIONS = [
  { value: 1, label: "Scattered" },
  { value: 2, label: "Wavering" },
  { value: 3, label: "Okay" },
  { value: 4, label: "Focused" },
  { value: 5, label: "Locked in" },
] as const;

export function CheckinControl({
  spanId,
  heading = "How's your focus?",
  onSaved,
}: {
  spanId?: string;
  heading?: string;
  onSaved?: () => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [status, setStatus] = useState<
    "idle" | "sending" | "saved" | "failed"
  >("idle");
  const [savedId, setSavedId] = useState<string | null>(null);
  const [undoSeconds, setUndoSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);

  useEffect(() => {
    if (status !== "saved" || undoSeconds <= 0) return;
    const timer = window.setTimeout(
      () => setUndoSeconds((seconds) => Math.max(0, seconds - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [status, undoSeconds]);

  async function send(focus: number, id: string) {
    setStatus("sending");
    setError(null);
    setUndoError(null);
    try {
      await api.postCheckin({
        id,
        focus,
        ...(spanId ? { spanId } : {}),
      });
      setSavedId(id);
      setStatus("saved");
      setUndoSeconds(10);
      onSaved?.();
    } catch {
      setStatus("failed");
      setError("Couldn't save. Check your connection and try again.");
    }
  }

  async function undo() {
    if (!savedId) return;
    setUndoError(null);
    try {
      await api.deleteCheckin(savedId);
      setStatus("idle");
      setSelected(null);
      setSavedId(null);
      setUndoSeconds(0);
      onSaved?.();
    } catch {
      setUndoError("Couldn't undo. Try again.");
    }
  }

  return (
    <section className="card checkin-card" aria-labelledby="checkin-title">
      <h2 id="checkin-title">{heading}</h2>
      <div className="checkin-buttons" role="group" aria-label="Focus check-in">
        {FOCUS_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={
              selected === option.value
                ? "checkin-button checkin-button--selected"
                : "checkin-button"
            }
            aria-pressed={selected === option.value}
            disabled={status === "sending"}
            onClick={() => {
              const id = crypto.randomUUID();
              setSelected(option.value);
              setPendingId(id);
              setSavedId(null);
              setUndoSeconds(0);
              void send(option.value, id);
            }}
          >
            <span className="checkin-button__number">{option.value}</span>
            <span className="checkin-button__label">{option.label}</span>
          </button>
        ))}
      </div>
      <div className="checkin-status">
        {status === "sending" && <p>Checking in…</p>}
        {status === "saved" && (
          <p className="checkin-saved" role="status">
            Saved
          </p>
        )}
        {status === "failed" && selected !== null && pendingId && (
          <div className="checkin-failed" role="status">
            <p>{error}</p>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() => {
                void send(selected, pendingId);
              }}
            >
              Try again
            </button>
          </div>
        )}
        {status === "saved" && savedId && undoSeconds > 0 && (
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => {
              void undo();
            }}
          >
            Undo ({undoSeconds}s)
          </button>
        )}
        {undoError && <p className="field-error">{undoError}</p>}
      </div>
    </section>
  );
}
