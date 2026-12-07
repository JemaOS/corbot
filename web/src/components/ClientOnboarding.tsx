import { useState } from 'react';
import { useStore } from '../store';
import { useT } from '../i18n';

/**
 * The first thing a new account sees: who the client is, and what the project is called.
 *
 * There is no way past it: until it is filled in, the app has no client and no project. Both are
 * saved together, and the project's bot is created at the same time.
 */
export function ClientOnboarding() {
  const t = useT();
  const suggestion = useStore((s) => s.clientSuggestion);
  const createClient = useStore((s) => s.createClient);
  const [kind, setKind] = useState<'client' | 'personal'>('client');
  const [name, setName] = useState(suggestion?.name ?? '');
  const [project, setProject] = useState(suggestion?.project ?? '');
  const [website, setWebsite] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const personal = kind === 'personal';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project.trim() || (!personal && !name.trim())) {
      setError(personal ? t('The project name is needed') : t('The client name and the project name are both needed'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await createClient({ kind, name: name.trim(), project: project.trim(), website: website.trim(), notes: notes.trim() });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="onboarding" role="dialog" aria-modal="true" aria-label={t('Your client')}>
      <form className="onboarding__card" onSubmit={submit}>
        <h1 className="onboarding__title">{personal ? t('Your project') : t('Your client')}</h1>
        <p className="onboarding__lead">{personal ? t('A personal project: just yours, no client.') : t('One client, one project. This sets up the project and its bot.')}</p>

        <div className="onboarding__kind" role="radiogroup" aria-label={t('Kind of project')}>
          <button type="button" role="radio" aria-checked={!personal} className={`seg${!personal ? ' is-on' : ''}`} onClick={() => setKind('client')}>{t('Client')}</button>
          <button type="button" role="radio" aria-checked={personal} className={`seg${personal ? ' is-on' : ''}`} onClick={() => setKind('personal')}>{t('Personal')}</button>
        </div>

        {!personal && (
          <label className="onboarding__field">
            <span>{t('Client name')}</span>
            <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" />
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

        <button className="btn btn--primary btn--wide" type="submit" disabled={busy}>
          {busy ? t('Creating…') : t('Create the project')}
        </button>
      </form>
    </div>
  );
}
