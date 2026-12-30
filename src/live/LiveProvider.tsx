import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  LIVE_MAX_MINUTES_PER_CALL,
  LIVE_RETRY_KEEP_MINUTES,
  MS_PER_MINUTE,
} from "../../shared/constants";
import type { LiveMinute, NowView } from "../../shared/types";
import { api } from "../lib/api";
import {
  LiveAggregator,
  type LiveMinuteRecord,
} from "./aggregate";
import {
  LiveConnection,
  bluetoothAvailable,
  requestHeartRateDevice,
  type LiveConnectionState,
} from "./connection";
import { createFakeHeartRateDevice } from "./fake-band";

export interface LiveContextValue {
  status: LiveConnectionState["status"];
  deviceName: string | null;
  nextRetryAt: number | null;
  error: string | null;
  supported: boolean;
  fakeBand: boolean;
  currentHr: number | null;
  lastHrAt: number | null;
  hasBeatTiming: boolean;
  liveSinceDevice: number | null;
  latestRmssd: number | null;
  latestResp: number | null;
  connect: () => Promise<void>;
  disconnect: () => void;
  reconnect: () => Promise<void>;
}

const LiveContext = createContext<LiveContextValue | null>(null);

let activeStop: (() => void) | null = null;

export function stopLiveEverywhere(): void {
  activeStop?.();
}

export function useLive(): LiveContextValue {
  const value = useContext(LiveContext);
  if (!value) {
    throw new Error("useLive must be used inside LiveProvider");
  }
  return value;
}

const INITIAL_STATE: LiveConnectionState = {
  status: "idle",
  deviceName: null,
  nextRetryAt: null,
  error: null,
};

export function LiveProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: api.getMe });
  const fakeBandFlag = useRef(
    typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("fakeband") === "1",
  );
  const fakeBand = Boolean(fakeBandFlag.current && me?.mode === "demo");
  const useFakeBandRef = useRef(fakeBand);
  useFakeBandRef.current = fakeBand;

  const [connectionState, setConnectionState] =
    useState<LiveConnectionState>(INITIAL_STATE);
  const [currentHr, setCurrentHr] = useState<number | null>(null);
  const [lastHrAt, setLastHrAt] = useState<number | null>(null);
  const [hasBeatTiming, setHasBeatTiming] = useState(false);
  const [liveSinceDevice, setLiveSinceDevice] = useState<number | null>(
    null,
  );
  const [latestRmssd, setLatestRmssd] = useState<number | null>(null);
  const [latestResp, setLatestResp] = useState<number | null>(null);
  const [clockReady, setClockReady] = useState(false);

  const aggregatorRef = useRef(new LiveAggregator());
  const pendingRef = useRef<LiveMinuteRecord[]>([]);
  const offsetRef = useRef(0);
  const connectionRef = useRef<LiveConnection | null>(null);
  const sessionGenerationRef = useRef(0);
  const sendingRef = useRef(false);
  const lastAttemptMinuteRef = useRef<number | null>(null);
  const latestRmssdAtRef = useRef<number | null>(null);
  const latestRespAtRef = useRef<number | null>(null);
  const fakeStartedRef = useRef(false);
  const previousUserKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const updateOffset = () => {
      const state = queryClient.getQueryState<NowView>(["now"]);
      if (state?.data && state.dataUpdatedAt > 0) {
        offsetRef.current = state.data.now - state.dataUpdatedAt;
        setClockReady(true);
      }
    };
    updateOffset();
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] === "now") updateOffset();
    });
  }, [queryClient]);

  if (connectionRef.current === null) {
    connectionRef.current = new LiveConnection(
      {
        onMeasurement: (measurement, receivedAt) => {
          const serverNow = receivedAt + offsetRef.current;
          aggregatorRef.current.addMeasurement(measurement, serverNow);
          const contactLost =
            measurement.contactSupported &&
            !measurement.contactDetected;
          if (!contactLost && Number.isFinite(measurement.heartRate)) {
            setCurrentHr(measurement.heartRate);
            setLastHrAt(receivedAt);
          }
          if (measurement.rrIntervals.length > 0) {
            setHasBeatTiming(true);
          }
        },
        onDiscontinuity: () => {
          aggregatorRef.current.markDiscontinuity();
        },
        onState: (next) => {
          setConnectionState(next);
          if (next.status === "live") {
            setLiveSinceDevice((current) => current ?? Date.now());
          }
        },
      },
      {
        requestDevice: async () => {
          if (useFakeBandRef.current) {
            return createFakeHeartRateDevice();
          }
          return await requestHeartRateDevice();
        },
      },
    );
  }

  const resetSession = useCallback(() => {
    sessionGenerationRef.current += 1;
    connectionRef.current?.disconnect();
    aggregatorRef.current.reset();
    pendingRef.current = [];
    sendingRef.current = false;
    lastAttemptMinuteRef.current = null;
    latestRmssdAtRef.current = null;
    latestRespAtRef.current = null;
    fakeStartedRef.current = false;
    setConnectionState(INITIAL_STATE);
    setCurrentHr(null);
    setLastHrAt(null);
    setHasBeatTiming(false);
    setLiveSinceDevice(null);
    setLatestRmssd(null);
    setLatestResp(null);
  }, []);

  useEffect(() => {
    activeStop = resetSession;
    return () => {
      if (activeStop === resetSession) activeStop = null;
      resetSession();
    };
  }, [resetSession]);

  const userKey = me
    ? me.mode === "live" && !me.user
      ? "signed-out"
      : `${me.mode}:${me.user?.email ?? ""}`
    : null;
  useEffect(() => {
    if (!me || userKey === null) return;
    if (
      previousUserKeyRef.current !== null &&
      previousUserKeyRef.current !== userKey
    ) {
      resetSession();
    }
    previousUserKeyRef.current = userKey;
  }, [me, userKey, resetSession]);

  useEffect(() => {
    if (!fakeBand || !me || !clockReady) return;
    if (fakeStartedRef.current) return;
    fakeStartedRef.current = true;
    void connectionRef.current?.connect();
  }, [fakeBand, me, clockReady]);

  const sendPending = useCallback(() => {
    if (sendingRef.current || pendingRef.current.length === 0) return;
    const serverNow = Date.now() + offsetRef.current;
    const currentMinute = Math.floor(serverNow / MS_PER_MINUTE);
    if (
      lastAttemptMinuteRef.current !== null &&
      currentMinute <= lastAttemptMinuteRef.current
    ) {
      return;
    }
    const batch = [...pendingRef.current]
      .sort((a, b) => b.minute - a.minute)
      .slice(0, LIVE_MAX_MINUTES_PER_CALL);
    lastAttemptMinuteRef.current = currentMinute;
    sendingRef.current = true;
    const session = sessionGenerationRef.current;
    const minutes: LiveMinute[] = batch.map(
      ({ minute, hr, rmssd, resp }) => ({
        minute,
        hr,
        rmssd,
        resp,
      }),
    );
    api
      .postLive(minutes)
      .then((view) => {
        if (session !== sessionGenerationRef.current) return;
        const cached = queryClient.getQueryData<NowView>(["now"]);
        if (!cached || view.now >= cached.now) {
          offsetRef.current = view.now - Date.now();
          queryClient.setQueryData<NowView>(["now"], view);
          void queryClient.invalidateQueries({ queryKey: ["day"] });
        }
        const sent = new Set(batch.map((entry) => entry.minute));
        pendingRef.current = pendingRef.current.filter(
          (entry) => !sent.has(entry.minute),
        );
      })
      .catch(() => {
        // Keep the minutes in memory and retry on a later minute.
      })
      .finally(() => {
        if (session === sessionGenerationRef.current) {
          sendingRef.current = false;
        }
      });
  }, [queryClient]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const serverNow = Date.now() + offsetRef.current;
      const finished = aggregatorRef.current.flush(serverNow);
      if (finished.length > 0) {
        for (const record of finished) {
          if (
            !pendingRef.current.some(
              (entry) => entry.minute === record.minute,
            )
          ) {
            pendingRef.current.push(record);
          }
        }
        for (const record of finished) {
          const endedAt = (record.minute + 1) * MS_PER_MINUTE;
          if (record.rmssd !== null) {
            latestRmssdAtRef.current = endedAt;
            setLatestRmssd(record.rmssd);
          }
          if (record.resp !== null) {
            latestRespAtRef.current = endedAt;
            setLatestResp(record.resp);
          }
        }
      }
      if (
        latestRmssdAtRef.current !== null &&
        serverNow - latestRmssdAtRef.current > 2 * MS_PER_MINUTE
      ) {
        latestRmssdAtRef.current = null;
        setLatestRmssd(null);
      }
      if (
        latestRespAtRef.current !== null &&
        serverNow - latestRespAtRef.current > 2 * MS_PER_MINUTE
      ) {
        latestRespAtRef.current = null;
        setLatestResp(null);
      }
      const cutoff =
        serverNow - LIVE_RETRY_KEEP_MINUTES * MS_PER_MINUTE;
      pendingRef.current = pendingRef.current.filter(
        (entry) => entry.minute * MS_PER_MINUTE >= cutoff,
      );
      sendPending();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sendPending]);

  const connect = useCallback(async () => {
    await connectionRef.current?.connect();
  }, []);

  const disconnect = useCallback(() => {
    sessionGenerationRef.current += 1;
    connectionRef.current?.disconnect();
    aggregatorRef.current.reset();
    pendingRef.current = [];
    sendingRef.current = false;
    lastAttemptMinuteRef.current = null;
    latestRmssdAtRef.current = null;
    latestRespAtRef.current = null;
    setConnectionState(INITIAL_STATE);
    setCurrentHr(null);
    setLastHrAt(null);
    setHasBeatTiming(false);
    setLiveSinceDevice(null);
    setLatestRmssd(null);
    setLatestResp(null);
  }, []);

  const reconnect = useCallback(async () => {
    await connectionRef.current?.reconnect();
  }, []);

  const value: LiveContextValue = {
    status: connectionState.status,
    deviceName: connectionState.deviceName,
    nextRetryAt: connectionState.nextRetryAt,
    error: connectionState.error,
    supported: fakeBand || bluetoothAvailable(),
    fakeBand,
    currentHr,
    lastHrAt,
    hasBeatTiming,
    liveSinceDevice,
    latestRmssd,
    latestResp,
    connect,
    disconnect,
    reconnect,
  };

  return (
    <LiveContext.Provider value={value}>
      {children}
    </LiveContext.Provider>
  );
}
