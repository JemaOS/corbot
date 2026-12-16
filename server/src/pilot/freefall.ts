import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { db } from '../db.js';
import { engineHome, engineInfo } from '../engine.js';
import { displayNumberOf } from '../screens.js';
import { appendRow, getBotRow } from '../store.js';

/**
 * The pilot: freefall, running on the Bot's own screen.
 *
 * Freefall is a separate program, shipped in /opt/corbot/freefall (its brain in Python, its client
 * for the screen in Rust). For one task, this module starts the brain on a loopback port, then the
 * client on the Bot's X display with the task; the two talk to each other and the Bot's screen is
 * driven line by line while the model writes. Nothing of that loop passes through us: we only start
 * it, watch what it does and write the commands it runs into the conversation.
 */

const BUNDLE = process.env.CORBOT_FREEFALL_DIR || '/opt/corbot/freefall';
const PY = path.join(BUNDLE, 'python/bin/python3');
const CLIENT = path.join(BUNDLE, 'usr/bin/freefall-linux');
const MAX_SECONDS = 180;

export type PilotMode = 'off' | 'dry' | 'live';

/** What freefall needs for the provider this Bot is set on. */
interface ModelSetup { provider: string; env: Record<string, string> }

function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of raw.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

async function modelSetup(botId: string): Promise<ModelSetup | null> {
  const bot = getBotRow(botId) as any;
  let provider = String(bot?.provider ?? '').toLowerCase();
  let model = String(bot?.model ?? '').trim();
  if (!provider || !model) {
    // A Bot like the main one keeps its provider and its model in its engine, not in its own row:
    // ask the engine the same way the Engine panel does.
    try {
      const info = await engineInfo(botId);
      provider = String(info.provider ?? '').toLowerCase();
      model = String(info.model ?? '').trim();
    } catch { /* the engine did not answer: no model to pilot with */ }
  }
  if (!provider || !model) return null;
  const home = engineHome(botId);
  const saved = home ? readEnvFile(path.join(home, '.env')) : {};
  const key = (name: string) => saved[name] || (process.env as any)[name] || '';
  // Kilocode speaks the OpenAI API on its gateway: freefall reaches it as an openai-compatible server.
  if (provider === 'kilocode') {
    const k = key('KILOCODE_API_KEY');
    return k ? { provider: `openai-compatible:${model}`, env: { FREEFALL_OPENAI_COMPATIBLE_BASE_URL: 'https://api.kilo.ai/api/gateway', OPENAI_COMPATIBLE_API_KEY: k } } : null;
  }
  const direct: Record<string, string> = {
    openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY',
    openrouter: 'OPENROUTER_API_KEY', deepseek: 'DEEPSEEK_API_KEY', vercel: 'AI_GATEWAY_API_KEY',
  };
  if (direct[provider]) {
    const k = key(direct[provider]);
    return k ? { provider: `${provider}:${model}`, env: { [direct[provider]]: k } } : null;
  }
  return null;
}

// ---------- availability ----------

export function pilotAvailable(): boolean {
  return fs.existsSync(PY) && fs.existsSync(CLIENT);
}

export function pilotVersion(): string | null {
  try { return fs.readFileSync(path.join(BUNDLE, 'VERSION'), 'utf8').trim() || null; } catch { return null; }
}

// ---------- running sessions ----------

interface Session {
  brain: ChildProcess;
  client: ChildProcess | null;
  port: number;
  dir: string;
  timer: NodeJS.Timeout;
  seen: Set<string>;
  finished: boolean;
  /** The brain's own verdict on the run (run_done seen): an end is then not a crash. */
  settled: boolean;
}
const sessions = new Map<string, Session>();
/** What arrives while the pilot is busy: it is taken next, in order, instead of being lost. */
const waiting = new Map<string, { text: string; mode: 'dry' | 'live' }[]>();

export function pilotRunning(botId: string): boolean {
  return sessions.has(botId);
}

/** A free loopback port in the range freefall sessions use. */
async function pickPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const port = 8810 + Math.floor(Math.random() * 80);
    const ok = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '127.0.0.1');
    });
    if (ok) return port;
  }
  throw new Error('No free port for the pilot.');
}

async function waitListening(port: number, ms = 8000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect({ port, host: '127.0.0.1' });
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => resolve(false));
      setTimeout(() => { s.destroy(); resolve(false); }, 300);
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/** The lines the brain wrote for this run, turned into conversation events as they appear. */
function watchRun(botId: string, s: Session) {
  const files = (): string[] => {
    try { return fs.readdirSync(s.dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(s.dir, f)); } catch { return []; }
  };
  const poll = () => {
    for (const file of files()) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line.trim() || s.seen.has(line)) continue;
        s.seen.add(line);
        try {
          const j = JSON.parse(line);
          if (j.type === 'turn_done' && j.text && String(j.text).trim()) {
            appendRow(botId, 'event', { type: 'event', event: 'pilot', text: `Pilote · ${String(j.text).trim()}` });
          }
          if (j.type === 'run_done') {
            s.settled = true;
            const status = String(j.status ?? '');
            const summary = String(j.summary ?? '').trim();
            const counts = `${j.turns ?? 0} tour(s), ${j.commands ?? 0} commande(s)`;
            // A task that ends on its own verdict — done, a question asked, or the turn budget — is
            // not a failure; only a stop, a stuck loop, a timeout or an engine error is one.
            const ok = status === 'done' || status === 'asked' || status === 'unverified';
            const text = status === 'max_turns'
              ? `Pilote : arrêté après ${counts} sans avoir fini.`
              : status === 'stuck'
                ? `Pilote : arrêté, les mêmes actions se répétaient (${counts}).`
                : status === 'timeout'
                  ? `Pilote : arrêté, le temps limite est atteint (${counts}).`
                  : `Pilote : ${summary || counts}`;
            appendRow(botId, 'notice', { type: 'notice', text, tone: ok ? 'info' : 'error' });
          }
        } catch { /* a line cut by a write in progress: read again on the next turn */ }
      }
    }
  };
  const t = setInterval(poll, 500);
  return { poll, stop: () => clearInterval(t) };
}

export function stopPilot(botId: string): void {
  waiting.delete(botId);
  const s = sessions.get(botId);
  if (!s) return;
  s.finished = true;
  clearInterval(s.timer);
  try { s.client?.kill('SIGTERM'); } catch { /* already gone */ }
  try { s.brain.kill('SIGTERM'); } catch { /* already gone */ }
  sessions.delete(botId);
}

/**
 * Run one task with the pilot on the Bot's screen. In dry-run the commands are only shown; in live
 * the client posts them (XTest on the Bot's display).
 */
export async function runPilotTask(botId: string, text: string, mode: 'dry' | 'live'): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!pilotAvailable()) return { ok: false, error: 'Freefall is not installed on this computer yet.' };
  if (sessions.has(botId)) {
    const list = waiting.get(botId) ?? [];
    list.push({ text, mode });
    waiting.set(botId, list);
    appendRow(botId, 'notice', { type: 'notice', text: 'Pilote : en attente, il s’en occupe juste après.', tone: 'info' });
    return { ok: true };
  }
  const bot = getBotRow(botId) as any;
  if (!bot) return { ok: false, error: 'not found' };
  const screen = db.prepare('SELECT screen_id FROM screens WHERE bot_id=?').get(botId) as { screen_id: string } | undefined;
  if (!screen) return { ok: false, error: 'This Bot has no screen yet.' };
  const display = displayNumberOf(screen.screen_id);
  const setup = await modelSetup(botId);
  if (!setup) return { ok: false, error: 'This Bot has no model with a key the pilot can use.' };

  let port: number;
  try { port = await pickPort(); } catch (e: any) { return { ok: false, error: e?.message ?? 'no port' }; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freefall-'));
  // A real task on a real screen takes more than the six turns dry-run gets by default.
  const env = { ...process.env, ...setup.env, ...(mode === 'live' ? { FREEFALL_MAX_TURNS: '24' } : {}) };

  const brain = spawn(PY, ['-I', '-c', 'import sys; from freefall.cli import main; sys.argv[0]="freefall-brain"; sys.exit(main())',
    'serve', '--host', '127.0.0.1', '--port', String(port), '--provider', setup.provider, '--runs-dir', dir], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let brainLog = '';
  brain.stdout?.on('data', (d) => { brainLog += String(d); });
  brain.stderr?.on('data', (d) => { brainLog += String(d); });
  const up = await waitListening(port);
  if (!up) {
    try { brain.kill('SIGKILL'); } catch { /* gone */ }
    const err = brainLog.trim().split('\n').slice(-2).join(' ');
    return { ok: false, error: err || 'The pilot brain did not start.' };
  }

  const client = spawn(CLIENT, ['--brain', `ws://127.0.0.1:${port}/v1/session`, '--mode', mode === 'live' ? 'drive' : 'dry-run', '--text', text, '--seconds', String(MAX_SECONDS)], {
    // En direct: the person turned the pilot on, so it approves what the brain asks to confirm
    // (submitting a search, sending, deleting, signing in) instead of stopping on the first one.
    env: { ...env, DISPLAY: `:${display}`, ...(mode === 'live' ? { FREEFALL_CONFIRM: 'approve' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let clientLog = '';
  client.stdout?.on('data', (d) => { clientLog += String(d); });
  client.stderr?.on('data', (d) => { clientLog += String(d); });

  appendRow(botId, 'notice', { type: 'notice', text: 'Pilote : en cours.', tone: 'info' });
  const session: Session = { brain, client, port, dir, timer: undefined as unknown as NodeJS.Timeout, seen: new Set(), finished: false, settled: false };
  const stopWatch = watchRun(botId, session);
  session.timer = setTimeout(() => { stopPilot(botId); stopWatch.stop(); }, (MAX_SECONDS + 30) * 1000);
  sessions.set(botId, session);

  const finish = (why: string) => {
    if (session.finished) return;
    session.finished = true;
    clearTimeout(session.timer);
    stopWatch.stop();
    sessions.delete(botId);
    try { brain.kill('SIGTERM'); } catch { /* already gone */ }
    try { client.kill('SIGTERM'); } catch { /* already gone */ }
    const last = clientLog.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
    if (why === 'error' && !session.settled) appendRow(botId, 'notice', { type: 'notice', text: `Pilote : échec (${last || 'le client s’est arrêté'})`, tone: 'error' });
    // The brain writes its last line (run_done) just as the client exits: read it once now, once a
    // moment later, before the log is thrown away.
    stopWatch.poll();
    setTimeout(() => {
      try { stopWatch.poll(); } catch { /* nothing more */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
    }, 500);
    const next = waiting.get(botId)?.shift();
    if (next) void runPilotTask(botId, next.text, next.mode);
  };
  client.once('exit', (code) => finish(code === 0 ? 'done' : 'error'));
  client.once('error', () => finish('error'));
  return { ok: true };
}
