import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { engineHome } from '../engine.js';
import { assertScreenOwned } from '../computer.js';
import { xauthFileForDisplay } from '../sandbox.js';
import { screens } from '../screens.js';

/**
 * The pilot in live mode: freefall's realtime session (a Live model that watches the screen as
 * streamed frames and acts through the same Freefall command lines). This module is the client
 * side of that session: it speaks freefall's WebSocket protocol to the brain on loopback, streams
 * the Bot's display as JPEG frames, and plays the commands the realtime model asks for on the
 * display with xdotool. The brain runs from freefall.ts, like in the turn-by-turn mode.
 */

/** The realtime provider live mode can use on this Bot, and the key to give the brain. */
export function liveSetup(botId: string): { spec: string; env: Record<string, string> } | null {
  const home = engineHome(botId);
  const saved: Record<string, string> = {};
  try {
    const raw = home ? fs.readFileSync(path.join(home, '.env'), 'utf8') : '';
    for (const line of raw.split('\n')) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      saved[m[1]] = v;
    }
  } catch { /* no engine env */ }
  const key = (name: string) => String(saved[name] || (process.env as any)[name] || '').trim();
  // Tests and offline checks can force any live spec (e.g. freefall's scripted fake backend).
  const forced = process.env.CORBOT_PILOT_LIVE_PROVIDER;
  if (forced) {
    const env: Record<string, string> = {};
    for (const n of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'DASHSCOPE_API_KEY']) if (key(n)) env[n] = key(n);
    return { spec: forced, env };
  }
  const gemini = key('GEMINI_API_KEY') || key('GOOGLE_API_KEY');
  if (gemini) {
    return {
      spec: 'gemini-live:gemini-4-live',
      env: { GEMINI_API_KEY: gemini, ...(key('GOOGLE_API_KEY') ? { GOOGLE_API_KEY: key('GOOGLE_API_KEY') } : {}) },
    };
  }
  const openai = key('OPENAI_API_KEY');
  if (openai) return { spec: 'openai-realtime:gpt-realtime-2.1', env: { OPENAI_API_KEY: openai } };
  const dashscope = key('DASHSCOPE_API_KEY');
  if (dashscope) return { spec: 'qwen:qwen3.8-omni-flash-realtime', env: { DASHSCOPE_API_KEY: dashscope } };
  return null;
}

interface WireCommand { cmd_id: string; line: string }

export interface LiveClientOptions {
  port: number;
  userId: string;
  botId: string;
  screenId: string;
  display: number;
  width: number;
  height: number;
  task: string;
  provider: string;
}

const KEYMAP: Record<string, string> = {
  enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: 'space',
  backspace: 'BackSpace', delete: 'Delete', del: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', insert: 'Insert', cmd: 'super', command: 'super',
  meta: 'super', super: 'super', win: 'super', windows: 'super', ctrl: 'ctrl', control: 'ctrl', alt: 'alt',
  option: 'alt', shift: 'shift', plus: 'plus',
};
const keyName = (k: string) => KEYMAP[k.toLowerCase()] ?? (k.length === 1 ? k : k.toLowerCase());
const BUTTON: Record<string, string> = { left: '1', middle: '2', right: '3' };

function unquote(s: string): string {
  const t = s.trim();
  const q = t[0];
  if ((q !== '"' && q !== "'") || t.length < 2 || t[t.length - 1] !== q) return t;
  let out = '';
  for (let i = 1; i < t.length - 1; i++) {
    const c = t[i];
    if (c !== '\\') { out += c; continue; }
    const n = t[++i];
    if (n === 'n') out += '\n';
    else if (n === 't') out += '\t';
    else if (n === '"' || n === "'" || n === '\\') out += n;
    else if (n !== undefined) out += '\\' + n;
  }
  return out;
}

function combo(rest: string): string[] {
  if (!rest.includes('+')) {
    const first = rest.split(/[\s,]+/).filter(Boolean)[0];
    if (!first) throw new Error('missing key');
    return [keyName(first)];
  }
  let text = rest.replace(/\s+/g, '').toLowerCase();
  const tailPlus = text.endsWith('++');
  let keys = text.split('+');
  if (tailPlus) { keys = keys.slice(0, -2); keys.push('+'); }
  if (keys.some((k) => !k)) throw new Error('empty key in combo');
  return keys.map((k) => (k === '+' ? 'plus' : keyName(k)));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LiveClient {
  private ws!: WebSocket;
  private opts: LiveClientOptions;
  private t0 = Date.now();
  private evt = 0;
  private session: string | null = null;
  private seq = 0;
  private fps = 1;
  private frameTimer: NodeJS.Timeout | undefined;
  private capturing = false;
  private queue: WireCommand[] = [];
  private draining: Promise<void> | null = null;
  private heldKeys = new Set<string>();
  private heldButtons = new Set<string>();
  private stopped = false;
  private doneSent = false;
  private startedAt = Date.now();
  /** A line for the conversation (what the realtime model said, shown on screen). */
  onEvent: (text: string) => void = () => {};
  /** The session ended on its own, failed, or was stopped. */
  onDone: (why: 'ended' | 'error' | 'stopped', error?: string) => void = () => {};

  constructor(opts: LiveClientOptions) {
    this.opts = opts;
  }

  private now(): number { return (Date.now() - this.t0) / 1000; }

  private send(type: string, data: Record<string, unknown>): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.evt += 1;
    const env = {
      type,
      id: `evt_${this.evt.toString(16).padStart(16, '0')}`,
      ts: this.now(),
      ...(this.session ? { session: this.session } : {}),
      data,
    };
    this.ws.send(JSON.stringify(env));
  }

  /** Connect and open the live session. Resolves once the connection is made; events flow after. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.opts.port}/v1/session`);
      this.ws = ws;
      let opened = false;
      const timer = setTimeout(() => {
        if (!opened) { try { ws.terminate(); } catch { /* gone */ } reject(new Error('the live session did not answer')); }
      }, 8000);
      ws.on('open', () => {
        opened = true;
        clearTimeout(timer);
        this.send('session.create', {
          client: 'corbot-pilot-live',
          displays: [{ id: this.opts.display, width_pt: this.opts.width, height_pt: this.opts.height, scale: 1, origin: [0, 0] }],
          modes: ['dry-run', 'drive'],
          mode: 'drive',
          input_backend: 'xtest',
          capabilities: ['live'],
          drive_consent: true,
          platform: 'linux',
        });
        resolve();
      });
      ws.on('message', (raw, binary) => {
        if (binary) return;
        try { this.handle(JSON.parse(String(raw))); } catch (e: any) { this.finish('error', `live client: ${String(e?.message ?? e).slice(0, 160)}`); }
      });
      ws.on('error', (e: any) => {
        if (!opened) { clearTimeout(timer); reject(new Error(String(e?.message ?? e))); }
        else this.finish('error', `live connection lost: ${String(e?.message ?? e).slice(0, 160)}`);
      });
      ws.on('close', () => { if (!this.stopped) this.finish('ended'); });
    });
  }

  /** Stop the session now (time limit reached, user turned the pilot off, or the brain went away). */
  stop(why: 'ended' | 'error' | 'stopped' = 'stopped', error?: string): void {
    this.finish(why, error, true);
  }

  private finish(why: 'ended' | 'error' | 'stopped', error?: string, quiet = false): void {
    if (this.doneSent) return;
    this.doneSent = true;
    this.stopped = quiet;
    if (this.frameTimer) { clearInterval(this.frameTimer); this.frameTimer = undefined; }
    this.releaseHeld();
    try { this.ws?.close(); } catch { /* already closed */ }
    this.onDone(why, error);
  }

  private handle(event: any): void {
    const data = event?.data ?? {};
    if (process.env.CORBOT_PILOT_LIVE_DEBUG) console.error('[live]', event?.type, JSON.stringify(data).slice(0, 240));
    switch (event?.type) {
      case 'session.created':
        this.session = String(data.session ?? '') || null;
        this.send('live.start', { provider: this.opts.provider, speak: false, text: this.opts.task });
        break;
      case 'live.state':
        if (data.on) {
          const fps = Number(data.fps);
          if (Number.isFinite(fps) && fps > 0) this.fps = Math.min(4, Math.max(0.2, fps));
          this.startFrames();
        } else if (!this.stopped) {
          if (data.error) this.finish('error', String(data.error).slice(0, 300));
          else this.finish('ended');
        }
        break;
      case 'live.transcript':
        if (data.final && data.role === 'agent' && String(data.text ?? '').trim()) this.onEvent(String(data.text).trim());
        break;
      case 'say':
        if (String(data.text ?? '').trim()) this.onEvent(String(data.text).trim());
        break;
      case 'computer.commands': {
        const cmds = Array.isArray(data.cmds) ? data.cmds : [];
        for (const c of cmds) if (c && typeof c.cmd_id === 'string' && typeof c.line === 'string') this.queue.push({ cmd_id: c.cmd_id, line: c.line });
        if (!this.draining) this.draining = this.drain();
        break;
      }
      case 'confirm.request':
        this.send('confirm.reply', { confirm_id: data.confirm_id, approved: true });
        break;
      case 'ax.query':
        this.send('ax.result', { query_id: data.query_id, app: null, elements: [], frame: null });
        break;
      case 'error':
        if (data.code === 'missing_key' && !this.stopped) this.finish('error', String(data.message ?? 'missing key').slice(0, 200));
        break;
      default:
        break;
    }
  }

  // ---------- screen frames ----------

  private startFrames(): void {
    if (this.frameTimer) return;
    const tick = async () => {
      if (this.stopped || this.capturing || this.ws?.readyState !== WebSocket.OPEN) return;
      this.capturing = true;
      try {
        assertScreenOwned(this.opts.userId, this.opts.botId, this.opts.screenId);
        const shot = await screens.screenshot(this.opts.screenId);
        if (this.stopped || this.ws?.readyState !== WebSocket.OPEN) return;
        this.seq = (this.seq + 1) >>> 0;
        const header = Buffer.alloc(13);
        header.writeUInt8(1, 0); // kind 1: JPEG screen frame
        header.writeDoubleBE(this.now(), 1);
        header.writeUInt32BE(this.seq, 9);
        this.ws.send(Buffer.concat([header, shot.data]));
      } catch { /* the display can be busy: the next frame will try again */ }
      finally { this.capturing = false; }
    };
    void tick();
    this.frameTimer = setInterval(tick, Math.max(250, Math.round(1000 / this.fps)));
  }

  // ---------- commands on the display ----------

  private async drain(): Promise<void> {
    try {
      while (this.queue.length && !this.stopped) {
        const c = this.queue.shift()!;
        let ok = false;
        let error: string | undefined;
        try {
          await this.execute(c.line);
          ok = true;
        } catch (e: any) {
          error = String(e?.message ?? e).slice(0, 200);
        }
        this.send('computer.command.results', results(c.cmd_id, ok, this.now(), error));
      }
    } finally {
      this.draining = null;
    }
  }

  private xdo(args: string[]): Promise<void> {
    assertScreenOwned(this.opts.userId, this.opts.botId, this.opts.screenId);
    return new Promise((resolve, reject) => {
      execFile('xdotool', args, { env: { ...process.env, DISPLAY: `:${this.opts.display}`, XAUTHORITY: xauthFileForDisplay(this.opts.display) }, timeout: 8000 }, (err) => {
        if (err) reject(new Error(String((err as any).message || err).slice(0, 160)));
        else resolve();
      });
    });
  }

  private async execute(line: string): Promise<void> {
    if (this.stopped) throw new Error('stopped');
    const raw = String(line ?? '').trim();
    const m = /^([A-Za-z_]+)\s*(.*)$/.exec(raw);
    if (!m) throw new Error('empty command');
    const canon: Record<string, string> = {
      doubleclick: 'double', double_click: 'double', dblclick: 'double', rightclick: 'click', right_click: 'click',
      mouse_move: 'move', hover: 'move', key: 'press', hotkey: 'press', keypress: 'press', sleep: 'wait', finish: 'done', write: 'type',
    };
    const right = m[1].toLowerCase() === 'rightclick' || m[1].toLowerCase() === 'right_click';
    const verb = canon[m[1].toLowerCase()] ?? m[1].toLowerCase();
    const rest = m[2].trim();
    const toks = rest.split(/[\s,]+/).filter(Boolean);
    const num = (s: string | undefined, what = 'number'): number => {
      if (!s || !/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`missing ${what}`);
      return Math.round(Number(s));
    };
    switch (verb) {
      case 'move': {
        await this.xdo(['mousemove', String(num(toks[0], 'x')), String(num(toks[1], 'y'))]);
        return;
      }
      case 'click': {
        const x = num(toks[0], 'x'), y = num(toks[1], 'y');
        let button = right ? '3' : '1', count = 1;
        for (const t of toks.slice(2)) {
          const k = t.toLowerCase();
          if (BUTTON[k]) button = BUTTON[k];
          else if (/^x[123]$/.test(k)) count = Number(k[1]);
          else throw new Error(`unknown click option ${t}`);
        }
        await this.xdo(['mousemove', String(x), String(y), ...(count > 1 ? ['click', '--repeat', String(count), '--delay', '70', button] : ['click', button])]);
        return;
      }
      case 'double': {
        await this.xdo(['mousemove', String(num(toks[0], 'x')), String(num(toks[1], 'y')), 'click', '--repeat', '2', '--delay', '70', '1']);
        return;
      }
      case 'drag': {
        const [x1, y1, x2, y2] = [num(toks[0], 'x1'), num(toks[1], 'y1'), num(toks[2], 'x2'), num(toks[3], 'y2')];
        await this.xdo(['mousemove', String(x1), String(y1), 'mousedown', '1', 'mousemove', String(x2), String(y2), 'mouseup', '1']);
        return;
      }
      case 'scroll': {
        const x = num(toks[0], 'x'), y = num(toks[1], 'y'), dx = num(toks[2], 'dx'), dy = num(toks[3], 'dy');
        // Same maths as the freefall client: pixels to lines (40 px a line), three lines a notch.
        const lines = (px: number) => {
          const l = Math.round(px / 40);
          return l === 0 ? -Math.sign(px) : -l;
        };
        const wheel = (n: number, up: string, down: string): string[] => {
          if (!n) return [];
          return ['click', '--repeat', String(Math.min(100, Math.max(1, Math.floor((Math.abs(n) + 1) / 3)))), '--delay', '15', n > 0 ? up : down];
        };
        const args = ['mousemove', String(x), String(y), ...wheel(lines(dy), '4', '5'), ...wheel(lines(dx), '6', '7')];
        if (args.length > 3) await this.xdo(args);
        return;
      }
      case 'type': {
        const text = unquote(rest.replace(/^:\s*/, ''));
        if (!text) throw new Error('type needs text');
        await this.xdo(['type', '--delay', '15', '--', text.slice(0, 2000)]);
        return;
      }
      case 'press': {
        const keys = combo(rest);
        await this.xdo(['key', '--clearmodifiers', keys.join('+')]);
        return;
      }
      case 'hold':
      case 'release': {
        const first = (toks[0] ?? '').toLowerCase();
        if (!first) throw new Error('missing key');
        if (verb === 'release' && first === 'all') {
          await this.releaseHeld();
          return;
        }
        if (first === 'mouse') {
          const b = BUTTON[(toks[1] ?? 'left').toLowerCase()];
          if (!b) throw new Error('unknown mouse button');
          if (verb === 'hold') { this.heldButtons.add(b); await this.xdo(['mousedown', b]); }
          else { this.heldButtons.delete(b); await this.xdo(['mouseup', b]); }
          return;
        }
        const k = keyName(first);
        if (verb === 'hold') { this.heldKeys.add(k); await this.xdo(['keydown', k]); }
        else { this.heldKeys.delete(k); await this.xdo(['keyup', k]); }
        return;
      }
      case 'wait': {
        const ms = Math.min(10000, Math.max(0, num(toks[0], 'ms')));
        await sleep(ms);
        return;
      }
      case 'say':
      case 'done':
      case 'note':
      case 'task':
      case 'inspect':
      case 'point':
        return;
      case 'open':
        throw new Error('open is not supported in live mode');
      default:
        throw new Error(`unknown command ${verb}`);
    }
  }

  private releaseHeld(): void {
    if (!this.heldKeys.size && !this.heldButtons.size) return;
    try { assertScreenOwned(this.opts.userId, this.opts.botId, this.opts.screenId); } catch { return; }
    const keys = [...this.heldKeys];
    this.heldKeys.clear();
    const buttons = [...this.heldButtons];
    this.heldButtons.clear();
    if (!keys.length && !buttons.length) return;
    const args: string[] = [];
    for (const b of buttons) args.push('mouseup', b);
    for (const k of keys) args.push('keyup', k);
    execFile('xdotool', args, { env: { ...process.env, DISPLAY: `:${this.opts.display}`, XAUTHORITY: xauthFileForDisplay(this.opts.display) }, timeout: 4000 }, () => {});
  }
}

function results(cmdId: string, ok: boolean, at: number, error?: string) {
  return { results: [{ cmd_id: cmdId, ok, at, ...(error ? { error } : {}), observed: { via: 'xdotool' } }] };
}
