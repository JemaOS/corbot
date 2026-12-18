import { tx } from '../../../i18n';

import type { LibFile, LibFolder, LibraryAction, LibraryState as LibState } from '../../../lib/configApi';
export type { LibFile, LibFolder, LibState };
export type FolderAction = LibraryAction;

/** Where the Library is looking: a location, a Bot, or one folder. */
export type Loc =
  | { kind: 'all' }
  | { kind: 'recent' }
  | { kind: 'unsorted' }
  | { kind: 'trash' }
  | { kind: 'agent'; botId: string }
  | { kind: 'folder'; id: string };

export const FOLDER_LIMIT = 500;
export const FOLDER_DEPTH = 5;
const NAME_MAX = 80;
export const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** A file's identity in the Library: its Bot and its path under that Bot's root. */
export const keyOf = (f: LibFile) => `${f.botId}:${f.path}`;
export const fileUrl = (f: LibFile, download = false) =>
  `/api/library/file?botId=${encodeURIComponent(f.botId)}&path=${encodeURIComponent(f.path)}${download ? '&download=1' : ''}`;

/** A small JPEG of a picture, made and cached by the server; `v` changes the URL when the file does. */
export const thumbUrl = (f: LibFile, w = 360) =>
  `/api/library/thumb?botId=${encodeURIComponent(f.botId)}&path=${encodeURIComponent(f.path)}&w=${w}&v=${f.modifiedAt}`;

export const TYPE_GROUPS: [string, string][] = [
  ['all', tx('All files')],
  ['image', tx('Images')],
  ['document', tx('Documents')],
  ['spreadsheet', tx('Spreadsheets')],
  ['code', tx('Code')],
  ['audio-video', tx('Audio and video')],
  ['other', tx('Other')],
];

export const liveFolders = (s: LibState) => s.folders.filter((f) => !f.deletedAt);
export const folderById = (s: LibState, id: string | null | undefined) => liveFolders(s).find((f) => f.id === id);
export const childFolders = (s: LibState, botId: string, parentId: string | null) =>
  liveFolders(s).filter((f) => f.botId === botId && (f.parentId ?? null) === parentId);

/** How deep a folder sits: a folder at the root is level 1. */
export function depthOf(s: LibState, f: LibFolder): number {
  let depth = 1, cur: LibFolder | undefined = f;
  const seen = new Set<string>();
  while (cur?.parentId && !seen.has(cur.id)) { seen.add(cur.id); cur = folderById(s, cur.parentId); depth++; }
  return depth;
}

/** Every folder under a folder, the folder itself included. */
export function branchOf(s: LibState, id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of liveFolders(s)) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

/** A folder's name with its parents: "Reports › 2026". */
export function folderPath(s: LibState, id: string): string {
  const parts: string[] = [];
  let cur = folderById(s, id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); parts.unshift(cur.name); cur = cur.parentId ? folderById(s, cur.parentId) : undefined; }
  return parts.join(' › ');
}

const placedIn = (s: LibState, f: LibFile, ids: Set<string>) => { const p = s.placements[keyOf(f)]; return !!p && ids.has(p); };

/** The files a location shows. */
export function filesIn(s: LibState, loc: Loc, now = Date.now()): LibFile[] {
  if (loc.kind === 'all') return s.files;
  if (loc.kind === 'recent') return s.files.filter((f) => now - f.modifiedAt < RECENT_MS);
  if (loc.kind === 'unsorted') return s.files.filter((f) => !s.placements[keyOf(f)]);
  if (loc.kind === 'trash') return [];
  if (loc.kind === 'agent') return s.files.filter((f) => f.botId === loc.botId);
  return s.files.filter((f) => placedIn(s, f, new Set([loc.id])));
}

/** The folders shown as tiles above the files of a location. */
export function tilesIn(s: LibState, loc: Loc): LibFolder[] {
  if (loc.kind === 'folder') return childFolders(s, folderById(s, loc.id)?.botId ?? '', loc.id);
  if (loc.kind === 'agent') return childFolders(s, loc.botId, null);
  if (loc.kind === 'all') return liveFolders(s).filter((f) => !f.parentId).slice(0, 12);
  return [];
}

export const countIn = (s: LibState, loc: Loc, now = Date.now()) =>
  loc.kind === 'folder' ? s.files.filter((f) => placedIn(s, f, branchOf(s, loc.id))).length : filesIn(s, loc, now).length;

export function searchFiles(files: LibFile[], query: string): LibFile[] {
  const q = query.trim().toLowerCase();
  return q ? files.filter((f) => f.name.toLowerCase().includes(q) || f.botName.toLowerCase().includes(q)) : files;
}

export type Sort = 'newest' | 'largest' | 'name';
export function sortFiles(files: LibFile[], sort: Sort): LibFile[] {
  const out = [...files];
  if (sort === 'largest') out.sort((a, b) => b.size - a.size);
  else if (sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
  else out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return out;
}

/** The short label on a file card: its extension, or FILE. */
export function badgeOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toUpperCase().slice(0, 4) : 'FILE';
}

/** Where a file sits, in one line: its folder, else its Bot. */
export function provenance(s: LibState, f: LibFile): string {
  const p = s.placements[keyOf(f)];
  return p ? folderPath(s, p) : f.botName;
}

const cleanName = (raw: string) => { const n = raw.replace(/[\0\n\r]/g, ' ').trim(); return n && n.length <= NAME_MAX ? n : null; };

/**
 * The same rules the server applies, so the interface can refuse an action before it sends it and
 * draw the result straight away. Returns the reason when an action is refused.
 */
export function applyAction(s: LibState, a: FolderAction, knownBots?: Set<string>): { state: LibState; error?: string } {
  const live = liveFolders(s);
  const get = (id: string | null | undefined) => live.find((f) => f.id === id);
  // A Bot with no file yet can still have folders: the caller passes the Bots it knows.
  const botIds = knownBots ?? new Set(s.files.map((f) => f.botId));
  const fail = (error: string) => ({ state: s, error });
  const next: LibState = { ...s, folders: s.folders.map((f) => ({ ...f })), placements: { ...s.placements } };

  if (a.type === 'create') {
    const name = cleanName(a.name);
    if (!name) return fail('bad-name');
    if (!botIds.has(a.botId)) return fail('unknown-bot');
    if (live.length >= FOLDER_LIMIT) return fail('folder-limit');
    const parent = a.parentId ? get(a.parentId) : undefined;
    if (a.parentId && (!parent || parent.botId !== a.botId)) return fail('unknown-folder');
    if (parent && depthOf(s, parent) >= FOLDER_DEPTH) return fail('too-deep');
    const id = `tmp-${Math.random().toString(36).slice(2, 10)}`;
    next.folders.push({ id, botId: a.botId, name, parentId: parent?.id ?? null, favorite: false, createdAt: Date.now(), deletedAt: null });
    for (const k of a.fileKeys ?? []) if (k.startsWith(`${a.botId}:`)) next.placements[k] = id;
  } else if (a.type === 'rename') {
    const f = get(a.id), name = cleanName(a.name);
    if (!f) return fail('unknown-folder');
    if (!name) return fail('bad-name');
    next.folders.find((x) => x.id === f.id)!.name = name;
  } else if (a.type === 'favorite') {
    const f = get(a.id);
    if (!f) return fail('unknown-folder');
    next.folders.find((x) => x.id === f.id)!.favorite = a.favorite;
  } else if (a.type === 'move') {
    const f = get(a.id);
    if (!f) return fail('unknown-folder');
    const parent = a.parentId ? get(a.parentId) : undefined;
    if (a.parentId && (!parent || parent.botId !== f.botId)) return fail('other-bot');
    if (parent && (parent.id === f.id || depthOf(s, parent) >= FOLDER_DEPTH)) return fail('too-deep');
    next.folders.find((x) => x.id === f.id)!.parentId = parent?.id ?? null;
  } else if (a.type === 'delete') {
    if (!get(a.id)) return fail('unknown-folder');
    next.folders.find((x) => x.id === a.id)!.deletedAt = Date.now();
    for (const k of Object.keys(next.placements)) if (next.placements[k] === a.id) delete next.placements[k];
  } else if (a.type === 'restore') {
    const f = s.folders.find((x) => x.id === a.id && x.deletedAt);
    if (!f) return fail('unknown-folder');
    const target = next.folders.find((x) => x.id === f.id)!;
    target.deletedAt = null;
    target.parentId = f.parentId && get(f.parentId) ? f.parentId : null;
  } else if (a.type === 'place') {
    const folder = a.folderId ? get(a.folderId) : null;
    if (a.folderId && !folder) return fail('unknown-folder');
    for (const k of a.fileKeys) {
      const i = k.indexOf(':');
      const botId = i < 0 ? '' : k.slice(0, i);
      if (!botIds.has(botId)) continue;
      if (folder && folder.botId !== botId) return fail('other-bot');
      if (folder) next.placements[k] = folder.id; else delete next.placements[k];
    }
  }
  return { state: next };
}

/** Why an action was refused, in words. */
export const REFUSALS: Record<string, string> = {
  'bad-name': tx('That name is not allowed.'),
  'folder-limit': tx('There are too many folders already.'),
  'too-deep': tx('Folders go five levels deep at most.'),
  'other-bot': tx('A folder only holds the files of its own Bot.'),
  'unknown-folder': tx('That folder no longer exists.'),
  'unknown-bot': tx('That Bot no longer exists.'),
};
