import { useEffect, useRef } from "react";

export interface DisclosureDialogProps {
  open: boolean;
  onClose: () => void;
  onAgree: () => void;
}

export function DisclosureDialog({
  open,
  onClose,
  onAgree,
}: DisclosureDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      if (open) onClose();
    };
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, [open, onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      aria-labelledby="disclosure-title"
    >
      <div className="dialog__content">
        <h2 id="disclosure-title">Before you connect Fitbit data</h2>
        <p>
          Fitnesse needs read-only access to your Google Health data to
          suggest breaks. You choose whether to continue.
        </p>
        <h3>What is read</h3>
        <p>
          Steps and activity, heart rate, heart-rate variability, resting
          heart rate, breathing rate, blood oxygen, skin temperature, sleep,
          and paired device name and battery.
        </p>
        <h3>What it is used for</h3>
        <p>
          Only to suggest when to take a break and to show your own patterns.
          It is not used for advertising, sold, or shared for any other
          purpose.
        </p>
        <h3>Where it is stored</h3>
        <p>
          In Cloudflare D1, the database for this Cloudflare Worker. Google
          tokens are encrypted before they are stored.
        </p>
        <h3>Who else receives anything</h3>
        <p>
          Push services receive only fixed message text and an id — never
          health information or numbers. No one else receives your data.
        </p>
        <h3>How long it is kept</h3>
        <p>
          Minutes are kept 30 days. Nights, spans, check-ins and nudges are
          kept 400 days. Settings, connection details, the baseline and push
          subscriptions stay until you disconnect, remove the device or delete
          the data, whichever applies. After deletion, Cloudflare D1&apos;s
          own recovery window can retain deleted data for up to 7 days on the
          free plan (30 days on paid plans).
        </p>
        <h3>Disconnecting, export and deletion</h3>
        <p>
          You can disconnect at any time in Settings. Disconnecting clears
          stored Google tokens and stops syncing; your data stays until you
          delete it. You can export or delete your data there too, or remove
          access at{" "}
          <a
            href="https://myaccount.google.com/connections"
            rel="noreferrer"
          >
            Google Account connections
          </a>
          . The full details are on the{" "}
          <a href="/privacy">privacy page</a>.
        </p>
        <p className="dialog__limited-use">
          Fitnesse&apos;s use of information received from Google Health API
          will adhere to the Google Health API Developer User Data Policy,
          including the Limited Use requirements.
        </p>
        <div className="dialog__actions">
          <button
            type="button"
            className="button button--ghost"
            onClick={onClose}
          >
            Not now
          </button>
          <button
            type="button"
            className="button button--primary"
            onClick={onAgree}
          >
            Agree and continue
          </button>
        </div>
      </div>
    </dialog>
  );
}
