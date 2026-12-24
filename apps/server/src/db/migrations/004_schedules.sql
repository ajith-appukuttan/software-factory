-- Stage 15: scheduled tasks. Exactly one of cron (repeating) and run_at (once) is set.
CREATE TABLE schedules (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  name                   TEXT NOT NULL,
  prompt                 TEXT NOT NULL,
  cron                   TEXT,
  run_at                 TEXT,
  tz                     TEXT NOT NULL,
  enabled                INTEGER NOT NULL DEFAULT 1,
  notify                 TEXT NOT NULL DEFAULT '{"email":false,"push":true}',
  last_run_at            TEXT,
  last_session_id        TEXT,
  created_by_session_id  TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  CHECK ((cron IS NULL) <> (run_at IS NULL))
);
CREATE INDEX schedules_user ON schedules (user_id, created_at);

-- Every time a schedule fired: the session it started, or why it didn't run.
CREATE TABLE schedule_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id  TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  at           TEXT NOT NULL,
  outcome      TEXT NOT NULL,            -- started | skipped | failed
  session_id   TEXT,
  reason       TEXT
);
CREATE INDEX schedule_runs_schedule ON schedule_runs (schedule_id, at DESC);

-- Browsers that asked for notifications (web push).
CREATE TABLE push_subscriptions (
  endpoint    TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  keys        TEXT NOT NULL,             -- {"p256dh": "...", "auth": "..."}
  created_at  TEXT NOT NULL
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

-- A session a schedule started (it runs unattended).
ALTER TABLE sessions ADD COLUMN schedule_id TEXT;
