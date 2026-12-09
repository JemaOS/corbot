import { useEffect, useState } from 'react';
import type { Bot, Row } from '@shared/types';
import { api } from '../lib/api';
import { useT } from '../i18n';
import { useStore } from '../store';
import '../styles/config.css';

/** What the conversation is waiting for, oldest first. */
type Item =
  | { kind: 'approval'; seq: number; approvalId: string; title: string; detail: string }
  | { kind: 'question'; seq: number; question: string; options: string[] }
  | { kind: 'connect'; seq: number; toolkitName: string; reason: string };

function pendingItems(rows: Row[]): Item[] {
  const out: Item[] = [];
  for (const r of rows) {
    const b = r.body;
    if (r.kind !== 'card' || b.type !== 'card' || b.status !== 'pending') continue;
    if (b.card === 'approval') out.push({ kind: 'approval', seq: r.seq, approvalId: b.approvalId, title: b.title, detail: b.detail });
    else if (b.card === 'question') out.push({ kind: 'question', seq: r.seq, question: b.question, options: b.options });
    else if (b.card === 'connect') out.push({ kind: 'connect', seq: r.seq, toolkitName: b.toolkitName, reason: b.reason });
  }
  return out.sort((x, y) => x.seq - y.seq);
}

/**
 * One card above the composer holds whatever the conversation is waiting for: a question, an approval,
 * an app to connect. It answers the oldest first, with a button or with the number keys when the
 * composer is not focused, so an answer takes one keystroke.
 */
export function AttentionBar({ bot }: { bot: Bot }) {
  const t = useT();
  const transcript = useStore((s) => s.transcripts[bot.id]);
  const [busy, setBusy] = useState(false);
  const items = transcript ? pendingItems(Object.values(transcript.bySeq)) : [];
  const first = items[0];

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    try { await job(); } catch { /* the card stays and can be answered again */ }
    setBusy(false);
  };

  const actions: (() => void)[] = !first ? [] : first.kind === 'approval'
    ? [
      () => void run(() => api.approve(first.approvalId, 'allow')),
      () => void run(() => api.approve(first.approvalId, 'always')),
      () => void run(() => api.approve(first.approvalId, 'deny')),
    ]
    : first.kind === 'question'
      ? first.options.map((o) => () => void run(() => api.answer(bot.id, first.seq, o)))
      : [() => void run(() => api.dismiss(bot.id, first.seq))];

  useEffect(() => {
    if (!first || busy) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > actions.length) return;
      e.preventDefault();
      actions[n - 1]();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!first) return null;

  return (
    <div className="attn" role="group" aria-label={t('Waiting for you')}>
      <div className="attn__head">
        <span className="attn__label">{t('Waiting for you')}</span>
        {items.length > 1 && <span className="attn__more">{t('and {n} more', { n: items.length - 1 })}</span>}
      </div>
      <div className="attn__body">
        {first.kind === 'approval' && (
          <>
            <div className="attn__title">{first.title}</div>
            {first.detail && <pre className="attn__detail">{first.detail}</pre>}
          </>
        )}
        {first.kind === 'question' && <div className="attn__title">{first.question}</div>}
        {first.kind === 'connect' && (
          <>
            <div className="attn__title">{first.toolkitName}</div>
            <div className="attn__detail">{first.reason}</div>
          </>
        )}
      </div>
      <div className="attn__actions">
        {first.kind === 'approval' && (
          <>
            <button type="button" className="attn__btn attn__btn--primary" onClick={actions[0]} disabled={busy}><kbd>1</kbd> {t('Allow')}</button>
            <button type="button" className="attn__btn" onClick={actions[1]} disabled={busy}><kbd>2</kbd> {t('Always allow')}</button>
            <button type="button" className="attn__btn" onClick={actions[2]} disabled={busy}><kbd>3</kbd> {t('Deny')}</button>
          </>
        )}
        {first.kind === 'question' && first.options.map((o, i) => (
          <button key={o} type="button" className="attn__btn" onClick={actions[i]} disabled={busy}><kbd>{i + 1}</kbd> {o}</button>
        ))}
        {first.kind === 'connect' && (
          <button type="button" className="attn__btn" onClick={actions[0]} disabled={busy}><kbd>1</kbd> {t('Skip')}</button>
        )}
      </div>
    </div>
  );
}
