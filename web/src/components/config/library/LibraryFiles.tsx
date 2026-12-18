import { memo, useEffect, useRef, useState } from 'react';
import { useT } from '../../../i18n';
import { fileSize } from '../../../lib/files';
import { locale } from '../../../i18n';
import type { LibFile, LibState } from './model';
import { badgeOf, keyOf, provenance, thumbUrl } from './model';
import type { DragPayload } from './LibraryTree';

export type ViewMode = 'mosaic' | 'grid' | 'list';

const when = (ts: number) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ts));
const dayKey = (ts: number) => new Date(ts).toDateString();

/** One file, as a picture tile or as a card with its type badge. */
const FileCard = memo(function FileCard({ state, file, selected, view, onOpen, onSelect, onDragStart, onDragEnd }: {
  state: LibState;
  file: LibFile;
  selected: boolean;
  view: ViewMode;
  onOpen: (f: LibFile) => void;
  onSelect: (f: LibFile, mode: 'one' | 'toggle' | 'range') => void;
  onDragStart: (p: DragPayload) => void;
  onDragEnd: () => void;
}) {
  const t = useT();
  const key = keyOf(file);
  const isPicture = file.preview === 'image';
  const url = thumbUrl(file, view === 'list' ? 160 : 360);
  return (
    <div
      className={`lb-file lb-file--${view}${isPicture && view !== 'list' ? ' is-picture' : ''}${selected ? ' is-selected' : ''}`}
      data-key={key}
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', file.name); onDragStart({ kind: 'files', keys: [key] }); }}
      onDragEnd={onDragEnd}
      onClick={(e) => { if (e.shiftKey) onSelect(file, 'range'); else if (e.metaKey || e.ctrlKey) onSelect(file, 'toggle'); else onOpen(file); }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen(file); if (e.key === ' ') { e.preventDefault(); onSelect(file, 'toggle'); } }}
      aria-label={file.name}
    >
      <button type="button" className={`lb-file__tick${selected ? ' is-on' : ''}`} aria-label={t(selected ? 'Deselect' : 'Select')} aria-pressed={selected} onClick={(e) => { e.stopPropagation(); onSelect(file, 'toggle'); }}>
        <span aria-hidden>✓</span>
      </button>
      {isPicture && view !== 'list' ? (
        <img className="lb-file__image" src={url} alt={file.name} loading="lazy" decoding="async" />
      ) : (
        <span className="lb-file__badge">{badgeOf(file.name)}</span>
      )}
      <span className="lb-file__text">
        <span className="lb-file__name">{file.name}</span>
        <span className="lb-file__meta">{view === 'list' ? `${fileSize(file.size)} · ${file.botName} · ${when(file.modifiedAt)}` : `${provenance(state, file)} · ${fileSize(file.size)}`}</span>
      </span>
    </div>
  );
});

const PAGE: Record<ViewMode, number> = { mosaic: 48, grid: 60, list: 120 };

/** The files of the current location, in the chosen view, with click, range and rubber-band selection. */
export function LibraryFiles({ state, files, view, selection, onSelect, onOpen, onSelectMany, onDragStart, onDragEnd }: {
  state: LibState;
  files: LibFile[];
  view: ViewMode;
  selection: Set<string>;
  onSelect: (f: LibFile, mode: 'one' | 'toggle' | 'range') => void;
  onSelectMany: (keys: string[]) => void;
  onOpen: (f: LibFile) => void;
  onDragStart: (p: DragPayload) => void;
  onDragEnd: () => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const start = useRef<{ x: number; y: number; additive: boolean } | null>(null);
  // A big Library draws its first page at once and the rest as the scroll reaches the end: the page
  // stays fast however many files there are.
  const [shown, setShown] = useState(PAGE[view]);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => { setShown(PAGE[view]); }, [files, view]);
  const hasMore = shown < files.length;
  useEffect(() => {
    if (!hasMore) return;
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setShown((n) => Math.min(files.length, n + PAGE[view]));
    }, { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, shown, files.length, view]);

  // Rubber-band selection: press on empty space, drag, and everything under the rectangle is selected.
  useEffect(() => {
    if (!band) return;
    const move = (e: PointerEvent) => {
      const s = start.current; if (!s) return;
      const x = Math.min(s.x, e.clientX), y = Math.min(s.y, e.clientY);
      setBand({ x, y, w: Math.abs(e.clientX - s.x), h: Math.abs(e.clientY - s.y) });
    };
    const up = (e: PointerEvent) => {
      const s = start.current; start.current = null; setBand(null);
      if (!s || !box.current) return;
      const r = { l: Math.min(s.x, e.clientX), t: Math.min(s.y, e.clientY), r: Math.max(s.x, e.clientX), b: Math.max(s.y, e.clientY) };
      if (r.r - r.l < 4 && r.b - r.t < 4) return;
      const keys: string[] = [];
      for (const el of box.current.querySelectorAll<HTMLElement>('.lb-file')) {
        const b = el.getBoundingClientRect();
        if (b.right >= r.l && b.left <= r.r && b.bottom >= r.t && b.top <= r.b && el.dataset.key) keys.push(el.dataset.key);
      }
      onSelectMany(keys);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [band, onSelectMany]);

  if (!files.length) return <div className="cfg-empty">{t('No file here yet.')}</div>;

  const more = hasMore ? <div ref={sentinel} className="lb-sentinel" aria-hidden /> : null;

  if (view === 'list') {
    const days: { day: string; list: LibFile[] }[] = [];
    for (const f of files.slice(0, shown)) {
      const d = dayKey(f.modifiedAt);
      const last = days[days.length - 1];
      if (last && last.day === d) last.list.push(f); else days.push({ day: d, list: [f] });
    }
    return (
      <div className="lb-list" ref={box} onPointerDown={(e) => { if (e.target === e.currentTarget) { start.current = { x: e.clientX, y: e.clientY, additive: e.metaKey || e.ctrlKey }; setBand({ x: e.clientX, y: e.clientY, w: 0, h: 0 }); } }}>
        {days.map((g) => (
          <section key={g.day}>
            <div className="section-label">{when(g.list[0].modifiedAt)}</div>
            {g.list.map((f) => (
              <FileCard key={keyOf(f)} state={state} file={f} selected={selection.has(keyOf(f))} view="list" onOpen={onOpen} onSelect={onSelect} onDragStart={onDragStart} onDragEnd={onDragEnd} />
            ))}
          </section>
        ))}
        {more}
      </div>
    );
  }

  return (
    <div
      className={`lb-files lb-files--${view}`}
      ref={box}
      onPointerDown={(e) => { if ((e.target as HTMLElement).closest('.lb-file')) return; start.current = { x: e.clientX, y: e.clientY, additive: e.metaKey || e.ctrlKey }; setBand({ x: e.clientX, y: e.clientY, w: 0, h: 0 }); }}
    >
      {files.slice(0, shown).map((f) => (
        <FileCard key={keyOf(f)} state={state} file={f} selected={selection.has(keyOf(f))} view={view} onOpen={onOpen} onSelect={onSelect} onDragStart={onDragStart} onDragEnd={onDragEnd} />
      ))}
      {more}
      {band && <div className="lb-band" style={{ position: 'fixed', left: band.x, top: band.y, width: band.w, height: band.h }} aria-hidden />}
    </div>
  );
}
