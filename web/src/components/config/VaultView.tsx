import { useEffect, useMemo, useRef, useState } from 'react';
import { NavButton } from '../NavButton';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { configApi, type VaultItem } from '../../lib/configApi';
import { useConfigUI } from '../../configStore';
import { tx, useT } from '../../i18n';
import { ChevronDown, CreditCard, KeyRound, Upload, UserRound } from 'lucide-react';
import '../../styles/config.css';
import { SideIcon } from './SideIcon';

type Kind = 'login' | 'card' | 'contact' | 'api_key';

/** The kinds of item, with the label of their tab. */
const KINDS: [Kind, string][] = [
  ['login', tx('Logins')],
  ['card', tx('Cards')],
  ['contact', tx('Contact info')],
  ['api_key', tx('API keys')],
];

const EMPTY = { name: '', kind: 'login' as Kind, username: '', secret: '', url: '', bots: [] as string[] };

/** Full Vault view in the main column: the secrets a Bot may use, and never sees. */
export function VaultView() {
  const t = useT();
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [bots, setBots] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'all' | Kind>('all');
  const [menu, setMenu] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => configApi.vault().then((r) => { setItems(r.items); setBots(r.bots); });
  useEffect(() => {
    let alive = true;
    configApi.vault()
      .then((r) => { if (alive) { setItems(r.items); setBots(r.bots); } })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, []);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await job(); await load(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const toggleBot = (id: string) => setForm((f) => ({ ...f, bots: f.bots.includes(id) ? f.bots.filter((x) => x !== id) : [...f.bots, id] }));
  const counts = useMemo(() => {
    const out: Record<string, number> = { all: items?.length ?? 0 };
    for (const [k] of KINDS) out[k] = (items ?? []).filter((i) => i.kind === k).length;
    return out;
  }, [items]);
  const shown = (items ?? []).filter((i) => tab === 'all' || i.kind === tab);
  const openNew = (kind: Kind) => { setForm({ ...EMPTY, kind }); setMenu(false); setCreating(true); };

  /** A CSV file with name,kind,username,secret,url: one item per line. */
  const importCsv = (file: File) => {
    file.text().then((text) => {
      const rows = text.split(/\r?\n/).filter((l) => l.trim()).slice(1);
      return run(async () => {
        for (const line of rows) {
          const [name, kind, username, secret, url] = line.split(',').map((c) => c.trim());
          if (name && secret) await configApi.createVaultItem({ name, kind: KINDS.some(([k]) => k === kind) ? kind : 'login', username: username ?? '', secret, url: url ?? '', bots: [] });
        }
      });
    }).catch((e) => setError((e as Error).message));
  };

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Vault')}</div>
      </header>
      <div className="tasks-view__scroll">
        <div className="vt__inner">
          <div className="vt__head">
            <div>
              <h2 className="vt__title">{t('Saved items')}</h2>
              <p className="vt__sub">{t('Each item is for the Bots you choose. A Bot types passwords, card numbers and codes into the page, so it never sees them. It reads API keys from a file, not from the chat.')}</p>
            </div>
            <div className="vt__new">
              <button type="button" className="btn btn--primary btn--sm vt__new-btn" onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu">
                {t('New item')} <ChevronDown size={14} strokeWidth={2} aria-hidden />
              </button>
              {menu && (
                <div className="vt__menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => openNew('login')}><KeyRound size={16} strokeWidth={1.7} aria-hidden />{t('Login')}</button>
                  <button type="button" role="menuitem" onClick={() => openNew('card')}><CreditCard size={16} strokeWidth={1.7} aria-hidden />{t('Card')}</button>
                  <button type="button" role="menuitem" onClick={() => openNew('contact')}><UserRound size={16} strokeWidth={1.7} aria-hidden />{t('Contact info')}</button>
                  <button type="button" role="menuitem" onClick={() => openNew('api_key')}><KeyRound size={16} strokeWidth={1.7} aria-hidden />{t('API key')}</button>
                  <button type="button" role="menuitem" className="vt__menu-sep" onClick={() => { setMenu(false); fileRef.current?.click(); }}><Upload size={16} strokeWidth={1.7} aria-hidden />{t('Import from CSV')}</button>
                </div>
              )}
              <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) importCsv(f); e.currentTarget.value = ''; }} />
            </div>
          </div>

          <div className="vt__tabs" role="tablist" aria-label={t('Saved items')}>
            <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'is-active' : ''} onClick={() => setTab('all')}>{t('All')} <span>{counts.all}</span></button>
            {KINDS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-active' : ''} onClick={() => setTab(k)}>{t(label)} <span>{counts[k]}</span></button>
            ))}
          </div>

          {error && <div className="card__error">{error}</div>}
          {items === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {items && shown.length === 0 && !error && (
            <div className="vt__empty">{t('Nothing saved yet. Add a login, a card, contact info or an API key with New item.')}</div>
          )}
          {shown.length > 0 && (
            <div className="vt-rows">
              {shown.map((it) => (
                <div key={it.id} className="vt-row">
                  <div className="vt-row__body">
                    <div className="vt-row__name">{it.name} <span className="vt-chip">{t(KINDS.find(([k]) => k === it.kind)?.[1] ?? 'Logins')}</span></div>
                    <div className="vt-row__meta">{[it.username, it.url].filter(Boolean).join(' · ')}</div>
                    <div className="vt-row__bots">{it.bots.map((id) => <span key={id} className="vt-chip">{names.get(id) ?? ''}</span>)}</div>
                  </div>
                  <button type="button" className="vt-btn" disabled={busy} onClick={() => void run(() => configApi.deleteVaultItem(it.id))}>{t('Delete')}</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {creating && (
        <Modal onClose={() => setCreating(false)} className="vt-modal" label={t('New item')}>
          <div className="modal__header">
            <div className="modal__title">{t('New item')}</div>
            <button type="button" className="modal__close" onClick={() => setCreating(false)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          <div className="vt-form">
            <div className="vt-form__kinds" role="radiogroup" aria-label={t('New item')}>
              {KINDS.map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={form.kind === k} className={form.kind === k ? 'is-active' : ''} onClick={() => setForm({ ...form, kind: k })}>{t(label)}</button>
              ))}
            </div>
            <label className="vt-field">
              <span>{t('Name')}</span>
              <input className="text-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={form.kind === 'login' ? t('e.g. Bank account') : form.kind === 'card' ? t('e.g. Company card') : form.kind === 'contact' ? t('e.g. Accountant') : t('e.g. Billing API')} autoFocus />
            </label>
            <div className="vt-form__row">
              <label className="vt-field">
                <span>{form.kind === 'card' ? t('Card number') : form.kind === 'contact' ? t('Email or phone') : t('Username')}</span>
                <input className="text-input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              </label>
              <label className="vt-field">
                <span>{form.kind === 'card' ? t('Code') : form.kind === 'api_key' ? t('Key') : t('Password')}</span>
                <input className="text-input" type="password" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} />
              </label>
            </div>
            <label className="vt-field">
              <span>{t('Website')}</span>
              <input className="text-input" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" />
            </label>
            <div className="vt-field">
              <span>{t('For these Bots')}</span>
              <div className="vt-form__bots">
                {bots.map((b) => (
                  <button key={b.id} type="button" className={`vt-bot${form.bots.includes(b.id) ? ' is-on' : ''}`} aria-pressed={form.bots.includes(b.id)} onClick={() => toggleBot(b.id)}>{b.name}</button>
                ))}
              </div>
              <span className="vt-form__hint">{t('A Bot types it into the page; it never sees the value.')}</span>
            </div>
          </div>
          <div className="modal__footer">
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(false)}>{t('Cancel')}</button>
            <button type="button" className="btn btn--primary btn--sm" disabled={busy || !form.name.trim() || !form.secret} onClick={() => void run(() => configApi.createVaultItem(form).then(() => { setCreating(false); setForm(EMPTY); }))}>{t('Save')}</button>
          </div>
        </Modal>
      )}
    </main>
  );
}

/** Sidebar entry for the Vault view. */
export function VaultIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'vault' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'vault' ? 'chat' : 'vault')} title={t('Vault')} aria-pressed={view === 'vault'}>
      <span className="sidebar-island__icon"><SideIcon name="vault" /></span>
      <span className="sidebar-island__label">{t('Vault')}</span>
    </button>
  );
}
