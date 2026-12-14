import { useCallback, useEffect, useState } from 'react';
import type { Bot } from '@shared/types';
import { configApi } from '../../lib/configApi';
import { tx, useT } from '../../i18n';
import { ConfirmButton, Segmented } from './ui';

type Share = { id: string; userId: string; email: string; name: string; role: string; quota: number; spent: number };
type Invite = { id: string; role: string; expiresAt: number };
type Line = { id: string; action: string; detail: string; createdAt: number; email: string | null; name: string | null };

/** What was done to the Bot, in words. */
const ACTIONS: Record<string, string> = {
  approval: tx('Approval'), settings: tx('Settings'), invite: tx('Invitation'), revoke: tx('Access removed'),
  joined: tx('Joined'), quota: tx('Allowance'), 'message deleted': tx('Message deleted'),
};
const ROLES = [
  { value: 'collaborator' as const, label: tx('Collaborator') },
  { value: 'admin' as const, label: tx('Administrator') },
];
const ROLE_HINT: Record<string, string> = {
  collaborator: tx('Talks to the Bot, answers what it asks and watches its screen.'),
  admin: tx('Also sets it up: instructions, skills, routines and conversations.'),
};

/**
 * Sharing a Bot: a link that gives someone else access, who already has it, what each may spend,
 * and what was done. Shown to the owner, in the Bot's settings and behind the Share button.
 */
export function SharePanel({ bot }: { bot: Bot }) {
  const t = useT();
  const [data, setData] = useState<{ shares: Share[]; invites: Invite[]; audit: Line[] } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [role, setRole] = useState<'collaborator' | 'admin'>('collaborator');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    configApi.shares(bot.id).then((r) => { setData(r); setDraft({}); }).catch(() => setData({ shares: [], invites: [], audit: [] }));
  }, [bot.id]);
  useEffect(() => { load(); }, [load]);

  const invite = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await configApi.createInvite(bot.id, role);
      setLink(`${location.origin}/?invite=${r.token}`);
      load();
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); }
  };

  const shares = data?.shares ?? [];
  const invites = data?.invites ?? [];
  const lines = data?.audit ?? [];
  return (
    <>
      <div className="cfg-card">
        <div className="cfg-row">
          <div className="cfg-row__text">
            <div className="cfg-row__title">{t('Let someone else work with this Bot')}</div>
            <div className="cfg-row__sub">{t('They get their own account on this Corbot and see only this Bot. Its settings, apps and keys stay yours.')}</div>
          </div>
          <button type="button" className="cfg-btn cfg-btn--secondary" disabled={busy} onClick={invite}>{busy ? t('Creating…') : t('Create an invitation')}</button>
        </div>
        <div className="cfg-row">
          <div className="cfg-row__text">
            <div className="cfg-row__title">{t('What they may do')}</div>
            <div className="cfg-row__sub">{ROLE_HINT[role]}</div>
          </div>
          <Segmented label={t('What they may do')} value={role} options={ROLES.map((o) => ({ value: o.value, label: t(o.label) }))} onChange={(v) => setRole(v as 'collaborator' | 'admin')} />
        </div>
        {link && (
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Invitation link')}</div>
              <div className="cfg-row__sub"><code className="cfg-code">{link}</code></div>
              <div className="cfg-row__sub">{t('Send it to the person: it works once, for seven days.')}</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => navigator.clipboard?.writeText(link).then(() => setNote(t('Link copied'))).catch(() => {})}>{t('Copy')}</button>
          </div>
        )}
        {shares.map((s) => {
          const value = draft[s.id] ?? (s.quota ? String(s.quota) : '');
          const changed = (draft[s.id] ?? (s.quota ? String(s.quota) : '')) !== (s.quota ? String(s.quota) : '');
          return (
            <div key={s.id} className="cfg-row cfg-row--stack">
              <div className="cfg-row__text">
                <div className="cfg-row__title">{s.name || s.email} · {s.role === 'admin' ? t('Administrator') : t('Collaborator')}</div>
                <div className="cfg-row__sub">{s.email}</div>
              </div>
              <div className="cfg-row__actions">
                <label className="cfg-inline-label" htmlFor={`quota-${s.id}`}>{t('Monthly allowance')}</label>
                <input
                  id={`quota-${s.id}`} className="text-input cfg-inline-input" inputMode="numeric" placeholder={t('No limit')} value={value}
                  onChange={(e) => setDraft((d) => ({ ...d, [s.id]: e.target.value.replace(/[^\d]/g, '') }))}
                />
                <span className="cfg-row__sub">{t('tokens per month')} · {t('used {n}', { n: s.spent.toLocaleString() })}</span>
                {changed && (
                  <button type="button" className="cfg-btn cfg-btn--secondary" onClick={async () => { await configApi.setQuota(bot.id, s.id, Number(value) || 0); load(); }}>{t('Save')}</button>
                )}
                <ConfirmButton className="cfg-btn cfg-btn--secondary" confirmLabel={t('Remove')} onConfirm={async () => { await configApi.revokeShare(bot.id, s.id); load(); }}>{t('Remove')}</ConfirmButton>
              </div>
            </div>
          );
        })}
        {invites.map((i) => (
          <div key={i.id} className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Invitation waiting')}</div>
              <div className="cfg-row__sub">{t('Expires {date}', { date: new Date(i.expiresAt).toLocaleDateString() })}</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--secondary" onClick={async () => { await configApi.revokeInvite(bot.id, i.id); setLink(null); load(); }}>{t('Cancel')}</button>
          </div>
        ))}
        {note && <div className="cfg-row"><div className="cfg-row__sub">{note}</div></div>}
      </div>
      {lines.length > 0 && (
        <div className="cfg-card share-audit">
          <div className="cfg-row">
            <div className="cfg-row__text"><div className="cfg-row__title">{t('Recent activity')}</div></div>
            <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={async () => { await configApi.clearActivity(bot.id).catch(() => {}); load(); }}>{t('Clear all')}</button>
          </div>
          {lines.slice(0, 12).map((l) => (
            <div key={l.id} className="cfg-row">
              <div className="cfg-row__text">
                <div className="cfg-row__title">{l.name || l.email || '—'} · {ACTIONS[l.action] ?? l.action}</div>
                <div className="cfg-row__sub">{l.detail}</div>
              </div>
              <span className="cfg-row__sub">{new Date(l.createdAt).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
