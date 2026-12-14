import { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, Mail, PanelLeft, Plus, Search } from 'lucide-react';
import { useT } from '../../i18n';
import { BotAvatar } from '../../avatar/BotAvatar';
import { Icon } from '../Icon';
import { LanguagePicker } from '../LanguagePicker';
import { AnchoredMenu, anchorOf, type Anchor } from '../AnchoredMenu';
import { Menu } from '../Menu';
import { SideIcon, type SideIconName } from '../config/SideIcon';
import { createTourData, type TourBot, type TourData } from './mock';
import { tx } from '../../i18n';

/**
 * The guided tour: the real application, drawn with made-up data, and walked step by step.
 *
 * Every step asks for one thing to be done, and doing it shows something new: a Bot opens, a task is
 * given and answered, a screen appears, a Bot is created, an agent is added from the Marketplace, an
 * app is connected, a file is opened, the observer speaks. The icons, the menus and the layout are
 * the ones of the app. Nothing is fetched and nothing is saved: a reload starts again from zero.
 */

type View = 'chat' | 'tasks' | 'marketplace' | 'library' | 'schedule' | 'threads' | 'mail' | 'usage' | 'vault' | 'workflows';

interface Step { id: string; text: string; target?: string; friction?: string; say?: string }

const ISLANDS: { id: View; label: string; icon: SideIconName }[] = [
  { id: 'tasks', label: 'Tasks', icon: 'tasks' },
  { id: 'marketplace', label: 'Marketplace', icon: 'marketplace' },
  { id: 'library', label: 'Library', icon: 'library' },
  { id: 'schedule', label: 'Planning', icon: 'schedule' },
  { id: 'threads', label: 'Threads', icon: 'threads' },
  { id: 'mail', label: 'Mail', icon: 'mail' as SideIconName },
  { id: 'usage', label: 'Usage', icon: 'usage' },
  { id: 'vault', label: 'Vault', icon: 'vault' },
  { id: 'workflows', label: 'Workflows', icon: 'workflows' },
];

export function GuidedTour() {
  const t = useT();
  const [data, setData] = useState<TourData>(() => createTourData());
  /** The made-up data is kept in English and shown in the language of the app. */
  const tr = (text: string) => t(text);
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
  const [draft, setDraft] = useState('');
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [email, setEmail] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [dockOpen, setDockOpen] = useState(true);
  const [panel, setPanel] = useState<{ title: string; lines: string[] } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<{ id: string; at: Anchor } | null>(null);
  const [pillMenu, setPillMenu] = useState<Anchor | null>(null);
  const [accountMenu, setAccountMenu] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const bot = data.bots.find((b) => b.id === botId) ?? data.bots[0];
  const messages = data.messages[bot.id] ?? [];

  const steps: Step[] = useMemo(() => [
    { id: 'why', text: t('Corbot gives you AI teammates that each have their own computer. You hand one a task, it does it, and you watch what it does.') },
    { id: 'words', text: t('Six words are enough to understand everything. Read them, then carry on.') },
    { id: 'bot', text: t('This is Corbot, as it really is. Everything here is made up: no real data, no call to any service. Click a Bot on the left to open its conversation.'), target: 'bot', say: t('The agent is waiting for a task') },
    { id: 'message', text: t('Give your Bot a task: write it in the box at the bottom, then send it.'), target: 'send' },
    { id: 'answer', text: t('Your Bot works on it: you see its steps, then its answer. Click “Open” to watch its screen.'), target: 'open', say: t('The agent is sorting the inbox') },
    { id: 'screen', text: t('This is the Bot’s screen, live. It is where you watch it work. Click it to close it.'), target: 'close-screen', say: t('The agent is working in its browser') },
    { id: 'model', text: t('A Bot cannot think without a model. Connect one: pick a provider, then connect it.'), target: 'model', friction: t('In the real app: Settings, then Engine. You paste a key or sign in to an account.') },
    { id: 'create', text: t('Create your first Bot: click “+” at the top of the left column, then give it a name.'), target: 'created', say: t('The agent is being created') },
    { id: 'newchat', text: t('Starting over is one click: open the Bot’s menu (⋮) and choose “New conversation”.'), target: 'newchat' },
    { id: 'stop', text: t('Sometimes a Bot goes round in circles. Click the square in the header to stop everything.'), target: 'stop' },
    { id: 'marketplace', text: t('The Marketplace holds ready-made agents. Click “Marketplace” on the left.'), target: 'marketplace', say: t('The agent is reading the catalogue') },
    { id: 'add', text: t('Add one: it becomes a Bot of your own, ready to work.'), target: 'add' },
    { id: 'apps', text: t('Apps connect to your own accounts. Click Gmail in “Suggested” to see how it works.'), target: 'gmail', friction: t('In the real app you connect your Gmail first: Settings, then Apps. It takes about thirty seconds.'), say: t('The agent is connecting Gmail') },
    { id: 'library', text: t('The Library keeps what your Bots produce. Click “Library” on the left, then open a file.'), target: 'library', say: t('The agent is saving a file') },
    { id: 'file', text: t('This is a file your Bot made. You can download it, rename it or delete it.'), target: 'file' },
    { id: 'tasks', text: t('Tasks gathers what your Bots are doing. Planning, Threads and Mail are next to it.'), target: 'tasks' },
    { id: 'observer', text: t('The observer says in one sentence what your Bot is doing. Click “Observer”.'), target: 'observer', friction: t('In the real app it writes these sentences live, while your Bot works.'), say: t('The agent is sorting the inbox') },
    { id: 'persistent', text: t('Persistent mode (∞) keeps the Bot working until it judges the work finished.'), target: 'persistent' },
    { id: 'signup', text: t('That is the tour. Create your own space, then connect a model and your apps.') },
  ], [t]);

  const step = steps[stepIndex];

  const say = (text?: string) => { if (text) setLines((l) => [...l, { text, at: Date.now() }]); };

  useEffect(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    const s = steps[stepIndex];
    setStuck(s?.id === 'stop');
    if (s?.id === 'stop') say(t('The agent is going round in circles'));
    if (!s?.say) return;
    timers.current.push(setTimeout(() => say(s.say), 500));
    return () => timers.current.forEach(clearTimeout);
  }, [stepIndex, steps]);

  /** Doing what the step asks for is the only way forward: the step is marked done and the tour moves on. */
  const hit = (target: string) => {
    const s = steps[stepIndex];
    if (!s || s.target !== target) return;
    setDone((d) => ({ ...d, [s.id]: true }));
    if (stepIndex < steps.length - 1) setStepIndex((i) => i + 1);
  };
  const go = (next: number) => { setFullscreen(false); setStepIndex(Math.max(0, Math.min(steps.length - 1, next))); };
  /** “Next” is only open once the step has been carried out. */
  const canNext = !step.target || !!done[step.id];

  const pickBot = (b: TourBot) => { setBotId(b.id); setView('chat'); hit('bot'); };
  const openIsland = (v: View) => { setView(v); hit(v); };

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    const id = bot.id;
    setData((d) => ({ ...d, messages: { ...d.messages, [id]: [...(d.messages[id] ?? []), { from: 'user', text, time: 'now' }] } }));
    setWorking(true);
    hit('send');
    timers.current.push(setTimeout(() => say(t('The agent is sorting the inbox')), 900));
    timers.current.push(setTimeout(() => {
      setWorking(false);
      setData((d) => ({ ...d, messages: { ...d.messages, [id]: [...(d.messages[id] ?? []), { from: 'agent', text: tx('Done. I sorted what was waiting and put the rest in your Library.'), time: 'now' }] } }));
    }, 2600));
  };

  const connectApp = (slug: string) => {
    setData((d) => ({ ...d, apps: d.apps.map((a) => (a.slug === slug ? { ...a, connected: true } : a)) }));
    hit('gmail');
    setNote(t('Gmail is connected. In the real app, this is where you sign in to Google.'));
  };

  const createBot = (name: string, label: string, fromCatalog = false) => {
    const id = `bot-${data.bots.length + 1}`;
    setData((d) => ({
      ...d,
      bots: [...d.bots, { id, name, label, color: 'purple', shape: 'disc', last: tx('Just created'), model: tx('a model you choose'), fromCatalog }],
      messages: { ...d.messages, [id]: [{ from: 'agent', text: tx('Hello. What should I take care of?'), time: 'now' }] },
    }));
    setCreating(false);
    setNewName('');
    setBotId(id);
    setView('chat');
    hit('created');
  };

  const addAgent = (a: { id: string; name: string; label: string }) => {
    createBot(a.name, a.label, true);
    setNote(t('{name} was added. In the real app it becomes a Bot of your own.', { name: tr(a.name) }));
    hit('add');
  };

  const lastLine = lines[lines.length - 1];

  return (
    <div className="tour">
      <div className="tour__banner">
        <a className="tour__back" href="/">{t('I already have an account')}</a>
        {t('Guided tour — Fictional data')}
        <span className="tour__lang"><LanguagePicker compact /></span>
      </div>

      <div className="app has-details">
        <aside className={`sidebar${collapsed ? ' is-collapsed' : ''}`}>
          <div className="sidebar__titlebar">
            <div className="sidebar__controls">
              <button type="button" className="icon-btn icon-btn--plain" onClick={() => setCollapsed((v) => !v)} aria-label={t('Toggle sidebar')} title={t('Toggle sidebar')}><PanelLeft size={18} strokeWidth={1.7} opacity={0.66} aria-hidden /></button>
              <button type="button" className="icon-btn" onClick={() => setPanel({ title: t('Search'), lines: data.bots.map((b) => `${b.fromCatalog ? tr(b.name) : b.name} — ${tr(b.last)}`) })} aria-label={t('Search')} title={t('Search')}><Search size={18} strokeWidth={1.7} opacity={0.66} aria-hidden /></button>
              <button type="button" className="icon-btn" onClick={() => setCreating(true)} aria-label={t('New Bot')} title={t('New Bot')}><Plus size={18} strokeWidth={1.7} opacity={0.66} aria-hidden /></button>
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
                        <span className="bot-row__name">{b.fromCatalog ? tr(b.name) : b.name}</span>
                        <span className="bot-row__preview">{tr(b.last)}</span>
                      </span>
                    </button>
                    <button type="button" className="bot-row__more" onClick={(e) => { const at = anchorOf(e.currentTarget); setRowMenu((v) => (v?.id === b.id ? null : { id: b.id, at })); }} aria-label={t('Bot actions')} aria-haspopup="menu" aria-expanded={rowMenu?.id === b.id}>
                      <Icon name="more" size={13} opacity={0.6} />
                    </button>
                    <AnchoredMenu
                      at={rowMenu?.id === b.id ? rowMenu.at : null}
                      onClose={() => setRowMenu(null)}
                      items={[
                        { label: t('New conversation'), onSelect: () => { setData((d) => ({ ...d, messages: { ...d.messages, [b.id]: [] } })); setRowMenu(null); hit('newchat'); } },
                        { label: t('Pin'), onSelect: () => setRowMenu(null) },
                        { label: t('Mark as read'), onSelect: () => setRowMenu(null) },
                        { label: t('Duplicate'), onSelect: () => { createBot(`${b.name} (copy)`, b.label); setRowMenu(null); } },
                        { label: t('Bot settings'), onSelect: () => setRowMenu(null) },
                        { label: t('Hide'), onSelect: () => setRowMenu(null) },
                        ...(b.id === 'camille' ? [] : [{ label: t('Delete'), danger: true, onSelect: () => { setData((d) => ({ ...d, bots: d.bots.filter((x) => x.id !== b.id) })); setRowMenu(null); } }]),
                      ]}
                    />
                  </div>
                ))}
              </div>
            </div>
            <div className="sidebar__islands">
              {ISLANDS.map((i) => (
                <button key={i.id} type="button" className={`sidebar-island${view === i.id ? ' is-active' : ''}`} onClick={() => openIsland(i.id)} title={t(i.label)} aria-pressed={view === i.id}>
                  <span className="sidebar-island__icon">{i.id === 'mail' ? <Mail size={18} strokeWidth={1.7} aria-hidden /> : <SideIcon name={i.icon} />}</span>
                  <span className="sidebar-island__label">{t(i.label)}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="sidebar__footer">
            <div className="sidebar__fade" />
            <div className="account">
              <button type="button" className="account__btn" onClick={() => setAccountMenu((v) => !v)} aria-haspopup="menu" aria-expanded={accountMenu} title="vous@exemple.fr">
                <span className="account__initials">V</span>
                <span className="account__name">{t('You')}</span>
              </button>
              {accountMenu && (
                <Menu placement="above" onClose={() => setAccountMenu(false)} items={[
                  { label: t('Settings'), onSelect: () => { setAccountMenu(false); setPanel({ title: t('Settings'), lines: [t('Here you choose your language, your apps and your account.')] }); } },
                  { label: t('Connect apps'), onSelect: () => { setAccountMenu(false); setPanel({ title: t('Connect apps'), lines: data.apps.map((a) => a.name) }); } },
                  { label: t('Log out'), danger: true, onSelect: () => { setAccountMenu(false); setPanel({ title: t('Log out'), lines: [t('In the real app this takes you back to the sign-in screen.')] }); } },
                ]}>
                  <div className="menu__header">vous@exemple.fr</div>
                </Menu>
              )}
            </div>
            <button type="button" className="icon-btn icon-btn--bordered" onClick={() => setPanel({ title: t('Connect apps'), lines: data.apps.map((a) => `${a.name} — ${a.connected ? t('Connected') : t('Connect')}`) })} aria-label={t('Connect apps')} title={t('Connect apps')}><LayoutGrid size={18} strokeWidth={1.7} aria-hidden /></button>
          </div>
        </aside>

        <main className="chat">
          <header className="chat__header">
            <span className="chat__pill-anchor">
              <button type="button" className="chat__pill" onClick={(e) => setPillMenu(anchorOf(e.currentTarget))} aria-haspopup="menu" aria-expanded={!!pillMenu}>
                <BotAvatar shape={bot.shape} color={bot.color} size={24} />
                <span className="chat__pill-name">{bot.fromCatalog ? tr(bot.name) : bot.name}</span>
              </button>
            </span>
            <AnchoredMenu
              at={pillMenu}
              onClose={() => setPillMenu(null)}
              items={[
                { label: t('Show details'), onSelect: () => setPillMenu(null) },
                { label: t('Open computer'), onSelect: () => { setPillMenu(null); setFullscreen(true); hit('open'); } },
                { label: t('New conversation'), onSelect: () => { setData((d) => ({ ...d, messages: { ...d.messages, [bot.id]: [] } })); setPillMenu(null); } },
                { label: t('Bot settings'), onSelect: () => setPillMenu(null) },
              ]}
            />
            <div className="chat__header-right">
              {stuck && (
                <button type="button" className="icon-btn icon-btn--bordered" onClick={() => { setStuck(false); hit('stop'); }} aria-label={t('Stop everything')} title={t('Stop everything: the Bot stops, and its engine is shut down so nothing keeps running')}>
                  <Icon name="stop" size={13} />
                </button>
              )}
              <button type="button" className="icon-btn icon-btn--bordered" onClick={() => setPanel({ title: t('Search this conversation'), lines: messages.map((m) => tr(m.text)) })} aria-label={t('Search this conversation')} title={t('Search this conversation')}><Icon name="search" opacity={0.66} /></button>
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
              <button type="button" className="share-btn" onClick={() => setPanel({ title: t('Share'), lines: [t('In the real app you get a link that gives someone access to this Bot.')] })} aria-label={t('Share')} title={t('Share')}>{t('Share')}</button>
            </div>
          </header>

          {step.id === 'words' && (
            <div className="transcript-wrap">
              <div className="transcript">
                <div className="transcript__col">
                  <div className="section-label">{t('The words to know')}</div>
                  <div className="panel-card">
                    {([[tx('Bot'), tx('A teammate that works on its own computer.')], [tx('Model'), tx('The brain a Bot thinks with. It needs an account or a key.')], [tx('Skill'), tx('Something a Bot has learned to do well.')], [tx('Memory'), tx('What a Bot remembers between conversations.')], [tx('Thread'), tx('One conversation with a Bot.')], [tx('App'), tx('A service your Bot can use, like your mail.')]] as const).map(([word, about]) => (
                      <div key={word} className="panel-row">
                        <div className="panel-row__text">
                          <div className="panel-row__title">{t(word)}</div>
                          <div className="panel-row__meta">{t(about)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {step.id === 'model' && (
            <div className="transcript-wrap">
              <div className="transcript">
                <div className="transcript__col">
                  <div className="section-label">{t('Choose a provider')}</div>
                  <div className="panel-card">
                    {['Kilocode', 'OpenAI', 'Anthropic', 'Strata'].map((name) => (
                      <button key={name} type="button" className="panel-row panel-row--link" onClick={() => { setModel(name); hit('model'); }}>
                        <div className="panel-row__text"><div className="panel-row__title">{name}</div></div>
                        <span className="cfg-badge">{model === name ? t('Connected') : t('Connect')}</span>
                      </button>
                    ))}
                  </div>
                  {model && <div className="notice is-info">{t('{name} is connected. In the real app you paste a key or sign in.', { name: model })}</div>}
                </div>
              </div>
            </div>
          )}

          {view === 'chat' && step.id !== 'words' && step.id !== 'model' && (
            <div className="transcript-wrap">
              <div className="thread-strip">
                <div className="thread-tabs">
                  <button type="button" className="thread-tab is-active">{tr(tx('This conversation'))}</button>
                  <button type="button" className="thread-tab thread-tab--new" onClick={() => { setData((d) => ({ ...d, messages: { ...d.messages, [bot.id]: [] } })); hit('newchat'); }} aria-label={t('New conversation')} title={t('New conversation')}>+</button>
                </div>
              </div>
              <div className="transcript">
                <div className="transcript__col">
                  <div className="divider">{t('Today')}</div>
                  {messages.map((m, i) => (
                    <div key={i} className={`group ${m.from === 'user' ? 'is-right' : 'is-left'}`}>
                      <div>
                        <div className={`bubble-wrap ${m.from === 'user' ? 'is-right' : 'is-left'}`}>
                          <div className={`bubble ${m.from === 'user' ? 'is-user' : 'is-agent'}`}>{tr(m.text)}</div>
                          <span className="bubble__time">{m.time}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                  {stuck && (
                    <div className="steps">
                      <button type="button" className="steps__toggle">
                        <span className="steps__count">{t('{n} steps', { n: 27 })}</span>
                        <span className="steps__chev" />
                      </button>
                    </div>
                  )}
                  {stuck && <div className="notice is-error">{t('This Bot is going round in circles.')}</div>}
                  {working && (
                    <div className="steps">
                      <button type="button" className="steps__toggle">
                        <span className="steps__count">{t('{n} steps', { n: 3 })}</span>
                        <span className="steps__chev" />
                      </button>
                    </div>
                  )}
                  {note && <div className="notice is-info">{note}</div>}
                </div>
              </div>
            </div>
          )}

          {view === 'marketplace' && step.id !== 'words' && step.id !== 'model' && (
            <div className="transcript-wrap">
              <div className="transcript">
                <div className="transcript__col tour__grid">
                  <div className="section-label">{t('Marketplace')}</div>
                  {data.agents.map((a) => (
                    <div key={a.id} className="panel-card">
                      <div className="panel-row">
                        <div className="panel-row__text">
                          <div className="panel-row__title">{tr(a.name)}</div>
                          <div className="panel-row__meta">{tr(a.category)} · {tr(a.label)}</div>
                        </div>
                        <button type="button" className="btn btn--sm btn--secondary" onClick={() => addAgent(a)}>{t('Add')}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {view === 'library' && step.id !== 'words' && step.id !== 'model' && (
            <div className="transcript-wrap">
              <div className="transcript">
                <div className="transcript__col">
                  <div className="section-label">{t('Library')}</div>
                  <div className="panel-card">
                    {data.files.map((f) => (
                      <button key={f.id} type="button" className="panel-row panel-row--link" onClick={() => { setPreview(f.name); hit('file'); }}>
                        <div className="panel-row__text">
                          <div className="panel-row__title">{f.name}</div>
                          <div className="panel-row__meta">{f.size}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {view !== 'chat' && view !== 'marketplace' && view !== 'library' && step.id !== 'words' && step.id !== 'model' && (
            <div className="transcript-wrap">
              <div className="transcript">
                <div className="transcript__col">
                  <div className="section-label">{t(ISLANDS.find((i) => i.id === view)?.label ?? 'Tasks')}</div>
                  <div className="panel-card">
                    {view === 'tasks' && ['Trier la boîte de réception', 'Répondre aux messages urgents', 'Préparer les factures du mois'].map((x) => (
                      <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{x}</div></div></div>
                    ))}
                    {view === 'schedule' && data.routines.map((r) => (
                      <div key={r.id} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{tr(r.name)}</div><div className="panel-row__meta">{tr(r.when)}</div></div></div>
                    ))}
                    {view === 'threads' && ['Fil de l’équipe', 'Fil du projet site'].map((x) => (
                      <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{x}</div></div></div>
                    ))}
                    {view === 'mail' && ['Camille Roux — Devis pour le site', 'Marc Lefèvre — Réunion de lancement', 'Newsletter — Les nouvelles du mois'].map((x) => (
                      <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{x}</div></div></div>
                    ))}
                    {(view === 'usage' || view === 'vault' || view === 'workflows') && (
                      <div className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{t('Nothing here yet.')}</div></div></div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {panel && (
        <div className="modal-backdrop" onClick={() => setPanel(null)}>
          <div className="modal create-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal__header"><div className="modal__title">{panel.title}</div></div>
            <div className="create-modal__body">
              {panel.lines.map((l, i) => <p key={i} className="cfg-row__sub">{l}</p>)}
            </div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setPanel(null)}>{t('Close')}</button>
            </div>
          </div>
        </div>
      )}

      <div className="tour-dock" role="status">
          <div className="tour-dock__head">
            <span className="tour-dock__count">{t('Step {n} of {m}', { n: stepIndex + 1, m: steps.length })}</span>
            <button type="button" className="icon-btn icon-btn--plain" onClick={() => setDockOpen((v) => !v)} aria-label={dockOpen ? t('Hide') : t('Show')} title={dockOpen ? t('Hide') : t('Show')}>
              <Icon name={dockOpen ? 'chev_down' : 'chev_right'} size={12} opacity={0.7} />
            </button>
          </div>
          {dockOpen && (
            <>
              <div className="tour-dock__text">{step.text}</div>
              {step.friction && <div className="tour-dock__friction">{step.friction}</div>}
              {step.id === 'signup' ? (
                <>
                  <ul className="tour-dock__list">
                    <li>{t('Connect a model')}</li>
                    <li>{t('Connect your apps')}</li>
                    <li>{t('Create your first Bot')}</li>
                  </ul>
                  <form className="tour-dock__form" onSubmit={(e) => { e.preventDefault(); if (email.includes('@')) window.location.href = `/?email=${encodeURIComponent(email.trim())}`; }}>
                  <input className="text-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('Your email')} aria-label={t('Your email')} />
                  <button type="submit" className="cfg-btn cfg-btn--primary" disabled={!email.includes('@')}>{t('Create my space')}</button>
                  </form>
                </>
              ) : (
                <div className="tour-dock__actions">
                  {stepIndex > 0 && <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => go(stepIndex - 1)}>{t('Back')}</button>}
                  <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => go(stepIndex + 1)} disabled={!canNext || stepIndex >= steps.length - 1} title={canNext ? undefined : t('Do this step first')}>{t('Next')}</button>
                </div>
              )}
            </>
          )}
        </div>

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
              <span className="composer__plus-anchor"><button type="button" className="composer__btn" onClick={() => setPanel({ title: t('Add'), lines: [t('In the real app you can attach a file or a skill to your message.')] })} aria-label={t('Add')}><Icon name="plus" /></button></span>
              <textarea
                className="composer__input"
                placeholder={t('Write to {name}', { name: bot.name })}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              />
            </div>
            <div className="composer__right">
              <button type="button" className="composer__btn" onClick={() => setPanel({ title: t('Voice'), lines: [t('In the real app you speak, and the words are written for you.')] })} aria-label={t('Voice')}><Icon name="mic" /></button>
              <button type="button" className="composer__cta" aria-label={t('Send')} onClick={send}><Icon name="arrow_up" /></button>
            </div>
          </div>
        </main>

        <aside className="details">
          <div className="details__top">
            <button type="button" className="icon-btn icon-btn--bordered details__gear" onClick={() => setPanel({ title: t('Bot settings'), lines: [t('Here you change the Bot’s name, its model, its skills and who can use it.')] })} aria-label={t('Bot settings')}><Icon name="apps" /></button>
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
                    <span className="details__who-name">{bot.fromCatalog ? tr(bot.name) : bot.name}</span>
                    <span className="details__model">{tr(bot.model)}</span>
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
                    <div className="section-label section-label--row"><span>{t('Coming up')}</span><button type="button" className="link-btn link-btn--small" onClick={() => setPanel({ title: t('Routines'), lines: data.routines.map((r) => `${tr(r.name)} — ${tr(r.when)}`) })}>{t('Manage')}</button></div>
                    <div className="panel-card">
                      {data.routines.map((r) => (
                        <div key={r.id} className="panel-row panel-row--routine">
                          <div className="panel-row__text"><div className="panel-row__title">{tr(r.name)}</div><div className="panel-row__meta">{tr(r.when)}</div></div>
                        </div>
                      ))}
                    </div>
                  </section>
                  <section>
                    <div className="section-label section-label--row"><span>{t('Suggested')}</span></div>
                    <div className="panel-card">
                      {data.apps.map((a) => (
                        <button key={a.slug} type="button" className="panel-row panel-row--link" onClick={() => connectApp(a.slug)}>
                          <div className="panel-row__text"><div className="panel-row__title">{tr(a.name)}</div></div>
                          <span className="cfg-badge">{a.connected ? t('Connected') : t('Connect')}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                  <section>
                    <div className="section-label">{t('Engine')}</div>
                    <div className="panel-card engine">
                      <div className="panel-row panel-row--setting">
                        <div className="panel-row__text"><div className="panel-row__title">{t('Model')}</div><div className="panel-row__meta">{tr(bot.model)}</div></div>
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
                    {data.tasks.slice(0, 2).map((x) => (
                      <div key={x} className="panel-row"><div className="panel-row__text"><div className="panel-row__title">{tr(x)}</div></div></div>
                    ))}
                  </div>
                </section>
              )}
              {tab === 'library' && (
                <section>
                  <div className="section-label">{t('Library')}</div>
                  <div className="panel-card">
                    {data.files.map((f) => (
                      <button key={f.id} type="button" className="panel-row panel-row--link" onClick={() => { setPreview(f.name); hit('file'); }}>
                        <div className="panel-row__text"><div className="panel-row__title">{f.name}</div><div className="panel-row__meta">{f.size}</div></div>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
        </aside>
      </div>

      {fullscreen && (
        <div className="tour-fullscreen" onClick={() => { setFullscreen(false); hit('close-screen'); }} role="button" tabIndex={0} aria-label={t('Close')} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { setFullscreen(false); hit('close-screen'); } }}>
          <div className="tour-screen is-large">
            <span className="tour-screen__bar" /><span className="tour-screen__line" /><span className="tour-screen__line is-short" /><span className="tour-screen__line" /><span className="tour-screen__line" />
            <span className="screen__badge"><span>{t('Live')}</span><i className="screen__live-dot" /></span>
          </div>
        </div>
      )}

      {creating && (
        <div className="modal-backdrop" onClick={() => setCreating(false)}>
          <div className="modal create-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal__header"><div className="modal__title">{t('New Bot')}</div></div>
            <div className="create-modal__body">
              <input className="text-input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('Name')} aria-label={t('Name')} autoFocus
                onKeyDown={(e) => { if (e.key === 'Enter' && newName.trim()) createBot(newName.trim(), t('New Bot')); }} />
            </div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setCreating(false)}>{t('Cancel')}</button>
              <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => createBot(newName.trim() || t('New Bot'), t('New Bot'))}>{t('Create')}</button>
            </div>
          </div>
        </div>
      )}

      {preview && (
        <div className="modal-backdrop" onClick={() => setPreview(null)}>
          <div className="modal create-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal__header"><div className="modal__title">{preview}</div></div>
            <div className="create-modal__body">
              <p className="cfg-row__sub">{t('This is a file your Bot made. You can download it, rename it or delete it.')}</p>
            </div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setPreview(null)}>{t('Close')}</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
