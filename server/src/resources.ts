import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import type { AuthVars } from './lib/auth.js';

/**
 * What the machine running Corbot has and uses: processor, memory, disks and graphics card. Read
 * from /proc and the filesystem, so it works in a container as well as on a desktop.
 */

const execFileP = promisify(execFile);

export interface CpuSample { total: number; idle: number }

function readCpuSample(): CpuSample | null {
  try {
    const line = fs.readFileSync('/proc/stat', 'utf8').split('\n').find((l) => l.startsWith('cpu '));
    if (!line) return null;
    const n = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (n[3] ?? 0) + (n[4] ?? 0);
    const total = n.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
    return { total, idle };
  } catch { return null; }
}

let lastCpu: { at: number; sample: CpuSample } | null = null;

async function cpuPercent(): Promise<number | null> {
  let first = lastCpu;
  if (!first) {
    const s = readCpuSample();
    if (!s) return null;
    await new Promise((r) => setTimeout(r, 350));
    const now = readCpuSample();
    if (!now) return null;
    const dt = now.total - s.total;
    const di = now.idle - s.idle;
    lastCpu = { at: Date.now(), sample: now };
    return dt > 0 ? Math.min(100, Math.max(0, Math.round((1 - di / dt) * 100))) : null;
  }
  const now = readCpuSample();
  if (!now) return null;
  const dt = now.total - first.sample.total;
  const di = now.idle - first.sample.idle;
  if (dt <= 0) return null;
  lastCpu = { at: Date.now(), sample: now };
  return Math.min(100, Math.max(0, Math.round((1 - di / dt) * 100)));
}

function cpuModel(): string {
  try {
    const text = fs.readFileSync('/proc/cpuinfo', 'utf8');
    const m = /^model name\s*:\s*(.+)$/m.exec(text);
    if (m) return m[1].trim();
  } catch { /* not linux */ }
  return os.cpus()[0]?.model ?? 'CPU';
}

function memInfo(): Record<string, number> {
  const out: Record<string, number> = {};
  try {
    for (const line of fs.readFileSync('/proc/meminfo', 'utf8').split('\n')) {
      const m = /^(\w+):\s+(\d+)\s+kB/.exec(line);
      if (m) out[m[1]] = Number(m[2]) * 1024;
    }
  } catch { /* not available */ }
  return out;
}

function diskOf(dir: string, key: string, label: string) {
  try {
    const real = fs.existsSync(dir) ? dir : '/';
    const s = fs.statfsSync(real);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    const dev = fs.statSync(real).dev;
    return { key, label, dir: real, dev, total, free, used: total - free };
  } catch { return null; }
}

function disks() {
  const seen = new Set<number>();
  const out: { key: string; label: string; dir: string; total: number; free: number; used: number }[] = [];
  for (const [dir, key, label] of [
    ['/', 'root', 'Système'],
    ['/home', 'home', 'Dossier personnel'],
    ['/opt/corbot', 'corbot', 'Corbot'],
    ['/tmp', 'tmp', 'Temporaire'],
  ] as [string, string, string][]) {
    const d = diskOf(dir, key, label);
    if (!d || seen.has(d.dev)) continue;
    seen.add(d.dev);
    out.push({ key: d.key, label: d.label, dir: d.dir, total: d.total, free: d.free, used: d.used });
  }
  return out;
}

interface GpuInfo { model: string | null; driver: string | null; vramTotal: number | null; vramUsed: number | null; utilization: number | null; temperature: number | null; live: boolean }

function gpu(): GpuInfo {
  const info: GpuInfo = { model: null, driver: null, vramTotal: null, vramUsed: null, utilization: null, temperature: null, live: false };
  try {
    const v = /NVRM version:[^\n]*?(\d+\.\d+\.\d+)/.exec(fs.readFileSync('/proc/driver/nvidia/version', 'utf8'));
    if (v) info.driver = v[1];
  } catch { /* no NVIDIA procfs */ }
  try {
    const base = '/proc/driver/nvidia/gpus';
    const names = fs.existsSync(base) ? fs.readdirSync(base) : [];
    for (const n of names) {
      const text = fs.readFileSync(path.join(base, n, 'information'), 'utf8');
      const m = /^Model:\s*(.+)$/m.exec(text);
      if (m) { info.model = m[1].trim(); break; }
    }
  } catch { /* no NVIDIA GPU visible */ }
  return info;
}

async function gpuLive(info: GpuInfo): Promise<GpuInfo> {
  try {
    const { stdout } = await execFileP('nvidia-smi',
      ['--query-gpu=memory.total,memory.used,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
      { timeout: 1800 });
    const first = stdout.trim().split('\n')[0]?.split(',').map((x) => Number(x.trim()));
    if (first && first.length >= 4 && first.every((x) => Number.isFinite(x))) {
      info.vramTotal = first[0] * 1024 * 1024; info.vramUsed = first[1] * 1024 * 1024;
      info.utilization = Math.round(first[2]); info.temperature = Math.round(first[3]); info.live = true;
    }
  } catch { /* nvidia-smi not available in this container: model and driver only */ }
  return info;
}

export async function resources() {
  const [cpu, gpuInfo] = await Promise.all([cpuPercent(), gpuLive(gpu())]);
  const mem = memInfo();
  const total = mem.MemTotal ?? os.totalmem();
  const available = mem.MemAvailable ?? mem.MemFree ?? os.freemem();
  const used = Math.max(0, total - available);
  const load = os.loadavg();
  const procMem = process.memoryUsage();
  return {
    at: Date.now(),
    host: { name: os.hostname(), platform: `${os.type()} ${os.release()}`, arch: os.arch(), uptimeSeconds: Math.round(os.uptime()) },
    node: { version: process.version, memory: procMem.rss, uptimeSeconds: Math.round(process.uptime()) },
    cpu: { model: cpuModel(), cores: os.cpus().length, percent: cpu, load: { one: load[0], five: load[1], fifteen: load[2] } },
    memory: { total, used, free: available, swapTotal: mem.SwapTotal ?? 0, swapFree: mem.SwapFree ?? 0 },
    disks: disks(),
    gpu: gpuInfo,
  };
}

export function registerResources(api: Hono<AuthVars>) {
  api.get('/resources', async (c) => c.json(await resources()));
}
