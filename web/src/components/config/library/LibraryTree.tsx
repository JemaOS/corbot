import { useEffect, useRef, useState } from 'react';
import { tn, useT } from '../../../i18n';
import { Glyph } from '../glyphs';
import { fileSize } from '../../../lib/files';
import type { FolderAction, LibFolder, LibState, Loc } from './model';
import { branchOf, childFolders, countIn, depthOf, FOLDER_DEPTH, filesIn, folderById, liveFolders } from './model';

/** What a drag carries: a set of files, or one folder. */
export type DragPayload = { kind: 'files'; keys: string[] } | { kind: 'folder'; id: string };

export interface TreeBot { id: string; name: string }

interface Props {
  state: LibState;
  bots: TreeBot[];
  loc: Loc;
  onLoc: (l: Loc) => void;
  collapsed: Set<string>;
  onToggle: (key: string) => void;
  onAction: (a: FolderAction) => void;
  onDrop: (payload: DragPayload, target: { folderId?: string | null; botId?: string }) => void;
  drag: DragPayload | null;
  onDragStart: (p: DragPayload) => void;
  onDragEnd: () => void;
}

const same = (a: Loc, b: Loc) => JSON.stringify(a) === JSON.stringify(b);
const rowKey = (botId: string, id: string | null) => `${botId}:${id ?? 'root'}`;

/** A small menu opened from a row. */
function RowMenu({ items }: { items: { label: string; run: () => void; danger?: boolean }[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="lb-menu" ref={ref}>
      <button type="button" className="lb-menu__button" aria-label={t('More')} aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>
        <Glyph name="more" size={14} />
      </button>
      {open && (
        <div className="lb-menu__list" role="menu">
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" className={`lb-menu__item${it.danger ? ' is-danger' : ''}`} onClick={(e) => { e.stopPropagation(); setOpen(false); it.run(); }}>
              {t(it.label)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The left column of the Library: where files are, and the folders that group them. */
export function LibraryTree({ state, bots, loc, onLoc, collapsed, onToggle, onAction, onDrop, drag, onDragStart, onDragEnd }: Props) {
  const t = useT();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [over, setOver] = useState<string | null>(null);
  const live = liveFolders(state);
  const favorites = live.filter((f) => f.favorite);
  const total = state.files.reduce((n, f) => n + f.size, 0);

  const canDrop = (target: { folderId?: string | null; botId?: string }) => {
    if (!drag) return false;
    if (drag.kind === 'folder') return !!target.folderId || target.botId !== undefined;
    return true;
  };
  const dropProps = (key: string, target: { folderId?: string | null; botId?: string }) => ({
    onDragOver: (e: React.DragEvent) => { if (canDrop(target)) { e.preventDefault(); setOver(key); } },
    onDragLeave: () => setOver((v) => (v === key ? null : v)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(null); if (canDrop(target)) onDrop(drag!, target); },
  });

  const startRename = (f: LibFolder) => { setRenaming(f.id); setDraft(f.name); };
  const commitRename = (f: LibFolder) => {
    setRenaming(null);
    const name = draft.trim();
    if (name && name !== f.name) onAction({ type: 'rename', id: f.id, name });
  };

  const folderRow = (f: LibFolder, level: number) => {
    const kids = childFolders(state, f.botId, f.id);
    const isCollapsed = collapsed.has(rowKey(f.botId, f.id));
    const count = state.files.filter((x) => { const p = state.placements[`${x.botId}:${x.path}`]; return !!p && branchOf(state, f.id).has(p); }).length;
    return (
      <div key={f.id}>
        <div
          className={`lb-row lb-row--folder${same(loc, { kind: 'folder', id: f.id }) ? ' is-active' : ''}${over === f.id ? ' is-over' : ''}`}
          style={{ paddingLeft: 12 + level * 14 }}
          draggable={renaming !== f.id}
          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart({ kind: 'folder', id: f.id }); }}
          onDragEnd={onDragEnd}
          {...dropProps(f.id, { folderId: f.id })}
        >
          <button type="button" className="lb-row__twist" aria-label={t(isCollapsed ? 'Expand' : 'Collapse')} onClick={() => onToggle(rowKey(f.botId, f.id))} disabled={!kids.length}>
            <Glyph name={isCollapsed ? 'chevron_right' : 'chevron_down'} size={12} />
          </button>
          <button type="button" className="lb-row__label" onClick={() => onLoc({ kind: 'folder', id: f.id })}>
            <Glyph name="folder" size={15} />
            {renaming === f.id ? (
              <input
                className="lb-row__input"
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => commitRename(f)}
                onKeyDown={(e) => { if (e.key === 'Enter') commitRename(f); if (e.key === 'Escape') setRenaming(null); }}
                onClick={(e) => e.stopPropagation()}
              />
            ) : <span className="lb-row__name">{f.name}</span>}
          </button>
          <span className="lb-row__count">{count}</span>
          <RowMenu items={[
            { label: 'New folder', run: () => onAction({ type: 'create', botId: f.botId, name: t('New folder'), parentId: f.id }) },
            { label: 'Rename', run: () => startRename(f) },
            { label: f.favorite ? 'Remove from favourites' : 'Add to favourites', run: () => onAction({ type: 'favorite', id: f.id, favorite: !f.favorite }) },
            { label: 'Delete', run: () => onAction({ type: 'delete', id: f.id }), danger: true },
          ]} />
        </div>
        {!isCollapsed && kids.map((k) => folderRow(k, level + 1))}
      </div>
    );
  };

  const location = (l: Loc, label: string, glyph: 'folder' | 'clock' | 'inbox' | 'trash') => (
    <div className={`lb-row${same(loc, l) ? ' is-active' : ''}${over === label ? ' is-over' : ''}`} {...(l.kind === 'unsorted' ? dropProps(label, { folderId: null }) : {})} onClick={() => onLoc(l)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onLoc(l); } }}>
      <span className="lb-row__label"><Glyph name={glyph} size={15} /> <span className="lb-row__name">{t(label)}</span></span>
      <span className="lb-row__count">{l.kind === 'trash' ? state.trash.length : countIn(state, l)}</span>
    </div>
  );

  return (
    <nav className="lb-tree" aria-label={t('Library')}>
      <div className="lb-tree__group">
        {location({ kind: 'all' }, 'All files', 'folder')}
        {location({ kind: 'recent' }, 'Recent', 'clock')}
        {location({ kind: 'unsorted' }, 'Out of folder', 'inbox')}
        {location({ kind: 'trash' }, 'Trash', 'trash')}
      </div>

      {favorites.length > 0 && (
        <div className="lb-tree__group">
          <div className="lb-tree__title">{t('Favourites')}</div>
          {favorites.map((f) => folderRow(f, 0))}
        </div>
      )}

      <div className="lb-tree__group">
        <div className="lb-tree__title">{t('Agents')}</div>
        {bots.map((b) => {
          const key = rowKey(b.id, null);
          const isCollapsed = collapsed.has(key);
          const roots = childFolders(state, b.id, null);
          return (
            <div key={b.id}>
              <div className={`lb-row lb-row--agent${same(loc, { kind: 'agent', botId: b.id }) ? ' is-active' : ''}${over === b.id ? ' is-over' : ''}`} {...dropProps(b.id, { botId: b.id })}>
                <button type="button" className="lb-row__twist" aria-label={t(isCollapsed ? 'Expand' : 'Collapse')} onClick={() => onToggle(key)}>
                  <Glyph name={isCollapsed ? 'chevron_right' : 'chevron_down'} size={12} />
                </button>
                <button type="button" className="lb-row__label" onClick={() => onLoc({ kind: 'agent', botId: b.id })}>
                  <span className="lb-row__avatar" aria-hidden>{b.name.slice(0, 1).toUpperCase()}</span>
                  <span className="lb-row__name">{b.name}</span>
                </button>
                <span className="lb-row__count">{countIn(state, { kind: 'agent', botId: b.id })}</span>
                <RowMenu items={[{ label: 'New folder', run: () => onAction({ type: 'create', botId: b.id, name: t('New folder') }) }]} />
              </div>
              {!isCollapsed && roots.map((f) => folderRow(f, 1))}
            </div>
          );
        })}
      </div>

      <div className="lb-tree__foot">
        {t('{size} used · {free} free', { size: fileSize(total), free: fileSize(state.free) })}
      </div>
    </nav>
  );
}

/** The folders shown as tiles above the files: the three newest files of each, and a menu. */
export function LibraryTiles({ state, folders, onOpen, onAction, onDrop, drag, onDragStart, onDragEnd }: {
  state: LibState;
  folders: LibFolder[];
  onOpen: (f: LibFolder) => void;
  onAction: (a: FolderAction) => void;
  onDrop: (payload: DragPayload, target: { folderId?: string | null; botId?: string }) => void;
  drag: DragPayload | null;
  onDragStart: (p: DragPayload) => void;
  onDragEnd: () => void;
}) {
  const t = useT();
  const [over, setOver] = useState<string | null>(null);
  if (!folders.length) return null;
  return (
    <div className="lb-tiles">
      {folders.map((f) => {
        const ids = branchOf(state, f.id);
        const inside = state.files.filter((x) => { const p = state.placements[`${x.botId}:${x.path}`]; return !!p && ids.has(p); });
        const peek = inside.slice(0, 3);
        const sub = childFolders(state, f.botId, f.id).length;
        return (
          <div
            key={f.id}
            className={`lb-tile${over === f.id ? ' is-over' : ''}`}
            draggable
            onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart({ kind: 'folder', id: f.id }); }}
            onDragEnd={onDragEnd}
            onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(f.id); } }}
            onDragLeave={() => setOver((v) => (v === f.id ? null : v))}
            onDrop={(e) => { e.preventDefault(); setOver(null); if (drag) onDrop(drag, { folderId: f.id }); }}
          >
            <button type="button" className="lb-tile__open" onClick={() => onOpen(f)}>
              <span className="lb-tile__peek">
                {peek.map((x) => (x.preview === 'image'
                  ? <img key={`${x.botId}:${x.path}`} src={`/api/library/file?botId=${encodeURIComponent(x.botId)}&path=${encodeURIComponent(x.path)}`} alt="" loading="lazy" />
                  : <span key={`${x.botId}:${x.path}`} className="lb-tile__badge">{x.name.slice(x.name.lastIndexOf('.') + 1).toUpperCase().slice(0, 4)}</span>))}
                {peek.length === 0 && <Glyph name="folder" size={22} />}
              </span>
              <span className="lb-tile__name">{f.name}</span>
              <span className="lb-tile__meta">{inside.length ? tn('{n} file', '{n} files', inside.length) : t('Empty')}{sub ? ` · ${tn('{n} folder', '{n} folders', sub)}` : ''}</span>
            </button>
            <RowMenu items={[
              { label: 'New folder', run: () => onAction({ type: 'create', botId: f.botId, name: t('New folder'), parentId: f.id }) },
              { label: 'Delete', run: () => onAction({ type: 'delete', id: f.id }), danger: true },
            ]} />
          </div>
        );
      })}
    </div>
  );
}

/** A folder's depth, used to refuse a move that would go too deep. */
export const canNest = (state: LibState, parent: LibFolder | undefined) => !parent || depthOf(state, parent) < FOLDER_DEPTH;
export const folderBot = (state: LibState, id: string) => folderById(state, id)?.botId;
export const agentFiles = (state: LibState, botId: string) => filesIn(state, { kind: 'agent', botId });
