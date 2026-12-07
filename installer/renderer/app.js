// Corbot Setup: the wizard. Five screens, one after the other.
const screens = [...document.querySelectorAll('.screen')];
const show = (name) => {
  for (const screen of screens) screen.hidden = screen.dataset.screen !== name;
};

const ICONS = {
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
  fail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
  active: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
  pending: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5" stroke-dasharray="2 4"/></svg>',
};

const row = ({ label, detail, status }) => `
  <li data-status="${status}">
    <span class="mark mark--${status === 'done' ? 'ok' : status}">${ICONS[status === 'done' ? 'ok' : status] ?? ICONS.pending}</span>
    <span class="row__label">${label}</span>
    ${detail ? `<span class="row__detail">${detail}</span>` : ''}
  </li>`;

const list = (name) => document.querySelector(`[data-list="${name}"]`);
const logEl = document.querySelector('[data-log]');
const progressEl = document.querySelector('[data-progress]');

// ---------- checks ----------
async function runChecks() {
  show('checks');
  list('checks').innerHTML = '<li><span class="row__label">Vérification…</span></li>';
  const { installed, checks } = await window.setup.preflight();
  list('checks').innerHTML = checks.map((check) => row(check)).join('');
  const blocked = checks.some((check) => check.status === 'fail');
  const installButton = document.querySelector('[data-action="install"]');
  installButton.disabled = blocked;
  installButton.textContent = installed ? 'Mettre à jour' : 'Installer';
  installButton.dataset.installed = installed ? '1' : '';
}

// ---------- install ----------
function renderSteps({ steps, restart }) {
  list('steps').innerHTML = steps.map((step) => row({ ...step, status: step.status })).join('');
  const done = steps.filter((step) => step.status === 'done').length;
  progressEl.style.width = `${Math.round((done / steps.length) * 100)}%`;
  document.querySelector('[data-restart]').hidden = !restart;
}

async function startInstall() {
  show('install');
  list('steps').innerHTML = '';
  progressEl.style.width = '0%';
  logEl.textContent = '';
  document.querySelector('[data-hint]').hidden = false;
  const result = await window.setup.startInstall();
  if (!result.ok) {
    document.querySelector('[data-hint]').textContent = `Impossible de lancer l'installation : ${result.error}`;
    return;
  }
  if (!result.terminal) {
    document.querySelector('[data-hint]').textContent =
      "Aucun terminal trouvé : si l'installation s'arrête sur un mot de passe, lance ./install.sh dans un terminal.";
  }
}

window.setup.onLog((line) => {
  logEl.textContent += `${line}\n`;
  logEl.scrollTop = logEl.scrollHeight;
});
window.setup.onSteps(renderSteps);
window.setup.onDone(({ code }) => {
  document.querySelector('[data-hint]').hidden = true;
  if (code === 0) show('keys');
  else {
    document.querySelector('[data-hint]').hidden = false;
    document.querySelector('[data-hint]').textContent =
      "L'installation s'est arrêtée. Ouvre le journal ci-dessous pour voir pourquoi, puis relance.";
  }
});

// ---------- keys ----------
async function saveKeys() {
  const keys = {};
  for (const input of document.querySelectorAll('[data-key]')) keys[input.dataset.key] = input.value.trim();
  const error = document.querySelector('[data-keys-error]');
  if (!Object.values(keys).some(Boolean)) return show('remote');
  error.hidden = true;
  const button = document.querySelector('[data-action="save-keys"]');
  button.disabled = true;
  button.textContent = 'Enregistrement…';
  const result = await window.setup.applyKeys(keys);
  button.disabled = false;
  button.textContent = 'Enregistrer';
  if (result.ok) return show('remote');
  error.hidden = false;
  error.textContent = `Impossible d'enregistrer les clés : ${result.error}`;
}

// ---------- remote access ----------
const remoteHint = document.querySelector('[data-remote-hint]');
const remoteError = document.querySelector('[data-remote-error]');
const remoteAddress = document.querySelector('[data-remote-address]');

async function startRemote() {
  const password = document.querySelector('[data-remote="password"]').value.trim();
  const email = document.querySelector('[data-remote="email"]').value.trim();
  remoteError.hidden = true;
  remoteAddress.hidden = true;
  if (!password) {
    remoteError.hidden = false;
    remoteError.textContent = 'Choisis un mot de passe : sans lui, Corbot ne doit pas être joignable depuis ailleurs.';
    return;
  }
  const button = document.querySelector('[data-action="start-remote"]');
  button.disabled = true;
  button.textContent = 'Configuration…';
  remoteHint.hidden = false;
  const result = await window.setup.startRemote({ password, email });
  if (!result.ok) {
    remoteError.hidden = false;
    remoteError.textContent = `Impossible de lancer la configuration : ${result.error}`;
  }
}

window.setup.onRemoteAddress((url) => {
  remoteAddress.hidden = false;
  remoteAddress.textContent = `Corbot répondra sur ${url}`;
});
window.setup.onRemoteDone(({ code }) => {
  const button = document.querySelector('[data-action="start-remote"]');
  button.disabled = false;
  button.textContent = 'Activer';
  remoteHint.hidden = true;
  if (code === 0) {
    setTimeout(() => show('done'), 1500);
    return;
  }
  remoteError.hidden = false;
  remoteError.textContent = "La configuration s'est arrêtée. Ouvre le journal de l'installation pour voir pourquoi, puis réessaie.";
});

// ---------- wiring ----------
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'start') runChecks();
  if (action === 'back') show('welcome');
  if (action === 'install') startInstall();
  if (action === 'save-keys') saveKeys();
  if (action === 'skip-keys') show('remote');
  if (action === 'start-remote') startRemote();
  if (action === 'skip-remote') show('done');
  if (action === 'open-app') window.setup.openApp();
  if (action === 'open') window.setup.openUrl(button.dataset.url);
});

// Already installed? Offer to open it straight away.
window.setup.preflight().then(({ installed }) => {
  if (!installed) return;
  document.querySelector('[data-action="start"]').textContent = 'Mettre à jour';
  document.querySelector('[data-action="open-app"]').hidden = false;
});
