CREATE TABLE IF NOT EXISTS enrollments (
  id TEXT PRIMARY KEY,
  family_token_hash TEXT NOT NULL UNIQUE,
  phone_e164 TEXT NOT NULL,
  phone_hash TEXT NOT NULL,
  parent_first_name TEXT NOT NULL,
  child_first_name TEXT NOT NULL,
  relationship TEXT NOT NULL,
  lang TEXT NOT NULL CHECK (lang IN ('en','vi')),
  region TEXT NOT NULL CHECK (region IN ('VN','US')),
  tz TEXT NOT NULL,
  windows_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('awaiting_consent','active','paused','declined','unreachable','stopped')),
  -- Ruling R66: why an active enrollment was paused (the family page resumes it); null unless status is 'paused'.
  pause_reason TEXT CHECK (pause_reason IN ('distress','budget','failures')),
  created_at TEXT NOT NULL
);
-- One live enrollment per phone: declined, unreachable and stopped enrollments free the number; a paused one still holds it.
CREATE UNIQUE INDEX IF NOT EXISTS enrollments_one_live_per_phone ON enrollments(phone_hash) WHERE status IN ('awaiting_consent','active','paused');

CREATE TABLE IF NOT EXISTS consents (
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  at TEXT NOT NULL,
  heard_text_redacted TEXT NOT NULL,
  agreed INTEGER NOT NULL CHECK (agreed IN (0,1)),
  windows_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  enrollment_id TEXT REFERENCES enrollments(id),
  kind TEXT NOT NULL CHECK (kind IN ('consent','drill','coach_callback','judge')),
  scenario_id TEXT,
  variant TEXT,
  due_at TEXT NOT NULL,
  claimed_at TEXT,
  call_sid TEXT,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('passed','caught','stopped','inconclusive','no_answer','voicemail','skipped','failed')),
  started_at TEXT,
  ended_at TEXT,
  duration_sec INTEGER,
  attempt INTEGER NOT NULL DEFAULT 1,
  -- R76 review: an inconclusive drill that ended on a refusal before the pitch (the coach call-back praises it).
  refused_early INTEGER NOT NULL DEFAULT 0,
  UNIQUE (enrollment_id, kind, due_at)
);
CREATE INDEX IF NOT EXISTS calls_due ON calls(due_at) WHERE claimed_at IS NULL;

CREATE TABLE IF NOT EXISTS turns (
  call_id TEXT NOT NULL REFERENCES calls(id),
  seq INTEGER NOT NULL,
  speaker TEXT NOT NULL CHECK (speaker IN ('parent','scammer','coach','consent')),
  text_redacted TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (call_id, seq)
);

CREATE TABLE IF NOT EXISTS observations (
  phone_hash TEXT NOT NULL,
  call_id TEXT NOT NULL,
  json TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS observations_by_phone ON observations(phone_hash, at);
-- One observation per call: the outcome is written first, then replaced once the signs are known.
CREATE UNIQUE INDEX IF NOT EXISTS observations_one_per_call ON observations(call_id);

CREATE TABLE IF NOT EXISTS reports (
  call_id TEXT PRIMARY KEY,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS opt_outs (
  phone_hash TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

-- The owner let a number come back (ruling R67, owner fix): a no on a consent call before `at` no longer holds the 30-day cool-down.
CREATE TABLE IF NOT EXISTS opt_ins (
  phone_hash TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spend (
  day TEXT PRIMARY KEY,
  twilio_usd REAL NOT NULL DEFAULT 0,
  llm_usd REAL NOT NULL DEFAULT 0
);

-- A judge's run (spec §6). The number is kept only while the run lasts: erased (NULL) when its call closes; the hash stays for the limits.
CREATE TABLE IF NOT EXISTS judge_runs (
  id TEXT PRIMARY KEY,
  phone_hash TEXT NOT NULL,
  call_id TEXT,
  created_at TEXT NOT NULL,
  erased_at TEXT,
  phone_e164 TEXT,
  first_name TEXT,
  report_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS judge_runs_one_per_call ON judge_runs(call_id);
CREATE INDEX IF NOT EXISTS judge_runs_by_day ON judge_runs(created_at);

-- Wrong access codes, per hashed client address, for the daily limit on tries.
CREATE TABLE IF NOT EXISTS code_refusals (
  ip_hash TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS code_refusals_by_ip ON code_refusals(ip_hash, at);

-- Sign-ups that created an enrollment, per hashed client address, for the daily sign-up limits.
CREATE TABLE IF NOT EXISTS signups (
  ip_hash TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS signups_by_day ON signups(at);
