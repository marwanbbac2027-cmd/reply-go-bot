-- Reply Go platform schema. Timestamps are epoch milliseconds.
-- Privacy: no message text and no PSID is ever stored in plain text.
-- (A PSID/text pair exists only AES-GCM encrypted in flow_runs.ctx_enc while a run is
--  waiting on a Delay, and is erased when the run ends.)

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE sessions (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,           -- JSON
  updated_at INTEGER NOT NULL
);

CREATE TABLE pages (
  id            INTEGER PRIMARY KEY,
  fb_page_id    TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  token_enc     TEXT,                  -- AES-256-GCM, NULL when disconnected
  status        TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','disconnected')),
  connected_at  INTEGER,
  last_event_at INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE flows (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused')),
  priority   INTEGER NOT NULL DEFAULT 100,   -- lower number wins
  is_default INTEGER NOT NULL DEFAULT 0,
  page_id    INTEGER REFERENCES pages(id) ON DELETE SET NULL, -- NULL = all pages
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX one_default_flow ON flows(is_default) WHERE is_default = 1;

CREATE TABLE flow_nodes (
  flow_id  INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  node_key TEXT NOT NULL,
  type     TEXT NOT NULL,
  label    TEXT NOT NULL DEFAULT '',
  config   TEXT NOT NULL DEFAULT '{}',  -- JSON, validated per node type
  x        REAL NOT NULL DEFAULT 0,
  y        REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (flow_id, node_key)
);

CREATE TABLE flow_edges (
  flow_id       INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  edge_key      TEXT NOT NULL,
  source_key    TEXT NOT NULL,
  source_handle TEXT NOT NULL DEFAULT 'out',
  target_key    TEXT NOT NULL,
  PRIMARY KEY (flow_id, edge_key),
  UNIQUE (flow_id, source_key, source_handle)   -- one connection per output
);

CREATE TABLE flow_runs (
  id          INTEGER PRIMARY KEY,
  flow_id     INTEGER REFERENCES flows(id) ON DELETE SET NULL,
  flow_name   TEXT NOT NULL,
  flow_version INTEGER NOT NULL,
  page_id     INTEGER REFERENCES pages(id) ON DELETE SET NULL,
  event_key   TEXT NOT NULL UNIQUE,     -- sha256 of the Messenger mid (exactly-once per event)
  status      TEXT NOT NULL CHECK (status IN ('running','waiting','completed','failed')),
  current_node TEXT,
  resume_at   INTEGER,
  steps       INTEGER NOT NULL DEFAULT 0,
  sends       INTEGER NOT NULL DEFAULT 0,
  ctx_enc     TEXT,                      -- encrypted {psid,text,ts}; NULL once finished
  error       TEXT,                      -- short safe code, never content
  started_at  INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX flow_runs_due ON flow_runs(status, resume_at);
CREATE INDEX flow_runs_started ON flow_runs(started_at);

CREATE TABLE run_events (
  id        INTEGER PRIMARY KEY,
  run_id    INTEGER NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE,
  ts        INTEGER NOT NULL,
  node_key  TEXT,
  node_type TEXT,
  outcome   TEXT NOT NULL,               -- ok | branch:true | branch:false | sent | waiting | resumed | error ...
  detail    TEXT
);
CREATE INDEX run_events_run ON run_events(run_id);

CREATE TABLE inbound_log (
  id      INTEGER PRIMARY KEY,
  ts      INTEGER NOT NULL,
  page_id INTEGER,
  flow_id INTEGER,
  outcome TEXT NOT NULL                  -- flow_run | fallback_sent | fallback_failed | no_match | auto_reply_off | no_token
);
CREATE INDEX inbound_log_ts ON inbound_log(ts);

CREATE TABLE error_logs (
  id     INTEGER PRIMARY KEY,
  ts     INTEGER NOT NULL,
  source TEXT NOT NULL,
  code   TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX error_logs_ts ON error_logs(ts);

CREATE TABLE processed_events (
  key        TEXT PRIMARY KEY,           -- sha256(mid)
  expires_at INTEGER NOT NULL
);
CREATE INDEX processed_events_exp ON processed_events(expires_at);

CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE oauth_pending (
  id         INTEGER PRIMARY KEY,
  data_enc   TEXT NOT NULL,              -- encrypted [{id,name,token}]
  expires_at INTEGER NOT NULL
);
