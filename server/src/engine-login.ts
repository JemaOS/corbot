import { spawn, type ChildProcess } from 'node:child_process';
import { env } from './env.js';
import { primaryOsUser } from './sandbox.js';
import { syncProviderAuth } from './engine.js';
import { newId } from './lib/ids.js';

/**
 * Signing in to a provider's subscription (Claude, ChatGPT, Grok…) without using a Bot's screen.
 *
 * Hermes does the OAuth itself through `hermes auth add <provider> --type oauth --no-browser`; its
 * output is followed here and shown in a modal of the app: the sign-in URL (and the device code when
 * there is one), and whatever the command asks back is typed in the modal. The tokens land in the main
 * agent home and are then copied to every Bot of the account (syncProviderAuth).
 */

export type LoginStatus = 'starting' | 'waiting' | 'success' | 'error' | 'cancelled';

export interface LoginState {
  id: string;
  provider: string;
  status: LoginStatus;
  /** Sign-in page to open in the person's browser, when Hermes printed one. */
  url: string | null;
  /** User code of a device flow (enter it on the sign-in page), when Hermes printed one. */
  code: string | null;
  /** What Hermes printed, cleaned of terminal escapes, newest at the end. */
  log: string;
  error: string | null;
  startedAt: number;
}

interface Run { state: LoginState; userId: string; child: ChildProcess; timer: NodeJS.Timeout }
const runs = new Map<string, Run>();
const KEEP_MS = 10 * 60_000;
const LOGIN_MAX_MS = 10 * 60_000;
const MAX_LOG = 6000;

/** Terminal colours and carriage returns off, so the text reads as plain lines in the modal. */
const cleanOut = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');

function parseHints(text: string): { url: string | null; code: string | null } {
  const urls = text.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
  let url: string | null = null;
  for (const u of urls) {
    const trimmed = u.replace(/[).,;:]+$/, '');
    if (!url && !/\.(png|jpg|jpeg|svg|gif|ico)(\?|$)/i.test(trimmed)) url = trimmed;
  }
  const m = /\b(?:code|user[- ]?code|one[- ]?time code)\b[^A-Za-z0-9]{0,6}([A-Za-z0-9][A-Za-z0-9-]{3,30})/i.exec(text);
  let code: string | null = m ? m[1] : null;
  if (code && url && url.includes(code)) code = null;
  return { url, code };
}

function prune(): void {
  const now = Date.now();
  for (const [id, r] of runs) {
    const done = r.state.status !== 'starting' && r.state.status !== 'waiting';
    if (done && now - r.state.startedAt > KEEP_MS) runs.delete(id);
  }
}

function simplify(state: LoginState): LoginState {
  return { ...state, log: state.log.slice(-MAX_LOG) };
}

/** Start a subscription sign-in for this provider (one at a time per provider and account). */
export function startProviderLogin(userId: string, provider: string): { id: string } {
  prune();
  for (const r of runs.values()) {
    if (r.userId === userId && r.state.provider === provider && (r.state.status === 'starting' || r.state.status === 'waiting')) {
      try { r.child.kill('SIGTERM'); } catch { /* gone */ }
      r.state.status = 'cancelled';
      clearTimeout(r.timer);
    }
  }
  const id = newId('lgn');
  const state: LoginState = { id, provider, status: 'starting', url: null, code: null, log: '', error: null, startedAt: Date.now() };
  const primary = primaryOsUser();
  const child = spawn(env.hermesBin, ['auth', 'add', provider, '--type', 'oauth', '--no-browser'], {
    ...(primary ? { uid: primary.uid, gid: primary.gid } : {}),
    env: { ...process.env, HERMES_HOME: env.hermesHome, HOME: primary ? env.hermesHome : process.env.HOME ?? '/root', NO_COLOR: '1', TERM: 'dumb' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const onData = (chunk: Buffer | string) => {
    if (state.status === 'success' || state.status === 'error' || state.status === 'cancelled') return;
    const text = cleanOut(String(chunk));
    state.log = (state.log + text).slice(-MAX_LOG * 2);
    const hints = parseHints(state.log);
    if (hints.url) state.url = hints.url;
    if (hints.code) state.code = hints.code;
    state.status = 'waiting';
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  child.once('error', (e) => {
    if (state.status === 'cancelled') return;
    state.status = 'error';
    state.error = String(e?.message ?? e).slice(0, 300);
    clearTimeout(run.timer);
  });
  child.once('exit', (code, signal) => {
    clearTimeout(run.timer);
    if (state.status === 'cancelled') return;
    if (code === 0) {
      state.status = 'success';
      try { syncProviderAuth(userId, provider); } catch { /* the main home still has it */ }
      return;
    }
    state.status = 'error';
    const tail = state.log.trim().split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' · ');
    state.error = tail || `Hermes stopped the sign-in (${signal ?? `code ${code}`}).`;
  });
  const timer = setTimeout(() => {
    if (state.status !== 'starting' && state.status !== 'waiting') return;
    state.status = 'error';
    state.error = 'The sign-in took too long and was stopped.';
    try { child.kill('SIGTERM'); } catch { /* gone */ }
  }, LOGIN_MAX_MS);
  timer.unref();
  const run: Run = { state, userId, child, timer };
  runs.set(id, run);
  return { id };
}

/** The state of a sign-in, when it belongs to this account. */
export function providerLoginState(userId: string, id: string): LoginState | null {
  const r = runs.get(id);
  if (!r || r.userId !== userId) return null;
  return simplify(r.state);
}

/** Something Hermes asked for (a pasted code, a choice): send it to the command's input. */
export function providerLoginInput(userId: string, id: string, text: string): boolean {
  const r = runs.get(id);
  if (!r || r.userId !== userId) return false;
  if (r.state.status !== 'waiting' && r.state.status !== 'starting') return false;
  try { r.child.stdin?.write(`${text}\n`); return true; } catch { return false; }
}

/** Stop a sign-in that is still waiting. */
export function cancelProviderLogin(userId: string, id: string): boolean {
  const r = runs.get(id);
  if (!r || r.userId !== userId) return false;
  if (r.state.status === 'success' || r.state.status === 'error' || r.state.status === 'cancelled') return false;
  r.state.status = 'cancelled';
  clearTimeout(r.timer);
  try { r.child.kill('SIGTERM'); } catch { /* gone */ }
  return true;
}
