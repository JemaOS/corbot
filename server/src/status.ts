import fs from 'node:fs';
import { Hono } from 'hono';
import { db } from './db.js';
import './db-config.js';
import { env } from './env.js';
import { composioOn } from './composio.js';
import { updateState } from './update.js';

/**
 * How this install is doing, in a few checks anyone can read. `/api/status` says the same thing in
 * a few words for a monitor, and `/status` is a page to bookmark. Nothing private is in either:
 * no names, no counts of what the account holds.
 */

export interface Check { id: string; label: string; ok: boolean; detail: string }

async function engineUp(): Promise<{ ok: boolean; detail: string }> {
  // The gateway answers /health without a key; that is the same probe the app uses.
  try {
    const res = await fetch(`${env.hermesUrl}/health`, { signal: AbortSignal.timeout(4000) });
    return res.ok ? { ok: true, detail: 'The agent engine answers.' } : { ok: false, detail: `The agent engine answered ${res.status}.` };
  } catch { return { ok: false, detail: 'The agent engine does not answer.' }; }
}

function disk(): { ok: boolean; detail: string } {
  try {
    const s = fs.statfsSync(env.dbPath);
    const free = s.bavail * s.bsize;
    const gb = free / 1024 ** 3;
    return { ok: gb > 1, detail: gb > 1 ? `${gb.toFixed(1)} GB free` : `Only ${(free / 1024 ** 2).toFixed(0)} MB free` };
  } catch { return { ok: false, detail: 'The data disk cannot be read.' }; }
}

function database(): { ok: boolean; detail: string } {
  try { db.prepare('SELECT 1').get(); return { ok: true, detail: 'The database answers.' }; } catch (e) { return { ok: false, detail: 'The database does not answer.' }; }
}

function screens(): { ok: boolean; detail: string } {
  try {
    const n = Number((db.prepare('SELECT COUNT(*) n FROM screens').get() as any)?.n ?? 0);
    const running = fs.existsSync('/tmp/.X11-unix/X99');
    if (!n) return { ok: true, detail: 'No screen is set up.' };
    return running ? { ok: true, detail: `${n} screen${n > 1 ? 's' : ''} running.` } : { ok: false, detail: 'The screens are not running.' };
  } catch { return { ok: false, detail: 'The screens cannot be checked.' }; }
}

export async function status(): Promise<{ ok: boolean; version: string; checkedAt: string; checks: Check[] }> {
  const [engine, d, s] = [await engineUp(), database(), screens()];
  const up = updateState();
  const checks: Check[] = [
    { id: 'server', label: 'Application', ok: true, detail: `Version ${up.current}.` },
    { id: 'database', label: 'Database', ok: d.ok, detail: d.detail },
    { id: 'engine', label: 'Agent engine', ok: engine.ok, detail: engine.detail },
    { id: 'screens', label: 'Screens', ok: s.ok, detail: s.detail },
    { id: 'disk', label: 'Disk', ok: disk().ok, detail: disk().detail },
    { id: 'apps', label: 'Connected apps', ok: true, detail: composioOn ? 'Switched on.' : 'Switched off.' },
  ];
  return { ok: checks.every((c) => c.ok), version: up.current, checkedAt: new Date().toISOString(), checks };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** The status page and its short form. */
export function registerStatus(app: Hono) {
  app.get('/api/status', async (c) => {
    const s = await status();
    return c.json({ ok: s.ok, version: s.version, checkedAt: s.checkedAt, checks: s.checks.map((x) => ({ id: x.id, ok: x.ok })) });
  });

  app.get('/status', async (c) => {
    const s = await status();
    const rows = s.checks.map((x) => `<li class="${x.ok ? 'ok' : 'bad'}"><span class="dot"></span><b>${esc(x.label)}</b><span>${esc(x.detail)}</span></li>`).join('');
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Corbot status</title>
<style>body{margin:0;padding:40px 20px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#fafafa;color:#1c1c1c}main{max-width:520px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}p{margin:0 0 20px;color:#6b6b6b}ul{list-style:none;margin:0;padding:0;border:1px solid #e6e6e6;border-radius:12px;background:#fff;overflow:hidden}li{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #f0f0f0}li:last-child{border-bottom:0}.dot{width:9px;height:9px;border-radius:50%;background:#c9c9c9;flex:none}li.ok .dot{background:#2f9e5b}li.bad .dot{background:#d9534f}li b{font-weight:500;min-width:130px}li span:last-child{color:#6b6b6b}footer{margin-top:16px;font-size:12px;color:#9a9a9a}@media(prefers-color-scheme:dark){body{background:#161616;color:#ededed}ul{background:#1e1e1e;border-color:#2c2c2c}li{border-color:#262626}li span:last-child,p{color:#a0a0a0}}</style></head>
<body><main><h1>${s.ok ? 'Everything is running' : 'Something needs attention'}</h1><p>Corbot ${esc(s.version)}</p><ul>${rows}</ul><footer>Checked ${esc(s.checkedAt.replace('T', ' ').slice(0, 19))} UTC</footer></main></body></html>`);
  });
}
