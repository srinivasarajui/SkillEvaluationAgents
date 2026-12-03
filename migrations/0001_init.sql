-- Skill Evaluation Agents v0.2: adaptive, agent-conducted evaluations.

-- Two-level catalog: parent_id NULL = topic, otherwise sub-topic of parent.
CREATE TABLE topics (
  id          TEXT PRIMARY KEY,
  parent_id   TEXT REFERENCES topics(id) ON DELETE RESTRICT,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX uq_topics_name ON topics(COALESCE(parent_id, ''), name COLLATE NOCASE);

-- Question bank. content_json is safe to show; answer_key_json never leaves the server.
CREATE TABLE questions (
  id              TEXT PRIMARY KEY,
  topic_id        TEXT NOT NULL REFERENCES topics(id) ON DELETE RESTRICT,
  subtopic_id     TEXT REFERENCES topics(id) ON DELETE RESTRICT,
  type            TEXT NOT NULL CHECK (type IN ('mcq_single','mcq_multi','text','coding','matching','ordering')),
  difficulty      INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  focus           TEXT NOT NULL DEFAULT 'knowledge'
                    CHECK (focus IN ('knowledge','application','design','best_practice','debugging')),
  prompt          TEXT NOT NULL,
  content_json    TEXT NOT NULL DEFAULT '{}',
  answer_key_json TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ai','ai_live')),
  times_used      INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_questions_pick ON questions(topic_id, status, type, difficulty);

CREATE TABLE tests (
  id                      TEXT PRIMARY KEY,
  title                   TEXT NOT NULL,
  description             TEXT NOT NULL DEFAULT '',
  purpose                 TEXT NOT NULL DEFAULT 'hiring' CHECK (purpose IN ('hiring','internal')),
  duration_minutes        INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 300),
  start_difficulty        INTEGER NOT NULL DEFAULT 3 CHECK (start_difficulty BETWEEN 1 AND 5),
  max_questions           INTEGER NOT NULL DEFAULT 40 CHECK (max_questions BETWEEN 1 AND 200),
  question_types_json     TEXT NOT NULL,
  source_mode             TEXT NOT NULL DEFAULT 'hybrid' CHECK (source_mode IN ('hybrid','bank_only','ai_only')),
  followups_enabled       INTEGER NOT NULL DEFAULT 1,
  max_followups           INTEGER NOT NULL DEFAULT 1 CHECK (max_followups BETWEEN 0 AND 3),
  report_visibility       TEXT NOT NULL DEFAULT 'evaluator'
                            CHECK (report_visibility IN ('evaluator','candidate_summary','candidate_full')),
  status                  TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE test_topics (
  test_id           TEXT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  topic_id          TEXT NOT NULL REFERENCES topics(id) ON DELETE RESTRICT,
  weight            REAL NOT NULL DEFAULT 1 CHECK (weight > 0),
  subtopic_ids_json TEXT NOT NULL DEFAULT '[]',   -- [] = all sub-topics of the topic
  position          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (test_id, topic_id)
);

CREATE TABLE people (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind       TEXT NOT NULL DEFAULT 'candidate' CHECK (kind IN ('candidate','employee')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessions (
  id                TEXT PRIMARY KEY,
  test_id           TEXT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  person_id         TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  token_hash        TEXT NOT NULL UNIQUE,
  status            TEXT NOT NULL DEFAULT 'invited' CHECK (status IN
                      ('invited','in_progress','completed','evaluating','evaluated','failed','revoked','expired')),
  invite_expires_at TEXT NOT NULL,
  started_at        TEXT,
  deadline_at       TEXT,
  ended_at          TEXT,
  end_reason        TEXT CHECK (end_reason IN ('finished_early','time_up','max_questions','exhausted')),
  overall_score     REAL,
  evaluated_at      TEXT,
  workflow_id       TEXT,
  error             TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_sessions_test ON sessions(test_id, created_at);
CREATE INDEX idx_sessions_deadline ON sessions(status, deadline_at);

-- Each question as presented in a session (snapshot), incl. follow-ups.
CREATE TABLE session_items (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  question_id     TEXT REFERENCES questions(id) ON DELETE SET NULL,
  parent_item_id  TEXT REFERENCES session_items(id) ON DELETE CASCADE,
  topic_id        TEXT NOT NULL REFERENCES topics(id),
  subtopic_id     TEXT REFERENCES topics(id),
  type            TEXT NOT NULL,
  difficulty      INTEGER NOT NULL,
  focus           TEXT NOT NULL DEFAULT 'knowledge',
  prompt          TEXT NOT NULL,
  content_json    TEXT NOT NULL DEFAULT '{}',
  answer_key_json TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'presented' CHECK (status IN ('presented','answered','graded','skipped')),
  response_json   TEXT,
  score           REAL,
  feedback        TEXT,
  confidence      REAL,
  graded_by       TEXT CHECK (graded_by IN ('auto','ai','human')),
  presented_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  answered_at     TEXT,
  graded_at       TEXT,
  UNIQUE (session_id, seq)
);
-- NFR-6: at most one open (presented) item per session.
CREATE UNIQUE INDEX uq_items_open ON session_items(session_id) WHERE status = 'presented';

CREATE TABLE session_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_events_session ON session_events(session_id);

CREATE TABLE topic_results (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  topic_id   TEXT NOT NULL REFERENCES topics(id),
  score      REAL,          -- 0..10, NULL = not assessed
  level      TEXT,
  theta      REAL,
  std_error  REAL,
  items      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, topic_id)
);

CREATE TABLE reports (
  session_id       TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  coverage_json    TEXT NOT NULL,
  summary          TEXT NOT NULL,
  topics_json      TEXT NOT NULL DEFAULT '[]',
  recommendation   TEXT CHECK (recommendation IN ('strong_yes','yes','lean_no','no')),
  learning_plan_json TEXT NOT NULL DEFAULT '[]',
  generated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
