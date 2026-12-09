import { useEffect, useState } from 'react';
import { NavButton } from '../NavButton';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { configApi, type VaultItem } from '../../lib/configApi';
import { useConfigUI } from '../../configStore';
import { useT } from '../../i18n';
import { Glyph } from './glyphs';
import '../../styles/config.css';

const EMPTY = { name: '', kind: 'login', username: '', secret: '', url: '', bots: [] as string[] };

/** Full Vault view in the main column: the secrets a Bot may use, and never sees. */
export function VaultView() {
  const t = useT();
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [bots, setBots] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY);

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

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Vault')}</div>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(true)}>{t('New item')}</button>
      </header>
      <div className="tasks-view__scroll">
        <div className="vt__inner">
          <p className="vt__sub">{t('A Bot can type these into a page without ever seeing them.')}</p>
          {error && <div className="card__error">{error}</div>}
          {items === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {items && items.length === 0 && <div className="cfg-empty">{t('Nothing saved yet.')}</div>}
          {items && items.length > 0 && (
            <div className="vt-rows">
              {items.map((it) => (
                <div key={it.id} className="vt-row">
                  <div className="vt-row__body">
                    <div className="vt-row__name">{it.name} <span className="vt-chip">{it.kind === 'api_key' ? t('API keys') : t('Logins')}</span></div>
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
            <input className="text-input" placeholder={t('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label={t('Name')} />
            <select className="text-input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} aria-label={t('New item')}>
              <option value="login">{t('Logins')}</option>
              <option value="api_key">{t('API keys')}</option>
            </select>
            <input className="text-input" placeholder={t('Username')} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} aria-label={t('Username')} />
            <input className="text-input" type="password" placeholder={t('Value')} value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} aria-label={t('Value')} />
            <input className="text-input" placeholder={t('Website')} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} aria-label={t('Website')} />
            <div className="vt-form__bots">
              <div className="section-label">{t('For these Bots')}</div>
              {bots.map((b) => (
                <label key={b.id} className="vt-form__bot">
                  <input type="checkbox" checked={form.bots.includes(b.id)} onChange={() => toggleBot(b.id)} /> {b.name}
                </label>
              ))}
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
      <span className="sidebar-island__icon"><Glyph name="vault" size={18} /></span>
      <span className="sidebar-island__label">{t('Vault')}</span>
    </button>
  );
}
