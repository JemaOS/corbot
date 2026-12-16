import { db, now } from './db.js';
import { env } from './env.js';
import { hub } from './lib/hub.js';
import { cdpPortFor, dressScreen, resetScreen, undressScreen, type DeskBot } from './desk.js';
import { box } from './box.js';
import { blockOf, screens, type Screen } from './screens.js';
import type { ComputerState } from './types.js';

/**
 * One computer per account, one screen per bot. A computer is a block of X displays on the machine
 * this server runs on (see screens.ts): the first account gets :99 and the ones after it, every other
 * account gets a block of its own (:199, :299, ...), so two accounts never share a screen. A new
 * computer is only started when the machine still has the memory and disk for it.
 *
 * The primary bot's engine lives on the computer's own desktop, so it keeps the computer's first
 * screen; every other bot gets a screen of its own, dressed in its colour (see desk.ts).
 */

/** How many screens a new computer gets, its first one included. */
export const NEW_COMPUTER_SCREENS = 8;

/** Kept for the places that read the default: the same number. */
export const MAX_SCREENS = NEW_COMPUTER_SCREENS;

/** What a new computer needs from the machine: memory for its screens and browsers, and disk. */
const NEED_GB = 2;
const NEED_DISK_GB = 5;

/** The first computer's displays are :99 and the ones after it; each further computer starts a block later. */
const FIRST_BASE = 99;

function freeBase(): number {
  const used = new Set((db.prepare('SELECT base FROM computers').all() as any[]).map((r) => r.base as number));
  let base = FIRST_BASE;
  while (used.has(base)) base += 100;
  return base;
}

/** What the machine still has to give: free memory, free disk, processors and current load. */
async function machineResources(): Promise<{ freeGb: number; diskGb: number; cpus: number; load: number }> {
  const r = await box.bash("awk '/MemAvailable/ {print $2}' /proc/meminfo; df -Pk / | tail -1 | awk '{print $4}'; nproc; cut -d' ' -f1 /proc/loadavg", 15);
  const [memKb, diskKb, cpus, load] = r.output.trim().split('\n').map((n) => Number(n) || 0);
  return { freeGb: Math.round((memKb / 1024 / 1024) * 10) / 10, diskGb: Math.round(diskKb / 1024 / 1024), cpus, load };
}

export interface BotScreen { computerId: string; screenId: string; width?: number; height?: number }

/** What the rest of the app calls the computer. */
const COMPUTER_ID = 'local';

function rowFor(userId: string) {
  let r = db.prepare('SELECT * FROM computers WHERE user_id=?').get(userId) as any;
  if (!r) {
    db.prepare("INSERT INTO computers(user_id,status,base,updated_at) VALUES (?, 'starting', ?, ?)").run(userId, freeBase(), now());
    r = db.prepare('SELECT * FROM computers WHERE user_id=?').get(userId);
  }
  return r;
}

// Installs that predate one computer per account have several accounts on the first block. Give each
// of them a block of its own; screens already leased are moved into their account's block below.
(() => {
  const rows = db.prepare('SELECT user_id, base FROM computers ORDER BY rowid').all() as any[];
  const used = new Set(rows.map((r) => Number(r.base) || FIRST_BASE));
  const claimed = new Set<number>();
  for (const r of rows) {
    let base = Number(r.base) || FIRST_BASE;
    if (claimed.has(base)) {
      let next = FIRST_BASE;
      while (used.has(next) || claimed.has(next)) next += 100;
      db.prepare('UPDATE computers SET base=? WHERE user_id=?').run(next, r.user_id);
      base = next;
      used.add(next);
    }
    claimed.add(base);
  }
})();

/**
 * A computer that was set up with more displays than the default keeps them (the first one on an
 * existing install usually has :99 to :104), and a bot whose screen sits in another account's block
 * is moved into its own. Called once, as the server starts.
 */
export async function settleComputers(): Promise<void> {
  const rows = db.prepare('SELECT user_id, base, screens FROM computers').all() as any[];
  for (const r of rows) {
    const base = Number(r.base) || FIRST_BASE;
    const running = (await screens.listBlock(base, 99)).length;
    const bots = (db.prepare("SELECT COUNT(*) n FROM bots WHERE user_id=? AND COALESCE(kind,'agent')<>'room' AND COALESCE(hidden,0)=0").get(r.user_id) as any).n as number;
    const want = Math.max(NEW_COMPUTER_SCREENS, running, bots);
    if (want !== (Number(r.screens) || 0)) db.prepare('UPDATE computers SET screens=? WHERE user_id=?').run(want, r.user_id);
  }
  const leases = db.prepare('SELECT bot_id, user_id, screen_id FROM screens').all() as any[];
  for (const l of leases) {
    const base = computerBase(l.user_id);
    const n = Number(String(l.screen_id).replace('screen-', '')) || DEFAULT_BASE;
    if (n >= base && n < base + screensFor(l.user_id)) continue; // already in its own block
    db.prepare('DELETE FROM screens WHERE bot_id=?').run(l.bot_id);
    dressing.delete(l.bot_id);
    try {
      await readyScreen(l.user_id, l.bot_id, { redress: true });
      console.log(`[computer] moved ${l.bot_id} from :${n} to its own computer (:${base})`);
    } catch (e: any) {
      console.warn(`[computer] could not move ${l.bot_id} to its own computer: ${e?.message ?? e}`);
    }
  }
}

const DEFAULT_BASE = FIRST_BASE;
(() => {
  const rows = db.prepare('SELECT user_id, base FROM computers ORDER BY rowid').all() as any[];
  const used = new Set(rows.map((r) => Number(r.base) || FIRST_BASE));
  const claimed = new Set<number>();
  for (const r of rows) {
    let base = Number(r.base) || FIRST_BASE;
    if (claimed.has(base)) {
      let next = FIRST_BASE;
      while (used.has(next) || claimed.has(next)) next += 100;
      db.prepare('UPDATE computers SET base=? WHERE user_id=?').run(next, r.user_id);
      base = next;
      used.add(next);
    }
    claimed.add(base);
  }
})();

/** The display this account's computer starts at. */
export const computerBase = (userId: string) => rowFor(userId).base as number;

/** How many screens this account's computer has: eight, unless it was set up with more. */
export const screensFor = (userId: string) => Math.max(1, Number(rowFor(userId).screens) || NEW_COMPUTER_SCREENS);

function setStatus(userId: string, status: ComputerState['status'], error: string | null = null) {
  rowFor(userId);
  db.prepare('UPDATE computers SET status=?, error=?, updated_at=? WHERE user_id=?').run(status, error, now(), userId);
  hub.emit(userId, { type: 'computer', state: computerState(userId) });
}

export function computerState(userId: string): ComputerState {
  const r = rowFor(userId);
  const leased = (db.prepare('SELECT bot_id, screen_id, width, height FROM screens WHERE user_id=?').all(userId) as any[]).map((s) => ({
    botId: s.bot_id as string,
    screenId: s.screen_id as string,
    ...(s.width && s.height ? { width: s.width as number, height: s.height as number } : {}),
  }));
  return { status: r.status, error: r.error, screens: leased, maxScreens: screensFor(userId) };
}

const NOT_RUNNING = 'The screens of this computer are not running. Set it up with local/provision.sh, or start them with: systemctl start corbot-screen@99';

const checkedAt = new Map<string, number>();

/** Make sure this account's computer is up: its first display answers, or it is started. */
export async function ensureComputer(userId: string): Promise<string> {
  const base = computerBase(userId);
  if (Date.now() - (checkedAt.get(userId) ?? 0) < 30_000) return COMPUTER_ID;
  if (!(await screens.up(base))) {
    const res = await machineResources();
    if (res.freeGb < NEED_GB || res.diskGb < NEED_DISK_GB) {
      const message = `This machine cannot start another computer yet: ${res.freeGb} GB of memory free (about ${NEED_GB} GB needed) and ${res.diskGb} GB of disk free (about ${NEED_DISK_GB} GB needed). Free some, or stop a computer you no longer use.`;
      setStatus(userId, 'error', message);
      throw new Error(message);
    }
    try {
      await screens.start(base);
    } catch (e: any) {
      setStatus(userId, 'error', e?.message ?? NOT_RUNNING);
      throw e;
    }
  }
  if (rowFor(userId).status !== 'running') setStatus(userId, 'running');
  checkedAt.set(userId, Date.now());
  return COMPUTER_ID;
}

function deskBot(botId: string): DeskBot | null {
  const b = db.prepare('SELECT id, name, label, avatar_shape, avatar_color FROM bots WHERE id=?').get(botId) as any;
  return b ? { id: b.id, name: b.name, label: b.label ?? '', avatarShape: b.avatar_shape, avatarColor: b.avatar_color } : null;
}

const isPrimaryEngine = (botId: string) => (db.prepare('SELECT engine FROM bots WHERE id=?').get(botId) as any)?.engine === 'primary';

/** The primary bot's own Chrome (when PRIMARY_CDP_URL names one) is never started or stopped by us. */
const managesChrome = (botId: string) => !(isPrimaryEngine(botId) && env.primaryCdpUrl);

const verified = new Map<string, number>();
const leasing = new Map<string, Promise<BotScreen>>();
const dressing = new Map<string, Promise<void>>();

function saveSize(botId: string, s: Screen | undefined) {
  if (s?.width && s?.height) db.prepare('UPDATE screens SET width=?, height=? WHERE bot_id=?').run(s.width, s.height, botId);
}

/** This bot's screen on the shared computer; leases one the first time. */
export function screenFor(userId: string, botId: string): Promise<BotScreen> {
  const running = leasing.get(botId);
  if (running) return running;
  const p = lease(userId, botId).finally(() => leasing.delete(botId));
  leasing.set(botId, p);
  return p;
}

async function lease(userId: string, botId: string): Promise<BotScreen> {
  const id = await ensureComputer(userId);
  const mine = db.prepare('SELECT screen_id, width, height FROM screens WHERE bot_id=?').get(botId) as any;
  if (mine) {
    const fresh = Date.now() - (verified.get(botId) ?? 0) < 120_000;
    if (fresh || mine.screen_id === 'default') {
      db.prepare('UPDATE screens SET last_used_at=? WHERE bot_id=?').run(now(), botId);
      return { computerId: id, screenId: mine.screen_id, width: mine.width ?? undefined, height: mine.height ?? undefined };
    }
    try {
      const s = await screens.get(mine.screen_id);
      verified.set(botId, Date.now());
      saveSize(botId, s);
      db.prepare('UPDATE screens SET last_used_at=? WHERE bot_id=?').run(now(), botId);
      return { computerId: id, screenId: mine.screen_id, width: s?.width ?? mine.width ?? undefined, height: s?.height ?? mine.height ?? undefined };
    } catch {
      // The screen is gone (the computer restarted): lease again below.
      db.prepare('DELETE FROM screens WHERE bot_id=?').run(botId);
      dressing.delete(botId);
    }
  }

  // A screen is a display of the machine: whoever holds it, it is not free. (Accounts on different
  // blocks never meet, but an install that predates the blocks may still have two accounts on :99.)
  const taken = () => new Set((db.prepare('SELECT screen_id FROM screens WHERE bot_id<>?').all(botId) as any[]).map((r) => r.screen_id as string));
  const base = computerBase(userId);
  const count = screensFor(userId);
  const block = await screens.listBlock(base, count);
  const numberOf = (s: Screen) => Number(s.display.slice(1));
  // The computer's first screen belongs to the bot whose engine runs on the computer itself. An
  // account whose bots all have an engine of their own has no such bot: the first screen is then an
  // ordinary one, and reserving it would waste a screen.
  const hasPrimary = !!db.prepare("SELECT 1 FROM bots WHERE user_id=? AND engine='primary' LIMIT 1").get(userId);
  let screen: Screen | undefined;
  if (isPrimaryEngine(botId)) {
    screen = block.find((s) => numberOf(s) === base) ?? (await screens.start(base));
  } else {
    // A screen another bot of this computer holds is not a candidate; a refused write (a lease raced
    // us) means trying again rather than sharing.
    const busy = taken();
    screen = block.find((s) => (!hasPrimary || numberOf(s) !== base) && !busy.has(s.id));
    if (!screen) {
      const running = new Set(block.map(numberOf));
      const next = blockOf(base, count).find((n) => (!hasPrimary || n !== base) && !running.has(n));
      if (next === undefined) throw new Error(`Every screen of this computer is in use (${count} at most). Remove a bot to free one.`);
      screen = await screens.start(next);
    }
  }
  // `INSERT OR REPLACE` replaces on the primary key only: it happily wrote a second bot onto a screen
  // another one already held. The write must fail when the screen is taken, and the next screen is
  // then tried instead.
  db.prepare('INSERT INTO screens(bot_id,user_id,screen_id,last_used_at,width,height) VALUES (?,?,?,?,?,?) ON CONFLICT(bot_id) DO UPDATE SET user_id=excluded.user_id, screen_id=excluded.screen_id, last_used_at=excluded.last_used_at, width=excluded.width, height=excluded.height').run(botId, userId, screen.id, now(), screen.width || null, screen.height || null);
  verified.set(botId, Date.now());
  hub.emit(userId, { type: 'computer', state: computerState(userId) });
  return { computerId: id, screenId: screen.id, width: screen.width || undefined, height: screen.height || undefined };
}

/**
 * The bot's screen, dressed as its own computer (wallpaper, dock, its Chrome on its home screen).
 * Dressing happens once per server run per bot, and again when `redress` is set (rename, new colour).
 */
export async function readyScreen(userId: string, botId: string, opts: { redress?: boolean } = {}): Promise<BotScreen> {
  const s = await screenFor(userId, botId);
  if (opts.redress) dressing.delete(botId);
  let d = dressing.get(botId);
  if (!d) {
    const bot = deskBot(botId);
    d = bot
      ? dressScreen(bot, s.screenId, { manageChrome: managesChrome(botId) }).catch((e) => {
          console.warn(`[computer] could not dress ${s.screenId} for ${botId}: ${e?.message ?? e}`);
          dressing.delete(botId);
        })
      : Promise.resolve();
    dressing.set(botId, d);
  }
  await d;
  return s;
}

/**
 * Dress every bot's screen as the server starts (after a reboot the displays come up bare), so the
 * first look at a screen shows the bot's desktop and not an empty display.
 */
export function warmScreens(): void {
  const rows = db.prepare('SELECT bot_id, user_id FROM screens').all() as any[];
  void (async () => {
    for (const r of rows) {
      try { await readyScreen(r.user_id, r.bot_id); } catch (e: any) { console.warn(`[computer] could not prepare the screen of ${r.bot_id}: ${e?.message ?? e}`); }
    }
    if (rows.length) console.log(`[computer] ${rows.length} screen(s) ready`);
  })();
}

/** DevTools address of the Chrome on this bot's screen (for Hermes' browser tools). */
export function cdpUrlFor(botId: string, screenId: string): string {
  if (isPrimaryEngine(botId) && env.primaryCdpUrl) return env.primaryCdpUrl;
  return `http://127.0.0.1:${cdpPortFor(screenId)}`;
}

/**
 * Called before a bot starts working: its screen is leased and dressed, and the browser we run for it
 * answers. Without this a bot's first turn finds no browser and goes off to start one of its own.
 */
export async function screenForWork(userId: string, botId: string): Promise<void> {
  if (!managesChrome(botId)) {
    // It brings its own browser, so nothing it needs depends on the dressing: don't make it wait.
    void readyScreen(userId, botId).catch((e) => console.warn(`[computer] screen not ready for ${botId}: ${e?.message ?? e}`));
    return;
  }
  const s = await readyScreen(userId, botId);
  const alive = await fetch(`${cdpUrlFor(botId, s.screenId)}/json/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  if (!alive) await readyScreen(userId, botId, { redress: true });
}

/** Close everything on the bot's screen and bring its browser back to the home screen. Logins stay. */
export async function resetBotScreen(userId: string, botId: string): Promise<void> {
  const s = await screenFor(userId, botId);
  const bot = deskBot(botId);
  if (bot) await resetScreen(bot, s.screenId, { manageChrome: managesChrome(botId) });
}

/** The bot is gone: stop what we ran on its screen and free the screen for the next bot. */
export async function releaseScreen(botId: string): Promise<void> {
  const mine = db.prepare('SELECT screen_id, user_id FROM screens WHERE bot_id=?').get(botId) as any;
  if (!mine) return;
  db.prepare('DELETE FROM screens WHERE bot_id=?').run(botId);
  dressing.delete(botId);
  verified.delete(botId);
  if (mine.screen_id !== 'default') {
    try { await undressScreen(botId, mine.screen_id); } catch (e: any) { console.warn(`[computer] undress failed: ${e?.message ?? e}`); }
  }
  hub.emit(mine.user_id, { type: 'computer', state: computerState(mine.user_id) });
}

/** A deleted bot leaves nothing behind on the computer: its browser profile and its Library folder go. */
export async function forgetBotFiles(botId: string): Promise<void> {
  if (!/^bot_[\w-]+$/.test(botId)) return;
  await box.bash(`rm -rf -- /root/corbot/profiles/${botId} /root/corbot/files/${botId}`, 60);
}

/**
 * Switch this account's computer off and forget it: its displays are stopped (unless another
 * account's bot still holds one) and its row is removed. Used when an account is deleted.
 */
export async function stopComputer(userId: string): Promise<void> {
  const row = db.prepare('SELECT base FROM computers WHERE user_id=?').get(userId) as any;
  if (!row) return;
  const base = Number(row.base) || FIRST_BASE;
  const held = new Set((db.prepare('SELECT screen_id FROM screens WHERE user_id<>?').all(userId) as any[]).map((r) => String(r.screen_id)));
  const running = await screens.listBlock(base, 99);
  for (const s of running) {
    if (held.has(s.id) || held.has('default') && s.id === 'default') continue; // someone else is on it
    await box.bash(`systemctl stop corbot-screen@${s.display.slice(1)}`, 30).catch(() => {});
  }
  db.prepare('DELETE FROM screens WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM computers WHERE user_id=?').run(userId);
  checkedAt.delete(userId);
}

/** The computer is this machine: the app never puts it to sleep. */
export async function suspendComputer(_userId: string, _reason = 'manual'): Promise<void> {}

/** Refresh status and screen sizes from the computer (cheap; used when the UI opens). */
export async function refreshComputer(userId: string): Promise<ComputerState> {
  try {
    const base = computerBase(userId);
    const up = await screens.up(base);
    const r = rowFor(userId);
    const status: ComputerState['status'] = up ? 'running' : 'error';
    if (status !== r.status || (up && r.error)) setStatus(userId, status, up ? null : NOT_RUNNING);
    if (up) {
      // Sizes of this computer's own screens only.
      const all = await screens.listBlock(base, MAX_SCREENS);
      const byId = new Map(all.map((x) => [x.id, x]));
      for (const row of db.prepare('SELECT bot_id, screen_id FROM screens WHERE user_id=?').all(userId) as any[]) saveSize(row.bot_id, byId.get(row.screen_id));
    }
  } catch (e: any) {
    setStatus(userId, 'error', String(e?.message ?? e));
  }
  return computerState(userId);
}

/**
 * Bring what the Bot is working on to the front of its screen, so the person watching sees it.
 * `want` names a browser tab (by part of its title or address) when the Bot works in the browser.
 */
export async function focusScreen(userId: string, botId: string, want: { title?: string; url?: string } = {}): Promise<{ window: string; tab: string | null }> {
  const s = await screenFor(userId, botId);
  return screens.focus(s.screenId, want);
}
