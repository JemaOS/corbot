import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { db, now } from './db.js';
import './db-config.js';
import { newId } from './lib/ids.js';
import { hub } from './lib/hub.js';
import { createBot, UserError } from './bots.js';
import { LIB_ROOT } from './library.js';
import { env } from './env.js';
import { ensureBotUser, ensureTeamDir, ensureTeamGroup } from './sandbox.js';
import { scheduleRoutine } from './routines.js';

/**
 * A whole Bot in one file: what it is, what it knows, what it did, and the files it saved.
 *
 * The file is a plain zip (nothing is compressed when we write it, so the writer stays small; a zip
 * made by another tool is read back too). Inside: `bot.json` and `files/<path>` for the Library.
 */

// ---------- a small zip writer and reader ----------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

export interface ZipEntry { name: string; data: Buffer }

/** A zip file with every entry stored as it is. */
export function zipStore(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, e.data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0x21, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(e.data.length, 20);
    dir.writeUInt32LE(e.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += local.length + name.length + e.data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, centralBuf, end]);
}

/** Every entry of a zip file (stored or deflated), or an error when the file is not one. */
export function unzip(buf: Buffer): ZipEntry[] {
  let end = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 22 - 0x10000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new UserError('This file is not a backup.');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new UserError('This file is not a backup.');
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localAt) !== 0x04034b50) throw new UserError('This file is not a backup.');
    const lName = buf.readUInt16LE(localAt + 26);
    const lExtra = buf.readUInt16LE(localAt + 28);
    const start = localAt + 30 + lName + lExtra;
    const raw = buf.subarray(start, start + size);
    if (method === 0) out.push({ name, data: Buffer.from(raw) });
    else if (method === 8) out.push({ name, data: zlib.inflateRawSync(raw) });
    else throw new UserError('This backup was made by a tool we cannot read.');
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---------- what a Bot is made of ----------

interface BackupBot {
  name: string; label: string; description: string; instructions: string;
  avatarShape: string; avatarColor: string; mode: string; access: string; effort: string;
  model: string | null; provider: string | null;
}

interface Backup {
  format: 'corbot-bot-backup';
  version: 1;
  exportedAt: number;
  bot: BackupBot;
  skills: { name: string; description: string; body: string; createdAt: number; updatedAt: number }[];
  memories: { text: string; createdAt: number }[];
  tasks: { title: string; state: string; note: string; createdAt: number; updatedAt: number }[];
  routines: { name: string; prompt: string; schedule: string; timezone: string; enabled: boolean; createdAt: number }[];
  conversations: { generation: number; seq: number; kind: string; body: unknown; createdAt: number }[];
  folders: { id: string; name: string; parentId: string | null; favorite: boolean; createdAt: number }[];
  placements: { folder: string; file: string }[];
  appAccess: { toolkit: string; allowed: boolean }[];
}

const ownBot = (userId: string, botId: string) => db.prepare('SELECT * FROM bots WHERE id=? AND user_id=?').get(botId, userId) as any;

/** The Bot's library files, without its trash. */
function libraryFiles(botId: string): { rel: string; data: Buffer }[] {
  const root = `${LIB_ROOT}/${botId}`;
  const out: { rel: string; data: Buffer }[] = [];
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(root, { recursive: true, withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const parent = (e as any).parentPath ?? (e as any).path ?? root;
    const rel = `${parent}/${e.name}`.slice(root.length + 1);
    if (rel === '.trash' || rel.startsWith('.trash/')) continue;
    try { out.push({ rel, data: fs.readFileSync(`${root}/${rel}`) }); } catch { /* it vanished while we were reading */ }
  }
  return out;
}

/** Everything a Bot is and has, as one zip file. */
export function exportBot(userId: string, botId: string): { filename: string; data: Buffer } {
  const b = ownBot(userId, botId);
  if (!b) throw new UserError('not found');
  const folders = db.prepare('SELECT * FROM library_folders WHERE user_id=? AND bot_id=? AND deleted_at IS NULL').all(userId, botId) as any[];
  const folderName = new Map(folders.map((f) => [f.id as string, f.name as string]));
  const placements = (db.prepare('SELECT file_key, folder_id FROM library_placements WHERE user_id=?').all(userId) as any[])
    .filter((p) => String(p.file_key).startsWith(`${botId}:`) && folderName.has(p.folder_id))
    .map((p) => ({ folder: folderName.get(p.folder_id)!, file: String(p.file_key).slice(botId.length + 1) }));

  const backup: Backup = {
    format: 'corbot-bot-backup',
    version: 1,
    exportedAt: now(),
    bot: {
      name: b.name, label: b.label ?? '', description: b.description ?? '', instructions: b.instructions ?? '',
      avatarShape: b.avatar_shape, avatarColor: b.avatar_color, mode: b.mode, access: b.access ?? 'full', effort: b.effort ?? 'medium',
      model: b.model ?? null, provider: b.provider ?? null,
    },
    skills: (db.prepare('SELECT * FROM skills WHERE bot_id=? ORDER BY created_at').all(botId) as any[])
      .map((s) => ({ name: s.name, description: s.description ?? '', body: s.body, createdAt: s.created_at, updatedAt: s.updated_at ?? s.created_at })),
    memories: (db.prepare('SELECT text, created_at FROM memories WHERE bot_id=? ORDER BY created_at').all(botId) as any[])
      .map((m) => ({ text: m.text, createdAt: m.created_at })),
    tasks: (db.prepare('SELECT * FROM tasks WHERE bot_id=? ORDER BY created_at').all(botId) as any[])
      .map((t) => ({ title: t.title, state: t.state, note: t.note ?? '', createdAt: t.created_at, updatedAt: t.updated_at })),
    routines: (db.prepare('SELECT * FROM routines WHERE bot_id=? ORDER BY created_at').all(botId) as any[])
      .map((r) => ({ name: r.name, prompt: r.prompt, schedule: r.schedule, timezone: r.timezone, enabled: !!r.enabled, createdAt: r.created_at })),
    conversations: (db.prepare('SELECT generation, seq, kind, body, created_at FROM rows WHERE bot_id=? ORDER BY generation, seq').all(botId) as any[])
      .map((r) => ({ generation: r.generation, seq: r.seq, kind: r.kind, body: JSON.parse(r.body), createdAt: r.created_at })),
    folders: folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parent_id ?? null, favorite: !!f.favorite, createdAt: f.created_at })),
    placements,
    appAccess: (db.prepare('SELECT toolkit, allowed FROM app_access WHERE user_id=? AND bot_id=?').all(userId, botId) as any[])
      .map((a) => ({ toolkit: a.toolkit, allowed: !!a.allowed })),
  };

  const entries: ZipEntry[] = [{ name: 'bot.json', data: Buffer.from(JSON.stringify(backup, null, 1), 'utf8') }];
  for (const f of libraryFiles(botId)) entries.push({ name: `files/${f.rel}`, data: f.data });
  const safe = String(b.name).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'bot';
  return { filename: `${safe}-backup.zip`, data: zipStore(entries) };
}

/** A new Bot made from a backup file: what it was, what it knew, what it did and the files it saved. */
export function importBot(userId: string, file: Buffer): { id: string } {
  const entries = unzip(file);
  const json = entries.find((e) => e.name === 'bot.json');
  if (!json) throw new UserError('This file is not a backup.');
  let backup: Backup;
  try { backup = JSON.parse(json.data.toString('utf8')) as Backup; } catch { throw new UserError('This file is not a backup.'); }
  if (backup?.format !== 'corbot-bot-backup' || !backup.bot) throw new UserError('This file is not a backup.');

  const bot = createBot(userId, {
    name: `${backup.bot.name} (imported)`.slice(0, 60),
    label: backup.bot.label, description: backup.bot.description, instructions: backup.bot.instructions,
    avatarShape: backup.bot.avatarShape, avatarColor: backup.bot.avatarColor, mode: backup.bot.mode,
  });
  db.prepare('UPDATE bots SET access=?, effort=?, model=?, provider=? WHERE id=?')
    .run(backup.bot.access === 'workspace' || backup.bot.access === 'ask' ? backup.bot.access : 'full', backup.bot.effort || 'medium', backup.bot.model, backup.bot.provider, bot.id);

  const t = now();
  for (const s of backup.skills ?? []) {
    db.prepare('INSERT INTO skills(id,bot_id,name,description,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(newId('skl'), bot.id, String(s.name).slice(0, 80), String(s.description ?? ''), String(s.body ?? ''), s.createdAt || t, s.updatedAt || t);
  }
  for (const m of backup.memories ?? []) db.prepare('INSERT INTO memories(id,bot_id,text,created_at) VALUES (?,?,?,?)').run(newId('mem'), bot.id, String(m.text ?? ''), m.createdAt || t);
  for (const k of backup.tasks ?? []) {
    db.prepare('INSERT INTO tasks(id,bot_id,title,state,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(newId('tsk'), bot.id, String(k.title), String(k.state || 'working'), String(k.note ?? ''), k.createdAt || t, k.updatedAt || t);
  }
  for (const r of backup.routines ?? []) {
    const id = newId('rtn');
    db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, bot.id, String(r.name), String(r.prompt), String(r.schedule), String(r.timezone || 'UTC'), r.enabled ? 1 : 0, r.createdAt || t);
    if (r.enabled) { try { scheduleRoutine({ id, botId: bot.id, name: String(r.name), prompt: String(r.prompt), schedule: String(r.schedule), timezone: String(r.timezone || 'UTC') }); } catch { /* an odd schedule simply does not run */ } }
  }

  // The conversations come back as the Bot's first conversation, in the order they were written.
  let seq = 0;
  for (const row of (backup.conversations ?? []).slice(0, 20_000)) {
    seq++;
    try {
      db.prepare('INSERT INTO rows(bot_id,generation,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(bot.id, bot.generation, seq, seq, String(row.kind), JSON.stringify(row.body ?? {}), row.createdAt || t);
    } catch { /* a row we cannot store is skipped, never the whole restore */ }
  }
  if (seq) db.prepare('UPDATE bots SET next_seq=? WHERE id=?').run(seq + 1, bot.id);

  // The Library: the files, then the folders that were only names over them.
  const root = `${LIB_ROOT}/${bot.id}`;
  for (const e of entries) {
    if (!e.name.startsWith('files/')) continue;
    const rel = e.name.slice('files/'.length);
    if (!rel || rel.split('/').some((s) => !s || s === '.' || s === '..') || /[\0]/.test(rel)) continue;
    try {
      const dest = `${root}/${rel}`;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, e.data);
    } catch { /* one file that cannot be written must not stop the others */ }
  }
  try {
    const osUser = ensureBotUser(bot.id, path.join(env.enginesDir, bot.id));
    const team = ensureTeamGroup(userId);
    ensureTeamDir(root, osUser, team, { recursive: true });
  } catch { /* ownership is repaired when the gateway starts */ }
  const folderIds = new Map<string, string>();
  const folderByName = new Map<string, string>();
  for (const f of backup.folders ?? []) {
    const id = newId('lfd');
    folderIds.set(f.id, id);
    folderByName.set(String(f.name), id);
    db.prepare('INSERT INTO library_folders(id,user_id,bot_id,name,parent_id,favorite,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, userId, bot.id, String(f.name).slice(0, 80), f.parentId ? folderIds.get(f.parentId) ?? null : null, f.favorite ? 1 : 0, f.createdAt || t);
  }
  for (const p of backup.placements ?? []) {
    const folderId = folderByName.get(String(p.folder));
    if (folderId) db.prepare('INSERT OR REPLACE INTO library_placements(user_id,file_key,folder_id) VALUES (?,?,?)').run(userId, `${bot.id}:${p.file}`, folderId);
  }
  for (const a of backup.appAccess ?? []) {
    db.prepare('INSERT INTO app_access(user_id,toolkit,bot_id,allowed) VALUES (?,?,?,?) ON CONFLICT(user_id,toolkit,bot_id) DO UPDATE SET allowed=excluded.allowed')
      .run(userId, String(a.toolkit), bot.id, a.allowed ? 1 : 0);
  }
  hub.emit(userId, { type: 'roster' });
  return { id: bot.id };
}

/** Empty a Bot's library: its files, its folders and its trash. Nothing else of the Bot is touched. */
export function resetLibrary(userId: string, botId: string): { files: number } {
  if (!ownBot(userId, botId)) throw new UserError('not found');
  const root = `${LIB_ROOT}/${botId}`;
  const files = libraryFiles(botId).length;
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { throw new UserError('The library could not be emptied.'); }
  try { fs.mkdirSync(root, { recursive: true }); } catch { /* it is recreated when the Bot saves something */ }
  const folders = db.prepare('SELECT id FROM library_folders WHERE user_id=? AND bot_id=?').all(userId, botId) as { id: string }[];
  for (const f of folders) db.prepare('DELETE FROM library_placements WHERE user_id=? AND folder_id=?').run(userId, f.id);
  db.prepare('DELETE FROM library_placements WHERE user_id=? AND file_key LIKE ?').run(userId, `${botId}:%`);
  db.prepare('DELETE FROM library_folders WHERE user_id=? AND bot_id=?').run(userId, botId);
  return { files };
}

/** A name nothing else uses in that Bot: the same name, then " (2)", " (3)"… */
function freeName(taken: Set<string>, name: string): string {
  if (!taken.has(name)) return name;
  const base = name.replace(/ \(\d+\)$/, '');
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Give another Bot what this one knows: its skills, its memories, or both.
 * Nothing is ever replaced: what the other Bot already has is kept, an entry it already has word for
 * word is skipped, and one with the same name but other content is added under a name of its own.
 */
export function transferKnowledge(userId: string, fromBotId: string, toBotId: string, what: { skills?: boolean; memories?: boolean }): { skills: number; memories: number } {
  if (!ownBot(userId, fromBotId) || !ownBot(userId, toBotId)) throw new UserError('not found');
  if (fromBotId === toBotId) throw new UserError('A Bot cannot transfer to itself.');
  const t = now();
  let skills = 0;
  let memories = 0;
  if (what.skills) {
    const mine = db.prepare('SELECT * FROM skills WHERE bot_id=?').all(fromBotId) as any[];
    const theirs = db.prepare('SELECT name, body FROM skills WHERE bot_id=?').all(toBotId) as any[];
    const taken = new Set(theirs.map((s) => String(s.name)));
    const same = new Set(theirs.map((s) => `${s.name}\u0000${s.body}`));
    for (const s of mine) {
      if (same.has(`${s.name}\u0000${s.body}`)) continue;
      const name = freeName(taken, String(s.name));
      taken.add(name);
      db.prepare('INSERT INTO skills(id,bot_id,name,description,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(newId('skl'), toBotId, name, s.description ?? '', s.body, t, t);
      skills++;
    }
  }
  if (what.memories) {
    const mine = db.prepare('SELECT text FROM memories WHERE bot_id=?').all(fromBotId) as any[];
    const theirs = new Set((db.prepare('SELECT text FROM memories WHERE bot_id=?').all(toBotId) as any[]).map((m) => String(m.text)));
    for (const m of mine) {
      const text = String(m.text);
      if (theirs.has(text)) continue;
      theirs.add(text);
      db.prepare('INSERT INTO memories(id,bot_id,text,created_at) VALUES (?,?,?,?)').run(newId('mem'), toBotId, text, t);
      memories++;
    }
  }
  return { skills, memories };
}
