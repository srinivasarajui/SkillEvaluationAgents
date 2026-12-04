-- 0003: schema for the feature wave (docs/IMPLEMENTATION_PLAN.md §2–3).
--
-- Session lifecycle and adaptivity (WP A), proctoring (WP B), scope model (WP C), question bank builds and
-- the Bank Steward (WP D), staff agents (WP E). Every change is additive: existing CHECK constraints are
-- not changed (SQLite would need a table rebuild), so new states get new columns instead, e.g.
-- sessions.end_reason keeps its four values and sessions.end_kind carries the new outcome.
--
-- Conventions: ids are TEXT (crypto.randomUUID or a prefixed id); times are ISO-8601 strings; booleans 0/1;
-- *_json columns hold JSON text. NULL in an "override" column means "follow the default".

-- ---------------------------------------------------------------------------------------------------
-- Groups: cohorts (a hiring drive or batch chosen at invite) and teams (employees). Exposure soft caps
-- count per cohort and per team (ARCHITECTURE §5). A NULL cohort/team on a session is never a shared group.
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE cohorts (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'drive' CHECK (kind IN ('drive','batch','other')),
  starts_on   TEXT,
  ends_on     TEXT,
  description TEXT NOT NULL DEFAULT '',
  archived    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX uq_cohorts_name ON cohorts(name COLLATE NOCASE);

CREATE TABLE teams (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  parent_id   TEXT REFERENCES teams(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '',
  archived    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX uq_teams_name ON teams(name COLLATE NOCASE);

-- Team membership of test takers (people). A session records the one team it counts for (sessions.team_id),
-- chosen at invite; by default the person's team when they belong to exactly one.
CREATE TABLE team_members (
  team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  person_id  TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (team_id, person_id)
);
CREATE INDEX idx_team_members_person ON team_members(person_id);

-- ---------------------------------------------------------------------------------------------------
-- Tests
-- ---------------------------------------------------------------------------------------------------
-- Proctoring level. Decision default: hiring 'browser', internal 'off' (code sets it from the purpose on create;
-- existing tests are backfilled below).
ALTER TABLE tests ADD COLUMN proctoring_level TEXT NOT NULL DEFAULT 'off' CHECK (proctoring_level IN ('off','browser','camera'));
-- Share of primary items the Calibrator may make deliberate surprises (never two in a row, at most 20%).
ALTER TABLE tests ADD COLUMN surprise_rate REAL NOT NULL DEFAULT 0.15 CHECK (surprise_rate >= 0 AND surprise_rate <= 0.2);
-- LLM Calibrator switch for this test. NULL = follow env AGENT_RUNTIME ('off' default). 'shadow' is reserved.
ALTER TABLE tests ADD COLUMN agent_runtime TEXT CHECK (agent_runtime IN ('off','shadow','on'));
-- Effective scope (includes + built-ins + implied − excludes) frozen at publish, and the scope version used.
ALTER TABLE tests ADD COLUMN scope_snapshot_json TEXT;
ALTER TABLE tests ADD COLUMN scope_version INTEGER NOT NULL DEFAULT 1;
-- Exposure control (ARCHITECTURE §5).
ALTER TABLE tests ADD COLUMN default_cohort_id TEXT REFERENCES cohorts(id) ON DELETE SET NULL;
ALTER TABLE tests ADD COLUMN exposure_window_days INTEGER NOT NULL DEFAULT 90 CHECK (exposure_window_days BETWEEN 1 AND 3650);
ALTER TABLE tests ADD COLUMN exposure_soft_cap INTEGER NOT NULL DEFAULT 3 CHECK (exposure_soft_cap >= 1);
ALTER TABLE tests ADD COLUMN expected_sessions_90d INTEGER;

UPDATE tests SET proctoring_level = 'browser' WHERE purpose = 'hiring';

-- ---------------------------------------------------------------------------------------------------
-- Sessions
-- ---------------------------------------------------------------------------------------------------
-- How the session ended, per the owner's decisions (end_reason stays as the mechanical reason):
--   completed               every question done (max_questions / exhausted)
--   ended_early             "End test" clicked: no score, level or report score is produced
--   time_up                 time ran out while the taker was active: scored normally
--   left_without_finishing  walked away (no activity in the last 2 minutes) and time ran out: scored for staff only
ALTER TABLE sessions ADD COLUMN end_kind TEXT CHECK (end_kind IN ('completed','ended_early','time_up','left_without_finishing'));
-- Who may see the score: 'default' follows tests.report_visibility; 'staff' hides it from the taker;
-- 'none' means no score exists (ended early).
ALTER TABLE sessions ADD COLUMN score_visibility TEXT NOT NULL DEFAULT 'default' CHECK (score_visibility IN ('default','staff','none'));
-- Seeded RNG for this session (first item, surprises, shuffles, exposure tie-breaks). Set at start.
ALTER TABLE sessions ADD COLUMN seed TEXT;
-- 1 = legacy scoring; 2 = fixed prior N(3,1.25), follow-ups weight 0 (ARCHITECTURE §4.7). New sessions decide at start.
ALTER TABLE sessions ADD COLUMN scoring_version INTEGER NOT NULL DEFAULT 1;
-- Last answer or heartbeat; "active" at time-up means within the last 2 minutes.
ALTER TABLE sessions ADD COLUMN last_activity_at TEXT;
-- The item the taker was on when the session ended early (session_items.id).
ALTER TABLE sessions ADD COLUMN ended_item_id TEXT;
-- Groups for exposure control.
ALTER TABLE sessions ADD COLUMN cohort_id TEXT REFERENCES cohorts(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD COLUMN team_id TEXT REFERENCES teams(id) ON DELETE SET NULL;
-- Proctoring: per-invitation override of tests.proctoring_level (NULL = the test's level), e.g. an
-- accessibility accommodation, with the reason staff gave.
ALTER TABLE sessions ADD COLUMN proctoring_level TEXT CHECK (proctoring_level IN ('off','browser','camera'));
ALTER TABLE sessions ADD COLUMN proctoring_override_reason TEXT;
-- What the taker agreed to on the intro screen: {"at","level","camera":"granted|refused|unavailable|opted_out", ...}.
ALTER TABLE sessions ADD COLUMN proctoring_consent_json TEXT;
-- Client lease: one live browser per session (a second device or browser shows up as a lease conflict).
ALTER TABLE sessions ADD COLUMN client_lease_id TEXT;
ALTER TABLE sessions ADD COLUMN client_lease_expires_at TEXT;
-- Network and browser seen at start, compared on later requests (an IP change is a neutral fact).
ALTER TABLE sessions ADD COLUMN client_ip TEXT;
ALTER TABLE sessions ADD COLUMN client_user_agent TEXT;

UPDATE sessions SET end_kind = CASE end_reason
    WHEN 'finished_early' THEN 'ended_early'
    WHEN 'time_up' THEN 'time_up'
    WHEN 'max_questions' THEN 'completed'
    WHEN 'exhausted' THEN 'completed'
  END
  WHERE end_reason IS NOT NULL;

CREATE INDEX idx_sessions_person ON sessions(person_id, created_at);
CREATE INDEX idx_sessions_cohort ON sessions(cohort_id) WHERE cohort_id IS NOT NULL;
CREATE INDEX idx_sessions_team ON sessions(team_id) WHERE team_id IS NOT NULL;

-- Per-item scoring weight: NULL = default for its kind; 0 = excluded from scoring (logged).
ALTER TABLE session_items ADD COLUMN scoring_weight REAL;

-- ---------------------------------------------------------------------------------------------------
-- Exposure: which person has seen which bank question. The unique index is the hard "never twice" rule;
-- insert the exposure in the same D1 batch as the session item, and re-select on a unique conflict.
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE exposures (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  person_id   TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item_id     TEXT,
  test_id     TEXT,
  cohort_id   TEXT,
  team_id     TEXT,
  exposed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX uq_exposures_person_question ON exposures(person_id, question_id);
CREATE INDEX idx_exposures_question ON exposures(question_id, exposed_at);
CREATE INDEX idx_exposures_cohort ON exposures(cohort_id, question_id, exposed_at);
CREATE INDEX idx_exposures_team ON exposures(team_id, question_id, exposed_at);
CREATE INDEX idx_exposures_session ON exposures(session_id);

-- Backfill from items already served (older data may hold repeats for one person: keep the first).
INSERT OR IGNORE INTO exposures (question_id, person_id, session_id, item_id, test_id, exposed_at)
  SELECT si.question_id, s.person_id, si.session_id, si.id, s.test_id, si.presented_at
  FROM session_items si
  JOIN sessions s ON s.id = si.session_id
  JOIN questions q ON q.id = si.question_id
  WHERE si.question_id IS NOT NULL
  ORDER BY si.presented_at;

-- ---------------------------------------------------------------------------------------------------
-- Calibrator decisions: one row per primary-item choice, whatever made it (random first item, the
-- engine, or the LLM Calibrator), with the guardrail checks and what was actually served.
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE calibration_decisions (
  session_id         TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq                INTEGER NOT NULL,
  item_id            TEXT,
  source             TEXT NOT NULL CHECK (source IN ('random','engine','agent')),
  state_json         TEXT NOT NULL DEFAULT '{}',   -- abilities, recent items, counts the decision saw
  rec_json           TEXT,                         -- engine recommendation
  envelope_json      TEXT,                         -- allowed targets after guardrails G1–G7
  agent_json         TEXT,                         -- raw agent proposal, when the agent ran
  target_json        TEXT NOT NULL,                -- resolved target {topic_id, subtopic_id, type, difficulty}
  surprise           TEXT CHECK (surprise IN ('harder','easier')),
  reason             TEXT,
  fallback_reason    TEXT,
  violations_json    TEXT,
  rng_json           TEXT,
  served_question_id TEXT,
  served_difficulty  INTEGER,
  served_tier        TEXT CHECK (served_tier IN ('T1','T2','T3','T4','live','none')),
  model              TEXT,
  prompt_version     TEXT,
  latency_ms         INTEGER,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (session_id, seq)
);

-- ---------------------------------------------------------------------------------------------------
-- Proctoring (WP B). Signals are recorded, never blocking, never changing a score.
-- ---------------------------------------------------------------------------------------------------
-- type examples: tab_hidden, window_blur, fullscreen_exit, copy, cut, paste, context_menu, second_tab,
-- second_device, ip_change, ua_change, idle, camera_denied, camera_lost, no_face, multiple_faces, consent.
CREATE TABLE proctor_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item_id     TEXT,
  type        TEXT NOT NULL,
  severity    TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','low','medium','high')),
  duration_ms INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  client_at   TEXT,                                -- the browser's clock, for ordering only
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_proctor_events_session ON proctor_events(session_id, occurred_at);

-- Camera snapshots: the image lives in the private R2 bucket SNAPSHOTS under r2_key. Purged after 90 days
-- (object deleted, row kept with deleted_at so the timeline still shows that a snapshot existed).
CREATE TABLE proctor_snapshots (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  r2_key     TEXT NOT NULL UNIQUE,
  reason     TEXT NOT NULL CHECK (reason IN ('random','event','check')),
  event_id   INTEGER REFERENCES proctor_events(id) ON DELETE SET NULL,
  face_count INTEGER,
  width      INTEGER,
  height     INTEGER,
  bytes      INTEGER,
  taken_at   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);
CREATE INDEX idx_proctor_snapshots_session ON proctor_snapshots(session_id, taken_at);
CREATE INDEX idx_proctor_snapshots_purge ON proctor_snapshots(created_at) WHERE deleted_at IS NULL;

-- Integrity summary per session (advisory; a person reviews it).
CREATE TABLE integrity_reviews (
  session_id   TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  level        TEXT NOT NULL CHECK (level IN ('low','medium','high')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  computed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewed')),
  reviewed_by  TEXT,                               -- auth_user id, or 'api-key'
  reviewed_at  TEXT,
  note         TEXT NOT NULL DEFAULT ''
);

-- ---------------------------------------------------------------------------------------------------
-- Scope model (WP C). Terms are a shared vocabulary; scope_items attach them to a topic (or sub-topic,
-- which is a topics row), a test, or one topic inside a test. A test inherits and can only narrow.
-- Exclusions always win.
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE scope_terms (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('technology','framework','library','concept')),
  name          TEXT NOT NULL,
  aliases_json  TEXT NOT NULL DEFAULT '[]',
  versions_json TEXT NOT NULL DEFAULT '[]',
  parent_id     TEXT REFERENCES scope_terms(id) ON DELETE SET NULL,
  relation      TEXT CHECK (relation IN ('builtin','implies','ecosystem')),   -- how this term relates to parent_id
  description   TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','draft')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX uq_scope_terms_name ON scope_terms(kind, name COLLATE NOCASE);
CREATE INDEX idx_scope_terms_parent ON scope_terms(parent_id);

CREATE TABLE scope_items (
  id         TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('topic','test','test_topic')),
  owner_id   TEXT NOT NULL,                        -- topics.id | tests.id | '<test_id>:<topic_id>'
  term_id    TEXT NOT NULL REFERENCES scope_terms(id) ON DELETE CASCADE,
  version    TEXT,
  mode       TEXT NOT NULL DEFAULT 'include' CHECK (mode IN ('include','exclude')),
  note       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (owner_kind, owner_id, term_id)
);
CREATE INDEX idx_scope_items_term ON scope_items(term_id);

CREATE TABLE question_terms (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  term_id     TEXT NOT NULL REFERENCES scope_terms(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('uses','assesses')),
  PRIMARY KEY (question_id, term_id, role)
);
CREATE INDEX idx_question_terms_term ON question_terms(term_id);

ALTER TABLE topics ADD COLUMN scope_version INTEGER NOT NULL DEFAULT 1;

-- ---------------------------------------------------------------------------------------------------
-- Question bank: build provenance, checks, review and Steward signals on questions (WP C, D).
-- questions.status keeps draft/active/retired; a rejected draft is retired with retired_reason.
-- ---------------------------------------------------------------------------------------------------
ALTER TABLE questions ADD COLUMN build_id TEXT;
ALTER TABLE questions ADD COLUMN scope_check TEXT NOT NULL DEFAULT 'pending' CHECK (scope_check IN ('pending','pass','fail','overridden'));
ALTER TABLE questions ADD COLUMN scope_checked_version INTEGER;
ALTER TABLE questions ADD COLUMN scope_report_json TEXT;
ALTER TABLE questions ADD COLUMN blind_solve TEXT CHECK (blind_solve IN ('pass','fail','disputed','skipped'));
ALTER TABLE questions ADD COLUMN est_difficulty INTEGER CHECK (est_difficulty BETWEEN 1 AND 5);
ALTER TABLE questions ADD COLUMN difficulty_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE questions ADD COLUMN rest_until TEXT;                 -- rotated out: not served before this time
ALTER TABLE questions ADD COLUMN minhash TEXT;                    -- near-duplicate signature (JSON array)
ALTER TABLE questions ADD COLUMN replaces_id TEXT REFERENCES questions(id) ON DELETE SET NULL;
ALTER TABLE questions ADD COLUMN retired_reason TEXT;
ALTER TABLE questions ADD COLUMN flags_json TEXT NOT NULL DEFAULT '[]'; -- e.g. ["level_mismatch","near_duplicate"]
ALTER TABLE questions ADD COLUMN reviewed_by TEXT;
ALTER TABLE questions ADD COLUMN reviewed_at TEXT;
CREATE INDEX idx_questions_build ON questions(build_id) WHERE build_id IS NOT NULL;

-- Bank builds: one generation run over several levels, types and sub-topics. D1 holds the progress.
CREATE TABLE bank_builds (
  id              TEXT PRIMARY KEY,
  requested_by    TEXT NOT NULL,                   -- auth_user id, 'api-key', or 'steward'
  thread_id       TEXT,                            -- staff agent thread that started it
  test_id         TEXT REFERENCES tests(id) ON DELETE SET NULL,
  target_kind     TEXT NOT NULL DEFAULT 'topic' CHECK (target_kind IN ('test','topic','subtopic','type')),
  scope_json      TEXT NOT NULL DEFAULT '{}',      -- what the build covers
  spread_json     TEXT NOT NULL DEFAULT '{}',      -- {mode:'range'|'explicit'|'balanced'|'gaps', ...}
  plan_json       TEXT NOT NULL DEFAULT '[]',      -- the expanded cells
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','cancelled','failed')),
  total           INTEGER NOT NULL DEFAULT 0,
  batches         INTEGER NOT NULL DEFAULT 0,
  batches_done    INTEGER NOT NULL DEFAULT 0,
  made            INTEGER NOT NULL DEFAULT 0,
  flagged         INTEGER NOT NULL DEFAULT 0,
  rejected        INTEGER NOT NULL DEFAULT 0,
  rejected_json   TEXT NOT NULL DEFAULT '{}',      -- counts by reason
  summary_json    TEXT,
  error           TEXT,
  parent_build_id TEXT REFERENCES bank_builds(id) ON DELETE SET NULL,
  workflow_id     TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT,
  finished_at     TEXT
);
CREATE INDEX idx_bank_builds_created ON bank_builds(created_at);

-- One planned question in a build (a cell slot), and what became of it.
CREATE TABLE bank_build_items (
  id          TEXT PRIMARY KEY,
  build_id    TEXT NOT NULL REFERENCES bank_builds(id) ON DELETE CASCADE,
  batch_no    INTEGER NOT NULL,
  topic_id    TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  subtopic_id TEXT REFERENCES topics(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('mcq_single','mcq_multi','text','coding','matching','ordering')),
  difficulty  INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  status      TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','made','flagged','rejected')),
  question_id TEXT REFERENCES questions(id) ON DELETE SET NULL,
  reason      TEXT,                                -- rejection or flag reason
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT
);
CREATE INDEX idx_bank_build_items_build ON bank_build_items(build_id, batch_no);

-- Observed statistics per question (Steward roll-up).
CREATE TABLE question_stats (
  question_id     TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  n               INTEGER NOT NULL DEFAULT 0,
  facility        REAL,
  obs_difficulty  REAL,
  obs_se          REAL,
  infit           REAL,
  outfit          REAL,
  exposures_all   INTEGER NOT NULL DEFAULT 0,
  exposures_90d   INTEGER NOT NULL DEFAULT 0,
  cohorts_90d     INTEGER NOT NULL DEFAULT 0,
  last_exposed_at TEXT,
  updated_at      TEXT
);

-- Bank Steward proposals; nothing changes until staff approve.
CREATE TABLE steward_proposals (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN
                  ('fill_gap','relabel','rotate_out','retire','merge_duplicate','out_of_scope','refresh','review_key')),
  question_id   TEXT REFERENCES questions(id) ON DELETE CASCADE,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','applied','superseded')),
  run_id        TEXT,
  decided_by    TEXT,
  decided_at    TEXT,
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_steward_proposals_status ON steward_proposals(status, kind);
CREATE INDEX idx_steward_proposals_question ON steward_proposals(question_id);

-- Audit of difficulty relabels (questions.difficulty_version is bumped).
CREATE TABLE question_relabels (
  id             TEXT PRIMARY KEY,
  question_id    TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  old_difficulty INTEGER NOT NULL,
  new_difficulty INTEGER NOT NULL,
  version        INTEGER NOT NULL,
  proposal_id    TEXT REFERENCES steward_proposals(id) ON DELETE SET NULL,
  evidence_json  TEXT NOT NULL DEFAULT '{}',
  approved_by    TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_question_relabels_question ON question_relabels(question_id);

-- ---------------------------------------------------------------------------------------------------
-- Agents (WP E and every LLM role): one row per LLM call, and the staff chat threads per user.
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE agent_runs (
  id             TEXT PRIMARY KEY,
  role           TEXT NOT NULL,                    -- calibrator, scope_judge, author, steward, staff, ...
  model          TEXT NOT NULL,
  prompt_version TEXT,
  input_hash     TEXT,
  session_id     TEXT,
  build_id       TEXT,
  thread_id      TEXT,
  tokens_in      INTEGER,
  tokens_out     INTEGER,
  latency_ms     INTEGER,
  outcome        TEXT NOT NULL CHECK (outcome IN ('ok','invalid','fallback','timeout','error')),
  error          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_agent_runs_role ON agent_runs(role, created_at);
CREATE INDEX idx_agent_runs_session ON agent_runs(session_id) WHERE session_id IS NOT NULL;
CREATE INDEX idx_agent_runs_build ON agent_runs(build_id) WHERE build_id IS NOT NULL;

-- A staff chat thread. The conversation itself lives in the StaffAgent Durable Object named
-- '<user_id>:<thread id>'; this row lists threads for the UI.
CREATE TABLE agent_threads (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  persona        TEXT NOT NULL CHECK (persona IN ('question_author','test_builder','copilot')),
  title          TEXT NOT NULL DEFAULT '',
  test_id        TEXT REFERENCES tests(id) ON DELETE SET NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_agent_threads_user ON agent_threads(user_id, last_active_at);
