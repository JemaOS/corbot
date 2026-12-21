/**
 * The skill stores that already exist for agents: public repositories whose folders each hold a
 * SKILL.md. What they hold is read once an hour and read in the background at start-up, so the list
 * is there when it is asked for. Nothing is copied here: a skill is imported when it is chosen.
 */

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
];

interface Source { id: string; name: string; repo: string; branch: string; path: string; url: string; skip?: RegExp }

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

async function readSource(src: (typeof SOURCES)[number]): Promise<Store> {
  const base = { id: src.id, name: src.name, url: src.url };
  try {
    const res = await fetch(`https://api.github.com/repos/${src.repo}/git/trees/${src.branch}?recursive=1`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(25_000) });
    const tree = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(tree?.tree)) return { ...base, skills: [], total: 0, error: tree?.message ?? `The store answered ${res.status}.` };
    const files = (tree.tree as any[]).filter((x) => x?.type === 'blob' && typeof x.path === 'string' && /\/skill\.md$/i.test(x.path) && x.path.startsWith(`${src.path}/`) && !(src.skip && src.skip.test(x.path)));
    const queue = files.slice(0, MAX_PER_STORE);
    const skills: StoreSkill[] = [];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const raw = `https://raw.githubusercontent.com/${src.repo}/${src.branch}/${f.path}`;
        try {
          const text = (await (await fetch(raw, { signal: AbortSignal.timeout(15_000) })).text()).slice(0, 40_000);
          const meta = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.trim())?.[1] ?? '';
          const folder = String(f.path).replace(/\/SKILL\.md$/i, '').split('/').pop() ?? String(f.path);
          const keep = BEST_OF.some((b) => b.store === src.id && b.folder === folder);
          skills.push({ name: (field(meta, 'name') || folder).slice(0, 80), description: field(meta, 'description').slice(0, 200), folder, raw, ...(keep ? { body: text.slice(0, 60_000) } : {}) });
        } catch { /* one unreadable file must not hide the rest of the store */ }
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return { ...base, skills, total: files.length, error: null };
  } catch (e: any) {
    return { ...base, skills: [], total: 0, error: `The store could not be read: ${e?.message ?? e}` };
  }
}

/** What the stores hold, read once an hour. */
export function readStores(): Promise<Store[]> {
  if (cache && Date.now() - cache.at < TTL) return Promise.resolve(cache.stores);
  if (!loading) {
    loading = Promise.all(SOURCES.map(readSource)).then((stores) => { cache = { at: Date.now(), stores }; loading = null; return stores; });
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
