import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import {
  DEFAULT_SETTINGS,
  SETTINGS_LIMITS,
} from "../../shared/constants";
import { settingsPatchSchema } from "../../shared/schemas";
import type { Me, Settings } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import {
  CONNECT_RESPONSE_COPY,
  ConnectControl,
} from "../components/ConnectControl";
import { PushSettings } from "../components/PushSettings";
import { SyncPanel } from "../components/SyncPanel";
import { YourData } from "../components/YourData";

const WEEKDAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
] as const;

export function SettingsPage({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const settings = me.settings ?? DEFAULT_SETTINGS;
  const savedTimeZone = settings.timeZone ?? "UTC";
  const browserTimeZone =
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const connectResult = new URLSearchParams(location.search).get("connect");
  const resultMessage = connectResult
    ? CONNECT_RESPONSE_COPY[connectResult]
    : undefined;

  const [workDays, setWorkDays] = useState<number[]>(settings.workDays);
  const [workStart, setWorkStart] = useState(settings.workStart);
  const [workEnd, setWorkEnd] = useState(settings.workEnd);
  const [sleepNeed, setSleepNeed] = useState(String(settings.sleepNeedMin));
  const [baseBlock, setBaseBlock] = useState(String(settings.baseBlockMin));
  const [autoDetect, setAutoDetect] = useState(settings.autoDetect);
  const [timeZone, setTimeZone] = useState(savedTimeZone);
  const [savingField, setSavingField] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    Record<string, string | undefined>
  >({});
  const [disconnectError, setDisconnectError] = useState<string | null>(
    null,
  );
  const [showConnectionsLink, setShowConnectionsLink] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  useEffect(() => {
    setWorkDays(settings.workDays);
  }, [settings.workDays.join(",")]);
  useEffect(() => {
    setWorkStart(settings.workStart);
  }, [settings.workStart]);
  useEffect(() => {
    setWorkEnd(settings.workEnd);
  }, [settings.workEnd]);
  useEffect(() => {
    setSleepNeed(String(settings.sleepNeedMin));
  }, [settings.sleepNeedMin]);
  useEffect(() => {
    setBaseBlock(String(settings.baseBlockMin));
  }, [settings.baseBlockMin]);
  useEffect(() => {
    setAutoDetect(settings.autoDetect);
  }, [settings.autoDetect]);
  useEffect(() => {
    setTimeZone(savedTimeZone);
  }, [savedTimeZone]);

  const timeZoneOptions = useMemo(() => {
    const intl = Intl as typeof Intl & {
      supportedValuesOf?: (key: string) => string[];
    };
    const supported = intl.supportedValuesOf?.("timeZone") ?? [];
    const zones = new Set<string>([
      "UTC",
      savedTimeZone,
      browserTimeZone,
      ...supported,
    ]);
    return [...zones].sort();
  }, [savedTimeZone, browserTimeZone]);

  function setFieldError(field: string, message: string | undefined) {
    setFieldErrors((current) => ({ ...current, [field]: message }));
  }

  async function saveField(
    field: string,
    patch: Partial<Settings>,
  ): Promise<boolean> {
    const parsed = settingsPatchSchema.safeParse(patch);
    if (!parsed.success) {
      setFieldError(
        field,
        parsed.error.issues[0]?.message ?? "Invalid value",
      );
      return false;
    }
    setSavingField(field);
    setFieldError(field, undefined);
    try {
      const next = await api.patchSettings(patch);
      queryClient.setQueryData<Me>(["me"], (old) =>
        old ? { ...old, settings: next } : old,
      );
      void queryClient.invalidateQueries({ queryKey: ["now"] });
      void queryClient.invalidateQueries({ queryKey: ["day"] });
      return true;
    } catch (error) {
      setFieldError(
        field,
        error instanceof ApiError
          ? error.message
          : "Couldn't save. Try again.",
      );
      return false;
    } finally {
      setSavingField(null);
    }
  }

  function toggleDay(day: number) {
    setWorkDays((current) =>
      current.includes(day)
        ? current.filter((value) => value !== day)
        : [...current, day].sort((a, b) => a - b),
    );
  }

  function saveNumberField(
    field: "sleepNeedMin" | "baseBlockMin",
    raw: string,
    min: number,
    max: number,
    label: string,
  ) {
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      setFieldError(field, `${label} must be a whole number from ${min} to ${max}.`);
      return;
    }
    void saveField(field, { [field]: value });
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setDisconnectError(null);
    setShowConnectionsLink(false);
    try {
      const next = await api.disconnect();
      queryClient.setQueryData<Me>(["me"], next);
    } catch (error) {
      if (error instanceof ApiError && error.code === "revoke_failed") {
        setDisconnectError(
          "Fitnesse disconnected locally, but Google could not be told. Remove Fitnesse's access at",
        );
        setShowConnectionsLink(true);
        void queryClient.invalidateQueries({ queryKey: ["me"] });
      } else {
        setDisconnectError("Couldn't disconnect. Try again.");
      }
    } finally {
      setDisconnecting(false);
    }
  }

  const connection = me.connection;
  const canDisconnect =
    me.mode === "live" &&
    connection !== null &&
    connection.status !== "none" &&
    connection.status !== "disconnected";

  return (
    <section className="settings-page">
      <h1>Settings</h1>
      {resultMessage && (
        <p
          className={
            connectResult === "connected" ? "notice notice--good" : "notice"
          }
          role="status"
        >
          {resultMessage}
        </p>
      )}

      <section className="card settings-section">
        <h2>Work days and hours</h2>
        <fieldset className="settings-field">
          <legend>Work days</legend>
          <div className="weekday-grid">
            {WEEKDAYS.map((day) => (
              <label key={day.value} className="weekday-option">
                <input
                  type="checkbox"
                  checked={workDays.includes(day.value)}
                  onChange={() => toggleDay(day.value)}
                />
                <span>{day.label}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="button button--primary button--small"
            disabled={savingField !== null}
            onClick={() => {
              void saveField("workDays", { workDays });
            }}
          >
            {savingField === "workDays" ? "Saving…" : "Save work days"}
          </button>
          {fieldErrors.workDays && (
            <p className="field-error" role="alert">
              {fieldErrors.workDays}
            </p>
          )}
        </fieldset>
        <div className="settings-field">
          <label htmlFor="work-start">Work start</label>
          <div className="settings-field__row">
            <input
              id="work-start"
              type="time"
              value={workStart}
              onChange={(event) => setWorkStart(event.target.value)}
            />
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={savingField !== null}
              onClick={() => {
                void saveField("workStart", { workStart });
              }}
            >
              {savingField === "workStart" ? "Saving…" : "Save start"}
            </button>
          </div>
          {fieldErrors.workStart && (
            <p className="field-error" role="alert">
              {fieldErrors.workStart}
            </p>
          )}
        </div>
        <div className="settings-field">
          <label htmlFor="work-end">Work end</label>
          <div className="settings-field__row">
            <input
              id="work-end"
              type="time"
              value={workEnd}
              onChange={(event) => setWorkEnd(event.target.value)}
            />
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={savingField !== null}
              onClick={() => {
                void saveField("workEnd", { workEnd });
              }}
            >
              {savingField === "workEnd" ? "Saving…" : "Save end"}
            </button>
          </div>
          <p className="field-help">
            An end time before the start means the next day.
          </p>
          {fieldErrors.workEnd && (
            <p className="field-error" role="alert">
              {fieldErrors.workEnd}
            </p>
          )}
        </div>
      </section>

      <section className="card settings-section">
        <h2>Sleep and focus blocks</h2>
        <div className="settings-field">
          <label htmlFor="sleep-need">Sleep need (minutes)</label>
          <div className="settings-field__row">
            <input
              id="sleep-need"
              type="number"
              min={SETTINGS_LIMITS.sleepNeedMin.min}
              max={SETTINGS_LIMITS.sleepNeedMin.max}
              step={10}
              value={sleepNeed}
              onChange={(event) => setSleepNeed(event.target.value)}
            />
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={savingField !== null}
              onClick={() =>
                saveNumberField(
                  "sleepNeedMin",
                  sleepNeed,
                  SETTINGS_LIMITS.sleepNeedMin.min,
                  SETTINGS_LIMITS.sleepNeedMin.max,
                  "Sleep need",
                )
              }
            >
              {savingField === "sleepNeedMin" ? "Saving…" : "Save sleep need"}
            </button>
          </div>
          <p className="field-help">360 to 600 minutes.</p>
          {fieldErrors.sleepNeedMin && (
            <p className="field-error" role="alert">
              {fieldErrors.sleepNeedMin}
            </p>
          )}
        </div>
        <div className="settings-field">
          <label htmlFor="base-block">Base focus block (minutes)</label>
          <div className="settings-field__row">
            <input
              id="base-block"
              type="number"
              min={SETTINGS_LIMITS.baseBlockMin.min}
              max={SETTINGS_LIMITS.baseBlockMin.max}
              step={5}
              value={baseBlock}
              onChange={(event) => setBaseBlock(event.target.value)}
            />
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={savingField !== null}
              onClick={() =>
                saveNumberField(
                  "baseBlockMin",
                  baseBlock,
                  SETTINGS_LIMITS.baseBlockMin.min,
                  SETTINGS_LIMITS.baseBlockMin.max,
                  "Base block",
                )
              }
            >
              {savingField === "baseBlockMin" ? "Saving…" : "Save base block"}
            </button>
          </div>
          <p className="field-help">20 to 90 minutes.</p>
          {fieldErrors.baseBlockMin && (
            <p className="field-error" role="alert">
              {fieldErrors.baseBlockMin}
            </p>
          )}
        </div>
        <div className="settings-field">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={autoDetect}
              onChange={(event) => setAutoDetect(event.target.checked)}
            />
            <span>Detect focus blocks automatically</span>
          </label>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={savingField !== null}
            onClick={() => {
              void saveField("autoDetect", { autoDetect });
            }}
          >
            {savingField === "autoDetect" ? "Saving…" : "Save auto-detect"}
          </button>
          {fieldErrors.autoDetect && (
            <p className="field-error" role="alert">
              {fieldErrors.autoDetect}
            </p>
          )}
        </div>
      </section>

      <section className="card settings-section">
        <h2>Break nudges</h2>
        <PushSettings
          settings={settings}
          savingField={savingField}
          fieldErrors={fieldErrors}
          onSaveSettings={saveField}
        />
      </section>

      <section className="card settings-section">
        <h2>Time zone</h2>
        <div className="settings-field">
          <label htmlFor="time-zone">Time zone</label>
          <div className="settings-field__row">
            <select
              id="time-zone"
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value)}
            >
              {timeZoneOptions.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={savingField !== null}
              onClick={() => {
                void saveField("timeZone", { timeZone });
              }}
            >
              {savingField === "timeZone" ? "Saving…" : "Save time zone"}
            </button>
          </div>
          {browserTimeZone !== savedTimeZone && (
            <p className="notice settings-offer">
              Your browser is in {browserTimeZone}.{" "}
              <button
                type="button"
                className="button button--ghost button--small"
                disabled={savingField !== null}
                onClick={() => {
                  setTimeZone(browserTimeZone);
                  void saveField("timeZone", {
                    timeZone: browserTimeZone,
                  });
                }}
              >
                Switch to {browserTimeZone}
              </button>
            </p>
          )}
          {fieldErrors.timeZone && (
            <p className="field-error" role="alert">
              {fieldErrors.timeZone}
            </p>
          )}
        </div>
      </section>

      {me.mode === "live" ? (
        <section className="card settings-section">
          <h2>Connect your Fitbit data</h2>
          <ConnectControl me={me} />
          {canDisconnect && (
            <div className="connect-control__disconnect">
              <button
                type="button"
                className="button button--ghost"
                disabled={disconnecting}
                onClick={() => {
                  void handleDisconnect();
                }}
              >
                {disconnecting ? "Disconnecting…" : "Disconnect"}
              </button>
            </div>
          )}
          {disconnectError && (
            <p className="notice" role="status">
              {disconnectError}{" "}
              {showConnectionsLink && (
                <a
                  href="https://myaccount.google.com/connections"
                  rel="noreferrer"
                >
                  myaccount.google.com/connections
                </a>
              )}
            </p>
          )}
        </section>
      ) : (
        <p className="demo-note">
          Demo mode uses generated data on this computer. Google sign-in and
          Fitbit connection are turned off in demo mode.{" "}
          <Link to="/privacy">Privacy</Link>
        </p>
      )}

      <section className="card settings-section">
        <h2>Your data</h2>
        <YourData />
      </section>

      <SyncPanel mode={me.mode} />
    </section>
  );
}
