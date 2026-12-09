import { useEffect, useMemo, useState } from 'react';
import { NavButton } from '../NavButton';
import { configApi, type LibraryEntry } from '../../lib/configApi';
import { useConfigUI } from '../../configStore';
import { locale, tx, useT } from '../../i18n';
import { fileSize } from '../../lib/files';
import { Glyph } from './glyphs';
import '../../styles/config.css';

const KINDS: [string, string][] = [
  ['all', tx('All files')],
  ['image', tx('Images')],
  ['document', tx('Documents')],
  ['spreadsheet', tx('Spreadsheets')],
  ['code', tx('Code')],
  ['audio-video', tx('Audio and video')],
  ['other', tx('Other')],
];

const when = (t: number) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(t));

/** Full Library view in the main column (sidebar → Library): every file of every Bot. */
export function LibraryView() {
  const t = useT();
  const [files, setFiles] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let alive = true;
    configApi.library()
      .then((r) => { if (alive) setFiles(r.files); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, []);

  const counts = useMemo(() => {
    const out: Record<string, number> = { all: files?.length ?? 0 };
    for (const f of files ?? []) out[f.kind] = (out[f.kind] ?? 0) + 1;
    return out;
  }, [files]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files ?? []).filter((f) => (kind === 'all' || f.kind === kind) && (!q || f.name.toLowerCase().includes(q) || f.botName.toLowerCase().includes(q)));
  }, [files, kind, query]);

  const byBot = useMemo(() => {
    const map = new Map<string, LibraryEntry[]>();
    for (const f of shown) map.set(f.botName, [...(map.get(f.botName) ?? []), f]);
    return [...map.entries()];
  }, [shown]);

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Library')}</div>
      </header>
      <div className="tasks-view__scroll">
        <div className="lb__inner">
          <input className="text-input lb__search" placeholder={t('Search the library')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search the library')} />
          <div className="lb__tabs" role="tablist" aria-label={t('Library')}>
            {KINDS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={kind === k} className={`lb__tab${kind === k ? ' is-active' : ''}`} onClick={() => setKind(k)}>
                {t(label)} <span className="lb__count">{counts[k] ?? 0}</span>
              </button>
            ))}
          </div>
          {error && <div className="card__error">{error}</div>}
          {files === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {files && shown.length === 0 && <div className="cfg-empty">{t('No file yet.')}</div>}
          {byBot.map(([botName, list]) => (
            <section key={botName} className="lb__section">
              <div className="section-label">{botName} · {list.length}</div>
              <div className="lb-grid">
                {list.map((f) => (
                  <a key={`${f.botId}:${f.path}`} className="lb-card" href={`/api/bots/${f.botId}/files/raw?path=${encodeURIComponent(f.path)}`} target="_blank" rel="noreferrer">
                    <span className="lb-card__kind">{f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.') + 1).toUpperCase().slice(0, 4) : 'FILE'}</span>
                    <span className="lb-card__name">{f.name}</span>
                    <span className="lb-card__meta">{fileSize(f.size)} · {when(f.modifiedAt)}</span>
                  </a>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}

/** Sidebar entry for the Library view. */
export function LibraryIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'library' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'library' ? 'chat' : 'library')} title={t('Library')} aria-pressed={view === 'library'}>
      <span className="sidebar-island__icon"><Glyph name="folder" size={18} /></span>
      <span className="sidebar-island__label">{t('Library')}</span>
    </button>
  );
}
