import { useEffect, useState } from 'react';
import { api, type Client } from '../lib/api';
import { useStore } from '../store';
import { useT } from '../i18n';

/**
 * The client's card: who the client is, and what the project is called. It is always visible in the
 * sidebar, and clicking it opens the form to change it.
 */
export function ClientCard() {
  const t = useT();
  const client = useStore((s) => s.client);
  const [open, setOpen] = useState(false);
  if (!client) return null;
  return (
    <>
      <button type="button" className="client-card" onClick={() => setOpen(true)} title={t('Change the client or the project')}>
        <span className={`client-card__kind${client.kind === 'personal' ? ' is-personal' : ''}`}>{client.kind === 'personal' ? t('Personal') : t('Client')}</span>
        <span className="client-card__names">
          <span className="client-card__project">{client.project}</span>
          {client.kind === 'client' && <span className="client-card__client">{client.name}</span>}
        </span>
      </button>
      {open && <ClientModal client={client} onClose={() => setOpen(false)} />}
    </>
  );
}

function ClientModal({ client, onClose }: { client: Client; onClose: () => void }) {
  const t = useT();
  const setClient = useStore((s) => s.setClient);
  const loadBots = useStore((s) => s.loadBots);
  const [kind, setKind] = useState<'client' | 'personal'>(client.kind);
  const [name, setName] = useState(client.name);
  const [project, setProject] = useState(client.project);
  const [website, setWebsite] = useState(client.website);
  const [notes, setNotes] = useState(client.notes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const personal = kind === 'personal';

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project.trim() || (!personal && !name.trim())) {
      setError(personal ? t('The project name is needed') : t('The client name and the project name are both needed'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { client: saved } = await api.updateClient({ kind, name: name.trim(), project: project.trim(), website: website.trim(), notes: notes.trim() });
      setClient(saved);
      await loadBots();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-root" role="dialog" aria-modal="true" aria-label={personal ? t('Your project') : t('Your client')} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="onboarding__card" onSubmit={save}>
        <h2 className="onboarding__title">{personal ? t('Your project') : t('Your client')}</h2>

        <div className="onboarding__kind" role="radiogroup" aria-label={t('Kind of project')}>
          <button type="button" role="radio" aria-checked={!personal} className={`seg${!personal ? ' is-on' : ''}`} onClick={() => setKind('client')}>{t('Client')}</button>
          <button type="button" role="radio" aria-checked={personal} className={`seg${personal ? ' is-on' : ''}`} onClick={() => setKind('personal')}>{t('Personal')}</button>
        </div>

        {!personal && (
          <label className="onboarding__field">
            <span>{t('Client name')}</span>
            <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </label>
        )}
        <label className="onboarding__field">
          <span>{t('Project name')}</span>
          <input className="text-input" value={project} onChange={(e) => setProject(e.target.value)} autoComplete="off" />
        </label>
        {!personal && (
          <label className="onboarding__field">
            <span>{t('Website')} <em>{t('optional')}</em></span>
            <input className="text-input" value={website} onChange={(e) => setWebsite(e.target.value)} autoComplete="off" />
          </label>
        )}
        <label className="onboarding__field">
          <span>{personal ? t('What the bot should know about this project') : t('What the bot should know')} <em>{t('optional')}</em></span>
          <textarea className="text-input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>

        {error && <p className="onboarding__error">{error}</p>}

        <div className="onboarding__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose}>{t('Cancel')}</button>
          <button className="btn btn--primary" type="submit" disabled={busy}>{busy ? t('Saving…') : t('Save')}</button>
        </div>
      </form>
    </div>
  );
}
