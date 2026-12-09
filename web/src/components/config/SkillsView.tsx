import { useEffect, useMemo, useState } from 'react';
import { NavButton } from '../NavButton';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { configApi, type LibrarySkill } from '../../lib/configApi';
import { useConfigUI } from '../../configStore';
import { useT } from '../../i18n';
import { Glyph } from './glyphs';
import '../../styles/config.css';

type Bot = { id: string; name: string };

/** Full Skills view in the main column: the reusable skills of the account, and where they are used. */
export function SkillsView() {
  const t = useT();
  const [skills, setSkills] = useState<LibrarySkill[] | null>(null);
  const [bots, setBots] = useState<Bot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', body: '' });

  const load = () => configApi.skillLibrary().then((r) => { setSkills(r.skills); setBots(r.bots); if (!target && r.bots[0]) setTarget(r.bots[0].id); });
  useEffect(() => {
    let alive = true;
    configApi.skillLibrary()
      .then((r) => { if (!alive) return; setSkills(r.skills); setBots(r.bots); if (r.bots[0]) setTarget(r.bots[0].id); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (skills ?? []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
  }, [skills, query]);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await job(); await load(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  const names = new Map(bots.map((b) => [b.id, b.name]));
  const unused = shown.filter((s) => s.bots.length === 0);
  const used = shown.filter((s) => s.bots.length > 0);
  const toggle = (id: string) => setPicked((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);

  const row = (s: LibrarySkill) => (
    <div key={s.id} className="sk-row">
      <input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} aria-label={s.name} />
      <div className="sk-row__body">
        <div className="sk-row__name">{s.name}</div>
        {s.description && <div className="sk-row__desc">{s.description}</div>}
      </div>
      <div className="sk-row__bots">{s.bots.map((id) => <span key={id} className="sk-chip">{names.get(id) ?? ''}</span>)}</div>
      <button type="button" className="sk-btn" disabled={busy || !target} onClick={() => void run(() => configApi.addLibrarySkill(s.id, target))}>{t('Add to')}</button>
    </div>
  );

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Skills')}</div>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(true)}>{t('Create a skill')}</button>
      </header>
      <div className="tasks-view__scroll">
        <div className="sk__inner">
          <div className="sk__bar">
            <input className="text-input sk__search" placeholder={t('Search')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search')} />
            <input className="text-input sk__url" placeholder={t('Paste a GitHub link to a SKILL.md')} value={url} onChange={(e) => setUrl(e.target.value)} aria-label={t('Import from GitHub')} />
            <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !url.trim()} onClick={() => void run(() => configApi.importLibrarySkill(url).then(() => setUrl('')))}>{t('Import')}</button>
          </div>
          <div className="sk__bar">
            <label className="sk__pick">
              <input type="checkbox" checked={shown.length > 0 && picked.length === shown.length} onChange={(e) => setPicked(e.target.checked ? shown.map((s) => s.id) : [])} />
              {t('Select all')}
            </label>
            <button type="button" className="sk-btn" disabled={busy || picked.length === 0} onClick={() => void run(async () => { for (const id of picked) await configApi.deleteLibrarySkill(id); setPicked([]); })}>{t('Delete selected')}</button>
            <select className="text-input sk__select" value={target} onChange={(e) => setTarget(e.target.value)} aria-label={t('Add to')}>
              {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          {error && <div className="card__error">{error}</div>}
          {skills === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {skills && shown.length === 0 && <div className="cfg-empty">{t('No skill yet.')}</div>}
          {unused.length > 0 && (
            <section className="sk__section">
              <div className="section-label">{t('On no agent')} · {unused.length}</div>
              {unused.map(row)}
            </section>
          )}
          {used.length > 0 && (
            <section className="sk__section">
              <div className="section-label">{t('Your skills')} · {used.length}</div>
              {used.map(row)}
            </section>
          )}
        </div>
      </div>
      {creating && (
        <Modal onClose={() => setCreating(false)} className="sk-modal" label={t('Create a skill')}>
          <div className="modal__header">
            <div className="modal__title">{t('Create a skill')}</div>
            <button type="button" className="modal__close" onClick={() => setCreating(false)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          <div className="sk-form">
            <input className="text-input" placeholder={t('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label={t('Name')} />
            <input className="text-input" placeholder={t('Description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} aria-label={t('Description')} />
            <textarea className="text-input sk-form__body" placeholder={t('Steps')} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} aria-label={t('Steps')} rows={8} />
          </div>
          <div className="modal__footer">
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(false)}>{t('Cancel')}</button>
            <button type="button" className="btn btn--primary btn--sm" disabled={busy || !form.name.trim() || !form.body.trim()} onClick={() => void run(() => configApi.createLibrarySkill(form).then(() => { setCreating(false); setForm({ name: '', description: '', body: '' }); }))}>{t('Save')}</button>
          </div>
        </Modal>
      )}
    </main>
  );
}

/** Sidebar entry for the Skills view. */
export function SkillsIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'skills' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'skills' ? 'chat' : 'skills')} title={t('Skills')} aria-pressed={view === 'skills'}>
      <span className="sidebar-island__icon"><Glyph name="puzzle" size={18} /></span>
      <span className="sidebar-island__label">{t('Skills')}</span>
    </button>
  );
}
