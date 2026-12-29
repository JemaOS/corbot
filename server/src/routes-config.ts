import { Hono } from 'hono';
import { db, now } from './db.js';
import './db-config.js';
import { newId } from './lib/ids.js';
import { hub } from './lib/hub.js';
import { requireUser, type AuthVars } from './lib/auth.js';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { env } from './env.js';
import { emitBot, getBot, getBotRow, listBots, listRoutines, listTasks } from './store.js';
import { seal, syncVaultFiles } from './vault.js';
import { computerState, readyScreen, resetBotScreen } from './computer.js';
import { box } from './box.js';
import { openTerminal } from './desk.js';
import { accountAi, configProvider, engineBin, engineHome, engineInfo, engineKind, forgetEngineOptions, restartEngine, setAccountAi, setProviderKey, setProviderUrl, stopOwnScreen } from './engine.js';
import { accountMemory, setAccountMemory, writeMemoryConfig } from './memory-settings.js';
import { finishNavigationWatch, startNavigationWatch, stopNavigationWatch } from './navigation-learn.js';
import { cancelProviderLogin, providerLoginInput, providerLoginState, startProviderLogin } from './engine-login.js';
import { contextUse, enforceMemoryCap, listMemories } from './engine-memory.js';
import { idleConfig, viewerCount } from './idle.js';
import type { LibraryFile, Skill } from './types.js';
import { LIB_ROOT, registerLibrary, safeRel, fileKey, renameEntry, moveEntry, deleteEntry } from './library.js';
import { exportBot, importBot, resetLibrary, transferKnowledge } from './backup.js';
import { UserError } from './bots.js';
import { catalogFor, composioOn, connectedToolkits, disconnect } from './composio.js';
import { accessRules, isAllowed, setAccess } from './app-access.js';
import { observerConfig, setObserverConfig } from './observer/service.js';
import { listProjects, stopProject } from './projects.js';
import { adminBot, canAdmin } from './access.js';
import { VERIFIED_SKILLS } from './marketplace/skills.js';
import { bestOf, readStores } from './marketplace/stores.js';

/**
 * Bot settings, skills, library, computer controls and memory maintenance.
 * Mounted next to routes.ts in index.ts; every path here needs a signed-in user.
 */
export const configApi = new Hono<AuthVars>();

for (const p of ['/bots/*', '/skills/*', '/computer/*', '/library', '/library/*']) configApi.use(p, requireUser);

const ownBot = (userId: string, id: string) => {
  const b = getBotRow(id);
  return b && b.user_id === userId ? b : null;
};

/** Bumped when the ready-made set gains skills: every account then receives the new ones. */
const BEST_OF_VERSION = 5;

const toSkill = (s: any): Skill => ({ id: s.id, botId: s.bot_id, name: s.name, description: s.description ?? '', body: s.body, createdAt: s.created_at, updatedAt: s.updated_at ?? s.created_at });
const listSkills = (botId: string) => (db.prepare('SELECT * FROM skills WHERE bot_id=? ORDER BY created_at ASC').all(botId) as any[]).map(toSkill);

// ---------- settings bundle ----------

configApi.get('/bots/:id/settings', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const use = contextUse(b.id, b.generation ?? 1, b.model ?? null);
  return c.json({
    memories: listMemories(b.id),
    skills: listSkills(b.id),
    routines: listRoutines(b.id),
    tasks: listTasks(b.id),
    // The agent keeps its own memory and trims its own context; the app only shows how full it is.
    memory: { lastConsolidatedAt: null, usedTokens: use?.usedTokens ?? 0, compactAtTokens: use?.compactAtTokens ?? 0, lastCompaction: null },
  });
});

// ---------- skills ----------

function cleanSkill(p: any, partial = false): { name?: string; description?: string; body?: string } | string {
  const out: { name?: string; description?: string; body?: string } = {};
  if (p.name !== undefined || !partial) {
    const name = String(p.name ?? '').trim();
    if (!name) return 'Give the skill a name';
    out.name = name.slice(0, 80);
  }
  if (p.body !== undefined || !partial) {
    const body = String(p.body ?? '').trim();
    if (!body) return 'Write the steps for this skill';
    out.body = body.slice(0, 40_000);
  }
  if (p.description !== undefined) out.description = String(p.description).trim().slice(0, 300);
  return out;
}

// ---------- skills library: reusable skills, shared by the Bots of one account ----------

const toLibSkill = (s: any) => ({ id: s.id, name: s.name, description: s.description ?? '', body: s.body, createdAt: s.created_at, updatedAt: s.updated_at });
const libSkill = (userId: string, id: string) => db.prepare('SELECT * FROM skill_library WHERE id=? AND user_id=?').get(id, userId) as any;

/** A github.com link to a file becomes its raw address; a raw link is taken as it is. */
function githubRaw(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (u.hostname === 'raw.githubusercontent.com') return u.toString();
    if (u.hostname !== 'github.com') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length >= 5 && (parts[2] === 'blob' || parts[2] === 'raw')) {
      const [owner, repo, , branch, ...rest] = parts;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${rest.join('/')}`;
    }
    return null;
  } catch { return null; }
}

/** A SKILL.md: front matter between --- lines (name, description), then the steps. */
function parseSkillDoc(text: string): { name: string; description: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.trim());
  const meta = m?.[1] ?? '';
  const body = (m?.[2] ?? text).trim();
  const field = (k: string) => {
    const lines = meta.split(/\r?\n/);
    const start = lines.findIndex((l) => new RegExp(`^${k}:\\s*`, 'im').test(l));
    if (start < 0) return '';
    let value = lines[start].replace(new RegExp(`^${k}:\\s*`, 'im'), '').trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts: string[] = [];
      for (let i = start + 1; i < lines.length && /^[ \t]+\S/.test(lines[i]); i++) parts.push(lines[i].trim());
      value = parts.join(' ');
    }
    return value.replace(/^["']|["']$/g, '').trim();
  };
  return { name: field('name'), description: field('description'), body };
}

/** The library, with the Bots each skill has been added to (a Bot's skill is matched by name). */
configApi.get('/skills/library', async (c) => {
  const userId = c.get('user').id;
  // Every account starts with the best-known skills of the stores. A set is installed once: when a
  // later set adds skills, they are installed the next time the library is opened.
  const installed = db.prepare('SELECT version FROM best_of_imports WHERE user_id=?').get(userId) as any;
  if (!installed || installed.version < BEST_OF_VERSION) {
    for (const s of await bestOf().catch(() => [])) {
      if (db.prepare('SELECT 1 FROM skill_library WHERE user_id=? AND lower(name)=lower(?)').get(userId, s.name)) continue;
      db.prepare("INSERT INTO skill_library(id,user_id,name,description,body,source,created_at,updated_at) VALUES (?,?,?,?,?,'best-of',?,?)")
        .run(newId('lib'), userId, s.name.slice(0, 80), s.description.slice(0, 300), s.body.slice(0, 40_000), now(), now());
    }
    db.prepare('INSERT INTO best_of_imports(user_id,version) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET version=excluded.version').run(userId, BEST_OF_VERSION);
  }
  const bots = listBots(userId);
  const used = new Map<string, string[]>();
  for (const b of bots) for (const s of listSkills(b.id)) {
    const key = s.name.trim().toLowerCase();
    used.set(key, [...(used.get(key) ?? []), b.id]);
  }
  const skills = (db.prepare('SELECT * FROM skill_library WHERE user_id=? ORDER BY name COLLATE NOCASE').all(userId) as any[]).map((s) => ({
    ...toLibSkill(s),
    source: s.source ?? 'manual',
    bots: used.get(String(s.name).trim().toLowerCase()) ?? [],
  }));
  return c.json({ skills, bots: bots.map((b) => ({ id: b.id, name: b.name, avatarShape: b.avatarShape, avatarColor: b.avatarColor })) });
});

configApi.post('/skills/library', async (c) => {
  const userId = c.get('user').id;
  const s = cleanSkill(await c.req.json().catch(() => ({})));
  if (typeof s === 'string') return c.json({ error: s }, 400);
  if (db.prepare('SELECT 1 FROM skill_library WHERE user_id=? AND lower(name)=lower(?)').get(userId, s.name)) return c.json({ error: `A skill named "${s.name}" is already in your library.` }, 409);
  const id = newId('lib');
  db.prepare('INSERT INTO skill_library(id,user_id,name,description,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id, userId, s.name, s.description ?? '', s.body, now(), now());
  return c.json({ skill: toLibSkill(db.prepare('SELECT * FROM skill_library WHERE id=?').get(id)) });
});

/** The skills the app ships with, and the way to add one to the account's library. */
configApi.get('/skills/verified', (c) => {
  const userId = c.get('user').id;
  const have = new Set((db.prepare('SELECT name FROM skill_library WHERE user_id=?').all(userId) as any[]).map((r) => String(r.name).trim().toLowerCase()));
  return c.json({ skills: VERIFIED_SKILLS.map((s) => ({ ...s, added: have.has(s.name.toLowerCase()) })) });
});

/** The skill stores that already exist for agents, with what they hold. */
configApi.get('/skills/stores', async (c) => {
  return c.json({ stores: await readStores() });
});

configApi.post('/skills/verified/:id/add', (c) => {
  const userId = c.get('user').id;
  const v = VERIFIED_SKILLS.find((s) => s.id === c.req.param('id'));
  if (!v) return c.json({ error: 'not found' }, 404);
  const exists = db.prepare('SELECT 1 FROM skill_library WHERE user_id=? AND lower(name)=lower(?)').get(userId, v.name);
  if (exists) return c.json({ ok: true });
  const id = newId('lib');
  db.prepare("INSERT INTO skill_library(id,user_id,name,description,body,source,created_at,updated_at) VALUES (?,?,?,?,?,'verified',?,?)").run(id, userId, v.name, v.description, v.body, now(), now());
  return c.json({ ok: true, id });
});

/** A skill from a link: a SKILL.md on GitHub, read as it is written. */
configApi.post('/skills/library/import', async (c) => {
  const userId = c.get('user').id;
  const { url } = await c.req.json<{ url?: string }>().catch(() => ({} as { url?: string }));
  const raw = githubRaw(String(url ?? ''));
  if (!raw) return c.json({ error: 'That link is not a GitHub file.' }, 400);
  let text = '';
  try {
    const res = await fetch(raw, { headers: { accept: 'text/plain' } });
    if (!res.ok) return c.json({ error: `GitHub answered ${res.status}.` }, 400);
    text = (await res.text()).slice(0, 80_000);
  } catch (e: any) {
    return c.json({ error: `That link could not be read: ${e?.message ?? e}` }, 400);
  }
  const { name, description, body } = parseSkillDoc(text);
  if (!name || !body) return c.json({ error: 'That file has no name or no steps.' }, 400);
  if (db.prepare('SELECT 1 FROM skill_library WHERE user_id=? AND lower(name)=lower(?)').get(userId, name.slice(0, 80))) return c.json({ error: `A skill named "${name.slice(0, 80)}" is already in your library.` }, 409);
  const id = newId('lib');
  db.prepare("INSERT INTO skill_library(id,user_id,name,description,body,source,created_at,updated_at) VALUES (?,?,?,?,?,'github',?,?)").run(id, userId, name.slice(0, 80), description.slice(0, 300), body.slice(0, 40_000), now(), now());
  return c.json({ skill: toLibSkill(db.prepare('SELECT * FROM skill_library WHERE id=?').get(id)) });
});

configApi.patch('/skills/library/:id', async (c) => {
  const cur = libSkill(c.get('user').id, c.req.param('id'));
  if (!cur) return c.json({ error: 'not found' }, 404);
  const s = cleanSkill(await c.req.json().catch(() => ({})), true);
  if (typeof s === 'string') return c.json({ error: s }, 400);
  db.prepare('UPDATE skill_library SET name=?, description=?, body=?, updated_at=? WHERE id=?').run(s.name ?? cur.name, s.description ?? cur.description ?? '', s.body ?? cur.body, now(), cur.id);
  return c.json({ skill: toLibSkill(db.prepare('SELECT * FROM skill_library WHERE id=?').get(cur.id)) });
});

configApi.delete('/skills/library/:id', (c) => {
  const cur = libSkill(c.get('user').id, c.req.param('id'));
  if (!cur) return c.json({ error: 'not found' }, 404);
  db.prepare('DELETE FROM skill_library WHERE id=?').run(cur.id);
  return c.json({ ok: true });
});

/** Add several library skills to Bots in one go: each becomes the Bot's own skill, which its prompt reads. */
configApi.post('/skills/library/bulk-add', async (c) => {
  const userId = c.get('user').id;
  const { ids, botIds } = await c.req.json<{ ids?: string[]; botIds?: string[] }>().catch(() => ({} as { ids?: string[]; botIds?: string[] }));
  const skillIds = [...new Set(Array.isArray(ids) ? ids.map(String) : [])].slice(0, 500);
  const targets = [...new Set(Array.isArray(botIds) ? botIds.map(String) : [])].map((id) => ownBot(userId, id)).filter(Boolean);
  if (!skillIds.length || !targets.length) return c.json({ error: 'not found' }, 404);
  const exists = db.prepare('SELECT id FROM skills WHERE bot_id=? AND lower(name)=lower(?)');
  const insert = db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)');
  let added = 0;
  const run = db.transaction(() => {
    for (const id of skillIds) {
      const cur = libSkill(userId, id);
      if (!cur) continue;
      for (const b of targets) {
        if (exists.get(b!.id, cur.name)) continue;
        insert.run(newId('skl'), b!.id, cur.name, cur.body, cur.description ?? '', now(), now());
        added++;
      }
    }
  });
  run();
  return c.json({ ok: true, added });
});

/** Delete several library skills in one go. */
configApi.post('/skills/library/bulk-delete', async (c) => {
  const userId = c.get('user').id;
  const { ids } = await c.req.json<{ ids?: string[] }>().catch(() => ({} as { ids?: string[] }));
  const list = [...new Set(Array.isArray(ids) ? ids.map(String) : [])].slice(0, 500);
  const del = db.prepare('DELETE FROM skill_library WHERE id=? AND user_id=?');
  let removed = 0;
  const run = db.transaction(() => { for (const id of list) removed += del.run(id, userId).changes; });
  run();
  return c.json({ ok: true, removed });
});

/** Add a library skill to a Bot: it becomes that Bot's own skill, which is what its prompt reads. */
configApi.post('/skills/library/:id/add', async (c) => {
  const userId = c.get('user').id;
  const cur = libSkill(userId, c.req.param('id'));
  const { botId } = await c.req.json<{ botId?: string }>().catch(() => ({} as { botId?: string }));
  const b = botId ? ownBot(userId, botId) : null;
  if (!cur || !b) return c.json({ error: 'not found' }, 404);
  if (db.prepare('SELECT id FROM skills WHERE bot_id=? AND lower(name)=lower(?)').get(b.id, cur.name)) return c.json({ ok: true });
  db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(newId('skl'), b.id, cur.name, cur.body, cur.description ?? '', now(), now());
  return c.json({ ok: true });
});

// ---------- vault: secrets a Bot can use without ever seeing ----------

const toVaultItem = (r: any) => ({
  id: r.id, name: r.name, kind: r.kind, username: r.username ?? '', url: r.url ?? '',
  bots: JSON.parse(r.bots ?? '[]') as string[], createdAt: r.created_at, updatedAt: r.updated_at,
});

configApi.get('/vault', (c) => {
  const userId = c.get('user').id;
  const rows = db.prepare('SELECT * FROM vault_items WHERE user_id=? ORDER BY name COLLATE NOCASE').all(userId) as any[];
  return c.json({ items: rows.map(toVaultItem), bots: listBots(userId).map((b) => ({ id: b.id, name: b.name })) });
});

configApi.post('/vault', async (c) => {
  const userId = c.get('user').id;
  const body = await c.req.json<{ name?: string; kind?: string; username?: string; secret?: string; url?: string; bots?: string[] }>().catch(() => ({} as any));
  const name = String(body.name ?? '').trim().slice(0, 80);
  const secret = String(body.secret ?? '');
  if (!name || !secret) return c.json({ error: 'A name and a value are needed.' }, 400);
  const id = newId('vlt');
  db.prepare('INSERT INTO vault_items(id,user_id,name,kind,username,secret,url,bots,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, userId, name, ['login', 'card', 'contact', 'api_key'].includes(String(body.kind)) ? String(body.kind) : 'login', String(body.username ?? '').slice(0, 200), seal(secret), String(body.url ?? '').slice(0, 500), JSON.stringify((body.bots ?? []).slice(0, 50)), now(), now());
  syncVaultFiles(userId);
  return c.json({ item: toVaultItem(db.prepare('SELECT * FROM vault_items WHERE id=?').get(id)) });
});

configApi.delete('/vault/:id', (c) => {
  const r = db.prepare('SELECT * FROM vault_items WHERE id=? AND user_id=?').get(c.req.param('id'), c.get('user').id) as any;
  if (!r) return c.json({ error: 'not found' }, 404);
  db.prepare('DELETE FROM vault_items WHERE id=?').run(r.id);
  syncVaultFiles(c.get('user').id);
  return c.json({ ok: true });
});

configApi.get('/bots/:id/skills', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  return b ? c.json({ skills: listSkills(b.id) }) : c.json({ error: 'not found' }, 404);
});

configApi.post('/bots/:id/skills', async (c) => {
  const b = adminBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const s = cleanSkill(await c.req.json().catch(() => ({})));
  if (typeof s === 'string') return c.json({ error: s }, 400);
  const id = newId('skl');
  db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id, b.id, s.name, s.body, s.description ?? '', now(), now());
  return c.json({ skill: toSkill(db.prepare('SELECT * FROM skills WHERE id=?').get(id)) });
});

const ownSkill = (userId: string, id: string) => {
  const s = db.prepare('SELECT s.* FROM skills s WHERE s.id=?').get(id) as any;
  return s && canAdmin(userId, s.bot_id) ? s : null;
};

configApi.patch('/skills/:id', async (c) => {
  const cur = ownSkill(c.get('user').id, c.req.param('id'));
  if (!cur) return c.json({ error: 'not found' }, 404);
  const s = cleanSkill(await c.req.json().catch(() => ({})), true);
  if (typeof s === 'string') return c.json({ error: s }, 400);
  db.prepare('UPDATE skills SET name=?, body=?, description=?, updated_at=? WHERE id=?').run(s.name ?? cur.name, s.body ?? cur.body, s.description ?? cur.description ?? '', now(), cur.id);
  return c.json({ skill: toSkill(db.prepare('SELECT * FROM skills WHERE id=?').get(cur.id)) });
});

configApi.delete('/skills/:id', (c) => {
  const cur = ownSkill(c.get('user').id, c.req.param('id'));
  if (!cur) return c.json({ error: 'not found' }, 404);
  db.prepare('DELETE FROM skills WHERE id=?').run(cur.id);
  return c.json({ ok: true });
});

// ---------- skills the Bot learned by itself ----------

/** The skills a Bot wrote for itself in its engine home, beside the ones the person wrote. */
function learnedSkills(botId: string, botName: string) {
  const home = engineHome(botId);
  const out: { name: string; description: string; folder: string; updatedAt: number }[] = [];
  if (!home) return out;
  const mine = (author: string) => !author || author.toLowerCase() === botName.trim().toLowerCase();
  const root = path.join(home, 'skills');
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const file = path.join(dir, e.name, 'SKILL.md');
      if (fs.existsSync(file)) {
        let raw = '';
        try { raw = fs.readFileSync(file, 'utf8'); } catch { raw = ''; }
        const front = /^---\n([\s\S]*?)\n---/.exec(raw)?.[1] ?? '';
        const field = (k: string) => { const m = new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(front); return m ? m[1].trim().replace(/^["']|["']$/g, '') : ''; };
        // The engine ships skills of its own; only the ones this Bot wrote are its own.
        if (mine(field('author'))) {
          let updatedAt = 0;
          try { updatedAt = fs.statSync(file).mtimeMs; } catch { /* keep 0 */ }
          out.push({ name: field('name') || e.name, description: field('description'), folder: path.relative(root, path.join(dir, e.name)), updatedAt });
        }
      } else if (depth < 3) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

configApi.get('/bots/:id/skills/learned', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ skills: learnedSkills(b.id, String(b.name ?? '')) });
});

configApi.delete('/bots/:id/skills/learned', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const home = engineHome(b.id);
  const folder = c.req.query('folder') ?? '';
  // Only a folder of the Bot's own skills, never anything else on the machine.
  if (!home || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){0,2}$/.test(folder)) return c.json({ error: 'not found' }, 404);
  const dir = path.join(home, 'skills', folder);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return c.json({ error: 'not found' }, 404);
  fs.rmSync(dir, { recursive: true, force: true });
  return c.json({ ok: true });
});

// ---------- memory maintenance (now the agent's own job; kept so older clients get an answer) ----------

configApi.post('/bots/:id/memories/consolidate', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ added: [], skipped: 0, considered: 0 });
});

configApi.post('/bots/:id/compact', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ itemsBefore: 0, itemsAfter: 0, compacted: false });
});

// ---------- the agent behind a bot: model, sign-in, restart ----------

configApi.get('/bots/:id/engine', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ engine: await engineInfo(b.id) });
});

/** Which model this bot's turns ask for. Empty values go back to the agent's own default. */
configApi.patch('/bots/:id/engine', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const p = await c.req.json<{ provider?: string | null; model?: string | null }>().catch(() => ({} as { provider?: string | null; model?: string | null }));
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null);
  if (p.provider !== undefined) db.prepare('UPDATE bots SET provider=?, updated_at=? WHERE id=?').run(clean(p.provider), now(), b.id);
  if (p.model !== undefined) {
    db.prepare('UPDATE bots SET model=?, updated_at=? WHERE id=?').run(clean(p.model), now(), b.id);
    // Hermes ignores an explicit model unless a provider is sent too. When only the model changes and
    // none is stored yet, persist the bot's config provider so the next turn actually uses that model.
    if (p.provider === undefined && !b.provider) {
      const prov = configProvider(b.id);
      if (prov) db.prepare('UPDATE bots SET provider=?, updated_at=? WHERE id=?').run(prov, now(), b.id);
    }
  }
  emitBot(b.id);
  return c.json({ engine: await engineInfo(b.id) });
});

/**
 * Sign in to a model provider (a Claude, ChatGPT or Grok subscription, or an API key). Hermes does
 * the sign-in itself; we open its command in a terminal on the bot's screen, where the user
 * finishes it through the live view.
 */
/** Point a provider that runs on a machine at another address. */
configApi.post('/bots/:id/engine/url', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const p = await c.req.json<{ provider?: string; url?: string }>().catch(() => ({} as { provider?: string; url?: string }));
  if (typeof p.provider !== 'string' || typeof p.url !== 'string') return c.json({ error: 'bad request' }, 400);
  try {
    await setProviderUrl(b.id, p.provider, p.url);
    return c.json({ engine: await engineInfo(b.id) });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e) }, 400);
  }
});

configApi.post('/bots/:id/engine/login', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const home = engineHome(b.id);
  if (!home) return c.json({ error: 'This bot has no agent.' }, 409);
  const { provider } = await c.req.json<{ provider?: string }>().catch(() => ({} as { provider?: string }));
  if (provider !== undefined && !/^[a-z0-9][a-z0-9._-]{0,40}$/.test(provider)) return c.json({ error: 'bad provider' }, 400);
  const hermes = `HERMES_HOME=${box.quote(home)} ${box.quote(engineBin(b.id))}`;
  // Claude subscriptions sign in with OAuth; without the flag Hermes asks for an API key.
  const cmd = !provider ? `${hermes} model` : `${hermes} auth add ${provider}${provider === 'anthropic' ? ' --type oauth' : ''}`;
  try {
    const s = await readyScreen(user.id, b.id);
    await openTerminal(s.screenId, cmd, provider ? `Sign in: ${provider}` : 'Choose a model');
    forgetEngineOptions(b.id);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
  }
});

// ---------- one AI provider for the whole account ----------

/** The account's provider and model, every provider Hermes knows (connected ones first), and the Bots with a choice of their own. */
configApi.get('/account/ai', async (c) => {
  const user = c.get('user');
  const bots = listBots(user.id).filter((b) => b.kind !== 'room');
  const bot = bots.find((b) => (b as any).engine === 'primary') ?? bots[0];
  const engine = bot ? await engineInfo(bot.id).catch(() => null) : null;
  return c.json({
    ai: accountAi(user.id),
    providers: engine?.providers ?? [],
    overrides: bots.filter((b) => (b as any).provider || (b as any).model).map((b) => ({ id: b.id, name: b.name, provider: (b as any).provider ?? null, model: (b as any).model ?? null })),
  });
});

/** Pick the provider and model all Bots use (a Bot with its own choice loses it and follows the account again). */
configApi.patch('/account/ai', async (c) => {
  const user = c.get('user');
  const p = await c.req.json<{ provider?: string | null; model?: string | null }>().catch(() => ({} as { provider?: string | null; model?: string | null }));
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);
  const ai = setAccountAi(user.id, p.provider === undefined ? undefined : clean(p.provider), p.model === undefined ? undefined : clean(p.model));
  for (const b of listBots(user.id)) if (b.kind !== 'room') emitBot(b.id);
  return c.json({ ai });
});

/** Connect a provider by its API key for the whole account (an empty key disconnects it). */
configApi.post('/account/ai/key', async (c) => {
  const user = c.get('user');
  const p = await c.req.json<{ provider?: string; key?: string }>().catch(() => ({} as { provider?: string; key?: string }));
  if (typeof p.provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,40}$/.test(p.provider)) return c.json({ error: 'bad provider' }, 400);
  const bots = listBots(user.id).filter((b) => b.kind !== 'room');
  if (!bots.length) return c.json({ error: 'Create a Bot first.' }, 409);
  try {
    await setProviderKey(bots[0].id, p.provider, typeof p.key === 'string' ? p.key : '');
    const engine = await engineInfo(bots[0].id).catch(() => null);
    return c.json({ providers: engine?.providers ?? [] });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 400);
  }
});

/**
 * Sign in to a provider's subscription (Claude, ChatGPT, Grok…) without a Bot's screen: Hermes runs
 * the OAuth in the main agent home and the modal follows its output; the tokens then reach every Bot.
 */
configApi.post('/account/ai/login', async (c) => {
  const user = c.get('user');
  const p = await c.req.json<{ provider?: string }>().catch(() => ({} as { provider?: string }));
  if (typeof p.provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,40}$/.test(p.provider)) return c.json({ error: 'bad provider' }, 400);
  try {
    return c.json(startProviderLogin(user.id, p.provider));
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
  }
});

configApi.get('/account/ai/login/:id', (c) => {
  const s = providerLoginState(c.get('user').id, c.req.param('id'));
  return s ? c.json(s) : c.json({ error: 'not found' }, 404);
});

configApi.post('/account/ai/login/:id/input', async (c) => {
  const id = c.req.param('id');
  const p = await c.req.json<{ text?: string }>().catch(() => ({} as { text?: string }));
  return providerLoginInput(c.get('user').id, id, String(p.text ?? '')) ? c.json({ ok: true }) : c.json({ error: 'not waiting' }, 409);
});

configApi.post('/account/ai/login/:id/cancel', (c) => {
  return cancelProviderLogin(c.get('user').id, c.req.param('id')) ? c.json({ ok: true }) : c.json({ ok: false });
});

// ---------- memory and learning settings of the account ----------

/** Write the memory settings into every Bot's Hermes config and trim its memories to the cap. */
function applyAccountMemory(userId: string, memory: ReturnType<typeof accountMemory>) {
  for (const b of listBots(userId)) {
    if (b.kind === 'room') continue;
    const home = engineHome(b.id);
    if (!home) continue;
    writeMemoryConfig(home, memory);
    try { enforceMemoryCap(b.id, memory.maxMemories); } catch { /* a memory file may be being written */ }
  }
}

configApi.get('/account/memory', (c) => {
  const user = c.get('user');
  const memory = accountMemory(user.id);
  applyAccountMemory(user.id, memory);
  return c.json({ memory });
});

/** Change the memory settings shared by every Bot of the account. Hermes reads its config each turn. */
configApi.patch('/account/memory', async (c) => {
  const user = c.get('user');
  const p = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  const memory = setAccountMemory(user.id, p);
  applyAccountMemory(user.id, memory);
  if (!memory.learnNavigation) for (const b of listBots(user.id)) stopNavigationWatch(b.id, false);
  return c.json({ memory });
});

/** Connect a provider by pasting its API key (an empty key disconnects it). The key is stored with the agent and never returned. */
configApi.post('/bots/:id/engine/key', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const p = await c.req.json<{ provider?: string; key?: string }>().catch(() => ({} as { provider?: string; key?: string }));
  if (typeof p.provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,40}$/.test(p.provider)) return c.json({ error: 'bad provider' }, 400);
  try {
    await setProviderKey(b.id, p.provider, typeof p.key === 'string' ? p.key : '');
    return c.json({ engine: await engineInfo(b.id) });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 400);
  }
});

configApi.post('/bots/:id/engine/restart', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  // The primary agent serves more than this app (its messaging runs through the same process), so it is never restarted from here.
  if (engineKind(b.id) !== 'managed') return c.json({ error: `${b.name} runs on the computer's own agent, which this app does not restart.` }, 409);
  try {
    await restartEngine(b.id);
    forgetEngineOptions(b.id);
    return c.json({ engine: await engineInfo(b.id) });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
  }
});

/** Stop the private screen Hermes runs for this agent, so its computer work comes back to the screen shown here. */
configApi.post('/bots/:id/engine/screen/stop', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try {
    await stopOwnScreen(b.id);
    return c.json({ engine: await engineInfo(b.id) });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 409);
  }
});

/** The user gives the screen back after taking control; the bot is told on its next turn. */
configApi.post('/bots/:id/handback', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  db.prepare('UPDATE bots SET handback_at=? WHERE id=?').run(now(), b.id);
  finishNavigationWatch(b.id);
  return c.json({ ok: true });
});
/** The person starts driving a Bot's screen: follow its browser to learn the sites seen (Memory setting). */
configApi.post('/bots/:id/control', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  startNavigationWatch(c.get('user').id, b.id);
  return c.json({ ok: true });
});

// ---------- library: files under /root/corbot/files/<botId> on the bot's computer ----------
// The Library itself (folders, placement, viewer, trash) lives in library.ts; this section keeps
// the per-Bot file browser used by a Bot's own Files tab.

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Parse `ls -la --time-style=+%s` output. */
export function parseLs(out: string): LibraryFile[] {
  const files: LibraryFile[] = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^([-dlcbps])\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    let name = m[4];
    if (m[1] === 'l') name = name.replace(/ -> .*$/, '');
    if (name === '.' || name === '..') continue;
    files.push({ name, size: Number(m[2]), modifiedAt: Number(m[3]) * 1000, isDir: m[1] === 'd' });
  }
  return files.sort((a, b) => Number(b.isDir) - Number(a.isDir) || b.modifiedAt - a.modifiedAt);
}

// ---------- library: every file of every Bot ----------

registerLibrary(configApi, (userId) => listBots(userId).filter((b) => !b.shared).map((b) => ({ id: b.id, name: b.name })));

configApi.get('/bots/:id/files', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const rel = safeRel(c.req.query('path'));
  if (rel === null) return c.json({ error: 'bad path' }, 400);
  try {
    const dir = `${LIB_ROOT}/${b.id}${rel ? `/${rel}` : ''}`;
    const r = await box.bash(`mkdir -p ${shq(`${LIB_ROOT}/${b.id}`)} && ls -la --time-style=+%s ${shq(dir)} 2>&1`, 30);
    if (r.exit_code !== 0) return c.json({ status: 'error', path: rel, files: [], error: (r.output ?? '').slice(0, 300) });
    return c.json({ status: 'ok', path: rel, files: parseLs(r.output ?? '') });
  } catch (e: any) {
    return c.json({ status: 'error', path: rel, files: [], error: String(e?.message ?? e).slice(0, 300) });
  }
});

/** What a person can do to a file or a folder of a Bot's own library: rename it, move it, delete it. */
configApi.post('/bots/:id/files/action', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ type?: string; path?: string; name?: string; to?: string }>().catch(() => ({} as any));
  const rel = safeRel(body.path);
  if (!rel) return c.json({ error: 'bad path' }, 400);
  if (body.type === 'rename') {
    const r = renameEntry(b.id, rel, String(body.name ?? ''));
    return r.ok ? c.json({ ok: true, path: r.path }) : c.json({ error: r.error }, r.error === 'not found' ? 404 : 400);
  }
  if (body.type === 'move') {
    const r = moveEntry(b.id, rel, String(body.to ?? ''));
    return r.ok ? c.json({ ok: true, path: r.path }) : c.json({ error: r.error }, r.error === 'not found' ? 404 : 400);
  }
  if (body.type === 'delete') {
    const r = deleteEntry(b.id, rel);
    if (!r.ok) return c.json({ error: r.error }, r.error === 'not found' ? 404 : 500);
    // The folder a file was placed in remembers it by path: that memory goes with the file.
    db.prepare('DELETE FROM library_placements WHERE user_id=? AND file_key=?').run(user.id, fileKey(b.id, rel));
    return c.json({ ok: true, trashKey: r.trashKey });
  }
  return c.json({ error: 'unknown action' }, 400);
});

/** The projects this Bot takes part in, with their tasks and who does each one. */
configApi.get('/bots/:id/projects', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ projects: listProjects(c.get('user').id, b.id) });
});

/** A project stops: its open tasks are closed and nobody is handed anything else. */
configApi.post('/projects/:id/stop', (c) => (stopProject(c.get('user').id, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)));

/** The observer of a Bot: whether it watches, and with which model. */
configApi.get('/bots/:id/observer', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json(observerConfig(b.id));
});

configApi.post('/bots/:id/observer', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ enabled?: boolean; model?: string | null; lang?: string | null }>().catch(() => ({} as any));
  setObserverConfig(b.id, { enabled: body.enabled, model: body.model, lang: body.lang });
  return c.json(observerConfig(b.id));
});

/** The apps connected to the account, and whether this Bot may use each of them. */
configApi.get('/bots/:id/apps', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  if (!composioOn) return c.json({ apps: [] });
  const connected = await connectedToolkits(user.id).catch(() => new Set<string>());
  const all = await catalogFor(connected);
  const apps = all.filter((t) => connected.has(t.slug))
    .map((t) => ({ slug: t.slug, name: t.name, logo: t.logo ?? '', description: t.description ?? '', allowed: isAllowed(b.id, t.slug) }));
  return c.json({ apps });
});

/** Take an app away from this Bot, give it back, or disconnect it for the whole account. */
configApi.post('/bots/:id/apps/:slug', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const slug = c.req.param('slug');
  const body = await c.req.json<{ allowed?: boolean; disconnect?: boolean }>().catch(() => ({} as any));
  if (body.disconnect) {
    await disconnect(user.id, slug);
    hub.emit(user.id, { type: 'connections' });
    return c.json({ ok: true, disconnected: true });
  }
  // The first rule closes the app to every Bot that is not named in a rule: name them all first.
  if (!accessRules(user.id, slug).length) for (const other of listBots(user.id)) if (other.kind !== 'room') setAccess(user.id, slug, other.id, true);
  setAccess(user.id, slug, b.id, !!body.allowed);
  return c.json({ ok: true, allowed: !!body.allowed });
});

/** Everything a Bot is and has, as one file the person can keep. */
configApi.get('/bots/:id/export', (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try {
    const { filename, data } = exportBot(user.id, b.id);
    return new Response(data, {
      headers: {
        'content-type': 'application/zip',
        'content-length': String(data.length),
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e: any) {
    return c.json({ error: e?.message ?? 'The backup could not be made.' }, 500);
  }
});

/** A new Bot made from a backup file. */
configApi.post('/backups/import', async (c) => {
  const user = c.get('user');
  const buf = Buffer.from(await c.req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (!buf.length) return c.json({ error: 'No file was sent.' }, 400);
  try {
    const { id } = importBot(user.id, buf);
    return c.json({ ok: true, bot: getBot(id) });
  } catch (e: any) {
    return c.json({ error: e?.message ?? 'The backup could not be restored.' }, e instanceof UserError ? 409 : 400);
  }
});

/** Empty a Bot's library: its files, its folders and its trash. Nothing else of the Bot is touched. */
configApi.post('/bots/:id/library/reset', (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try { return c.json({ ok: true, ...resetLibrary(user.id, b.id) }); }
  catch (e: any) { return c.json({ error: e?.message ?? 'The library could not be emptied.' }, e instanceof UserError ? 409 : 500); }
});

/** Give another Bot what this one knows: its skills, its memories, or both. Nothing is ever replaced. */
configApi.post('/bots/:id/transfer', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ toBotId?: string; skills?: boolean; memories?: boolean }>().catch(() => ({} as any));
  const to = ownBot(user.id, String(body.toBotId ?? ''));
  if (!to) return c.json({ error: 'Choose a Bot to transfer to.' }, 400);
  if (!body.skills && !body.memories) return c.json({ error: 'Choose skills, memories, or both.' }, 400);
  try { return c.json({ ok: true, ...transferKnowledge(user.id, b.id, to.id, { skills: !!body.skills, memories: !!body.memories }) }); }
  catch (e: any) { return c.json({ error: e?.message ?? 'The transfer could not be done.' }, e instanceof UserError ? 409 : 500); }
});

configApi.post('/bots/:id/files/download', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const { path } = await c.req.json<{ path: string }>().catch(() => ({ path: '' }));
  const rel = safeRel(path);
  if (!rel) return c.json({ error: 'bad path' }, 400);
  // The file is on this machine's disk: serve it directly.
  return c.json({ url: `/api/bots/${b.id}/files/raw?path=${encodeURIComponent(rel)}` });
});

configApi.get('/bots/:id/files/raw', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const rel = safeRel(c.req.query('path'));
  if (!rel) return c.json({ error: 'bad path' }, 400);
  const root = `${LIB_ROOT}/${b.id}`;
  let file: string;
  try {
    // Follow links before checking, so a link inside the library cannot point outside it.
    file = fs.realpathSync(`${root}/${rel}`);
    if (!file.startsWith(fs.realpathSync(root) + '/') || !fs.statSync(file).isFile()) throw new Error('outside');
  } catch {
    return c.json({ error: 'not found' }, 404);
  }
  const name = rel.split('/').pop()!;
  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(fs.statSync(file).size),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'x-content-type-options': 'nosniff',
    },
  });
});

// ---------- computer: screens, reset, hibernation ----------

configApi.get('/computer/details', (c) => {
  const userId = c.get('user').id;
  const leases = db.prepare('SELECT bot_id, screen_id, last_used_at FROM screens WHERE user_id=? ORDER BY last_used_at DESC').all(userId) as any[];
  return c.json({
    computer: computerState(userId),
    screens: leases.map((l) => ({ botId: l.bot_id, screenId: l.screen_id, lastUsedAt: l.last_used_at })),
    hibernation: { idleMinutes: idleConfig.idleMin, viewers: viewerCount(userId), dryRun: idleConfig.dryRun },
  });
});

/** Give a bot a clean screen: close what is open and bring its browser back to its home screen. Logins stay. */
configApi.post('/bots/:id/screen/reset', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try {
    await resetBotScreen(user.id, b.id);
    hub.emit(user.id, { type: 'computer', state: computerState(user.id) });
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
  }
});
