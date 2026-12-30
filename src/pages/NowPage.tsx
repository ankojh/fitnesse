import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router";
import {
  CHECKIN_CONTEXT_MINUTES,
  DEFAULT_SETTINGS,
  MS_PER_MINUTE,
} from "../../shared/constants";
import type { Level, Me, NowView } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import {
  headlineForLevel,
  todayInTimeZone,
} from "../lib/dashboard";
import { CheckinControl } from "../components/CheckinControl";
import { DayChart } from "../components/DayChart";
import { FreshnessLine } from "../components/FreshnessLine";
import { MainCard } from "../components/MainCard";
import {
  NudgeBanner,
  type NudgeAnswer,
} from "../components/NudgeBanner";
import { ReadinessCard } from "../components/ReadinessCard";

function useServerNow(
  viewNow: number | undefined,
  dataUpdatedAt: number,
  ticking: boolean,
): number {
  const [deviceNow, setDeviceNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(
      () => setDeviceNow(Date.now()),
      ticking ? 1000 : 30000,
    );
    return () => window.clearInterval(timer);
  }, [ticking]);
  if (viewNow === undefined || dataUpdatedAt <= 0) return Date.now();
  return deviceNow + (viewNow - dataUpdatedAt);
}

export function NowPage({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const nudgeParam = searchParams.get("nudge");
  const deletedParam = searchParams.get("deleted");
  const settings = me.settings ?? DEFAULT_SETTINGS;
  const timeZone = settings.timeZone ?? "UTC";
  const [visible, setVisible] = useState(
    () =>
      typeof document === "undefined" ||
      document.visibilityState === "visible",
  );
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [targetMin, setTargetMin] = useState(
    () => settings.baseBlockMin,
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [endedBlock, setEndedBlock] = useState<{
    id: string;
    endedAt: number;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [nudgeNotice, setNudgeNotice] = useState<string | null>(null);
  const previousBlockId = useRef<string | null>(null);
  const previousLevel = useRef<Level | null>(null);

  useEffect(() => {
    const onVisibility = () => {
      setVisible(document.visibilityState === "visible");
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const nowQuery = useQuery({
    queryKey: ["now"],
    queryFn: api.getNow,
    refetchInterval: visible ? 60_000 : 300_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ["now"] });
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [queryClient]);

  const view = nowQuery.data;
  const tickingClock =
    view?.state === "on_break" ||
    view?.episode?.ticking === true ||
    endedBlock !== null;
  const serverNow = useServerNow(
    view?.now,
    nowQuery.dataUpdatedAt,
    tickingClock,
  );
  const today = todayInTimeZone(timeZone, view ? serverNow : Date.now());
  const date = pickedDate ?? today;

  const dayQuery = useQuery({
    queryKey: ["day", date],
    queryFn: () => api.getDay(date),
    refetchInterval: 300_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!view) return;
    if (view.state === "idle") setTargetMin(view.nextTargetMin);
  }, [view?.state, view?.nextTargetMin]);

  useEffect(() => {
    const currentBlockId =
      view?.span?.kind === "block" ? view.span.id : null;
    const previous = previousBlockId.current;
    if (previous !== null && previous !== currentBlockId) {
      setEndedBlock((current) =>
        current?.id === previous
          ? current
          : { id: previous, endedAt: view?.now ?? Date.now() },
      );
    }
    previousBlockId.current = currentBlockId;
  }, [view?.span?.kind, view?.span?.id]);

  useEffect(() => {
    const level = view?.need?.level ?? null;
    if (!level) return;
    if (previousLevel.current && previousLevel.current !== level) {
      setAnnouncement(headlineForLevel(level));
    }
    previousLevel.current = level;
  }, [view?.need?.level]);

  useEffect(() => {
    if (!nudgeParam) return;
    let cancelled = false;
    setNudgeNotice(null);
    void queryClient
      .fetchQuery<NowView>({
        queryKey: ["now"],
        queryFn: api.getNow,
        staleTime: 0,
      })
      .then((next) => {
        if (!cancelled && !next.nudge) {
          setNudgeNotice("This suggestion is out of date");
        }
      })
      .catch(() => {
        // The normal refresh error state handles repeated failures.
      });
    return () => {
      cancelled = true;
    };
  }, [nudgeParam, location.key, queryClient]);

  useEffect(() => {
    if (view?.nudge?.id) setNudgeNotice(null);
  }, [view?.nudge?.id]);

  const applyView = useCallback(
    (next: NowView) => {
      queryClient.setQueryData<NowView>(["now"], next);
      void queryClient.invalidateQueries({ queryKey: ["day"] });
    },
    [queryClient],
  );

  const handleCheckinSaved = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["day"] });
  }, [queryClient]);

  async function runViewAction(
    name: string,
    action: () => Promise<NowView>,
    onSuccess?: (next: NowView) => void,
  ) {
    setBusyAction(name);
    setActionError(null);
    try {
      const next = await action();
      applyView(next);
      onSuccess?.(next);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "state_changed" &&
        error.view
      ) {
        applyView(error.view);
        setActionError("This changed on another device");
      } else {
        setActionError(
          error instanceof ApiError
            ? error.message
            : "Couldn't do that. Check your connection and try again.",
        );
      }
    } finally {
      setBusyAction(null);
    }
  }

  function handleStartBlock(target: number) {
    if (!view) return;
    const expectedSpanId = view.span?.id ?? null;
    void runViewAction("startBlock", () =>
      api.startBlock(target, expectedSpanId),
    );
  }

  function handleStartBreak() {
    if (!view) return;
    const expectedSpanId = view.span?.id ?? null;
    const oldSpan = view.span;
    void runViewAction(
      "startBreak",
      () => api.startBreak(undefined, expectedSpanId),
      (next) => {
        if (oldSpan?.kind === "block") {
          setEndedBlock({ id: oldSpan.id, endedAt: next.now });
        }
      },
    );
  }

  function handleStopSpan(id: string) {
    if (!view) return;
    const oldSpan = view.span;
    void runViewAction(
      "stop",
      () => api.stopSpan(id),
      (next) => {
        if (oldSpan?.kind === "block") {
          setEndedBlock({ id: oldSpan.id, endedAt: next.now });
        }
      },
    );
  }

  async function handleNudgeAnswer(action: NudgeAnswer) {
    if (!view?.nudge) return;
    const nudgeId = view.nudge.id;
    setBusyAction(`nudge-${action}`);
    setActionError(null);
    setNudgeNotice(null);
    try {
      const next = await api.nudgeAction(nudgeId, action);
      applyView(next);
    } catch (error) {
      if (error instanceof ApiError && error.code === "nudge_expired") {
        if (error.view) applyView(error.view);
        else {
          void queryClient.invalidateQueries({ queryKey: ["now"] });
        }
        setNudgeNotice("This suggestion is out of date");
      } else if (
        error instanceof ApiError &&
        error.code === "state_changed" &&
        error.view
      ) {
        applyView(error.view);
        setActionError("This changed on another device");
      } else {
        setActionError(
          error instanceof ApiError
            ? error.message
            : "Couldn't do that. Check your connection and try again.",
        );
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePause(until: number | null) {
    setPauseBusy(true);
    setPauseError(null);
    try {
      const next = await api.patchSettings({ pausedUntil: until });
      queryClient.setQueryData<Me>(["me"], (old) =>
        old ? { ...old, settings: next } : old,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["now"] }),
        queryClient.invalidateQueries({ queryKey: ["day"] }),
      ]);
    } catch (error) {
      setPauseError(
        error instanceof ApiError
          ? error.message
          : "Couldn't pause suggestions. Try again.",
      );
    } finally {
      setPauseBusy(false);
    }
  }

  async function handleSyncNow() {
    setSyncing(true);
    setSyncError(null);
    try {
      await api.syncNow();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["now"] }),
        queryClient.invalidateQueries({ queryKey: ["sync"] }),
        queryClient.invalidateQueries({ queryKey: ["day"] }),
      ]);
    } catch (error) {
      setSyncError(
        error instanceof ApiError
          ? error.message
          : "Couldn't sync. Try again.",
      );
    } finally {
      setSyncing(false);
    }
  }

  if (!view) {
    return (
      <section className="now-page">
        {nowQuery.isError ? (
          <div role="alert">
            <p>
              Couldn&apos;t load your current state. Check your connection
              and try again.
            </p>
            <button
              type="button"
              className="button button--primary"
              onClick={() => {
                void nowQuery.refetch();
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <p className="placeholder">Loading…</p>
        )}
      </section>
    );
  }

  const blockCheckinActive =
    endedBlock !== null &&
    serverNow - endedBlock.endedAt <
      CHECKIN_CONTEXT_MINUTES * MS_PER_MINUTE;
  const checkinKey = blockCheckinActive ? endedBlock!.id : "general";
  const checkinHeading = blockCheckinActive
    ? "How was that block?"
    : "How's your focus?";
  const checkinSpanId = blockCheckinActive ? endedBlock!.id : undefined;

  return (
    <section className="now-page" aria-labelledby="now-page-title">
      <h1 id="now-page-title" className="sr-only">
        Now
      </h1>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      {deletedParam === "1" && (
        <p className="notice notice--good nudge-notice" role="status">
          Your data was deleted.
        </p>
      )}
      {(nowQuery.isError || actionError) && (
        <p className="notice now-refresh-error" role="status">
          {actionError ?? "Couldn't refresh. Showing the last data."}
        </p>
      )}
      {nudgeNotice && (
        <p className="notice nudge-notice" role="status">
          {nudgeNotice}
        </p>
      )}
      {view.nudge && (
        <NudgeBanner
          nudge={view.nudge}
          reasons={view.need?.reasons ?? []}
          busy={busyAction !== null}
          onAnswer={(action) => {
            void handleNudgeAnswer(action);
          }}
        />
      )}
      <div className="now-grid">
        <MainCard
          view={view}
          settings={settings}
          serverNow={serverNow}
          targetMin={targetMin}
          onTargetMinChange={setTargetMin}
          busyAction={busyAction}
          actionError={null}
          pauseBusy={pauseBusy}
          pauseError={pauseError}
          onStartBlock={handleStartBlock}
          onStartBreak={handleStartBreak}
          onStopSpan={handleStopSpan}
          onPause={(until) => {
            void handlePause(until);
          }}
          freshness={
            <FreshnessLine
              view={view}
              me={me}
              serverNow={serverNow}
              syncing={syncing}
              syncError={syncError}
              onSyncNow={() => {
                void handleSyncNow();
              }}
            />
          }
        />
        <aside className="now-side">
          <CheckinControl
            key={checkinKey}
            heading={checkinHeading}
            spanId={checkinSpanId}
            onSaved={handleCheckinSaved}
          />
          <ReadinessCard readiness={view.readiness} />
        </aside>
        <div className="now-chart">
          <DayChart
            date={date}
            onDateChange={setPickedDate}
            timeZone={timeZone}
            day={dayQuery.data}
            isLoading={dayQuery.isLoading}
            isError={dayQuery.isError}
            onRetry={() => {
              void dayQuery.refetch();
            }}
            serverNow={serverNow}
          />
        </div>
      </div>
    </section>
  );
}
