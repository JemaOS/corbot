import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import type { Hono } from 'hono';
import { Readable } from 'node:stream';
import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import type { AuthVars } from './lib/auth.js';

/**
 * The Library: every file of every Bot, with folders that only remember where a file was put.
 * A folder never moves, copies or deletes anything on disk; it is a placement over the files
 * that already exist under the Bot's library root.
 */

export const LIB_ROOT = process.env.CORBOT_LIBRARY_ROOT ?? '/root/corbot/files';
const TRASH = '.trash';
export const FOLDER_LIMIT = 500;
export const FOLDER_DEPTH = 5;
const NAME_MAX = 80;
const PLACE_MAX = 2000;
const FILE_LIST_MAX = 3000;

export interface LibFolder { id: string; botId: string; name: string; parentId: string | null; favorite: boolean; createdAt: number; deletedAt: number | null }
export interface LibSnapshot { folders: LibFolder[]; placements: Record<string, string> }
export interface LibFile { botId: string; botName: string; path: string; name: string; size: number; modifiedAt: number; kind: string; preview: string }

/** A file's identity: its Bot and its path under that Bot's root. */
export const fileKey = (botId: string, rel: string) => `${botId}:${rel}`;
export const parseKey = (key: string) => { const i = key.indexOf(':'); return i < 0 ? null : { botId: key.slice(0, i), rel: key.slice(i + 1) }; };

const FILE_KIND: Record<string, string> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image', heic: 'image',
  pdf: 'document', doc: 'document', docx: 'document', odt: 'document', rtf: 'document', txt: 'document', md: 'document', ppt: 'document', pptx: 'document',
  xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet', ods: 'spreadsheet', tsv: 'spreadsheet',
  mp3: 'audio-video', wav: 'audio-video', m4a: 'audio-video', ogg: 'audio-video', mp4: 'audio-video', mov: 'audio-video', webm: 'audio-video',
  ts: 'code', tsx: 'code', js: 'code', jsx: 'code', py: 'code', rs: 'code', go: 'code', java: 'code', c: 'code', cpp: 'code', html: 'code', css: 'code', json: 'code', sh: 'code', sql: 'code', yaml: 'code', yml: 'code',
};
const ext = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/** How a file can be shown inside the app: what the viewer knows how to render. */
const PREVIEW: Record<string, string> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image',
  pdf: 'pdf', mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', mp4: 'video', mov: 'video', webm: 'video',
  txt: 'text', md: 'markdown', csv: 'spreadsheet', tsv: 'spreadsheet', json: 'text', yaml: 'text', yml: 'text', log: 'text',
  ts: 'text', tsx: 'text', js: 'text', jsx: 'text', py: 'text', rs: 'text', go: 'text', java: 'text', c: 'text', cpp: 'text', css: 'text', sh: 'text', sql: 'text', html: 'text',
};
/** The content type a preview is served with. Nothing is ever served as HTML. */
const INLINE_TYPE: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};

/** A path under a Bot's root, or null when it tries to leave it. */
export function safeRel(p: string | undefined): string | null {
  const rel = (p ?? '').replace(/^\/+|\/+$/g, '');
  if (!rel) return '';
  if (rel.split('/').some((s) => !s || s === '.' || s === '..') || /[\0\n\r]/.test(rel)) return null;
  return rel;
}

/** The real path of a file inside a Bot's library, or null when it is not a file of that library. */
export function resolveFile(botId: string, rel: string): string | null {
  const root = `${LIB_ROOT}/${botId}`;
  try {
    const file = fs.realpathSync(`${root}/${rel}`);
    if (!file.startsWith(fs.realpathSync(root) + path.sep) || !fs.statSync(file).isFile()) return null;
    return file;
  } catch { return null; }
}

/** The real path of a file or a folder inside a Bot's library, or null when it is not one. */
export function resolveEntry(botId: string, rel: string): string | null {
  const root = `${LIB_ROOT}/${botId}`;
  try {
    const full = fs.realpathSync(`${root}/${rel}`);
    return full.startsWith(fs.realpathSync(root) + path.sep) ? full : null;
  } catch { return null; }
}

/** A name that can be given to a file or a folder: one segment, nothing hidden, nothing that leaves the folder. */
export function cleanEntryName(name: string): string | null {
  const n = (name ?? '').trim();
  if (!n || n.length > NAME_MAX || /[\0\n\r/\\]/.test(n) || n === '.' || n === '..' || n.startsWith('.')) return null;
  return n;
}

/** Rename a file or a folder inside a Bot's library. */
export function renameEntry(botId: string, rel: string, name: string): { ok: true; path: string } | { ok: false; error: string } {
  const clean = safeRel(rel);
  const to = cleanEntryName(name);
  if (!clean || !to) return { ok: false, error: 'bad-name' };
  const full = resolveEntry(botId, clean);
  if (!full) return { ok: false, error: 'not found' };
  const dest = `${full.slice(0, full.lastIndexOf(path.sep))}/${to}`;
  if (fs.existsSync(dest)) return { ok: false, error: 'exists' };
  try { fs.renameSync(full, dest); } catch { return { ok: false, error: 'cannot-rename' }; }
  const cut = clean.lastIndexOf('/');
  return { ok: true, path: cut < 0 ? to : `${clean.slice(0, cut + 1)}${to}` };
}

/** Move a file or a folder into another folder of the same Bot's library ('' is the Bot's root). */
export function moveEntry(botId: string, rel: string, to: string): { ok: true; path: string } | { ok: false; error: string } {
  const clean = safeRel(rel);
  const dest = safeRel(to);
  if (!clean || dest === null) return { ok: false, error: 'bad path' };
  const full = resolveEntry(botId, clean);
  if (!full) return { ok: false, error: 'not found' };
  let dir: string;
  if (dest) {
    const found = resolveEntry(botId, dest);
    if (!found || !fs.statSync(found).isDirectory()) return { ok: false, error: 'not a folder' };
    dir = found;
  } else {
    try { dir = fs.realpathSync(`${LIB_ROOT}/${botId}`); } catch { return { ok: false, error: 'not found' }; }
  }
  // A folder cannot be moved into itself, or into something it holds.
  if (dir === full || dir.startsWith(full + path.sep)) return { ok: false, error: 'into-itself' };
  const name = full.slice(full.lastIndexOf(path.sep) + 1);
  const target = `${dir}/${name}`;
  if (fs.existsSync(target)) return { ok: false, error: 'exists' };
  try { fs.renameSync(full, target); } catch { return { ok: false, error: 'cannot-move' }; }
  return { ok: true, path: dest ? `${dest}/${name}` : name };
}

/** Delete a file or a folder: it goes to the Bot's own trash, so a mistake can be undone. */
export function deleteEntry(botId: string, rel: string): { ok: true; trashKey: string } | { ok: false; error: string } {
  const clean = safeRel(rel);
  if (!clean) return { ok: false, error: 'bad path' };
  const full = resolveEntry(botId, clean);
  if (!full) return { ok: false, error: 'not found' };
  const dir = `${LIB_ROOT}/${botId}/${TRASH}`;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return { ok: false, error: 'cannot-move' }; }
  const key = `${Date.now()}-${clean.split('/').pop()!}`;
  try { fs.renameSync(full, `${dir}/${key}`); } catch { return { ok: false, error: 'cannot-move' }; }
  return { ok: true, trashKey: key };
}

function scanBot(bot: { id: string; name: string }, out: LibFile[]) {
  const root = `${LIB_ROOT}/${bot.id}`;
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(root, { recursive: true, withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const parent = (e as any).parentPath ?? (e as any).path ?? root;
    const full = `${parent}/${e.name}`;
    const rel = full.slice(root.length + 1);
    if (rel === TRASH || rel.startsWith(`${TRASH}/`)) continue;
    let size = 0, modifiedAt = 0;
    try { const st = fs.statSync(full); size = st.size; modifiedAt = Math.round(st.mtimeMs); } catch { continue; }
    const x = ext(e.name);
    out.push({ botId: bot.id, botName: bot.name, path: rel, name: e.name, size, modifiedAt, kind: FILE_KIND[x] ?? 'other', preview: PREVIEW[x] ?? 'none' });
  }
}

export function listFiles(bots: { id: string; name: string }[]): LibFile[] {
  const files: LibFile[] = [];
  for (const b of bots) scanBot(b, files);
  files.sort((x, y) => y.modifiedAt - x.modifiedAt);
  return files.slice(0, FILE_LIST_MAX);
}

/** One deleted file waiting in a Bot's trash. */
export interface TrashItem { key: string; botId: string; botName: string; name: string; size: number; deletedAt: number }
function listTrash(bots: { id: string; name: string }[]): TrashItem[] {
  const items: TrashItem[] = [];
  for (const b of bots) {
    const dir = `${LIB_ROOT}/${b.id}/${TRASH}`;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      // A deleted folder is listed too: it can be restored like a file, it just has no size to show.
      if (!e.isFile() && !e.isDirectory()) continue;
      const stamp = Number(e.name.slice(0, 13));
      let size = 0;
      try { size = e.isFile() ? fs.statSync(`${dir}/${e.name}`).size : 0; } catch { continue; }
      items.push({ key: e.name, botId: b.id, botName: b.name, name: e.name.slice(14), size, deletedAt: Number.isFinite(stamp) ? stamp : 0 });
    }
  }
  return items.sort((x, y) => y.deletedAt - x.deletedAt);
}

const toFolder = (r: any): LibFolder => ({ id: r.id, botId: r.bot_id, name: r.name, parentId: r.parent_id ?? null, favorite: !!r.favorite, createdAt: r.created_at, deletedAt: r.deleted_at ?? null });

/** Everything the Library needs to draw itself: the files, the folders, where files sit, the trash. */
export function libraryState(userId: string, bots: { id: string; name: string }[]) {
  const files = listFiles(bots);
  const rows = db.prepare('SELECT * FROM library_folders WHERE user_id=?').all(userId) as any[];
  const folders = rows.map(toFolder);
  const alive = new Set(folders.filter((f) => !f.deletedAt).map((f) => f.id));
  const placements: Record<string, string> = {};
  for (const p of db.prepare('SELECT file_key, folder_id FROM library_placements WHERE user_id=?').all(userId) as any[]) {
    if (alive.has(p.folder_id)) placements[p.file_key] = p.folder_id;
  }
  // A placement can only be trusted while its file still exists.
  const present = new Set(files.map((f) => fileKey(f.botId, f.path)));
  for (const k of Object.keys(placements)) if (!present.has(k)) delete placements[k];
  return { files, folders, placements, trash: listTrash(bots) };
}

function snapshot(userId: string): LibSnapshot {
  const rows = db.prepare('SELECT * FROM library_folders WHERE user_id=?').all(userId) as any[];
  const folders = rows.map(toFolder);
  const alive = new Set(folders.filter((f) => !f.deletedAt).map((f) => f.id));
  const placements: Record<string, string> = {};
  for (const p of db.prepare('SELECT file_key, folder_id FROM library_placements WHERE user_id=?').all(userId) as any[]) {
    if (alive.has(p.folder_id)) placements[p.file_key] = p.folder_id;
  }
  return { folders, placements };
}

const cleanName = (raw: unknown): string | null => {
  const name = String(raw ?? '').replace(/[\0\n\r]/g, ' ').trim();
  return name && name.length <= NAME_MAX ? name : null;
};
const depthOf = (folders: LibFolder[], f: LibFolder): number => {
  let depth = 1, cur: LibFolder | undefined = f;
  const seen = new Set<string>();
  while (cur?.parentId && !seen.has(cur.id)) { seen.add(cur.id); cur = folders.find((x) => x.id === cur!.parentId); depth++; }
  return depth;
};

/**
 * One folder action, checked against the rules the interface also applies before it draws:
 * a folder belongs to one Bot, a file can only sit in a folder of its own Bot, names are short
 * and clean, a branch is at most five levels deep, and an account keeps at most 500 folders.
 */
export function folderAction(userId: string, botIds: Set<string>, a: any): { ok: true; snapshot: LibSnapshot } | { ok: false; error: string } {
  const all = (db.prepare('SELECT * FROM library_folders WHERE user_id=?').all(userId) as any[]).map(toFolder);
  const live = all.filter((f) => !f.deletedAt);
  const get = (id: unknown) => live.find((f) => f.id === id);
  const fail = (error: string) => ({ ok: false as const, error });
  const t = now();

  if (a.type === 'create') {
    if (!botIds.has(a.botId)) return fail('unknown-bot');
    const name = cleanName(a.name);
    if (!name) return fail('bad-name');
    if (live.length >= FOLDER_LIMIT) return fail('folder-limit');
    const parent = a.parentId ? get(a.parentId) : undefined;
    if (a.parentId && (!parent || parent.botId !== a.botId)) return fail('unknown-folder');
    if (parent && depthOf(live, parent) >= FOLDER_DEPTH) return fail('too-deep');
    const id = newId('lfd');
    db.prepare('INSERT INTO library_folders(id,user_id,bot_id,name,parent_id,favorite,created_at) VALUES (?,?,?,?,?,0,?)').run(id, userId, a.botId, name, parent?.id ?? null, t);
    const keys: string[] = Array.isArray(a.fileKeys) ? a.fileKeys.slice(0, PLACE_MAX) : [];
    for (const k of keys) {
      const p = parseKey(String(k));
      if (p && p.botId === a.botId) db.prepare('INSERT OR REPLACE INTO library_placements(user_id,file_key,folder_id) VALUES (?,?,?)').run(userId, String(k), id);
    }
  } else if (a.type === 'rename') {
    const f = get(a.id);
    if (!f) return fail('unknown-folder');
    const name = cleanName(a.name);
    if (!name) return fail('bad-name');
    db.prepare('UPDATE library_folders SET name=? WHERE id=? AND user_id=?').run(name, f.id, userId);
  } else if (a.type === 'favorite') {
    const f = get(a.id);
    if (!f) return fail('unknown-folder');
    db.prepare('UPDATE library_folders SET favorite=? WHERE id=? AND user_id=?').run(a.favorite ? 1 : 0, f.id, userId);
  } else if (a.type === 'move') {
    const f = get(a.id);
    if (!f) return fail('unknown-folder');
    const parent = a.parentId ? get(a.parentId) : undefined;
    if (a.parentId && (!parent || parent.botId !== f.botId)) return fail('other-bot');
    if (parent && (parent.id === f.id || depthOf(live, parent) >= FOLDER_DEPTH)) return fail('too-deep');
    db.prepare('UPDATE library_folders SET parent_id=? WHERE id=? AND user_id=?').run(parent?.id ?? null, f.id, userId);
  } else if (a.type === 'delete') {
    const f = get(a.id);
    if (!f) return fail('unknown-folder');
    db.prepare('UPDATE library_folders SET deleted_at=? WHERE id=? AND user_id=?').run(t, f.id, userId);
  } else if (a.type === 'restore') {
    const f = all.find((x) => x.id === a.id && x.deletedAt);
    if (!f) return fail('unknown-folder');
    // The parent may have gone while this folder was away: it comes back at the root.
    const parent = f.parentId ? get(f.parentId) : undefined;
    db.prepare('UPDATE library_folders SET deleted_at=NULL, parent_id=? WHERE id=? AND user_id=?').run(parent?.id ?? null, f.id, userId);
  } else if (a.type === 'place') {
    const folder = a.folderId ? get(a.folderId) : null;
    if (a.folderId && !folder) return fail('unknown-folder');
    const keys: string[] = Array.isArray(a.fileKeys) ? a.fileKeys.slice(0, PLACE_MAX) : [];
    for (const k of keys) {
      const p = parseKey(String(k));
      if (!p || !botIds.has(p.botId)) continue;
      if (folder && folder.botId !== p.botId) return fail('other-bot');
      if (!resolveFile(p.botId, p.rel)) continue;
      if (folder) db.prepare('INSERT OR REPLACE INTO library_placements(user_id,file_key,folder_id) VALUES (?,?,?)').run(userId, String(k), folder.id);
      else db.prepare('DELETE FROM library_placements WHERE user_id=? AND file_key=?').run(userId, String(k));
    }
  } else {
    return fail('unknown-action');
  }
  return { ok: true, snapshot: snapshot(userId) };
}

// ---------- thumbnails ----------
// A mosaic of full-size photos is what made a big Library slow: every card asked for the whole
// original. Cards now show a small JPEG made once by ImageMagick and kept on disk, so the first
// view pays for the resize and every later one sends a few kilobytes.

const THUMB_DIR = path.join(os.tmpdir(), 'corbot-thumbs');
const THUMB_CONCURRENCY = 3;
let thumbsRunning = 0;
const thumbsWaiting: (() => void)[] = [];
function thumbSlot(): Promise<() => void> {
  const release = () => {
    thumbsRunning--;
    const next = thumbsWaiting.shift();
    if (next) next();
  };
  if (thumbsRunning < THUMB_CONCURRENCY) {
    thumbsRunning++;
    return Promise.resolve(release);
  }
  return new Promise((resolve) => {
    thumbsWaiting.push(() => {
      thumbsRunning++;
      resolve(release);
    });
  });
}

/** The cached thumbnail of an image, made now if needed; null when ImageMagick cannot read it. */
async function makeThumb(file: string, width: number): Promise<string | null> {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return null; }
  const key = crypto.createHash('sha1').update(`${file}|${st.mtimeMs}|${st.size}|${width}`).digest('hex');
  const out = path.join(THUMB_DIR, `${key}.jpg`);
  if (fs.existsSync(out)) return out;
  try { fs.mkdirSync(THUMB_DIR, { recursive: true }); } catch { return null; }
  const release = await thumbSlot();
  const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
  try {
    if (fs.existsSync(out)) return out;
    await new Promise<void>((resolve, reject) => {
      execFile('convert', [`${file}[0]`, '-auto-orient', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-thumbnail', `${width}x${width}>`, '-strip', '-quality', '82', `jpg:${tmp}`], { timeout: 15000 }, (err) => (err ? reject(err) : resolve()));
    });
    fs.renameSync(tmp, out);
    return out;
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing */ }
    return null;
  } finally {
    release();
  }
}

function serveThumb(thumb: string): Response {
  const size = fs.statSync(thumb).size;
  return new Response(Readable.toWeb(fs.createReadStream(thumb)) as ReadableStream, {
    status: 200,
    headers: {
      'content-type': 'image/jpeg',
      'content-length': String(size),
      'cache-control': 'private, max-age=604800, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** Serves a file for the built-in viewer: inline, with a type that cannot run code, and with ranges. */
function servePreview(file: string, name: string, download: boolean, range: string | null, html = false): Response {
  const x = ext(name);
  const size = fs.statSync(file).size;
  const isHtml = html && (x === 'html' || x === 'htm' || x === 'xhtml');
  const type = download ? 'application/octet-stream' : isHtml ? 'text/html; charset=utf-8' : (INLINE_TYPE[x] ?? 'text/plain; charset=utf-8');
  const headers: Record<string, string> = {
    'content-type': type,
    'x-content-type-options': 'nosniff',
    // An ordinary file is never a page: no script, no network, no framing. An HTML preview may run
    // its own scripts, but only inside an opaque sandboxed origin (no cookies, no parent access),
    // so opening its URL directly stays harmless too.
    'content-security-policy': isHtml
      ? 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock'
      : "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    'cache-control': 'private, max-age=60',
    'accept-ranges': 'bytes',
  };
  if (download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  let start = 0, end = size - 1, status = 200;
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2]) && size > 0) {
    if (m[1]) start = Math.min(Number(m[1]), size - 1);
    if (m[2]) end = m[1] ? Math.min(Number(m[2]), size - 1) : Math.min(start + Number(m[2]) - 1, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
    status = 206;
  }
  const length = size === 0 ? 0 : end - start + 1;
  headers['content-length'] = String(length);
  if (length === 0) return new Response(null, { status, headers });
  const stream = fs.createReadStream(file, { start, end });
  return new Response(Readable.toWeb(stream) as ReadableStream, { status, headers });
}

/** Registers every Library route on the config API (all of them need a signed-in user). */
export function registerLibrary(api: Hono<AuthVars>, listBots: (userId: string) => { id: string; name: string }[]) {
  const own = (userId: string, id: string) => { const b = listBots(userId).find((x) => x.id === id); return b ?? null; };

  api.get('/library', (c) => {
    const userId = c.get('user').id;
    const bots = listBots(userId);
    const state = libraryState(userId, bots);
    let free = 0;
    try { free = fs.statfsSync(LIB_ROOT).bavail * fs.statfsSync(LIB_ROOT).bsize; } catch { /* the library may not exist yet */ }
    return c.json({ ...state, free });
  });

  api.post('/library/folders', async (c) => {
    const userId = c.get('user').id;
    const body = await c.req.json().catch(() => ({}));
    const r = folderAction(userId, new Set(listBots(userId).map((b) => b.id)), { type: 'create', ...body });
    return r.ok ? c.json(r) : c.json({ error: r.error }, 400);
  });

  api.post('/library/folders/action', async (c) => {
    const userId = c.get('user').id;
    const body = await c.req.json().catch(() => ({}));
    const r = folderAction(userId, new Set(listBots(userId).map((b) => b.id)), body);
    return r.ok ? c.json(r) : c.json({ error: r.error }, 400);
  });

  /** Small JPEG of an image of the Library (w=80..640, default 360), cached on disk. */
  api.get('/library/thumb', async (c) => {
    const userId = c.get('user').id;
    const botId = c.req.query('botId') ?? '';
    const rel = safeRel(c.req.query('path'));
    const w = Math.min(640, Math.max(80, Number(c.req.query('w')) || 360));
    if (!rel || !own(userId, botId)) return c.json({ error: 'not found' }, 404);
    const file = resolveFile(botId, rel);
    if (!file) return c.json({ error: 'not found' }, 404);
    const x = ext(rel);
    if (PREVIEW[x] !== 'image' || x === 'svg' || ext(x) === 'svg') return servePreview(file, rel.split('/').pop()!, false, null);
    const thumb = await makeThumb(file, w);
    if (!thumb) return servePreview(file, rel.split('/').pop()!, false, null);
    return serveThumb(thumb);
  });

  /** HTML preview for the chat's live frame: scripts allowed in a sandboxed, cookie-less origin. */
  api.get('/library/file/preview', (c) => {
    const userId = c.get('user').id;
    const botId = c.req.query('botId') ?? '';
    const rel = safeRel(c.req.query('path'));
    if (!rel || !own(userId, botId)) return c.json({ error: 'not found' }, 404);
    const file = resolveFile(botId, rel);
    if (!file) return c.json({ error: 'not found' }, 404);
    return servePreview(file, rel.split('/').pop()!, false, c.req.header('range') ?? null, true);
  });

  api.get('/library/file', (c) => {
    const userId = c.get('user').id;
    const botId = c.req.query('botId') ?? '';
    const rel = safeRel(c.req.query('path'));
    if (!rel || !own(userId, botId)) return c.json({ error: 'not found' }, 404);
    const file = resolveFile(botId, rel);
    if (!file) return c.json({ error: 'not found' }, 404);
    return servePreview(file, rel.split('/').pop()!, c.req.query('download') === '1', c.req.header('range') ?? null);
  });

  api.delete('/library/file', async (c) => {
    const userId = c.get('user').id;
    const { botId, path: rel } = await c.req.json<{ botId: string; path: string }>().catch(() => ({ botId: '', path: '' }));
    const clean = safeRel(rel);
    if (!clean || !own(userId, botId)) return c.json({ error: 'not found' }, 404);
    const file = resolveFile(botId, clean);
    if (!file) return c.json({ error: 'not found' }, 404);
    // Deleting moves the file to the Bot's own trash, so a mistake can be undone.
    const dir = `${LIB_ROOT}/${botId}/${TRASH}`;
    fs.mkdirSync(dir, { recursive: true });
    const name = clean.split('/').pop()!;
    const key = `${Date.now()}-${name}`;
    try { fs.renameSync(file, `${dir}/${key}`); } catch { return c.json({ error: 'cannot-move' }, 500); }
    const key0 = fileKey(botId, clean);
    db.prepare('DELETE FROM library_placements WHERE user_id=? AND file_key=?').run(userId, key0);
    return c.json({ ok: true, trashKey: key });
  });

  api.post('/library/trash/restore', async (c) => {
    const userId = c.get('user').id;
    const { botId, key } = await c.req.json<{ botId: string; key: string }>().catch(() => ({ botId: '', key: '' }));
    if (!own(userId, botId) || !/^\d{13}-[^\0/]+$/.test(key)) return c.json({ error: 'not found' }, 404);
    const dir = `${LIB_ROOT}/${botId}/${TRASH}`;
    const from = `${dir}/${key}`;
    if (!fs.existsSync(from)) return c.json({ error: 'not found' }, 404);
    const name = key.slice(14);
    let to = `${LIB_ROOT}/${botId}/${name}`;
    for (let n = 2; fs.existsSync(to); n++) to = `${LIB_ROOT}/${botId}/${name.replace(/(\.[^.]+)?$/, `-${n}$1`)}`;
    try { fs.renameSync(from, to); } catch { return c.json({ error: 'cannot-restore' }, 500); }
    return c.json({ ok: true });
  });

  api.delete('/library/trash', (c) => {
    const userId = c.get('user').id;
    const botId = c.req.query('botId') ?? '';
    if (!own(userId, botId)) return c.json({ error: 'not found' }, 404);
    fs.rmSync(`${LIB_ROOT}/${botId}/${TRASH}`, { recursive: true, force: true });
    return c.json({ ok: true });
  });
}
