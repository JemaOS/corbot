import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Toolkit } from '@shared/types';
import { BotAvatarFor } from '../../avatar/BotAvatar';
import { configApi, type ComputerDetails } from '../../lib/configApi';
import { api } from '../../lib/api';
import { useConfigUI, type AppSection, type Theme } from '../../configStore';
import { t, tn, tx, useT } from '../../i18n';
import { LanguagePicker } from '../LanguagePicker';
import { useStore } from '../../store';
import { computerStatusText } from '../DetailsPanel';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { ToolkitLogo } from '../ToolkitLogo';
import { Glyph } from './glyphs';
import { ConfirmButton, agoLabel } from './ui';
import { ClientsSection } from './ClientsSection';
import { AiProviderSection } from './AiProviderSection';
import { VoiceEngineSection } from './VoiceEngineSection';
import { MemorySection } from './MemorySection';
import { ServerSection } from './ServerSection';

const SECTIONS: { id: AppSection; label: string }[] = [
  { id: 'general', label: tx('General') },
  { id: 'computer', label: tx('Computer') },
  { id: 'server', label: tx('Server') },
  { id: 'ai', label: tx('AI provider') },
  { id: 'voice', label: tx('Voice') },
  { id: 'memory', label: tx('Memory') },
  { id: 'permissions', label: tx('Permissions') },
  { id: 'apps', label: tx('Connected apps') },
  { id: 'webhooks', label: tx('Webhooks') },
  { id: 'status', label: tx('Status') },
  { id: 'diagnostics', label: tx('Diagnostics') },
  { id: 'account', label: tx('Account') },
];

/** Full-window settings page, opened from the account menu. */
export function AppSettings() {
  const [canAdmin, setCanAdmin] = useState(false);
  useEffect(() => {
    // Only administrators (the owner and the clients they promoted) get the Clients page; the server decides, and says 403 otherwise.
    api.clients().then(() => setCanAdmin(true)).catch(() => setCanAdmin(false));
  }, []);
  const section = useConfigUI((s) => s.appSettings);
  const close = useConfigUI((s) => s.closeAppSettings);
  const open = useConfigUI((s) => s.openAppSettings);
  const t = useT();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal-root')) { e.preventDefault(); close(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [close]);
  if (!section) return null;
  return createPortal(
    <div className="app-settings" role="dialog" aria-modal="true" aria-label={t('Settings')}>
      <aside className="app-settings__nav">
        <button type="button" className="app-settings__back" onClick={close}><Glyph name="arrow_left" size={14} /> {t('Back to Bots')}</button>
        <div className="app-settings__heading">{t('Settings')}</div>
        {(canAdmin ? [...SECTIONS, { id: 'clients' as AppSection, label: tx('Clients') }] : SECTIONS).map((s) => (
          <button key={s.id} type="button" className={`cfg-nav__item${section === s.id ? ' is-active' : ''}`} onClick={() => open(s.id)} aria-current={section === s.id || undefined}>
            {t(s.label)}
          </button>
        ))}
      </aside>
      <div className="app-settings__main">
        <button type="button" className="app-settings__close icon-btn" onClick={close} aria-label={t('Close settings')} title={t('Close (Esc)')}><Icon name="close" opacity={0.8} /></button>
        <div className={`app-settings__page${section === 'clients' ? ' is-wide' : ''}`}>
          {section === 'general' && <GeneralSection />}
          {section === 'computer' && <ComputerSection />}
          {section === 'server' && <ServerSection />}
          {section === 'ai' && <AiProviderSection />}
          {section === 'voice' && <VoiceEngineSection />}
          {section === 'memory' && <MemorySection />}
          {section === 'permissions' && <PermissionsSection />}
          {section === 'apps' && <AppsSection />}
        {section === 'webhooks' && <WebhooksSection />}
        {section === 'status' && <StatusSection />}
        {section === 'diagnostics' && <DiagnosticsSection />}
          {section === 'account' && <AccountSection />}
          {section === 'clients' && canAdmin && <ClientsSection />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PageHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="app-settings__head">
      <h1>{title}</h1>
      {sub && <p>{sub}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function ThemeTile({ value, label, current, onPick }: { value: Theme; label: string; current: Theme; onPick: (t: Theme) => void }) {
  return (
    <button type="button" role="radio" aria-checked={current === value} className={`theme-tile${current === value ? ' is-active' : ''}`} onClick={() => onPick(value)}>
      <span className={`theme-tile__art is-${value}`} aria-hidden>
        <span className="theme-tile__side" />
        <span className="theme-tile__pane"><i /><i /><b /></span>
      </span>
      <span className="theme-tile__label">{label}</span>
    </button>
  );
}

function GeneralSection() {
  const theme = useConfigUI((s) => s.theme);
  const setTheme = useConfigUI((s) => s.setTheme);
  const t = useT();
  return (
    <>
      <PageHead title={t('General')} />
      <section className="cfg-section">
        <div className="cfg-section__label">{t('Theme')}</div>
        <div className="theme-tiles" role="radiogroup" aria-label={t('Theme')}>
          <ThemeTile value="system" label={t('System')} current={theme} onPick={setTheme} />
          <ThemeTile value="light" label={t('Light')} current={theme} onPick={setTheme} />
          <ThemeTile value="dark" label={t('Dark')} current={theme} onPick={setTheme} />
        </div>
        <div className="cfg-field__hint">{t('System follows your device’s light or dark setting.')}</div>
      </section>
      <section className="cfg-section">
        <div className="cfg-section__label">{t('Language')}</div>
        <LanguagePicker />
        <div className="cfg-field__hint">{t('The language of the app. Your Bots answer in the language you write to them.')}</div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------

const screenLabel = (id: string) => (id === 'default' ? t('Main screen') : t('Screen {n}', { n: Number(id.replace('screen-', '')) - 98 || id }));

function ComputerSection() {
  const t = useT();
  const computer = useStore((s) => s.computer);
  const bots = useStore((s) => s.bots);
  const [details, setDetails] = useState<ComputerDetails | null>(null);
  const [busy, setBusy] = useState<'wake' | 'sleep' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => { configApi.computerDetails().then(setDetails).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load, computer?.status, computer?.screens.length]);

  const status = computer?.status ?? details?.computer.status;
  const running = status === 'running';
  const transitioning = status === 'starting' || status === 'resuming' || status === 'creating' || status === 'suspending';
  const act = async (kind: 'wake' | 'sleep') => {
    setBusy(kind); setNote(null);
    try { kind === 'wake' ? await configApi.wake() : await configApi.sleep(); }
    catch (e) { setNote((e as Error).message); }
    finally { setBusy(null); }
  };
  const byId = new Map(bots.map((b) => [b.id, b]));
  // The server says how many screens the computer can hold; 4 until it does.
  const maxScreens = computer?.maxScreens ?? details?.computer.maxScreens ?? 4;

  return (
    <>
      <PageHead title={t('Computer')} sub={t('Your Bots share one cloud computer. Each Bot works on its own screen.')} />
      <section className="cfg-section">
        <div className="cfg-card">
          <div className="cfg-row">
            <span className={`computer-status-dot is-${running ? 'on' : transitioning ? 'busy' : 'off'}`} aria-hidden />
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Bots’ computer · {status}', { status: computerStatusText(computer ?? null) })}</div>
              <div className="cfg-row__sub">
                {details ? t('Goes to sleep after {n} idle minutes when nobody is watching. Starts again on its own once a Bot has work.', { n: details.hibernation.idleMinutes }) : t('Checking…')}
              </div>
            </div>
            {running || status === 'suspending' ? (
              <button type="button" className="cfg-btn cfg-btn--secondary" disabled={!running || !!busy} onClick={() => act('sleep')}>{busy === 'sleep' || status === 'suspending' ? t('Going to sleep…') : t('Sleep')}</button>
            ) : (
              <button type="button" className="cfg-btn cfg-btn--primary" disabled={transitioning || !!busy} onClick={() => act('wake')}>{busy === 'wake' || transitioning ? t('Waking…') : t('Wake')}</button>
            )}
          </div>
          {computer?.error && status === 'error' && <div className="cfg-error cfg-error--inset">{computer.error}</div>}
          {note && <div className="cfg-error cfg-error--inset">{note}</div>}
        </div>
      </section>

      <section className="cfg-section">
        <div className="cfg-section__label">{details && maxScreens ? t('Screens in use · {n} of {max}', { n: details.screens.length, max: maxScreens }) : t('Screens in use')}</div>
        <div className="cfg-card">
          {!details ? <div className="cfg-empty cfg-empty--flat">{t('Loading…')}</div> : details.screens.length === 0 ? (
            <div className="cfg-empty cfg-empty--flat">{t('No Bot has used the computer yet.')}</div>
          ) : details.screens.map((s) => {
            const bot = byId.get(s.botId);
            return (
              <div key={s.botId} className="cfg-row">
                {bot ? <BotAvatarFor bot={bot} size={28} /> : <span className="cfg-row__ph" />}
                <div className="cfg-row__text">
                  <div className="cfg-row__title">{bot?.name ?? t('Removed Bot')}</div>
                  <div className="cfg-row__sub">{screenLabel(s.screenId)} · {t('used {when}', { when: agoLabel(s.lastUsedAt) })}</div>
                </div>
                <ConfirmButton
                  className="cfg-btn cfg-btn--secondary"
                  confirmLabel={t('Reset screen')}
                  disabled={!running}
                  title={running ? t('Closes everything open on this screen') : t('Wake the computer first')}
                  onConfirm={async () => { try { await configApi.resetScreen(s.botId); setNote(null); load(); } catch (e) { setNote((e as Error).message); } }}
                >
                  {t('Reset')}
                </ConfirmButton>
              </div>
            );
          })}
        </div>
        <div className="cfg-field__hint">{t('Reset closes every window on that Bot’s screen, so it starts clean next time.')}{maxScreens ? ' ' : ''}{!maxScreens ? '' : details && details.screens.length >= maxScreens ? t('Up to {n} Bots can have a screen at once; reset one to free it for another Bot.', { n: maxScreens }) : t('Up to {n} Bots can have a screen at once.', { n: maxScreens })}</div>
      </section>

    </>
  );
}

// ---------------------------------------------------------------------------

function humanizeTool(slug: string): { app: string; action: string } {
  const parts = slug.split(/[_:]/).filter(Boolean);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  if (parts.length < 2) return { app: cap(slug), action: '' };
  return { app: cap(parts[0]), action: cap(parts.slice(1).join(' ')) };
}

function PermissionsSection() {
  const t = useT();
  const [policies, setPolicies] = useState<{ tool: string; mode: string }[] | null>(null);
  const load = useCallback(() => { configApi.policies().then((r) => setPolicies(r.policies)).catch(() => setPolicies([])); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <PageHead title={t('Permissions')} sub={t('Actions your Bots can take without asking first. Remove one and they’ll ask again next time.')} />
      <section className="cfg-section">
        <div className="cfg-card">
          {policies === null ? <div className="cfg-empty cfg-empty--flat">{t('Loading…')}</div> : policies.length === 0 ? (
            <div className="cfg-empty cfg-empty--flat">{t('Nothing here yet. When you choose “Always allow” on an approval, it shows up here.')}</div>
          ) : policies.map((p) => {
            const h = humanizeTool(p.tool);
            return (
              <div key={p.tool} className="cfg-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title">{h.app}{h.action ? ` · ${h.action}` : ''}</div>
                  <div className="cfg-row__sub">{p.mode === 'always_allow' ? t('Always allowed') : p.mode === 'blocked' ? t('Never allowed') : t('Asks first')} · <code className="cfg-code">{p.tool}</code></div>
                </div>
                <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => configApi.deletePolicy(p.tool).then(load).catch(() => {})}>{t('Ask again')}</button>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------

function AppsSection() {
  const t = useT();
  const version = useStore((s) => s.connectionsVersion);
  const [apps, setApps] = useState<Toolkit[] | null>(null);
  useEffect(() => { configApi.connectedApps().then((r) => setApps(r.connectedApps ?? [])).catch(() => setApps([])); }, [version]);
  const openApps = () => { useConfigUI.getState().closeAppSettings(); useStore.getState().setModal('apps'); };
  return (
    <>
      <PageHead title={t('Connected apps')} sub={t('Apps your Bots can use for you, like email, calendar and docs.')} />
      <section className="cfg-section">
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{apps === null ? t('Checking…') : apps.length ? tn('{n} app connected', '{n} apps connected', apps.length) : t('No apps connected yet')}</div>
              <div className="cfg-row__sub">{t('Bots ask before doing anything that changes data in an app.')}</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--primary" onClick={openApps}>{apps?.length ? t('Manage apps') : t('Connect apps')}</button>
          </div>
          {apps?.map((a) => (
            <div key={a.slug} className="cfg-row">
              <ToolkitLogo name={a.name} logo={a.logo} size={28} radius={7} />
              <div className="cfg-row__text">
                <div className="cfg-row__title">{a.name}</div>
                {a.description && <div className="cfg-row__sub">{a.description}</div>}
              </div>
              <span className="cfg-chip">{t('Connected')}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------

function AccountSection() {
  const t = useT();
  const user = useStore((s) => s.user);
  const [busy, setBusy] = useState(false);
  const [wipeOpen, setWipeOpen] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [wipeNote, setWipeNote] = useState<string | null>(null);
  const wipe = async () => {
    setWiping(true); setWipeNote(null);
    try {
      const r = await api.wipeComputers();
      setWipeOpen(false);
      setWipeNote(t('{n} Bots wiped: {files} files erased.', { n: r.bots, files: r.files }));
    } catch (e) { setWipeNote((e as Error).message); }
    finally { setWiping(false); }
  };
  const initials = (user?.name ?? user?.email ?? '?').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <>
      <PageHead title={t('Account')} />
      <section className="cfg-section">
        <div className="cfg-card">
          <div className="cfg-row">
            <span className="account__initials">{initials}</span>
            <div className="cfg-row__text">
              <div className="cfg-row__title">{user?.name}</div>
              <div className="cfg-row__sub">{user?.email}</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--secondary" disabled={busy} onClick={async () => { setBusy(true); await configApi.logout().catch(() => {}); location.reload(); }}>
              {busy ? t('Signing out…') : t('Sign out')}
            </button>
          </div>
        </div>
      </section>
      <section className="cfg-section">
        <div className="cfg-section__label">{t('Delete this account')}</div>
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Delete my account')}</div>
              <div className="cfg-row__sub">{t('Deletes your conversations, your Bots, their screens and your computer. This cannot be undone.')}</div>
            </div>
            <ConfirmButton
              confirmLabel={t('Delete everything')}
              onConfirm={async () => { await api.deleteAccount(); location.reload(); }}
            >
              {t('Delete my account')}
            </ConfirmButton>
          </div>
        </div>
      </section>
      <section className="cfg-section">
        <div className="cfg-section__label">{t('What the Bots keep on their computer')}</div>
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Erase everything on the Bots’ computers')}</div>
              <div className="cfg-row__sub">{t('Empties what each Bot saved, its browser profile and the windows it left open.')}</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => setWipeOpen(true)} disabled={wiping}>{t('Erase everything…')}</button>
          </div>
        </div>
      </section>

      {wipeNote && <div className="cfg-hint">{wipeNote}</div>}
      {wipeOpen && (
        <Modal onClose={() => !wiping && setWipeOpen(false)} className="vt-modal" label={t('Erase everything on the Bots’ computers')}>
          <div className="modal__header">
            <div className="modal__title">{t('Erase everything on the Bots’ computers')}</div>
            <button type="button" className="modal__close" onClick={() => setWipeOpen(false)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          <div className="wipe">
            <div className="wipe__intro">{t('This erases, for every Bot:')}</div>
            <ul className="wipe__list">
              <li>{t('the files it saved in its Library;')}</li>
              <li>{t('its browser profile — its open sessions and saved passwords;')}</li>
              <li>{t('the windows left open on its screen.')}</li>
            </ul>
            <div className="wipe__warning">{t('This cannot be undone. Nothing else is touched: conversations, memories, skills, settings and connected apps stay.')}</div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setWipeOpen(false)} disabled={wiping}>{t('Cancel')}</button>
              <button type="button" className="cfg-btn cfg-btn--danger" onClick={wipe} disabled={wiping}>{wiping ? t('Erasing…') : t('Erase everything')}</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}


/** Addresses outside can call, with a signature. What a call sends is data, never instructions. */
function WebhooksSection() {
  const t = useT();
  const allBots = useStore((s) => s.bots);
  const bots = useMemo(() => allBots.filter((b) => b.kind !== 'room'), [allBots]);
  const [hooks, setHooks] = useState<{ id: string; name: string; botId: string | null; workflowId: string | null; createdAt: number }[] | null>(null);
  const [name, setName] = useState('');
  const [botId, setBotId] = useState('');
  const [created, setCreated] = useState<{ url: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.webhooks().then((r) => setHooks(r.webhooks)).catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, []);
  const create = async () => {
    setError(null);
    try {
      const r = await api.createWebhook({ name: name.trim() || t('Webhook'), botId: botId || undefined });
      setCreated({ url: `${location.origin}${r.url}`, secret: r.secret });
      setName('');
      load();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      <PageHead title={t('Webhooks')} sub={t('An outside service can start a Bot by calling an address, signed with a secret.')} />
      {error && <div className="card__error">{error}</div>}
      <section className="cfg-section">
        <div className="cfg-section__label">{t('New webhook')}</div>
        <div className="cfg-row">
          <div className="cfg-row__text"><div className="cfg-row__title">{t('Name')}</div></div>
          <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Stripe events')} aria-label={t('Name')} />
        </div>
        <div className="cfg-row">
          <div className="cfg-row__text"><div className="cfg-row__title">{t('Bot')}</div><div className="cfg-row__sub">{t('It receives what the call sends, as data.')}</div></div>
          <select className="text-input" value={botId} onChange={(e) => setBotId(e.target.value)} aria-label={t('Bot')}>
            <option value="">{t('Choose a Bot')}</option>
            {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        <div className="cfg-row"><button type="button" className="cfg-btn cfg-btn--primary" onClick={create} disabled={!botId}>{t('Create webhook')}</button></div>
        {created && (
          <div className="cfg-card">
            <div className="cfg-row__sub">{t('Copy the secret now: it is shown once.')}</div>
            <div className="cfg-row"><div className="cfg-row__text"><div className="cfg-row__title">{t('Address')}</div><div className="cfg-row__sub">{created.url}</div></div></div>
            <div className="cfg-row"><div className="cfg-row__text"><div className="cfg-row__title">{t('Secret')}</div><div className="cfg-row__sub">{created.secret}</div></div></div>
            <div className="cfg-row__sub">{t('Sign the moment and the exact body: HMAC-SHA256 of "<timestamp>.<body>" with the secret, sent as X-Corbot-Signature, with the timestamp in X-Corbot-Timestamp.')}</div>
          </div>
        )}
      </section>
      <section className="cfg-section">
        <div className="cfg-section__label">{t('Existing webhooks')}</div>
        {hooks === null && <div className="cfg-empty">{t('Loading…')}</div>}
        {hooks && hooks.length === 0 && <div className="cfg-empty">{t('No webhook yet.')}</div>}
        {hooks?.map((h) => (
          <div key={h.id} className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{h.name}</div>
              <div className="cfg-row__sub">{`${location.origin}/hooks/signed/${h.id}`} · {bots.find((b) => b.id === h.botId)?.name ?? t('No Bot')}</div>
            </div>
            <ConfirmButton className="cfg-btn cfg-btn--secondary" confirmLabel={t('Delete')} onConfirm={() => api.deleteWebhook(h.id).then(load)}>{t('Delete')}</ConfirmButton>
          </div>
        ))}
      </section>
    </>
  );
}


/** One file that says how this install is doing, for when something has to be looked at. */
function DiagnosticsSection() {
  const t = useT();
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const load = () => { setError(null); api.diagnostics().then(setData).catch((e) => setError((e as Error).message)); };
  useEffect(() => { load(); }, []);
  const text = data ? JSON.stringify(data, null, 2) : '';
  return (
    <>
      <PageHead title={t('Diagnostics')} sub={t('Versions, what is running, how much there is, and the last lines of the logs. Keys and tokens are never in it.')} />
      {error && <div className="card__error">{error}</div>}
      <section className="cfg-section">
        <div className="cfg-row">
          <div className="cfg-row__text"><div className="cfg-row__title">{t('Export')}</div><div className="cfg-row__sub">{t('Download it as a file, or copy it.')}</div></div>
          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = `corbot-diagnostics-${new Date().toISOString().slice(0, 10)}.json`; a.click(); }} disabled={!data}>{t('Download')}</button>
          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => { navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }} disabled={!data}>{copied ? t('Copied') : t('Copy')}</button>
          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={load}>{t('Refresh')}</button>
        </div>
        {data && <pre className="cfg-pre">{text.slice(0, 20000)}</pre>}
      </section>
    </>
  );
}


/** The names of the status checks: English sentences, translated where they are shown. */
const CHECK_LABEL: Record<string, string> = {
  server: tx('Application'),
  database: tx('Database'),
  engine: tx('Agent engine'),
  screens: tx('Screens'),
  disk: tx('Disk'),
  apps: tx('Connected apps'),
};

/** How this install is doing, refreshed on its own. */
function StatusSection() {
  const t = useT();
  const [data, setData] = useState<{ ok: boolean; version: string; checkedAt: string; checks: { id: string; label: string; ok: boolean; detail: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api.status().then((r) => { if (alive) { setData(r); setError(null); } }).catch((e) => { if (alive) setError((e as Error).message); });
    load();
    const timer = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return (
    <>
      <PageHead title={t('Status')} sub={t('What this install is doing right now.')} />
      {error && <div className="card__error">{error}</div>}
      {data && (
        <section className="cfg-section">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{data.ok ? t('Everything is running') : t('Something needs attention')}</div>
              <div className="cfg-row__sub">{t('Version {version}', { version: data.version })} · {t('checked at {time}', { time: new Date(data.checkedAt).toLocaleTimeString() })}</div>
            </div>
            <a className="cfg-btn cfg-btn--secondary" href="/status" target="_blank" rel="noreferrer">{t('Open the status page')}</a>
          </div>
          {data.checks.map((c) => (
            <div key={c.id} className="cfg-row">
              <span className={`status-dot ${c.ok ? 'is-ok' : 'is-attention'}`} aria-hidden style={{ position: 'static' }} />
              <div className="cfg-row__text">
                <div className="cfg-row__title">{t(CHECK_LABEL[c.id] ?? c.label)}</div>
                <div className="cfg-row__sub">{c.detail}</div>
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
