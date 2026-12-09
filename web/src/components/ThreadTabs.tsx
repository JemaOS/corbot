import { useEffect, useRef, useState } from 'react';
import type { Bot } from '@shared/types';
import { api, type Thread } from '../lib/api';
import { useStore } from '../store';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { Menu } from './Menu';

const titleOf = (th: Thread, fallback: string) => th.title || fallback;
const NONE: Thread[] = [];

/** The conversations of a Bot: the open ones as tabs, the archived ones in a menu. */
export function ThreadTabs({ bot }: { bot: Bot }) {
  const t = useT();
  const threads = useStore((s) => s.threads[bot.id]) ?? NONE;
  const openThread = useStore((s) => s.openThread);
  const startThread = useStore((s) => s.startThread);
  const loadThreads = useStore((s) => s.loadThreads);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const currentRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setError(null); }, [bot.id]);
  // The conversation in use is the one to see first when the strip overflows.
  useEffect(() => { currentRef.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [bot.id, threads.length]);
  const open = threads.filter((th) => !th.archived && !th.deleted).slice(0, 6);
  const archived = threads.filter((th) => th.archived && !th.deleted);
  const current = threads.find((th) => th.current);

  const go = async (th: Thread) => {
    setError(null);
    if (th.current) return;
    try { await openThread(bot.id, th.generation); } catch (e) { setError((e as Error).message === 'busy' ? t('This Bot is working. Stop it or wait, then open the conversation.') : (e as Error).message); }
  };
  const start = async () => { setError(null); try { await startThread(bot.id); } catch (e) { setError((e as Error).message === 'busy' ? t('This Bot is working. Stop it or wait, then start a conversation.') : (e as Error).message); } };
  const patch = async (gen: number, p: { title?: string; archived?: boolean; deleted?: boolean }) => {
    setError(null);
    try { await api.patchThread(bot.id, gen, p); await loadThreads(bot.id); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="thread-tabs">
      {open.map((th) => (
        <div key={th.generation} ref={th.current ? currentRef : undefined} className={`thread-tab${th.current ? ' is-current' : ''}`}>
          {renaming === th.generation ? (
            <input
              className="thread-tab__input"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => { setRenaming(null); if (draft.trim() && draft.trim() !== th.title) patch(th.generation, { title: draft.trim() }); }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); }}
            />
          ) : (
            <button type="button" className="thread-tab__label" onClick={() => go(th)} title={titleOf(th, t('New conversation'))}>
              {titleOf(th, t('New conversation'))}
            </button>
          )}
          <button type="button" className="thread-tab__more" aria-label={t('Conversation actions')} onClick={() => setMenu(true)}>
            <Icon name="more" size={11} opacity={0.6} />
          </button>
          {menu && current?.generation === th.generation && (
            <Menu
              onClose={() => setMenu(false)}
              items={[
                { label: t('Rename'), onSelect: () => { setDraft(th.title); setRenaming(th.generation); } },
                { label: t('Archive'), onSelect: () => patch(th.generation, { archived: true }) },
                { label: t('Delete'), danger: true, onSelect: () => patch(th.generation, { deleted: true }) },
              ]}
            />
          )}
        </div>
      ))}
      <button type="button" className="thread-tab thread-tab--new" onClick={start} aria-label={t('New conversation')} title={t('New conversation')}>
        <Icon name="plus" size={12} opacity={0.7} />
      </button>
      {archived.length > 0 && (
        <div className="thread-tab thread-tab--archived">
          <button type="button" className="thread-tab__label" onClick={() => setMenu(true)} aria-haspopup="menu" aria-expanded={menu}>
            {t('Archived ({n})', { n: archived.length })}
          </button>
          {menu && (
            <Menu
              onClose={() => setMenu(false)}
              items={archived.map((th) => ({ label: titleOf(th, t('New conversation')), onSelect: () => go(th) }))}
            />
          )}
        </div>
      )}
      {error && <span className="thread-tabs__error">{error}</span>}
    </div>
  );
}
