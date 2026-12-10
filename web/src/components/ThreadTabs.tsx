import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bot } from '@shared/types';
import { api, type Thread } from '../lib/api';
import { useStore } from '../store';
import { locale, useT } from '../i18n';
import { Icon } from './Icon';
import { AnchoredMenu, anchorOf, type Anchor } from './AnchoredMenu';

/** How many conversations stay visible as tabs; the rest wait in the list behind "More". */
const VISIBLE = 30;
const NONE: Thread[] = [];
const day = (ts: number) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(new Date(ts));

/** The conversations of a Bot: the recent ones as tabs, every one of them in a searchable list. */
export function ThreadTabs({ bot }: { bot: Bot }) {
  const t = useT();
  const threads = useStore((s) => s.threads[bot.id]) ?? NONE;
  const openThread = useStore((s) => s.openThread);
  const startThread = useStore((s) => s.startThread);
  const loadThreads = useStore((s) => s.loadThreads);
  const [menu, setMenu] = useState<{ gen: number; at: Anchor } | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [list, setList] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setError(null); setMenu(null); setList(false); setQuery(''); }, [bot.id]);
  // The conversation in use is the one to see first when the strip overflows.
  useEffect(() => { currentRef.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [bot.id, threads.length]);

  // A conversation nobody has written in yet is not a tab: "+" already starts one.
  const withContent = useMemo(() => threads.filter((th) => !th.deleted && (th.messages > 0 || th.title)), [threads]);
  const open = withContent.filter((th) => !th.archived);
  const archived = withContent.filter((th) => th.archived);
  const tabs = open.slice(0, VISIBLE);
  const hidden = withContent.length - tabs.length;

  const go = async (th: Thread) => {
    setError(null); setList(false);
    if (th.current) return;
    try { await openThread(bot.id, th.generation); } catch (e) { setError((e as Error).message === 'busy' ? t('This Bot is working. Stop it or wait, then open the conversation.') : (e as Error).message); }
  };
  const start = async () => { setError(null); try { await startThread(bot.id); } catch (e) { setError((e as Error).message === 'busy' ? t('This Bot is working. Stop it or wait, then start a conversation.') : (e as Error).message); } };
  const patch = async (gen: number, p: { title?: string; archived?: boolean; deleted?: boolean }) => {
    setError(null);
    try { await api.patchThread(bot.id, gen, p); await loadThreads(bot.id); } catch (e) { setError((e as Error).message === 'current' ? t('Open another conversation first, then delete this one.') : (e as Error).message); }
  };
  const commitRename = (th: Thread) => {
    setRenaming(null);
    const name = draft.trim();
    if (name !== th.title) patch(th.generation, { title: name });
  };

  // A mouse wheel scrolls the strip sideways, as on a trackpad.
  const onWheel = (e: React.WheelEvent) => { if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current.scrollLeft += e.deltaY; };

  const shown = query.trim()
    ? withContent.filter((th) => th.title.toLowerCase().includes(query.trim().toLowerCase()))
    : withContent;

  const tab = (th: Thread) => (
    <div key={th.generation} ref={th.current ? currentRef : undefined} className={`thread-tab${th.current ? ' is-current' : ''}`}>
      {renaming === th.generation ? (
        <input
          className="thread-tab__input"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commitRename(th)}
          onKeyDown={(e) => { if (e.key === 'Enter') commitRename(th); if (e.key === 'Escape') setRenaming(null); }}
        />
      ) : (
        <button type="button" className="thread-tab__label" onClick={() => go(th)} title={th.title}>{th.title}</button>
      )}
      <button
        type="button"
        className="thread-tab__more"
        aria-label={t('Conversation actions')}
        aria-haspopup="menu"
        aria-expanded={menu?.gen === th.generation}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => { const at = anchorOf(e.currentTarget); setMenu((v) => (v?.gen === th.generation ? null : { gen: th.generation, at })); }}
      >
        <Icon name="more" size={11} opacity={0.6} />
      </button>
      <AnchoredMenu
        at={menu?.gen === th.generation ? menu.at : null}
        onClose={() => setMenu(null)}
        items={[
          { label: t('Rename'), onSelect: () => { setDraft(th.title); setRenaming(th.generation); } },
          { label: th.archived ? t('Restore') : t('Archive'), onSelect: () => patch(th.generation, { archived: !th.archived }) },
          { label: t('Delete'), danger: true, onSelect: () => patch(th.generation, { deleted: true }) },
        ]}
      />
    </div>
  );

  return (
    <div className="thread-strip">
      <div className="thread-tabs" ref={strip} onWheel={onWheel}>
        {tabs.map(tab)}
        <button type="button" className="thread-tab thread-tab--new" onClick={start} aria-label={t('New conversation')} title={t('New conversation')}>
          <Icon name="plus" size={12} opacity={0.7} />
        </button>
        {hidden > 0 && (
          <button type="button" className="thread-tab thread-tab--more" onClick={() => setList((v) => !v)} aria-expanded={list}>
            {t('More ({n})', { n: hidden })}
          </button>
        )}
        {archived.length > 0 && hidden === 0 && (
          <button type="button" className="thread-tab thread-tab--more" onClick={() => setList((v) => !v)} aria-expanded={list}>
            {t('Archived ({n})', { n: archived.length })}
          </button>
        )}
      </div>
      {error && <span className="thread-tabs__error">{error}</span>}
      {list && (
        <div className="thread-list" role="dialog" aria-label={t('All conversations')}>
          <div className="thread-list__head">
            <input className="text-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search the conversations')} aria-label={t('Search the conversations')} autoFocus />
            <button type="button" className="cfg-icon-btn" onClick={() => setList(false)} aria-label={t('Close')}>×</button>
          </div>
          <ul className="thread-list__items">
            {shown.length === 0 && <li className="thread-list__empty">{t('Nothing matches.')}</li>}
            {shown.map((th) => (
              <li key={th.generation}>
                <button type="button" className={`thread-list__item${th.current ? ' is-current' : ''}`} onClick={() => go(th)}>
                  <span className="thread-list__title">{th.title}</span>
                  <span className="thread-list__meta">{day(th.updatedAt)}{th.archived ? ` · ${t('archived')}` : ''}{th.current ? ` · ${t('open')}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
