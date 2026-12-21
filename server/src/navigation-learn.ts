import { cdpUrlFor, screenFor } from './computer.js';
import { appendMemory, enforceMemoryCap, listMemories } from './engine-memory.js';
import { accountMemory } from './memory-settings.js';

/**
 * "Learn from my browsing": while the person has taken control of a Bot's screen, follow the pages
 * open in that Bot's browser and the labels of their buttons, then write one memory entry so the
 * Bot knows how the site works next time. Only the site address (origin and path, never the query
 * or the fragment), the page title and button labels are kept: text typed in fields is never read.
 */

interface Visit { key: string; title: string; buttons: string[] }
interface Watch { userId: string; botId: string; startedAt: number; timer: NodeJS.Timeout; busy: boolean; visits: Map<string, Visit> }

const watches = new Map<string, Watch>();
const POLL_MS = 2500;
const MAX_SESSION_MS = 30 * 60_000;
const MAX_SITES = 40;
const MAX_BUTTONS = 12;

const BUTTONS_EXPR = `(() => {
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 36);
  const seen = new Set(); const out = [];
  const nodes = document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], summary, [aria-label]');
  for (const el of nodes) {
    if (out.length >= ${MAX_BUTTONS}) break;
    const label = clean(el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('name') || '');
    if (!label || seen.has(label)) continue;
    seen.add(label); out.push(label);
  }
  return out;
})()`;

/** A URL path fit to remember: long id-like segments are replaced, and no query or fragment is kept. */
function safeSite(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const parts = u.pathname.split('/').map((seg) => {
    if (seg.length >= 24 && /[a-z]/i.test(seg) && /[0-9]/.test(seg)) return ':id';
    return seg.slice(0, 60);
  });
  return (u.origin + parts.join('/')).slice(0, 240);
}

function tabButtons(wsUrl: string): Promise<string[]> {
  return new Promise((resolve) => {
    let done = false;
    let ws: WebSocket | null = null;
    const finish = (out: string[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* already closed */ }
      resolve(out);
    };
    const timer = setTimeout(() => finish([]), 1800);
    timer.unref?.();
    try { ws = new WebSocket(wsUrl); } catch { finish([]); return; }
    ws.onopen = () => {
      try { ws!.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: BUTTONS_EXPR, returnByValue: true } })); }
      catch { finish([]); }
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.id !== 1) return;
        const v = m.result?.result?.value;
        finish(Array.isArray(v) ? v.map((x: unknown) => String(x).slice(0, 36)).filter(Boolean).slice(0, MAX_BUTTONS) : []);
      } catch { /* ignore non-JSON frames */ }
    };
    ws.onerror = () => finish([]);
    ws.onclose = () => finish([]);
  });
}

async function poll(w: Watch) {
  if (w.busy || !watches.has(w.botId)) return;
  w.busy = true;
  try {
    if (!accountMemory(w.userId).learnNavigation) { stopNavigationWatch(w.botId, false); return; }
    if (Date.now() - w.startedAt > MAX_SESSION_MS) { finishNavigationWatch(w.botId); return; }
    const screen = await screenFor(w.userId, w.botId);
    const cdp = cdpUrlFor(w.botId, screen.screenId);
    const res = await fetch(`${cdp}/json/list`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return;
    const tabs = await res.json() as any[];
    for (const tab of Array.isArray(tabs) ? tabs : []) {
      if (w.visits.size >= MAX_SITES) break;
      if (!tab || tab.type !== 'page' || typeof tab.url !== 'string') continue;
      const key = safeSite(tab.url);
      if (!key || w.visits.has(key)) continue;
      const buttons = typeof tab.webSocketDebuggerUrl === 'string' ? await tabButtons(tab.webSocketDebuggerUrl) : [];
      w.visits.set(key, { key, title: String(tab.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80), buttons });
    }
  } catch { /* the screen or its browser is not ready yet */ }
  finally { w.busy = false; }
}

// keep the wording one place
const labelOf = (v: Visit) => `${v.key}${v.title ? ` ("${v.title}")` : ''}${v.buttons.length ? ` — buttons: ${v.buttons.join(', ')}` : ''}`;

async function saveVisits(w: Watch) {
  if (!w.visits.size || !accountMemory(w.userId).learnNavigation) return;
  // Do not repeat a site a previous session already taught.
  const known = listMemories(w.botId).filter((m) => m.source === 'learned').map((m) => m.text).join('\n');
  const fresh = [...w.visits.values()].filter((v) => !known.includes(v.key)).slice(0, 10);
  if (!fresh.length) return;
  const text = `Websites used when the user drives my browser: ${fresh.map(labelOf).join('; ')}.`.slice(0, 1600);
  appendMemory(w.botId, text, 'm');
  enforceMemoryCap(w.botId, accountMemory(w.userId).maxMemories);
}

export function startNavigationWatch(userId: string, botId: string) {
  stopNavigationWatch(botId, false);
  if (!accountMemory(userId).learnNavigation) return;
  const w: Watch = {
    userId, botId, startedAt: Date.now(), visits: new Map(), busy: false,
    timer: setInterval(() => void poll(w), POLL_MS),
  };
  w.timer.unref?.();
  watches.set(botId, w);
  void poll(w);
}

/** The person handed the screen back: save what was learned (when the setting is still on) and stop. */
export function finishNavigationWatch(botId: string) {
  const w = watches.get(botId);
  if (!w) return;
  clearInterval(w.timer);
  watches.delete(botId);
  void saveVisits(w).catch(() => undefined);
}

/** Stop following one Bot's screen; with `save` false, what was seen is dropped (setting turned off). */
export function stopNavigationWatch(botId: string, save = true) {
  const w = watches.get(botId);
  if (!w) return;
  clearInterval(w.timer);
  watches.delete(botId);
  if (save) void saveVisits(w).catch(() => undefined);
}
