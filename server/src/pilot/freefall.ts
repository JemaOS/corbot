import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { db } from '../db.js';
import { engineHome, engineInfo, localServer } from '../engine.js';
import { addBotScreenChangeHook, assertScreenOwned, botScreenRow } from '../computer.js';
import { displayNumberOf, screens } from '../screens.js';
import { xauthFileForDisplay } from '../sandbox.js';
import { LiveClient, liveSetup } from './live.js';
import { appendRow, getBotRow, setLive } from '../store.js';
import { env as serverEnv } from '../env.js';
import { mcpToken } from '../engine.js';
import { pilotContextFile } from './context.js';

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

export type PilotMode = 'off' | 'live';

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

type ModelSetupResult = { ok: true; setup: ModelSetup } | { ok: false; error: string };

/**
 * Does a PolyStrata server's model read images? A server started without its vision encoder marks
 * its models text-only and says so on /health. null when the server does not tell.
 */
async function strataModelVision(origin: string, model: string): Promise<boolean | null> {
  try {
    const r = await fetch(`${origin}/api/models`, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const data: any = await r.json();
      const found = (Array.isArray(data?.models) ? data.models : []).find((m: any) => String(m?.id) === model);
      if (found && found.multimodal === false) return false;
    }
  } catch { /* not a PolyStrata server */ }
  try {
    const r = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const data: any = await r.json();
      if (data && data.images === false) return false;
    }
  } catch { /* no health route */ }
  return null;
}

export async function modelSetup(botId: string): Promise<ModelSetupResult> {
  const noModel: ModelSetupResult = { ok: false, error: 'This Bot has no model with a key the pilot can use.' };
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
  if (!provider || !model) return noModel;
  const home = engineHome(botId);
  const saved = home ? readEnvFile(path.join(home, '.env')) : {};
  const key = (name: string) => saved[name] || (process.env as any)[name] || '';
  // Kilocode speaks the OpenAI API on its gateway: freefall reaches it as an openai-compatible server.
  if (provider === 'kilocode') {
    const k = key('KILOCODE_API_KEY');
    return k
      ? { ok: true, setup: { provider: `openai-compatible:${model}`, env: { FREEFALL_OPENAI_COMPATIBLE_BASE_URL: 'https://api.kilo.ai/api/gateway', OPENAI_COMPATIBLE_API_KEY: k } } }
      : noModel;
  }
  const direct: Record<string, string> = {
    openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY',
    openrouter: 'OPENROUTER_API_KEY', deepseek: 'DEEPSEEK_API_KEY', vercel: 'AI_GATEWAY_API_KEY',
  };
  if (direct[provider]) {
    const k = key(direct[provider]);
    return k ? { ok: true, setup: { provider: `${provider}:${model}`, env: { [direct[provider]]: k } } } : noModel;
  }
  // A model server that runs on a machine (PolyStrata, Ollama, vLLM, LM Studio…): freefall reaches it
  // as an openai-compatible endpoint, at the address saved in the Bot's engine settings.
  const local = localServer(botId, provider);
  if (local) {
    const base = local.url.replace(/\/+$/, '');
    const origin = base.replace(/\/v1$/i, '');
    const url = /\/v1$/i.test(base) ? base : `${base}/v1`;
    // The pilot drives the screen from screenshots: a text-only model cannot. PolyStrata says when
    // it runs without its vision encoder, so say it plainly instead of failing on the first capture.
    if (provider === 'strata') {
      const vision = await strataModelVision(origin, model);
      if (vision === false) {
        return { ok: false, error: `The model ${model} does not read images: the pilot needs to see the screen. Start Strata with its vision encoder, or pick a model that reads images.` };
      }
    }
    const env: Record<string, string> = {
      FREEFALL_OPENAI_COMPATIBLE_BASE_URL: url,
      OPENAI_COMPATIBLE_API_KEY: local.key || 'local',
    };
    // The server may answer on this machine's bridge (http://10.x…): freefall accepts plain http once
    // told this link is trusted — it is the same address the Bot's own agent already uses.
    if (/^http:\/\//i.test(url)) env.FREEFALL_ALLOW_CLEARTEXT_BASE_URL = '1';
    return { ok: true, setup: { provider: `openai-compatible:${model}`, env } };
  }
  return noModel;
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
  stopWatch: () => void;
  seen: Set<string>;
  finished: boolean;
  /** The brain's own verdict on the run (run_done seen): an end is then not a crash. */
  settled: boolean;
  /** Live (realtime) run: the client is this app talking freefall's session protocol. */
  live?: boolean;
  /** Set when the live session reached its time limit. */
  timedOut?: boolean;
  /** One more step began: the task's live line says what the Pilot is doing right now. */
  onStep?: (text: string) => void;
}

const liveIdle = { isRunning: false, activity: null, awaiting: null, startedAt: null, caption: null, steps: 0, task: null } as const;
/** What the Pilot puts under its Bot's name while a task runs: the task itself, and the step under way. */
function livePilot(botId: string, task: string, step: string, startedAt: number, steps: number): void {
  setLive(botId, {
    isRunning: true, startedAt, awaiting: null, caption: null, task: task.replace(/\s+/g, ' ').trim().slice(0, 200), steps,
    activity: { kind: 'piloting', detail: step.replace(/\s+/g, ' ').trim().slice(0, 110), since: Date.now() },
  });
}
const sessions = new Map<string, Session>();
/** What arrives while the pilot is busy: it is taken next, in order, instead of being lost. */
const waiting = new Map<string, string[]>();
/**
 * Bots whose task is still starting (waiting for the model, a port or the brain to listen), with
 * the epoch it started in. A message in that window queues instead of starting a second brain.
 */
const starting = new Map<string, number>();
/**
 * Bumped whenever the pilot is turned off. A task that is still starting compares it after each
 * wait, so a run begun before the switch went off never comes to life after it.
 */
const epochs = new Map<string, number>();
const epochOf = (botId: string) => epochs.get(botId) ?? 0;

export function pilotRunning(botId: string): boolean {
  return sessions.has(botId) || starting.has(botId);
}

/** SIGTERM, then SIGKILL if the process is still there a moment later. */
function stopProcess(p: ChildProcess | null | undefined): void {
  if (!p || p.exitCode !== null || p.signalCode !== null) return;
  try { p.kill('SIGTERM'); } catch { /* already gone */ }
  const t = setTimeout(() => {
    if (p.exitCode === null && p.signalCode === null) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  }, 1500);
  t.unref();
}

/** Remove the run's temp dir now and once more after the brain had time to go (it writes its log once more on the way out). */
function removeDir(dir: string): void {
  const once = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing more to do */ } };
  once();
  const t = setTimeout(once, 1500);
  t.unref();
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
            const shown = String(j.text).trim();
            appendRow(botId, 'event', { type: 'event', event: 'pilot', text: `Pilot · ${shown.length > 400 ? `${shown.slice(0, 400)}…` : shown}` });
            s.onStep?.(shown.split('\n')[0]);
          }
          if (j.type === 'tool_done') {
            const name = String(j.name ?? 'tool');
            const ok = j.ok === true;
            const out = String(j.text ?? '').replace(/\s+/g, ' ').trim();
            const brief = out.length > 110 ? `${out.slice(0, 110)}…` : out;
            appendRow(botId, 'event', { type: 'event', event: 'pilot', text: `Pilot · ${name}${ok ? ' →' : ' (failed)'}${brief ? ` ${brief}` : ''}` });
            s.onStep?.(name);
          }
          if (j.type === 'run_done') {
            s.settled = true;
            const status = String(j.status ?? '');
            const summary = String(j.summary ?? '').trim();
            const counts = `${j.turns ?? 0} turn(s), ${j.commands ?? 0} command(s)`;
            // A task that ends on its own verdict — done, a question asked, or the turn budget — is
            // not a failure; only a stop, a stuck loop, a timeout or an engine error is one.
            const ok = status === 'done' || status === 'asked' || status === 'unverified';
            const text = status === 'max_turns'
              ? `Pilot: stopped after ${counts} without finishing.`
              : status === 'stuck'
                ? `Pilot: stopped, the same actions kept repeating (${counts}).`
                : status === 'timeout'
                  ? `Pilot: stopped, the time limit is reached (${counts}).`
                  : `Pilot: ${summary || counts}`;
            appendRow(botId, 'notice', { type: 'notice', text, tone: ok ? 'info' : 'error' });
          }
        } catch { /* a line cut by a write in progress: read again on the next turn */ }
      }
    }
  };
  const t = setInterval(poll, 500);
  return { poll, stop: () => clearInterval(t) };
}

/**
 * Pilot processes left over from a previous run of the app: the service keeps its children across a
 * restart (KillMode=process), so a brain and its client can still be driving a screen while the new
 * app believes no pilot is running. Called once at start.
 */
export function sweepOrphanPilots(): void {
  const brainExe = path.join(BUNDLE, 'python/bin/python3');
  const clientExe = path.join(BUNDLE, 'usr/bin/freefall-linux');
  try {
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
      let cmd = '';
      try { cmd = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { continue; }
      const ours = (cmd.includes(brainExe) && cmd.includes('freefall-brain')) || cmd.includes(clientExe);
      if (!ours) continue;
      try { process.kill(Number(name), 'SIGKILL'); } catch { /* gone */ }
    }
  } catch { /* no /proc */ }
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (/^freefall-[A-Za-z0-9]{6}$/.test(name)) { try { fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true }); } catch { /* temp dir */ } }
    }
  } catch { /* nothing to clean */ }
}

/** Stop every pilot task now (the app is going down). */
export function stopAllPilots(): void {
  for (const botId of [...sessions.keys()]) stopPilot(botId);
}

export function stopPilot(botId: string): void {
  epochs.set(botId, epochOf(botId) + 1);
  waiting.delete(botId);
  const s = sessions.get(botId);
  if (!s) return;
  s.finished = true;
  clearTimeout(s.timer);
  s.stopWatch();
  sessions.delete(botId);
  stopProcess(s.client);
  stopProcess(s.brain);
  removeDir(s.dir);
  setLive(botId, liveIdle);
}

/**
 * Run one task with the pilot on the Bot's screen: the client posts the commands (XTest on the
 * Bot's display).
 */
// A pilot drives its screen directly; stop it when the Bot loses or changes that screen.
addBotScreenChangeHook((botId) => { stopPilot(botId); });

export async function runPilotTask(botId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!pilotAvailable()) return { ok: false, error: 'Freefall is not installed on this computer yet.' };
  const bot = getBotRow(botId) as any;
  if (!bot) return { ok: false, error: 'not found' };
  // Turned off: nothing starts and nothing queues (a message sent a moment before the switch is
  // dropped quietly, not answered by the pilot the person just disabled).
  if (bot.pilot !== 'live') return { ok: true };
  const epoch = epochOf(botId);
  const cancelled = () => epochOf(botId) !== epoch || (getBotRow(botId) as any)?.pilot !== 'live';
  if (sessions.has(botId) || starting.get(botId) === epoch) {
    const list = waiting.get(botId) ?? [];
    list.push(text);
    waiting.set(botId, list);
    appendRow(botId, 'notice', { type: 'notice', text: 'Pilot: waiting, it takes it right after.', tone: 'info' });
    return { ok: true };
  }
  starting.set(botId, epoch);
  let handed = false;
  try {
    const screen = botScreenRow(bot.user_id, botId);
    if (!screen) return { ok: false, error: 'This Bot has no screen yet.' };
    assertScreenOwned(bot.user_id, botId, screen.screen_id);
    const display = displayNumberOf(screen.screen_id);
    // Live mode: freefall's realtime session (a Live model watching the streamed screen) instead
    // of the turn-by-turn planner. Same brain, and this app is its client (LiveClient).
    if (bot.pilot_live) {
      const live = liveSetup(botId);
      if (cancelled()) return { ok: true };
      if (!live) return { ok: false, error: 'Live needs a realtime model key: add a Gemini, OpenAI or Qwen (Alibaba Cloud) key to this Bot\'s engine. The Qwen model chosen under Kilo Code is a chat model, not the realtime API.' };
      let brainProvider = 'fake:fixture';
      let plannerEnv: Record<string, string> = {};
      const planner = await modelSetup(botId);
      if (planner.ok) { brainProvider = planner.setup.provider; plannerEnv = planner.setup.env; }
      if (cancelled()) return { ok: true };
      let port: number;
      try { port = await pickPort(); } catch (e: any) { return { ok: false, error: e?.message ?? 'no port' }; }
      if (cancelled()) return { ok: true };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freefall-'));
      const env = { ...process.env, ...plannerEnv, ...live.env };
      const brain = spawn(PY, ['-I', '-c', 'import sys; from freefall.cli import main; sys.argv[0]="freefall-brain"; sys.exit(main())',
        'serve', '--host', '127.0.0.1', '--port', String(port), '--provider', brainProvider, '--runs-dir', dir], {
        env, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let brainLog = '';
      brain.stdout?.on('data', (d) => { brainLog += String(d); });
      brain.stderr?.on('data', (d) => { brainLog += String(d); });
      const up = await waitListening(port);
      if (!up) {
        try { brain.kill('SIGKILL'); } catch { /* gone */ }
        removeDir(dir);
        const err = brainLog.trim().split('\n').slice(-2).join(' ');
        return { ok: false, error: err || 'The pilot brain did not start.' };
      }
      if (cancelled()) { stopProcess(brain); removeDir(dir); return { ok: true }; }
      const scr = await screens.get(screen.screen_id).catch(() => null);
      const liveClient = new LiveClient({
        port, userId: bot.user_id, botId, screenId: screen.screen_id, display, width: scr?.width ?? 1440, height: scr?.height ?? 900, task: text, provider: live.spec,
      });
      const session: Session = { brain, client: null, port, dir, timer: setTimeout(() => {}, 0), stopWatch: () => liveClient.stop('stopped'), seen: new Set(), finished: false, settled: true, live: true };
      clearTimeout(session.timer);
      sessions.set(botId, session);
      starting.delete(botId);
      handed = true;
      appendRow(botId, 'notice', { type: 'notice', text: 'Pilot: live session running.', tone: 'info' });
      const liveStartedAt = Date.now();
      let liveSteps = 0;
      session.onStep = (step) => { liveSteps += 1; livePilot(botId, text, step, liveStartedAt, liveSteps); };
      livePilot(botId, text, '', liveStartedAt, 0);
      const finishLive = (why: 'ended' | 'error' | 'stopped', error?: string) => {
        if (session.finished) return;
        session.finished = true;
        if (limitTimer) clearTimeout(limitTimer);
        liveClient.stop(why, error);
        if (sessions.get(botId) === session) sessions.delete(botId);
        stopProcess(brain);
        removeDir(dir);
        if (why === 'error') appendRow(botId, 'notice', { type: 'notice', text: `Pilot: failed (${error || 'live session'})`, tone: 'error' });
        else if (why !== 'stopped') {
          appendRow(botId, 'notice', { type: 'notice', text: session.timedOut ? 'Pilot: stopped, the time limit is reached.' : 'Pilot: live session ended.', tone: 'info' });
        }
        const next = waiting.get(botId)?.shift();
        if (next) void runPilotTask(botId, next);
        else setLive(botId, liveIdle);
      };
      liveClient.onEvent = (line) => {
        appendRow(botId, 'event', { type: 'event', event: 'pilot', text: `Pilot · ${line.length > 400 ? `${line.slice(0, 400)}…` : line}` });
        session.onStep?.(line);
      };
      liveClient.onDone = (why, error) => finishLive(why, error);
      let limitTimer: NodeJS.Timeout | undefined = setTimeout(() => {
        session.timedOut = true;
        liveClient.stop('stopped');
      }, MAX_SECONDS * 1000);
      limitTimer.unref();
      try {
        await liveClient.start();
      } catch (e: any) {
        finishLive('error', String(e?.message ?? e));
      }
      return { ok: true };
    }

    const setupResult = await modelSetup(botId);
    if (cancelled()) return { ok: true };
    if (!setupResult.ok) return { ok: false, error: setupResult.error };
    const setup = setupResult.setup;

    let port: number;
    try { port = await pickPort(); } catch (e: any) { return { ok: false, error: e?.message ?? 'no port' }; }
    if (cancelled()) return { ok: true };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freefall-'));
    // The team app's context (skills, connected apps, Library, tools) and the endpoint the brain
    // calls tools on: the same access the Bot's Hermes agent has.
    const contextFile = await pilotContextFile(botId, dir);
    if (cancelled()) {
      removeDir(dir);
      return { ok: true };
    }
    // A real task on a real screen takes more than the six turns freefall gets by default.
    const env = {
      ...process.env, ...setup.env, FREEFALL_MAX_TURNS: '24',
      FREEFALL_CORBOT_MCP_URL: `http://127.0.0.1:${serverEnv.port}/mcp/${botId}`,
      FREEFALL_CORBOT_MCP_TOKEN: mcpToken(botId),
      ...(contextFile ? { FREEFALL_CORBOT_PROMPT_FILE: contextFile } : {}),
    };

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
      removeDir(dir);
      const err = brainLog.trim().split('\n').slice(-2).join(' ');
      return { ok: false, error: err || 'The pilot brain did not start.' };
    }
    if (cancelled()) {
      stopProcess(brain);
      removeDir(dir);
      return { ok: true };
    }

    const client = spawn(CLIENT, ['--brain', `ws://127.0.0.1:${port}/v1/session`, '--mode', 'drive', '--text', text, '--seconds', String(MAX_SECONDS)], {
      // The person turned the pilot on, so it approves what the brain asks to confirm (submitting a
      // search, sending, deleting, signing in) instead of stopping on the first one.
      env: { ...env, DISPLAY: `:${display}`, XAUTHORITY: xauthFileForDisplay(display), FREEFALL_CONFIRM: 'approve' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let clientLog = '';
    client.stdout?.on('data', (d) => { clientLog += String(d); });
    client.stderr?.on('data', (d) => { clientLog += String(d); });

    const session: Session = { brain, client, port, dir, timer: undefined as unknown as NodeJS.Timeout, stopWatch: () => {}, seen: new Set(), finished: false, settled: false };
    const stopWatch = watchRun(botId, session);
    session.stopWatch = stopWatch.stop;
    session.timer = setTimeout(() => stopPilot(botId), (MAX_SECONDS + 30) * 1000);
    sessions.set(botId, session);
    starting.delete(botId);
    handed = true;
    appendRow(botId, 'notice', { type: 'notice', text: 'Pilot: running.', tone: 'info' });
    const startedAt = Date.now();
    let steps = 0;
    session.onStep = (step) => { steps += 1; livePilot(botId, text, step, startedAt, steps); };
    livePilot(botId, text, '', startedAt, 0);

    const finish = (why: string) => {
      if (session.finished) return;
      session.finished = true;
      clearTimeout(session.timer);
      stopWatch.stop();
      if (sessions.get(botId) === session) sessions.delete(botId);
      stopProcess(brain);
      stopProcess(client);
      const last = clientLog.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
      // The brain writes its last line (run_done) just as the client exits: read it once now, once a
      // moment later, before the log is thrown away.
      stopWatch.poll();
      // Only call it a failure when no verdict has come: a run that ends on its own verdict (done,
      // stuck, timeout...) gets its notice from run_done, never the two together.
      if (why === 'error') {
        const check = setTimeout(() => {
          if (!session.settled) appendRow(botId, 'notice', { type: 'notice', text: `Pilot: failed (${last || 'the client stopped'})`, tone: 'error' });
        }, 600);
        check.unref();
      }
      setTimeout(() => {
        try { stopWatch.poll(); } catch { /* nothing more */ }
        removeDir(dir);
      }, 500);
      const next = waiting.get(botId)?.shift();
      if (next) void runPilotTask(botId, next);
      else setLive(botId, liveIdle);
    };
    client.once('exit', (code) => finish(code === 0 ? 'done' : 'error'));
    client.once('error', () => finish('error'));
    return { ok: true };
  } finally {
    if (!handed && starting.get(botId) === epoch) starting.delete(botId);
  }
}
