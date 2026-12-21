import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentTemplate, AgentTemplateSummary, Bot } from '@shared/types';
import type { Toolkit } from '@shared/types';
import { NavButton } from '../NavButton';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { BotAvatar } from '../../avatar/BotAvatar';
import { api } from '../../lib/api';
import { configApi, type LibrarySkill } from '../../lib/configApi';
import { useConfigUI } from '../../configStore';
import { tn, tx, useT } from '../../i18n';
import { TEAM_TEXT } from './marketplace/teamText';
import { useStore } from '../../store';
import { Bot as BotIcon, BookOpen, LayoutGrid, Users } from 'lucide-react';
import { ToolkitLogo } from '../ToolkitLogo';
import { AppsBrowser } from './marketplace/AppsBrowser';
import '../../styles/config.css';
import { SideIcon } from './SideIcon';
import { Glyph, type GlyphName } from './glyphs';

/** Section titles of the list: English sentences, translated where they are shown. */
const CATEGORY_LABEL: Record<string, string> = {
  productivity: tx('Productivity'),
  documents: tx('Documents'),
  design: tx('Design'),
  research: tx('Research'),
  'data-analytics': tx('Data and analysis'),
  automation: tx('Automation'),
  coding: tx('Coding'),
  management: tx('Management and leadership'),
  infrastructure: tx('Networks, systems and security'),
  engineering: tx('Engineering and industry'),
  finance: tx('Finance and accounting'),
  legal: tx('Legal and compliance'),
  hr: tx('Human resources'),
  sales: tx('Sales and commerce'),
  marketing: tx('Marketing and communication'),
  support: tx('Customer care'),
  operations: tx('Logistics and operations'),
  health: tx('Health and care'),
  education: tx('Teaching and training'),
  construction: tx('Construction and real estate'),
  crafts: tx('Crafts and local services'),
  hospitality: tx('Hospitality, food and events'),
  public: tx('Public service and nonprofits'),
  science: tx('Science, environment and farming'),
  media: tx('Media, publishing and creation'),
  other: tx('Other'),
};

/** How many cards a section shows before the rest is folded behind a button. */
const SECTION_LIMIT = 8;

type Filter = 'all' | 'verified' | 'public';
type Section = 'apps' | 'agents' | 'skills' | 'teams';
type SkillFilter = 'all' | 'verified' | 'imported';

function useCatalog() {
  const [data, setData] = useState<{ agents: AgentTemplateSummary[]; categories: string[] } | null>(null);
  useEffect(() => {
    let alive = true;
    api.marketplaceAgents()
      .then((r) => { if (alive) setData(r); })
      .catch(() => { if (alive) setData({ agents: [], categories: [] }); });
    return () => { alive = false; };
  }, []);
  return data;
}

function AgentCard({ agent, onAdd }: { agent: AgentTemplateSummary; onAdd: (id: string) => void }) {
  const t = useT();
  return (
    <article className="mp-card">
      <div className="mp-card__head">
        <BotAvatar shape={agent.avatarShape} color={agent.avatarColor} size={44} />
        <div className="mp-card__titles">
          <div className="mp-card__name">{agent.name}</div>
          <div className="mp-card__author">{t('by {author}', { author: agent.author })}</div>
        </div>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => onAdd(agent.id)}>{t('Add')}</button>
      </div>
      <p className="mp-card__desc">{agent.description}</p>
      <div className="mp-card__meta">
        <span>{tn('{n} skill', '{n} skills', agent.skillCount)}</span>
        <span aria-hidden>·</span>
        <span>{tn('{n} routine', '{n} routines', agent.routineCount)}</span>
      </div>
    </article>
  );
}

/** What the agent comes with, then the button that adds it. */
function AgentDialog({ id, onClose, onAdded }: { id: string; onClose: () => void; onAdded: (bot: Bot) => void }) {
  const t = useT();
  const [agent, setAgent] = useState<AgentTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.marketplaceAgent(id)
      .then((r) => { if (alive) setAgent(r.agent); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [id]);

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.installMarketplaceAgent(id);
      onAdded(r.bot);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} className="mp-modal" label={agent?.name ?? t('Loading…')}>
      <div className="modal__header">
        <div className="modal__title">{agent?.name ?? t('Loading…')}</div>
        <button type="button" className="modal__close" onClick={onClose} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
      </div>
      <div className="mp-modal__body">
        {agent === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
        {agent && (
          <>
            <p className="mp-modal__desc">{agent.description}</p>
            <section>
              <div className="section-label">{t('Instructions')}</div>
              <pre className="mp-modal__text">{agent.instructions}</pre>
            </section>
            {agent.skills.length > 0 && (
              <section>
                <div className="section-label">{t('Skills')}</div>
                <div className="mp-list">
                  {agent.skills.map((s) => (
                    <div key={s.name} className="mp-list__item">
                      <div className="mp-list__name">{s.name}</div>
                      <div className="mp-list__sub">{s.description}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {agent.routines.length > 0 && (
              <section>
                <div className="section-label">{t('Routines')}</div>
                <div className="mp-list">
                  {agent.routines.map((r) => (
                    <div key={r.name} className="mp-list__item">
                      <div className="mp-list__name">{r.name}</div>
                      <div className="mp-list__sub">{r.description ?? r.schedule}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
        {error && <div className="card__error">{error}</div>}
      </div>
      <div className="modal__footer">
        <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>{t('Cancel')}</button>
        <button type="button" className="btn btn--primary btn--sm" onClick={add} disabled={!agent || busy}>{busy ? t('Adding…') : t('Add this agent')}</button>
      </div>
    </Modal>
  );
}


/** A whole company in one click: the packs, what each one adds, and the way back. */
function TeamsSection() {
  const t = useT();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.marketplaceTeams>> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = () => { api.marketplaceTeams().then(setData).catch(() => setData({ teams: [], installs: [], room: 0, bots: 0 })); };
  const packName = (id: string, fallback: string) => t(TEAM_TEXT[id]?.name ?? fallback);
  const packAbout = (id: string, fallback: string) => t(TEAM_TEXT[id]?.description ?? fallback);
  useEffect(() => { load(); }, []);

  const install = async (id: string) => {
    setBusy(id); setNote(null);
    try {
      const r = await api.installTeam(id);
      const st = useStore.getState();
      st.set({ bots: [...st.bots, ...r.bots.filter((b) => !st.bots.some((x) => x.id === b.id))] });
      setNote(r.skipped ? t('{n} Bots added. {m} could not be: {reason}', { n: r.added, m: r.skipped, reason: r.reason ?? '' }) : t('{n} Bots added.', { n: r.added }));
      load();
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(null); }
  };

  const undo = async (installId: string) => {
    setBusy(installId); setNote(null);
    try {
      const r = await api.undoTeam(installId);
      await useStore.getState().loadBots();
      setNote(t('{n} Bots removed.', { n: r.removed }));
      load();
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(null); }
  };

  return (
    <>
      <div className="mp-section__head">
        <div>
          <h2 className="mp-section__title">{t('Teams')}</h2>
          <p className="mp-section__sub">{t('A whole company in one click: every Bot a team needs, added together.')}</p>
        </div>
      </div>
      {note && <div className="cfg-hint">{note}</div>}
      <div className="mp-grid">
        {(data?.teams ?? []).map((team) => (
          <article key={team.id} className="mp-card">
            <div className="mp-card__head">
              <div className="mp-card__titles"><div className="mp-card__name">{packName(team.id, team.name)}</div></div>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => install(team.id)} disabled={busy === team.id || !team.agents.length}>
                {busy === team.id ? t('Adding…') : t('Add')}
              </button>
            </div>
            <p className="mp-card__desc">{packAbout(team.id, team.description)}</p>
            <ul className="mp-card__members">
              {team.agents.map((a) => <li key={a.id}>{a.name}</li>)}
            </ul>
            {(team as { skills?: number }).skills ? <div className="mp-card__meta"><span>{tn('{n} library skill per Bot', '{n} library skills per Bot', (team as { skills?: number }).skills ?? 0)}</span></div> : null}
          </article>
        ))}
      </div>
      {(data?.installs ?? []).length > 0 && (
        <section className="mp__section">
          <div className="section-label">{t('Installed teams')}</div>
          {data!.installs.map((i) => (
            <div key={i.id} className="cfg-row">
              <div className="cfg-row__text">
                <div className="cfg-row__title">{packName(i.packId, data!.teams.find((x) => x.id === i.packId)?.name ?? i.packId)}</div>
                <div className="cfg-row__sub">{tn('{n} Bot', '{n} Bots', i.bots)}</div>
              </div>
              <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => undo(i.id)} disabled={busy === i.id}>{t('Undo')}</button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

/** Ready-made agents: the whole catalogue, or one flat list when a search or a filter is on. */
function AgentsSection() {
  const t = useT();
  const catalog = useCatalog();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});

  const sections = useMemo(() => {
    const all = catalog?.agents ?? [];
    const q = query.trim().toLowerCase();
    const matches = all.filter((a) => {
      if (filter === 'verified' && !a.verified) return false;
      if (filter === 'public' && a.verified) return false;
      if (!q) return true;
      return a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q) || a.author.toLowerCase().includes(q);
    });
    if (q || filter !== 'all') return [{ title: t('Results'), items: matches }];
    const featured = matches.filter((a) => a.featured);
    const byCategory = (catalog?.categories ?? [])
      .map((c) => ({ title: t(CATEGORY_LABEL[c] ?? c), items: matches.filter((a) => a.category === c) }))
      .filter((s) => s.items.length > 0);
    return [...(featured.length ? [{ title: t('Featured'), items: featured }] : []), ...byCategory];
  }, [catalog, query, filter, t]);

  const onAdded = (bot: Bot) => {
    const st = useStore.getState();
    st.set({ bots: st.bots.some((b) => b.id === bot.id) ? st.bots : [...st.bots, bot] });
    st.selectBot(bot.id);
    useConfigUI.getState().setView('chat');
    setOpenId(null);
  };

  return (
    <>
      <div className="mp-section__head">
        <div>
          <h2 className="mp-section__title">{t('Agents')}</h2>
          <p className="mp-section__sub">{t('Ready-made agents with their own instructions and skills.')}</p>
        </div>
        <div className="segmented" role="tablist" aria-label={t('Agents')}>
          {([['all', t('All')], ['verified', t('Verified')], ['public', t('Public')]] as [Filter, string][]).map(([f, label]) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? 'is-active' : ''} onClick={() => setFilter(f)}>{label}</button>
          ))}
        </div>
      </div>
      <input className="text-input mp__search" placeholder={t('Search')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search')} />
      {catalog === null ? (
        <div className="cfg-empty">{t('Loading…')}</div>
      ) : sections.length === 0 ? (
        <div className="cfg-empty">{t('No agent matches your search.')}</div>
      ) : (
        sections.map((s) => {
          const open = !!unfolded[s.title];
          const shown = open ? s.items : s.items.slice(0, SECTION_LIMIT);
          return (
            <section key={s.title} className="mp__section">
              <div className="section-label">{s.title}</div>
              <div className="mp-grid">{shown.map((a) => <AgentCard key={a.id} agent={a} onAdd={setOpenId} />)}</div>
              {s.items.length > SECTION_LIMIT && (
                <button type="button" className="btn btn--secondary btn--sm mp__more" onClick={() => setUnfolded((u) => ({ ...u, [s.title]: !open }))}>
                  {open ? t('Show less') : t('Show all {n}', { n: s.items.length })}
                </button>
              )}
            </section>
          );
        })
      )}
      {openId && <AgentDialog id={openId} onClose={() => setOpenId(null)} onAdded={onAdded} />}
    </>
  );
}

interface VerifiedSkill { id: string; name: string; description: string; body: string; category: string; icon: string; color: string; added: boolean }

/** One glyph per family of skills: the app's own marks, not a coloured emoji. */
const SKILL_GLYPH: Record<string, GlyphName> = {
  productivite: 'list', documents: 'doc', recherche: 'search', donnees: 'chart', code: 'code',
  communication: 'chat', design: 'mosaic', automatisation: 'flow', gestion: 'calendar', quotidien: 'clock',
};

/** The names of the categories of the skills the app ships with. */
const SKILL_CATEGORY: Record<string, string> = {
  productivite: tx('Productivity'), documents: tx('Documents'), recherche: tx('Research'), donnees: tx('Data'),
  code: tx('Coding'), communication: tx('Communication'), design: tx('Design'), automatisation: tx('Automation'),
  gestion: tx('Management'), quotidien: tx('Everyday'),
};

/** The skill stores that already exist for agents: browse what they hold, import the ones wanted. */
function StoresBlock({ query, busy, onImport }: { query: string; busy: boolean; onImport: (raw: string) => void }) {
  const t = useT();
  const [stores, setStores] = useState<{ id: string; name: string; url: string; total: number; error: string | null; skills: { name: string; description: string; folder: string; raw: string }[] }[] | null>(null);
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  // Names already in the person's library: a store skill has a name (frontmatter), the library matches by it.
  const [inLibrary, setInLibrary] = useState<Set<string>>(new Set());
  const [imported, setImported] = useState<Record<string, boolean>>({});
  useEffect(() => { configApi.skillStores().then((r) => setStores(r.stores)).catch(() => setStores([])); }, []);
  const refreshLibrary = () => configApi.skillLibrary()
    .then((r) => setInLibrary(new Set(r.skills.map((s) => String(s.name).trim().toLowerCase()))))
    .catch(() => undefined);
  useEffect(() => { void refreshLibrary(); }, []);
  useEffect(() => { if (busy) return; void refreshLibrary(); }, [busy]);
  if (!stores || stores.length === 0) return null;
  const q = query.trim().toLowerCase();
  return (
    <>
      <section className="sk__section">
        <div className="section-label">{t('Skill stores')}</div>
        <div className="cfg-row__sub">{t('Public collections of skills written for agents. Import the ones you want into your library.')}</div>
      </section>
      {stores.map((st) => {
        const list = q ? st.skills.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)) : st.skills;
        if (st.error) return (
          <section key={st.id} className="sk__section">
            <div className="section-label">{st.name}</div>
            <div className="cfg-row__sub">{st.error}</div>
          </section>
        );
        if (list.length === 0) return null;
        const open = !!unfolded[st.id] || !!q;
        const shown = open ? list : list.slice(0, 8);
        return (
          <section key={st.id} className="sk__section">
            <div className="section-label"><a href={st.url} target="_blank" rel="noreferrer">{st.name}</a> · {list.length}</div>
            <div className="sk-grid">
              {shown.map((s) => {
                const key = s.raw;
                const have = inLibrary.has(s.name.trim().toLowerCase()) || !!imported[key];
                return (
                  <div key={key} className="sk-card">
                    <div className="sk-card__body">
                      <div className="sk-card__name">{s.name}</div>
                      <div className="sk-card__desc">{s.description || s.folder}</div>
                    </div>
                    {have
                      ? <span className="cfg-badge">{t('In your library')}</span>
                      : <button type="button" className="sk-btn" disabled={busy} onClick={() => { setImported((m) => ({ ...m, [key]: true })); onImport(s.raw); }}>{t('Import')}</button>}
                  </div>
                );
              })}
            </div>
            {!q && list.length > 8 && (
              <button type="button" className="btn btn--secondary btn--sm mp__more" onClick={() => setUnfolded((u) => ({ ...u, [st.id]: !open }))}>
                {open ? t('Show less') : t('Show all {n}', { n: list.length })}
              </button>
            )}
          </section>
        );
      })}
    </>
  );
}

/** Skills: the account's own, the ones the app ships with, and the ones imported from a link. */
function SkillsSection() {
  const t = useT();
  const [skills, setSkills] = useState<(LibrarySkill & { source?: string })[] | null>(null);
  const [verified, setVerified] = useState<VerifiedSkill[] | null>(null);
  const [bots, setBots] = useState<{ id: string; name: string; avatarShape?: string; avatarColor?: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [targeting, setTargeting] = useState(false);
  const [botQuery, setBotQuery] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', body: '' });
  const selectAllRef = useRef<HTMLInputElement>(null);
  const mineRef = useRef<HTMLDivElement>(null);

  const load = () => Promise.all([configApi.skillLibrary(), configApi.verifiedSkills()]).then(([lib, ver]) => {
    setSkills(lib.skills); setBots(lib.bots); setVerified(ver.skills);
  });
  useEffect(() => { load().catch((e) => setError((e as Error).message)); }, []);
  // A new search or tab starts a fresh selection, so hidden rows are never added or deleted by mistake.
  useEffect(() => { setPicked([]); setTargeting(false); setNotice(null); setBotQuery(''); }, [query, filter]);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await job(); await load(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const q = query.trim().toLowerCase();
  const mine = (skills ?? []).filter((s) => (filter !== 'imported' || s.source === 'github') && (!q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)));
  const official = (verified ?? []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const looksLikeLink = /^https?:\/\//i.test(query.trim());
  const allSelected = mine.length > 0 && mine.every((s) => picked.includes(s.id));
  useEffect(() => { if (selectAllRef.current) selectAllRef.current.indeterminate = picked.length > 0 && !allSelected; }, [picked, allSelected, mine]);

  const addSelectedTo = async (botId: string, botName: string) => {
    const ids = [...picked];
    if (!ids.length) return;
    await run(async () => {
      await configApi.addLibrarySkills(ids, [botId]);
      setPicked([]);
      setTargeting(false);
      setNotice(t('Added to {bot}', { bot: botName }));
      window.setTimeout(() => setNotice(null), 3200);
    });
  };
  const removeSelected = async () => {
    const ids = [...picked];
    if (!ids.length) return;
    await run(async () => {
      await configApi.deleteLibrarySkills(ids);
      setPicked([]);
    });
  };

  // The whole row is a label: clicking anywhere on it ticks the box. Adding is done in bulk from the toolbar.
  const row = (s: LibrarySkill) => (
    <label key={s.id} className={`sk-row${picked.includes(s.id) ? ' is-picked' : ''}`}>
      <input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} aria-label={s.name} />
      <div className="sk-row__body">
        <div className="sk-row__name">{s.name}</div>
        {s.description && <div className="sk-row__desc">{s.description}</div>}
      </div>
      <div className="sk-row__bots">{s.bots.map((id) => <span key={id} className="sk-chip">{names.get(id) ?? ''}</span>)}</div>
    </label>
  );

  return (
    <>
      <div className="mp-section__head">
        <div>
          <h2 className="mp-section__title">{t('Skills')}</h2>
          <p className="mp-section__sub">{t('Instructions that teach a task or a tool to an agent.')}</p>
        </div>
        <div className="sk-jump">
          <span className="sk-jump__count">{skills ? tn('{n} skill in your library', '{n} skills in your library', skills.length) : ''}</span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setFilter('all'); setQuery(''); window.setTimeout(() => mineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }}>{t('Your skills')}</button>
        </div>
        <div className="segmented" role="tablist" aria-label={t('Skills')}>
          {([['all', t('All')], ['verified', t('Verified')], ['imported', t('Imported')]] as [SkillFilter, string][]).map(([f, label]) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? 'is-active' : ''} onClick={() => setFilter(f)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="sk__bar">
        <input className="text-input sk__search" placeholder={t('Search, or paste a GitHub link')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search, or paste a GitHub link')} />
        <button type="button" className="btn btn--primary btn--sm" onClick={() => setCreating(true)}>{t('Create a skill')}</button>
      </div>
      {looksLikeLink && (
        <div className="sk__bar">
          <span className="cfg-row__sub">{t('This looks like a link.')}</span>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void run(() => configApi.importLibrarySkill(query.trim()).then(() => setQuery('')))}>{t('Import it')}</button>
        </div>
      )}
      {error && <div className="card__error">{error}</div>}
      {skills === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}

      {filter === 'verified' ? (
        official.length === 0 ? <div className="cfg-empty">{t('Nothing matches.')}</div> : (
          Object.entries(official.reduce<Record<string, VerifiedSkill[]>>((acc, sk) => { (acc[sk.category] ??= []).push(sk); return acc; }, {})).map(([cat, list]) => (
            <section key={cat} className="sk__section">
              <div className="section-label">{t(SKILL_CATEGORY[cat] ?? cat)} · {list.length}</div>
              <div className="sk-grid">
                {list.map((sk) => (
                  <div key={sk.id} className="sk-card">
                    <span className="sk-card__icon" aria-hidden><Glyph name={SKILL_GLYPH[sk.category] ?? 'spark'} size={16} /></span>
                    <div className="sk-card__body">
                      <div className="sk-card__name">{sk.name}</div>
                      <div className="sk-card__desc">{sk.description}</div>
                      <details className="sk-card__steps"><summary>{t('Steps')}</summary><pre>{sk.body}</pre></details>
                    </div>
                    {sk.added ? <span className="cfg-badge">{t('In your library')}</span> : <button type="button" className="sk-btn" disabled={busy} onClick={() => void run(() => configApi.addVerifiedSkill(sk.id))}>{t('Add')}</button>}
                  </div>
                ))}
              </div>
            </section>
          ))
        )
      ) : (
        <>
          {skills && mine.length === 0 && (
            <div className="mp-empty">
              <span className="mp-empty__icon"><BookOpen size={18} strokeWidth={1.7} aria-hidden /></span>
              <div className="mp-empty__title">{t('No skill yet.')}</div>
              <div className="mp-empty__sub">{t('A skill teaches a task to an agent. Add one below, or write your own.')}</div>
            </div>
          )}
          {mine.length > 0 && (
            <div className="sk-toolbar">
              <label className="sk__pick">
                <input ref={selectAllRef} type="checkbox" checked={allSelected} onChange={(e) => setPicked(e.target.checked ? mine.map((s) => s.id) : [])} />
                {t('Select all')}
              </label>
              {notice && <span className="sk-toolbar__ok" role="status">{notice}</span>}
              {picked.length > 0 ? (
                <>
                  <span className="sk-toolbar__count">{tn('{n} skill selected', '{n} skills selected', picked.length)}</span>
                  <span className="sk-toolbar__spacer" />
                  <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => { setBotQuery(''); setTargeting(true); }}>{t('Add to')}…</button>
                  <button type="button" className="sk-btn" disabled={busy} onClick={() => void removeSelected()}>{t('Delete selected')}</button>
                </>
              ) : (
                <span className="sk-toolbar__hint">{t('Tick skills, then add them to a Bot.')}</span>
              )}
            </div>
          )}
          {skills && mine.filter((s) => s.bots.length === 0).length > 0 && (
            <section className="sk__section">
              <div className="section-label">{t('On no agent')} · {mine.filter((s) => s.bots.length === 0).length}</div>
              {mine.filter((s) => s.bots.length === 0).map(row)}
            </section>
          )}
          {skills !== null && <section className="sk__section" ref={mineRef}>
            <div className="section-label">{t('Your skills')} · {mine.filter((s) => s.bots.length > 0).length}</div>
            {mine.filter((s) => s.bots.length > 0).length === 0
              ? <div className="cfg-row__sub">{t('No skill is on a Bot yet. Tick skills above and choose “Add to…”.')}</div>
              : mine.filter((s) => s.bots.length > 0).map(row)}
          </section>}
        </>
      )}
      <StoresBlock query={query} busy={busy} onImport={(raw) => void run(() => configApi.importLibrarySkill(raw))} />
      {targeting && (
        <Modal onClose={() => setTargeting(false)} className="sk-modal sk-modal--pick" label={t('Add to a Bot')}>
          <div className="modal__header sk-pick__header">
            <div className="sk-pick__titles">
              <div className="modal__title">{t('Add to a Bot')}</div>
              <div className="sk-pick__sub">{t('Choose the Bot that receives the selected skills.')}</div>
            </div>
            <span className="sk-pick__count">{tn('{n} skill selected', '{n} skills selected', picked.length)}</span>
            <button type="button" className="modal__close" onClick={() => setTargeting(false)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          {bots.length > 5 && (
            <div className="sk-pick__search">
              <input className="text-input" placeholder={t('Search for a Bot')} value={botQuery} onChange={(e) => setBotQuery(e.target.value)} aria-label={t('Search for a Bot')} autoFocus />
            </div>
          )}
          <div className="sk-botpick">
            {bots.length === 0 && <div className="cfg-empty">{t('No Bot yet.')}</div>}
            {bots.length > 0 && bots.filter((b) => !botQuery.trim() || b.name.toLowerCase().includes(botQuery.trim().toLowerCase())).length === 0 && (
              <div className="cfg-empty">{t('No Bot matches.')}</div>
            )}
            {bots.filter((b) => !botQuery.trim() || b.name.toLowerCase().includes(botQuery.trim().toLowerCase())).map((b) => {
              const selected = (skills ?? []).filter((s) => picked.includes(s.id));
              const already = selected.filter((s) => s.bots.includes(b.id)).length;
              const adding = selected.length - already;
              return (
                <button key={b.id} type="button" className="sk-botpick__row" disabled={busy || adding === 0} onClick={() => void addSelectedTo(b.id, b.name)}>
                  <BotAvatar shape={(b.avatarShape ?? 'disc') as Bot['avatarShape']} color={(b.avatarColor ?? 'blue') as Bot['avatarColor']} size={36} />
                  <span className="sk-botpick__text">
                    <span className="sk-botpick__name">{b.name}</span>
                    {already > 0 && <span className="sk-botpick__meta">{t('Already on this Bot: {n}', { n: already })}</span>}
                  </span>
                  <span className="sk-botpick__go">{adding === 0 ? t('Nothing to add') : t('Add {n}', { n: adding })}</span>
                </button>
              );
            })}
          </div>
        </Modal>
      )}
      {creating && (
        <Modal onClose={() => setCreating(false)} className="sk-modal" label={t('Create a skill')}>
          <div className="modal__header">
            <div className="modal__title">{t('Create a skill')}</div>
            <button type="button" className="modal__close" onClick={() => setCreating(false)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          <div className="sk-form">
            {error && <div className="card__error">{error}</div>}
            <input className="text-input" placeholder={t('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label={t('Name')} />
            <input className="text-input" placeholder={t('Description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} aria-label={t('Description')} />
            <textarea className="text-input sk-form__body" placeholder={t('Steps')} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} aria-label={t('Steps')} rows={8} />
          </div>
          <div className="modal__footer">
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(false)}>{t('Cancel')}</button>
            <button type="button" className="btn btn--primary btn--sm" disabled={busy || !form.name.trim() || !form.body.trim()} onClick={() => void run(() => configApi.createLibrarySkill(form).then(() => { setCreating(false); setForm({ name: '', description: '', body: '' }); }))}>{t('Save')}</button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** The connected apps, with the ones closed to every Bot marked. */
function ConnectedApps({ onOpen }: { onOpen: (slug: string) => void }) {
  const t = useT();
  const version = useStore((s) => s.connectionsVersion);
  const [apps, setApps] = useState<(Toolkit & { closed?: boolean })[]>([]);
  useEffect(() => {
    let alive = true;
    api.apps().then((r) => { if (alive) setApps((r as { connectedApps?: (Toolkit & { closed?: boolean })[] }).connectedApps ?? []); }).catch(() => { if (alive) setApps([]); });
    return () => { alive = false; };
  }, [version]);
  if (!apps.length) return null;
  return (
    <div className="mp-nav__group">
      <div className="mp-nav__label">{t('Your apps')}</div>
      {apps.map((a) => (
        <button key={a.slug} type="button" className="mp-nav__item" onClick={() => onOpen(a.slug)}>
          <ToolkitLogo name={a.name} logo={a.logo} size={18} radius={5} />
          <span className="mp-nav__text">{a.name}</span>
        </button>
      ))}
    </div>
  );
}

/** The Marketplace: apps, ready-made agents and skills in one place. */
export function MarketplaceView() {
  const t = useT();
  const [section, setSection] = useState<Section>('agents');
  const view = useConfigUI((s) => s.view);
  useEffect(() => { if (view === 'skills') setSection('skills'); }, [view]);

  return (
    <main className="chat tasks-view mp">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Marketplace')}</div>
      </header>
      <div className="mp__body">
        <nav className="mp-nav" aria-label={t('Marketplace')}>
          {([['apps', t('Apps'), LayoutGrid], ['agents', t('Agents'), BotIcon], ['skills', t('Skills'), BookOpen], ['teams', t('Teams'), Users]] as [Section, string, typeof LayoutGrid][]).map(([id, label, Icon]) => (
            <button key={id} type="button" className={`mp-nav__item${section === id ? ' is-active' : ''}`} onClick={() => setSection(id)} aria-current={section === id || undefined}>
              <Icon size={17} strokeWidth={1.7} aria-hidden />
              <span className="mp-nav__text">{label}</span>
            </button>
          ))}
          <ConnectedApps onOpen={() => setSection('apps')} />
        </nav>
        <div className="tasks-view__scroll mp__main">
          <div className="mp__inner">
            {section === 'apps' && (
              <>
                <div className="mp-section__head">
                  <div>
                    <h2 className="mp-section__title">{t('Apps')}</h2>
                    <p className="mp-section__sub">{t('The services your Bots can act in for you.')}</p>
                  </div>
                </div>
                <AppsBrowser />
              </>
            )}
            {section === 'agents' && <AgentsSection />}
            {section === 'skills' && <SkillsSection />}
            {section === 'teams' && <TeamsSection />}
          </div>
        </div>
      </div>
    </main>
  );
}

/** Sidebar entry for the Marketplace view. */
export function MarketplaceIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'marketplace' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'marketplace' ? 'chat' : 'marketplace')} title={t('Marketplace')} aria-pressed={view === 'marketplace'}>
      <span className="sidebar-island__icon"><SideIcon name="marketplace" /></span>
      <span className="sidebar-island__label">{t('Marketplace')}</span>
    </button>
  );
}
