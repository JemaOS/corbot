import { bodyId } from './eye.js';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { env } from './env.js';

fs.mkdirSync(path.dirname(env.dbPath), { recursive: true });
export const db = new Database(env.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gate_sessions (
  token TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY,
  provisional_user_id TEXT NOT NULL,
  connected_account_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS computers (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'absent',
  error TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS screens (
  bot_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  screen_id TEXT NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  avatar_shape TEXT NOT NULL DEFAULT 'disc',
  avatar_color TEXT NOT NULL DEFAULT 'blue',
  mode TEXT NOT NULL DEFAULT 'personal',
  is_primary INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  effort TEXT NOT NULL DEFAULT 'medium',
  generation INTEGER NOT NULL DEFAULT 1,
  next_seq INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rows (
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  updated_seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, generation, seq)
);
CREATE INDEX IF NOT EXISTS rows_rev ON rows(bot_id, updated_seq);
CREATE TABLE IF NOT EXISTS llm_items (
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  item TEXT NOT NULL,
  PRIMARY KEY (bot_id, generation, idx)
);
CREATE TABLE IF NOT EXISTS pending_turns (
  bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
  state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  row_seq INTEGER NOT NULL,
  call_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS policies (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  mode TEXT NOT NULL,
  PRIMARY KEY (user_id, tool)
);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'working',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS composio_sessions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL
);

-- A Bot stays with its owner; sharing gives other accounts a way in, with a role. An invitation is
-- a link that turns into one share when it is opened.
CREATE TABLE IF NOT EXISTS bot_shares (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'collaborator',
  created_at INTEGER NOT NULL,
  created_by TEXT,
  revoked_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_shares_pair ON bot_shares(bot_id, user_id);

CREATE TABLE IF NOT EXISTS bot_invites (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'collaborator',
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_invites_token ON bot_invites(token_hash);

-- Who did what to a Bot that several people use: the trail the owner reads.
CREATE TABLE IF NOT EXISTS bot_audit (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_audit_bot ON bot_audit(bot_id, created_at DESC);

-- What a guest may spend on a Bot in a month, in tokens. 0 means no limit.
CREATE TABLE IF NOT EXISTS bot_quotas (
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  monthly_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, user_id)
);

-- Where each person stopped reading a Bot they were given: the owner's counter stays on the Bot.
CREATE TABLE IF NOT EXISTS bot_reads (
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, user_id)
);
`);

// Idempotent column migrations for tables that predate a column.
// Who asked for a turn: a Bot shared with several people spends its owner's tokens on their behalf.
addColumn('turn_usage', 'by_user', 'TEXT');
// Cached input and cache writes are billed at their own rates: keep them apart from uncached input.
addColumn('turn_usage', 'cache_read_tokens', 'INTEGER NOT NULL DEFAULT 0');
addColumn('turn_usage', 'cache_write_tokens', 'INTEGER NOT NULL DEFAULT 0');
// 'hermes' = measured from the engine's counters, 'event' = engine totals only, 'backfill' = estimated from session history.
addColumn('turn_usage', 'cache_source', 'TEXT');
// A person who opened an invitation without an account: their account is tied to that invitation.
addColumn('users', 'guest_invite', 'TEXT');
// Administrators of the install: they see every client and can promote others, like the owner.
addColumn('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');
function addColumn(table: string, col: string, ddl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}
// A project is either for a client or personal.
addColumn('clients', 'kind', "TEXT NOT NULL DEFAULT 'client'");
// One computer per account: the display its screens start at (99, 199, 299, ...), and how many
// screens it has (0 = the default, MAX_BOTS).
addColumn('computers', 'base', 'INTEGER NOT NULL DEFAULT 99');
addColumn('computers', 'screens', 'INTEGER NOT NULL DEFAULT 0');
addColumn('bots', 'voice', "TEXT NOT NULL DEFAULT 'luna'");
addColumn('bots', 'voice_speed', 'REAL NOT NULL DEFAULT 1');
addColumn('bots', 'voice_language', "TEXT NOT NULL DEFAULT 'auto'");
// Hermes engine: per-bot model choice, which engine runs the bot ('primary' = the existing agent,
// 'managed' = a gateway we start), and the managed gateway's port.
addColumn('bots', 'model', 'TEXT');
addColumn('bots', 'provider', 'TEXT');
addColumn('bots', 'engine', 'TEXT');
addColumn('bots', 'engine_port', 'INTEGER');
addColumn('bots', 'handback_at', 'INTEGER');
addColumn('bots', 'persistent', 'INTEGER NOT NULL DEFAULT 0');
addColumn('bots', 'observer_on', 'INTEGER NOT NULL DEFAULT 0');
addColumn('bots', 'observer_model', 'TEXT');
addColumn('bots', 'observer_lang', 'TEXT');
addColumn('bots', 'pilot', "TEXT NOT NULL DEFAULT 'off'");
addColumn('bots', 'pilot_live', 'INTEGER NOT NULL DEFAULT 0');
addColumn('screens', 'width', 'INTEGER');
addColumn('screens', 'height', 'INTEGER');

// One bot holds a screen; two bots must never share one. Existing duplicates (a lease that raced a
// restart, before the write was guarded) are spread onto free or new screens first, so the unique
// index below can be created on any database.
{
  const rows = db.prepare('SELECT bot_id, user_id, screen_id FROM screens ORDER BY last_used_at ASC').all() as { bot_id: string; user_id: string; screen_id: string }[];
  const seen = new Set<string>();
  const move = db.prepare('UPDATE screens SET screen_id=? WHERE bot_id=?');
  for (const r of rows) {
    if (!seen.has(r.screen_id)) { seen.add(r.screen_id); continue; }
    const free = nextFreeScreenId(seen);
    move.run(free, r.bot_id);
    seen.add(free);
  }
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS screens_one_bot_per_screen ON screens(screen_id)');

/** The next screen id (`screen-N`) no bot holds, starting after :99. */
function nextFreeScreenId(seen: Set<string>): string {
  for (let n = 100; ; n++) {
    const id = `screen-${n}`;
    if (!seen.has(id)) return id;
  }
}

export const now = () => Date.now();

// Bots made before the current bodies keep their place: each old shape name becomes the closest new one.
{
  const rows = db.prepare('SELECT id, avatar_shape FROM bots').all() as { id: string; avatar_shape: string }[];
  const set = db.prepare('UPDATE bots SET avatar_shape=? WHERE id=?');
  for (const r of rows) {
    const next = bodyId(r.avatar_shape);
    if (next !== r.avatar_shape) set.run(next, r.id);
  }
}
