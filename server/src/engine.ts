import { execFile, execFileSync, spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { displayFor } from './box.js';
import { cdpUrlFor, screenFor, setBotScreenChangeHook } from './computer.js';
import { db } from './db.js';
import { env } from './env.js';
import { accountMemory, applyMemoryToConfig } from './memory-settings.js';
import { addUserToTeamGroup, botOsUser, ensureBotDir, ensureBotUser, ensureTeamDir, ensureTeamGroup, isRoot, ownFile, primaryOsUser, xauthFileForDisplay } from './sandbox.js';
import type { EngineInfo, EngineProvider, ProviderCategory } from './types.js';

/**
 * Every bot is run by a Hermes agent.
 *
 * - The 'primary' engine is a Hermes gateway that already runs on the computer (HERMES_URL, home
 *   HERMES_HOME_PRIMARY). It has its own life: messaging, memory, model. We only talk to its API
 *   server; we never write its config, restart it or stop it.
 * - A 'managed' engine is a Hermes home of our own under ENGINES_DIR/<botId> with its own
 *   `hermes gateway run`, started here and left running when this server exits. Its home sits
 *   outside ~/.hermes, so Hermes treats it as a separate tenant beside the primary gateway.
 */

export type EngineKind = 'primary' | 'managed';
export interface Engine { kind: EngineKind; url: string; key: string; home: string }

/** Managed Bots use the shared Hermes launcher; their own HERMES_HOME supplies the dependency state. */
function hermesBinFor(_kind: EngineKind | null): string {
  return env.hermesBin;
}

export function engineBin(_botId: string): string {
  return env.hermesBin;
}

const botRow = (botId: string) => db.prepare('SELECT * FROM bots WHERE id=?').get(botId) as any;

// ---------- small file helpers ----------

/** KEY=value lines of a dotenv file (quotes stripped). Missing file = {}. */
function readDotenv(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function readYaml(file: string): any {
  try { return YAML.parse(fs.readFileSync(file, 'utf8')) ?? {}; } catch { return {}; }
}

/** Give a file in an engine home to the account that runs that engine (root keeps full access). */
function ownEngineFile(home: string, file: string) {
  const absHome = path.resolve(home);
  if (absHome === path.resolve(env.hermesHome)) { ownFile(file, primaryOsUser()); return; }
  if (absHome.startsWith(path.resolve(env.enginesDir) + path.sep)) {
    const botId = path.basename(absHome);
    ownFile(file, botOsUser(botId) ?? ensureBotUser(botId, absHome));
  }
}

function writePrivate(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  ownEngineFile(path.dirname(file), file);
}

function hasHermesInstall(home: string): boolean {
  const inst = path.join(home, 'installs');
  if (!fs.existsSync(inst)) return false;
  try {
    for (const ent of fs.readdirSync(inst, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const factsFile = path.join(inst, ent.name, 'facts.json');
      if (!fs.existsSync(factsFile)) continue;
      const facts = JSON.parse(fs.readFileSync(factsFile, 'utf8'));
      const envDir = facts?.packages?.venv?.environment;
      if (typeof envDir === 'string' && envDir.startsWith(home + path.sep) && fs.existsSync(envDir)) return true;
    }
  } catch { /* treat as not installed */ }
  return false;
}

/**
 * A new Bot's own Hermes home has no dependency environment yet. Its account cannot fetch one from the
 * shared (primary-owned) checkout, so seed it from the primary home's already-built environment.
 */
function seedHermesDependencies(home: string, user: { uid: number; gid: number } | null): void {
  if (!isRoot() || hasHermesInstall(home)) return;
  const source = '/root/.hermes/installs';
  if (!fs.existsSync(source)) { console.warn(`[engine] no seed Hermes environment at ${source}`); return; }
  const target = path.join(home, 'installs');
  try {
    fs.rmSync(target, { recursive: true, force: true });
    execFileSync('cp', ['-a', source, target], { stdio: 'ignore', timeout: 300_000 });
    for (const ent of fs.readdirSync(target, { withFileTypes: true })) {
      const factsFile = path.join(target, ent.name, 'facts.json');
      if (!ent.isDirectory() || !fs.existsSync(factsFile)) continue;
      const text = fs.readFileSync(factsFile, 'utf8').replaceAll('/root/.hermes', home);
      fs.writeFileSync(factsFile, text, { mode: 0o600 });
      fs.chmodSync(factsFile, 0o600);
    }
    if (user) execFileSync('chown', ['-R', `${user.uid}:${user.gid}`, target], { stdio: 'ignore', timeout: 300_000 });
    console.log(`[engine] seeded Hermes dependencies for ${path.basename(home)}`);
  } catch (e: any) {
    console.warn(`[engine] could not seed Hermes dependencies in ${home}: ${e?.message ?? e}`);
  }
}

/** Git runs inside a Bot's own HOME now; give it a private copy of the account's stored credentials. */
function syncGitCredentials(home: string, user: { name: string; uid: number; gid: number } | null) {
  const src = '/root/.git-credentials';
  if (!fs.existsSync(src)) return;
  try {
    fs.mkdirSync(home, { recursive: true });
    const dst = path.join(home, '.git-credentials');
    fs.writeFileSync(dst, fs.readFileSync(src), { mode: 0o600 });
    fs.chmodSync(dst, 0o600);
    ownFile(dst, user);
  } catch (e: any) {
    console.warn(`[engine] could not copy Git credentials to ${home}: ${e?.message ?? e}`);
  }
}

// ---------- identity ----------

/** Token a bot's Hermes agent presents to this server's MCP endpoint. `primary` names the primary bot. */
export function mcpToken(botId: string): string {
  return crypto.createHmac('sha256', env.sessionSecret).update(`mcp:${botId}`).digest('hex');
}

export function primaryBotId(): string | null {
  return (db.prepare("SELECT id FROM bots WHERE engine='primary' LIMIT 1").get() as any)?.id ?? null;
}

export function engineKind(botId: string): EngineKind | null {
  const e = botRow(botId)?.engine;
  return e === 'primary' || e === 'managed' ? e : null;
}

const homeFor = (botId: string) => path.join(env.enginesDir, botId);

let cachedPrimaryKey: string | null = null;
function primaryKey(): string {
  if (env.hermesKey) return env.hermesKey;
  if (cachedPrimaryKey === null) cachedPrimaryKey = readDotenv(path.join(env.hermesHome, '.env')).API_SERVER_KEY ?? '';
  return cachedPrimaryKey;
}

// ---------- assignment ----------

function freePort(): number {
  const used = new Set((db.prepare('SELECT engine_port FROM bots WHERE engine_port IS NOT NULL').all() as any[]).map((r) => r.engine_port as number));
  let p = env.enginePortBase;
  while (used.has(p)) p++;
  return p;
}

/** Give a new agent bot its engine: the existing agent if nobody has it yet, otherwise one of our own. */
/** Which engine runs a Bot, deciding it once when the row does not say. */
export function kindOf(botId: string): EngineKind | null {
  try { return engineKind(botId) ?? assignEngine(botId); } catch { return null; }
}

export function assignEngine(botId: string): EngineKind {
  const b = botRow(botId);
  if (!b) throw new Error('bot not found');
  if (b.engine === 'primary' || b.engine === 'managed') return b.engine;
  if (!primaryBotId()) {
    db.prepare("UPDATE bots SET engine='primary', engine_port=NULL WHERE id=?").run(botId);
    return 'primary';
  }
  db.prepare("UPDATE bots SET engine='managed', engine_port=? WHERE id=?").run(freePort(), botId);
  return 'managed';
}

// ---------- a managed bot's Hermes home ----------

/** Model credentials a managed agent may inherit from the primary agent. Never messaging tokens. */
const SHARED_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENROUTER_API_KEY', 'KILOCODE_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'NOUS_API_KEY',
  'DEEPSEEK_API_KEY', 'GLM_API_KEY', 'DASHSCOPE_API_KEY', 'KIMI_API_KEY', 'KIMI_CN_API_KEY', 'XIAOMI_API_KEY', 'TOKENHUB_API_KEY', 'TOKENPLAN_API_KEY',
  'MINIMAX_API_KEY', 'MINIMAX_CN_API_KEY', 'MISTRAL_API_KEY', 'STEPFUN_API_KEY', 'NVIDIA_API_KEY', 'HF_TOKEN', 'FIREWORKS_API_KEY', 'DEEPINFRA_API_KEY',
  'NANOGPT_API_KEY', 'VENICE_API_KEY', 'FEATHERLESS_API_KEY', 'ARLIAI_API_KEY', 'INFERMATIC_API_KEY', 'ABLIT_KEY', 'UNCENSOREDLLM_API_KEY',
  'ORCAROUTER_API_KEY', 'NEARAI_API_KEY', 'CHUTES_API_KEY', 'ABLITERATEDLLM_API_KEY', 'UNCENSURED_API_KEY', 'UNRESTRICTED_API_KEY', 'REFUSELESS_API_KEY',
  'GROQ_API_KEY', 'TOGETHER_API_KEY', 'CEREBRAS_API_KEY', 'SAMBANOVA_API_KEY', 'PERPLEXITY_API_KEY', 'COHERE_API_KEY', 'REQUESTY_API_KEY', 'AIMLAPI_API_KEY',
  'HYPERBOLIC_API_KEY', 'LAMBDA_API_KEY', 'SILICONFLOW_API_KEY', 'BASETEN_API_KEY', 'QIANFAN_API_KEY', 'ARK_API_KEY',
  'FIRECRAWL_API_KEY', 'TAVILY_API_KEY', 'EXA_API_KEY', 'PARALLEL_API_KEY',
];

/** Parts of the primary agent's config a managed agent starts from, so it reaches the same models. */
const SHARED_CONFIG = ['model', 'providers', 'custom_providers', 'auxiliary', 'fallback_model', 'fallback_providers'];

function soul(b: any): string {
  const owner = (db.prepare('SELECT name FROM users WHERE id=?').get(b.user_id) as any)?.name ?? 'the user';
  const role = b.label ? `, ${b.label}` : '';
  return [
    `You are ${b.name}${role}. You work for ${owner} as one of a small team of AI agents, each with its own screen on a shared computer.`,
    b.description ? `\n${b.description}` : '',
    '\nYou are direct, warm and brief. You do the work rather than describe it, and you say plainly what you did and what you could not do.',
    '',
  ].join('\n');
}

/** Rewrite the persona file after a rename or a new description. The primary agent keeps its own. */
export function syncPersona(botId: string) {
  const b = botRow(botId);
  if (!b || b.engine !== 'managed') return;
  const home = homeFor(botId);
  if (!fs.existsSync(home)) return;
  fs.writeFileSync(path.join(home, 'SOUL.md'), soul(b));
  ownEngineFile(home, path.join(home, 'SOUL.md'));
}

function extraMcpServers(): Record<string, any> {
  if (!env.extraMcpServers) return {};
  try {
    const v = JSON.parse(env.extraMcpServers);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    console.warn('[engine] EXTRA_MCP_SERVERS is not valid JSON; ignored');
    return {};
  }
}

/**
 * An earlier version wrote Strata into the config with a placeholder key, which hid the field where
 * its real key is entered. That entry is removed: the provider is now set up like the other
 * OpenAI-compatible ones, with its own key.
 */
/** An entry of the app's own providers asks the engine to list the models the provider serves. */
function ensureProviderDefaults(home: string) {
  const file = path.join(home, 'config.yaml');
  if (!fs.existsSync(file)) return;
  const cfg = readYaml(file);
  let changed = false;
  for (const x of EXTRA_PROVIDERS) {
    const entry = cfg.providers?.[x.id];
    if (entry && !entry.discover_models) { cfg.providers[x.id] = { ...entry, discover_models: true }; changed = true; }
  }
  if (changed) writePrivate(file, YAML.stringify(cfg));
}

function dropPlaceholderProviders(home: string) {
  const file = path.join(home, 'config.yaml');
  if (!fs.existsSync(file)) return;
  const cfg = readYaml(file);
  const entry = cfg.providers?.strata;
  if (!entry || entry.api_key !== 'strata-local') return;
  delete cfg.providers.strata;
  if (!Object.keys(cfg.providers).length) delete cfg.providers;
  writePrivate(file, YAML.stringify(cfg));
}

/** Create or refresh the home. config.yaml is created once; after that only the keys we own are patched. */
async function writeHome(botId: string): Promise<{ home: string; key: string; display: string | null }> {
  const b = botRow(botId);
  const home = homeFor(botId);
  const osUser = ensureBotUser(botId, home);
  const team = ensureTeamGroup(b.user_id);
  if (osUser && team) addUserToTeamGroup(osUser, team);
  ensureBotDir(home, osUser);
  ensureBotDir(path.join(home, 'logs'), osUser);
  ensureBotDir(path.join(home, 'locks'), osUser);
  seedHermesDependencies(home, osUser);
  syncGitCredentials(home, osUser);

  // Its screen decides which display and which Chrome it drives.
  let display: string | null = null;
  let cdp = '';
  try {
    const s = await screenFor(b.user_id, botId);
    display = displayFor(s.screenId);
    cdp = cdpUrlFor(botId, s.screenId);
  } catch (e: any) {
    console.warn(`[engine] no screen for ${b.name} yet: ${e?.message ?? e}`);
  }

  if (display) {
    const n = Number(display.slice(1));
    const src = xauthFileForDisplay(n);
    if (fs.existsSync(src)) {
      const dst = path.join(home, '.Xauthority');
      try {
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o600);
        ownFile(dst, osUser);
      } catch (e: any) { console.warn(`[engine] ${b.name}: could not copy its Xauthority: ${e?.message ?? e}`); }
    }
  }

  const cwd = `/root/corbot/files/${botId}`;
  ensureTeamDir(cwd, osUser, team, { recursive: true });

  const cfgFile = path.join(home, 'config.yaml');
  const fresh = !fs.existsSync(cfgFile);

  // A new Bot inherits provider keys and sign-ins from another home of ITS OWN account, never from
  // the primary home of a different account. The newest same-account .env wins.
  const primaryBot = db.prepare("SELECT user_id FROM bots WHERE engine='primary' AND deleted_at IS NULL LIMIT 1").get() as any;
  const sources: { home: string; mtime: number }[] = [];
  for (const other of db.prepare("SELECT id FROM bots WHERE user_id=? AND id<>? AND COALESCE(kind,'agent') <> 'room'").all(b.user_id, botId) as any[]) {
    const h = homeFor(other.id);
    const f = path.join(h, '.env');
    if (fs.existsSync(f)) sources.push({ home: h, mtime: fs.statSync(f).mtimeMs });
  }
  if (primaryBot?.user_id === b.user_id) {
    const f = path.join(env.hermesHome, '.env');
    if (fs.existsSync(f)) sources.push({ home: env.hermesHome, mtime: fs.statSync(f).mtimeMs });
  }
  sources.sort((x, y) => x.mtime - y.mtime);
  const accountEnv: Record<string, string> = {};
  for (const s of sources) {
    const e = readDotenv(path.join(s.home, '.env'));
    for (const k of SHARED_ENV) if (e[k]) accountEnv[k] = e[k];
  }

  const cfg = fresh ? {} : readYaml(cfgFile);
  if (fresh) {
    const primary = readYaml(path.join(env.hermesHome, 'config.yaml'));
    for (const k of SHARED_CONFIG) if (primary[k] !== undefined) cfg[k] = primary[k];
    cfg.agent = { reasoning_effort: 'medium' };
  }
  applyMemoryToConfig(cfg, accountMemory(b.user_id));
  cfg.platform_toolsets = { ...(cfg.platform_toolsets ?? {}), api_server: ['hermes-api-server', ...(display ? ['computer_use'] : [])] };
  cfg.terminal = { ...(cfg.terminal ?? {}), cwd };
  if (cdp) cfg.browser = { ...(cfg.browser ?? {}), cdp_url: cdp };
  cfg.mcp_servers = {
    ...(cfg.mcp_servers ?? {}),
    ...extraMcpServers(),
    corbot: { url: `${env.mcpBaseUrl}/mcp/${botId}`, headers: { Authorization: `Bearer ${mcpToken(botId)}` }, timeout: 1800, connect_timeout: 30 },
  };
  writePrivate(cfgFile, YAML.stringify(cfg));

  if (!fs.existsSync(path.join(home, 'SOUL.md'))) {
    fs.writeFileSync(path.join(home, 'SOUL.md'), soul(b));
    ownEngineFile(home, path.join(home, 'SOUL.md'));
  }

  // Subscription sign-ins live in auth.json. Start from the newest same-account Bot's; later sign-ins are this bot's own.
  const auth = path.join(home, 'auth.json');
  const sourceAuth = [...sources].reverse().map((s) => path.join(s.home, 'auth.json')).find((f) => fs.existsSync(f));
  if (!fs.existsSync(auth)) {
    try { if (sourceAuth) writePrivate(auth, fs.readFileSync(sourceAuth, 'utf8')); } catch { /* that home has none */ }
  } else if (primaryBot?.user_id !== b.user_id && sourceAuth) {
    // Same healing for a sign-in copied from another account's primary before the account had its own.
    try {
      const primaryAuth = fs.readFileSync(path.join(env.hermesHome, 'auth.json'), 'utf8');
      if (fs.readFileSync(auth, 'utf8') === primaryAuth) writePrivate(auth, fs.readFileSync(sourceAuth, 'utf8'));
    } catch { /* keep what is there */ }
  }

  // .env is ours entirely: the API server plus inherited model keys. Keys the user added by hand are kept.
  const primaryEnv = readDotenv(path.join(env.hermesHome, '.env'));
  const envFile = path.join(home, '.env');
  const mine = readDotenv(envFile);
  const key = mine.API_SERVER_KEY || crypto.randomBytes(24).toString('hex');
  const vars: Record<string, string> = { ...mine };
  for (const k of SHARED_ENV) {
    const v = accountEnv[k] ?? process.env[k];
    if (!v) continue;
    if (!vars[k]) vars[k] = v;
    // A Bot created before this account's key was set may hold a copy of the primary account's key;
    // replace that stale borrowed value, but keep a key set specifically on this Bot.
    else if (primaryBot?.user_id !== b.user_id && primaryEnv[k] === vars[k] && v !== vars[k]) vars[k] = v;
  }
  Object.assign(vars, { API_SERVER_ENABLED: 'true', API_SERVER_KEY: key, API_SERVER_PORT: String(b.engine_port), API_SERVER_HOST: '127.0.0.1' });
  if (cdp) vars.BROWSER_CDP_URL = cdp; else delete vars.BROWSER_CDP_URL;
  writePrivate(envFile, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');

  return { home, key, display };
}

// ---------- a managed bot's gateway ----------

async function healthy(url: string, timeoutMs = 2500): Promise<any | null> {
  try {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function keyAccepted(url: string, key: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/v1/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(4000) });
    return r.ok;
  } catch { return false; }
}

/** The DISPLAY a running gateway was started with, or null when it has none. */
function gatewayDisplay(pid: number | null): string | null {
  if (!pid) return null;
  try {
    const raw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
    const item = raw.split('\0').find((x) => x.startsWith('DISPLAY='));
    return item ? item.slice('DISPLAY='.length) : null;
  } catch { return null; }
}

/** The gateway's pid, but only if the pid file belongs to this home and the process is alive. */
function gatewayPid(home: string): number | null {
  let raw = '';
  try { raw = fs.readFileSync(path.join(home, 'gateway.pid'), 'utf8').trim(); } catch { return null; }
  let pid = NaN;
  try {
    const j = JSON.parse(raw);
    if (typeof j === 'number') pid = j;
    else {
      if (j?.hermes_home && path.resolve(j.hermes_home) !== path.resolve(home)) return null;
      pid = Number(j?.pid);
    }
  } catch { pid = Number(raw); }
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try { process.kill(pid, 0); } catch { return null; }
  try {
    if (!fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('gateway')) return null;
  } catch { /* no /proc: trust the pid file */ }
  return pid;
}

/**
 * Stop a gateway this app started, and do it fast: a stop has to end what the engine is doing now,
 * not in ten seconds. It is not started again here: the next turn starts it.
 */
export async function stopEngine(botId: string): Promise<void> {
  if (engineKind(botId) !== 'managed') return;
  const home = homeFor(botId);
  const pid = gatewayPid(home);
  if (!pid) return;
  const signal = (sig: NodeJS.Signals) => {
    try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } }
  };
  signal('SIGTERM');
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { process.kill(pid, 0); } catch { return; }
  }
  signal('SIGKILL');
}

async function stopGateway(botId: string) {
  const home = homeFor(botId);
  const pid = gatewayPid(home);
  if (!pid) return;
  const signal = (sig: NodeJS.Signals) => {
    try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } }
  };
  signal('SIGTERM');
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { process.kill(pid, 0); } catch { return; }
  }
  signal('SIGKILL');
  await new Promise((r) => setTimeout(r, 300));
}

const starting = new Map<string, Promise<void>>();
const failures = new Map<string, string>();
const keys = new Map<string, string>();

function managedUrl(botId: string): string {
  return `http://127.0.0.1:${botRow(botId).engine_port}`;
}

function managedKey(botId: string): string {
  let k = keys.get(botId);
  if (!k) {
    k = readDotenv(path.join(homeFor(botId), '.env')).API_SERVER_KEY ?? '';
    if (k) keys.set(botId, k);
  }
  return k;
}

async function startGateway(botId: string): Promise<void> {
  const b = botRow(botId);
  if (!b || b.engine !== 'managed') throw new Error('not a managed engine');
  if (!b.engine_port) db.prepare('UPDATE bots SET engine_port=? WHERE id=?').run(freePort(), botId);
  const url = managedUrl(botId);

  // A gateway from an earlier run of this server is still good only if it watches the Bot's current
  // screen: after a screen move or repair, a gateway left on the old display would drive someone else's.
  const expectedDisplay = await screenFor(b.user_id, botId).then((s) => displayFor(s.screenId)).catch(() => null);
  if ((await healthy(url)) && managedKey(botId) && (await keyAccepted(url, managedKey(botId)))) {
    const home = homeFor(botId);
    syncGitCredentials(home, botOsUser(botId));
    const pid = gatewayPid(home);
    if (!expectedDisplay || gatewayDisplay(pid) === expectedDisplay) return;
    console.warn(`[engine] ${b.name}: gateway watches ${gatewayDisplay(pid) ?? 'no display'}, expected ${expectedDisplay}; restarting it`);
    await stopGateway(botId);
  }
  if (await healthy(url)) {
    if (gatewayPid(homeFor(botId))) await stopGateway(botId);
    else throw new Error(`Port ${botRow(botId).engine_port} is taken by something else.`);
  }

  const { home, key, display } = await writeHome(botId);
  keys.set(botId, key);
  if (gatewayPid(home)) await stopGateway(botId);
  const osUser = botOsUser(botId) ?? ensureBotUser(botId, home);

  const log = fs.openSync(path.join(home, 'logs', 'gateway.out.log'), 'a');
  const bin = hermesBinFor('managed');
  // `setpriv --init-groups` is what gives the gateway its team group; a plain uid/gid option would
  // drop supplementary groups and lock it out of the shared team folders.
  const child = osUser
    ? spawn('/usr/bin/setpriv', ['--reuid', String(osUser.uid), '--regid', String(osUser.gid), '--init-groups', '--', bin, 'gateway', 'run', '--no-supervise'], {
        cwd: home,
        detached: true,
        stdio: ['ignore', log, log],
        // Only what the agent needs. None of this server's secrets, and nothing of the primary agent's messaging.
        env: {
          PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          HOME: home,
          USER: osUser.name,
          LOGNAME: osUser.name,
          LANG: process.env.LANG ?? 'C.UTF-8',
          HERMES_HOME: home,
          HERMES_GATEWAY_LOCK_DIR: path.join(home, 'locks'),
          // Hermes' browser tool talks to a helper process it finds under this folder. With the default
          // (one folder per HOME) every agent on the computer would end up driving the same browser.
          BH_HOME: path.join(home, 'browser-harness'),
          XAUTHORITY: path.join(home, '.Xauthority'),
          ...(display ? { DISPLAY: display } : {}),
        },
      })
    : spawn(bin, ['gateway', 'run', '--no-supervise'], {
        cwd: home,
        detached: true,
        stdio: ['ignore', log, log],
        env: {
          PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          HOME: process.env.HOME ?? '/root',
          USER: process.env.USER ?? 'root',
          LANG: process.env.LANG ?? 'C.UTF-8',
          HERMES_HOME: home,
          HERMES_GATEWAY_LOCK_DIR: path.join(home, 'locks'),
          BH_HOME: path.join(home, 'browser-harness'),
          XAUTHORITY: path.join(home, '.Xauthority'),
          ...(display ? { DISPLAY: display } : {}),
        },
      });
  fs.closeSync(log);
  let exited: string | null = null;
  child.once('error', (e) => { exited = `could not run ${bin}: ${e.message}`; });
  child.once('exit', (code) => { exited = `the agent stopped while starting (exit ${code}). See ${path.join(home, 'logs', 'gateway.out.log')}`; });
  child.unref();

  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (exited) throw new Error(exited);
    if (await healthy(url, 1500)) {
      console.log(`[engine] ${b.name}: gateway up on ${url}`);
      return;
    }
  }
  throw new Error('The agent did not come up within 90 seconds.');
}

/** Start (or adopt) the bot's gateway. Safe to call often; concurrent calls share one start. */
function ensureManaged(botId: string): Promise<void> {
  let p = starting.get(botId);
  if (!p) {
    p = startGateway(botId)
      .then(() => { failures.delete(botId); })
      .catch((e: any) => {
        const msg = String(e?.message ?? e);
        failures.set(botId, msg);
        console.warn(`[engine] ${botId}: ${msg}`);
        throw e;
      })
      .finally(() => starting.delete(botId));
    starting.set(botId, p);
  }
  return p;
}

/** Where to send this bot's turns. Starts its gateway if it is not running. */
export async function engineFor(botId: string): Promise<Engine> {
  let kind = engineKind(botId);
  if (!kind) {
    const b = botRow(botId);
    if (!b) throw new Error('bot not found');
    if (b.kind === 'room') throw new Error('A group chat has no agent of its own.');
    kind = assignEngine(botId);
  }
  if (kind === 'primary') return { kind, url: env.hermesUrl, key: primaryKey(), home: env.hermesHome };
  const url = managedUrl(botId);
  if (!(await healthy(url, 1500)) || !managedKey(botId)) await ensureManaged(botId);
  return { kind, url, key: managedKey(botId), home: homeFor(botId) };
}

/** The bot's Hermes home, without starting anything (memory files, sign-in commands). */
export function engineHome(botId: string): string | null {
  const kind = engineKind(botId);
  return kind === 'primary' ? env.hermesHome : kind === 'managed' ? homeFor(botId) : null;
}

/**
 * The provider pinned in this bot's own config.yaml (`model.provider`), if any. Hermes' api_server
 * only applies an explicit request `model` when a `provider` accompanies it; without one it falls back
 * to the config default, so a per-bot model change would be silently ignored. This lets callers send
 * the config provider even when the bot row never had one persisted.
 */
export function configProvider(botId: string): string | null {
  const home = engineHome(botId);
  if (!home) return null;
  try {
    const cfg = readYaml(path.join(home, 'config.yaml'));
    const p = cfg?.model?.provider;
    return typeof p === 'string' && p.trim() ? p.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Hermes can run a private screen of its own for a profile (its "Bot Desktop": an Xvnc display with
 * state in <home>/bot-desktop). While that screen is up, the agent's computer-use tool acts there and
 * not on the screen this app shows (so does its browser tool, unless the config pins it to a Chrome
 * with `browser.cdp_url`), so the user could be watching an idle desktop.
 */
export function ownScreenOn(botId: string): boolean {
  const home = engineHome(botId);
  if (!home) return false;
  const dir = path.join(home, 'bot-desktop');
  try {
    // launcher.pid holds "<pid> <create time>"; the env file appears once the screen is usable.
    const pid = Number(fs.readFileSync(path.join(dir, 'launcher.pid'), 'utf8').trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid <= 1 || !fs.existsSync(path.join(dir, 'env'))) return false;
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === 'EPERM';
  }
}

/** Ask Hermes to stop that private screen. Hermes refuses while a person is using it; the refusal is passed on. */
export function stopOwnScreen(botId: string): Promise<void> {
  const home = engineHome(botId);
  if (!home) return Promise.reject(new Error('This bot has no agent.'));
  return new Promise((resolve, reject) => {
    execFile(hermesBinFor(engineKind(botId)), ['computer-use', 'screen', 'stop'], { env: { ...process.env, HERMES_HOME: home }, timeout: 60_000 }, (err, stdout, stderr) => {
      if (!ownScreenOn(botId)) return resolve();
      const said = `${stderr || ''}\n${stdout || ''}`.trim().split('\n').filter(Boolean).pop();
      reject(new Error(said || (err ? String(err.message) : 'The screen is still running.')));
    });
  });
}

/** Start the gateway in the background (after creating a bot, or on server start). */
export function provisionEngine(botId: string) {
  if (engineKind(botId) === 'managed') ensureManaged(botId).catch(() => {});
}

/**
 * After a hard stop, the engine's thread for a bot points at a response that never finished, and the
 * next turn would fail on it. The thread is dropped: the engine starts a fresh one next time. What
 * the app shows of the conversation stays; what the engine remembered of it does not.
 */
export function forgetInterruptedThread(botId: string): void {
  const home = engineHome(botId);
  if (!home) return;
  const drop = (file: string, sql: string, arg?: string) => {
    try {
      const db = new Database(path.join(home, file));
      try { arg ? db.prepare(sql).run(arg) : db.prepare(sql).run(); } finally { db.close(); }
    } catch { /* nothing to forget, or a file the engine does not have */ }
  };
  drop('response_store.db', 'DELETE FROM conversations WHERE name LIKE ?', `corbot-${botId}-%`);
  drop('state.db', 'DELETE FROM session_turn_leases');
}

/**
 * The main bot's engine belongs to the machine, not to this app: it is stopped and started again
 * through its own service. Used when a stop has to be sure that nothing keeps running behind the
 * app's back, like a local model that does not notice its client is gone.
 */
export function restartPrimary(botId: string): void {
  const run = (args: string[]) => new Promise<void>((resolve) => {
    try { execFile('systemctl', args, { timeout: 20_000 }, () => resolve()); } catch { resolve(); }
  });
  void (async () => {
    await run(['stop', 'corbot-hermes']);
    forgetInterruptedThread(botId);
    await run(['start', 'corbot-hermes']);
  })();
}

export async function restartEngine(botId: string): Promise<void> {
  if (engineKind(botId) !== 'managed') return;
  await starting.get(botId)?.catch(() => {});
  await stopGateway(botId);
  optionsCache.delete(botId);
  provisionEngine(botId);
}

/** The bot is gone: stop its gateway and delete its home. The primary agent is left alone. */
export async function removeEngine(botId: string): Promise<void> {
  const home = homeFor(botId);
  if (!fs.existsSync(home)) return;
  await starting.get(botId)?.catch(() => {});
  await stopGateway(botId);
  keys.delete(botId);
  failures.delete(botId);
  optionsCache.delete(botId);
  if (path.resolve(home).startsWith(path.resolve(env.enginesDir) + path.sep)) fs.rmSync(home, { recursive: true, force: true });
}

/** Put a Bot's engine to sleep without losing anything: its gateway stops, its home stays for an undo. */
export async function parkEngine(botId: string): Promise<void> {
  if (engineKind(botId) !== 'managed') return;
  await starting.get(botId)?.catch(() => {});
  await stopGateway(botId);
  failures.delete(botId);
  optionsCache.delete(botId);
}

/** A primary Bot runs as its own account: give it its file folder and a terminal cwd it can write. */
function preparePrimaryBot(botId: string) {
  const user = primaryOsUser();
  if (!user) return;
  const b = botRow(botId);
  const team = b?.user_id ? ensureTeamGroup(b.user_id) : null;
  if (team) addUserToTeamGroup(user, team);
  // Hermes tightens its own home to 700 on startup; keep the shared runtime reachable for the other Bots.
  try { fs.chmodSync('/root', 0o711); } catch { /* best effort */ }
  try { fs.chmodSync(env.hermesHome, 0o711); } catch { /* not present yet */ }
  for (const dir of [path.join(env.hermesHome, 'hermes-agent'), path.join(env.hermesHome, 'tools'), path.join(env.hermesHome, 'installs')]) {
    try { fs.chmodSync(dir, 0o755); } catch { /* not present yet */ }
  }
  const cwd = `/root/corbot/files/${botId}`;
  ensureTeamDir(cwd, user, team);
  syncGitCredentials(env.hermesHome, user);
  const cfgFile = path.join(env.hermesHome, 'config.yaml');
  if (!fs.existsSync(cfgFile)) return;
  const cfg = readYaml(cfgFile);
  if (!cfg.terminal?.cwd || cfg.terminal.cwd === '/root/corbot/files') {
    cfg.terminal = { ...(cfg.terminal ?? {}), cwd };
    writePrivate(cfgFile, YAML.stringify(cfg));
  }
}

/** On server start: give older bots an engine, then bring the managed gateways up. */
export function initEngines() {
  fs.mkdirSync(env.enginesDir, { recursive: true });
  dropPlaceholderProviders(env.hermesHome);
  ensureProviderDefaults(env.hermesHome);
  const primary = db.prepare("SELECT id FROM bots WHERE engine='primary' AND deleted_at IS NULL LIMIT 1").get() as any;
  if (primary) { try { preparePrimaryBot(primary.id); } catch (e: any) { console.warn('[engine] primary files:', e?.message ?? e); } }
  const bots = db.prepare("SELECT id, is_primary FROM bots WHERE engine IS NULL AND COALESCE(kind,'agent') <> 'room' AND COALESCE(hidden,0)=0 AND deleted_at IS NULL ORDER BY is_primary DESC, created_at ASC").all() as any[];
  for (const b of bots) assignEngine(b.id);
  for (const b of db.prepare("SELECT id FROM bots WHERE engine='managed' AND deleted_at IS NULL").all() as any[]) {
    try { dropPlaceholderProviders(homeFor(b.id)); ensureProviderDefaults(homeFor(b.id)); } catch { /* the home is written when the gateway starts */ }
    provisionEngine(b.id);
  }
}

// ---------- what the settings panel shows ----------

/** Order of the providers that are not connected yet: the ones people ask for first, the rest by name. */
const WELL_KNOWN = [
  'anthropic', 'openai-codex', 'openai-api', 'gemini', 'xai-oauth', 'xai', 'kilocode', 'openrouter', 'nous',
  'deepseek', 'zai', 'alibaba', 'kimi-coding', 'xiaomi', 'tencent-tokenhub', 'minimax', 'mistral',
  'nanogpt', 'groq', 'togetherai', 'cerebras', 'sambanova', 'perplexity', 'cohere', 'requesty', 'aimlapi',
  'siliconflow', 'baseten', 'volcengine', 'qianfan', 'lambda', 'hyperbolic', 'venice', 'featherless', 'arliai',
  'infermatic', 'abliteration', 'uncensoredllm', 'orcarouter', 'nearai', 'chutes', 'abliteratedllm', 'uncensuredai',
  'unrestricted', 'refuseless',
];

/** Names that say what the provider is known for, where Hermes' own name does not. */
const DISPLAY_NAME: Record<string, string> = {
  anthropic: 'Claude (Anthropic)', zai: 'GLM (Z.AI)', alibaba: 'Qwen (Alibaba Cloud)', 'kimi-coding': 'Kimi (Moonshot)', 'kimi-coding-cn': 'Kimi (Moonshot, China)',
  xiaomi: 'MiMo (Xiaomi)', 'tencent-tokenhub': 'Hunyuan (Tencent TokenHub)', 'tencent-tokenplan': 'Hunyuan (Tencent TokenPlan)',
};

/** Readable name of a provider slug, for places that show past usage without the provider row. */
export function providerLabel(id?: string | null): string {
  const key = String(id ?? '').trim();
  if (!key) return '';
  if (DISPLAY_NAME[key]) return DISPLAY_NAME[key];
  const extra = EXTRA_PROVIDERS.find((x) => x.id === key);
  if (extra) return extra.name;
  const names: Record<string, string> = {
    kilocode: 'Kilo Code', 'openai-api': 'OpenAI API', 'openai-codex': 'ChatGPT / Codex', gemini: 'Google AI Studio',
    'xai-oauth': 'xAI Grok OAuth', xai: 'xAI', openrouter: 'OpenRouter', nous: 'Nous Portal', deepseek: 'DeepSeek',
    alibaba: 'Qwen (Alibaba Cloud)', 'kimi-coding': 'Kimi (Moonshot)', 'kimi-coding-cn': 'Kimi (Moonshot, China)',
    xiaomi: 'MiMo (Xiaomi)', 'tencent-tokenhub': 'Hunyuan (Tencent)', minimax: 'MiniMax', 'minimax-cn': 'MiniMax (China)',
    'minimax-oauth': 'MiniMax', huggingface: 'Hugging Face', fireworks: 'Fireworks AI', deepinfra: 'DeepInfra',
    nvidia: 'NVIDIA NIM', stepfun: 'StepFun', mistral: 'Mistral', anthropic: 'Claude (Anthropic)', zai: 'GLM (Z.AI)',
  };
  return names[key] ?? key.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Hermes providers whose catalogue is known to mix general and uncensored models. */
const HERMES_CATEGORY: Record<string, ProviderCategory> = {
  openrouter: 'mixed',
  huggingface: 'mixed',
};

/** Hermes names the key setting only while a provider is not connected; these let a key be replaced afterwards. */
const KEY_ENV: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY', 'openai-api': 'OPENAI_API_KEY', gemini: 'GOOGLE_API_KEY', xai: 'XAI_API_KEY', kilocode: 'KILOCODE_API_KEY', openrouter: 'OPENROUTER_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY', zai: 'GLM_API_KEY', alibaba: 'DASHSCOPE_API_KEY', 'kimi-coding': 'KIMI_API_KEY', 'kimi-coding-cn': 'KIMI_CN_API_KEY', xiaomi: 'XIAOMI_API_KEY',
  'tencent-tokenhub': 'TOKENHUB_API_KEY', 'tencent-tokenplan': 'TOKENPLAN_API_KEY', minimax: 'MINIMAX_API_KEY', 'minimax-cn': 'MINIMAX_CN_API_KEY',
};

/**
 * Providers Hermes has no entry for. Each is an OpenAI-compatible endpoint, added to the agent's
 * config as a named provider when its key is saved.
 */
const EXTRA_PROVIDERS: {
  id: string; name: string; api: string; keyEnv: string; models: string[];
  local?: boolean; category?: ProviderCategory;
}[] = [
  { id: 'mistral', name: 'Mistral', api: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY', category: 'standard', models: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'codestral-latest', 'devstral-medium-latest', 'magistral-medium-latest'] },

  // Aggregators and open-model catalogues, including uncensored / abliterated models.
  { id: 'nanogpt', name: 'NanoGPT', api: 'https://api.nano-gpt.com/api/v1', keyEnv: 'NANOGPT_API_KEY', category: 'mixed', models: ['openai/gpt-6.1-sol', 'anthropic/claude-sonnet-5', 'deepseek/deepseek-v4.1-flash-1214', 'qwen/qwen4-35b-a3b-uncensored', 'z-ai/glm-5.3-uncensored', 'venice-uncensored'] },
  { id: 'venice', name: 'Venice AI', api: 'https://api.venice.ai/api/v1', keyEnv: 'VENICE_API_KEY', category: 'mixed', models: ['venice-uncensored-role-play', 'venice-uncensored-1-2', 'deepseek-v4-1-flash-uncensored', 'glm-5-3-flash-uncensored', 'qwen-3-8-27b'] },
  { id: 'featherless', name: 'Featherless AI', api: 'https://api.featherless.ai/v1', keyEnv: 'FEATHERLESS_API_KEY', category: 'mixed', models: ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3.8-27B', 'meta-llama/Meta-Llama-3.1-8B-Instruct'] },
  { id: 'arliai', name: 'Arli AI', api: 'https://api.arliai.com/v1', keyEnv: 'ARLIAI_API_KEY', category: 'mixed', models: [] },
  { id: 'infermatic', name: 'Infermatic', api: 'https://api.totalgpt.ai/v1', keyEnv: 'INFERMATIC_API_KEY', category: 'uncensored', models: [] },
  { id: 'abliteration', name: 'Abliteration.ai', api: 'https://api.abliteration.ai/v1', keyEnv: 'ABLIT_KEY', category: 'uncensored', models: ['abliterated-model', 'abliterated-model-large', 'abliterated-model-large-flash', 'abliterated-model-large-v2'] },
  { id: 'uncensoredllm', name: 'UncensoredLLM', api: 'https://api.uncensoredllm.ai/v1', keyEnv: 'UNCENSOREDLLM_API_KEY', category: 'uncensored', models: [] },
  { id: 'orcarouter', name: 'OrcaRouter', api: 'https://api.orcarouter.ai/v1', keyEnv: 'ORCAROUTER_API_KEY', category: 'mixed', models: ['orcarouter/auto', 'orca/orcacyber-glm-5.3-flash', 'orca/orcacyber-qwen4-35b-a3b', 'anthropic/claude-sonnet-5'] },
  { id: 'nearai', name: 'NEAR AI Cloud', api: 'https://cloud-api.near.ai/v1', keyEnv: 'NEARAI_API_KEY', category: 'mixed', models: ['deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated', 'deepseek-ai/DeepSeek-V4.1-Flash-1214-abliterated', 'Qwen/Qwen3.8-27B-abliterated', 'openai/gpt-6.1-sol', 'anthropic/claude-sonnet-5-5'] },
  { id: 'chutes', name: 'Chutes', api: 'https://llm.chutes.ai/v1', keyEnv: 'CHUTES_API_KEY', category: 'mixed', models: ['dealignai/DeepSeek-V4.1-Flash-1214-UNCENSORED-TEE', 'dealignai/GLM-5.3-Flash-UNCENSORED-TEE', 'Qwen/Qwen4-35B-A3B-TEE', 'deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE'] },
  { id: 'abliteratedllm', name: 'AbliteratedLLM', api: 'https://api.abliteratedllm.dev/v1', keyEnv: 'ABLITERATEDLLM_API_KEY', category: 'uncensored', models: ['deepseek-v4.1-flash-1017', 'glm-5.3-flash-abliterated', 'kimi-k3', 'qwen3.8-max'] },
  { id: 'uncensuredai', name: 'UncensuredAI', api: 'https://uncensuredai.com/v1', keyEnv: 'UNCENSURED_API_KEY', category: 'uncensored', models: ['deepseek-v4.1-flash-abliterated', 'glm-5.3-abliterated', 'glm-5.3-flash-abliterated'] },
  { id: 'unrestricted', name: 'Unrestricted', api: 'https://api.unrestricted.sh/v1', keyEnv: 'UNRESTRICTED_API_KEY', category: 'uncensored', models: ['deepseek-v4.1-flash-uncensored', 'glm-5.3-flash-uncensored', 'qwen3.8-27b-uncensored'] },
  { id: 'refuseless', name: 'Refuseless', api: 'https://api.refuseless.com/v1', keyEnv: 'REFUSELESS_API_KEY', category: 'uncensored', models: ['deepseek-v4.1-flash-abliterated', 'glm-5.3-abliterated', 'glm-5.3-flash-abliterated'] },

  // General-purpose providers.
  { id: 'groq', name: 'Groq', api: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY', category: 'standard', models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'llama-3.1-8b-instant'] },
  { id: 'togetherai', name: 'Together AI', api: 'https://api.together.xyz/v1', keyEnv: 'TOGETHER_API_KEY', category: 'standard', models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'moonshotai/Kimi-K3', 'zai-org/GLM-5.3', 'meta-models/Muse-Glimmer-30B'] },
  { id: 'cerebras', name: 'Cerebras', api: 'https://api.cerebras.ai/v1', keyEnv: 'CEREBRAS_API_KEY', category: 'standard', models: ['gpt-oss-120b', 'qwen-3.8-27b', 'inkling-2-small'] },
  { id: 'sambanova', name: 'SambaNova', api: 'https://api.sambanova.ai/v1', keyEnv: 'SAMBANOVA_API_KEY', category: 'standard', models: ['GLM-5.3', 'MiniMax-M3.1-Flash', 'gpt-oss-120b', 'gemma-4-31B-it'] },
  { id: 'perplexity', name: 'Perplexity', api: 'https://api.perplexity.ai', keyEnv: 'PERPLEXITY_API_KEY', category: 'standard', models: ['sonar', 'sonar-pro', 'sonar-reasoning-pro', 'sonar-deep-research'] },
  { id: 'cohere', name: 'Cohere', api: 'https://api.cohere.ai/compatibility/v1', keyEnv: 'COHERE_API_KEY', category: 'standard', models: ['command-a-plus-05-2026', 'command-a-03-2025', 'command-a-reasoning-08-2025', 'command-r-plus-08-2024'] },
  { id: 'requesty', name: 'Requesty', api: 'https://router.requesty.ai/v1', keyEnv: 'REQUESTY_API_KEY', category: 'standard', models: ['claude-sonnet-5-5', 'gpt-6.1-sol', 'gemini-3.1-pro-preview', 'glm-5.3'] },
  { id: 'aimlapi', name: 'AI/ML API', api: 'https://api.aimlapi.com/v1', keyEnv: 'AIMLAPI_API_KEY', category: 'standard', models: ['openai/gpt-6.1-sol', 'anthropic/claude-sonnet-5', 'deepseek/deepseek-v4.1-flash', 'google/gemini-3.8-flash'] },
  { id: 'hyperbolic', name: 'Hyperbolic', api: 'https://api.hyperbolic.xyz/v1', keyEnv: 'HYPERBOLIC_API_KEY', category: 'standard', models: [] },
  { id: 'lambda', name: 'Lambda', api: 'https://api.lambda.ai/v1', keyEnv: 'LAMBDA_API_KEY', category: 'standard', models: [] },
  { id: 'siliconflow', name: 'SiliconFlow', api: 'https://api.siliconflow.com/v1', keyEnv: 'SILICONFLOW_API_KEY', category: 'standard', models: ['deepseek-ai/DeepSeek-V4-Pro', 'Qwen/Qwen3.8-2.4T-A95B', 'zai-org/GLM-5.3', 'moonshotai/Kimi-K3'] },
  { id: 'baseten', name: 'Baseten', api: 'https://inference.baseten.co/v1', keyEnv: 'BASETEN_API_KEY', category: 'standard', models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'moonshotai/Kimi-K3', 'zai-org/GLM-5.3', 'openai/gpt-oss-120b'] },
  { id: 'qianfan', name: 'Baidu Qianfan', api: 'https://qianfan.baidubce.com/v2', keyEnv: 'QIANFAN_API_KEY', category: 'standard', models: [] },
  { id: 'volcengine', name: 'Volcengine Ark', api: 'https://ark.cn-beijing.volces.com/api/v3', keyEnv: 'ARK_API_KEY', category: 'standard', models: ['doubao-seed-2-1-pro-260915', 'deepseek-v4-1-flash-261214', 'kimi-k3-1-pro-261024', 'glm-5-4-261123'] },

  // Servers that run models on a machine and answer with the OpenAI API. They take any key, and their address can be changed.
  { id: 'strata', name: 'Strata', api: 'http://127.0.0.1:8080/v1', keyEnv: 'STRATA_API_KEY', models: [], local: true, category: 'local' },
  { id: 'ollama', name: 'Ollama', api: 'http://127.0.0.1:11434/v1', keyEnv: 'OLLAMA_API_KEY', models: [], local: true, category: 'local' },
  { id: 'llamacpp', name: 'llama.cpp', api: 'http://127.0.0.1:8080/v1', keyEnv: 'LLAMACPP_API_KEY', models: [], local: true, category: 'local' },
  { id: 'vllm', name: 'vLLM', api: 'http://127.0.0.1:8000/v1', keyEnv: 'VLLM_API_KEY', models: [], local: true, category: 'local' },
  { id: 'localai', name: 'LocalAI', api: 'http://127.0.0.1:8080/v1', keyEnv: 'LOCALAI_API_KEY', models: [], local: true, category: 'local' },
  { id: 'jan', name: 'Jan', api: 'http://127.0.0.1:1337/v1', keyEnv: 'JAN_API_KEY', models: [], local: true, category: 'local' },
  { id: 'koboldcpp', name: 'KoboldCpp', api: 'http://127.0.0.1:5001/v1', keyEnv: 'KOBOLDCPP_API_KEY', models: [], local: true, category: 'local' },
  { id: 'tgi', name: 'Text Generation Inference', api: 'http://127.0.0.1:8080/v1', keyEnv: 'TGI_API_KEY', models: [], local: true, category: 'local' },
  { id: 'sglang', name: 'SGLang', api: 'http://127.0.0.1:30000/v1', keyEnv: 'SGLANG_API_KEY', models: [], local: true, category: 'local' },
  { id: 'tabbyapi', name: 'TabbyAPI', api: 'http://127.0.0.1:5000/v1', keyEnv: 'TABBYAPI_API_KEY', models: [], local: true, category: 'local' },
  { id: 'oobabooga', name: 'Text Generation Web UI', api: 'http://127.0.0.1:5005/v1', keyEnv: 'OOBABOOGA_API_KEY', models: [], local: true, category: 'local' },
];

/** An address that points at the machine itself: the ones a person may have to change. */
const localAddress = (url: string) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(url);

/** Providers of the engine that run on a machine: where they answer is a setting of the engine's own. */
const URL_ENV: Record<string, { env: string; url: string }> = {
  lmstudio: { env: 'LM_BASE_URL', url: 'http://127.0.0.1:1234/v1' },
};

/**
 * Address and key of a model server that runs on a machine (Strata, Ollama, vLLM, LM Studio…), read
 * from this Bot's engine config (where the Engine panel saved its address), with the built-in
 * address as fallback. Used by whoever talks to that server outside Hermes (the Pilot).
 */
export function localServer(botId: string, providerId: string): { url: string; keyEnv: string; key: string } | null {
  const extra = EXTRA_PROVIDERS.find((x) => x.id === providerId && x.local);
  const own = URL_ENV[providerId];
  if (!extra && !own) return null;
  let url = extra?.api ?? own!.url;
  let keyEnv = extra?.keyEnv ?? '';
  let key = '';
  const home = engineHome(botId);
  if (home) {
    try {
      const cfg = readYaml(path.join(home, 'config.yaml'));
      const entry = extra ? cfg?.providers?.[providerId] : undefined;
      if (entry && typeof entry.api === 'string' && entry.api.trim()) url = entry.api.trim();
      if (entry && typeof entry.key_env === 'string' && entry.key_env.trim()) keyEnv = entry.key_env.trim();
      const saved = readDotenv(path.join(home, '.env'));
      if (own && typeof saved[own.env] === 'string' && saved[own.env].trim()) url = saved[own.env].trim();
      if (keyEnv) key = String(saved[keyEnv] ?? '').trim() || String((process.env as any)[keyEnv] ?? '').trim();
    } catch { /* built-in address and no key */ }
  }
  return { url, keyEnv, key };
}

/** The providers whose models run on a machine: only these keep working after a client is gone. */
const LOCAL_PROVIDERS = new Set([...EXTRA_PROVIDERS.filter((p) => p.local).map((p) => p.id), ...Object.keys(URL_ENV)]);

/**
 * Is this bot's model served by a machine (Strata, Ollama, llama.cpp, LM Studio…)? A stop only has to
 * cut the engine loose for those: a model in a data centre stops as soon as its request is closed.
 */
export function usesLocalModel(botId: string): boolean {
  try {
    const b = botRow(botId);
    const provider = b?.provider || configProvider(botId) || '';
    return !!provider && LOCAL_PROVIDERS.has(provider);
  } catch { return false; }
}

/** Providers that are set up with their own tooling, not a key or a sign-in this app can start. */
const HIDDEN = new Set(['custom']);

const optionsCache = new Map<string, { at: number; data: any }>();

async function modelOptions(botId: string, e: { url: string; key: string }): Promise<any | null> {
  const hit = optionsCache.get(botId);
  if (hit && Date.now() - hit.at < 15_000) return hit.data;
  try {
    const r = await fetch(`${e.url}/api/model/options`, { headers: e.key ? { Authorization: `Bearer ${e.key}` } : {}, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const data = await r.json();
    optionsCache.set(botId, { at: Date.now(), data });
    return data;
  } catch { return null; }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string' && !!m) : []);

/** Every provider the agent knows, connected ones first, each with all of its models (recommended first). */
function toProviders(data: any, home: string | null): EngineProvider[] {
  const list: any[] = Array.isArray(data?.providers) ? data.providers : [];
  const keys = home ? readDotenv(path.join(home, '.env')) : {};
  const cfg = home && fs.existsSync(path.join(home, 'config.yaml')) ? readYaml(path.join(home, 'config.yaml')) : {};
  const out = list
    .filter((p) => p?.slug && !HIDDEN.has(p.slug))
    .map((p): EngineProvider => {
      const id = String(p.slug);
      const extra = EXTRA_PROVIDERS.find((x) => x.id === id);
      const all = [...new Set([...strings(p.featured_models), ...strings(p.models)])];
      const cfgUrl = typeof cfg.providers?.[id]?.api === 'string' && cfg.providers[id].api ? String(cfg.providers[id].api) : '';
      const isLocal = !!extra?.local || !!URL_ENV[id];
      return {
        id,
        name: DISPLAY_NAME[id] ?? String(p.name ?? id),
        // Hermes lists Anthropic as an API-key provider, yet it can also sign in to a Claude subscription. Offer that until a key is in place.
        kind: String(p.auth_type ?? '').includes('oauth') || (id === 'anthropic' && !p.authenticated) ? 'subscription' : 'api_key',
        ...((extra?.category ?? HERMES_CATEGORY[id] ?? (URL_ENV[id] ? 'local' : undefined)) ? { category: extra?.category ?? HERMES_CATEGORY[id] ?? 'local' } : {}),
        // A local model server takes any key (often none); it is usable as soon as the engine lists
        // its models or its configured address is known. Keyed providers still need their key.
        connected: extra
          ? extra.local ? (!!keys[extra.keyEnv] || !!p.authenticated || all.length > 0 || !!cfgUrl) : !!keys[extra.keyEnv]
          : URL_ENV[id] ? (!!keys[URL_ENV[id].env] || !!p.authenticated || all.length > 0 || !!cfgUrl) : !!p.authenticated,
        models: all.length ? all : extra?.models ?? [],
        keyEnv: extra?.keyEnv ?? (typeof p.key_env === 'string' && p.key_env ? p.key_env : KEY_ENV[id] ?? null),
        ...(URL_ENV[id] && (localAddress(URL_ENV[id].url) || keys[URL_ENV[id].env] || cfgUrl) ? { url: keys[URL_ENV[id].env] || cfgUrl || URL_ENV[id].url } : {}),
        ...(isLocal ? { local: true } : {}),
      };
    });
  for (const x of EXTRA_PROVIDERS) {
    const set = out.find((p) => p.id === x.id);
    const setUrl = typeof cfg.providers?.[x.id]?.api === 'string' && cfg.providers[x.id].api ? cfg.providers[x.id].api : '';
    const url = setUrl || x.api;
    // Only a provider that runs on a machine, or one whose address was changed, offers the field.
    const shown = localAddress(x.api) || !!setUrl;
    if (set) {
      if (shown) set.url = url;
      if (x.local) set.local = true;
      if (x.category) set.category = x.category;
      continue;
    }
    out.push({
      id: x.id, name: x.name, kind: 'api_key', connected: !!keys[x.keyEnv], models: x.models, keyEnv: x.keyEnv,
      ...(x.category ? { category: x.category } : {}), ...(shown ? { url } : {}), ...(x.local ? { local: true } : {}),
    });
  }
  const known = (p: EngineProvider) => (WELL_KNOWN.indexOf(p.id) < 0 ? WELL_KNOWN.length : WELL_KNOWN.indexOf(p.id));
  return out.sort((a, b) => Number(b.connected) - Number(a.connected) || known(a) - known(b) || a.name.localeCompare(b.name));
}

/** Replace, add or (with null) remove one setting in a .env file, leaving every other line as it is. */
function setDotenvVar(file: string, name: string, value: string | null) {
  let lines: string[] = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { /* no file yet */ }
  const mine = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  lines = lines.filter((l) => !mine.test(l));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (value) lines.push(`${name}=${value}`);
  writePrivate(file, lines.join('\n') + '\n');
}

/**
 * Connect a provider with an API key (or, with an empty key, disconnect it). The key goes into the
 * agent's own .env, which Hermes reads again on every turn, so no restart is needed. It is saved for
 * every bot of the same person, so connecting a provider once is enough. The key is never sent back.
 */
export async function setProviderKey(botId: string, providerId: string, key: string): Promise<void> {
  const b = botRow(botId);
  const home = engineHome(botId);
  if (!b || !home) throw new Error('This bot has no agent.');
  const value = key.trim();
  if (value && !/^[\x21-\x7e]{8,400}$/.test(value)) throw new Error('That does not look like an API key.');

  const extra = EXTRA_PROVIDERS.find((x) => x.id === providerId);
  let keyEnv = extra?.keyEnv ?? null;
  if (!keyEnv) {
    const e = engineKind(botId) === 'primary' ? { url: env.hermesUrl, key: primaryKey() } : { url: managedUrl(botId), key: managedKey(botId) };
    optionsCache.delete(botId);
    const listed = toProviders(await modelOptions(botId, e), home).find((p) => p.id === providerId);
    keyEnv = listed?.keyEnv ?? KEY_ENV[providerId] ?? null;
  }
  // Only a provider's own key setting: never the agent's server settings, which live in the same file.
  if (!keyEnv || !/^[A-Z][A-Z0-9_]{2,60}$/.test(keyEnv) || /^(API_SERVER|BROWSER|HERMES|TERMINAL)_/.test(keyEnv)) throw new Error('This provider is not connected with an API key.');

  const homes = new Set<string>([home]);
  for (const other of db.prepare("SELECT id FROM bots WHERE user_id=? AND COALESCE(kind,'agent') <> 'room'").all(b.user_id) as any[]) {
    const h = engineHome(other.id);
    if (h && fs.existsSync(h)) homes.add(h);
    optionsCache.delete(other.id);
  }
  for (const h of homes) {
    setDotenvVar(path.join(h, '.env'), keyEnv, value || null);
    if (extra) {
      // The provider's entry in the agent's config comes and goes with its key.
      const file = path.join(h, 'config.yaml');
      const cfg = readYaml(file);
      const had = cfg.providers?.[extra.id];
      if (value) cfg.providers = { ...(cfg.providers ?? {}), [extra.id]: { ...(had ?? {}), name: extra.name, api: extra.api, key_env: extra.keyEnv, transport: 'chat_completions', discover_models: true } };
      else if (had) { delete cfg.providers[extra.id]; if (!Object.keys(cfg.providers).length) delete cfg.providers; }
      if (value || had) writePrivate(file, YAML.stringify(cfg));
    }
  }
}

/** Point a provider of the app's own list at another address: Strata may run on another machine. */
export async function setProviderUrl(botId: string, providerId: string, url: string): Promise<void> {
  const b = botRow(botId);
  const home = engineHome(botId);
  const extra = EXTRA_PROVIDERS.find((x) => x.id === providerId);
  const own = URL_ENV[providerId];
  if (!b || !home) throw new Error('This bot has no agent.');
  if (!extra && !own) throw new Error('This provider has a fixed address.');
  const value = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/.test(value)) throw new Error('That is not an address.');
  const homes = new Set<string>([home]);
  for (const other of db.prepare("SELECT id FROM bots WHERE user_id=? AND COALESCE(kind,'agent') <> 'room'").all(b.user_id) as any[]) {
    const h = engineHome(other.id);
    if (h && fs.existsSync(h)) homes.add(h);
    optionsCache.delete(other.id);
  }
  for (const h of homes) {
    if (own) { setDotenvVar(path.join(h, '.env'), own.env, value); continue; }
    const file = path.join(h, 'config.yaml');
    if (!fs.existsSync(file)) continue;
    const cfg = readYaml(file);
    const entry = cfg.providers?.[extra!.id] ?? { name: extra!.name, key_env: extra!.keyEnv, transport: 'chat_completions', discover_models: true };
    // A local server needs no key: remember its address even before a key/connect action exists.
    cfg.providers = { ...(cfg.providers ?? {}), [extra!.id]: { ...entry, api: value } };
    writePrivate(file, YAML.stringify(cfg));
  }
}

// ---------- one AI provider for the whole account ----------

export interface AccountAi { provider: string | null; model: string | null }

/** The provider and model chosen once for this account (null until the person picks one). */
export function accountAi(userId: string): AccountAi {
  const r = db.prepare('SELECT provider, model FROM account_ai WHERE user_id=?').get(userId) as any;
  return { provider: r?.provider || null, model: r?.model || null };
}

/**
 * Choose the provider and model every Bot of the account uses. A Bot that had been given a provider
 * or model of its own loses it here: the new account setting applies to all of them.
 */
export function setAccountAi(userId: string, provider?: string | null, model?: string | null): AccountAi {
  const cur = accountAi(userId);
  const next: AccountAi = {
    provider: provider === undefined ? cur.provider : provider || null,
    model: model === undefined ? cur.model : model || null,
  };
  db.prepare('INSERT INTO account_ai(user_id, provider, model, updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET provider=excluded.provider, model=excluded.model, updated_at=excluded.updated_at')
    .run(userId, next.provider, next.model, Date.now());
  db.prepare("UPDATE bots SET provider=NULL, model=NULL, updated_at=? WHERE user_id=? AND COALESCE(kind,'agent') <> 'room'").run(Date.now(), userId);
  for (const b of db.prepare("SELECT id FROM bots WHERE user_id=? AND COALESCE(kind,'agent') <> 'room'").all(userId) as any[]) optionsCache.delete(b.id);
  return next;
}

/**
 * Give every Bot of the account the sign-in of a provider just done in the main agent home: OAuth
 * tokens live in auth.json, which each agent home keeps for itself. Entries are copied (never moved),
 * so a Bot works with a subscription connected once for the account.
 */
export function syncProviderAuth(userId: string, provider: string): void {
  const srcFile = path.join(env.hermesHome, 'auth.json');
  let src: any;
  try { src = JSON.parse(fs.readFileSync(srcFile, 'utf8')); } catch { return; }
  const pEntry = src?.providers?.[provider];
  const cEntry = src?.credential_pool?.[provider];
  if (!pEntry && !cEntry) return;
  const bots = db.prepare("SELECT id FROM bots WHERE user_id=? AND COALESCE(kind,'agent') <> 'room' AND deleted_at IS NULL").all(userId) as any[];
  for (const b of bots) {
    const home = engineHome(b.id);
    if (!home || home === env.hermesHome) continue;
    try {
      const file = path.join(home, 'auth.json');
      let tgt: any = {};
      try { tgt = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { tgt = { version: 1, providers: {}, credential_pool: {}, updated_at: new Date().toISOString() }; }
      tgt.version = tgt.version ?? 1;
      tgt.providers = tgt.providers ?? {};
      tgt.credential_pool = tgt.credential_pool ?? {};
      if (pEntry) tgt.providers[provider] = pEntry;
      if (cEntry) tgt.credential_pool[provider] = cEntry;
      tgt.updated_at = new Date().toISOString();
      writePrivate(file, JSON.stringify(tgt, null, 2) + '\n');
      optionsCache.delete(b.id);
    } catch { /* this Bot's home stays as it is */ }
  }
}

export async function engineInfo(botId: string): Promise<EngineInfo> {
  const b = botRow(botId);
  if (!b) throw new Error('bot not found');
  const kind = engineKind(botId);
  const acct = accountAi(b.user_id);
  const base: EngineInfo = { botId, profile: kind === 'primary' ? 'default' : botId, status: 'stopped', error: null, model: b.model ?? acct.model ?? null, provider: b.provider ?? acct.provider ?? null, version: null, providers: [], ownScreen: kind ? ownScreenOn(botId) : false };
  if (!kind) return { ...base, status: 'error', error: 'This bot has no agent.' };

  let e: { url: string; key: string };
  if (kind === 'primary') e = { url: env.hermesUrl, key: primaryKey() };
  else {
    if (!b.engine_port) return { ...base, status: 'error', error: 'No port assigned.' };
    e = { url: managedUrl(botId), key: managedKey(botId) };
  }

  const health = await healthy(e.url);
  if (!health) {
    if (kind === 'primary') return { ...base, status: 'error', error: `The agent at ${env.hermesUrl} is not answering.` };
    if (starting.has(botId)) return { ...base, status: 'starting' };
    const failed = failures.get(botId);
    if (failed) return { ...base, status: 'error', error: failed };
    provisionEngine(botId);
    return { ...base, status: 'starting' };
  }
  if (kind === 'managed' && starting.has(botId)) return { ...base, status: 'starting' };

  const data = await modelOptions(botId, e);
  const home = engineHome(botId);
  const providers = toProviders(data, home);
  // A provider that runs on a machine is not always listed by the engine: its own list is asked.
  const keys = home ? readDotenv(path.join(home, '.env')) : {};
  const host = hostAddress();
  await Promise.all(providers.filter((p) => p.url && !p.models.length).map(async (p) => {
    const key = (p.keyEnv && keys[p.keyEnv]) || undefined;
    p.models = await modelsAt(p.url!, key);
    if (p.models.length && p.local) p.connected = true;
    // The address in force does not answer from here: the same server may answer on this machine's own address.
    const alt = host ? p.url!.replace(/^https?:\/\/(127\.0\.0\.1|localhost)/i, `http://${host}`) : '';
    if (!p.models.length && alt && alt !== p.url && (await modelsAt(alt, key)).length) p.suggestion = alt;
    else if (!p.models.length) p.unreachable = true;
  }));
  return {
    ...base,
    status: 'ready',
    version: typeof health.version === 'string' && health.version !== 'unknown' ? health.version : null,
    model: b.model ?? acct.model ?? data?.model ?? null,
    provider: b.provider ?? acct.provider ?? data?.provider ?? null,
    providers,
  };
}

/** The address of this machine as the Bots' computer sees it: the gateway of the container, when there is one. */
function hostAddress(): string | null {
  try {
    const line = fs.readFileSync('/proc/net/route', 'utf8').split('\n').find((l) => l.split('\t')[1] === '00000000');
    const hex = line?.split('\t')[2];
    if (!hex || hex.length < 8) return null;
    const ip = [0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16)).reverse().join('.');
    return /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : null;
  } catch { return null; }
}

/** The models a provider that runs on a machine serves, read from its own list. */
async function modelsAt(url: string, key?: string): Promise<string[]> {
  const base = url.replace(/\/+$/, '');
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  const ids: string[] = [];
  let reached = false;
  try {
    const r = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      reached = true;
      const data: any = await r.json();
      const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
      for (const m of list) {
        const id = String(m?.id ?? m?.name ?? '');
        if (id) ids.push(id);
      }
    }
  } catch { /* not answering */ }
  // PolyStrata lists only the loaded model on the OpenAI /models route; its own /api/models knows
  // every model of the machine (the others load on demand). Offer them all as well.
  if (reached) {
    try {
      const root = base.replace(/\/v1$/i, '');
      const r = await fetch(`${root}/api/models`, { headers, signal: AbortSignal.timeout(3000) });
      if (r.ok) {
        const data: any = await r.json();
        for (const m of Array.isArray(data?.models) ? data.models : []) {
          const id = String(m?.id ?? '');
          if (id && !ids.includes(id)) ids.push(id);
        }
      }
    } catch { /* not a PolyStrata server */ }
  }
  return ids.slice(0, 200);
}

/** After a sign-in the provider list changes; drop what we remembered. */
export function forgetEngineOptions(botId: string) { optionsCache.delete(botId); }

// A Bot whose screen is moved or lost must stop first: its gateway's DISPLAY would otherwise point at
// a screen that can now be given to another Bot. The next turn starts it again with the new screen.
setBotScreenChangeHook(async (botId) => {
  if (engineKind(botId) !== 'managed') return;
  if (starting.has(botId)) return; // startGateway is already writing a fresh home for the new screen
  await parkEngine(botId);
});
