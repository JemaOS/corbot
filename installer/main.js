// Corbot Setup: the guided installer.
//
// One window, step by step, in the app's own look. It does not install anything itself: it checks
// the machine, runs the installer that already ships with Corbot (install.sh on Linux, install.ps1
// on Windows) in a terminal of its own so the password can be typed there, and turns what that
// installer prints into a checklist. Then it writes the API keys and opens the app.
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const isWin = process.platform === 'win32';
const PORT = process.env.CORBOT_PORT || '8787';
const NAME = process.env.CORBOT_NAME || 'corbot';
const SOURCE_URL = isWin
  ? 'https://github.com/JemaOS/corbot/archive/refs/heads/main.zip'
  : 'https://github.com/JemaOS/corbot/archive/refs/heads/main.tar.gz';
const LOG = path.join(os.tmpdir(), 'corbot-setup.log');
const DONE_MARK = '== corbot-setup-finished';

// The steps the checklist shows, in order, and what the installer's output looks like when one starts.
const STEPS = [
  { id: 'lxd', label: isWin ? 'WSL 2 (Linux pour Windows)' : 'LXD (les conteneurs)', match: /installing LXD|setting LXD up|Switching on the Windows Subsystem/i },
  { id: 'box', label: 'Ubuntu des bots', match: /setting Corbot up|^== packages$/im },
  { id: 'chrome', label: 'Chrome', match: /^== chrome$/im },
  { id: 'node', label: 'Node.js', match: /^== node$/im },
  { id: 'screens', label: 'Un écran par bot', match: /^== screens$/im },
  { id: 'hermes', label: 'Hermes (les agents)', match: /^== hermes$/im },
  { id: 'app', label: "L'application", match: /building in the container|install or upgrade it/i },
];

let win = null;
let running = false;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- where Corbot's source is ----------

function sourceDir() {
  const candidates = [
    process.env.CORBOT_DIR,
    path.join(app.getAppPath(), '..'), // run from a checkout of the repository
    path.join(os.homedir(), 'corbot'),
  ].filter(Boolean);
  const marker = isWin ? path.join('local', 'corbot.ps1') : path.join('local', 'corbot');
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, marker)) && fs.existsSync(path.join(dir, isWin ? 'install.ps1' : 'install.sh'))) return dir;
  }
  return null;
}

function downloadSource() {
  const dir = process.env.CORBOT_DIR || path.join(os.homedir(), 'corbot');
  fs.mkdirSync(dir, { recursive: true });
  return new Promise((resolve, reject) => {
    const script = isWin
      ? `$ErrorActionPreference='Stop'; $zip=Join-Path $env:TEMP 'corbot-source.zip'; ` +
        `Invoke-WebRequest -UseBasicParsing -Uri '${SOURCE_URL}' -OutFile $zip; ` +
        `$tmp=Join-Path $env:TEMP ('corbot-src-'+[Guid]::NewGuid().ToString('N')); ` +
        `Expand-Archive -Path $zip -DestinationPath $tmp -Force; ` +
        `$inner=(Get-ChildItem $tmp -Directory)[0]; ` +
        `Copy-Item -Path (Join-Path $inner.FullName '*') -Destination '${dir}' -Recurse -Force; ` +
        `Remove-Item $tmp -Recurse -Force`
      : `set -e; mkdir -p '${dir}'; curl -fsSL '${SOURCE_URL}' | tar -xz -C '${dir}' --strip-components=1`;
    const child = isWin
      ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true })
      : spawn('bash', ['-lc', script], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(dir) : reject(new Error(`download failed (exit ${code})`))));
  });
}

// ---------- checks ----------

function commandExists(cmd) {
  return new Promise((resolve) => {
    const child = isWin
      ? spawn('where.exe', [cmd], { windowsHide: true })
      : spawn('bash', ['-lc', `command -v ${cmd}`], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

function freeGb(dir) {
  return new Promise((resolve) => {
    if (!fs.statfs) return resolve(null);
    fs.statfs(dir, (err, stat) => {
      if (err) return resolve(null);
      resolve(Math.floor((stat.bavail * stat.bsize) / 1024 / 1024 / 1024));
    });
  });
}

function portAnswers(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: Number(port) });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1500);
    socket.on('connect', () => done(true));
    socket.on('timeout', () => done(false));
    socket.on('error', () => done(false));
  });
}

async function appAnswers() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(2500) });
    return res.ok && (await res.text()).includes('"ok"');
  } catch {
    return false;
  }
}

async function preflight() {
  const archOk = ['x64', 'arm64'].includes(process.arch);
  const installed = await appAnswers();
  const busy = !installed && (await portAnswers(PORT));
  const gb = await freeGb(os.homedir());
  const hasRuntime = isWin ? await commandExists('wsl.exe') : await commandExists('lxc');
  const canElevate = isWin ? true : process.getuid?.() === 0 || (await commandExists('sudo'));

  return {
    installed,
    checks: [
      {
        id: 'arch',
        label: 'Processeur',
        status: archOk ? 'ok' : 'fail',
        detail: archOk ? `${process.arch} 64 bits` : `${process.arch}: Corbot needs x86_64 or arm64`,
      },
      {
        id: 'disk',
        label: 'Espace libre',
        status: gb === null ? 'warn' : gb >= 12 ? 'ok' : 'warn',
        detail: gb === null ? 'unknown' : `${gb} GB free (12 GB advised)`,
      },
      {
        id: 'port',
        label: `Port ${PORT}`,
        status: installed ? 'ok' : busy ? 'fail' : 'ok',
        detail: installed ? 'Corbot answers already' : busy ? 'used by another program' : 'free',
      },
      {
        id: 'runtime',
        label: isWin ? 'WSL 2' : 'LXD',
        status: hasRuntime ? 'ok' : 'warn',
        detail: hasRuntime ? 'already there' : 'will be installed',
      },
      {
        id: 'admin',
        label: isWin ? 'Droits administrateur' : 'sudo',
        status: canElevate ? 'ok' : 'fail',
        detail: canElevate ? 'available' : 'needed to install the container runtime',
      },
    ],
  };
}

// ---------- running the installer, and reading what it prints ----------

function terminalCommand(script) {
  if (isWin) return ['cmd.exe', ['/c', 'start', 'Corbot Setup', script]];
  const candidates = [
    ['x-terminal-emulator', '-e'],
    ['gnome-terminal', '--'],
    ['konsole', '-e'],
    ['xfce4-terminal', '-e'],
    ['xterm', '-e'],
  ];
  for (const [term, flag] of candidates) {
    if (fs.existsSync(`/usr/bin/${term}`) || fs.existsSync(`/bin/${term}`) || fs.existsSync(`/usr/local/bin/${term}`)) {
      return [term, [flag, script]];
    }
  }
  return null; // no terminal: run it without one and say so
}

function writeWrapper(root) {
  const script = path.join(os.tmpdir(), isWin ? 'corbot-setup-run.cmd' : 'corbot-setup-run.sh');
  const body = isWin
    ? `@echo off\r\n` +
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& { & '${root}\\install.ps1' 2>&1 | Tee-Object -FilePath '${LOG}'; ` +
      `'" + DONE_MARK + " ' + $LASTEXITCODE | Out-File -Append -FilePath '${LOG}' }"\r\n`
    : `#!/usr/bin/env bash\n` +
      `export CORBOT_GUIDED=1\n` +
      `bash '${root}/install.sh' 2>&1 | tee -a '${LOG}'\n` +
      `printf '%s %s\\n' '${DONE_MARK}' "\${PIPESTATUS[0]}" >> '${LOG}'\n`;
  fs.writeFileSync(script, body, { mode: 0o755 });
  return script;
}

// ---------- remote access (Tailscale + the app password) ----------

const REMOTE_DONE = '== corbot-remote-finished';

function writeRemoteWrapper(root, env) {
  const script = path.join(os.tmpdir(), isWin ? 'corbot-remote-run.cmd' : 'corbot-remote-run.sh');
  const set = Object.entries(env)
    .filter(([, value]) => value)
    .map(([key, value]) => (isWin ? `set ${key}=${value}&& ` : `export ${key}=${JSON.stringify(value)}\n`))
    .join('');
  const body = isWin
    ? `@echo off\r\n${set}powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${root}\\local\\remote.ps1" up 2>&1 | Tee-Object -FilePath '${LOG}'\r\n` +
      `powershell.exe -NoProfile -Command "'${REMOTE_DONE} 0' | Out-File -Append -FilePath '${LOG}'"\r\n`
    : `${set}bash '${root}/local/remote.sh' up 2>&1 | tee -a '${LOG}'\nprintf '%s %s\\n' '${REMOTE_DONE}' "\${PIPESTATUS[0]}" >> '${LOG}'\n`;
  fs.writeFileSync(script, body, { mode: 0o755 });
  return script;
}

function startRemote({ password, email }) {
  const root = sourceDir();
  if (!root) return { ok: false, error: 'Corbot is not installed yet' };
  fs.writeFileSync(LOG, '');
  const script = writeRemoteWrapper(root, { APP_PASSWORD: password, OWNER_EMAIL: email });
  const command = terminalCommand(script);
  const stop = watchLog();
  if (command) {
    const [cmd, args] = command;
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return { ok: true, terminal: true };
  }
  const child = spawn(isWin ? 'cmd.exe' : 'bash', [script], { stdio: 'ignore', windowsHide: true });
  child.on('exit', () => stop());
  return { ok: true, terminal: false };
}

function markSteps(line, state) {
  for (let i = 0; i < STEPS.length; i++) {
    if (!STEPS[i].match.test(line)) continue;
    for (let j = 0; j < i; j++) if (state[STEPS[j].id] !== 'done') state[STEPS[j].id] = 'done';
    if (state[STEPS[i].id] !== 'done') state[STEPS[i].id] = 'active';
    return;
  }
  if (/Windows has to restart/i.test(line)) state.restart = true;
}

function watchLog() {
  const state = { restart: false };
  let offset = 0;
  let buffer = '';
  const timer = setInterval(() => {
    let chunk = '';
    try {
      const size = fs.statSync(LOG).size;
      if (size <= offset) return;
      const fd = fs.openSync(LOG, 'r');
      chunk = Buffer.from(fs.readFileSync(fd, { start: offset, end: size - 1 })).toString('utf8');
      fs.closeSync(fd);
      offset = size;
    } catch {
      return;
    }
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      send('install:log', line);
      const address = line.match(/https:\/\/[^\s]+\.ts\.net/);
      if (address) send('remote:address', address[0]);
      if (line.startsWith(REMOTE_DONE) || line.startsWith(DONE_MARK)) {
        const remote = line.startsWith(REMOTE_DONE);
        const code = Number(line.split(' ').pop());
        for (const step of STEPS) state[step.id] = code === 0 ? 'done' : state[step.id] === 'active' ? 'failed' : 'pending';
        clearInterval(timer);
        running = false;
        if (remote) {
          send('remote:done', { code });
          return;
        }
        send('install:done', { code, restart: state.restart, steps: STEPS.map((s) => ({ id: s.id, label: s.label, status: state[s.id] || 'pending' })) });
        return;
      }
      markSteps(line, state);
      send('install:steps', {
        restart: state.restart,
        steps: STEPS.map((s) => ({ id: s.id, label: s.label, status: state[s.id] || 'pending' })),
      });
    }
  }, 300);
  return () => clearInterval(timer);
}

async function startInstall() {
  if (running) return { ok: false, error: 'already running' };
  let root = sourceDir();
  if (!root) root = await downloadSource();
  if (!sourceDir()) return { ok: false, error: 'could not get the Corbot source' };

  fs.writeFileSync(LOG, '');
  const script = writeWrapper(root);
  const command = terminalCommand(script);
  running = true;
  const stop = watchLog();
  if (command) {
    const [cmd, args] = command;
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return { ok: true, terminal: true };
  }
  // No terminal on this machine: run it here. A password prompt will not be visible, so the user
  // is told to run the installer by hand if it stops on one.
  const child = spawn('bash', [script], { stdio: 'ignore' });
  child.on('exit', () => stop());
  return { ok: true, terminal: false };
}

// ---------- keys ----------

function applyKeys(keys) {
  const root = sourceDir();
  if (!root) return { ok: false, error: 'Corbot is not installed yet' };
  const env = { ...process.env };
  for (const [key, value] of Object.entries(keys)) if (value) env[key] = String(value);
  const child = isWin
    ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'local', 'corbot.ps1'), 'keys'], { env, windowsHide: true })
    : spawn('bash', [path.join(root, 'local', 'corbot'), 'keys'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (out += d));
  return new Promise((resolve) => {
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('exit', (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: out.trim().split('\n').slice(-3).join(' ') || `exit ${code}` }));
  });
}

// ---------- window ----------

function createWindow() {
  win = new BrowserWindow({
    width: 760,
    height: 680,
    minWidth: 640,
    minHeight: 560,
    title: 'Corbot Setup',
    backgroundColor: '#FCFCFC',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

ipcMain.handle('preflight', preflight);
ipcMain.handle('install:start', startInstall);
ipcMain.handle('keys:apply', (_event, keys) => applyKeys(keys));
ipcMain.handle('remote:start', (_event, options) => startRemote(options));
ipcMain.handle('open:app', () => shell.openExternal(`http://localhost:${PORT}`));
ipcMain.handle('open:url', (_event, url) => shell.openExternal(url));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
