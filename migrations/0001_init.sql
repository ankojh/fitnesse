CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, created_at INTEGER NOT NULL);
CREATE TABLE settings (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX sessions_by_user ON sessions(user_id);
CREATE TABLE oauth_states (state_hash TEXT PRIMARY KEY, purpose TEXT NOT NULL CHECK (purpose IN ('signin','connect')),
  verifier TEXT NOT NULL, nonce TEXT NOT NULL, session_hash TEXT REFERENCES sessions(id_hash) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE connections (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, rev INTEGER NOT NULL DEFAULT 0,
  health_user_id TEXT, refresh_token_enc TEXT, access_token_enc TEXT, access_expires_at INTEGER, scopes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active','needs_reauth','not_linked','disconnected')), connected_at INTEGER, updated_at INTEGER NOT NULL);

CREATE TABLE minutes (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, minute INTEGER NOT NULL,
  hr REAL, steps INTEGER,                            -- cloud
  live_hr REAL, live_rmssd REAL, live_resp REAL,     -- bluetooth
  PRIMARY KEY (user_id, minute)) WITHOUT ROWID;
CREATE TABLE nights (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, date TEXT NOT NULL,   -- local wake date
  sleep_start INTEGER, sleep_end INTEGER, asleep_min INTEGER, awake_min INTEGER,
  hrv_ms REAL, rhr REAL, resp_rate REAL, spo2_avg REAL, temp_delta_c REAL, temp_sd_c REAL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, date)) WITHOUT ROWID;

CREATE TABLE sync_state (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lock_token TEXT, locked_until INTEGER NOT NULL DEFAULT 0, last_attempt_at INTEGER, last_success_at INTEGER,
  hr_through_minute INTEGER, steps_through_minute INTEGER, live_through_minute INTEGER,
  device_name TEXT, device_battery INTEGER, device_synced_at INTEGER);
CREATE TABLE sync_parts (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('hr','steps','nights','device','minutes_backfill','nights_backfill','baseline','prune')),
  due_at INTEGER NOT NULL, fail_count INTEGER NOT NULL DEFAULT 0, last_ok_at INTEGER, last_error TEXT,
  cursor INTEGER, range_end INTEGER,                 -- only for the two backfills
  PRIMARY KEY (user_id, part));
CREATE TABLE baselines (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, seated_hr REAL, seated_scale REAL,
  seated_n INTEGER NOT NULL, computed_at INTEGER NOT NULL);

CREATE TABLE spans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('block','break')), started_at INTEGER NOT NULL, ended_at INTEGER,
  target_min INTEGER NOT NULL, end_reason TEXT CHECK (end_reason IN ('done','break','timeout','next')), nudge_id TEXT);
CREATE UNIQUE INDEX spans_one_open ON spans(user_id) WHERE ended_at IS NULL;   -- a block and a break can never both be open
CREATE INDEX spans_by_start ON spans(user_id, started_at);
CREATE TABLE checkins (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL,
  focus INTEGER NOT NULL CHECK (focus BETWEEN 1 AND 5), source TEXT NOT NULL CHECK (source IN ('app','nudge')),
  span_id TEXT, elapsed_min INTEGER, asleep_min INTEGER);
CREATE INDEX checkins_by_time ON checkins(user_id, at);
CREATE TABLE nudges (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL,
  episode_key TEXT NOT NULL, planned_min INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','taken','snoozed','flow','dismissed','expired')), acted_at INTEGER);
CREATE INDEX nudges_by_time ON nudges(user_id, at);
CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, label TEXT, created_at INTEGER NOT NULL, last_ok_at INTEGER);
