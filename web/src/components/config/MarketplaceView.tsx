import { useEffect, useMemo, useState } from 'react';
import type { AgentTemplate, AgentTemplateSummary, Bot } from '@shared/types';
import { NavButton } from '../NavButton';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { BotAvatar } from '../../avatar/BotAvatar';
import { api } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { tn, tx, useT } from '../../i18n';
import { useStore } from '../../store';
import { Glyph } from './glyphs';
import '../../styles/config.css';

/** Section titles of the list: English sentences, translated where they are shown. */
const CATEGORY_LABEL: Record<string, string> = {
  productivity: tx('Productivity'),
  documents: tx('Documents'),
  design: tx('Design'),
  research: tx('Research'),
  'data-analytics': tx('Data and analysis'),
  automation: tx('Automation'),
  coding: tx('Coding'),
  other: tx('Other'),
};

type Filter = 'all' | 'verified' | 'public';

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

/** Full Marketplace view in the main column (sidebar → Marketplace). */
export function MarketplaceView() {
  const t = useT();
  const catalog = useCatalog();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<string | null>(null);

  const sections = useMemo(() => {
    const all = catalog?.agents ?? [];
    const q = query.trim().toLowerCase();
    const matches = all.filter((a) => {
      if (filter === 'verified' && !a.verified) return false;
      if (filter === 'public' && a.verified) return false;
      if (!q) return true;
      return a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q) || a.author.toLowerCase().includes(q);
    });
    // A search or a filter shows one flat list; the whole catalog keeps its sections.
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
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Marketplace')}</div>
        <div className="segmented" role="tablist" aria-label={t('Marketplace')}>
          {([['all', t('All')], ['verified', t('Verified')], ['public', t('Public')]] as [Filter, string][]).map(([f, label]) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? 'is-active' : ''} onClick={() => setFilter(f)}>{label}</button>
          ))}
        </div>
      </header>
      <div className="tasks-view__scroll">
        <div className="mp__inner">
          <p className="mp__sub">{t('Ready-made agents with their own instructions and skills.')}</p>
          <input className="text-input mp__search" placeholder={t('Search')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search')} />
          {catalog === null ? (
            <div className="cfg-empty">{t('Loading…')}</div>
          ) : sections.length === 0 ? (
            <div className="cfg-empty">{t('No agent matches your search.')}</div>
          ) : (
            sections.map((s) => (
              <section key={s.title} className="mp__section">
                <div className="section-label">{s.title}</div>
                <div className="mp-grid">{s.items.map((a) => <AgentCard key={a.id} agent={a} onAdd={setOpenId} />)}</div>
              </section>
            ))
          )}
        </div>
      </div>
      {openId && <AgentDialog id={openId} onClose={() => setOpenId(null)} onAdded={onAdded} />}
    </main>
  );
}

/** Sidebar entry for the Marketplace view. */
export function MarketplaceIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'marketplace' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'marketplace' ? 'chat' : 'marketplace')} title={t('Marketplace')} aria-pressed={view === 'marketplace'}>
      <span className="sidebar-island__icon"><Glyph name="store" size={18} /></span>
      <span className="sidebar-island__label">{t('Marketplace')}</span>
    </button>
  );
}
