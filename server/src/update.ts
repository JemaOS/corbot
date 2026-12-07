import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { Hono } from 'hono';
import { env } from './env.js';
import { requireUser, type AuthVars } from './lib/auth.js';

/**
 * Which version this install runs, and whether a newer one is published.
 *
 * The version is read from the VERSION file that ships with the app (or CORBOT_VERSION). The latest
 * release is read from GitHub, at most every few hours, and only tells: the update itself is
 * local/update-in-box.sh, started by the person who presses the button in the app.
 */
const REPO = process.env.CORBOT_REPO ?? 'JemaOS/corbot';
const CHECK_EVERY_MS = 6 * 3600_000;

function readVersion(): string {
  if (process.env.CORBOT_VERSION) return process.env.CORBOT_VERSION.replace(/^v/, '');
  for (const file of [new URL('../../VERSION', import.meta.url).pathname, `${process.cwd()}/VERSION`]) {
    try {
      const v = fs.readFileSync(file, 'utf8').trim();
      if (v) return v.replace(/^v/, '');
    } catch { /* not this one */ }
  }
  return '0.0.0';
}

export const currentVersion = readVersion();

export interface LatestRelease { version: string; url: string; publishedAt: string | null }

let latest: LatestRelease | null = null;
let checkedAt = 0;
let checking: Promise<LatestRelease | null> | null = null;
let updating = false;

/** Is a newer than b? Plain dotted numbers, enough for release tags like 0.10.1. */
function newer(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => Number(n) || 0);
  const pb = b.split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function fetchLatest(): Promise<LatestRelease | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'corbot' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: string; html_url?: string; published_at?: string };
    if (!body.tag_name) return null;
    return { version: body.tag_name.replace(/^v/, ''), url: body.html_url ?? '', publishedAt: body.published_at ?? null };
  } catch {
    return null; // no internet, or GitHub is having a moment: stay quiet
  }
}

export function checkLatest(force = false): Promise<LatestRelease | null> {
  if (!force && latest && Date.now() - checkedAt < CHECK_EVERY_MS) return Promise.resolve(latest);
  if (checking) return checking;
  checking = fetchLatest().then((found) => {
    if (found) latest = found;
    checkedAt = Date.now();
    checking = null;
    return latest;
  });
  return checking;
}

export function updateState() {
  return {
    current: currentVersion,
    latest: latest?.version ?? null,
    updateAvailable: !!latest && newer(latest.version, currentVersion),
    url: latest?.url ?? null,
    checkedAt: checkedAt || null,
    updating,
  };
}

/** Where the updater lives once the app is installed: <app>/local/update-in-box.sh. */
const UPDATER = new URL('../../local/update-in-box.sh', import.meta.url).pathname;

export function startUpdate(): { ok: true } | { ok: false; error: string } {
  if (updating) return { ok: false, error: 'an update is already running' };
  if (!latest || !newer(latest.version, currentVersion)) return { ok: false, error: 'already up to date' };
  if (!fs.existsSync(UPDATER)) return { ok: false, error: 'this install cannot update itself' };
  updating = true;
  let log: number | undefined;
  try {
    fs.mkdirSync('/var/log/corbot', { recursive: true });
    log = fs.openSync('/var/log/corbot/update.log', 'a');
    // Detached, so the update outlives the app restart it causes (the service only kills its own process).
    const child = spawn('bash', [UPDATER, latest.version], { detached: true, stdio: ['ignore', log, log] });
    child.on('error', () => { updating = false; });
    child.on('exit', () => { updating = false; });
    child.unref();
  } catch (e) {
    updating = false;
    return { ok: false, error: (e as Error).message };
  } finally {
    if (log !== undefined) fs.closeSync(log);
  }
  return { ok: true };
}

export const updateApi = new Hono<AuthVars>();

// A release can appear at any time. When the cached answer says there is nothing new, the page that
// asks gets a fresh look, at most every few minutes, so a release shows up without waiting for the
// six-hour refresh.
const RECHECK_MS = 5 * 60_000;
let lastLook = 0;

updateApi.get('/version', requireUser, async (c) => {
  const nothingNew = !updateState().updateAvailable;
  await checkLatest(nothingNew && Date.now() - lastLook > RECHECK_MS);
  lastLook = Date.now();
  return c.json(updateState());
});

updateApi.post('/update', requireUser, async (c) => {
  await checkLatest();
  // Only the owner may replace the app, when the install names one.
  const user = c.get('user');
  if (env.ownerEmail && user.email.toLowerCase() !== env.ownerEmail.toLowerCase()) {
    return c.json({ error: 'only the owner of this install can update it' }, 403);
  }
  const result = startUpdate();
  return c.json(result, result.ok ? 202 : 409);
});
