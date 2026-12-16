import { Composio } from '@composio/core';
import { OpenAIResponsesProvider } from '@composio/openai';
import { db } from './db.js';
import { env } from './env.js';
import type { Toolkit } from './types.js';

/** Connected apps need a Composio key. Without one the app runs with no apps and no Google sign-in. */
export const composioOn = !!env.composioKey;
const OFF = 'Connected apps are switched off: this server has no COMPOSIO_API_KEY.';

export const composio = composioOn ? new Composio({ apiKey: env.composioKey, provider: new OpenAIResponsesProvider() }) : (null as unknown as Composio<OpenAIResponsesProvider>);

const REST = 'https://backend.composio.dev/api/v3.1';
async function rest<T = any>(path: string): Promise<T> {
  const res = await fetch(`${REST}${path}`, { headers: { 'x-api-key': env.composioKey } });
  if (!res.ok) throw new Error(`Composio ${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

// ---------- catalog (user-independent, cached) ----------

type CatalogItem = Omit<Toolkit, 'connected'>;
let catalogCache: { at: number; items: CatalogItem[] } | null = null;

function toCatalogItem(t: any): CatalogItem {
  const schemes: string[] = Array.isArray(t.auth_schemes)
    ? t.auth_schemes.map((s: any) => String(s).toUpperCase())
    : (t.auth_config_details ?? []).map((a: any) => String(a.mode ?? '').toUpperCase());
  return {
    slug: t.slug,
    name: t.name,
    logo: t.meta?.logo,
    description: t.meta?.description,
    categories: (t.meta?.categories ?? []).map((c: any) => c.name ?? c.id),
    managedAuth: (t.composio_managed_auth_schemes ?? []).length > 0,
    noAuth: !!t.no_auth,
    apiKey: schemes.includes('API_KEY'),
    oauth: schemes.includes('OAUTH2'),
  };
}

export async function catalog(): Promise<CatalogItem[]> {
  if (!composioOn) return [];
  if (catalogCache && Date.now() - catalogCache.at < 3600_000) return catalogCache.items;
  const items: CatalogItem[] = [];
  let cursor: string | undefined;
  // The busiest 1500 are loaded once: everything else in Composio's catalogue is reachable by name
  // through searchCatalog and toolkitInfo below.
  for (let page = 0; page < 3; page++) {
    const r = await rest<any>(`/toolkits?sort_by=usage&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const t of r.items ?? []) items.push(toCatalogItem(t));
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  catalogCache = { at: Date.now(), items };
  return items;
}

/** Apps beyond the first 1500 of the catalogue: Composio itself looks for them by name. */
const searchCache = new Map<string, { at: number; items: CatalogItem[] }>();
export async function searchCatalog(query: string): Promise<CatalogItem[]> {
  if (!composioOn) return [];
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hit = searchCache.get(q);
  if (hit && Date.now() - hit.at < 3600_000) return hit.items;
  try {
    const r = await rest<any>(`/toolkits?search=${encodeURIComponent(q)}&limit=50`);
    const items = (r.items ?? []).map(toCatalogItem);
    searchCache.set(q, { at: Date.now(), items });
    return items;
  } catch { return []; }
}

const infoCache = new Map<string, { at: number; item: CatalogItem }>();
export async function toolkitInfo(slug: string): Promise<CatalogItem | undefined> {
  const known = (await catalog()).find((t) => t.slug === slug);
  if (known) return known;
  const hit = infoCache.get(slug);
  if (hit && Date.now() - hit.at < 3600_000) return hit.item;
  try {
    const item = toCatalogItem(await rest<any>(`/toolkits/${encodeURIComponent(slug)}`));
    if (!item.slug) return undefined;
    infoCache.set(slug, { at: Date.now(), item });
    return item;
  } catch { return undefined; }
}

/**
 * The catalogue plus any connected app the cached slice does not carry: the catalogue only keeps the
 * busiest 1500 toolkits, and a connected app beyond that (Vercel, Resend...) must still be listed and
 * be usable on its Bot's page.
 */
export async function catalogFor(connected: Set<string>): Promise<CatalogItem[]> {
  const all = await catalog();
  const missing = [...connected].filter((slug) => !all.some((t) => t.slug === slug));
  if (!missing.length) return all;
  const extra = (await Promise.all(missing.map((slug) => toolkitInfo(slug).catch(() => undefined)))).filter(
    (t): t is CatalogItem => !!t,
  );
  return [...extra, ...all];
}

// ---------- per-user connections ----------

export async function connectedToolkits(userId: string): Promise<Set<string>> {
  if (!composioOn) return new Set();
  const r = await composio.connectedAccounts.list({ userIds: [userId], statuses: ['ACTIVE'] } as any);
  const items: any[] = (r as any).items ?? [];
  return new Set(items.map((i) => i.toolkit?.slug ?? i.toolkitSlug).filter(Boolean));
}

export async function connectionsDetail(userId: string) {
  if (!composioOn) return [];
  const r = await composio.connectedAccounts.list({ userIds: [userId] } as any);
  return ((r as any).items ?? []).map((i: any) => ({ id: i.id, toolkit: i.toolkit?.slug ?? i.toolkitSlug, status: i.status }));
}

export async function disconnect(userId: string, toolkit: string) {
  for (const c of await connectionsDetail(userId)) {
    if (c.toolkit === toolkit) await composio.connectedAccounts.delete(c.id);
  }
  sessionCache.delete(userId);
}

// ---------- sessions (tool router) ----------

const sessionCache = new Map<string, any>();

export async function sessionFor(userId: string): Promise<any> {
  if (!composioOn) throw new Error(OFF);
  const cached = sessionCache.get(userId);
  if (cached) return cached;
  const row = db.prepare('SELECT session_id FROM composio_sessions WHERE user_id=?').get(userId) as any;
  let session: any;
  if (row) {
    try { session = await composio.use(row.session_id); } catch { session = null; }
  }
  if (!session) {
    session = await composio.create(userId, { manageConnections: false } as any);
    db.prepare('INSERT OR REPLACE INTO composio_sessions(user_id, session_id) VALUES (?,?)').run(userId, session.sessionId);
  }
  sessionCache.set(userId, session);
  return session;
}

/**
 * Connect a toolkit with an API key the person typed (Vercel, Resend...): use (or create once) the
 * project's own API_KEY auth config for it, then create the connected account with that key and wait
 * for it to become ACTIVE.
 */
export async function connectWithApiKey(userId: string, slug: string, key: string): Promise<void> {
  if (!composioOn) throw new Error(OFF);
  const list: any = await rest(`/auth_configs?toolkit_slug=${encodeURIComponent(slug)}&limit=100`);
  const existing = ((list.items ?? []) as any[]).find(
    (a) => String(a.auth_scheme ?? '').toUpperCase() === 'API_KEY' && String(a.status ?? '').toUpperCase() !== 'DISABLED',
  );
  let authConfigId: string | undefined = existing?.id;
  if (!authConfigId) {
    const created: any = await composio.authConfigs.create(slug, {
      type: 'use_custom_auth', name: `${slug}_api_key`, authScheme: 'API_KEY', credentials: {},
    } as any);
    authConfigId = created?.id ?? created?.nanoid ?? created?.authConfigId ?? created?.auth_config?.id;
  }
  if (!authConfigId) throw new Error('Composio did not give an API key auth config for this app.');
  const req: any = await composio.connectedAccounts.initiate(userId, authConfigId, {
    allowMultiple: true,
    config: { authScheme: 'API_KEY', toolkitSlug: slug, val: { api_key: key } } as any,
  } as any);
  const id = req?.id ? String(req.id) : undefined;
  // Composio answers ACTIVE at once for most keys; a refused key ends FAILED/EXPIRED: wait a moment for it.
  for (let i = 0; i < 15; i++) {
    try {
      const r: any = await composio.connectedAccounts.list({ userIds: [userId], authConfigIds: [authConfigId] } as any);
      const items: any[] = r.items ?? [];
      const mine = (id ? items.find((x) => x.id === id) : undefined) ?? items.find((x) => x.id === id) ?? items[items.length - 1];
      const st = String(mine?.status ?? req?.state?.status ?? '').toUpperCase();
      if (st === 'ACTIVE') { sessionCache.delete(userId); return; }
      if (st === 'FAILED' || st === 'EXPIRED' || st === 'INACTIVE' || st === 'REVOKED') {
        throw new Error(`This app refused the API key (${st.toLowerCase()}). Check it and try again.`);
      }
    } catch (e: any) {
      if (/refused the API key/.test(String(e?.message))) throw e;
      /* list hiccup: try again */
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  sessionCache.delete(userId);
}

/** Start a connect flow; returns the hosted Connect Link URL. */
export async function startConnect(userId: string, toolkit: string, callbackUrl: string): Promise<{ redirectUrl: string; connectedAccountId?: string }> {
  const session = await sessionFor(userId);
  const req = await session.authorize(toolkit, { callbackUrl });
  return { redirectUrl: req.redirectUrl, connectedAccountId: req.id };
}

/** OpenAI-Responses-format function tools for this user's Composio session (meta tools). */
export async function composioTools(userId: string): Promise<any[]> {
  if (!composioOn) return [];
  try {
    const session = await sessionFor(userId);
    const tools = await session.tools();
    return Array.isArray(tools) ? tools : [];
  } catch (e) {
    console.warn('[composio] tools unavailable', (e as Error).message);
    return [];
  }
}

export async function executeComposio(userId: string, name: string, args: Record<string, unknown>) {
  const session = await sessionFor(userId);
  const r = await session.execute(name, args);
  return r as { data?: unknown; error?: unknown; resultType?: string; logId?: string };
}

/** Which inner tool slugs a Composio meta-tool call would run (for approval checks). */
export function innerToolSlugs(name: string, args: any): string[] {
  if (name === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
    const list = args?.tools ?? args?.tool_calls ?? args?.actions ?? [];
    return (Array.isArray(list) ? list : []).map((t: any) => String(t.tool_slug ?? t.slug ?? t.name ?? t.tool ?? '')).filter(Boolean);
  }
  if (name.startsWith('COMPOSIO_')) return [];
  return [name];
}

const READ_RE = /_(GET|LIST|SEARCH|FETCH|FIND|READ|RETRIEVE|QUERY|LOOKUP|CHECK|DESCRIBE|VIEW|COUNT)(_|$)/;
export const isReadOnlySlug = (slug: string) => READ_RE.test(slug.toUpperCase());

// ---------- sign-in via Composio-managed Google (Gmail) connection ----------

export async function startGoogleLogin(provisionalUserId: string, callbackUrl: string) {
  if (!composioOn) throw new Error(OFF);
  const session = await composio.create(provisionalUserId, { manageConnections: false } as any);
  const req = await (session as any).authorize('gmail', { callbackUrl });
  return { redirectUrl: req.redirectUrl as string, connectedAccountId: req.id as string | undefined };
}

export async function googleProfile(connectedAccountId: string): Promise<{ email: string; name?: string }> {
  const r: any = await composio.tools.proxyExecute({
    endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
    method: 'GET',
    connectedAccountId,
  } as any);
  const data = r?.data ?? r;
  const email = data?.emailAddress ?? data?.email;
  if (!email) throw new Error(`Could not read Google profile: ${JSON.stringify(r).slice(0, 300)}`);
  return { email, name: undefined };
}

export async function deleteConnection(id: string) {
  if (!composioOn) return;
  try { await composio.connectedAccounts.delete(id); } catch { /* ignore */ }
}
