import { useEffect, useState } from "react";
import { SETTINGS_LIMITS } from "../../shared/constants";
import type { PushState, Settings } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import {
  enableBrowserPush,
  forgetPushDeviceId,
  iosSupportsWebPush,
  isIosDevice,
  isPushSupported,
  isStandaloneDisplay,
  notificationPermission,
  rememberPushDeviceId,
  storedPushDeviceId,
} from "../lib/push";

function formatDeviceDate(ms: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(ms));
}

export function PushSettings({
  settings,
  savingField,
  fieldErrors,
  onSaveSettings,
}: {
  settings: Settings;
  savingField: string | null;
  fieldErrors: Record<string, string | undefined>;
  onSaveSettings: (
    field: string,
    patch: Partial<Settings>,
  ) => Promise<boolean>;
}) {
  const [pushState, setPushState] = useState<PushState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [permission, setPermission] = useState<
    NotificationPermission | "unsupported"
  >(() => notificationPermission());
  const [enabling, setEnabling] = useState(false);
  const [busyDevice, setBusyDevice] = useState<{
    id: string;
    kind: "test" | "remove";
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [maxNudges, setMaxNudges] = useState(
    String(settings.maxNudgesPerDay),
  );
  const [maxError, setMaxError] = useState<string | null>(null);
  const [testUntil, setTestUntil] = useState<Record<string, number>>({});
  const [clock, setClock] = useState(() => Date.now());
  const [storedDeviceId, setStoredDeviceId] = useState<string | null>(() =>
    storedPushDeviceId(),
  );

  useEffect(() => {
    setMaxNudges(String(settings.maxNudgesPerDay));
  }, [settings.maxNudgesPerDay]);

  async function refreshPush(showLoading = false): Promise<void> {
    if (showLoading) setLoading(true);
    try {
      const next = await api.getPush();
      setPushState(next);
      setLoadError(null);
    } catch (caught) {
      setLoadError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't load push settings. Check your connection and try again.",
      );
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    void refreshPush(true);
  }, []);

  useEffect(() => {
    const active = Object.values(testUntil).some((until) => until > clock);
    if (!active) return;
    const timer = window.setTimeout(() => setClock(Date.now()), 500);
    return () => window.clearTimeout(timer);
  }, [testUntil, clock]);

  async function handleEnable() {
    if (!pushState?.publicKey) return;
    setEnabling(true);
    setError(null);
    setMessage(null);
    try {
      const result = await enableBrowserPush(pushState.publicKey);
      setPermission(notificationPermission());
      if (result.status === "denied") {
        return;
      }
      if (result.status === "dismissed") {
        setError("Notification permission wasn't granted.");
        return;
      }
      const saved = await api.subscribePush(result.subscription);
      rememberPushDeviceId(saved.id);
      setStoredDeviceId(saved.id);
      await refreshPush();
      setMessage("This device is set up for nudges.");
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't set up notifications on this device.",
      );
    } finally {
      setEnabling(false);
    }
  }

  async function handleRemove(id: string) {
    setBusyDevice({ id, kind: "remove" });
    setError(null);
    setMessage(null);
    try {
      await api.deletePush(id);
      if (storedDeviceId === id) {
        forgetPushDeviceId();
        setStoredDeviceId(null);
      }
      await refreshPush();
      setMessage("Device removed.");
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't remove this device. Try again.",
      );
    } finally {
      setBusyDevice(null);
    }
  }

  async function handleTest(id: string) {
    const now = Date.now();
    setBusyDevice({ id, kind: "test" });
    setError(null);
    setMessage(null);
    setTestUntil((current) => ({ ...current, [id]: now + 30_000 }));
    setClock(now);
    try {
      await api.testPush(id);
      setMessage("Test notification sent.");
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Couldn't send a test notification. Try again.",
      );
      await refreshPush();
    } finally {
      setBusyDevice(null);
    }
  }

  function handleSaveMax() {
    const value = Number(maxNudges);
    const limits = SETTINGS_LIMITS.maxNudgesPerDay;
    if (!Number.isInteger(value) || value < limits.min || value > limits.max) {
      setMaxError(
        `Maximum nudges must be a whole number from ${limits.min} to ${limits.max}.`,
      );
      return;
    }
    setMaxError(null);
    void onSaveSettings("maxNudgesPerDay", { maxNudgesPerDay: value });
  }

  const pushSupported = isPushSupported();
  const ios = isIosDevice();
  const standalone = isStandaloneDisplay();
  const iosCurrent = iosSupportsWebPush();
  const publicKey = pushState?.publicKey ?? null;
  const devices = pushState?.devices ?? [];
  const needsIosInstall = ios && !standalone;
  const needsIosUpdate = ios && !iosCurrent;
  const blocked = permission === "denied";
  const thisDeviceListed =
    storedDeviceId !== null &&
    devices.some((device) => device.id === storedDeviceId);
  const saveMaxError =
    maxError ?? fieldErrors.maxNudgesPerDay ?? undefined;

  return (
    <div className="push-settings">
      <p className="field-help">
        Nudges come from the app in this browser and, when set up, as push
        notifications on your devices. Push notifications never contain health
        data.
      </p>

      <div className="settings-field">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={settings.nudgesEnabled}
            disabled={savingField !== null}
            onChange={(event) => {
              void onSaveSettings("nudgesEnabled", {
                nudgesEnabled: event.target.checked,
              });
            }}
          />
          <span>Send break nudges</span>
        </label>
        <p className="field-help">
          Turn nudges on or off for all devices.
        </p>
        {fieldErrors.nudgesEnabled && (
          <p className="field-error" role="alert">
            {fieldErrors.nudgesEnabled}
          </p>
        )}
      </div>

      <div className="settings-field">
        <label htmlFor="max-nudges-per-day">
          Maximum nudges in 24 hours
        </label>
        <div className="settings-field__row">
          <input
            id="max-nudges-per-day"
            type="number"
            min={SETTINGS_LIMITS.maxNudgesPerDay.min}
            max={SETTINGS_LIMITS.maxNudgesPerDay.max}
            step={1}
            value={maxNudges}
            onChange={(event) => setMaxNudges(event.target.value)}
          />
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={savingField !== null}
            onClick={handleSaveMax}
          >
            {savingField === "maxNudgesPerDay"
              ? "Saving…"
              : "Save maximum"}
          </button>
        </div>
        <p className="field-help">1 to 20 in any 24 hours.</p>
        {saveMaxError && (
          <p className="field-error" role="alert">
            {saveMaxError}
          </p>
        )}
      </div>

      <div className="settings-field push-settings__device">
        <h3>This device</h3>
        {loading && <p className="placeholder">Loading push settings…</p>}
        {!loading && loadError && (
          <p className="notice" role="status">
            {loadError}
          </p>
        )}
        {!loading && !loadError && pushState && publicKey === null && (
          <p className="notice">
            Push notifications aren&apos;t set up on this server yet. In-app
            nudges still work.
          </p>
        )}
        {!loading && !loadError && publicKey !== null && needsIosUpdate && (
          <p className="notice">
            Push notifications on iPhone and iPad need iOS 16.4 or later.
            Update the device, then add Fitnesse to your Home Screen.
          </p>
        )}
        {!loading &&
          !loadError &&
          publicKey !== null &&
          !needsIosUpdate &&
          needsIosInstall && (
            <p className="notice">
              On iPhone and iPad, push notifications work only after adding
              Fitnesse to the Home Screen. Tap Share, choose Add to Home
              Screen, then open Fitnesse from your Home Screen.
            </p>
          )}
        {!loading &&
          !loadError &&
          publicKey !== null &&
          !needsIosUpdate &&
          !needsIosInstall &&
          !pushSupported && (
            <p className="notice">
              This browser doesn&apos;t support push notifications.
            </p>
          )}
        {!loading &&
          !loadError &&
          publicKey !== null &&
          !needsIosUpdate &&
          !needsIosInstall &&
          pushSupported &&
          blocked && (
            <p className="notice">
              Notifications are blocked for this site. To unblock them, open
              your browser&apos;s site settings from the icon next to the
              address, allow notifications for this site, then reload this
              page.
            </p>
          )}
        {!loading &&
          !loadError &&
          publicKey !== null &&
          !needsIosUpdate &&
          !needsIosInstall &&
          pushSupported &&
          !blocked &&
          thisDeviceListed && (
            <p className="notice notice--good">
              Notifications are enabled on this device.
            </p>
          )}
        {!loading &&
          !loadError &&
          publicKey !== null &&
          !needsIosUpdate &&
          !needsIosInstall &&
          pushSupported &&
          !blocked &&
          !thisDeviceListed && (
            <div className="push-settings__enable">
              <button
                type="button"
                className="button button--primary button--small"
                disabled={enabling}
                onClick={() => {
                  void handleEnable();
                }}
              >
                {enabling ? "Enabling…" : "Enable on this device"}
              </button>
              <p className="field-help">
                The browser asks for notification permission when you click.
              </p>
            </div>
          )}
        {message && (
          <p className="notice notice--good" role="status">
            {message}
          </p>
        )}
        {error && (
          <p className="notice" role="status">
            {error}
          </p>
        )}
      </div>

      <div className="settings-field">
        <h3>Devices</h3>
        {!loading && !loadError && devices.length === 0 && (
          <p className="field-help">No devices are set up yet.</p>
        )}
        {devices.length > 0 && (
          <ul className="push-device-list">
            {devices.map((device) => {
              const until = testUntil[device.id] ?? 0;
              const remainingMs = Math.max(0, until - clock);
              const cooling = remainingMs > 0;
              const busy = busyDevice !== null;
              const testing =
                busyDevice?.id === device.id && busyDevice.kind === "test";
              const removing =
                busyDevice?.id === device.id && busyDevice.kind === "remove";
              const testDisabled =
                busy || cooling || publicKey === null;
              const isThisDevice = storedDeviceId === device.id;
              return (
                <li key={device.id} className="push-device">
                  <div className="push-device__info">
                    <div className="push-device__title">
                      <strong>{device.label || "Device"}</strong>
                      {isThisDevice && (
                        <span className="push-device__badge">
                          This device
                        </span>
                      )}
                    </div>
                    <span>
                      Added {formatDeviceDate(device.createdAt)}
                      {device.lastOkAt !== null
                        ? ` · Last delivered ${formatDeviceDate(device.lastOkAt)}`
                        : " · No delivery yet"}
                    </span>
                  </div>
                  <div className="push-device__actions">
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={testDisabled}
                      onClick={() => {
                        void handleTest(device.id);
                      }}
                    >
                      {cooling
                        ? `Try again in ${Math.ceil(remainingMs / 1000)}s`
                        : testing
                          ? "Sending…"
                          : "Send a test"}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={busy}
                      onClick={() => {
                        void handleRemove(device.id);
                      }}
                    >
                      {removing ? "Removing…" : "Remove"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
