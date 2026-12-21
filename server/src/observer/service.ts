import { db } from '../db.js';
import { engineFor } from '../engine.js';
import { hub } from '../lib/hub.js';
import { subscribe, type ObserverEvent } from './bus.js';

/**
 * The observer: a second, tiny agent that watches what the main one does and tells the user, in one
 * concrete sentence, what is happening. It listens to the bus (the user's request, the Bot's
 * messages, captions, tool calls with what they work on), groups what it hears, asks the small
 * model it was given, and pushes the sentence to the app. It never answers the main agent, never
 * writes to its conversation and never blocks it.
 */

/** Wait for the agent to go quiet this long before asking the model... */
const DEBOUNCE_MS = 1800;
/** ...but never hold events longer than this while the Bot keeps working. */
const MAX_WAIT_MS = 5000;
const MAX_BATCH = 40;
const LANGUAGE_NAMES: Record<string, string> = { en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', de: 'German', pt: 'Portuguese' };

export interface ObserverConfig { enabled: boolean; model: string | null; lang: string | null }

export function observerConfig(botId: string): ObserverConfig {
  const r = db.prepare('SELECT observer_on, observer_model, observer_lang FROM bots WHERE id=?').get(botId) as any;
  return { enabled: !!r?.observer_on, model: r?.observer_model ?? null, lang: r?.observer_lang ?? null };
}

interface Pending { events: ObserverEvent[]; firstAt: number; timer?: NodeJS.Timeout }
const pending = new Map<string, Pending>();
const running = new Set<string>();

function clearPending(botId: string) {
  const p = pending.get(botId);
  if (p?.timer) clearTimeout(p.timer);
  pending.delete(botId);
}

export function setObserverConfig(botId: string, p: { enabled?: boolean; model?: string | null; lang?: string | null }) {
  if (p.enabled !== undefined) db.prepare('UPDATE bots SET observer_on=? WHERE id=?').run(p.enabled ? 1 : 0, botId);
  if (p.model !== undefined) db.prepare('UPDATE bots SET observer_model=? WHERE id=?').run(p.model || null, botId);
  if (p.lang !== undefined) db.prepare('UPDATE bots SET observer_lang=? WHERE id=?').run(p.lang || null, botId);
  if (p.enabled === false) clearPending(botId);
}

function push(botId: string, text: string, error = false) {
  const b = db.prepare('SELECT user_id FROM bots WHERE id=?').get(botId) as any;
  if (b) hub.emit(b.user_id, { type: 'observer', botId, text, at: Date.now(), error });
}

function schedule(botId: string, done: boolean) {
  const p = pending.get(botId);
  if (!p) return;
  if (p.timer) clearTimeout(p.timer);
  // After the end of a step or of the turn, speak at once; otherwise wait for a quiet moment, capped so a
  // Bot that keeps working is still explained while it works.
  const drift = Date.now() - p.firstAt;
  const wait = done ? 0 : Math.max(250, Math.min(DEBOUNCE_MS, MAX_WAIT_MS - drift));
  p.timer = setTimeout(() => { void flush(botId); }, wait);
  p.timer.unref?.();
}

function onEvent(ev: ObserverEvent) {
  const botId = ev.payload.botId;
  try {
    if (!observerConfig(botId).enabled) return;
    let p = pending.get(botId);
    if (!p) { p = { events: [], firstAt: Date.now() }; pending.set(botId, p); }
    p.events.push(ev);
    if (p.events.length > MAX_BATCH) p.events.splice(0, p.events.length - MAX_BATCH);
    // A new request starts a new explanation: what was pending for the previous one is stale.
    if (ev.type === 'USER_REQUEST' && p.events.length > 1) p.events = p.events.filter((e, i) => e.type === 'USER_REQUEST' ? i === p!.events.length - 1 : true);
    const done = ev.type === 'STEP_CHANGE' && !!ev.payload.done;
    schedule(botId, done);
  } catch { /* the observer never disturbs the agent */ }
}

/** One readable line per event, the way a person would tell the story. */
function describe(e: ObserverEvent): string | null {
  const cut = (s: string, n = 180) => s.replace(/\s+/g, ' ').trim().slice(0, n);
  switch (e.type) {
    case 'USER_REQUEST': {
      const t = cut(e.payload.text, 500);
      return t ? `The user asked: "${t}"` : null;
    }
    case 'MESSAGE': {
      const t = cut(e.payload.text, 300);
      return t ? `The Bot wrote: "${t}"` : null;
    }
    case 'TOOL_CALL': {
      const label = cut(e.payload.label || e.payload.name, 80);
      if (e.payload.phase === 'start') return e.payload.detail ? `Starts: ${label} — ${cut(e.payload.detail, 140)}` : `Starts: ${label}`;
      const extra = e.payload.summary ? ` (${cut(e.payload.summary, 140)})` : '';
      return `Finished: ${label}${extra}${e.payload.failed ? ' — failed' : ''}`;
    }
    case 'STEP_CHANGE': {
      const p = e.payload;
      if (p.done) return `End of this stretch of work.`;
      if (p.caption) return `Working on: ${cut(p.caption, 120)}${p.detail ? ` (${cut(p.detail, 100)})` : ''}`;
      if (p.detail) return `Now: ${cut(p.detail, 140)}`;
      return null; // bare "thinking": says nothing concrete
    }
  }
}

function cleanLines(events: ObserverEvent[]): string[] {
  const lines: string[] = [];
  for (const e of events) {
    const l = describe(e);
    if (!l || lines[lines.length - 1] === l) continue;
    lines.push(l);
  }
  return lines;
}

async function ask(engine: { url: string; key?: string }, cfg: ObserverConfig, botName: string, language: string, lines: string[]): Promise<string> {
  const body = (model?: string | null) => JSON.stringify({
    ...(model ? { model } : {}),
    instructions: `You are a quiet observer following a Bot assistant called "${botName}" while it works for its user. From the log, write ONE short, concrete sentence in ${language} telling the user what ${botName} is doing right now: the real action and what it is acting on (which site or page, which file, which search, what it is writing or building). Use plain everyday words. Never vague words like "thinking", "processing" or "working" when an action is given. Never invent an action that is not in the log. No bullet points, no quotes, under 25 words. Reply with the sentence only.`,
    input: `Log of what just happened, in order:\n${lines.map((l) => `- ${l}`).join('\n')}\n\nWhat is ${botName} doing right now? One sentence in ${language}.`,
    stream: false,
    store: false,
  });
  const headers = { 'content-type': 'application/json', ...(engine.key ? { authorization: `Bearer ${engine.key}` } : {}) };
  const call = async (model?: string | null) => fetch(`${engine.url}/v1/responses`, { method: 'POST', headers, body: body(model), signal: AbortSignal.timeout(20_000) });
  let res = await call(cfg.model);
  // A model name that this engine no longer knows: ask again with the engine's own default model.
  if (!res.ok && cfg.model && (res.status === 400 || res.status === 404)) res = await call(null);
  if (!res.ok) throw new Error(`the observer model answered ${res.status}`);
  const json = (await res.json()) as any;
  return String(json?.output_text ?? json?.output?.[0]?.content?.[0]?.text ?? '').replace(/^\s*["“]|["”]\s*$/g, '').replace(/\s+/g, ' ').trim();
}

async function flush(botId: string) {
  const p = pending.get(botId);
  if (!p) return;
  pending.delete(botId);
  if (!p.events.length) return;
  if (running.has(botId)) {
    // Another explanation is being written: keep these and try again in a moment.
    const cur = pending.get(botId);
    const merged = [...p.events, ...(cur?.events ?? [])].slice(-MAX_BATCH);
    const np: Pending = { events: merged, firstAt: cur?.firstAt ?? Date.now() };
    pending.set(botId, np);
    np.timer = setTimeout(() => { void flush(botId); }, 800);
    np.timer.unref?.();
    return;
  }
  const lines = cleanLines(p.events);
  // Nothing concrete (only "thinking" ticks): stay quiet instead of emitting a vague sentence.
  if (!lines.some((l) => !/^End of this stretch/.test(l))) return;
  running.add(botId);
  try {
    const cfg = observerConfig(botId);
    if (!cfg.enabled) return;
    const row = db.prepare('SELECT name FROM bots WHERE id=?').get(botId) as any;
    const engine = await engineFor(botId);
    const language = LANGUAGE_NAMES[cfg.lang ?? ''] ?? 'English';
    const text = await ask(engine, cfg, String(row?.name ?? 'the Bot'), language, lines);
    if (text) push(botId, text);
  } catch (e: any) {
    push(botId, `Observer unavailable: ${String(e?.message ?? e).slice(0, 120)}`, true);
  } finally {
    running.delete(botId);
    // Events that arrived meanwhile get their own turn now.
    if (pending.get(botId) && !pending.get(botId)!.timer) schedule(botId, false);
  }
}

subscribe(onEvent);
