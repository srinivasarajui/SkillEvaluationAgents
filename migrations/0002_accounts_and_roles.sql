-- Accounts (Better Auth), permission-based roles, account invitations, and links between
-- test takers (people / sessions) and their accounts.
--
-- Better Auth tables use its default camelCase column names (renamed tables via modelName in
-- src/auth/auth.ts). SQLite has no native dates or booleans here: dates are ISO-8601 strings and
-- booleans are 0/1, which is how Better Auth's D1 adapter writes them.

CREATE TABLE auth_user (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  emailVerified   INTEGER NOT NULL DEFAULT 0,
  image           TEXT,
  createdAt       TEXT NOT NULL,
  updatedAt       TEXT NOT NULL,
  username        TEXT UNIQUE,
  displayUsername TEXT,
  -- staff: signs in to the admin console (what they can do comes from their roles).
  -- participant: an employee or candidate with an account; only sees their own tests.
  kind            TEXT NOT NULL DEFAULT 'participant' CHECK (kind IN ('staff','participant')),
  banned          INTEGER NOT NULL DEFAULT 0,
  banReason       TEXT
);

CREATE TABLE auth_session (
  id        TEXT PRIMARY KEY,
  expiresAt TEXT NOT NULL,
  token     TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  ipAddress TEXT,
  userAgent TEXT,
  userId    TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE
);
CREATE INDEX idx_auth_session_user ON auth_session(userId);

CREATE TABLE auth_account (
  id                    TEXT PRIMARY KEY,
  accountId             TEXT NOT NULL,
  providerId            TEXT NOT NULL,
  userId                TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  accessToken           TEXT,
  refreshToken          TEXT,
  idToken               TEXT,
  accessTokenExpiresAt  TEXT,
  refreshTokenExpiresAt TEXT,
  scope                 TEXT,
  password              TEXT,
  createdAt             TEXT NOT NULL,
  updatedAt             TEXT NOT NULL
);
CREATE INDEX idx_auth_account_user ON auth_account(userId);
CREATE UNIQUE INDEX uq_auth_account_provider ON auth_account(providerId, accountId);

CREATE TABLE auth_verification (
  id         TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value      TEXT NOT NULL,
  expiresAt  TEXT NOT NULL,
  createdAt  TEXT NOT NULL,
  updatedAt  TEXT NOT NULL
);
CREATE INDEX idx_auth_verification_identifier ON auth_verification(identifier);

-- Sign-in rate limiting must live in the database: in-memory counters are per isolate on Workers.
CREATE TABLE auth_rate_limit (
  id          TEXT PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,
  count       INTEGER NOT NULL,
  lastRequest INTEGER NOT NULL
);

-- Roles are named sets of permissions from the catalog in src/auth/permissions.ts.
-- The system Admin role (is_system = 1) always has every permission and cannot be edited or deleted.
CREATE TABLE roles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX uq_roles_name ON roles(name COLLATE NOCASE);

CREATE TABLE role_permissions (
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE user_roles (
  user_id    TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX idx_user_roles_role ON user_roles(role_id);

INSERT INTO roles (id, name, description, is_system)
VALUES ('role_admin', 'Admin', 'Full access to everything, including users and roles.', 1);

-- Invitations to create an account (staff or participant). Only a hash of the one-time token is stored.
CREATE TABLE account_invitations (
  id               TEXT PRIMARY KEY,
  token_hash       TEXT NOT NULL UNIQUE,
  email            TEXT NOT NULL COLLATE NOCASE,
  name             TEXT NOT NULL DEFAULT '',
  kind             TEXT NOT NULL CHECK (kind IN ('staff','participant')),
  role_ids_json    TEXT NOT NULL DEFAULT '[]',        -- staff only
  person_id        TEXT REFERENCES people(id) ON DELETE CASCADE, -- participant only
  expires_at       TEXT NOT NULL,
  accepted_at      TEXT,
  accepted_user_id TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
  revoked_at       TEXT,
  created_by       TEXT,                              -- auth_user id, or 'api-key'
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_account_invitations_email ON account_invitations(email, accepted_at, revoked_at);

-- A test taker (people row) can be linked to their participant account.
ALTER TABLE people ADD COLUMN user_id TEXT REFERENCES auth_user(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX uq_people_user ON people(user_id) WHERE user_id IS NOT NULL;

-- How the test taker reaches the session: a private link only, or their account ("My tests").
ALTER TABLE sessions ADD COLUMN delivery TEXT NOT NULL DEFAULT 'link' CHECK (delivery IN ('link','account'));
-- Hash of the account link: a token derived from the server secret, so a signed-in owner can always
-- get a working link back (the original link token is only shown once).
ALTER TABLE sessions ADD COLUMN account_token_hash TEXT;
CREATE UNIQUE INDEX uq_sessions_account_token ON sessions(account_token_hash) WHERE account_token_hash IS NOT NULL;
