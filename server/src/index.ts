import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { env } from './env.js';
import { api, purgeDeletedBots } from './routes.js';
import { closeStaleRuns } from './workflows.js';
import { attachVncRelay } from './vnc.js';
import { attachVoiceRelay } from './voice-ws.js';
import { initRoutines } from './routines.js';
import { initTriggers } from './triggers.js';
import { initProactive } from './proactive.js';
import { initSubagents } from './agent/subagents.js';
import { initRooms } from './agent/rooms.js';
import { checkinsApi } from './routes-proactive.js';
import { roomsApi } from './routes-rooms.js';
import { enqueue, expireStaleApprovals } from './agent/loop.js';
import { configApi } from './routes-config.js';
import { startIdleWatcher } from './idle.js';
import { mcpApi } from './mcp.js';
import { initEngines } from './engine.js';
import { settleComputers, warmScreens } from './computer.js';
import { checkLatest, updateApi } from './update.js';
import { clientsApi } from './clients.js';
import { registerHooks } from './routine-routes.js';
import { initWorkflows } from './workflows.js';
import { maskConsole } from './lib/mask.js';
import { registerStatus } from './status.js';
import { warmStores } from './marketplace/stores.js';
import { stopAllPilots, sweepOrphanPilots } from './pilot/freefall.js';
import { syncAllVaultFiles } from './vault.js';
import { warmSttWorker } from './voice-local.js';
import { backfillUsageCache } from './usage-cache.js';

// Files the server writes into a Bot's folders stay readable and writable by that Bot's Linux
// account (setgid folders); the server itself runs as root and keeps full access.
process.umask(0o002);
// One computer per account: give each its own screens, and move inherited leases into their block.
// This must finish before any gateway starts, so no Bot is first started with a screen that is about
// to move to another account.
maskConsole();
void (async () => {
  try { await settleComputers(); } catch (e) { console.warn('[computer] settling failed', e); }
  initEngines();
  warmScreens();
})();

initSubagents();
initRooms();
// The skill stores are read once in the background, so the first visit to them finds them ready.
warmStores();
// Approvals wait in memory; whatever was still open when the last process stopped can no longer be answered.
expireStaleApprovals();
// Bots deleted long ago are gone for good: once at start, then every few hours.
void purgeDeletedBots();
setInterval(() => { void purgeDeletedBots(); }, 10 * 60_000).unref();
closeStaleRuns();
// A pilot left running by the previous app process would drive a screen behind our back.
sweepOrphanPilots();
syncAllVaultFiles();
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => { try { stopAllPilots(); } catch { /* best effort */ } process.exit(0); });
}

const app = new Hono();
app.get('/api/health', (c) => c.json({ ok: true, engine: 'hermes' }));
registerStatus(app);
// The app's tools for the agent engines (MCP).
app.route('/mcp', mcpApi);
app.route('/api/checkins', checkinsApi);
app.route('/api/rooms', roomsApi);
app.route('/api', api);
app.route('/api', configApi);
app.route('/api', updateApi);
app.route('/api/clients', clientsApi);
registerHooks(app);

// Serve the built web app in production.
const webDist = path.resolve(new URL('.', import.meta.url).pathname, '../../web/dist');
if (fs.existsSync(webDist)) {
  app.use('/*', serveStatic({
    root: path.relative(process.cwd(), webDist),
    // The HTML must never be cached: after an update a phone that keeps the old page asks for chunks
    // that no longer exist and shows nothing. Hashed assets can be kept for a year.
    // The service worker and the PWA manifest must also stay fresh so updates reach installed apps.
    onFound: (_path, c) => {
      const noStore = _path.endsWith('.html') || _path === webDist || _path.endsWith('/sw.js') || _path.endsWith('.webmanifest');
      c.header('Cache-Control', noStore ? 'no-store' : 'public, max-age=31536000, immutable');
    },
  }));
  app.get('*', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.html(fs.readFileSync(path.join(webDist, 'index.html'), 'utf8'));
  });
}

// Is a newer version published? Checked at start and every few hours; the answer is what the app's
// banner shows. A machine without internet simply never gets an answer.
checkLatest().catch(() => {});
setInterval(() => { checkLatest().catch(() => {}); }, 6 * 3600_000).unref();

const server = serve({ fetch: app.fetch, port: env.port, ...(env.host ? { hostname: env.host } : {}) }, (info) => console.log(`[corbot] server on http://localhost:${info.port}`));
attachVncRelay(server as unknown as Server);
attachVoiceRelay(server as unknown as Server);
// CORBOT_NO_SCHEDULER=1 for extra dev/test servers sharing a database copy, so routines and triggers don't fire twice.
if (process.env.CORBOT_NO_SCHEDULER !== '1') {
  initRoutines(enqueue);
  initWorkflows(enqueue);
  void initTriggers(enqueue);
initProactive(enqueue);
} else console.log('[corbot] scheduler disabled (CORBOT_NO_SCHEDULER=1)');
startIdleWatcher();
// Load the local speech recognizer once so the first dictation after a stop is fast.
warmSttWorker();
// Price past usage with cached input tokens, using the cache share recorded by the agent engine.
backfillUsageCache();
