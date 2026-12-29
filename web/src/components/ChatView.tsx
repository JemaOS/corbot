import { useEffect, useMemo, useRef, useState } from 'react';
import { BotAvatarFor } from '../avatar/BotAvatar';
import { api } from '../lib/api';
import { configApi } from '../lib/configApi';
import { botVars } from '../lib/colors';
import { displayName, sortedRows, useSelectedBot, useStore } from '../store';
import { useConfigUI } from '../configStore';
import { useT } from '../i18n';
import { shortcut } from '../lib/keys';
import { Composer } from './Composer';
import { AttentionBar } from './AttentionBar';
import { Icon } from './Icon';
import { AnchoredMenu, anchorOf, type Anchor } from './AnchoredMenu';
import { NavButton } from './NavButton';
import { Transcript } from './Transcript';
import type { Row } from '@shared/types';
import { VoiceCallBar } from './VoiceCallBar';
import { ObserverLine } from './ObserverLine';
import { TokenUsage } from './TokenUsage';

/**
 * What the Bots are doing, shown in the thread: the tasks they are on, grouped by where each one
 * stands, with what they are doing right now and which Bot is on it.
 */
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
  // The pilot (freefall): only offered when freefall is installed on the computer.
  const [pilot, setPilot] = useState<'off' | 'live'>('off');
  const [pilotLive, setPilotLive] = useState(false);
  const [pilotAvail, setPilotAvail] = useState(false);
  const [pilotMenu, setPilotMenu] = useState<Anchor | null>(null);
  const pilotRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!bot) return;
    api.pilot(bot.id).then((r) => { setPilotAvail(r.available); setPilot(r.mode); setPilotLive(!!r.live); }).catch(() => {});
  }, [bot?.id]);
  useEffect(() => {
    if (bot?.pilot === 'live' || bot?.pilot === 'off') { setPilot(bot.pilot); setPilotLive(!!bot.pilotLive); }
  }, [bot?.id, bot?.pilot, bot?.pilotLive]);
  const switchPilot = (mode: 'off' | 'live', live = pilotLive) => {
    setPilotMenu(null);
    if (!bot) return;
    api.setPilot(bot.id, mode, mode === 'live' ? live : false).then((r) => { setPilot(r.mode); setPilotLive(!!r.live); }).catch(() => {});
  };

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
        hasMore={!!transcript?.hasMore}
        loadingOlder={!!transcript?.loadingOlder}
        onLoadOlder={() => void useStore.getState().loadOlderRows(bot.id)}
        onReply={(row) => setReply(row)}
        focusSeq={null}
        searching={searching}
        onCloseSearch={() => setSearching(false)}
      />
      <VoiceCallBar />
      <AttentionBar bot={bot} />
      <ObserverLine botId={bot.id} />
      <Composer bot={bot} running={!!live?.isRunning} reply={reply} onCancelReply={() => setReply(null)} />
      <header className="chat__header">
        <NavButton />
        <span className="chat__pill-anchor">
          <button ref={pillRef} type="button" className="chat__pill" onClick={() => setMenuAt(menuAt ? null : pillRef.current ? anchorOf(pillRef.current) : null)} aria-haspopup="menu" aria-expanded={!!menuAt}>
            <BotAvatarFor bot={bot} size={24} />
            <span className="chat__pill-name">{displayName(bot)}</span>
          </button>
          <TokenUsage botId={bot.id} generation={transcript?.generation} running={running} />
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
              ...(pilotAvail ? (pilot === 'off'
                ? [{ label: t('Activate the pilot'), onSelect: () => switchPilot('live', false) }, { label: t('Live pilot — realtime'), onSelect: () => switchPilot('live', true) }]
                : [{ label: t('Turn off the pilot'), onSelect: () => switchPilot('off') }]) : []),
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
          {!bot.shared && pilotAvail && (
            <>
              <button
                ref={pilotRef}
                type="button"
                className={`share-btn pilot-btn${pilot !== 'off' ? ' is-on' : ''}`}
                aria-pressed={pilot !== 'off'}
                aria-haspopup={pilot === 'off' ? 'menu' : undefined}
                aria-expanded={pilot === 'off' ? !!pilotMenu : undefined}
                aria-label={pilot !== 'off' ? t('Turn off the pilot') : t('Activate the pilot')}
                title={pilot !== 'off'
                  ? t('Pilot is on: the Bot drives its own screen — it clicks, types and browses for you. Click to turn it off.')
                  : t('Pilot: the Bot drives its own screen — it clicks, types and browses for you. Off — click to activate it.')}
                onClick={() => {
                  if (pilot === 'off') setPilotMenu(pilotMenu ? null : pilotRef.current ? anchorOf(pilotRef.current) : null);
                  else switchPilot('off');
                }}
              >
                <Icon name="pointer" size={14} opacity={0.9} />
                <span className="share-btn__label">{pilot !== 'off' ? t('Turn off') : t('Activate')}</span>
              </button>
              {pilot === 'off' && (
                <AnchoredMenu at={pilotMenu} onClose={() => setPilotMenu(null)} items={[
                  { label: t('Pilot — turn by turn'), onSelect: () => switchPilot('live', false) },
                  { label: t('Live pilot — realtime'), onSelect: () => switchPilot('live', true) },
                ]} />
              )}
            </>
          )}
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
