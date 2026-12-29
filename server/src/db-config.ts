import { db } from './db.js';

/**
 * Schema additions for bot settings, memory over time and hibernation.
 * Kept out of db.ts on purpose: everything here is idempotent (CREATE IF NOT EXISTS
 * and ALTERs guarded by a column check), so it is safe on old and new databases.
 */

function hasColumn(table: string, col: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((c) => c.name === col);
}

function addColumn(table: string, col: string, ddl: string) {
  // A table that is created later in this file (or in db.ts) simply has nothing to add yet.
  if (!hasColumn(table, col)) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`); } catch { /* no such table yet */ }
  }
}

addColumn('skill_library', 'source', "TEXT NOT NULL DEFAULT 'manual'");

addColumn('skills', 'description', "TEXT NOT NULL DEFAULT ''");
addColumn('skills', 'updated_at', 'INTEGER');
/** Set when a Bot is deleted: it leaves the list and gives its screen back, but can still be brought back for a while. */
addColumn('bots', 'deleted_at', 'INTEGER');
/** 1 once the Bot has said hello in its first, still empty conversation (see maybeWelcome in routes.ts). */
addColumn('bots', 'welcomed', 'INTEGER NOT NULL DEFAULT 0');
/** 'chat' = saved by the bot's remember tool, 'learned' = extracted by consolidation. */
addColumn('memories', 'source', "TEXT NOT NULL DEFAULT 'chat'");

db.exec(`
CREATE TABLE IF NOT EXISTS memory_jobs (
  bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
  last_consolidated_at INTEGER NOT NULL DEFAULT 0,
  last_result TEXT
);
CREATE TABLE IF NOT EXISTS compactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  method TEXT NOT NULL,
  items_before INTEGER NOT NULL,
  items_after INTEGER NOT NULL,
  chars_before INTEGER NOT NULL,
  chars_after INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
`);

/** Every time a routine ran, and how it ended. The calendar shows the past from here, the future from the schedule. */
db.exec(`
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  scheduled_for INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS routine_runs_bot_time ON routine_runs(bot_id, scheduled_for);
`);

addColumn('routines', 'once_at', 'INTEGER');
addColumn('routines', 'busy_policy', "TEXT NOT NULL DEFAULT 'wait'");
addColumn('routines', 'missed_policy', "TEXT NOT NULL DEFAULT 'skip'");
addColumn('routines', 'max_daily_tokens', 'INTEGER');
addColumn('routines', 'webhook_token', 'TEXT');
addColumn('routines', 'webhook_event', 'TEXT');
addColumn('routine_runs', 'started_at', 'INTEGER');
addColumn('routine_runs', 'reason', 'TEXT');
addColumn('routine_runs', 'source', "TEXT NOT NULL DEFAULT 'schedule'");
addColumn('routine_runs', 'row_seq', 'INTEGER');

/** Which Bots may use a connected app, and the outside addresses that may call in with a signature. */
db.exec(`
CREATE TABLE IF NOT EXISTS app_access (
  user_id TEXT NOT NULL,
  toolkit TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  allowed INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, toolkit, bot_id)
);
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  secret TEXT NOT NULL,
  bot_id TEXT,
  workflow_id TEXT,
  created_at INTEGER NOT NULL
);
`);

/** Workflows: the fields a run answers, how it can be started, and the versions it went through. */
db.exec(`
CREATE TABLE IF NOT EXISTS workflow_fields (
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'string',
  required INTEGER NOT NULL DEFAULT 0,
  default_value TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, name)
);
CREATE TABLE IF NOT EXISTS workflow_triggers (
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  schedule TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  event TEXT,
  token TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, kind)
);
CREATE INDEX IF NOT EXISTS workflow_triggers_token ON workflow_triggers(token);
CREATE TABLE IF NOT EXISTS workflow_versions (
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, version)
);
`);

/** The instructions a Bot was given, version by version, so a change can be taken back. */
db.exec(`
CREATE TABLE IF NOT EXISTS bot_instructions (
  bot_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, version)
);
`);
addColumn('bots', 'instructions_version', 'INTEGER NOT NULL DEFAULT 0');
addColumn('bots', 'access', "TEXT NOT NULL DEFAULT 'full'");

/** Threads: what is known about each conversation of a Bot, beyond its rows. */
db.exec(`
CREATE TABLE IF NOT EXISTS threads (
  bot_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  title TEXT,
  archived_at INTEGER,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, generation)
);
`);

/** Reactions and pins on the rows of a conversation. Both belong to one generation of that conversation. */
db.exec(`
CREATE TABLE IF NOT EXISTS row_reactions (
  bot_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  row_seq INTEGER NOT NULL,
  emoji TEXT NOT NULL,
  by_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, generation, row_seq, emoji, by_id)
);
CREATE TABLE IF NOT EXISTS pinned_rows (
  bot_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  row_seq INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, generation, row_seq)
);
`);

/** Library folders: a placement map over the files on disk. Nothing here moves a file. */
db.exec(`
CREATE TABLE IF NOT EXISTS library_folders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_id TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS library_folders_user ON library_folders(user_id, bot_id);
CREATE TABLE IF NOT EXISTS library_placements (
  user_id TEXT NOT NULL,
  file_key TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  PRIMARY KEY (user_id, file_key)
);
CREATE INDEX IF NOT EXISTS library_placements_folder ON library_placements(folder_id);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  lead_bot_id TEXT NOT NULL,
  room_id TEXT,
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE TABLE IF NOT EXISTS project_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'open',
  bot_id TEXT,
  handoffs INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS project_tasks_project ON project_tasks(project_id, created_at);
CREATE TABLE IF NOT EXISTS team_installs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  bot_ids TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

/** Reusable skills of one account. Adding one to a Bot copies it into that Bot's own skills. */
db.exec(`
CREATE TABLE IF NOT EXISTS skill_library (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS skill_library_user ON skill_library(user_id);
`);

/** Which set of ready-made skills an account already has: a later set reaches it once, then never again. */
db.exec(`
CREATE TABLE IF NOT EXISTS best_of_imports (
  user_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL
);
`);

/** What each finished turn cost, as the engine reported it. Kept after a Bot is gone: it is history. */
db.exec(`
CREATE TABLE IF NOT EXISTS turn_usage (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  model TEXT,
  provider TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  generation_ms INTEGER NOT NULL DEFAULT 0,
  stream_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  conversation INTEGER
);
CREATE INDEX IF NOT EXISTS turn_usage_user_created ON turn_usage(user_id, created_at);
`);
addColumn('turn_usage', 'conversation', 'INTEGER');
addColumn('turn_usage', 'reasoning_tokens', 'INTEGER NOT NULL DEFAULT 0');
addColumn('turn_usage', 'steps', 'INTEGER NOT NULL DEFAULT 0');
addColumn('turn_usage', 'generation_ms', 'INTEGER NOT NULL DEFAULT 0');
addColumn('turn_usage', 'stream_ms', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE INDEX IF NOT EXISTS turn_usage_bot_conversation ON turn_usage(bot_id, conversation, created_at)');

/** The last cumulative Hermes counters seen for a conversation, to price each turn's cache hits. */
db.exec(`
CREATE TABLE IF NOT EXISTS hermes_usage_marks (
  bot_id TEXT NOT NULL,
  conversation TEXT NOT NULL,
  session_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  api_call_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, conversation)
);
`);
addColumn('hermes_usage_marks', 'reasoning_tokens', 'INTEGER NOT NULL DEFAULT 0');
addColumn('hermes_usage_marks', 'api_call_count', 'INTEGER NOT NULL DEFAULT 0');

/** Which engine speaks and listens for an account: xAI in the cloud, or the local models. */
db.exec(`
CREATE TABLE IF NOT EXISTS account_voice (
  user_id TEXT PRIMARY KEY,
  stt TEXT NOT NULL DEFAULT 'xai',
  tts TEXT NOT NULL DEFAULT 'xai',
  local_voice TEXT NOT NULL DEFAULT 'F1',
  updated_at INTEGER NOT NULL
);
`);
addColumn('account_voice', 'dictation_language', "TEXT NOT NULL DEFAULT 'auto'");
addColumn('account_voice', 'read_aloud', 'INTEGER NOT NULL DEFAULT 0');
addColumn('account_voice', 'reply_voice', "TEXT NOT NULL DEFAULT ''");
addColumn('account_voice', 'reply_speed', 'REAL NOT NULL DEFAULT 1');
addColumn('account_voice', 'pause_ms', 'INTEGER NOT NULL DEFAULT 1000');
addColumn('account_voice', 'push_to_talk_key', "TEXT NOT NULL DEFAULT ''");
addColumn('account_voice', 'live_provider', "TEXT NOT NULL DEFAULT 'xai'");
addColumn('account_voice', 'live_voice', "TEXT NOT NULL DEFAULT 'auto'");
addColumn('account_voice', 'live_server_url', "TEXT NOT NULL DEFAULT ''");
addColumn('account_voice', 'live_server_model', "TEXT NOT NULL DEFAULT ''");
addColumn('account_voice', 'live_server_key', "TEXT NOT NULL DEFAULT ''");
addColumn('account_voice', 'dictation_whisper', 'INTEGER NOT NULL DEFAULT 0');
addColumn('account_voice', 'xai_api_key', "TEXT NOT NULL DEFAULT ''");

/** Memory and learning settings of an account, applied to every Bot of the person. */
db.exec(`
CREATE TABLE IF NOT EXISTS account_memory (
  user_id TEXT PRIMARY KEY,
  max_memories INTEGER NOT NULL DEFAULT 256,
  review_turns INTEGER NOT NULL DEFAULT 20,
  skill_learning TEXT NOT NULL DEFAULT 'auto',
  learn_navigation INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
`);

/** The AI provider chosen once for an account: every Bot without a choice of its own uses it. */
db.exec(`
CREATE TABLE IF NOT EXISTS account_ai (
  user_id TEXT PRIMARY KEY,
  provider TEXT,
  model TEXT,
  updated_at INTEGER NOT NULL
);
`);

/** Secrets of one account. The value is sealed; nothing here is ever sent back to a client. */
db.exec(`
CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  secret TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  bots TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vault_items_user ON vault_items(user_id);
`);

/** Workflows: a chain of steps a Bot runs one after the other, and what each run did. */
db.exec(`
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_steps (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL,
  bot_id TEXT,
  prompt TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_step_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  status TEXT NOT NULL,
  output TEXT,
  created_at INTEGER NOT NULL
);

`);

addColumn('workflow_runs', 'source', "TEXT NOT NULL DEFAULT 'manual'");
addColumn('workflow_runs', 'answers', "TEXT NOT NULL DEFAULT '{}'");
addColumn('workflow_step_runs', 'position', 'INTEGER NOT NULL DEFAULT 0');
addColumn('workflow_step_runs', 'ended_at', 'INTEGER');

// A Bot can only own a skill once, and a library can only hold one skill per name. Merge the old
// duplicates (keeping the trusted copy: verified, then manual, then best-of, then imported), then
// make the database refuse any new duplicate.
db.exec(`
DELETE FROM skills WHERE rowid IN (
  SELECT rowid FROM (
    SELECT rowid, ROW_NUMBER() OVER (PARTITION BY bot_id, lower(name) ORDER BY created_at ASC, rowid ASC) AS rn FROM skills
  ) WHERE rn > 1
);
DELETE FROM skill_library WHERE rowid IN (
  SELECT rowid FROM (
    SELECT rowid, ROW_NUMBER() OVER (
      PARTITION BY user_id, lower(name)
      ORDER BY CASE source WHEN 'verified' THEN 0 WHEN 'manual' THEN 1 WHEN 'best-of' THEN 2 ELSE 3 END, created_at ASC, rowid ASC
    ) AS rn FROM skill_library
  ) WHERE rn > 1
);
CREATE UNIQUE INDEX IF NOT EXISTS skills_bot_name_unique ON skills(bot_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS skill_library_name_unique ON skill_library(user_id, lower(name));
`);

export const configSchemaReady = true;
