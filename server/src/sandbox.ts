import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** A Linux user that owns one Bot's processes and files. */
export interface OsUser { name: string; uid: number; gid: number; }
/** A team group: the Bots of one account share their Library and project files through it. */
export interface OsGroup { name: string; gid: number; }

export const isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0;
export const PRIMARY_USER = 'corbot-primary';

/** The stable unprivileged Linux account of a Bot, derived from its id. */
export const botUserName = (botId: string) => `cb${crypto.createHash('sha256').update(botId).digest('hex').slice(0, 12)}`;

function readPasswd(): Record<string, OsUser> {
  const out: Record<string, OsUser> = {};
  try {
    for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
      const p = line.split(':');
      if (p.length >= 4 && p[0]) out[p[0]] = { name: p[0], uid: Number(p[2]), gid: Number(p[3]) };
    }
  } catch { /* no passwd file */ }
  return out;
}

export function osUser(name: string): OsUser | null {
  return readPasswd()[name] ?? null;
}

export function primaryOsUser(): OsUser | null {
  return osUser(PRIMARY_USER);
}

function readGroups(): Record<string, { gid: number; members: string }> {
  const out: Record<string, { gid: number; members: string }> = {};
  try {
    for (const line of fs.readFileSync('/etc/group', 'utf8').split('\n')) {
      const p = line.split(':');
      if (p.length >= 4 && p[0]) out[p[0]] = { gid: Number(p[2]), members: p[3] };
    }
  } catch { /* no group file */ }
  return out;
}

const teamGroups = new Map<string, OsGroup | null>();
/** Stable name of the group shared by every Bot of one account. */
export const teamGroupName = (userId: string) => `cg${crypto.createHash('sha256').update(userId).digest('hex').slice(0, 10)}`;

/** The account's team group, created on first use. */
export function ensureTeamGroup(userId: string): OsGroup | null {
  const cached = teamGroups.get(userId);
  if (cached) return cached;
  if (!isRoot()) return null;
  const name = teamGroupName(userId);
  let group = readGroups()[name];
  if (!group) {
    try {
      execFileSync('/usr/sbin/groupadd', ['--system', name], { stdio: 'ignore', timeout: 15_000 });
    } catch (e: any) {
      console.warn(`[sandbox] could not create group ${name}: ${e?.message ?? e}`);
    }
    group = readGroups()[name];
  }
  const out = group ? { name, gid: group.gid } : null;
  if (out) teamGroups.set(userId, out);
  return out;
}

/** Put a Bot's Linux account in its account's team group (so it reads/writes the team's files). */
export function addUserToTeamGroup(user: OsUser, group: OsGroup): void {
  if (!isRoot()) return;
  const members = readGroups()[group.name]?.members.split(',').filter(Boolean) ?? [];
  if (members.includes(user.name)) return;
  try {
    execFileSync('/usr/sbin/usermod', ['-aG', group.name, user.name], { stdio: 'ignore', timeout: 15_000 });
  } catch (e: any) {
    console.warn(`[sandbox] could not add ${user.name} to ${group.name}: ${e?.message ?? e}`);
  }
}

export function botOsUser(botId: string): OsUser | null {
  return osUser(botUserName(botId));
}

const ensured = new Map<string, OsUser | null>();

/** The Bot's own Linux account, created on first use when the server runs as root. */
export function ensureBotUser(botId: string, home: string): OsUser | null {
  const cached = ensured.get(botId);
  if (cached) return cached;
  const name = botUserName(botId);
  let user = osUser(name);
  if (!user && isRoot()) {
    try {
      execFileSync('/usr/sbin/useradd', [
        '--system', '--user-group', '--no-create-home', '--home-dir', home, '--shell', '/bin/bash', name,
      ], { stdio: 'ignore', timeout: 15_000 });
    } catch (e: any) {
      console.warn(`[sandbox] could not create user ${name}: ${e?.message ?? e}`);
    }
    user = osUser(name);
  }
  ensured.set(botId, user);
  return user;
}

/** Make a directory belong to a Bot account, with the setgid bit so files the server writes stay readable by it. */
export function ensureBotDir(dir: string, user: OsUser | null, opts: { recursive?: boolean } = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  if (!user || !isRoot()) return;
  try {
    const st = fs.statSync(dir);
    if (st.uid !== user.uid || st.gid !== user.gid) {
      execFileSync('chown', ['-R', `${user.uid}:${user.gid}`, dir], { stdio: 'ignore', timeout: 120_000 });
      if (opts.recursive) execFileSync('find', [dir, '-type', 'd', '-exec', 'chmod', '2770', '{}', '+'], { stdio: 'ignore', timeout: 120_000 });
    }
    fs.chmodSync(dir, 0o2770);
  } catch (e: any) {
    console.warn(`[sandbox] could not prepare ${dir}: ${e?.message ?? e}`);
  }
}

/** Give one file to a Bot account (root keeps full access). */
export function ownFile(file: string, user: OsUser | null): void {
  if (!user || !isRoot()) return;
  try { fs.chownSync(file, user.uid, user.gid); } catch { /* not created yet */ }
}

/**
 * A team-shared files directory: owner is the Bot, group is the account's team group. Setgid on
 * every directory makes files written by the server (or one Bot) stay writable by the teammates.
 */
export function ensureTeamDir(dir: string, user: OsUser | null, group: OsGroup | null, opts: { recursive?: boolean } = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  if (!user || !group || !isRoot()) return;
  try {
    const st = fs.statSync(dir);
    if (st.uid !== user.uid || st.gid !== group.gid) {
      execFileSync('chown', ['-R', `${user.uid}:${group.gid}`, dir], { stdio: 'ignore', timeout: 300_000 });
      if (opts.recursive) execFileSync('find', [dir, '-type', 'd', '-exec', 'chmod', '2770', '{}', '+'], { stdio: 'ignore', timeout: 300_000 });
    }
    fs.chmodSync(dir, 0o2770);
  } catch (e: any) {
    console.warn(`[sandbox] could not prepare team folder ${dir}: ${e?.message ?? e}`);
  }
}

/** The Xauthority file a screen's Xvnc reads; the server (root) writes it. */
export const xauthFileForDisplay = (display: number) => `/run/corbot/screens/X${display}.auth`;

/**
 * Give a Bot's home a read-only view of the Hermes source. Hermes checks that its dependency state
 * (kept per home under installs/) belongs to the running account, so each home needs its own
 * hermes-agent path; the files themselves are the same shared tree, mounted read-only.
 */
export function ensureHermesSourceMount(home: string): void {
  if (!isRoot()) return;
  const target = path.join(home, 'hermes-agent');
  const source = '/root/.hermes/hermes-agent';
  try {
    if (!fs.existsSync(source)) return;
    fs.mkdirSync(target, { recursive: true });
    const check = spawnSync('mountpoint', ['-q', target], { timeout: 5000 });
    if (check.status === 0) return;
    execFileSync('mount', ['--bind', source, target], { stdio: 'ignore', timeout: 15_000 });
  } catch (e: any) {
    console.warn(`[sandbox] could not mount Hermes source in ${home}: ${e?.message ?? e}`);
  }
}

let lastFirewall = '';
/**
 * Keep other Bots' Linux accounts off another Bot's Chrome debugging ports and gateway API ports.
 * The server itself (uid 0) and each owner account keep access; the rule is rebuilt from leases when
 * they change.
 */
export function syncBotFirewall(mappings: { uid: number; ports: number[] }[], blockedPorts: number[]): void {
  if (!isRoot()) return;
  const signature = `${JSON.stringify(mappings)}|${JSON.stringify(blockedPorts)}`;
  if (signature === lastFirewall) return;
  try {
    try { execFileSync('iptables', ['-w', '2', '-N', 'CORBOT_BOTS'], { stdio: 'ignore', timeout: 10_000 }); } catch { /* exists */ }
    execFileSync('iptables', ['-w', '2', '-F', 'CORBOT_BOTS'], { stdio: 'ignore', timeout: 10_000 });
    try { execFileSync('iptables', ['-w', '2', '-C', 'OUTPUT', '-j', 'CORBOT_BOTS'], { stdio: 'ignore', timeout: 10_000 }); }
    catch { execFileSync('iptables', ['-w', '2', '-I', 'OUTPUT', '1', '-j', 'CORBOT_BOTS'], { stdio: 'ignore', timeout: 10_000 }); }
    const add = (...args: string[]) => execFileSync('iptables', ['-w', '2', '-A', 'CORBOT_BOTS', ...args], { stdio: 'ignore', timeout: 10_000 });
    add('-m', 'owner', '--uid-owner', '0', '-j', 'RETURN');
    for (const m of mappings) {
      for (const port of [...new Set(m.ports)]) {
        add('-m', 'owner', '--uid-owner', String(m.uid), '-p', 'tcp', '-d', '127.0.0.1', '--dport', String(port), '-j', 'RETURN');
      }
    }
    for (const port of [...new Set(blockedPorts)]) {
      add('-p', 'tcp', '-d', '127.0.0.1', '--dport', String(port), '-j', 'REJECT');
    }
    lastFirewall = signature;
  } catch (e: any) {
    console.warn(`[sandbox] could not update the Bot firewall: ${e?.message ?? e}`);
  }
}
