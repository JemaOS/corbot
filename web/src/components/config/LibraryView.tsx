import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavButton } from '../NavButton';
import { configApi, type LibraryState } from '../../lib/configApi';
import { useConfigUI } from '../../configStore';
import { useT } from '../../i18n';
import { toast } from '../../lib/toast';
import { useStore } from '../../store';
import { Glyph } from './glyphs';
import { LibraryFiles, type ViewMode } from './library/LibraryFiles';
import { LibraryTiles, LibraryTree, type DragPayload } from './library/LibraryTree';
import { LibraryViewer } from './library/LibraryViewer';
import type { FolderAction, LibFile, LibState, Loc } from './library/model';
import { applyAction, countIn, filesIn, keyOf, REFUSALS, searchFiles, sortFiles, tilesIn, TYPE_GROUPS, type Sort } from './library/model';
import '../../styles/config.css';
import { SideIcon } from './SideIcon';

const COLLAPSED_KEY = 'corbot.library.collapsed';
const VIEW_KEY = 'corbot.library.view';
const readSet = (key: string): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { return new Set(); } };
const writeSet = (key: string, v: Set<string>) => { try { localStorage.setItem(key, JSON.stringify([...v].slice(0, 500))); } catch { /* storage is off */ } };

const empty: LibState = { files: [], folders: [], placements: {}, trash: [], free: 0 };
const same = (a: Loc, b: Loc) => JSON.stringify(a) === JSON.stringify(b);

/** Full Library view in the main column (sidebar → Library): every file of every Bot, with folders. */
export function LibraryView() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const [state, setState] = useState<LibState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loc, setLoc] = useState<Loc>({ kind: 'all' });
  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem(VIEW_KEY) as ViewMode) || 'mosaic');
  const [kind, setKind] = useState('all');
  const [sort, setSort] = useState<Sort>('newest');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [viewer, setViewer] = useState<LibFile | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readSet(COLLAPSED_KEY));
  const [drag, setDrag] = useState<DragPayload | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const lastClicked = useRef<string | null>(null);

  const load = useCallback(() => {
    configApi.libraryState()
      .then((r) => setState({ files: r.files, folders: r.folders, placements: r.placements, trash: r.trash ?? [], free: r.free ?? 0 }))
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const s = state ?? empty;
  const botsShown = useMemo(() => {
    const seen = new Map<string, string>();
    for (const b of bots) seen.set(b.id, b.name);
    for (const f of s.files) if (!seen.has(f.botId)) seen.set(f.botId, f.botName);
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [bots, s.files]);

  const visible = useMemo(() => {
    const base = filesIn(s, loc);
    const typed = kind === 'all' ? base : base.filter((f) => f.kind === kind);
    return sortFiles(searchFiles(typed, query), sort);
  }, [s, loc, kind, query, sort]);
  const tiles = useMemo(() => tilesIn(s, loc).filter((f) => !query || f.name.toLowerCase().includes(query.trim().toLowerCase())), [s, loc, query]);
  const pictures = useMemo(() => visible.filter((f) => f.preview === 'image'), [visible]);
  const counts = useMemo(() => {
    const base = filesIn(s, loc);
    const out: Record<string, number> = { all: base.length };
    for (const f of base) out[f.kind] = (out[f.kind] ?? 0) + 1;
    return out;
  }, [s, loc]);

  // A location change starts from a clean selection and closes the viewer.
  const go = (l: Loc) => { setLoc(l); setSelection(new Set()); setViewer(null); setConfirmDelete(false); setMoveOpen(false); setTreeOpen(false); };
  const toggle = (key: string) => setCollapsed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); writeSet(COLLAPSED_KEY, next); return next; });

  /** Sends a folder action: drawn at once, then confirmed by the server; a refusal rolls back. */
  const act = useCallback((a: FolderAction, undo?: () => void) => {
    const before = state;
    const local = applyAction(s, a, new Set(botsShown.map((b) => b.id)));
    if (local.error) { toast(REFUSALS[local.error] ?? local.error); return; }
    setState(local.state);
    configApi.libraryAction(a.type === 'create' ? { ...a, name: a.name } : a)
      .then((r) => setState((cur) => (cur ? { ...cur, folders: r.snapshot.folders, placements: r.snapshot.placements } : cur)))
      .catch((e) => { setState(before); toast((e as Error).message); });
    if (a.type === 'delete' && undo) toast(t('Folder deleted.'), { label: 'Undo', run: undo });
  }, [state, s, t, botsShown]);

  const onDrop = useCallback((payload: DragPayload, target: { folderId?: string | null; botId?: string }) => {
    setDrag(null);
    if (payload.kind === 'folder') {
      if (!target.folderId) return;
      act({ type: 'move', id: payload.id, parentId: target.folderId });
      return;
    }
    const keys = selection.has(payload.keys[0]) ? [...selection] : payload.keys;
    if (target.botId && target.folderId === undefined) {
      // Dropped on a Bot: the files leave their folder and go back to that Bot's root.
      const mine = keys.filter((k) => k.startsWith(`${target.botId}:`));
      if (mine.length) act({ type: 'place', fileKeys: mine, folderId: null });
      return;
    }
    act({ type: 'place', fileKeys: keys, folderId: target.folderId ?? null });
  }, [act, selection]);

  const select = useCallback((f: LibFile, mode: 'one' | 'toggle' | 'range') => {
    const key = keyOf(f);
    setSelection((prev) => {
      const next = new Set(prev);
      if (mode === 'toggle') { if (next.has(key)) next.delete(key); else next.add(key); }
      else if (mode === 'range' && lastClicked.current) {
        const keys = visible.map(keyOf);
        const a = keys.indexOf(lastClicked.current), b = keys.indexOf(key);
        for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(k);
      } else { next.clear(); next.add(key); }
      return next;
    });
    lastClicked.current = key;
  }, [visible]);
  const selectMany = useCallback((keys: string[]) => setSelection(new Set(keys)), []);
  const endDrag = useCallback(() => setDrag(null), []);

  const selected = useMemo(() => visible.filter((f) => selection.has(keyOf(f))), [visible, selection]);
  const selectedBots = useMemo(() => [...new Set(selected.map((f) => f.botId))], [selected]);

  const downloadSelected = () => { for (const f of selected) window.open(`/api/library/file?botId=${encodeURIComponent(f.botId)}&path=${encodeURIComponent(f.path)}&download=1`, '_blank', 'noopener'); };
  const deleteSelected = async () => {
    const gone = selected;
    setSelection(new Set()); setConfirmDelete(false);
    for (const f of gone) await configApi.deleteLibraryFile(f.botId, f.path).catch(() => toast(t('This file could not be deleted.')));
    load();
    toast(t('{n} files moved to the trash.', { n: gone.length }));
  };
  const restore = async (botId: string, key: string) => { await configApi.restoreTrash(botId, key).catch(() => toast(t('This file could not be restored.'))); load(); };
  const emptyTrash = async () => { for (const b of botsShown) await configApi.emptyTrash(b.id).catch(() => undefined); load(); };

  const setViewMode = (v: ViewMode) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage is off */ } };

  return (
    <main className={`chat tasks-view lb${treeOpen ? ' is-tree-open' : ''}`}>
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Library')}</div>
        <div className="lb__tools">
          {/* On a phone the tree is a pane of its own: this opens it, and choosing a place closes it. */}
          <button type="button" className="lb__tree-btn" onClick={() => setTreeOpen((v) => !v)} aria-label={t('Folders')} aria-expanded={treeOpen} title={t('Folders')}>
            <Glyph name="folder" size={16} />
          </button>
          <input className="text-input lb__search" placeholder={t('Search the library')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search the library')} />
          <div className="lb__views" role="group" aria-label={t('View')}>
            {(['mosaic', 'grid', 'list'] as ViewMode[]).map((v) => (
              <button key={v} type="button" className={`lb__view${view === v ? ' is-active' : ''}`} onClick={() => setViewMode(v)} aria-pressed={view === v} aria-label={t(v === 'mosaic' ? 'Mosaic' : v === 'grid' ? 'Grid' : 'List')} title={t(v === 'mosaic' ? 'Mosaic' : v === 'grid' ? 'Grid' : 'List')}>
                <Glyph name={v === 'mosaic' ? 'mosaic' : v === 'grid' ? 'grid' : 'list'} size={15} />
              </button>
            ))}
          </div>
          <select className="text-input lb__sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label={t('Sort')}>
            <option value="newest">{t('Newest')}</option>
            <option value="largest">{t('Largest')}</option>
            <option value="name">{t('Name')}</option>
          </select>
        </div>
      </header>

      <div className="lb__body">
        <LibraryTree
          state={s}
          bots={botsShown}
          loc={loc}
          onLoc={go}
          collapsed={collapsed}
          onToggle={toggle}
          onAction={act}
          onDrop={onDrop}
          drag={drag}
          onDragStart={setDrag}
          onDragEnd={endDrag}
        />

        <div className="tasks-view__scroll lb__main">
          <div className="lb__inner">
            <div className="lb__tabs" role="tablist" aria-label={t('Library')}>
              {TYPE_GROUPS.filter(([k]) => k === 'all' || (counts[k] ?? 0) > 0).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={kind === k} className={`lb__tab${kind === k ? ' is-active' : ''}`} onClick={() => setKind(k)}>
                  {t(label)} <span className="lb__count">{counts[k] ?? 0}</span>
                </button>
              ))}
            </div>

            {error && <div className="card__error">{error}</div>}
            {state === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}

            {state && loc.kind === 'trash' && (
              <div className="lb-trash">
                {s.trash.length === 0 && <div className="cfg-empty">{t('The trash is empty.')}</div>}
                {s.trash.map((x) => (
                  <div key={`${x.botId}:${x.key}`} className="lb-trash__row">
                    <span className="lb-file__name">{x.name}</span>
                    <span className="lb-file__meta">{x.botName}</span>
                    <button type="button" className="cfg-btn" onClick={() => restore(x.botId, x.key)}>{t('Restore')}</button>
                  </div>
                ))}
                {s.trash.length > 0 && <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={emptyTrash}>{t('Empty trash')}</button>}
              </div>
            )}

            {state && loc.kind !== 'trash' && (
              <>
                <LibraryTiles state={s} folders={tiles} onOpen={(f) => go({ kind: 'folder', id: f.id })} onAction={act} onDrop={onDrop} drag={drag} onDragStart={setDrag} onDragEnd={endDrag} />
                {visible.length === 0 && tiles.length === 0 && <div className="cfg-empty">{query || kind !== 'all' ? t('Nothing matches.') : t('No file here yet.')}</div>}
                <LibraryFiles state={s} files={visible} view={view} selection={selection} onSelect={select} onSelectMany={selectMany} onOpen={setViewer} onDragStart={setDrag} onDragEnd={endDrag} />
              </>
            )}
          </div>
        </div>

        {viewer && <LibraryViewer file={viewer} pictures={pictures} onPick={setViewer} onClose={() => setViewer(null)} />}
      </div>

      {selected.length > 0 && (
        <div className="lb-bar" role="toolbar" aria-label={t('Selected files')}>
          <span className="lb-bar__count">{t('{n} selected', { n: selected.length })}</span>
          <button type="button" className="cfg-btn" onClick={downloadSelected}>{t('Download')}</button>
          <div className="lb-menu">
            <button type="button" className="cfg-btn" onClick={() => setMoveOpen((v) => !v)} aria-expanded={moveOpen}>{t('Move to…')}</button>
            {moveOpen && (
              <div className="lb-menu__list lb-menu__list--up" role="menu">
                <button type="button" role="menuitem" className="lb-menu__item" onClick={() => { setMoveOpen(false); act({ type: 'place', fileKeys: selected.map(keyOf), folderId: null }); setSelection(new Set()); }}>{t('Out of folder')}</button>
                {selectedBots.length > 1 && <div className="lb-menu__note">{t('A folder only holds the files of its own Bot.')}</div>}
                {selectedBots.length === 1 && s.folders.filter((f) => !f.deletedAt && f.botId === selectedBots[0]).map((f) => (
                  <button key={f.id} type="button" role="menuitem" className="lb-menu__item" onClick={() => { setMoveOpen(false); act({ type: 'place', fileKeys: selected.map(keyOf), folderId: f.id }); setSelection(new Set()); }}>{f.name}</button>
                ))}
              </div>
            )}
          </div>
          {confirmDelete ? (
            <button type="button" className="cfg-btn cfg-btn--danger" onClick={deleteSelected}>{t('Confirm')}</button>
          ) : (
            <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => setConfirmDelete(true)}>{t('Delete')}</button>
          )}
          <button type="button" className="cfg-btn cfg-btn--ghost" onClick={() => setSelection(new Set())}>{t('Deselect all')}</button>
        </div>
      )}
    </main>
  );
}

/** Sidebar entry for the Library view. */
export function LibraryIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'library' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'library' ? 'chat' : 'library')} title={t('Library')} aria-pressed={view === 'library'}>
      <span className="sidebar-island__icon"><SideIcon name="library" /></span>
      <span className="sidebar-island__label">{t('Library')}</span>
    </button>
  );
}

/** How many files a location holds, for callers that show a count next to the Library entry. */
export const libraryCount = (s: LibraryState, loc: Loc) => countIn({ ...s, trash: [] }, loc);
export const sameLoc = same;
