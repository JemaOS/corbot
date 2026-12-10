/**
 * The skill stores that already exist for agents: public repositories whose folders each hold a
 * SKILL.md. What they hold is read once an hour and read in the background at start-up, so the list
 * is there when it is asked for. Nothing is copied here: a skill is imported when it is chosen.
 */

export interface StoreSkill { name: string; description: string; folder: string; raw: string }
export interface Store { id: string; name: string; url: string; total: number; error: string | null; skills: StoreSkill[] }

const SOURCES = [
  { id: 'superpowers', name: 'Superpowers', repo: 'obra/superpowers', branch: 'main', path: 'skills', url: 'https://github.com/obra/superpowers' },
  { id: 'anthropic', name: 'Anthropic', repo: 'anthropics/skills', branch: 'main', path: 'skills', url: 'https://github.com/anthropics/skills' },
  { id: 'hermes', name: 'Hermes (optional skills)', repo: 'NousResearch/hermes-agent', branch: 'main', path: 'optional-skills', url: 'https://github.com/NousResearch/hermes-agent/tree/main/optional-skills' },
];

/** At most this many skills are read per store, so one huge repository cannot hold the rest back. */
const MAX_PER_STORE = 220;
const TTL = 60 * 60_000;
const WORKERS = 10;

let cache: { at: number; stores: Store[] } | null = null;
let loading: Promise<Store[]> | null = null;

const field = (meta: string, k: string) => (new RegExp(`^${k}:[ \\t]*(.+)$`, 'im').exec(meta)?.[1] ?? '').trim().replace(/^["']|["']$/g, '');

async function readSource(src: (typeof SOURCES)[number]): Promise<Store> {
  const base = { id: src.id, name: src.name, url: src.url };
  try {
    const res = await fetch(`https://api.github.com/repos/${src.repo}/git/trees/${src.branch}?recursive=1`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(25_000) });
    const tree = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(tree?.tree)) return { ...base, skills: [], total: 0, error: tree?.message ?? `The store answered ${res.status}.` };
    const files = (tree.tree as any[]).filter((x) => x?.type === 'blob' && typeof x.path === 'string' && /\/skill\.md$/i.test(x.path) && x.path.startsWith(`${src.path}/`));
    const queue = files.slice(0, MAX_PER_STORE);
    const skills: StoreSkill[] = [];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const raw = `https://raw.githubusercontent.com/${src.repo}/${src.branch}/${f.path}`;
        try {
          const text = (await (await fetch(raw, { signal: AbortSignal.timeout(15_000) })).text()).slice(0, 40_000);
          const meta = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.trim())?.[1] ?? '';
          const folder = String(f.path).replace(/\/SKILL\.md$/i, '').split('/').pop() ?? String(f.path);
          skills.push({ name: (field(meta, 'name') || folder).slice(0, 80), description: field(meta, 'description').slice(0, 200), folder, raw });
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

/** Read the stores once, in the background, so the first visit finds them ready. */
export function warmStores() { void readStores().catch(() => undefined); }
