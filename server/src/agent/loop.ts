import { db, now } from '../db.js';
import { newId } from '../lib/ids.js';
import { hub } from '../lib/hub.js';
import { appendRow, emitBot, getBotRow, getLive, getRow, setLive, updateRow } from '../store.js';
import type { ActivityKind, Attachment, MessageBody, ToolCallBody } from '../types.js';
import { toolkitInfo } from '../composio.js';
import { screenForWork, focusScreen } from '../computer.js';
import { emit } from '../observer/bus.js';
import { accountAi, configProvider, engineFor, forgetInterruptedThread, kindOf, restartPrimary, stopEngine, usesLocalModel } from '../engine.js';
import { enforceMemoryCap } from '../engine-memory.js';
import { accountMemory } from '../memory-settings.js';
import { recordTurnUsage } from '../usage-cache.js';
import { conversationUsage } from '../conversation-usage.js';
import { canUse } from '../access.js';
import { env } from '../env.js';
import { instructionsFor } from './prompt.js';
import { activityFor, appToolName, humanizeSlug, policyFor } from './tools.js';

/**
 * A turn: one message handed to the bot's Hermes engine and streamed back into the conversation.
 *
 * Hermes owns the agent loop, the history and the tools. This file only
 *  - queues turns so a bot handles one at a time,
 *  - posts the trigger to the engine's /v1/responses endpoint and turns the event stream into
 *    rows (assistant messages, tool calls) and live state (what the bot is doing right now),
 *  - keeps the bookkeeping the app's own tools need while a turn runs (see mcp.ts): which tool-call
 *    row a call belongs to, and approvals the user has to answer before a call goes ahead.
 */

export type Trigger =
  | { type: 'user'; text: string; by?: string }
  | { type: 'routine'; routineId: string; runId?: string; name: string; prompt: string }
  | { type: 'bot'; fromBotId: string; fromName: string; text: string; depth: number }
  | { type: 'system'; text: string };

// ---------- per-bot serial queue ----------

const queues = new Map<string, Promise<void>>();

/** What a stop has to reach: the turn that is running, and the run the engine is still on. */
interface Running { ctrl: AbortController; engine?: { url: string; key: string }; responseId?: string | null; runId?: string | null }
const aborts = new Map<string, Running>();
/** Bumped on every stop: a turn that was queued before it must not start. */
const stopGen = new Map<string, number>();
const genOf = (botId: string) => stopGen.get(botId) ?? 0;
/** After a stop, what arrives on its own (a reply from another Bot, a routine) must not start the bot again. */
const quietUntil = new Map<string, number>();
const STOP_QUIET_MS = 60_000;
const onItsOwn = (t: Trigger) => t.type === 'bot' || t.type === 'routine';

export function enqueue(botId: string, trigger: Trigger) {
  // A new message from the user supersedes whatever is waiting for their approval.
  if (trigger.type === 'user') expireApprovals(botId);
  if (onItsOwn(trigger) && Date.now() < (quietUntil.get(botId) ?? 0)) return;
  const gen = genOf(botId);
  const prev = queues.get(botId) ?? Promise.resolve();
  const next = prev.then(() => (genOf(botId) === gen ? runTurn(botId, trigger) : undefined)).catch((e) => console.error('[agent] turn failed', botId, e));
  queues.set(botId, next);
  next.finally(() => { if (queues.get(botId) === next) queues.delete(botId); });
}

/** Like enqueue, but resolves when the turn is over. Used by workflows, which run their steps one after the other. */
export function enqueueAndWait(botId: string, trigger: Trigger): Promise<void> {
  if (onItsOwn(trigger) && Date.now() < (quietUntil.get(botId) ?? 0)) return Promise.resolve();
  const gen = genOf(botId);
  const prev = queues.get(botId) ?? Promise.resolve();
  const next = prev.then(() => (genOf(botId) === gen ? runTurn(botId, trigger) : undefined)).catch((e) => console.error('[agent] turn failed', botId, e));
  queues.set(botId, next);
  next.finally(() => { if (queues.get(botId) === next) queues.delete(botId); });
  return next;
}

/**
 * Stop everything: the turn, what is queued, and the engine itself, whatever model the Bot uses.
 * The plain stop only cuts the engine loose for a model that runs on a machine; this one always does,
 * so nothing can keep running behind the app's back.
 */
export function stopEverything(botId: string) {
  interrupt(botId);
  const kind = kindOf(botId);
  if (kind === 'managed') void stopEngine(botId).then(() => forgetInterruptedThread(botId)).catch((e: any) => console.warn('[agent] the engine did not stop', e?.message ?? e));
  else if (kind === 'primary') restartPrimary(botId);
}

/**
 * Stop the bot. Three things have to happen, or it looks like it keeps working: the turn that is
 * running is aborted, everything already queued for it is dropped, and the engine is told to drop
 * the run it is still on (its tools act on the screen long after our stream is closed).
 */
export function interrupt(botId: string) {
  expireApprovals(botId);
  stopGen.set(botId, genOf(botId) + 1);
  quietUntil.set(botId, Date.now() + STOP_QUIET_MS);
  const live = aborts.get(botId);
  if (!live) return;
  live.ctrl.abort();
  if (live.engine) void cancelRun(live.engine, live.responseId, live.runId);
  // A local model can keep generating after the engine let go of it, and nobody wants a graphics card
  // burning for nothing: the bot's engine is restarted, which closes what it had open with the model.
  // A gateway this app started itself is restarted here; the main bot's engine belongs to the machine
  // and is restarted through its own service.
  // Only for a model that runs on a machine: one in a data centre stops as soon as its request is
  // closed, and cutting its engine loose would only make the next answer wait for a restart.
  const kind = kindOf(botId);
  if (usesLocalModel(botId)) {
    if (kind === 'managed') void stopEngine(botId).then(() => forgetInterruptedThread(botId)).catch((e: any) => console.warn('[agent] the engine did not stop', e?.message ?? e));
    else if (kind === 'primary') restartPrimary(botId);
  }
}

/** Best effort: engines differ, and a refusal must never turn a stop into an error. */
async function cancelRun(engine: { url: string; key: string }, responseId?: string | null, runId?: string | null) {
  const tries = [
    responseId ? `${engine.url}/v1/responses/${encodeURIComponent(responseId)}/cancel` : null,
    runId ? `${engine.url}/v1/runs/${encodeURIComponent(runId)}/cancel` : null,
  ].filter(Boolean) as string[];
  for (const url of tries) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(engine.key ? { authorization: `Bearer ${engine.key}` } : {}) },
        body: '{}',
        signal: AbortSignal.timeout(5000),
      });
    } catch { /* this engine does not stop that way; the abort already ended our side */ }
  }
}

/** Run a job in the bot's serial queue, after any running turn. */
export function runInBotQueue<T>(botId: string, job: () => Promise<T>): Promise<T> {
  const prev = queues.get(botId) ?? Promise.resolve();
  const result = prev.then(job);
  const next = result.then(() => {}, () => {});
  queues.set(botId, next);
  next.finally(() => { if (queues.get(botId) === next) queues.delete(botId); });
  return result;
}

export const isBotBusy = (botId: string) => queues.has(botId);

export function enqueueBotMessage(fromBotId: string, toBotId: string, text: string, depth: number) {
  const from = getBotRow(fromBotId);
  const to = getBotRow(toBotId);
  // Bots of two accounts never talk to each other: a message that would cross that line is dropped.
  if (!from || !to || from.user_id !== to.user_id) return;
  appendRow(toBotId, 'message', { type: 'message', role: 'user', text, from: { kind: 'bot', id: fromBotId, name: from.name } });
  enqueue(toBotId, { type: 'bot', fromBotId, fromName: from.name, text, depth });
}

function triggerText(t: Trigger): string {
  switch (t.type) {
    case 'user': return t.text;
    case 'routine': return `[Routine "${t.name}" is running now. Do this:]\n${t.prompt}`;
    case 'bot': return `[Message from ${t.fromName}, another Bot on the team. Reply to them with send_to_bot if they asked you something.]\n${t.text}`;
    case 'system': return `[System notice] ${t.text}`;
  }
}

// ---------- the running turn, as the app's tools see it ----------

interface ToolRef { seq: number; callId: string; name: string; label?: string; claimed: boolean; done: boolean }
interface Outcome { status?: ToolCallBody['status']; summary?: string }

interface Turn {
  botId: string;
  userId: string;
  /** How many bot-to-bot hops led here (send_to_bot stops a ping-pong at 3). */
  depth: number;
  /** A tool ended the conversation for now (asked the user, stayed silent): drop any closing text. */
  silent: boolean;
  tools: ToolRef[];
  /** What an app tool said about its own call; beats what we would guess from the raw output. */
  outcomes: Map<number, Outcome>;
  /** Files the Bot attached (attach_files) to the reply being written. */
  replyAttachments: Attachment[];
}

const turns = new Map<string, Turn>();

export const turnDepth = (botId: string) => turns.get(botId)?.depth ?? 0;

export function markSilent(botId: string) {
  const t = turns.get(botId);
  if (t) t.silent = true;
}

/** Put a Library file on the reply the Bot is writing now; false when no turn is active. */
export function addReplyAttachment(botId: string, file: Attachment): boolean {
  const t = turns.get(botId);
  if (!t) return false;
  if (!t.replyAttachments.some((x) => x.path === file.path)) t.replyAttachments.push(file);
  return true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * An app tool was called through MCP: find the tool-call row the event stream made for it.
 * The stream announces a call just before the engine runs it, so wait a moment for the row.
 * Returns null when the call did not come from a turn started here (e.g. the agent used the tool
 * while talking to its owner somewhere else).
 */
export async function claimToolRow(botId: string, name: string): Promise<number | null> {
  const deadline = Date.now() + 600;
  for (;;) {
    const t = turns.get(botId);
    if (!t) return null;
    const ref = t.tools.find((r) => !r.claimed && !r.done && r.name === name);
    if (ref) { ref.claimed = true; return ref.seq; }
    if (Date.now() > deadline) return null;
    await sleep(40);
  }
}

export function noteToolOutcome(botId: string, seq: number | null, outcome: Outcome) {
  if (seq === null) return;
  turns.get(botId)?.outcomes.set(seq, outcome);
  patchToolRow(botId, seq, outcome);
}

function patchToolRow(botId: string, seq: number, patch: Partial<ToolCallBody>) {
  const row = getRow(botId, seq);
  if (row && row.body.type === 'tool-call') updateRow(botId, seq, { ...row.body, ...patch });
}

// ---------- approvals ----------

export type ApprovalDecision = 'allow' | 'deny' | 'expired';

/** Longest a tool call waits for the user. Kept under the engines' 30 minute tool timeout. */
const APPROVAL_WAIT_MS = 25 * 60_000;

const waiters = new Map<string, { botId: string; resolve: (d: ApprovalDecision) => void }>();

function setApprovalCard(botId: string, rowSeq: number, approvalId: string, status: string) {
  const card = getRow(botId, rowSeq);
  if (card && card.body.type === 'card' && card.body.card === 'approval' && card.body.approvalId === approvalId) {
    updateRow(botId, rowSeq, { ...card.body, status } as any);
  }
}

const pendingApprovals = (botId: string) => db.prepare("SELECT * FROM approvals WHERE bot_id=? AND status='pending'").all(botId) as any[];

/** Put an approval card in the conversation and wait for the user's answer. */
export async function requestApproval(
  who: { userId: string; botId: string },
  pol: { key: string; toolkit?: string; title: string },
  args: any,
  rowSeq: number | null,
): Promise<ApprovalDecision> {
  const { userId, botId } = who;
  const approvalId = newId('apr');
  const tk = pol.toolkit ? await toolkitInfo(pol.toolkit).catch(() => undefined) : undefined;
  const card = appendRow(botId, 'card', {
    type: 'card', card: 'approval', approvalId, title: `Allow ${getBotRow(botId).name} to ${pol.title.split(': ')[1] ?? pol.title}?`,
    detail: describeArgs(args), tool: pol.key, toolkit: pol.toolkit, toolkitName: tk?.name, logo: tk?.logo, args, status: 'pending',
  });
  db.prepare('INSERT INTO approvals(id,bot_id,row_seq,call_id,tool,status,created_at) VALUES (?,?,?,?,?,?,?)').run(approvalId, botId, card.seq, '', pol.key, 'pending', now());
  db.prepare('UPDATE bots SET unread = unread + 1 WHERE id=?').run(botId);
  if (rowSeq !== null) patchToolRow(botId, rowSeq, { status: 'awaiting-approval' });
  setLive(botId, { isRunning: false, activity: { kind: 'waiting_for_you', since: now() }, awaiting: { reason: humanizeSlug(pol.key), since: now() }, task: null });
  hub.emit(userId, { type: 'tasks', botId });
  emitBot(botId);

  let timer: NodeJS.Timeout | undefined;
  const decision = await new Promise<ApprovalDecision>((resolve) => {
    waiters.set(approvalId, { botId, resolve });
    timer = setTimeout(() => expireApproval(approvalId), APPROVAL_WAIT_MS);
  });
  clearTimeout(timer);
  waiters.delete(approvalId);

  if (rowSeq !== null) {
    if (decision === 'allow') patchToolRow(botId, rowSeq, { status: 'running' });
    else noteToolOutcome(botId, rowSeq, { status: 'denied', summary: decision === 'deny' ? 'Not allowed' : 'Skipped' });
  }
  if (!pendingApprovals(botId).length) {
    if (turns.has(botId)) setLive(botId, { isRunning: true, activity: { kind: decision === 'allow' ? 'connecting_service' : 'thinking', detail: decision === 'allow' ? tk?.name : undefined, since: now() }, awaiting: null });
    else setLive(botId, { isRunning: false, activity: null, awaiting: null, startedAt: null, task: null });
  }
  hub.emit(userId, { type: 'tasks', botId });
  return decision;
}

function expireApproval(approvalId: string) {
  const ap = db.prepare('SELECT * FROM approvals WHERE id=?').get(approvalId) as any;
  if (ap?.status === 'pending') {
    db.prepare("UPDATE approvals SET status='expired', resolved_at=? WHERE id=?").run(now(), approvalId);
    setApprovalCard(ap.bot_id, ap.row_seq, approvalId, 'expired');
  }
  waiters.get(approvalId)?.resolve('expired');
}

export function expireApprovals(botId: string) {
  for (const ap of pendingApprovals(botId)) expireApproval(ap.id);
}

/** After a restart nothing is waiting on old approval cards any more. */
export function expireStaleApprovals() {
  for (const ap of db.prepare("SELECT id FROM approvals WHERE status='pending'").all() as any[]) expireApproval(ap.id);
}

/** Resolve an approval card from the UI. */
/**
 * An approval the engine asks for before a call goes ahead (a command, the computer). The card goes
 * in the conversation; the answer goes back to the run, which waits for it.
 */
async function engineApproval(botId: string, userId: string, ev: any, engine: { url: string; key: string }) {
  const runId = String(ev?.run_id ?? '');
  if (!runId) return;
  const requestId = typeof ev?.request_id === 'string' ? ev.request_id : undefined;
  const what = String(ev?.description ?? ev?.command ?? 'run this action').trim().slice(0, 160);
  const approvalId = newId('apr');
  const card = appendRow(botId, 'card', {
    type: 'card', card: 'approval', approvalId, title: `Allow ${getBotRow(botId).name} to ${what}?`,
    detail: ev?.command ? String(ev.command).slice(0, 400) : '', tool: 'engine', args: ev?.command ?? null, status: 'pending',
  });
  db.prepare('INSERT INTO approvals(id,bot_id,row_seq,call_id,tool,status,created_at) VALUES (?,?,?,?,?,?,?)').run(approvalId, botId, card.seq, '', 'engine', 'pending', now());
  db.prepare('UPDATE bots SET unread = unread + 1 WHERE id=?').run(botId);
  setLive(botId, { isRunning: false, activity: { kind: 'waiting_for_you', since: now() }, awaiting: { reason: what.slice(0, 60), since: now() }, task: null });
  hub.emit(userId, { type: 'tasks', botId });
  emitBot(botId);

  const decision = await new Promise<ApprovalDecision>((resolve) => {
    waiters.set(approvalId, { botId, resolve });
    setTimeout(() => expireApproval(approvalId), APPROVAL_WAIT_MS);
  });
  waiters.delete(approvalId);

  try {
    await fetch(`${engine.url}/v1/runs/${encodeURIComponent(runId)}/approval`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(engine.key ? { authorization: `Bearer ${engine.key}` } : {}) },
      body: JSON.stringify({ choice: decision === 'allow' ? 'once' : 'deny', ...(requestId ? { request_id: requestId } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { /* the engine gives up on its own when nobody answers */ }

  if (!pendingApprovals(botId).length) {
    if (turns.has(botId)) setLive(botId, { isRunning: true, activity: { kind: 'thinking', since: now() }, awaiting: null });
    else setLive(botId, { isRunning: false, activity: null, awaiting: null, startedAt: null });
  }
  hub.emit(userId, { type: 'tasks', botId });
}

export function resolveApproval(userId: string, approvalId: string, decision: 'allow' | 'always' | 'deny') {
  const ap = db.prepare('SELECT a.*, b.user_id FROM approvals a JOIN bots b ON b.id=a.bot_id WHERE a.id=?').get(approvalId) as any;
  if (!ap || !canUse(userId, ap.bot_id)) throw new Error('not found');
  if (ap.status !== 'pending') return;
  const waiter = waiters.get(approvalId);
  if (!waiter) return expireApproval(approvalId);
  const status = decision === 'deny' ? 'denied' : decision === 'always' ? 'always' : 'allowed';
  db.prepare('UPDATE approvals SET status=?, resolved_at=? WHERE id=?').run(status, now(), approvalId);
  if (decision === 'always' && ap.tool !== 'engine') db.prepare("INSERT OR REPLACE INTO policies(user_id,tool,mode) VALUES (?,?,'always_allow')").run(userId, ap.tool);
  setApprovalCard(ap.bot_id, ap.row_seq, approvalId, status);
  waiter.resolve(decision === 'deny' ? 'deny' : 'allow');
}

function describeArgs(args: any): string {
  if (!args || typeof args !== 'object') return '';
  const inner = Array.isArray(args.tools) ? args.tools.map((t: any) => t.arguments ?? t.args ?? t) : [args];
  const flat = inner.map((a: any) => Object.entries(a ?? {}).filter(([, v]) => typeof v !== 'object' || v === null).slice(0, 6).map(([k, v]) => `${k}: ${String(v).slice(0, 160)}`).join('\n'));
  return flat.join('\n\n').slice(0, 1200);
}

// ---------- the engine's event stream ----------

interface StreamEvent { type: string; data: any }

async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body as any as AsyncIterable<Uint8Array>) {
    buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
    let end: number;
    while ((end = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, end);
      buf = buf.slice(end + 2);
      let event = '';
      const data: string[] = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue; // a keepalive comment
      const raw = data.join('\n');
      if (raw === '[DONE]') continue;
      try {
        const json = JSON.parse(raw);
        yield { type: event || json?.type || '', data: json };
      } catch { /* not ours to understand */ }
    }
  }
}

async function failureText(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  try {
    const j = JSON.parse(raw);
    const m = j?.error?.message ?? j?.message ?? j?.error;
    if (typeof m === 'string' && m) return m;
  } catch { /* plain text */ }
  if (res.status === 401 || res.status === 403) return 'the engine did not accept our key';
  return raw.slice(0, 300) || `the engine answered ${res.status}`;
}

/** What a tool's raw result says about how it went. */
/** A short, readable hint about what a tool call works on (a page, a file, a question) for the observer. */
function toolHint(name: string, args: any, known?: string): string {
  const cut = (v: unknown, n = 90) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  try {
    if (known) return cut(known, 120);
    if (args && typeof args === 'object') {
      for (const k of ['url', 'URL', 'uri', 'href']) if (args[k]) return cut(args[k], 120);
      for (const k of ['query', 'q', 'search', 'pattern']) if (args[k]) return `“${cut(args[k])}”`;
      for (const k of ['path', 'file', 'file_path', 'filename', 'target']) if (args[k]) return cut(args[k]);
      for (const k of ['title', 'name']) if (args[k] && name !== 'tool_search') return cut(args[k]);
      for (const k of ['text', 'message', 'input', 'content', 'prompt']) if (args[k]) return cut(args[k]);
    }
  } catch { /* odd arguments: no hint */ }
  return '';
}

function readOutcome(item: any): Outcome {
  const text = Array.isArray(item?.output) ? item.output.map((p: any) => p?.text ?? '').join('') : String(item?.output ?? '');
  try {
    const j = JSON.parse(text);
    if (j && typeof j === 'object') {
      if (j.error) return { status: 'error', summary: String(typeof j.error === 'string' ? j.error : JSON.stringify(j.error)).slice(0, 200) };
      if (typeof j.exit_code === 'number' && j.exit_code !== 0) return { status: 'error', summary: `Exit code ${j.exit_code}` };
      if (j.success === false) return { status: 'error', summary: String(j.message ?? 'Failed').slice(0, 200) };
    }
  } catch { /* not JSON */ }
  if (/^(tool )?error\b/i.test(text.trim())) return { status: 'error', summary: text.trim().slice(0, 200) };
  return { status: 'done' };
}

/** A short line for the "thinking" chip out of the model's running reasoning. */
function captionFrom(reasoning: string): string | null {
  const titles = [...reasoning.matchAll(/\*\*([^*\n]{3,80})\*\*/g)];
  if (titles.length) return titles[titles.length - 1][1].trim();
  const para = reasoning.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).pop();
  if (!para) return null;
  const sentence = para.split(/(?<=[.!?])\s/)[0].replace(/\s+/g, ' ').trim();
  if (sentence.length < 4) return null;
  return sentence.length > 84 ? `${sentence.slice(0, 81).trimEnd()}…` : sentence;
}

// ---------- the turn ----------

/** Hermes' own tool lookup (it loads rarely used tools on demand). */
const TOOLBOX = new Set(['tool_search', 'tool_describe']);
/** Tools whose result shows on the Bot's screen: after one of them, what changed has to be in front. */
const ON_SCREEN = new Set(['computer_use', 'terminal', 'process', 'execute_code', 'show_on_screen']);

/** Persistent mode: the Bot goes on by itself until it says the work is done. */
const PERSISTENT_MAX_MS = 2 * 60 * 60_000;
const PERSISTENT_MAX_VERIFY = 2;
const PERSISTENT_MAX_AUDITS = 2;
const PERSISTENT_PROMPT = '[Persistent mode] Question your own work before going on: what exactly did the user ask; what did you actually do and check (read the file, look at the page or the screen, run the test); what is missing, wrong or not verified yet? Fix or finish that, then go on. Only when everything asked for is done and checked, reply with exactly DONE and nothing else.';
// Saying DONE is a claim, not proof. Persistent mode is enforced by the app, not only asked in
// words, so it works with any model: before closing there is an own review with a demanding
// checklist, then a reviewer pass with fresh eyes that tries to break the result (responsive,
// graphics, menus, texts, errors, edge cases). Only a checked LGTM closes the work.
const PERSISTENT_REVIEW_PROMPT = '[Persistent mode - review your own work before closing] You just replied DONE: do not trust that claim. Re-read the user\'s request word for word and check the real result with your tools now, not from memory: open the file or the page, run it, look at the screen. Ask what a demanding user would find wrong: does it really work; is everything asked for there, exactly (nothing skipped, nothing replaced by something else); does it look coherent — same colours, typography, spacing rhythm, radii and components as what already exists (the app\'s design tokens, or the style of the deliverable), clean alignment, legible hierarchy, good contrast, consistent hover/active/disabled/empty/error states, dark or light unchanged; the responsive at narrow, medium and wide widths and with the panels open; the graphics and layout; the menus, buttons and keyboard controls; the texts; the console errors; the edge cases. List what is wrong, ugly or missing, fix or finish it. Only when every point has been tested for real, reply with exactly DONE and nothing else.';
const PERSISTENT_PROOF_PROMPT = '[Persistent mode - no check was made] You replied DONE without checking anything with your tools, so that is not proof. Use your tools right now to verify at least one concrete fact: read the file, open the page or run what the user asked and observe the result. If everything holds, reply with exactly DONE and nothing else; otherwise fix what is missing and go on.';
const PERSISTENT_AUDIT_PROMPT = '[Persistent mode - reviewer pass] Forget that you built this. You are a demanding reviewer holding the result against the user\'s exact words. First: is what was asked really there — every point, nothing skipped or swapped — and nothing important broken or lost around it? Then try to break it, using your tools: open the deliverable and use it as a user would. Judge the visual coherence hard: do the colours, typography, spacing rhythm, radii and components match what was asked and what already exists around it (the app\'s design tokens for a Corbot page, the deliverable\'s own style otherwise); are alignment, hierarchy, contrast and the hover/active/disabled/empty/error states consistent everywhere; does it stay coherent at narrow, medium and wide widths (including a scaled window and the panels open); any off-brand colour, mismatched size, misaligned element, overflowing text, cut or doubled icon? Also check the graphics, menus, buttons, keyboard controls, texts, console errors and edge cases. List every real defect you find (what, where, why it matters). If you find none, reply with exactly LGTM and nothing else.';
const PERSISTENT_FIX_PROMPT = '[Persistent mode - fix the review findings] The review above listed defects. Fix them one by one, checking each fix for real, and when everything it found is resolved reply with exactly DONE and nothing else.';

/** A stretch of persistent work: where the check stands and how many rounds were already asked. */
interface PersistRun { since: number; phase: 'work' | 'verify' | 'audit'; verifies: number; audits: number; auditProofs: number }
const persistRuns = new Map<string, PersistRun>();

async function runTurn(botId: string, trigger: Trigger) {
  const bot = getBotRow(botId);
  if (!bot || bot.kind === 'room') return;
  const userId: string = bot.user_id;
  const ctrl = new AbortController();
  aborts.set(botId, { ctrl });
  const turn: Turn = { botId, userId, depth: trigger.type === 'bot' ? trigger.depth : 0, silent: false, tools: [], outcomes: new Map(), replyAttachments: [] };
  turns.set(botId, turn);
  // What this turn is about, shown as the task's title in the side lists (a system notice such as
  // a Persistent mode continue keeps the task that was already running).
  const task = trigger.type === 'user' ? trigger.text : trigger.type === 'routine' ? trigger.name : trigger.type === 'bot' ? trigger.text : (getLive(botId).task ?? null);
  setLive(botId, { isRunning: true, activity: { kind: 'thinking', since: now() }, awaiting: null, startedAt: now(), caption: null, steps: 0, task });

  // The assistant message being written right now.
  let msgSeq: number | null = null;
  let lastAnswerSeq: number | null = null;
  let text = '';
  let lastFlush = 0;
  let wroteText = false;
  const replyFiles = () => (turn.replyAttachments.length ? { attachments: [...turn.replyAttachments] } : {});
  const flush = (streaming: boolean) => {
    const b: MessageBody = { type: 'message', role: 'assistant', text, streaming, ...replyFiles() };
    if (msgSeq === null) msgSeq = appendRow(botId, 'message', b).seq;
    else updateRow(botId, msgSeq, b);
    lastFlush = Date.now();
  };
  let lastAnswer = '';
  const closeMessage = () => {
    if (msgSeq === null) return;
    if (text.trim()) {
      lastAnswer = text.trim();
      lastAnswerSeq = msgSeq;
      void emit({ type: 'MESSAGE', payload: { botId, text: lastAnswer.slice(0, 400) }, timestamp: Date.now() });
      flush(false);
      db.prepare('UPDATE bots SET unread = unread + 1 WHERE id=?').run(botId);
    } else updateRow(botId, msgSeq, { type: 'message', role: 'assistant', text: '', streaming: false });
    msgSeq = null;
    text = '';
    turn.replyAttachments = [];
  };
  const say = (t: string) => {
    if (turn.silent || !t.trim()) return;
    closeMessage();
    lastAnswer = t.trim();
    void emit({ type: 'MESSAGE', payload: { botId, text: lastAnswer.slice(0, 400) }, timestamp: Date.now() });
    lastAnswerSeq = appendRow(botId, 'message', { type: 'message', role: 'assistant', text: t.trim(), streaming: false, ...replyFiles() }).seq;
    turn.replyAttachments = [];
    db.prepare('UPDATE bots SET unread = unread + 1 WHERE id=?').run(botId);
    wroteText = true;
  };

  let reasoning = '';
  let lastCaption = 0;
  const caption = (c: string | null, force = false) => {
    if (!c || c === getLive(botId).caption) return;
    if (!force && Date.now() - lastCaption < 300) return;
    lastCaption = Date.now();
    setLive(botId, { caption: c });
    void emit({ type: 'STEP_CHANGE', payload: { botId, kind: getLive(botId).activity?.kind ?? 'working', caption: c }, timestamp: Date.now() });
  };
  const outputsSeen = new Set<string>();
  let steps = 0;
  let failed = false;
  let failure: string | null = null;
  const startedAt = Date.now();
  const conversation = `corbot-${botId}-g${bot.generation}`;
  const conversationGen = bot.generation;
  let hermesSession = '';
  /** What the engine says this turn cost. Hermes reports it with the last event of a run, so most turns have one. */
  let usage: { input: number; output: number; total: number; model: string | null; reasoning: number } | null = null;
  // Time actually spent generating tokens (stream windows), not the longer wall time a turn spends
  // running tools and waiting between steps. A 2000 t/s model must not be judged by a 30 s tool turn.
  let generationMs = 0;
  let generationStart: number | null = null;
  // Streaming-only time: from the first streamed token to the last, without the provider's wait
  // before the first token (a fast model with a long prompt can wait seconds, then stream at 2000 t/s).
  let streamMs = 0;
  let streamStart: number | null = null;
  const beginGeneration = () => { if (generationStart === null) generationStart = Date.now(); };
  const endGeneration = () => {
    if (generationStart === null) return;
    generationMs += Math.max(0, Date.now() - generationStart);
    generationStart = null;
  };
  const beginStream = () => { if (streamStart === null) streamStart = Date.now(); };
  const endStream = () => {
    if (streamStart === null) return;
    streamMs += Math.max(0, Date.now() - streamStart);
    streamStart = null;
  };

  try {
    // The screen first: the engine's browser and computer tools point at it.
    await screenForWork(userId, botId).catch((e) => console.warn(`[computer] screen not ready for ${botId}: ${e?.message ?? e}`));
    const engine = await engineFor(botId);
    const running = aborts.get(botId);
    if (running && running.ctrl === ctrl) running.engine = { url: engine.url, key: engine.key };
    if (ctrl.signal.aborted) throw new Error('interrupted');

    let input = triggerText(trigger);
    if (bot.handback_at) {
      input = `[Note: the user took control of your screen for a while and has just handed it back. Look at the screen before you rely on what was there.]\n\n${input}`;
      db.prepare('UPDATE bots SET handback_at=NULL WHERE id=?').run(botId);
    }

    // The observer hears what the person asked, then what the Bot does about it.
    void emit({ type: 'USER_REQUEST', payload: { botId, text: String(input).replace(/^\[Note: the user took control[^\]]*\]\s*/i, '').slice(0, 600) }, timestamp: Date.now() });

    const res = await fetch(`${engine.url}/v1/responses`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(engine.key ? { authorization: `Bearer ${engine.key}` } : {}) },
      body: JSON.stringify({
        model: bot.model || accountAi(userId).model || 'hermes-agent',
        // Hermes only applies an explicit model when a provider rides along; fall back to the bot's
        // config provider so a per-bot model change is never silently ignored.
        ...((bot.provider || accountAi(userId).provider || configProvider(botId)) ? { provider: bot.provider || accountAi(userId).provider || configProvider(botId) } : {}),
        input,
        instructions: await instructionsFor(userId, botId),
        // One engine-side thread per conversation; "New chat" bumps the generation and starts another.
        conversation,
        stream: true,
        store: true,
        ...(env.maxOutputTokens > 0 ? { max_output_tokens: env.maxOutputTokens } : {}),
        // The engine reads model_options.reasoning.{enabled,effort}; a flat `reasoning_effort` is
        // never looked at. A local model left on its own thinking setting can spend the whole
        // reply in the reasoning block and never stream a visible answer.
        model_options: { reasoning: { enabled: true, effort: bot.effort ?? 'medium' } },
      }),
    });
    if (!res.ok || !res.body) throw new Error(await failureText(res));
    // The Hermes session whose state.db counters measure this turn's cache reads and writes.
    hermesSession = res.headers.get('x-hermes-session-id') ?? '';

    for await (const ev of sseEvents(res.body)) {
      const d = ev.data;
      // Remember what the engine calls this run, so a stop can ask it to drop the run.
      if (running && typeof d?.response?.id === 'string') running.responseId = d.response.id;
      switch (ev.type) {
        case 'response.created':
          beginGeneration();
          break;
        case 'response.output_text.delta': {
          beginGeneration();
          beginStream();
          if (turn.silent || typeof d.delta !== 'string') break;
          // Models often open with blank lines; a message never starts with them.
          const piece = text ? d.delta : d.delta.trimStart();
          if (!piece) break;
          text += piece;
          wroteText = true;
          if (msgSeq === null) setLive(botId, { activity: { kind: 'working', since: now() } });
          if (msgSeq === null || Date.now() - lastFlush > 120) flush(true);
          break;
        }

        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta': {
          beginGeneration();
          beginStream();
          if (typeof d.delta === 'string') {
            reasoning = (reasoning + d.delta).slice(-4000);
            caption(captionFrom(reasoning));
          }
          break;
        }

        case 'approval.request': {
          // The engine asks the person before a call goes ahead; the turn keeps streaming meanwhile.
          if (running && typeof d?.run_id === 'string') running.runId = d.run_id;
          void engineApproval(botId, userId, d, engine);
          break;
        }

        case 'hermes.status': {
          if (typeof d?.text === 'string' && d.text.trim()) caption(d.text.trim().slice(0, 84), true);
          break;
        }

        case 'response.output_item.added': {
          const item = d.item;
          if (item?.type === 'function_call') { endGeneration(); endStream(); }
          else if (item?.type === 'reasoning' || item?.type === 'message') beginGeneration();
          if (item?.type === 'reasoning') {
            reasoning = '';
            if (getLive(botId).activity?.kind !== 'thinking') setLive(botId, { activity: { kind: 'thinking', since: now() } });
          }
          if (item?.type === 'function_call') {
            // Text written before this call is its own message; what follows starts a new one.
            closeMessage();
            const { name, ours } = appToolName(String(item.name ?? ''));
            // The agent looking through its own toolbox is not a step worth showing.
            if (!ours && TOOLBOX.has(name)) {
              caption('Finding the right tool', true);
              break;
            }
            const act = activityFor(String(item.name ?? ''));
            let args: any;
            try { args = typeof item.arguments === 'string' ? JSON.parse(item.arguments) : item.arguments; } catch { args = undefined; }
            const row = appendRow(botId, 'tool-call', { type: 'tool-call', callId: String(item.call_id ?? item.id ?? ''), name, label: act.label, status: 'running', args } satisfies ToolCallBody);
            const hint = toolHint(name, args, act.detail);
            turn.tools.push({ seq: row.seq, callId: String(item.call_id ?? item.id ?? ''), name, label: act.label, claimed: false, done: false });
            steps++;
            void emit({ type: 'TOOL_CALL', payload: { botId, name, label: act.label, phase: 'start', ...(hint ? { detail: hint } : {}) }, timestamp: Date.now() });
            const kind: ActivityKind = name === 'send_to_bot' ? 'messaging_named' : act.kind;
            const detail = name === 'send_to_bot' ? String(args?.bot_name ?? '') || undefined : act.detail;
            // A call that is waiting for the user keeps its "waiting for you" state.
            if (!getLive(botId).awaiting) setLive(botId, { isRunning: true, activity: { kind, detail, since: now() }, steps, caption: null });
            else setLive(botId, { steps });
            reasoning = '';
            if (ours && name.startsWith('COMPOSIO_')) {
              const tk = policyFor(userId, name, args ?? {}).toolkit;
              if (tk) {
                void toolkitInfo(tk).then((info) => {
                  const live = getLive(botId);
                  if (info?.name && turns.get(botId) === turn && live.activity?.kind === kind && !live.awaiting) setLive(botId, { activity: { ...live.activity, detail: info.name } });
                }).catch(() => {});
              }
            }
          }
          break;
        }

        case 'response.output_item.done': {
          const item = d.item;
          if (item?.type === 'message' || item?.type === 'reasoning') { endGeneration(); endStream(); }
          if (item?.type === 'message') {
            const full = (item.content ?? []).map((c: any) => c?.text ?? '').join('');
            if (item.phase === 'commentary') say(full);
            else if (msgSeq !== null) closeMessage();
            else if (!wroteText) say(full);
          }
          break;
        }

        case 'response.completed':
        case 'response.done': {
          endGeneration();
          endStream();
          const u = d?.response?.usage ?? d?.usage;
          if (u) {
            const reasoning = Number(u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? u.reasoning_tokens ?? 0) || 0;
            usage = { input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0, total: Number(u.total_tokens) || 0, model: typeof d?.response?.model === 'string' ? d.response.model : null, reasoning };
          }
          break;
        }

        case 'response.failed':
        case 'error':
          throw new Error(d?.response?.error?.message ?? d?.error?.message ?? d?.message ?? 'the agent run failed');
      }

      // A tool result arrives as an item of its own (announced twice: added and done).
      const item = d?.item;
      if (item?.type === 'function_call_output' && item.call_id && !outputsSeen.has(item.call_id)) {
        outputsSeen.add(item.call_id);
        const ref = turn.tools.find((r) => r.callId === item.call_id);
        if (ref) {
          ref.done = true;
          const told = turn.outcomes.get(ref.seq);
          const guess = readOutcome(item);
          patchToolRow(botId, ref.seq, told?.status && told.status !== 'running' ? told : { status: guess.status, summary: told?.summary ?? guess.summary });
          if (!getLive(botId).awaiting) setLive(botId, { activity: { kind: 'thinking', since: now() } });
          // The next model call starts after the tool's result comes back.
          beginGeneration();
          // What the Bot just did on its computer has to be in front of the person watching: a call
          // that acted on a tab nobody sees looks like a Bot that does nothing.
          if (ON_SCREEN.has(ref.name) || ref.name.startsWith('browser_')) void focusScreen(userId, botId).catch(() => {});
          const status = told?.status && told.status !== 'running' ? told.status : guess.status;
          void emit({ type: 'TOOL_CALL', payload: { botId, name: ref.name, label: ref.label ?? ref.name, phase: 'end', summary: told?.summary ?? guess.summary ?? undefined, failed: status === 'error' }, timestamp: Date.now() });
          void emit({ type: 'STEP_CHANGE', payload: { botId, kind: 'thinking', detail: getLive(botId).activity?.detail ?? null }, timestamp: Date.now() });
        }
      }
    }
  } catch (e: any) {
    failed = true;
    failure = String(e?.message ?? e).slice(0, 300);
    const stopped = ctrl.signal.aborted;
    closeMessage();
    appendRow(botId, 'notice', {
      type: 'notice',
      text: stopped ? 'Stopped.' : `Something went wrong: ${e?.message ?? e}`,
      tone: stopped ? 'info' : 'error',
    });
    if (!stopped) console.error('[agent]', botId, e);
  } finally {
    closeMessage();
    endGeneration();
    endStream();
    for (const ref of turn.tools) {
      if (ref.done) continue;
      const row = getRow(botId, ref.seq);
      if (row?.body.type !== 'tool-call' || (row.body.status !== 'running' && row.body.status !== 'awaiting-approval')) continue;
      patchToolRow(botId, ref.seq, failed ? { status: 'error', summary: ctrl.signal.aborted ? 'Stopped' : 'Did not finish' } : { status: 'done' });
    }
    // A routine run is closed here, so the calendar can show how it ended.
    if (trigger.type === 'routine' && trigger.runId) {
      try {
        db.prepare('UPDATE routine_runs SET status=?, error=?, updated_at=? WHERE id=?').run(failed ? 'failed' : 'succeeded', failure, now(), trigger.runId);
      } catch (e: any) {
        console.warn('[routines] could not close this run', e?.message ?? e);
      }
    }
    // Counting a turn must never be the reason a turn fails.
    if (usage) {
      try {
        const chosenModel = bot.model ?? accountAi(userId).model ?? usage.model;
        const rec = recordTurnUsage({
          botId, conversation, sessionId: hermesSession, startedAt,
          eventInput: usage.input, eventOutput: usage.output, eventTotal: usage.total, eventReasoning: usage.reasoning, eventModel: chosenModel,
        });
        const wallMs = Math.max(0, Date.now() - startedAt);
        const genMs = Math.max(1, Math.round(generationMs > 0 ? generationMs : wallMs));
        const streamedMs = Math.max(1, Math.round(streamMs > 0 ? streamMs : genMs));
        const speed = rec.output > 0 ? rec.output / (streamedMs / 1000) : 0;
        db.prepare('INSERT INTO turn_usage(id,bot_id,user_id,by_user,model,provider,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,steps,total_tokens,duration_ms,generation_ms,stream_ms,created_at,cache_source,conversation) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(newId('usg'), botId, userId, trigger.type === 'user' ? trigger.by ?? userId : userId, rec.model ?? chosenModel, bot.provider ?? accountAi(userId).provider ?? configProvider(botId) ?? null, rec.input, rec.output, rec.cacheRead, rec.cacheWrite, rec.reasoning, rec.steps, rec.total, wallMs, genMs, streamedMs, now(), rec.source, conversationGen);
        if (lastAnswerSeq !== null && rec.output > 0 && genMs > 0) {
          const answer = getRow(botId, lastAnswerSeq);
          if (answer?.body.type === 'message') {
            updateRow(botId, lastAnswerSeq, {
              ...answer.body, streaming: false,
              turnUsage: { outputTokens: rec.output, durationMs: genMs, tokensPerSecond: speed },
            });
          }
        }
        hub.emit(userId, { type: 'usage', botId, generation: conversationGen, usage: conversationUsage(botId, conversationGen) });
      } catch (e: any) {
        console.warn('[usage] could not record this turn', e?.message ?? e);
      }
    }
    if (aborts.get(botId)?.ctrl === ctrl) aborts.delete(botId);
    if (turns.get(botId) === turn) turns.delete(botId);
    // An approval asked for outside this turn may still be waiting; leave its state alone.
    void emit({ type: 'STEP_CHANGE', payload: { botId, kind: failed ? 'failed' : 'done', done: true }, timestamp: Date.now() });
    if (!pendingApprovals(botId).length) setLive(botId, { isRunning: false, activity: null, awaiting: null, startedAt: null, caption: null, task: null });
    else setLive(botId, { isRunning: false, caption: null });
    // The background memory review can still add entries for a few seconds after the turn; trim then.
    const trim = setTimeout(() => { try { enforceMemoryCap(botId, accountMemory(userId).maxMemories); } catch { /* files may be busy */ } }, 20_000);
    trim.unref?.();
    emitBot(botId);
  }

  // Persistent mode: the Bot goes on by itself until the work has passed a real check, or someone
  // stops it. A first DONE only opens the review: the Bot must verify its own work with its tools
  // (functionality, responsive, graphics, menus, texts, errors), then a reviewer pass tries to
  // break the result; only a checked LGTM (or the end of the allowed rounds) closes the work.
  const saidDone = /^\s*DONE\s*$/m.test(lastAnswer);
  const lgtm = /^\s*LGTM\s*$/m.test(lastAnswer);
  const stopBecauseOfTime = (): boolean => {
    if (Date.now() - (persistRuns.get(botId)?.since ?? startedAt) <= PERSISTENT_MAX_MS) return false;
    persistRuns.delete(botId);
    appendRow(botId, 'notice', { type: 'notice', text: 'Persistent mode stopped after two hours. Ask again if it should go on.', tone: 'info' });
    emitBot(botId);
    return true;
  };
  const closeWork = () => {
    persistRuns.delete(botId);
    // Said out loud, so the person sees that persistent mode did its job and stopped on its own.
    appendRow(botId, 'notice', { type: 'notice', text: 'Persistent mode: the Bot judges the work finished.', tone: 'info' });
    emitBot(botId);
  };
  const openAudit = (run: PersistRun) => {
    run.phase = 'audit';
    run.audits += 1;
    run.auditProofs = 0;
    persistRuns.set(botId, run);
    if (run.audits === 1) {
      appendRow(botId, 'notice', { type: 'notice', text: 'Persistent mode: a reviewer pass looks for defects before closing.', tone: 'info' });
      emitBot(botId);
    }
    enqueue(botId, { type: 'system', text: PERSISTENT_AUDIT_PROMPT });
  };
  if (bot.persistent && !failed && !ctrl.signal.aborted) {
    const run = persistRuns.get(botId) ?? { since: startedAt, phase: 'work', verifies: 0, audits: 0, auditProofs: 0 };
    if (trigger.type === 'user') { run.since = startedAt; run.phase = 'work'; run.verifies = 0; run.audits = 0; run.auditProofs = 0; }
    const checked = turn.tools.length > 0;
    if (run.phase === 'audit') {
      if (lgtm && checked) closeWork();
      else if (lgtm) {
        // A reviewer that checked nothing is asked once more; after that its word is taken.
        if (run.auditProofs >= 1 || run.audits >= PERSISTENT_MAX_AUDITS) closeWork();
        else if (!stopBecauseOfTime()) {
          run.auditProofs += 1;
          persistRuns.set(botId, run);
          enqueue(botId, { type: 'system', text: PERSISTENT_AUDIT_PROMPT });
        }
      } else if (run.audits >= PERSISTENT_MAX_AUDITS) closeWork();
      else if (!stopBecauseOfTime()) {
        // The reviewer listed defects: back to work; the next DONE goes through the review again.
        run.phase = 'work';
        run.verifies = 0;
        persistRuns.set(botId, run);
        enqueue(botId, { type: 'system', text: PERSISTENT_FIX_PROMPT });
      }
    } else if (saidDone) {
      if (run.phase === 'verify' && checked) openAudit(run);
      else if (run.phase === 'verify' && !checked) {
        if (run.verifies >= PERSISTENT_MAX_VERIFY) openAudit(run);
        else if (!stopBecauseOfTime()) {
          run.verifies += 1;
          persistRuns.set(botId, run);
          enqueue(botId, { type: 'system', text: PERSISTENT_PROOF_PROMPT });
        }
      } else if (!stopBecauseOfTime()) {
        run.phase = 'verify';
        run.verifies = 1;
        persistRuns.set(botId, run);
        appendRow(botId, 'notice', { type: 'notice', text: 'Persistent mode: the Bot checks its work before closing.', tone: 'info' });
        emitBot(botId);
        enqueue(botId, { type: 'system', text: PERSISTENT_REVIEW_PROMPT });
      }
    } else {
      run.phase = 'work';
      persistRuns.set(botId, run);
      if (!stopBecauseOfTime()) enqueue(botId, { type: 'system', text: PERSISTENT_PROMPT });
    }
  } else {
    persistRuns.delete(botId);
  }
}
