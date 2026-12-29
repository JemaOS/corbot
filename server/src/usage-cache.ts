import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { db, now } from './db.js';
import { engineHome } from './engine.js';

/**
 * Cache-aware usage accounting.
 *
 * Hermes reports a turn's input/output/total tokens but not how many of its input tokens were
 * served from the provider's prompt cache. Its state database (one per Bot home) keeps exact
 * cumulative counters per session: uncached input, output, cache reads and cache writes. We take
 * the difference between two turns for the conversation's Hermes session. That matters: on a long
 * agent conversation 95% of the prompt tokens are cache reads, often 10 to 50 times cheaper than
 * uncached input, so billing them at the input price inflated the reported cost tenfold or more.
 */

export interface HermesSessionTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  apiCalls: number;
  startedAt: number;
  model: string | null;
}

export interface TurnCacheRecord {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  steps: number;
  total: number;
  source: 'hermes' | 'event';
  /** The model the engine really ran (its session's model) when the requested name was a placeholder. */
  model: string | null;
}

function stateDbPath(botId: string): string | null {
  const home = engineHome(botId);
  if (!home) return null;
  const file = path.join(home, 'state.db');
  return fs.existsSync(file) ? file : null;
}

function withStateDb<T>(botId: string, fn: (con: Database.Database) => T): T | null {
  const file = stateDbPath(botId);
  if (!file) return null;
  let con: Database.Database | null = null;
  try {
    con = new Database(file, { readonly: true, fileMustExist: true, timeout: 1500 });
    return fn(con);
  } catch {
    return null;
  } finally {
    try { con?.close(); } catch { /* already closed */ }
  }
}

/** Current cumulative counters of one Hermes session, or null when the state database is absent. */
export function readHermesSession(botId: string, sessionId: string): HermesSessionTokens | null {
  if (!sessionId) return null;
  return withStateDb(botId, (con) => {
    const r = con.prepare('SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, api_call_count, started_at, model FROM sessions WHERE id=?').get(sessionId) as any;
    if (!r) return null;
    return {
      input: Number(r.input_tokens) || 0,
      output: Number(r.output_tokens) || 0,
      cacheRead: Number(r.cache_read_tokens) || 0,
      cacheWrite: Number(r.cache_write_tokens) || 0,
      reasoning: Number(r.reasoning_tokens) || 0,
      apiCalls: Number(r.api_call_count) || 0,
      startedAt: Number(r.started_at) || 0,
      model: typeof r.model === 'string' && r.model ? r.model : null,
    };
  });
}

interface Mark {
  sessionId: string | null;
  tokens: HermesSessionTokens;
}

function readMark(botId: string, conversation: string): Mark | null {
  const r = db.prepare('SELECT * FROM hermes_usage_marks WHERE bot_id=? AND conversation=?').get(botId, conversation) as any;
  if (!r) return null;
  return {
    sessionId: r.session_id || null,
    tokens: {
      input: Number(r.input_tokens) || 0,
      output: Number(r.output_tokens) || 0,
      cacheRead: Number(r.cache_read_tokens) || 0,
      cacheWrite: Number(r.cache_write_tokens) || 0,
      reasoning: Number(r.reasoning_tokens) || 0,
      apiCalls: Number(r.api_call_count) || 0,
      startedAt: 0,
      model: null,
    },
  };
}

function saveMark(botId: string, conversation: string, sessionId: string, t: HermesSessionTokens) {
  db.prepare(`INSERT INTO hermes_usage_marks(bot_id, conversation, session_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, api_call_count, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(bot_id, conversation) DO UPDATE SET session_id=excluded.session_id, input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
      cache_read_tokens=excluded.cache_read_tokens, cache_write_tokens=excluded.cache_write_tokens, reasoning_tokens=excluded.reasoning_tokens,
      api_call_count=excluded.api_call_count, updated_at=excluded.updated_at`)
    .run(botId, conversation, sessionId, t.input, t.output, t.cacheRead, t.cacheWrite, t.reasoning, t.apiCalls, now());
}

/**
 * Turn the engine's totals for a finished turn into cache-aware counts. Uses the session's
 * counter delta when a previous mark exists (or the whole session counters when this turn started
 * a fresh session); otherwise falls back to the engine's totals as uncached input and records the
 * session counters so the next turn is measured exactly.
 */
export function recordTurnUsage(p: {
  botId: string;
  conversation: string;
  sessionId: string;
  startedAt: number;
  eventInput: number;
  eventOutput: number;
  eventTotal: number;
  eventReasoning?: number;
  eventModel?: string | null;
}): TurnCacheRecord {
  const mark = readMark(p.botId, p.conversation);
  const sessionId = p.sessionId || mark?.sessionId || '';
  const after = sessionId ? readHermesSession(p.botId, sessionId) : null;

  let out: TurnCacheRecord | null = null;
  if (after && mark && mark.sessionId === sessionId) {
    const input = Math.max(0, after.input - mark.tokens.input);
    const output = Math.max(0, after.output - mark.tokens.output);
    const cacheRead = Math.max(0, after.cacheRead - mark.tokens.cacheRead);
    const cacheWrite = Math.max(0, after.cacheWrite - mark.tokens.cacheWrite);
    const reasoning = Math.max(0, after.reasoning - mark.tokens.reasoning);
    const steps = Math.max(0, after.apiCalls - mark.tokens.apiCalls);
    if (input + output + cacheRead + cacheWrite > 0) {
      out = { input, output, cacheRead, cacheWrite, reasoning, steps: steps || 1, total: input + output + cacheRead + cacheWrite, source: 'hermes', model: after.model };
    }
  }
  if (!out && after && !mark && after.startedAt && after.startedAt * 1000 >= p.startedAt - 2000) {
    // The session was created for this turn: its counters are exactly this turn's.
    if (after.input + after.output + after.cacheRead + after.cacheWrite > 0) {
      out = {
        input: after.input, output: after.output, cacheRead: after.cacheRead, cacheWrite: after.cacheWrite,
        reasoning: after.reasoning, steps: after.apiCalls || 1, total: after.input + after.output + after.cacheRead + after.cacheWrite, source: 'hermes', model: after.model,
      };
    }
  }
  if (!out) {
    const input = Math.max(0, Math.round(p.eventInput));
    const output = Math.max(0, Math.round(p.eventOutput));
    const reasoning = Math.max(0, Math.round(p.eventReasoning ?? 0));
    out = { input, output, cacheRead: 0, cacheWrite: 0, reasoning, steps: 1, total: Math.max(input + output, p.eventTotal || 0), source: 'event', model: after?.model ?? null };
  }
  // The session's real model is the one priced; a placeholder requested name ("hermes-agent") is never kept.
  if (!out.model) out.model = after?.model ?? (String(p.eventModel ?? '').trim() || null);
  if (sessionId && after) saveMark(p.botId, p.conversation, sessionId, after);
  return out;
}

// ---------- history: split old turns' input into uncached / cache read / cache write ----------

interface Ratio { in: number; read: number; write: number }

function cacheRatios(botId: string): { byModel: Map<string, Ratio>; all: Ratio | null; dominant: string | null } | null {
  return withStateDb(botId, (con) => {
    const byModel = new Map<string, Ratio>();
    let ti = 0, tr = 0, tw = 0, dominant: string | null = null, dominantTot = 0;
    try {
      const rows = con.prepare(`SELECT model, SUM(COALESCE(input_tokens,0)) AS inp, SUM(COALESCE(cache_read_tokens,0)) AS cr, SUM(COALESCE(cache_write_tokens,0)) AS cw,
          SUM(COALESCE(input_tokens,0) + COALESCE(cache_read_tokens,0) + COALESCE(cache_write_tokens,0) + COALESCE(output_tokens,0)) AS total
        FROM sessions WHERE model IS NOT NULL GROUP BY model`).all() as any[];
      for (const r of rows) {
        const i = Number(r.inp) || 0, cr = Number(r.cr) || 0, cw = Number(r.cw) || 0;
        const tot = i + cr + cw;
        ti += i; tr += cr; tw += cw;
        if ((Number(r.total) || 0) > dominantTot) { dominantTot = Number(r.total) || 0; dominant = String(r.model); }
        if (tot > 0) byModel.set(String(r.model), { in: i / tot, read: cr / tot, write: cw / tot });
      }
    } catch { return null; }
    const tot = ti + tr + tw;
    return { byModel, all: tot > 0 ? { in: ti / tot, read: tr / tot, write: tw / tot } : null, dominant };
  });
}

/**
 * One-time correction of the rows recorded before cache tokens were kept: take each Bot's cache
 * share from its Hermes session history (per model, or all models together) and split the stored
 * input tokens accordingly. `cache_source` marks the row so this never runs twice on it.
 */
export function backfillUsageCache(): number {
  const bots = db.prepare(
    "SELECT DISTINCT bot_id FROM turn_usage WHERE cache_source IS NULL OR model IS NULL OR model='' OR model='hermes-agent'",
  ).all() as { bot_id: string }[];
  let changed = 0;
  for (const { bot_id: botId } of bots) {
    const ratios = cacheRatios(botId);
    if (!ratios) continue;
    const rows = db.prepare(
      "SELECT id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_source FROM turn_usage WHERE bot_id=? AND (cache_source IS NULL OR model IS NULL OR model='' OR model='hermes-agent')",
    ).all(botId) as any[];
    const upd = db.prepare('UPDATE turn_usage SET model=?, input_tokens=?, cache_read_tokens=?, cache_write_tokens=?, cache_source=? WHERE id=?');
    for (const r of rows) {
      if (r.cache_source === 'hermes') { /* measured; only the model name may need fixing */ }
      const placeholder = !r.model || r.model === 'hermes-agent';
      const model = placeholder && ratios.dominant ? ratios.dominant : (r.model || ratios.dominant || null);
      const ratio = (model && ratios.byModel.get(model)) || ratios.all;
      // The stored input is the total prompt (uncached + cache read + cache write): put the three buckets back together before splitting again.
      const totalInput = (Number(r.input_tokens) || 0) + (Number(r.cache_read_tokens) || 0) + (Number(r.cache_write_tokens) || 0);
      if (!ratio || ratio.read + ratio.write <= 0) {
        upd.run(model, totalInput, 0, 0, r.cache_source ?? 'none', r.id);
        continue;
      }
      let cacheRead = Math.round(totalInput * ratio.read);
      let cacheWrite = Math.round(totalInput * ratio.write);
      if (cacheRead + cacheWrite > totalInput) { cacheRead = Math.min(cacheRead, totalInput); cacheWrite = Math.max(0, totalInput - cacheRead); }
      const uncached = Math.max(0, totalInput - cacheRead - cacheWrite);
      upd.run(model, uncached, cacheRead, cacheWrite, 'backfill', r.id);
      changed++;
    }
  }
  if (changed) console.log(`[usage] corrected cache pricing on ${changed} past turns`);
  return changed;
}
