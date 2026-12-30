import { useCallback, useEffect, useRef, useState } from 'react';
import { NavButton } from '../NavButton';
import { api, type MailFolder, type MailMessage, type MailSummary } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { locale, tx, useT } from '../../i18n';
import { useStore } from '../../store';
import { ChevronLeft, Inbox, Mail, PenSquare, RefreshCw, Send, Star } from 'lucide-react';
import '../../styles/config.css';

const FOLDER_LABEL: Record<string, string> = {
  INBOX: tx('Inbox'), UNREAD: tx('Unread'), STARRED: tx('Starred'), SENT: tx('Sent'), DRAFT: tx('Drafts'), ARCHIVE: tx('Archive'), TRASH: tx('Trash'),
};
const when = (t: number) => (Date.now() - t < 86_400_000
  ? new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(t))
  : new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(new Date(t)));
const full = (t: number) => new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t));
const initials = (name: string) => (name.replace(/[^A-Za-zÀ-ÿ0-9 ]/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?');
const hue = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
/** The preview is often the subject again: showing it twice says nothing. */
const preview = (m: MailSummary) => {
  const snippet = (m.snippet ?? '').trim();
  const subject = (m.subject ?? '').trim().toLowerCase();
  return !snippet || snippet.toLowerCase().startsWith(subject) ? '' : snippet;
};

/** What was last seen of a folder stays at hand: opening the mailbox shows it at once and refreshes behind it. */
const seenLists = new Map<string, MailSummary[]>();
const keyOf = (folder: string, query: string) => `${folder}|${query}`;

/** Full Mail view in the main column: folders, the messages of one folder, and the message itself. */
export function MailView() {
  const t = useT();
  const setModal = useStore((s) => s.setModal);
  const [folders, setFolders] = useState<MailFolder[]>([]);
  const [folder, setFolder] = useState('INBOX');
  const [list, setList] = useState<MailSummary[] | null>(() => seenLists.get(keyOf('INBOX', '')) ?? null);
  const [open, setOpen] = useState<MailMessage | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [needsConnect, setNeedsConnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState('');
  const [composing, setComposing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [draft, setDraft] = useState({ to: '', subject: '', body: '' });
  const [frameHeight, setFrameHeight] = useState(320);
  const frame = useRef<HTMLIFrameElement | null>(null);
  /** What was already opened stays at hand: coming back to a message does not wait for the provider. */
  const opened = useRef(new Map<string, MailMessage>());
  const pending = useRef(new Map<string, Promise<MailMessage>>());

  /** One in-flight request per message: hovering, prefetching and clicking share it. */
  const fetchMessage = useCallback((id: string): Promise<MailMessage> => {
    const known = opened.current.get(id);
    if (known) return Promise.resolve(known);
    const inFlight = pending.current.get(id);
    if (inFlight) return inFlight;
    const p = api.mailMessage(id).then((r) => { opened.current.set(id, r.message); return r.message; }).finally(() => pending.current.delete(id));
    pending.current.set(id, p);
    return p;
  }, []);

  const loadList = useCallback((fresh = false) => {
    setError(null);
    const key = keyOf(folder, query);
    if (!fresh) setList(seenLists.get(key) ?? null);
    api.mailMessages(folder, query, fresh).then((r) => {
      seenLists.set(key, r.messages);
      setList(r.messages);
      setNeedsConnect(false);
      // Opening the newest messages is what people do first: warm them while they read the list.
      r.messages.slice(0, 3).forEach((m) => { if (!opened.current.has(m.id)) void fetchMessage(m.id).catch(() => {}); });
    }).catch((e) => {
      const msg = (e as Error).message;
      if (/No mail account/.test(msg)) { setNeedsConnect(true); setList([]); } else { setError(msg); setList((cur) => cur ?? []); }
    });
  }, [folder, query, fetchMessage]);

  useEffect(() => { api.mailFolders().then((r) => setFolders(r.folders)).catch(() => setNeedsConnect(true)); }, []);
  useEffect(() => { loadList(); }, [loadList]);

  /** A message is as tall as what it holds, so the reader scrolls once instead of twice. */
  const fitFrame = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const h = Math.max(doc.documentElement?.scrollHeight ?? 0, doc.body?.scrollHeight ?? 0);
    if (h > 0) setFrameHeight(h);
  }, []);
  useEffect(() => {
    if (!open?.html) return;
    setFrameHeight(320);
    fitFrame();
    const timers = [100, 300, 900, 2500].map((ms) => setTimeout(fitFrame, ms));
    let observer: ResizeObserver | null = null;
    const attach = () => {
      const doc = frame.current?.contentDocument;
      if (!doc || typeof ResizeObserver === 'undefined') return;
      observer?.disconnect();
      observer = new ResizeObserver(() => fitFrame());
      if (doc.documentElement) observer.observe(doc.documentElement);
      if (doc.body) observer.observe(doc.body);
    };
    attach();
    addEventListener('resize', fitFrame);
    return () => { timers.forEach(clearTimeout); removeEventListener('resize', fitFrame); observer?.disconnect(); };
  }, [open?.id, open?.html, fitFrame]);

  const markRead = (m: MailSummary) => {
    if (!m.unread) return;
    api.mailMarkRead(m.id, m.threadId).catch(() => {});
    setList((cur) => (cur ?? []).map((x) => (x.id === m.id ? { ...x, unread: false } : x)));
  };
  const openMessage = (m: MailSummary) => {
    setComposing(false);
    setReply('');
    markRead(m);
    const known = opened.current.get(m.id);
    if (known) { setOpening(false); setOpen(known); return; }
    setOpening(true);
    setOpen(null);
    fetchMessage(m.id).then((message) => setOpen(message)).catch((e) => setError((e as Error).message)).finally(() => setOpening(false));
  };
  const send = async () => {
    if (!open || !reply.trim()) return;
    setBusy(true);
    try { await api.mailSend({ to: open.from, body: reply, threadId: open.threadId, subject: open.subject }); setReply(''); loadList(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const sendNew = async () => {
    if (!draft.to.trim() || !draft.body.trim()) return;
    setBusy(true);
    try { await api.mailSend(draft); setComposing(false); setDraft({ to: '', subject: '', body: '' }); loadList(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  if (needsConnect) {
    return (
      <main className="chat tasks-view">
        <header className="tasks-view__header"><NavButton /><div className="tasks-view__title">{t('Mail')}</div></header>
        <div className="tasks-view__scroll">
          <div className="ml__empty">
            <span className="ml__empty-icon"><Mail size={22} strokeWidth={1.6} aria-hidden /></span>
            <div className="ml__empty-title">{t('No mail account is connected')}</div>
            <div className="ml__empty-sub">{t('Connect Gmail in the apps, then come back: your messages will be here.')}</div>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => setModal('apps')}>{t('Connect apps')}</button>
          </div>
        </div>
      </main>
    );
  }

  // On a phone the mailbox shows one pane at a time: the list, or the message that was opened.
  const pane = !!open || composing || opening;

  return (
    <main className={`chat tasks-view ml${pane ? ' has-open' : ''}`}>
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Mail')}</div>
        <div className="ml__tools">
          <button type="button" className="ml__tool" onClick={() => { setComposing(true); setOpen(null); }} aria-label={t('New email')} title={t('New email')}><PenSquare size={17} strokeWidth={1.7} aria-hidden /></button>
          <button type="button" className="ml__tool" onClick={() => loadList(true)} aria-label={t('Refresh')} title={t('Refresh')}><RefreshCw size={17} strokeWidth={1.7} aria-hidden /></button>
        </div>
      </header>
      <div className="ml__body">
        <nav className="ml__folders" aria-label={t('Mail')}>
          {folders.map((f) => (
            <button key={f.id} type="button" className={`ml__folder${folder === f.id ? ' is-active' : ''}`} onClick={() => { setFolder(f.id); setOpen(null); setComposing(false); }}>
              {f.id === 'INBOX' ? <Inbox size={15} strokeWidth={1.7} aria-hidden /> : f.id === 'STARRED' ? <Star size={15} strokeWidth={1.7} aria-hidden /> : f.id === 'SENT' ? <Send size={15} strokeWidth={1.7} aria-hidden /> : <Mail size={15} strokeWidth={1.7} aria-hidden />}
              <span>{t(FOLDER_LABEL[f.id] ?? f.label)}</span>
            </button>
          ))}
        </nav>

        <div className="ml__list">
          <div className="ml__search">
            <input className="text-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search mail')} aria-label={t('Search mail')} />
          </div>
          {error && <div className="card__error">{error}</div>}
          {list === null && <div className="cfg-empty cfg-empty--flat">{t('Loading…')}</div>}
          {list && list.length === 0 && !error && <div className="cfg-empty cfg-empty--flat">{t('Nothing here.')}</div>}
          {list?.map((m) => (
            <button key={m.id} type="button" className={`ml-item${m.unread ? ' is-unread' : ''}${open?.id === m.id ? ' is-open' : ''}`} onClick={() => openMessage(m)} onMouseEnter={() => { if (!opened.current.has(m.id)) void fetchMessage(m.id).catch(() => {}); }}>
              <span className="ml-item__avatar" style={{ background: `hsl(${hue(m.from)} 45% 42%)` }} aria-hidden>{initials(m.from)}</span>
              <span className="ml-item__body">
                <span className="ml-item__top">
                  <span className="ml-item__from">{m.from || t('Unknown sender')}</span>
                  <span className="ml-item__time">{m.at ? when(m.at) : ''}</span>
                </span>
                <span className="ml-item__subject">{m.subject}</span>
                {preview(m) && <span className="ml-item__snippet">{m.snippet}</span>}
              </span>
            </button>
          ))}
        </div>

        <div className="ml__reader">
          {composing ? (
            <div className="ml-compose">
              <div className="ml-compose__title">{t('New email')}</div>
              <input className="text-input" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} placeholder={t('To')} aria-label={t('To')} />
              <input className="text-input" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} placeholder={t('Subject')} aria-label={t('Subject')} />
              <textarea className="text-input ml-compose__body" rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder={t('Your message')} aria-label={t('Your message')} />
              <div className="ml-compose__actions">
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setComposing(false)}>{t('Cancel')}</button>
                <button type="button" className="btn btn--primary btn--sm" onClick={sendNew} disabled={busy || !draft.to.trim() || !draft.body.trim()}>{t('Send')}</button>
              </div>
            </div>
          ) : open ? (
            <>
              <div className="ml-reader__head">
                <button type="button" className="ml-reader__back" onClick={() => { setOpen(null); setOpening(false); }}>
                  <ChevronLeft size={18} strokeWidth={1.8} aria-hidden />
                  <span>{t('Back to the list')}</span>
                </button>
                <div className="ml-reader__subject">{open.subject}</div>
                <div className="ml-reader__meta">
                  <span className="ml-item__avatar" style={{ background: `hsl(${hue(open.from)} 45% 42%)` }} aria-hidden>{initials(open.from)}</span>
                  <span className="ml-reader__who"><b>{open.from}</b><span>{open.to ? `${t('to')} ${open.to}` : ''}</span></span>
                  <span className="ml-reader__date">{open.at ? full(open.at) : ''}</span>
                </div>
              </div>
              <div className="ml-reader__body">
                {open.html
                  ? <iframe ref={frame} className="ml-reader__html" title={open.subject} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={open.html} style={{ height: frameHeight }} onLoad={fitFrame} />
                  : <pre className="ml-reader__text">{open.body || open.snippet}</pre>}
                {open.attachments?.length > 0 && (
                  <div className="ml-attachments">
                    <div className="section-label">{t('Attachments')} · {open.attachments.length}</div>
                    {open.attachments.map((a) => (
                      <div key={a.name} className="ml-attachment">
                        <span className="ml-attachment__name">{a.name}</span>
                        <span className="ml-attachment__meta">{a.size ? `${Math.max(1, Math.round(a.size / 1024))} kB` : ''}{a.type ? ` · ${a.type.split('/')[1] ?? a.type}` : ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="ml-reply">
                <textarea className="text-input ml-reply__input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={t('Reply')} aria-label={t('Reply')} />
                <button type="button" className="btn btn--primary btn--sm" onClick={send} disabled={busy || !reply.trim()}>{t('Send')}</button>
              </div>
            </>
          ) : opening ? (
            <div className="cfg-empty cfg-empty--flat">{t('Loading…')}</div>
          ) : (
            <div className="cfg-empty cfg-empty--flat">{t('Choose a message.')}</div>
          )}
        </div>
      </div>
    </main>
  );
}

/** Sidebar entry for the Mail view. */
export function MailIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'mail' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'mail' ? 'chat' : 'mail')} title={t('Mail')} aria-pressed={view === 'mail'}>
      <span className="sidebar-island__icon"><Mail size={18} strokeWidth={1.7} aria-hidden /></span>
      <span className="sidebar-island__label">{t('Mail')}</span>
    </button>
  );
}
