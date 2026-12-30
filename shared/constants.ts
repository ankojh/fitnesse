import type { Settings } from "./types";

export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;

// Accounts and OAuth (Design 8)
export const SESSION_TTL_DAYS = 30;
export const OAUTH_STATE_TTL_MINUTES = 10;
export const ACCESS_TOKEN_REFRESH_MARGIN_MINUTES = 2;
export const MAX_ACTIVE_OAUTH_STATES = 50;
export const GOOGLE_REQUEST_TIMEOUT_MS = 10_000;

// Settings defaults and validation ranges (Design 4)
export const SETTINGS_LIMITS = {
  sleepNeedMin: { min: 360, max: 600 },
  baseBlockMin: { min: 20, max: 90 },
  maxNudgesPerDay: { min: 1, max: 20 },
} as const;

export const DEFAULT_SETTINGS: Settings = {
  timeZone: null,
  workDays: [1, 2, 3, 4, 5],
  workStart: "09:00",
  workEnd: "18:00",
  sleepNeedMin: 480,
  baseBlockMin: 50,
  nudgesEnabled: true,
  autoDetect: true,
  maxNudgesPerDay: 8,
  pausedUntil: null,
};

// Design 6.1 Time
export const FOCUSED_WINDOW_HOURS = 12;
export const NUDGE_CAP_WINDOW_HOURS = 24;

// Design 6.2 Readiness
export const ROBUST_SCALE_FACTOR = 1.4826;
export const READINESS_NIGHT_MAX_AGE_HOURS = 20;
export const MAIN_SLEEP_MIN_MINUTES = 180;
export const READINESS_BASELINE_NIGHTS = 28;
export const READINESS_BASELINE_MIN_VALID = 7;
export const READINESS_WEIGHT_SLEEP = 0.45;
export const READINESS_WEIGHT_RECENT_SLEEP = 0.2;
export const READINESS_WEIGHT_HRV = 0.2;
export const READINESS_WEIGHT_RHR = 0.15;
export const SLEEP_SCORE_FLOOR_MINUTES = 240;
export const SLEEP_SCORE_MAX = 100;
export const RECENT_SLEEP_DAYS = 3;
export const RECENT_SLEEP_MIN_DAYS = 2;
export const READINESS_SCORE_CENTER = 75;
export const READINESS_SCORE_SPREAD = 25;
export const HRV_LOG_SCALE_FLOOR = 0.05;
export const RHR_SCALE_FLOOR = 1;
export const READINESS_BAND_HIGH_MIN = 80;
export const READINESS_BAND_NORMAL_MIN = 60;
export const READINESS_BAND_LOW_MIN = 40;
export const READINESS_BLOCK_MULTIPLIERS = {
  high: 1.2,
  normal: 1.0,
  low: 0.8,
  very_low: 0.6,
} as const;
export const READINESS_BLOCK_ROUND_TO = 5;
export const READINESS_BLOCK_MIN_MINUTES = 20;
export const READINESS_BLOCK_MAX_MINUTES = 90;
export const OVERNIGHT_BASELINE_NIGHTS = 7;
export const OVERNIGHT_Z_THRESHOLD = 2;
export const RESPIRATION_SCALE_FLOOR = 0.5;
export const SPO2_UNUSUAL_DROP = 2;

// Design 6.3 Seated baseline
export const SEATED_BASELINE_DAYS = 14;
export const SEATED_LOOKBACK_MINUTES = 5;
export const SEATED_WINDOW_MINUTES = SEATED_LOOKBACK_MINUTES + 1;
export const SEATED_READY_MINUTES = 300;
export const SEATED_SCALE_FLOOR = 3;

// Design 6.4 Episodes
export const EPISODE_LOAD_BEFORE_MINUTES = 60;
export const EPISODE_LOOKBACK_MINUTES = 960;
export const MOVEMENT_RESET_MINUTES = 5;
export const MOVEMENT_RESET_STEPS = 150;
export const GAP_RESET_MINUTES = 10;
export const STEPS_MAX_AGE_MINUTES = 30;
export const AUTO_EPISODE_MIN_MINUTES = 10;
export const BLOCK_TIMEOUT_MINUTES = 240;
export const BREAK_TIMEOUT_MINUTES = 60;

// Design 6.5 Break need
export const NEED_LOGIT_BASE = -4.5;
export const NEED_LOAD_WEIGHT = 3.5;
export const NEED_LOAD_MAX = 2;
export const NEED_SITTING_WEIGHT = 1.0;
export const NEED_SITTING_FULL_MINUTES = 90;
export const NEED_SITTING_MAX = 1.5;
export const NEED_SLEEP_WEIGHT = 1.0;
export const NEED_SLEEP_MISSING = 0.25;
export const NEED_DAY_LOAD_WEIGHT = 0.6;
export const NEED_DAY_LOAD_FULL_MINUTES = 240;
export const NEED_DAY_LOAD_MAX = 1.5;
export const NEED_BODY_WEIGHT = 0.4;
export const BODY_SIGNAL_MIN = 0;
export const BODY_SIGNAL_MAX = 1;
export const BODY_NORMAL_Z_OFFSET = 1;
export const BODY_Z_MAX = 2;
export const BODY_Z_DIVISOR = 2;
export const BODY_MIN_ELAPSED_MINUTES = 30;
export const HRV_LOG_RATIO_STEP = 0.25;
export const BODY_RECENT_MINUTES = 15;
export const BODY_EARLY_START_MINUTE = 5;
export const BODY_EARLY_END_MINUTE = 20;
export const BODY_MIN_USABLE_MINUTES = 5;
export const HR_MAX_AGE_MINUTES = 30;
export const LOW_LOAD_MAX_ELAPSED_MINUTES = 15;
export const LOW_LOAD_THRESHOLD = 0.4;
export const LOW_LOAD_CAP = 0.39;
export const OVERDUE_RATIO = 1.4;
export const OVERDUE_MIN_PROBABILITY = 0.6;
export const LEVEL_FADING_MIN = 0.4;
export const LEVEL_BREAK_MIN = 0.6;
export const REASON_MIN_IMPACT = 0.15;
export const REASON_MAX_COUNT = 3;
export const BREAK_SHORT_MINUTES = 5;
export const BREAK_MEDIUM_MINUTES = 10;
export const BREAK_LONG_MINUTES = 15;
export const BREAK_SHORT_UNTIL_ELAPSED_MINUTES = 30;
export const BREAK_LONG_AFTER_ELAPSED_MINUTES = 90;
export const WALK_SUGGEST_SITTING_MINUTES = 45;

// Check-ins and live freshness
export const CHECKIN_CONTEXT_MINUTES = 10;
export const CHECKIN_UNDO_MINUTES = 2;
export const LIVE_MAX_AGE_MINUTES = 3;
export const LIVE_SIGNAL_STALE_SECONDS = 10;

// Live mode (Ticket 07)
export const LIVE_MAX_MINUTES_PER_CALL = 30;
export const LIVE_ACCEPT_AGE_MINUTES = 60;
export const LIVE_HR_MIN = 30;
export const LIVE_HR_MAX = 220;
export const LIVE_RMSSD_MIN = 1;
export const LIVE_RMSSD_MAX = 300;
export const LIVE_RESP_MIN = 5;
export const LIVE_RESP_MAX = 35;
export const LIVE_SEND_INTERVAL_MINUTES = 1;
export const LIVE_RETRY_KEEP_MINUTES = 30;
export const LIVE_MIN_HR_SAMPLES = 10;
export const LIVE_RMSSD_WINDOW_MINUTES = 5;
export const LIVE_RMSSD_MIN_INTERVALS = 150;
export const LIVE_RMSSD_MIN_KEPT_RATIO = 0.8;
export const LIVE_RR_MIN_MS = 300;
export const LIVE_RR_MAX_MS = 2000;
export const LIVE_RR_OUTLIER_RATIO = 0.2;
export const LIVE_BREATHING_WINDOW_MINUTES = 2;
export const LIVE_BREATHING_SAMPLE_HZ = 4;
export const LIVE_BREATHING_MIN_HZ = 0.1;
export const LIVE_BREATHING_MAX_HZ = 0.5;
export const LIVE_BREATHING_PEAK_POWER_RATIO = 0.35;
export const LIVE_BREATHING_MIN_SPAN_RATIO = 0.8;
export const LIVE_RECONNECT_DELAYS_SECONDS = [2, 5, 15, 30] as const;
export const LIVE_RECONNECT_STEADY_SECONDS = 60;
export const LIVE_RECONNECT_MAX_MINUTES = 30;
export const LIVE_NO_BEAT_PANEL_MINUTES = 2;

// Dashboard pause and chart
export const PAUSE_SHORT_HOURS = 1;
export const PAUSE_UNTIL_NEXT_SHIFT_MIN_HOURS = 8;
export const CHART_BUCKET_MINUTES = 5;
export const CHART_GAP_MINUTES = 10;

// Design 8 / Ticket 08 patterns, export and delete
export const PATTERNS_WINDOW_DAYS = 60;
export const PATTERNS_TIME_BUCKET_HOURS = 4;
export const PATTERNS_BUCKET_MIN = 5;
export const PATTERNS_COMPARISON_MIN = 8;
export const PATTERNS_SLEEP_SHORT_RATIO = 0.85;
export const PATTERNS_BREAK_BEFORE_MINUTES = 30;
export const PATTERNS_BREAK_AFTER_MINUTES = 45;
export const PATTERNS_SUGGESTION_MIN_LOW = 8;
export const PATTERNS_SUGGESTION_MIN_DAYS = 5;
export const PATTERNS_SUGGESTION_MIN_HIGH = 8;
export const PATTERNS_SUGGESTION_MIN_ELAPSED = 10;
export const PATTERNS_SUGGESTION_ROUND_MINUTES = 5;
export const PATTERNS_SUGGESTION_MIN_BLOCK = 20;
export const PATTERNS_SUGGESTION_MAX_BLOCK = 90;
export const PATTERNS_SUGGESTION_MIN_DIFFERENCE = 10;
export const PATTERNS_SUGGESTION_HIGH_EARLIER_MINUTES = 10;
export const PATTERNS_DISMISS_DAYS = 30;
export const EXPORT_PAGE_LIMIT = 2000;
export const EXPORT_TABLES = [
  "settings",
  "minutes",
  "nights",
  "spans",
  "checkins",
  "nudges",
  "baselines",
] as const;
export const DELETE_REVOKE_TIMEOUT_MS = 5_000;

// Design 6.6 Nudge policy
export const NUDGE_MAX_PER_EPISODE = 2;
export const NUDGE_MIN_GAP_MINUTES = 20;
export const NUDGE_FLOW_WINDOW_MINUTES = 25;
export const NUDGE_SNOOZE_GAP_MINUTES = 10;
export const NUDGE_PENDING_TTL_MINUTES = 20;
export const NUDGE_FLOW_FOCUS = 5;

// Web push (Design 6.6 and 8)
export const PUSH_MAX_DEVICES = 5;
export const PUSH_TTL_SECONDS = 600;
export const PUSH_URGENCY = "high";
export const PUSH_TOPIC = "break";
export const PUSH_TIMEOUT_MS = 10_000;
export const PUSH_TEST_COOLDOWN_MS = 30_000;
export const PUSH_TITLE = "Ready for a short break?";
export const PUSH_BODY = "Finish your thought first. Open Fitnesse to see why.";

// Design 7 Sync and schedule
export const CRON_INTERVAL_MINUTES = 5;
export const NUDGE_EVAL_LIVE_MINUTES = 10;
export const SYNC_LEASE_MINUTES = 2;
export const SYNC_OVERLAP_MINUTES = 30;
export const SYNC_FIRST_WINDOW_MINUTES = 60;
export const SYNC_MAX_BACKFILL_HOURS = 24;
export const SYNC_FAST_INTERVAL_MINUTES = 5;
export const NIGHTS_SYNC_DATES = 3;
export const NIGHTS_SYNC_ACTIVE_INTERVAL_MINUTES = 30;
export const NIGHTS_SYNC_SETTLED_INTERVAL_HOURS = 6;
export const NIGHTS_SYNC_UNTIL_LOCAL_HOUR = 14;
export const DEVICE_SYNC_INTERVAL_HOURS = 1;
export const BASELINE_SYNC_INTERVAL_HOURS = 24;
export const PRUNE_SYNC_INTERVAL_HOURS = 24;
export const MINUTES_BACKFILL_SLICE_HOURS = 12;
export const MINUTES_BACKFILL_DAYS = 14;
export const NIGHTS_BACKFILL_PER_RUN = 14;
export const NIGHTS_BACKFILL_DAYS = 42;
export const MINUTES_REFRESH_HOURS = 48;
export const MINUTES_REFRESH_INTERVAL_HOURS = 24;
export const SYNC_REPAIR_DAYS = 14;
export const SCOPE_MISSING_RETRY_HOURS = 6;
export const SYNC_RETRY_BASE_MINUTES = 5;
export const SYNC_RETRY_EXPONENT_BASE = 2;
export const SYNC_RETRY_MAX_HOURS = 2;
export const MINUTES_RETENTION_DAYS = 30;
export const PRUNE_BATCH_ROWS = 5000;
export const DATA_RETENTION_DAYS = 400;
