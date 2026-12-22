-- Dates are Unix milliseconds. No email, real name, IP or HWID is stored.

CREATE TABLE users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  nickname       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT,
  recovery_hash  TEXT,
  avatar         TEXT NOT NULL DEFAULT 'crosshair',
  role           TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player','moderator','admin','owner')),
  elo            INTEGER NOT NULL DEFAULT 1000,
  public_history INTEGER NOT NULL DEFAULT 1,
  banned_until   INTEGER,
  ban_reason     TEXT,
  deleted_at     INTEGER,
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_users_elo ON users (elo DESC);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('web','launcher')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions (user_id);

CREATE TABLE launcher_auth (
  code        TEXT PRIMARY KEY,
  user_code   TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL,
  user_id     INTEGER REFERENCES users (id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE maps (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE game_servers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  host           TEXT NOT NULL,
  port           INTEGER NOT NULL,
  password       TEXT NOT NULL DEFAULT '',
  webhook_secret TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL
);

CREATE TABLE queue (
  user_id   INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL
);

CREATE TABLE penalties (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  until      INTEGER NOT NULL
);
CREATE INDEX idx_penalties_user ON penalties (user_id, created_at);

CREATE TABLE matches (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  state         TEXT NOT NULL CHECK (state IN
                  ('ready','voting','waiting_server','live','awaiting_result','finished','cancelled')),
  created_at    INTEGER NOT NULL,
  deadline      INTEGER,
  map_id        TEXT REFERENCES maps (id),
  server_id     INTEGER REFERENCES game_servers (id) ON DELETE SET NULL,
  started_at    INTEGER,
  finished_at   INTEGER,
  score_a       INTEGER,
  score_b       INTEGER,
  forfeit       INTEGER NOT NULL DEFAULT 0,
  result_source TEXT CHECK (result_source IN ('staff','server')),
  cancel_reason TEXT
);
CREATE INDEX idx_matches_state ON matches (state, created_at);

CREATE TABLE match_players (
  match_id   INTEGER NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users (id),
  team       TEXT CHECK (team IN ('A','B')),
  captain    INTEGER NOT NULL DEFAULT 0,
  accepted   INTEGER NOT NULL DEFAULT 0,
  queued_at  INTEGER NOT NULL,
  elo_before INTEGER NOT NULL,
  elo_delta  INTEGER NOT NULL DEFAULT 0,
  kills      INTEGER,
  deaths     INTEGER,
  assists    INTEGER,
  mvps       INTEGER,
  PRIMARY KEY (match_id, user_id)
);
CREATE INDEX idx_match_players_user ON match_players (user_id, match_id);

CREATE TABLE map_votes (
  match_id INTEGER NOT NULL,
  user_id  INTEGER NOT NULL,
  map_id   TEXT NOT NULL REFERENCES maps (id),
  PRIMARY KEY (match_id, user_id),
  FOREIGN KEY (match_id, user_id) REFERENCES match_players (match_id, user_id) ON DELETE CASCADE
);

-- Score reported by a captain. It is only a report: staff records the result.
CREATE TABLE score_claims (
  match_id   INTEGER NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  team       TEXT NOT NULL CHECK (team IN ('A','B')),
  user_id    INTEGER NOT NULL REFERENCES users (id),
  score_a    INTEGER NOT NULL,
  score_b    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, team)
);

CREATE TABLE elo_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  match_id   INTEGER REFERENCES matches (id) ON DELETE SET NULL,
  delta      INTEGER NOT NULL,
  elo_after  INTEGER NOT NULL,
  reason     TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_elo_events_user ON elo_events (user_id, id);

CREATE TABLE reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users (id),
  target_id   INTEGER NOT NULL REFERENCES users (id),
  match_id    INTEGER REFERENCES matches (id) ON DELETE SET NULL,
  reason      TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected')),
  resolution  TEXT,
  handled_by  INTEGER REFERENCES users (id),
  handled_at  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_reports_status ON reports (status, created_at);

CREATE TABLE disputes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id    INTEGER NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  opened_by   INTEGER NOT NULL REFERENCES users (id),
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','kept','corrected','voided')),
  resolution  TEXT,
  handled_by  INTEGER REFERENCES users (id),
  handled_at  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_disputes_one_open ON disputes (match_id) WHERE status = 'open';

CREATE TABLE news (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  author_id  INTEGER REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   INTEGER REFERENCES users (id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  details    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- Maps present in the CS Reborn installation (build 50).
INSERT INTO maps (id, name, active) VALUES
  ('de_dust2',    'Dust II',     1),
  ('de_mirage',   'Mirage',      1),
  ('de_inferno',  'Inferno',     1),
  ('de_cache',    'Cache',       1),
  ('de_nuke',     'Nuke',        1),
  ('de_overpass', 'Overpass',    1),
  ('de_train',    'Train',       1),
  ('de_cbble',    'Cobblestone', 0),
  ('de_canals',   'Canals',      0),
  ('de_austria',  'Austria',     0);
