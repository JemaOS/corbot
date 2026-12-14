import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { LanguagePicker } from '../LanguagePicker';
import { createTourData, type TourData } from './mock';
import '../../styles/config.css';
import '../../styles/shell.css';

/**
 * The guided tour: a public page, without password, where everything is made up.
 *
 * It shows what the app does (an agent working on your mail, your calendar, your apps, its Library)
 * and, just as importantly, what the real app will ask of you: connect your tools, give a model key,
 * wait for the agent to think. Nothing here calls the server; a reload starts again from the start.
 */

type SectionId = 'gmail' | 'calendar' | 'apps' | 'library' | 'observer';

interface Step {
  id: string;
  /** The section the person has to click to move on, when the step is about one. */
  section?: SectionId;
  /** What the bubble says. */
  text: string;
  /** What the real app will ask for, shown as a quiet note. */
  friction?: string;
  /** What the simulated agent does, and what the observer says about it. */
  play?: { say: string; after: (d: TourData) => TourData }[];
}

const SECTIONS: { id: SectionId; label: string }[] = [
  { id: 'gmail', label: 'Gmail' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'apps', label: 'Apps' },
  { id: 'library', label: 'Library' },
  { id: 'observer', label: 'Observer' },
];

export function GuidedTour() {
  const t = useT();
  const [data, setData] = useState<TourData>(() => createTourData());
  const [section, setSection] = useState<SectionId | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [lines, setLines] = useState<{ text: string; at: number }[]>([]);
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const steps: Step[] = useMemo(() => [
    {
      id: 'welcome',
      section: 'gmail',
      text: t('Welcome to Corbot. Everything here is made up: no real data, no call to any service. Click “Gmail” on the left to start.'),
    },
    {
      id: 'gmail',
      section: 'calendar',
      text: t('Your Bot sorts your inbox: three emails triaged, one answer drafted.'),
      friction: t('In the real app you connect your Gmail first: Settings, then Apps. It takes about thirty seconds.'),
      play: [
        { say: t('The agent is sorting the inbox'), after: (d) => ({ ...d, mails: d.mails.map((m) => ({ ...m, handled: true })) }) },
        { say: t('The agent is drafting an answer'), after: (d) => ({ ...d, files: [...d.files, { id: 'f3', name: 'Reponse-Camille.md', size: '2 KB' }] }) },
      ],
    },
    {
      id: 'calendar',
      section: 'apps',
      text: t('Your Bot finds a free slot and prepares the invitation.'),
      friction: t('Your calendar has to be connected too, the same way.'),
      play: [
        { say: t('The agent is looking for a free slot'), after: (d) => ({ ...d, events: [...d.events, { id: 'e3', when: 'Thu 11:00', title: 'Réunion de lancement', where: 'Visio' }] }) },
        { say: t('The agent is preparing the invitation'), after: (d) => d },
      ],
    },
    {
      id: 'apps',
      section: 'library',
      text: t('Every tool connects with your own account, and the model needs an API key: without one, nothing answers.'),
      friction: t('In the real app the agent also takes a few seconds to think before each answer.'),
      play: [{ say: t('The agent is checking which tools are connected'), after: (d) => ({ ...d, apps: d.apps.map((a) => (a.slug === 'gmail' || a.slug === 'calendar' ? { ...a, connected: true } : a)) }) }],
    },
    {
      id: 'library',
      section: 'observer',
      text: t('What your Bot produces is kept in its Library, where you can download it.'),
      play: [{ say: t('The agent is saving a file'), after: (d) => d }],
    },
    {
      id: 'observer',
      text: t('The observer says in one sentence what your Bot is doing. You always know what it is up to.'),
      friction: t('In the real app it writes these sentences live, while your Bot works.'),
    },
    {
      id: 'signup',
      text: t('That is the tour. Create your own space to see it with your own data.'),
    },
  ], [t]);

  const step = steps[stepIndex];

  // The simulated agent: each step plays its actions once, a second apart, and the observer speaks.
  useEffect(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    if (!step?.play) return;
    step.play.forEach((p, i) => {
      timers.current.push(setTimeout(() => {
        setLines((l) => [...l, { text: p.say, at: Date.now() }]);
        setData((d) => p.after(d));
      }, 700 + i * 1200));
    });
    return () => timers.current.forEach(clearTimeout);
  }, [stepIndex, step]);

  const go = (next: number) => { setStepIndex(Math.max(0, Math.min(steps.length - 1, next))); };

  const open = (id: SectionId) => {
    setSection(id);
    const next = steps[stepIndex]?.section;
    if (next === id && stepIndex < steps.length - 1) setStepIndex(stepIndex + 1);
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes('@')) return;
    setDone(true);
    window.location.href = `/?email=${encodeURIComponent(email.trim())}`;
  };

  return (
    <div className="tour">
      <div className="tour__banner">
        <a className="tour__back" href="/">{t('I already have an account')}</a>
        {t('Guided tour — Fictional data')}
      </div>
      <div className="tour__lang"><LanguagePicker compact /></div>

      <div className="tour__body">
        <nav className="tour__side" aria-label={t('Guided tour — Fictional data')}>
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`tour__item${section === s.id ? ' is-active' : ''}${step.section === s.id ? ' is-next' : ''}`}
              onClick={() => open(s.id)}
            >
              {t(s.label)}
            </button>
          ))}
        </nav>

        <main className="tour__main">
          {!section && <div className="tour__empty">{t('Pick a section on the left.')}</div>}

          {section === 'gmail' && (
            <div className="tour__card">
              <div className="section-label">{t('Gmail')}</div>
              {data.mails.map((m) => (
                <div key={m.id} className={`tour__row${m.handled ? ' is-done' : ''}`}>
                  <div className="tour__row-title">{m.subject}</div>
                  <div className="tour__row-sub">{m.from} · {m.snippet}</div>
                  {m.handled && <span className="cfg-badge">{t('Sorted')}</span>}
                </div>
              ))}
            </div>
          )}

          {section === 'calendar' && (
            <div className="tour__card">
              <div className="section-label">{t('Calendar')}</div>
              {data.events.map((e) => (
                <div key={e.id} className="tour__row">
                  <div className="tour__row-title">{e.title}</div>
                  <div className="tour__row-sub">{e.when} · {e.where}</div>
                </div>
              ))}
            </div>
          )}

          {section === 'apps' && (
            <div className="tour__card">
              <div className="section-label">{t('Apps')}</div>
              {data.apps.map((a) => (
                <div key={a.slug} className="tour__row">
                  <div className="tour__row-title">{a.name}</div>
                  <span className="cfg-badge">{a.connected ? t('Connected') : t('Not connected')}</span>
                </div>
              ))}
            </div>
          )}

          {section === 'library' && (
            <div className="tour__card">
              <div className="section-label">{t('Library')}</div>
              {data.files.map((f) => (
                <div key={f.id} className="tour__row">
                  <div className="tour__row-title">{f.name}</div>
                  <div className="tour__row-sub">{f.size}</div>
                </div>
              ))}
            </div>
          )}

          {section === 'observer' && (
            <div className="tour__card">
              <div className="section-label">{t('Observer')}</div>
              <div className="tour__row"><div className="tour__row-sub">{t('The observer says in one sentence what your Bot is doing. You always know what it is up to.')}</div></div>
            </div>
          )}
        </main>

        <aside className="observer-panel tour__observer" aria-label={t('Observer')}>
          <div className="observer-panel__head"><span className="observer-panel__title">{t('Observer')}</span></div>
          <div className="observer-panel__body">
            <div className="observer-panel__hint">{t('What this Bot is doing')}</div>
            {!lines.length ? (
              <div className="observer-panel__empty">{t('Nothing to report yet.')}</div>
            ) : lines.map((l, i) => (
              <div key={`${l.at}-${i}`} className="observer-panel__line">
                {l.text}
                <span className="observer-panel__time">{new Date(l.at).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        </aside>
      </div>

      <div className="tour__bubble" role="status">
        <div className="tour__bubble-text">{step.text}</div>
        {step.friction && <div className="tour__bubble-friction">{step.friction}</div>}
        {step.id === 'signup' ? (
          <form className="tour__form" onSubmit={create}>
            <input className="text-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('Your email')} aria-label={t('Your email')} />
            <button type="submit" className="cfg-btn cfg-btn--primary" disabled={done || !email.includes('@')}>{t('Create my space')}</button>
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
