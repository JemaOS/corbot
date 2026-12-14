import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { BotAvatar } from '../../avatar/BotAvatar';
import { Icon } from '../Icon';
import { createTourData, type TourBot, type TourData } from './mock';

/**
 * The guided tour: the real application, drawn with made-up data.
 *
 * It is a mockup, not a video: the left column, the conversation, the Bot's screen and its settings
 * are laid out exactly like the app, and every button does something here. Nothing is fetched and
 * nothing is saved: a reload starts the tour again from the beginning.
 *
 * A bubble at the bottom says what to look at next, and the observer, when it is switched on, says in
 * one sentence what the Bot is doing, with sentences written in advance.
 */

type View = 'chat' | 'marketplace' | 'library' | 'tasks' | 'planning' | 'mail';

interface Step {
  id: string;
  text: string;
  /** What the person has to click for the step to move on by itself, when there is something to click. */
  target?: string;
  friction?: string;
  /** What the observer says when this step is reached. */
  say?: string;
}

const ISLANDS: { id: View; label: string; icon: 'check' | 'apps' | 'file' | 'clock' | 'chat_filled' | 'paperclip' }[] = [
  { id: 'tasks', label: 'Tasks', icon: 'check' },
  { id: 'marketplace', label: 'Marketplace', icon: 'apps' },
  { id: 'library', label: 'Library', icon: 'file' },
  { id: 'planning', label: 'Planning', icon: 'clock' },
  { id: 'mail', label: 'Mail', icon: 'paperclip' },
];

export function GuidedTour() {
  const t = useT();
  const [data, setData] = useState<TourData>(() => createTourData());
  const [botId, setBotId] = useState('camille');
  const [view, setView] = useState<View>('chat');
  const [tab, setTab] = useState<'activity' | 'tasks' | 'library'>('activity');
  const [observerOn, setObserverOn] = useState(false);
  const [observerOpen, setObserverOpen] = useState(false);
  const [persistent, setPersistent] = useState(false);
  const [lines, setLines] = useState<{ text: string; at: number }[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [email, setEmail] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const bot = data.bots.find((b) => b.id === botId) ?? data.bots[0];
  const messages = data.messages[bot.id] ?? [];

  const steps: Step[] = useMemo(() => [
    { id: 'welcome', text: t('This is Corbot, as it really is. Everything here is made up: no real data, no call to any service. Click a Bot on the left to open its conversation.'), target: 'bot', say: t('The agent is waiting for a task') },
    { id: 'bot', text: t('Each Bot has its own computer, its tasks and its Library. Click “Open” to watch its screen.'), target: 'open', say: t('The agent is showing its screen') },
    { id: 'screen', text: t('This is the Bot’s screen, live. It is where you watch it work.'), target: 'close-screen', say: t('The agent is working in its browser') },
    { id: 'newbot', text: t('Creating a Bot takes one click: click “+” at the top of the left column.'), target: 'plus', say: t('The agent is being created') },
    { id: 'marketplace', text: t('The Marketplace holds ready-made agents, and whole teams in one click. Click “Marketplace”.'), target: 'marketplace', say: t('The agent is reading the catalogue') },
    { id: 'apps', text: t('Apps connect to your own accounts. Click Gmail in “Suggested” to see how it works.'), target: 'gmail', friction: t('In the real app you connect your Gmail first: Settings, then Apps. It takes about thirty seconds.'), say: t('The agent is connecting Gmail') },
    { id: 'library', text: t('Everything your Bots produce is kept in the Library. Click “Library” on the left.'), target: 'library', say: t('The agent is saving a file') },
    { id: 'observer', text: t('The observer says in one sentence what your Bot is doing. Click “Observer”.'), target: 'observer', friction: t('In the real app it writes these sentences live, while your Bot works.'), say: t('The agent is sorting the inbox') },
    { id: 'persistent', text: t('Persistent mode (∞) keeps the Bot working until it judges the work finished.'), target: 'persistent' },
    { id: 'signup', text: t('That is the tour. Create your own space to see it with your own data.') },
  ], [t]);

  const step = steps[stepIndex];

  const say = (text?: string) => {
    if (!text) return;
    setLines((l) => [...l, { text, at: Date.now() }]);
  };

  useEffect(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    const s = steps[stepIndex];
    if (!s?.say) return;
    timers.current.push(setTimeout(() => say(s.say), 600));
    return () => timers.current.forEach(clearTimeout);
  }, [stepIndex, steps]);

  /** A click on what the step asks for moves the tour on by itself. */
  const hit = (target: string) => {
    if (steps[stepIndex]?.target === target && stepIndex < steps.length - 1) setStepIndex((i) => i + 1);
  };
  const go = (next: number) => setStepIndex(Math.max(0, Math.min(steps.length - 1, next)));

  const pickBot = (b: TourBot) => { setBotId(b.id); setView('chat'); hit('bot'); };
  const openIsland = (v: View) => { setView(v); hit(v); };
  const connectApp = (slug: string) => {
    setData((d) => ({ ...d, apps: d.apps.map((a) => (a.slug === slug ? { ...a, connected: true } : a)) }));
    hit('gmail');
    setNote(t('Gmail is connected. In the real app, this is where you sign in to Google.'));
  };
  const createBot = () => {
    const name = newName.trim() || 'Nouveau Bot';
    const id = `bot-${data.bots.length + 1}`;
    setData((d) => ({
      ...d,
      bots: [...d.bots, { id, name, label: t('New Bot'), color: 'purple', shape: 'disc', last: t('Just created'), model: t('a model you choose') }],
      messages: { ...d.messages, [id]: [{ from: 'agent', text: t('Hello. What should I take care of?'), time: 'now' }] },
    }));
    setCreating(false);
    setNewName('');
    setBotId(id);
    setView('chat');
    hit('plus');
  };

  const lastLine = lines[lines.length - 1];

  return (
    <div className="tour">
      <div className="tour__banner">
        <a className="tour__back" href="/">{t('I already have an account')}</a>
        {t('Guided tour — Fictional data')}
      </div>

      <div className="app has-details">
      <aside className="sidebar">
        <div className="sidebar__titlebar">
          <div className="sidebar__controls">
            <button type="button" className="icon-btn icon-btn--plain" aria-label={t('Toggle sidebar')}><Icon name="sidebar" /></button>
            <button type="button" className="icon-btn" aria-label={t('Search')}><Icon name="search" /></button>
            <button type="button" className="icon-btn" onClick={() => { setCreating(true); hit('plus'); }} aria-label={t('New Bot')} title={t('New Bot')}><Icon name="plus" /></button>
          </div>
        </div>
        <div className="sidebar__scroll">
          <button type="button" className="client-card">
            <span className="client-card__kind">{t('Client')}</span>
            <span className="client-card__names">
              <span className="client-card__project">Démo</span>
              <span className="client-card__client">{t('You')}</span>
            </span>
          </button>
          <div className="bot-list">
            <div className="bot-group">
              <div className="bot-group__label">{t('Bots')}</div>
              {data.bots.map((b) => (
                <div key={b.id} className={`bot-row${b.id === bot.id ? ' is-selected' : ''}`}>
                  <button type="button" className="bot-row__main" onClick={() => pickBot(b)}>
                    <span className="bot-row__avatar"><BotAvatar shape={b.shape} color={b.color} size={28} /></span>
                    <span className="bot-row__text">
                      <span className="bot-row__name">{b.name}</span>
                      <span className="bot-row__preview">{b.last}</span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="sidebar__islands">
            {ISLANDS.map((i) => (
              <button key={i.id} type="button" className={`sidebar-island${view === i.id ? ' is-selected' : ''}`} onClick={() => openIsland(i.id)}>
                <span className="sidebar-island__icon"><Icon name={i.icon} /></span>
                <span className="sidebar-island__label">{t(i.label)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="sidebar__footer">
          <div className="account">
            <button type="button" className="account__btn">
              <span className="account__initials">V</span>
              <span className="account__name">{t('You')}</span>
            </button>
          </div>
        </div>
      </aside>

      <main className="chat" style={{ ['--bot-color' as string]: 'var(--color-text-primary)' }}>
        <header className="chat__header">
          <span className="chat__pill-anchor">
            <button type="button" className="chat__pill" onClick={() => setView('chat')}>
              <BotAvatar shape={bot.shape} color={bot.color} size={24} />
              <span className="chat__pill-name">{bot.name}</span>
            </button>
          </span>
          <div className="chat__header-right">
            <button type="button" className="icon-btn icon-btn--bordered" aria-label={t('Search this conversation')}><Icon name="search" opacity={0.66} /></button>
            <button
              type="button"
              className={`icon-btn icon-btn--bordered${persistent ? ' is-on' : ''}`}
              aria-pressed={persistent}
              aria-label={t('Persistent mode')}
              title={persistent ? t('Persistent mode is on: the Bot keeps working until it judges the work finished.') : t('Persistent mode is off: turn it on and the Bot keeps working until it judges the work finished.')}
              onClick={() => { setPersistent((v) => !v); hit('persistent'); }}
            >
              <Icon name="persistent" opacity={persistent ? 1 : 0.66} />
            </button>
            <button type="button" className={`share-btn${observerOn ? ' is-on' : ''}`} aria-pressed={observerOn} onClick={() => { setObserverOn((v) => !v); setObserverOpen(true); hit('observer'); }}>{t('Observer')}</button>
            <button type="button" className="share-btn">{t('Share')}</button>
          </div>
        </header>

        {view === 'chat' && (
          <div className="transcript-wrap">
            <div className="transcript">
              <div className="transcript__col">
                <div className="divider">{t('Today')}</div>
                {messages.map((m, i) => (
                  <div key={i} className={`group ${m.from === 'user' ? 'is-right' : 'is-left'}`}>
                    <div>
                      <div className={`bubble-wrap ${m.from === 'user' ? 'is-right' : 'is-left'}`}>
                        <div className={`bubble ${m.from === 'user' ? 'is-user' : 'is-agent'}`}>{m.text}</div>
                        <span className="bubble__time">{m.time}</span>
                      </div>
                    </div>
                  </div>
                ))}
                {note && <div className="notice is-info">{note}</div>}
              </div>
            </div>
          </div>
        )}

        {view === 'marketplace' && (
          <div className="transcript-wrap">
            <div className="transcript">
              <div className="transcript__col tour__grid">
                <div className="section-label">{t('Marketplace')}</div>
                {data.agents.map((a) => (
                  <div key={a.id} className="panel-card">
                    <div className="panel-row">
                      <div className="panel-row__text">
                        <div className="panel-row__title">{a.name}</div>
                        <div className="panel-row__meta">{a.category} · {a.label}</div>
                      </div>
                      <button type="button" className="btn btn--sm btn--secondary" onClick={() => setNote(t('{name} was added. In the real app it becomes a Bot of your own.', { name: a.name }))}>{t('Add')}</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {view === 'library' && (
          <div className="transcript-wrap">
            <div className="transcript">
              <div className="transcript__col">
                <div className="section-label">{t('Library')}</div>
                <div className="panel-card">
                  {data.files.map((f) => (
                    <div key={f.id} className="panel-row">
                      <div className="panel-row__text">
                        <div className="panel-row__title">{f.name}</div>
                        <div className="panel-row__meta">{f.size}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {(view === 'tasks' || view === 'planning' || view === 'mail') && (
          <div className="transcript-wrap">
            <div className="transcript">
              <div className="transcript__col">
                <div className="section-label">{t(ISLANDS.find((i) => i.id === view)?.label ?? 'Tasks')}</div>
                <div className="panel-card">
                  {view === 'tasks' && ['Trier la boîte de réception', 'Répondre aux messages urgents', 'Préparer les factures du mois'].map((x) => (
                    <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{x}</div></div></div>
                  ))}
                  {view === 'planning' && data.routines.map((r) => (
                    <div key={r.id} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{r.name}</div><div className="panel-row__meta">{r.when}</div></div></div>
                  ))}
                  {view === 'mail' && ['Camille Roux — Devis pour le site', 'Marc Lefèvre — Réunion de lancement', 'Newsletter — Les nouvelles du mois'].map((x) => (
                    <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{x}</div></div></div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {observerOn && (
          <div className="observer">
            {observerOpen && (
              <div className="observer__card" role="dialog" aria-label={t('Observer')}>
                <div className="observer__head">
                  <span className="observer__title">{t('Observer')}</span>
                  <button type="button" className="modal__close" onClick={() => setObserverOpen(false)} aria-label={t('Close')}><Icon name="close" size={13} opacity={0.68} /></button>
                </div>
                <div className="observer__list">
                  {!lines.length ? <div className="observer__empty">{t('Nothing to report yet.')}</div> : lines.map((l, i) => (
                    <div key={`${l.at}-${i}`} className="observer__line">
                      {l.text}
                      <span className="observer__time">{new Date(l.at).toLocaleTimeString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <button type="button" className="observer__bar" onClick={() => setObserverOpen((v) => !v)} aria-expanded={observerOpen}>
              <Icon name="eye" size={13} opacity={0.75} />
              <span className="observer__bar-text">{lastLine ? lastLine.text : t('Nothing to report yet.')}</span>
            </button>
          </div>
        )}

        <div className="composer">
          <div className="composer__left">
            <span className="composer__plus-anchor"><button type="button" className="composer__btn" aria-label={t('Add')}><Icon name="plus" /></button></span>
            <textarea className="composer__input" placeholder={t('Write to {name}', { name: bot.name })} rows={1} readOnly />
          </div>
          <div className="composer__right">
            <button type="button" className="composer__btn" aria-label={t('Voice')}><Icon name="mic" /></button>
            <button type="button" className="composer__cta" aria-label={t('Send')}><Icon name="arrow_up" /></button>
          </div>
        </div>
      </main>

      <aside className="details">
        <div className="details__top">
          <button type="button" className="icon-btn icon-btn--bordered details__gear" aria-label={t('Bot settings')}><Icon name="apps" /></button>
        </div>
        <div className="details__scroll">
          <div className="details__hero">
            <div className="screen screen--panel is-live">
              <div className="screen__body">
                <div className="screen__view">
                  <div className="tour-screen"><span className="tour-screen__bar" /><span className="tour-screen__line" /><span className="tour-screen__line is-short" /><span className="tour-screen__line" /></div>
                  <button type="button" className="screen__expand" onClick={() => { setFullscreen(true); hit('open'); }} aria-label={t('Open')} />
                  <span className="screen__badge"><span>{t('Live')}</span><i className="screen__live-dot" /></span>
                </div>
              </div>
            </div>
            <div className="details__who">
              <BotAvatar shape={bot.shape} color={bot.color} size={36} />
              <div className="details__who-text">
                <div className="details__who-head">
                  <span className="details__who-name">{bot.name}</span>
                  <span className="details__model">{bot.model}</span>
                </div>
                <div className="details__who-sub">{t('Computer awake')}</div>
              </div>
              <button type="button" className="btn btn--sm btn--secondary details__open" onClick={() => { setFullscreen(true); hit('open'); }}>{t('Open')}</button>
            </div>
          </div>

          <div className="details__tabs">
            <div className="segmented">
              <button type="button" className={tab === 'activity' ? 'is-active' : ''} onClick={() => setTab('activity')}>{t('Activity')}</button>
              <button type="button" className={tab === 'tasks' ? 'is-active' : ''} onClick={() => setTab('tasks')}>{t('Tasks')}</button>
              <button type="button" className={tab === 'library' ? 'is-active' : ''} onClick={() => setTab('library')}>{t('Library')}</button>
            </div>
          </div>

          <div className="details__sections">
            {tab === 'activity' && (
              <>
                <section>
                  <div className="section-label section-label--row"><span>{t('Coming up')}</span><button type="button" className="link-btn link-btn--small">{t('Manage')}</button></div>
                  <div className="panel-card">
                    {data.routines.map((r) => (
                      <div key={r.id} className="panel-row panel-row--routine">
                        <div className="panel-row__text"><div className="panel-row__title">{r.name}</div><div className="panel-row__meta">{r.when}</div></div>
                      </div>
                    ))}
                  </div>
                </section>
                <section>
                  <div className="section-label section-label--row"><span>{t('Suggested')}</span></div>
                  <div className="panel-card">
                    {data.apps.map((a) => (
                      <button key={a.slug} type="button" className="panel-row panel-row--link" onClick={() => connectApp(a.slug)}>
                        <div className="panel-row__text"><div className="panel-row__title">{a.name}</div></div>
                        <span className="cfg-badge">{a.connected ? t('Connected') : t('Connect')}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  <div className="section-label">{t('Engine')}</div>
                  <div className="panel-card engine">
                    <div className="panel-row panel-row--setting">
                      <div className="panel-row__text"><div className="panel-row__title">{t('Model')}</div><div className="panel-row__meta">{bot.model}</div></div>
                    </div>
                    <div className="panel-row panel-row--setting">
                      <div className="panel-row__text"><div className="panel-row__title">{t('Persistent mode')}</div><div className="panel-row__meta">{persistent ? t('On') : t('Off')}</div></div>
                    </div>
                  </div>
                </section>
              </>
            )}
            {tab === 'tasks' && (
              <section>
                <div className="section-label">{t('Tasks')}</div>
                <div className="panel-card">
                  {['Trier la boîte de réception', 'Répondre aux messages urgents'].map((x) => (
                    <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{x}</div></div></div>
                  ))}
                </div>
              </section>
            )}
            {tab === 'library' && (
              <section>
                <div className="section-label">{t('Library')}</div>
                <div className="panel-card">
                  {data.files.map((f) => (
                    <div key={f.id} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{f.name}</div><div className="panel-row__meta">{f.size}</div></div></div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </aside>
      </div>

      {fullscreen && (
        <div className="screen is-fullscreen tour-fullscreen">
          <div className="screen__body">
            <div className="screen__view">
              <div className="tour-screen is-large"><span className="tour-screen__bar" /><span className="tour-screen__line" /><span className="tour-screen__line is-short" /><span className="tour-screen__line" /><span className="tour-screen__line" /></div>
              <button type="button" className="screen__expand" onClick={() => { setFullscreen(false); hit('close-screen'); }} aria-label={t('Close')} />
              <span className="screen__badge"><span>{t('Live')}</span><i className="screen__live-dot" /></span>
            </div>
          </div>
        </div>
      )}

      {creating && (
        <div className="modal-backdrop" onClick={() => setCreating(false)}>
          <div className="modal create-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal__header"><div className="modal__title">{t('New Bot')}</div></div>
            <div className="create-modal__body">
              <input className="text-input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('Name')} aria-label={t('Name')} autoFocus />
            </div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setCreating(false)}>{t('Cancel')}</button>
              <button type="button" className="cfg-btn cfg-btn--primary" onClick={createBot}>{t('Create')}</button>
            </div>
          </div>
        </div>
      )}

      <div className="tour__bubble" role="status">
        <div className="tour__bubble-text">{step.text}</div>
        {step.friction && <div className="tour__bubble-friction">{step.friction}</div>}
        {step.id === 'signup' ? (
          <form className="tour__form" onSubmit={(e) => { e.preventDefault(); if (email.includes('@')) window.location.href = `/?email=${encodeURIComponent(email.trim())}`; }}>
            <input className="text-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('Your email')} aria-label={t('Your email')} />
            <button type="submit" className="cfg-btn cfg-btn--primary" disabled={!email.includes('@')}>{t('Create my space')}</button>
          </form>
        ) : (
          <div className="tour__bubble-actions">
            {stepIndex > 0 && <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => go(stepIndex - 1)}>{t('Back')}</button>}
            <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => go(stepIndex + 1)} disabled={stepIndex >= steps.length - 1}>{t('Next')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
