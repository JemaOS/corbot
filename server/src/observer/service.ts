import { db } from '../db.js';
import { engineFor } from '../engine.js';
import { hub } from '../lib/hub.js';
import { subscribe, type ObserverEvent } from './bus.js';

/**
 * The observer: a second, tiny agent that watches what the main one does and says it in one sentence.
 *
 * It is isolated on purpose. It listens to the bus, groups what it hears (a pause of two seconds, or
 * the end of a step), asks the small model it was given, and pushes the sentence to the app. It never
 * answers the main agent, never writes to its conversation and never blocks it: every failure ends in
 * a discreet message in the panel, and the agent keeps working.
 */

const DEBOUNCE_MS = 2000;
const MAX_BATCH = 40;
const SYSTEM_PROMPT = 'You are an observer. Summarize in one sentence what the agent is doing.';
/** The languages the app speaks, as the model understands them. */
const LANGUAGE_NAMES: Record<string, string> = { en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', de: 'German', pt: 'Portuguese' };

export interface ObserverConfig { enabled: boolean; model: string | null; lang: string | null }

export function observerConfig(botId: string): ObserverConfig {
  const r = db.prepare('SELECT observer_on, observer_model, observer_lang FROM bots WHERE id=?').get(botId) as any;
  return { enabled: !!r?.observer_on, model: r?.observer_model ?? null, lang: r?.observer_lang ?? null };
}

export function setObserverConfig(botId: string, p: { enabled?: boolean; model?: string | null; lang?: string | null }) {
  if (p.enabled !== undefined) db.prepare('UPDATE bots SET observer_on=? WHERE id=?').run(p.enabled ? 1 : 0, botId);
  if (p.model !== undefined) db.prepare('UPDATE bots SET observer_model=? WHERE id=?').run(p.model || null, botId);
  if (p.lang !== undefined) db.prepare('UPDATE bots SET observer_lang=? WHERE id=?').run(p.lang || null, botId);
  if (p.enabled === false) {
    clearTimeout(timers.get(botId));
    timers.delete(botId);
    buffers.delete(botId);
  }
}

const buffers = new Map<string, ObserverEvent[]>();
const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();

function push(botId: string, text: string, error = false) {
  const b = db.prepare('SELECT user_id FROM bots WHERE id=?').get(botId) as any;
  if (b) hub.emit(b.user_id, { type: 'observer', botId, text, at: Date.now(), error });
}

function onEvent(ev: ObserverEvent) {
  const botId = ev.payload.botId;
  try {
    if (!observerConfig(botId).enabled) return;
    const buf = buffers.get(botId) ?? [];
    buf.push(ev);
    if (buf.length > MAX_BATCH) buf.splice(0, buf.length - MAX_BATCH);
    buffers.set(botId, buf);
    clearTimeout(timers.get(botId));
    // The end of a step is a natural place to speak; otherwise wait for the agent to go quiet a moment.
    const wait = ev.type === 'STEP_CHANGE' && ev.payload.done ? 0 : DEBOUNCE_MS;
    timers.set(botId, setTimeout(() => { void flush(botId); }, wait));
  } catch { /* the observer never disturbs the agent */ }
}

async function flush(botId: string) {
  timers.delete(botId);
  const batch = buffers.get(botId);
  buffers.delete(botId);
  if (!batch?.length) return;
  if (running.has(botId)) { buffers.set(botId, batch); return; }
  running.add(botId);
  try {
    const cfg = observerConfig(botId);
    if (!cfg.enabled) return;
    const engine = await engineFor(botId);
    const lines = batch.map((e) => (e.type === 'TOOL_CALL'
      ? `${e.payload.phase === 'start' ? 'starts' : 'finishes'} ${e.payload.label || e.payload.name}${e.payload.summary ? `: ${e.payload.summary}` : ''}`
      : `step: ${e.payload.kind}${e.payload.caption ? ` (${e.payload.caption})` : ''}`));
    // No conversation and no store: this call is its own thing and never enters the agent's context.
    const res = await fetch(`${engine.url}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(engine.key ? { authorization: `Bearer ${engine.key}` } : {}) },
      body: JSON.stringify({
        ...(cfg.model ? { model: cfg.model } : {}),
        // The observer speaks the language of the app, not the one the events happen to be written in.
        instructions: LANGUAGE_NAMES[cfg.lang ?? ''] ? `${SYSTEM_PROMPT} Answer in ${LANGUAGE_NAMES[cfg.lang!]}.` : SYSTEM_PROMPT,
        input: `Here is what the agent just did, in order:\n${lines.join('\n')}\n\nSay in one short sentence what the agent is doing.`,
        stream: false,
        store: false,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`the model answered ${res.status}`);
    const json = (await res.json()) as any;
    const text = String(json?.output_text ?? json?.output?.[0]?.content?.[0]?.text ?? '').trim();
    if (text) push(botId, text);
  } catch (e: any) {
    push(botId, String(e?.message ?? e).slice(0, 140), true);
  } finally {
    running.delete(botId);
  }
}

subscribe(onEvent);
