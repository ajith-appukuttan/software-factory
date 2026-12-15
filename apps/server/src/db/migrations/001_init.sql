-- Stage 09: sessions, their event log, files and the audit log.
-- user_id is plain text until sign-in (Stage 16) adds a users table.

CREATE TABLE sessions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  title          TEXT,
  status         TEXT NOT NULL DEFAULT 'idle',
  sdk_session_id TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX sessions_user_updated ON sessions (user_id, updated_at DESC);
CREATE INDEX sessions_status ON sessions (status);

-- The conversation's source of truth: one ordered stream per session.
CREATE TABLE events (
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  at         TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
) WITHOUT ROWID;

CREATE TABLE files (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('upload', 'output')),
  note         TEXT,
  preview      TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX files_session ON files (session_id, created_at);

-- Every permission decision. Kept when a session is deleted.
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  tool        TEXT NOT NULL,
  input       TEXT,
  tier        TEXT NOT NULL,
  rule        TEXT NOT NULL,
  decision    TEXT NOT NULL,
  decided_by  TEXT NOT NULL,
  approval_id TEXT,
  at          TEXT NOT NULL
);
CREATE INDEX audit_session ON audit_log (session_id, id);
