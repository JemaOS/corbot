#!/usr/bin/env node
/*
 * One-time move of Corbot from "every bot is root" to one unprivileged Linux account per bot:
 * private Xauthority cookies, private bot folders, primary Hermes as its own user, and the systemd
 * unit updated to match. Safe to run again.
 */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const APP = process.env.CORBOT_APP || '/opt/corbot/app';
const DATA = process.env.CORBOT_DATA || '/opt/corbot/data';
const DB_FILE = path.join(DATA, 'corbot.db');
const ENGINE_DIR = path.join(DATA, 'engines');
const FILES_DIR = '/root/corbot/files';
const VAULT_DIR = '/root/corbot/vault';
const PROFILES_DIR = '/root/corbot/profiles';
const HERMES_HOME = '/root/.hermes';
const PRIMARY = 'corbot-primary';

function req(name) {
  for (const base of [path.join(APP, 'node_modules'), path.join(__dirname, '..', 'node_modules'), '/home/john/corbot/node_modules']) {
    try { return require(path.join(base, name)); } catch { /* next */ }
  }
  return require(name);
}
const Database = req('better-sqlite3');
const YAML = req('yaml');
const db = new Database(DB_FILE);

const passwd = () => {
  const out = new Map();
  for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
    const p = line.split(':');
    if (p.length >= 4 && p[0]) out.set(p[0], { uid: Number(p[2]), gid: Number(p[3]) });
  }
  return out;
};
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'ignore', timeout: 300_000 });
const chownTree = (p, u) => { if (fs.existsSync(p)) run('chown', ['-R', `${u.uid}:${u.gid}`, p]); };
const setgidDirs = (p) => { if (fs.existsSync(p)) run('find', [p, '-type', 'd', '-exec', 'chmod', '2770', '{}', '+']); };
const chmod = (p, mode) => { try { fs.chmodSync(p, mode); } catch { /* missing */ } };
const botUser = (id) => 'cb' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 12);

function ensureUser(name, home) {
  let users = passwd();
  if (!users.has(name)) {
    console.log(`[migrate] creating Linux account ${name}`);
    run('/usr/sbin/useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', home, '--shell', '/bin/bash', name]);
    users = passwd();
  }
  const u = users.get(name);
  if (!u) throw new Error(`could not create ${name}`);
  return u;
}

// The primary account is created first; it runs the main Hermes gateway.
const primary = ensureUser(PRIMARY, HERMES_HOME);

// Folders every bot account must be able to traverse, but never list.
for (const p of ['/root', '/root/corbot', FILES_DIR, VAULT_DIR, PROFILES_DIR, DATA, ENGINE_DIR]) {
  try { fs.mkdirSync(p, { recursive: true }); } catch { /* root /opt exists */ }
  chmod(p, 0o711);
}

// The main Hermes home: owned by the primary account, private; its runtime stays readable so the
// other bot accounts can start Hermes with their own HERMES_HOME.
chownTree(HERMES_HOME, primary);
chmod(HERMES_HOME, 0o711);
for (const name of fs.readdirSync(HERMES_HOME)) {
  const p = path.join(HERMES_HOME, name);
  if (name === 'hermes-agent' || name === 'tools' || name === 'installs') continue;
  try { run('chmod', ['go-rwx', p]); } catch { /* best effort */ }
}
for (const name of ['hermes-agent', 'tools', 'installs']) {
  const p = path.join(HERMES_HOME, name);
  if (fs.existsSync(p)) { try { run('chmod', ['-R', 'a+rX', p]); } catch { /* best effort */ } }
}
chmod('/root/.local', 0o755); chmod('/root/.local/bin', 0o755); chmod('/root/.local/bin/hermes', 0o755);

const bots = db.prepare("SELECT id, engine FROM bots WHERE deleted_at IS NULL AND COALESCE(kind,'agent') <> 'room'").all();
const active = new Set(bots.map((b) => b.id));
let primaryBot = bots.find((b) => b.engine === 'primary');

for (const bot of bots) {
  const isPrimary = bot.engine === 'primary';
  const user = isPrimary ? primary : ensureUser(botUser(bot.id), path.join(ENGINE_DIR, bot.id));
  if (!isPrimary) {
    const home = path.join(ENGINE_DIR, bot.id);
    if (fs.existsSync(home)) {
      console.log(`[migrate] ${bot.id} -> ${user.uid} (${isPrimary ? PRIMARY : botUser(bot.id)})`);
      chownTree(home, user);
      setgidDirs(home);
      chmod(home, 0o2770);
    }
  }
  for (const base of [FILES_DIR, VAULT_DIR]) {
    const dir = path.join(base, bot.id);
    if (!fs.existsSync(dir)) continue;
    chownTree(dir, user);
    setgidDirs(dir);
    chmod(dir, 0o2770);
  }
}

// Deleted or unknown folders stay private root folders: another account cannot browse them.
for (const base of [FILES_DIR, VAULT_DIR]) {
  if (!fs.existsSync(base)) continue;
  for (const name of fs.readdirSync(base)) {
    if (active.has(name)) continue;
    const p = path.join(base, name);
    try { chownTree(p, { uid: 0, gid: 0 }); chmod(p, 0o700); } catch { /* best effort */ }
  }
}
if (fs.existsSync(PROFILES_DIR)) {
  for (const name of fs.readdirSync(PROFILES_DIR)) {
    const p = path.join(PROFILES_DIR, name);
    try { chmod(p, 0o700); } catch { /* best effort */ }
  }
}

// The primary bot's terminal works in its own Library folder, like the other bots.
if (primaryBot) {
  const dir = path.join(FILES_DIR, primaryBot.id);
  fs.mkdirSync(dir, { recursive: true });
  chownTree(dir, primary);
  setgidDirs(dir);
  chmod(dir, 0o2770);
  const cfgFile = path.join(HERMES_HOME, 'config.yaml');
  if (fs.existsSync(cfgFile)) {
    const cfg = YAML.parse(fs.readFileSync(cfgFile, 'utf8')) ?? {};
    if (!cfg.terminal?.cwd || cfg.terminal.cwd === '/root/corbot/files') {
      cfg.terminal = { ...(cfg.terminal ?? {}), cwd: dir };
      fs.writeFileSync(cfgFile, YAML.stringify(cfg), { mode: 0o600 });
      chmod(cfgFile, 0o600);
      chownTree(cfgFile, primary);
    }
  }
}

// The main gateway now runs as the primary account, with the cookie of screen :99.
const unitFile = '/etc/systemd/system/corbot-hermes.service';
if (fs.existsSync(unitFile)) {
  let unit = fs.readFileSync(unitFile, 'utf8');
  if (!/^User=/m.test(unit)) unit = unit.replace(/^\[Service\]\s*$/m, `[Service]\nUser=${PRIMARY}\nGroup=${PRIMARY}`);
  unit = unit.replace(/^Environment=HOME=.*$/m, `Environment=HOME=${HERMES_HOME} DISPLAY=:99 XAUTHORITY=/run/corbot/screens/X99.auth HERMES_HOME=${HERMES_HOME} LANG=C.UTF-8`);
  unit = unit.replace(/^WorkingDirectory=.*$/m, `WorkingDirectory=${HERMES_HOME}`);
  if (!/^ExecStartPost=/m.test(unit)) unit = unit.replace(/^ExecStart=.*$/m, `$&\nExecStartPost=/bin/sh -c 'sleep 5; chmod 711 ${HERMES_HOME}'`);
  fs.writeFileSync(unitFile, unit);
  chmod(unitFile, 0o644);
}
console.log(JSON.stringify({ primary: PRIMARY, bots: bots.length, primaryBot: primaryBot?.id ?? null }));
