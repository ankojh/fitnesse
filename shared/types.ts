export type FeatureKey = 'load' | 'sitting' | 'sleep' | 'day_load' | 'body';
export type Level = 'steady' | 'fading' | 'break';
export type DataCoverage = 'good' | 'partial' | 'timer_only';
export type StreamState = 'ok' | 'stale' | 'empty' | 'not_granted' | 'error';
export type ScopeGroup = 'activity' | 'vitals' | 'sleep' | 'device';

export interface Settings {
  timeZone: string | null;
  workDays: number[];
  workStart: string;
  workEnd: string;
  sleepNeedMin: number;
  baseBlockMin: number;
  nudgesEnabled: boolean;
  autoDetect: boolean;
  maxNudgesPerDay: number;
  pausedUntil: number | null;
}
export interface Me {
  mode: 'demo' | 'live';
  user: { email: string | null } | null;
  settings: Settings | null;
  connection: {
    status: 'none' | 'active' | 'needs_reauth' | 'not_linked' | 'disconnected';
    missing: ScopeGroup[];
  } | null;
  signInReady: boolean;
}
export interface SyncSummary {
  status: 'never' | 'ok' | 'importing' | 'error';
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  hrThroughAt: number | null;
  stepsThroughAt: number | null;
  importProgress: number | null; // 0..1
  nights: number;
  device: { name: string | null; battery: number | null; syncedAt: number | null } | null;
  message: string | null;
}

export interface Reason {
  key: FeatureKey;
  text: string;
  impact: number; // in logits
}
export interface Signal {
  value: number | null;
  at: number | null;
  state: StreamState;
}
export interface NowView {
  now: number; // server clock
  state: 'idle' | 'working' | 'on_break';
  nextTargetMin: number; // always present, for the start button
  span: { id: string; kind: 'block' | 'break'; startedAt: number; targetMin: number } | null;
  episode: {
    key: string;
    kind: 'block' | 'auto';
    startedAt: number;
    elapsedMin: number;
    asOf: number;
    ticking: boolean;
    targetMin: number;
  } | null;
  need: {
    p: number;
    level: Level;
    coverage: DataCoverage;
    reasons: Reason[];
    missing: FeatureKey[];
    breakMin: number;
  } | null;
  readiness: Readiness | null;
  signals: {
    hr: Signal;
    hrAboveNormal: number | null;
    steps: Signal;
    sittingMin: number | null;
    rmssd: Signal;
    respiration: Signal;
    live: boolean;
  };
  nudge: { id: string; plannedMin: number; at: number } | null; // pending, not expired
  pausedUntil: number | null;
  sync: SyncSummary;
}
export interface Readiness {
  date: string;
  sleepEnd: number;
  score: number;
  band: 'high' | 'normal' | 'low' | 'very_low';
  blockMin: number;
  parts: { key: 'sleep' | 'recent_sleep' | 'hrv' | 'rhr'; score: number; weight: number; text: string }[];
  overnight: { key: 'resp' | 'spo2' | 'temp'; value: number | null; usual: number | null; unusual: boolean; text: string }[];
  learning: { nights: number; needed: number } | null;
}
export interface DayView {
  date: string;
  start: number;
  end: number;
  shift: { start: number; end: number } | null;
  minutes: [offset: number, hr: number | null, steps: number | null][]; // offset = real minutes since start
  seated: { low: number; high: number } | null;
  spans: { id: string; kind: 'block' | 'break'; start: number; end: number | null; targetMin: number }[];
  checkins: { id: string; at: number; focus: number }[];
}
export interface LiveMinute {
  minute: number;
  hr: number;
  rmssd: number | null;
  resp: number | null;
}
export interface Bucket {
  label: string;
  n: number;
  median: number | null;
  needed: number; // median null while needed > 0
}
export interface PatternsView {
  checkins: number;
  byTime: Bucket[];
  byElapsed: Bucket[];
  sleep: { short: Bucket; other: Bucket };
  breaks: { pairs: number; change: number | null; needed: number };
  suggestion: { baseBlockMin: number; text: string } | null; // baseBlockMin is the suggested length
}

export interface PushDevice {
  id: string;
  label: string;
  createdAt: number;
  lastOkAt: number | null;
}

export interface PushState {
  publicKey: string | null;
  devices: PushDevice[];
}

export interface ApiError {
  code: string;
  message: string;
  view?: NowView;
}
