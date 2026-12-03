-- Skill Evaluation Agents: initial schema

CREATE TABLE skills (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  category    TEXT NOT NULL DEFAULT 'General',
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE assessments (
  id               TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  role             TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 600),
  pass_score       INTEGER NOT NULL DEFAULT 60 CHECK (pass_score BETWEEN 0 AND 100),
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE assessment_skills (
  assessment_id     TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  skill_id          TEXT NOT NULL REFERENCES skills(id) ON DELETE RESTRICT,
  weight            REAL NOT NULL DEFAULT 1 CHECK (weight > 0),
  target_difficulty INTEGER NOT NULL DEFAULT 3 CHECK (target_difficulty BETWEEN 1 AND 5),
  PRIMARY KEY (assessment_id, skill_id)
);

CREATE TABLE questions (
  id               TEXT PRIMARY KEY,
  assessment_id    TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  skill_id         TEXT NOT NULL REFERENCES skills(id) ON DELETE RESTRICT,
  type             TEXT NOT NULL CHECK (type IN ('mcq', 'short_answer', 'coding')),
  difficulty       INTEGER NOT NULL DEFAULT 3 CHECK (difficulty BETWEEN 1 AND 5),
  prompt           TEXT NOT NULL,
  options_json     TEXT,             -- JSON array of strings (mcq only)
  correct_option   INTEGER,          -- index into options (mcq only)
  rubric           TEXT NOT NULL DEFAULT '',
  reference_answer TEXT NOT NULL DEFAULT '',
  language         TEXT,             -- coding only, e.g. "typescript"
  points           INTEGER NOT NULL DEFAULT 1 CHECK (points BETWEEN 1 AND 100),
  position         INTEGER NOT NULL DEFAULT 0,
  source           TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai')),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_questions_assessment ON questions(assessment_id, position);

CREATE TABLE candidates (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE attempts (
  id                 TEXT PRIMARY KEY,
  assessment_id      TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  candidate_id       TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  token_hash         TEXT NOT NULL UNIQUE,
  status             TEXT NOT NULL DEFAULT 'invited' CHECK (status IN
                       ('invited', 'in_progress', 'submitted', 'evaluating', 'evaluated', 'revoked', 'expired', 'failed')),
  invite_expires_at  TEXT NOT NULL,
  started_at         TEXT,
  deadline_at        TEXT,
  submitted_at       TEXT,
  evaluated_at       TEXT,
  overall_score      REAL,
  passed             INTEGER,
  workflow_id        TEXT,
  error              TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_attempts_assessment ON attempts(assessment_id, created_at);

CREATE TABLE answers (
  id              TEXT PRIMARY KEY,
  attempt_id      TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id     TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  response        TEXT NOT NULL DEFAULT '',
  selected_option INTEGER,
  score           REAL,              -- 0..1
  feedback        TEXT,
  confidence      REAL,              -- 0..1, AI self-reported
  evaluated_by    TEXT CHECK (evaluated_by IN ('auto', 'ai', 'human')),
  evaluated_at    TEXT,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (attempt_id, question_id)
);

CREATE TABLE attempt_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id  TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_events_attempt ON attempt_events(attempt_id);

CREATE TABLE skill_results (
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  skill_id   TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  score      REAL NOT NULL,          -- 0..100
  level      TEXT NOT NULL,
  PRIMARY KEY (attempt_id, skill_id)
);

CREATE TABLE reports (
  attempt_id     TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  summary        TEXT NOT NULL,
  strengths_json TEXT NOT NULL DEFAULT '[]',
  gaps_json      TEXT NOT NULL DEFAULT '[]',
  recommendation TEXT NOT NULL CHECK (recommendation IN ('strong_yes', 'yes', 'lean_no', 'no')),
  generated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
