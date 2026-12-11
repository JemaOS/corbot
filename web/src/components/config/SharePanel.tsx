import { useCallback, useEffect, useState } from 'react';
import type { Bot } from '@shared/types';
import { configApi } from '../../lib/configApi';
import { useT } from '../../i18n';
import { ConfirmButton } from './ui';

/**
 * Sharing a Bot: a link that gives someone else access, and who already has it. Shown to the owner,
 * in the Bot's settings and behind the Share button of the conversation.
 */
export function SharePanel({ bot }: { bot: Bot }) {
  const t = useT();
  const [data, setData] = useState<{ shares: { id: string; email: string; name: string }[]; invites: { id: string; expiresAt: number }[] } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => { configApi.shares(bot.id).then(setData).catch(() => setData({ shares: [], invites: [] })); }, [bot.id]);
  useEffect(() => { load(); }, [load]);

  const invite = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await configApi.createInvite(bot.id);
      setLink(`${location.origin}/?invite=${r.token}`);
      load();
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); }
  };

  const shares = data?.shares ?? [];
  const invites = data?.invites ?? [];
  return (
    <div className="cfg-card">
      <div className="cfg-row">
        <div className="cfg-row__text">
          <div className="cfg-row__title">{t('Let someone else work with this Bot')}</div>
          <div className="cfg-row__sub">{t('They get their own account on this Corbot and see only this Bot. They can talk to it, answer what it asks and watch its screen; its settings, apps and keys stay yours.')}</div>
        </div>
        <button type="button" className="cfg-btn cfg-btn--secondary" disabled={busy} onClick={invite}>{busy ? t('Creating…') : t('Create an invitation')}</button>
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
      {shares.map((s) => (
        <div key={s.id} className="cfg-row">
          <div className="cfg-row__text">
            <div className="cfg-row__title">{s.name || s.email}</div>
            <div className="cfg-row__sub">{s.email}</div>
          </div>
          <ConfirmButton className="cfg-btn cfg-btn--secondary" confirmLabel={t('Remove')} onConfirm={async () => { await configApi.revokeShare(bot.id, s.id); load(); }}>{t('Remove')}</ConfirmButton>
        </div>
      ))}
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
  );
}
