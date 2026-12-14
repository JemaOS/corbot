import { useCallback, useEffect, useState } from 'react';
import type { Bot, LibraryFile } from '@shared/types';
import { configApi, type LibraryListing } from '../../lib/configApi';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { Icon } from '../Icon';
import { Glyph } from './glyphs';
import { ageLabel, formatBytes } from './ui';

/** Files the bot saved under /root/corbot/files/<botId> on its computer. */
export function LibraryTab({ bot }: { bot: Bot }) {
  const t = useT();
  const awake = useStore((s) => s.computer?.status === 'running');
  const [path, setPath] = useState('');
  const [list, setList] = useState<LibraryListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The row whose actions are open, what it is doing, and what was typed for it. */
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [mode, setMode] = useState<'rename' | 'move' | 'delete' | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (wake = false) => {
    setLoading(true); setError(null);
    try { setList(await configApi.files(bot.id, path, wake)); }
    catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, [bot.id, path]);

  useEffect(() => { setPath(''); setList(null); setMenuFor(null); setMode(null); }, [bot.id]);
  useEffect(() => { load(); }, [load, awake]);

  const download = async (f: LibraryFile) => {
    const rel = path ? `${path}/${f.name}` : f.name;
    setBusyFile(f.name); setError(null);
    try {
      const { url } = await configApi.downloadFile(bot.id, rel);
      const a = document.createElement('a');
      a.href = url; a.download = f.name; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { setError(t('Couldn’t download {name}: {error}', { name: f.name, error: (e as Error).message })); }
    finally { setBusyFile(null); }
  };

  /** Rename, move or delete one entry; the list is read again so what is shown is what is on disk. */
  const act = async (a: { type: 'rename' | 'move' | 'delete'; path: string; name?: string; to?: string }) => {
    setBusy(true); setError(null);
    try {
      await configApi.fileAction(bot.id, a);
      setMenuFor(null); setMode(null);
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const closeMenu = () => { setMenuFor(null); setMode(null); };
  const crumbs = path ? path.split('/') : [];

  return (
    <div className="details__sections">
      <section>
        <div className="section-label section-label--row">
          <span className="lib-crumbs">
            {crumbs.length ? (
              <>
                <button type="button" className="link-btn link-btn--small" onClick={() => setPath('')}>{t('Files')}</button>
                {crumbs.map((c, i) => (
                  <span key={i} className="lib-crumbs__part">
                    <Icon name="chev_right" size={8} opacity={0.5} />
                    <button type="button" className="link-btn link-btn--small" onClick={() => setPath(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
                  </span>
                ))}
              </>
            ) : t('Files')}
          </span>
          <button type="button" className="link-btn link-btn--small" onClick={() => load()} disabled={loading} aria-label={t('Refresh files')} title={t('Refresh')}>
            <Icon name="refresh" size={12} opacity={0.7} style={loading ? { animation: 'cfg-spin 0.8s linear infinite' } : undefined} />
          </button>
        </div>
        <div className="panel-card">
          {list?.status === 'asleep' ? (
            <div className="lib-empty">
              <div>{t('{name}’s computer is asleep. Wake it to see saved files.', { name: bot.name })}</div>
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => load(true)} disabled={loading}>{loading ? t('Waking…') : t('Wake and show files')}</button>
            </div>
          ) : !list && loading ? (
            <div className="panel-empty">{t('Looking for files…')}</div>
          ) : list?.status === 'error' ? (
            <div className="panel-empty">{t('Couldn’t reach the computer.')} {list.error ? <span className="lib-err">{list.error}</span> : null}</div>
          ) : !list?.files.length ? (
            <div className="panel-empty panel-empty--center">{path ? t('This folder is empty.') : t('Files that {name} creates, like reports and notes, are kept here.', { name: bot.name })}</div>
          ) : (
            list.files.map((f) => {
              const rel = path ? `${path}/${f.name}` : f.name;
              const open = menuFor === f.name;
              return (
                <div key={f.name}>
                  <div className={`lib-row${f.isDir ? ' is-dir' : ''}`}>
                    <button type="button" className="lib-row__main" onClick={() => (f.isDir ? setPath(rel) : download(f))} title={f.isDir ? t('Open {name}', { name: f.name }) : t('Download {name}', { name: f.name })}>
                      <span className="lib-row__icon"><Glyph name={f.isDir ? 'folder' : 'doc'} size={16} opacity={0.6} /></span>
                      <span className="panel-row__text">
                        <span className="panel-row__title">{f.name}</span>
                        <span className="panel-row__meta">{f.isDir ? t('Folder') : formatBytes(f.size)} · {ageLabel(f.modifiedAt)}</span>
                      </span>
                    </button>
                    {f.isDir ? <Icon name="chev_right" size={12} opacity={0.5} /> : (
                      <button type="button" className="cfg-icon-btn" onClick={() => download(f)} disabled={busyFile === f.name} aria-label={t('Download {name}', { name: f.name })} title={t('Download')}>
                        {busyFile === f.name ? <span className="cfg-spinner" /> : <Glyph name="download" size={14} />}
                      </button>
                    )}
                    <button type="button" className="cfg-icon-btn" onClick={() => { if (open) closeMenu(); else { setMenuFor(f.name); setMode(null); setDraft(f.name); } }} aria-label={t('More actions')} title={t('More actions')} aria-expanded={open}>
                      <Icon name="more" size={14} opacity={0.7} />
                    </button>
                  </div>
                  {open && (
                    <div className="lib-actions">
                      {mode === null && (
                        <>
                          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => { setMode('rename'); setDraft(f.name); }}>{t('Rename')}</button>
                          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => { setMode('move'); setDraft(path); }}>{t('Move')}</button>
                          <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => setMode('delete')}>{t('Delete')}</button>
                        </>
                      )}
                      {mode === 'rename' && (
                        <>
                          <input className="text-input" value={draft} maxLength={80} autoFocus aria-label={t('New name')} placeholder={t('New name')}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && draft.trim()) act({ type: 'rename', path: rel, name: draft }); if (e.key === 'Escape') setMode(null); }} />
                          <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => act({ type: 'rename', path: rel, name: draft })} disabled={busy || !draft.trim()}>{t('Save')}</button>
                          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setMode(null)}>{t('Cancel')}</button>
                        </>
                      )}
                      {mode === 'move' && (
                        <>
                          <input className="text-input" value={draft} aria-label={t('Move to')} placeholder={t('Move to')}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') act({ type: 'move', path: rel, to: draft }); if (e.key === 'Escape') setMode(null); }} />
                          <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => act({ type: 'move', path: rel, to: draft })} disabled={busy}>{t('Save')}</button>
                          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setMode(null)}>{t('Cancel')}</button>
                        </>
                      )}
                      {mode === 'delete' && (
                        <>
                          <span className="lib-actions__name">{f.name}</span>
                          <button type="button" className="cfg-btn cfg-btn--danger" onClick={() => act({ type: 'delete', path: rel })} disabled={busy}>{t('Delete')}</button>
                          <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setMode(null)}>{t('Cancel')}</button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        {error && <div className="cfg-error cfg-error--small">{error}</div>}
      </section>
    </div>
  );
}
