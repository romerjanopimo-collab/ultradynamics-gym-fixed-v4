-- Ultradynamics Gym database (SQLite dialect, runs in the browser via sql.js)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(email)) BETWEEN 3 AND 120),
  phone         TEXT CHECK (phone IS NULL OR length(trim(phone)) <= 30),
  password_hash TEXT NOT NULL,             -- PBKDF2-SHA256, never the plain password
  salt          TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS signups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  email      TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(email)) BETWEEN 3 AND 120),
  phone      TEXT CHECK (phone IS NULL OR length(trim(phone)) <= 30),
  plan       TEXT NOT NULL DEFAULT 'Plus' CHECK (plan IN ('Basic','Plus','Elite')),
  goal       TEXT NOT NULL CHECK (length(trim(goal)) BETWEEN 1 AND 60),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS IX_signups_created_at ON signups (created_at);
CREATE INDEX IF NOT EXISTS IX_signups_user_id ON signups (user_id);

CREATE TABLE IF NOT EXISTS payments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  signup_id    INTEGER NOT NULL UNIQUE REFERENCES signups(id) ON DELETE CASCADE,
  method       TEXT NOT NULL CHECK (method IN ('GCash','Maya','Bank Transfer')),
  amount       NUMERIC NOT NULL CHECK (amount > 0),
  reference_no TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(reference_no)) BETWEEN 6 AND 40),
  proof        TEXT,                       -- receipt image as a data URL
  status       TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Verified','Rejected')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (method, reference_no)
);
CREATE INDEX IF NOT EXISTS IX_payments_status ON payments (status);
