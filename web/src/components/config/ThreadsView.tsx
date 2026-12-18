import { useEffect, useMemo, useState } from 'react';
import type { Bot } from '@shared/types';
import { NavButton } from '../NavButton';
import { BotAvatarFor } from '../../avatar/BotAvatar';
import { api, type ThreadsPage } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { locale, useT } from '../../i18n';
import { displayName, useStore } from '../../store';
import { activityPhrase, serverText } from '../../lib/phrases';
import type { ActivityKind, LiveState } from '@shared/types';
import { Glyph } from './glyphs';
import { Icon } from '../Icon';
import '../../styles/config.css';
import { SideIcon } from './SideIcon';

const clock = (t: number) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(t));
/** What a working Bot is doing right now, in words: its live line, else its activity. */
function stepOf(x: { botId: string; activityKind: string | null; detail: string | null; caption: string | null; since: number }, fallback: string): string {
  const cap = (x.caption ?? '').trim();
  if (cap) return cap;
  const kind = x.activityKind as ActivityKind | null;
  if (!kind) return fallback;
  const live: LiveState = { botId: x.botId, isRunning: true, activity: { kind, detail: x.detail ?? undefined, since: x.since }, awaiting: null, startedAt: x.since };
  return activityPhrase(live, [], 0);
}
/** The conversations: by section, with what each one owes and how long ago it spoke. */
function ThreadList({ page, onlyUnread, onOpen }: { page: ThreadsPage; onlyUnread: boolean; onOpen: (id: string) => void }) {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const list = page.threads.filter((th) => !onlyUnread || th.unread > 0);
  const groups: [string, typeof list][] = [
    [t('Personal'), list.filter((th) => th.mode !== 'teammate')],
    [t('Team'), list.filter((th) => th.mode === 'teammate')],
  ];
  const bot = (id: string): Bot | undefined => bots.find((b) => b.id === id);
  return (
    <>
      {groups.map(([label, items]) => items.length === 0 ? null : (
        <section key={label} className="th__group">
          <div className="th__group-head">
            <span>{label}</span>
            <Glyph name="folder" size={13} opacity={0.5} />
          </div>
          {items.map((th) => (
            <button key={th.botId} type="button" className={`th-item${th.running ? ' is-running' : ''}`} onClick={() => onOpen(th.botId)}>
              <span className="th-item__avatars">
                {th.members.length > 0
                  ? th.members.slice(0, 3).map((m) => { const b = bot(m.id); return b ? <BotAvatarFor key={m.id} bot={b} size={30} /> : null; })
                  : <BotAvatarFor bot={bot(th.botId) ?? ({ id: th.botId, name: th.name, avatarShape: th.avatarShape, avatarColor: th.avatarColor } as Bot)} size={34} />}
              </span>
              <span className="th-item__body">
                <span className="th-item__top">
                  <span className="th-item__name">{displayName(bot(th.botId) ?? ({ name: th.name, label: th.label } as Bot))}</span>
                  {th.label && <span className="th-item__chip">{th.label}</span>}
                  <span className="th-item__time">{th.lastActivityAt ? clock(th.lastActivityAt) : ''}</span>
                </span>
                <span className="th-item__preview">{th.running ? ([th.task, stepOf({ ...th, detail: th.activity, since: th.lastActivityAt }, t('Working…'))].filter(Boolean).join(' · ')) : th.awaiting ? t('Waiting for you') : serverText(th.preview)}</span>
              </span>
              {th.unread > 0 && <span className="th-item__unread">{th.unread}</span>}
            </button>
          ))}
        </section>
      ))}
      {list.length === 0 && <div className="cfg-empty cfg-empty--flat">{onlyUnread ? t('Nothing unread.') : t('No conversation yet.')}</div>}
    </>
  );
}

/** Full Threads view: the conversations on the left, the work and the composer on the right. */
export function ThreadsView() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const [page, setPage] = useState<ThreadsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [target, setTarget] = useState<string>('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState(false);

  const load = () => api.threadsPage().then(setPage).catch((e) => setError((e as Error).message));
  useEffect(() => {
    load();
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { if (!target && bots.length) setTarget(bots.find((b) => b.isPrimary)?.id ?? bots[0].id); }, [bots, target]);

  const agents = useMemo(() => bots.filter((b) => b.kind !== 'room'), [bots]);
  const unread = page?.threads.reduce((n, th) => n + (th.unread > 0 ? 1 : 0), 0) ?? 0;
  const targetBot = bots.find((b) => b.id === target);

  const open = (id: string) => {
    useStore.getState().selectBot(id);
    useConfigUI.getState().setView('chat');
  };
  const send = async () => {
    const msg = text.trim();
    if (!msg || !target) return;
    setSending(true);
    try { await api.send(target, msg); setText(''); open(target); } catch (e) { setError((e as Error).message); } finally { setSending(false); }
  };

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Threads')}</div>
      </header>
      <div className="tasks-view__scroll">
        <div className="th">
          <aside className="th__side">
            <div className="th__tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'is-active' : ''} onClick={() => setTab('all')}>{t('All')}</button>
              <button type="button" role="tab" aria-selected={tab === 'unread'} className={tab === 'unread' ? 'is-active' : ''} onClick={() => setTab('unread')}>
                {t('Unread')}{unread > 0 && <span className="th__tab-count">{unread}</span>}
              </button>
            </div>
            {page ? <ThreadList page={page} onlyUnread={tab === 'unread'} onOpen={open} /> : <div className="cfg-empty cfg-empty--flat">{t('Loading…')}</div>}
          </aside>

          <section className="th__main">
            <h2 className="th__headline">{t('Hand the work over. Come back to an answer.')}</h2>
            <p className="th__sub">{t('Your agents work in parallel threads. Every answer waits for you here.')}</p>
            {error && <div className="card__error">{error}</div>}

            <div className="th-composer">
              <div className="th-composer__who">
                <button type="button" className="th-composer__pick" onClick={() => setPicker((v) => !v)} aria-expanded={picker} aria-label={t('Which Bot')}>
                  {targetBot && <BotAvatarFor bot={targetBot} size={22} />}
                  <span>{targetBot ? displayName(targetBot) : t('Choose a Bot')}</span>
                  <Icon name="chev_down" size={10} opacity={0.6} />
                </button>
                {picker && (
                  <div className="th-composer__list" role="menu">
                    {agents.map((b) => (
                      <button key={b.id} type="button" role="menuitem" onClick={() => { setTarget(b.id); setPicker(false); }}>
                        <BotAvatarFor bot={b} size={20} /><span>{displayName(b)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <input
                className="th-composer__input"
                value={text}
                placeholder={t('What needs doing?')}
                aria-label={t('What needs doing?')}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
              />
              <button type="button" className="th-composer__send" onClick={() => void send()} disabled={sending || !text.trim()} aria-label={t('Send')} title={t('Send')}>
                <Icon name="send" size={14} />
              </button>
            </div>

            {/* What the Bots are on: one row per piece of work, with what is being done right now and who is on it. */}
            <div className="th__col">
              <div className="th__col-head">{t('To handle')}<span>{page?.toHandle.length ?? 0}</span></div>
              {(page?.toHandle ?? []).length === 0 ? (
                <div className="cfg-empty cfg-empty--flat">{t('Nothing is waiting for you.')}</div>
              ) : page!.toHandle.map((x) => (
                <button key={x.id} type="button" className="th-task" onClick={() => open(x.botId)}>
                  <span className="th-task__mark is-needs" aria-hidden><span className="th-task__ring" /></span>
                  <span className="th-task__title">{x.title}</span>
                  <span className="th-task__action is-needs">{x.note || (x.kind === 'card' ? t('Waiting for you') : t('Answered'))}</span>
                  {bots.find((b) => b.id === x.botId) && <BotAvatarFor bot={bots.find((b) => b.id === x.botId)!} size={18} />}
                </button>
              ))}
            </div>

            <div className="th__col">
              <div className="th__col-head">{t('In progress')}<span>{page?.inProgress.length ?? 0}</span></div>
              {(page?.inProgress ?? []).length === 0 ? (
                <div className="cfg-empty cfg-empty--flat">{t('No agent is working.')}</div>
              ) : page!.inProgress.map((x) => (
                <button key={x.botId} type="button" className="th-task" onClick={() => open(x.botId)}>
                  <span className="th-task__mark is-working" aria-hidden><span className="th-task__ring" /></span>
                  <span className="th-work">
                    <span className="th-work__title">{x.title || x.botName}</span>
                    <span className="th-work__step">{x.note || stepOf(x, t('Working…'))}</span>
                  </span>
                  {bots.find((b) => b.id === x.botId) && <BotAvatarFor bot={bots.find((b) => b.id === x.botId)!} size={18} />}
                </button>
              ))}
            </div>

            {(page?.done ?? []).length > 0 && (
              <div className="th__col">
                <div className="th__col-head">{t('Done')}<span>{page!.done.length}</span></div>
                {page!.done.map((x) => (
                  <button key={x.id} type="button" className="th-task" onClick={() => open(x.botId)}>
                    <span className="th-task__mark is-done" aria-hidden><Glyph name="check_circle" size={16} /></span>
                    <span className="th-task__title">{x.title}</span>
                    <span className="th-task__action is-done">{x.note || t('Done')}</span>
                    {bots.find((b) => b.id === x.botId) && <BotAvatarFor bot={bots.find((b) => b.id === x.botId)!} size={18} />}
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}

/** Sidebar entry for the Threads view. */
export function ThreadsIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'threads' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'threads' ? 'chat' : 'threads')} title={t('Threads')} aria-pressed={view === 'threads'}>
      <span className="sidebar-island__icon"><SideIcon name="threads" /></span>
      <span className="sidebar-island__label">{t('Threads')}</span>
    </button>
  );
}
