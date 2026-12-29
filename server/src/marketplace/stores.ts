/**
 * The skill stores that already exist for agents: public repositories whose folders each hold a
 * SKILL.md. What they hold is read once an hour and read in the background at start-up, so the list
 * is there when it is asked for. Nothing is copied here: a skill is imported when it is chosen.
 */

import fs from 'node:fs';
import path from 'node:path';
import { env } from '../env.js';

export interface StoreSkill { name: string; description: string; folder: string; raw: string; body?: string }
export interface Store { id: string; name: string; url: string; total: number; error: string | null; skills: StoreSkill[] }

/**
 * The skills the app installs by itself, the first time a library is opened: the best-known ones of
 * each store. The rest of a store stays one click away.
 */
const BEST_OF: { store: string; folder: string }[] = [
  ...['brainstorming', 'diagnosing-superpowers', 'dispatching-parallel-agents', 'executing-plans', 'finishing-a-development-branch', 'receiving-code-review', 'requesting-code-review', 'subagent-driven-development', 'systematic-debugging', 'test-driven-development', 'using-git-worktrees', 'using-superpowers', 'verification-before-completion', 'writing-plans', 'writing-skills'].map((folder) => ({ store: 'superpowers', folder })),
  ...['academy-guide', 'algorithmic-art', 'brand-guidelines', 'canvas-design', 'claude-api', 'discernment-nudge', 'doc-coauthoring', 'docx', 'frontend-design', 'internal-comms', 'mcp-builder', 'pdf', 'pptx', 'skill-creator', 'slack-gif-creator', 'theme-factory', 'web-artifacts-builder', 'webapp-testing', 'xlsx'].map((folder) => ({ store: 'anthropic', folder })),
  ...['rea-analysis-optimization', 'rea-artifact-format', 'rea-bug-fix', 'rea-changelog-update', 'rea-ci-tests-audit', 'rea-tool-design', 'reverse-engineer-anything'].map((folder) => ({ store: 'rea', folder })),
  ...['code-wiki', 'docker-management', 'ast-grep', 'python-debugpy', 'node-inspect-debugger', 'rest-graphql-debug', 'jupyter-notebook', 'live-dashboard', 'decision-questionnaire', 'one-three-one-rule', 'simple-english', 'research-paper-writing', 'social-media-content-calendar', 'qmd', 'rss-feeds', 'blogwatcher', 'publish-site', 'sketch', 'pr-lens', 'system-atlas', 'concept-diagrams', 'impeccable', 'setup-wizard-generator', 'memento-flashcards', 'gif-search', 'meme-generation', 'ascii-art', 'stocks', '3-statement-model', 'parallel-cli', 'scrapling', 'creative-ideation'].map((folder) => ({ store: 'hermes', folder })),
  // Planning, engineering, security, writing, research, design, marketing, science and ECC's curated set.
  ...['grill-me', 'grilling', 'handoff', 'to-spec', 'to-tickets', 'tdd', 'diagnosing-bugs', 'code-review', 'domain-modeling', 'improve-codebase-architecture'].map((folder) => ({ store: 'mattpocock', folder })),
  ...['idea-refine', 'interview-me', 'planning-and-task-breakdown', 'incremental-implementation', 'code-simplification', 'debugging-and-error-recovery', 'security-and-hardening', 'accessibility-engineering', 'performance-optimization', 'browser-testing-with-devtools', 'documentation-and-adrs', 'observability-and-instrumentation'].map((folder) => ({ store: 'addyosmani', folder })),
  ...['ponytail', 'ponytail-review', 'ponytail-audit'].map((folder) => ({ store: 'ponytail', folder })),
  { store: 'cloudflare', folder: 'security-audit' },
  { store: 'humanizer', folder: 'humanizer' },
  { store: 'last30days', folder: 'last30days' },
  ...['ui-ux-pro-max', 'design-system', 'ui-styling', 'brand'].map((folder) => ({ store: 'uiux', folder })),
  ...['taste-skill', 'taste-copywriting'].map((folder) => ({ store: 'taste', folder })),
  ...['cro', 'copywriting', 'copy-editing', 'seo-audit', 'pricing', 'emails', 'customer-research', 'marketing-psychology', 'launch'].map((folder) => ({ store: 'marketing', folder })),
  ...['statistical-analysis', 'exploratory-data-analysis', 'scientific-writing', 'literature-review', 'scientific-visualization', 'experimental-design'].map((folder) => ({ store: 'scientific', folder })),
  ...['coding-standards', 'api-design', 'backend-patterns', 'frontend-patterns', 'security-review', 'tdd-workflow', 'e2e-testing', 'verification-loop', 'deep-research', 'documentation-lookup', 'mcp-server-patterns'].map((folder) => ({ store: 'ecc', folder })),
  // Design systems from Awesome DESIGN.md, ready to pick in the library.
  ...['vercel', 'linear.app', 'stripe', 'notion', 'anthropic', 'openai'].map((folder) => ({ store: 'designmd', folder })),
];

interface Source { id: string; name: string; repo: string; branch: string; path: string; url: string; file?: string; skip?: RegExp }

const SOURCES: Source[] = [
  { id: 'superpowers', name: 'Superpowers', repo: 'obra/superpowers', branch: 'main', path: 'skills', url: 'https://github.com/obra/superpowers' },
  { id: 'anthropic', name: 'Anthropic', repo: 'anthropics/skills', branch: 'main', path: 'skills', url: 'https://github.com/anthropics/skills' },
  { id: 'hermes', name: 'Hermes (optional skills)', repo: 'NousResearch/hermes-agent', branch: 'main', path: 'optional-skills', url: 'https://github.com/NousResearch/hermes-agent/tree/main/optional-skills' },
  { id: 'rea', name: 'REA', repo: 'morluto/rea', branch: 'main', path: '.agents/skills', url: 'https://github.com/morluto/rea' },
  { id: 'mattpocock', name: 'Matt Pocock', repo: 'mattpocock/skills', branch: 'main', path: 'skills', url: 'https://github.com/mattpocock/skills' },
  { id: 'addyosmani', name: 'Addy Osmani', repo: 'addyosmani/agent-skills', branch: 'main', path: 'skills', url: 'https://github.com/addyosmani/agent-skills' },
  { id: 'ponytail', name: 'Ponytail', repo: 'DietrichGebert/ponytail', branch: 'main', path: 'skills', url: 'https://github.com/DietrichGebert/ponytail' },
  { id: 'cloudflare', name: 'Cloudflare Security', repo: 'cloudflare/security-audit-skill', branch: 'main', path: 'skills', url: 'https://github.com/cloudflare/security-audit-skill' },
  { id: 'humanizer', name: 'Humanizer', repo: 'blader/humanizer', branch: 'main', path: 'skills', url: 'https://github.com/blader/humanizer' },
  { id: 'last30days', name: 'Last 30 Days', repo: 'mvanhorn/last30days-skill', branch: 'main', path: 'skills', url: 'https://github.com/mvanhorn/last30days-skill' },
  { id: 'uiux', name: 'UI UX Pro Max', repo: 'nextlevelbuilder/ui-ux-pro-max-skill', branch: 'main', path: '.claude/skills', url: 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill' },
  { id: 'taste', name: 'Taste', repo: 'Leonxlnx/taste-skill', branch: 'main', path: 'skills', skip: /\/subskills\//, url: 'https://github.com/Leonxlnx/taste-skill' },
  { id: 'marketing', name: 'Marketing Skills', repo: 'coreyhaines31/marketingskills', branch: 'main', path: 'skills', url: 'https://github.com/coreyhaines31/marketingskills' },
  { id: 'scientific', name: 'Scientific Skills', repo: 'K-Dense-AI/scientific-agent-skills', branch: 'main', path: 'skills', url: 'https://github.com/K-Dense-AI/scientific-agent-skills' },
  { id: 'ecc', name: 'ECC', repo: 'affaan-m/ECC', branch: 'main', path: '.agents/skills', url: 'https://github.com/affaan-m/ECC' },
  { id: 'designmd', name: 'Awesome DESIGN.md', repo: 'VoltAgent/awesome-design-md', branch: 'main', path: 'design-md', file: 'DESIGN.md', url: 'https://github.com/VoltAgent/awesome-design-md' },
];

/** At most this many skills are read per store, so one huge repository cannot hold the rest back. */
const MAX_PER_STORE = 220;
const TTL = 60 * 60_000;
const WORKERS = 10;

let cache: { at: number; stores: Store[] } | null = null;
let loading: Promise<Store[]> | null = null;

/** One YAML frontmatter field, including folded descriptions (`description: >` followed by indented lines). */
function field(meta: string, k: string): string {
  const lines = meta.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^${k}:[ \\t]*`, 'i').test(l));
  if (start < 0) return '';
  let value = lines[start].replace(new RegExp(`^${k}:[ \\t]*`, 'i'), '').trim();
  if (/^[>|][+-]?$/.test(value)) {
    const parts: string[] = [];
    for (let i = start + 1; i < lines.length && /^[ \t]+\S/.test(lines[i]); i++) parts.push(lines[i].trim());
    value = parts.join(' ');
  }
  return value.replace(/^["']|["']$/g, '').trim();
}

/**
 * The SKILL.md paths under a store directory, read from GitHub's own web pages (each folder page
 * embeds its entries as JSON, "name"/"path"/"contentType") and the raw file host: no GitHub API
 * call, so no hourly rate limit. A folder is checked for SKILL.md first (a cheap raw HEAD); only a
 * folder without one is opened to find its subfolders (a category of skills). Paces requests so
 * GitHub's web pages never throttle us.
 */
async function discover(src: (typeof SOURCES)[number]): Promise<string[]> {
  const base = `${src.path}/`;
  const file = src.file ?? 'SKILL.md';
  const fileRe = new RegExp(`/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  const found = new Set<string>();
  const seen = new Set<string>();
  const rawUrl = (p: string) => `https://raw.githubusercontent.com/${src.repo}/${src.branch}/${p}`;
  let lastPage = 0;
  const paced = async () => {
    const wait = 120 - (Date.now() - lastPage);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastPage = Date.now();
  };
  const page = async (dir: string): Promise<string | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await paced();
        const r = await fetch(`https://github.com/${src.repo}/tree/${src.branch}/${dir}`, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
        if (r.status === 429 || r.status === 403) { await new Promise((res) => setTimeout(res, 1500 * (attempt + 1))); continue; }
        if (!r.ok) return null;
        const html = await r.text();
        // A throttle page ("Whoa there!") carries none of the markers: try once more before giving up.
        if (!html.includes('contentType') && !html.includes(`/${src.repo}/blob/`)) { await new Promise((res) => setTimeout(res, 1500)); continue; }
        return html;
      } catch { await new Promise((res) => setTimeout(res, 800)); }
    }
    return null;
  };
  const hasSkillFile = async (dir: string): Promise<boolean> => {
    try {
      const r = await fetch(rawUrl(`${dir}/${file}`), { method: 'HEAD', signal: AbortSignal.timeout(8_000) });
      return r.ok;
    } catch { return false; }
  };
  const entriesIn = (html: string, dir: string): { path: string; kind: 'tree' | 'blob' }[] => {
    const out: { path: string; kind: 'tree' | 'blob' }[] = [];
    for (const m of html.matchAll(/"name":"[^"]*","path":"([^"]+)","contentType":"(directory|file|symlink)"/g)) {
      if (!m[1].startsWith(base)) continue;
      out.push({ path: m[1], kind: m[2] === 'directory' ? 'tree' : 'blob' });
    }
    if (out.length === 0) {
      const esc = src.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const m of html.matchAll(new RegExp(`href="/${esc}/(tree|blob)/${src.branch}/([^"?#]+)"`, 'g'))) {
        const p = decodeURIComponent(m[2]);
        if (p.startsWith(`${base}`)) out.push({ path: p, kind: m[1] as 'tree' | 'blob' });
      }
    }
    return out.filter((e) => e.path !== dir);
  };
  const queue: { dir: string; depth: number }[] = [{ dir: src.path, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    if (seen.has(dir)) continue;
    seen.add(dir);
    const html = await page(dir);
    if (!html) continue;
    if (html.includes(`${dir}/${file}`) || (depth === 0 && html.includes(`${base}${file}`))) found.add(`${dir}/${file}`);
    const entries = entriesIn(html, dir);
    for (const e of entries) if (e.kind === 'blob' && fileRe.test(e.path)) found.add(e.path);
    if (depth >= 3) continue;
    const kids = entries.filter((e) => e.kind === 'tree').map((e) => e.path);
    // Probe the folders in small parallel batches (raw host, no GitHub web pages involved).
    for (let i = 0; i < kids.length; i += 8) {
      const batch = kids.slice(i, i + 8).filter((k) => !seen.has(k));
      const flags = await Promise.all(batch.map((k) => hasSkillFile(k)));
      batch.forEach((k, j) => { if (flags[j]) found.add(`${k}/${file}`); else queue.push({ dir: k, depth: depth + 1 }); });
    }
  }
  return [...found].filter((f) => fileRe.test(f) && !(src.skip && src.skip.test(f)));
}

/** One skill's SKILL.md, read from the raw host with a retry. */
async function readSkill(src: (typeof SOURCES)[number], file: string): Promise<string | null> {
  const raw = `https://raw.githubusercontent.com/${src.repo}/${src.branch}/${file}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(raw, { signal: AbortSignal.timeout(15_000) });
      if (r.ok) return (await r.text()).slice(0, 60_000);
      if (r.status === 429 || r.status >= 500) await new Promise((res) => setTimeout(res, 1200));
      else return null;
    } catch { await new Promise((res) => setTimeout(res, 800)); }
  }
  return null;
}

async function readSource(src: (typeof SOURCES)[number]): Promise<Store> {
  const base = { id: src.id, name: src.name, url: src.url };
  try {
    const files = await discover(src);
    if (files.length === 0) return { ...base, skills: [], total: 0, error: 'The store could not be listed right now.' };
    const queue = files.slice(0, MAX_PER_STORE);
    const skills: StoreSkill[] = [];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const text = await readSkill(src, f);
        if (!text) continue;
        const raw = `https://raw.githubusercontent.com/${src.repo}/${src.branch}/${f}`;
        const meta = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.trim())?.[1] ?? '';
        const file = src.file ?? 'SKILL.md';
        const folder = String(f).replace(new RegExp(`/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '').split('/').pop() ?? String(f);
        const keep = BEST_OF.some((b) => b.store === src.id && b.folder === folder);
        skills.push({ name: (field(meta, 'name') || folder).slice(0, 80), description: field(meta, 'description').slice(0, 200), folder, raw, ...(keep ? { body: text.slice(0, 60_000) } : {}) });
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return { ...base, skills, total: files.length, error: null };
  } catch (e: any) {
    return { ...base, skills: [], total: 0, error: `The store could not be read: ${e?.message ?? e}` };
  }
}

// ---------- cache: kept in memory for an hour and on disk so a slow read never empties the page ----------

const CACHE_FILE = path.join(path.dirname(env.enginesDir), 'skill-stores.json');

function readDiskCache(): { at: number; stores: Store[] } | null {
  try {
    const j = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (j && Array.isArray(j.stores)) return j;
  } catch { /* first run */ }
  return null;
}
function writeDiskCache(v: { at: number; stores: Store[] }) {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(v));
  } catch { /* read-only place: memory cache still works */ }
}

/** What the stores hold, read once an hour; a store that failed keeps its previous list. */
export function readStores(): Promise<Store[]> {
  if (cache && Date.now() - cache.at < TTL) return Promise.resolve(cache.stores);
  if (!loading) {
    const previous = cache ?? readDiskCache();
    loading = Promise.all(SOURCES.map(async (src) => {
      const s = await readSource(src);
      if (s.skills.length === 0) {
        const old = previous?.stores.find((x) => x.id === src.id);
        if (old?.skills.length) return { ...old, url: src.url, error: null };
      }
      return s;
    })).then((stores) => {
      cache = { at: Date.now(), stores };
      writeDiskCache(cache);
      loading = null;
      return stores;
    }).catch((e) => { loading = null; throw e; });
  }
  return loading;
}

/** The best-known skills of the stores, with their text: what the app installs by itself. */
export async function bestOf(): Promise<{ name: string; description: string; body: string }[]> {
  const stores = await readStores();
  const out: { name: string; description: string; body: string }[] = [];
  for (const b of BEST_OF) {
    const skill = stores.find((s) => s.id === b.store)?.skills.find((k) => k.folder === b.folder);
    if (skill?.body) out.push({ name: skill.name, description: skill.description, body: skill.body });
  }
  return out;
}

/** Read the stores once, in the background, so the first visit finds them ready. */
export function warmStores() { void readStores().catch(() => undefined); }
