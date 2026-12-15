import { useEffect, useMemo, useRef, useState } from 'react';
import { BotAvatarFor } from '../avatar/BotAvatar';
import { api } from '../lib/api';
import { configApi } from '../lib/configApi';
import { botVars } from '../lib/colors';
import { displayName, sortedRows, useSelectedBot, useStore } from '../store';
import { useConfigUI, useVersion } from '../configStore';
import { useT } from '../i18n';
import { Glyph } from './config/glyphs';
import { shortcut } from '../lib/keys';
import { Composer } from './Composer';
import { AttentionBar } from './AttentionBar';
import { Icon } from './Icon';
import { AnchoredMenu, anchorOf, type Anchor } from './AnchoredMenu';
import { NavButton } from './NavButton';
import { Transcript } from './Transcript';
import type { Row, Task } from '@shared/types';
import { VoiceCallBar } from './VoiceCallBar';
import { ObserverLine } from './ObserverLine';

/**
 * What the Bots are doing, shown in the thread: the tasks they are on, grouped by where each one
 * stands, with what they are doing right now and which Bot is on it.
 */
function ThreadTasks() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const version = useVersion('tasks');
  const [tasks, setTasks] = useState<Task[] | null>(null);
  useEffect(() => {
    let alive = true;
    configApi.tasks().then((r) => { if (alive) setTasks(r.tasks); }).catch(() => { if (alive) setTasks([]); });
    return () => { alive = false; };
  }, [version]);
  const byId = new Map(bots.map((b) => [b.id, b]));
  // Only what a Bot that still exists is working on: a finished task, or one left by a Bot that is gone,
  // has no place in the conversation.
  const open = (tasks ?? []).filter((x) => x.state !== 'done' && byId.has(x.botId));
  const [folded, setFolded] = useState(false);
  if (!open.length) return null;
  const groups: [Task['state'], string][] = [['needs_input', t('To handle')], ['working', t('In progress')]];
  const count = open.length;
  return (
    <section className={`thread-tasks${folded ? ' is-folded' : ''}`} aria-label={t('What your Bots are doing')}>
      <button type="button" className="thread-tasks__fold" onClick={() => setFolded((v) => !v)} aria-expanded={!folded} title={folded ? t('Show') : t('Hide')}>
        <span className="thread-tasks__fold-label">{t('What your Bots are doing')}</span>
        <span className="thread-tasks__fold-count">{count}</span>
        <span className="thread-tasks__fold-chev">{folded ? '▸' : '▾'}</span>
      </button>
      {groups.map(([state, label]) => {
        const list = open.filter((x) => x.state === state).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
        if (!list.length) return null;
        return (
          <div key={state} className="thread-tasks__group">
            <div className="thread-tasks__label">{label}<span>{list.length}</span></div>
            {list.map((x) => {
              const bot = byId.get(x.botId);
              return (
                <button key={x.id} type="button" className={`thread-task is-${x.state}`} onClick={() => { if (bot) useStore.getState().selectBot(bot.id); }} disabled={!bot}>
                  <span className={`thread-task__check is-${x.state}`} aria-hidden>{x.state === 'done' ? <Glyph name="check_circle" size={16} /> : <span className="thread-task__ring" />}</span>
                  <span className="thread-task__title">{x.title}</span>
                  <span className={`thread-task__note is-${x.state}`}>{x.note || (x.state === 'needs_input' ? t('Waiting on you') : x.state === 'working' ? t('Working on it') : t('Done'))}</span>
                  {bot && <BotAvatarFor bot={bot} size={16} />}
                </button>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

export function ChatView() {
  const t = useT();
  const bot = useSelectedBot();
  const transcript = useStore((s) => (bot ? s.transcripts[bot.id] : undefined));
  const live = useStore((s) => (bot ? s.live[bot.id] : undefined));
  const detailsOpen = useStore((s) => s.detailsOpen);
  const observerOn = useStore((s) => (bot ? s.observerOn[bot.id] ?? false : false));
  const persistent = !!bot?.persistent;
  // On a phone the header has no room for the actions that are only words: they move into the Bot's menu.
  const [narrow, setNarrow] = useState(() => (typeof matchMedia !== 'undefined' ? matchMedia('(max-width: 639.98px)').matches : false));
  useEffect(() => {
    const mq = matchMedia('(max-width: 639.98px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  // A Bot that was working a moment ago may still be busy on its machine: the way to stop everything stays for a while.
  const running = !!live?.isRunning;
  const [linger, setLinger] = useState(false);
  useEffect(() => {
    if (running) { setLinger(true); return; }
    const timer = setTimeout(() => setLinger(false), 120_000);
    return () => clearTimeout(timer);
  }, [running]);
  const set = useStore((s) => s.set);
  const [menuAt, setMenuAt] = useState<Anchor | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [reply, setReply] = useState<Row | null>(null);
  const rows = useMemo(() => sortedRows(transcript), [transcript]);

  if (!bot) {
    return (
      <main className="chat chat--empty">
        <header className="chat__header"><NavButton /></header>
        <div className="empty-chat"><div className="empty-chat__sub">{t('No Bot selected.')}</div></div>
      </main>
    );
  }

  const flash = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 2000); };

  return (
    <main className="chat" style={botVars(bot.avatarColor)}>
      <Transcript
        bot={bot}
        rows={rows}
        live={live}
        loaded={!!transcript?.loaded}
        onReply={(row) => setReply(row)}
        focusSeq={null}
        searching={searching}
        onCloseSearch={() => setSearching(false)}
      />
      <VoiceCallBar />
      <AttentionBar bot={bot} />
      <ThreadTasks />
      <ObserverLine botId={bot.id} />
      <Composer bot={bot} running={!!live?.isRunning} reply={reply} onCancelReply={() => setReply(null)} />
      <header className="chat__header">
        <NavButton />
        <span className="chat__pill-anchor">
          <button ref={pillRef} type="button" className="chat__pill" onClick={() => setMenuAt(menuAt ? null : pillRef.current ? anchorOf(pillRef.current) : null)} aria-haspopup="menu" aria-expanded={!!menuAt}>
            <BotAvatarFor bot={bot} size={24} />
            <span className="chat__pill-name">{displayName(bot)}</span>
          </button>
        </span>
        {/* Drawn on the page itself: inside the header it would pass under the sidebar on a medium screen. */}
        <AnchoredMenu
          at={menuAt}
          onClose={() => setMenuAt(null)}
          items={[
            { label: detailsOpen ? t('Hide details') : t('Show details'), hint: shortcut(',', { shift: true }), onSelect: () => set({ detailsOpen: !detailsOpen }) },
            { label: t('Open computer'), onSelect: () => set({ viewerOpen: true, viewerMode: 'watch', viewerHint: null }) },
            { label: t('New conversation'), onSelect: () => api.fresh(bot.id).then(() => flash(t('Started a new conversation'))).catch((e) => flash(e.message)) },
            { label: t('Bot settings'), onSelect: () => useConfigUI.getState().openBotSettings(bot.id) },
            ...(narrow && !bot.shared ? [
              { label: observerOn ? t('Observer') : t('Observer'), onSelect: () => { configApi.setObserver(bot.id, { enabled: !observerOn }).then((c) => useStore.setState((s) => ({ observerOn: { ...s.observerOn, [bot.id]: c.enabled } }))).catch(() => {}); } },
              { label: t('Share'), onSelect: () => useConfigUI.getState().openShare(bot.id) },
              ...(running || linger ? [{ label: t('Stop everything'), danger: true, onSelect: () => { api.stopEverything(bot.id).catch(() => {}); } }] : []),
            ] : []),
          ]}
        />
        <div className="chat__header-right">
          <button type="button" className="icon-btn icon-btn--bordered" onClick={() => setSearching((v) => !v)} aria-label={t('Search this conversation')} aria-pressed={searching} title={t('Search this conversation')}>
            <Icon name="search" opacity={0.66} />
          </button>
          {!bot.shared && (
            <button
              type="button"
              className={`icon-btn icon-btn--bordered${persistent ? ' is-on' : ''}`}
              aria-pressed={persistent}
              aria-label={t('Persistent mode')}
              title={persistent
                ? t('Persistent mode is on: the Bot keeps working until it judges the work finished.')
                : t('Persistent mode is off: turn it on and the Bot keeps working until it judges the work finished.')}
              onClick={() => {
                configApi.updateBot(bot.id, { persistent: !persistent })
                  .then(({ bot: next }) => useStore.setState((s) => ({ bots: s.bots.map((b) => (b.id === next.id ? next : b)) })))
                  .catch(() => {});
              }}
            >
              <Icon name="persistent" opacity={persistent ? 1 : 0.66} />
            </button>
          )}
          {!bot.shared && (running || linger) && (
            <button type="button" className="icon-btn icon-btn--bordered" onClick={() => { api.stopEverything(bot.id).catch(() => {}); }} aria-label={t('Stop everything')} title={t('Stop everything: the Bot stops, and its engine is shut down so nothing keeps running')}>
              <Icon name="stop" size={13} />
            </button>
          )}
          {!detailsOpen && (
            <button type="button" className="icon-btn icon-btn--bordered" onClick={() => set({ detailsOpen: true })} aria-label={t('Show details')} title={t('Show details')}>
              <Icon name="sidebar" opacity={0.66} style={{ transform: 'scaleX(-1)' }} />
            </button>
          )}
          {/* Sharing is the owner's: a guest has nothing to share. */}
          {!bot.shared && (
            <button
              type="button"
              className={`share-btn${observerOn ? ' is-on' : ''}`}
              aria-pressed={observerOn}
              aria-label={t('Observer')}
              title={t('Observer')}
              onClick={() => {
                configApi.setObserver(bot.id, { enabled: !observerOn })
                  .then((c) => useStore.setState((s) => ({ observerOn: { ...s.observerOn, [bot.id]: c.enabled } })))
                  .catch(() => {});
              }}
            >
              <Icon name="eye" size={14} opacity={0.8} />
              <span className="share-btn__label">{t('Observer')}</span>
            </button>
          )}
          {!bot.shared && (
            <button type="button" className="share-btn" onClick={() => useConfigUI.getState().openShare(bot.id)} aria-label={t('Share')} title={t('Share')}>
              <Icon name="share" size={14} opacity={0.8} />
              <span className="share-btn__label">{t('Share')}</span>
            </button>
          )}
        </div>
      </header>
      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}
