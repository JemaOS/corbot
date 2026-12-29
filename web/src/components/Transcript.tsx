import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Bot, LiveState, MessageBody, Row, ToolCallBody } from '@shared/types';
import { BotAvatar, BotAvatarFor } from '../avatar/BotAvatar';
import { isWaitingForYou, serverLabel, serverText } from '../lib/phrases';
import { clock, dividerLabel, duration } from '../lib/time';
import { fileSize } from '../lib/files';
import { locale, tn, tx, useT } from '../i18n';
import { api } from '../lib/api';
import { useStore, type RowMeta } from '../store';
import { ThinkingBlock } from './ActivityLine';
import { CardRow } from './cards/Cards';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { HtmlFileArtifact } from './HtmlArtifact';
import { Modal } from './modals/Modal';
import { AnchoredMenu, anchorOf, type Anchor } from './AnchoredMenu';
import { ThreadTabs } from './ThreadTabs';
import { previewVoice } from '../voice/call';

type Item =
  | { kind: 'divider'; key: string; ts: number }
  | { kind: 'group'; key: string; side: 'left' | 'right'; from?: MessageBody['from']; rows: Row[] }
  | { kind: 'steps'; key: string; rows: Row[]; /** Row timestamps just before and just after the run of steps. */ startTs: number | null; endTs: number | null }
  | { kind: 'row'; key: string; row: Row };

const dayOf = (ts: number) => new Date(ts).toDateString();
const GROUP_GAP = 5 * 60 * 1000;

/** Turns rows into render items: date dividers, grouped bubbles, collapsed tool-call steps, cards, events. */
function buildItems(rows: Row[]): Item[] {
  const items: Item[] = [];
  let prevTs = 0;
  for (const row of rows) {
    if (!prevTs || dayOf(row.createdAt) !== dayOf(prevTs)) items.push({ kind: 'divider', key: `d${row.seq}`, ts: row.createdAt });
    const before = prevTs;
    prevTs = row.createdAt;
    const last = items[items.length - 1];
    const b = row.body;
    if (b.type === 'tool-call') {
      if (last?.kind === 'steps') last.rows.push(row);
      else items.push({ kind: 'steps', key: `s${row.seq}`, rows: [row], startTs: before || null, endTs: null });
      continue;
    }
    if (last?.kind === 'steps' && last.endTs === null) last.endTs = row.createdAt;
    if (b.type === 'message') {
      if (b.deleted || (!b.text && !b.streaming && !b.attachments?.length)) continue;
      const side = b.role === 'user' && (!b.from || b.from.kind === 'voice') ? 'right' : 'left';
      const sender = b.from ? `${b.from.kind}:${b.from.id}` : b.role;
      const lastRow = last?.kind === 'group' ? last.rows[last.rows.length - 1] : null;
      const lastBody = lastRow?.body as MessageBody | undefined;
      const lastSender = lastBody ? (lastBody.from ? `${lastBody.from.kind}:${lastBody.from.id}` : lastBody.role) : null;
      if (last?.kind === 'group' && lastSender === sender && row.createdAt - lastRow!.createdAt < GROUP_GAP) last.rows.push(row);
      else items.push({ kind: 'group', key: `g${row.seq}`, side, from: b.from, rows: [row] });
      continue;
    }
    items.push({ kind: 'row', key: `r${row.seq}`, row });
  }
  return items;
}

function cornerClass(i: number, n: number) {
  if (n < 2) return '';
  if (i === 0) return ' is-first';
  if (i === n - 1) return ' is-last';
  return ' is-mid';
}

const QUICK = ['👍', '❤️', '😂', '🎉', '👀'];

/** Reactions under a message: one click adds yours, another takes it back. */
function Reactions({ botId, seq, meta }: { botId: string; seq: number; meta: RowMeta | undefined }) {
  const t = useT();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const list = meta?.reactions ?? [];
  const toggle = (emoji: string) => api.react(botId, seq, emoji).catch(() => undefined);
  // The picker is drawn on the page itself and kept inside the window: it is never cut by the
  // conversation that scrolls under it, nor pushed past the edge of a phone.
  useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest?.('.reactions__picker, .reaction--add')) setAt(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setAt(null); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [at]);
  const openAt = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const w = 212;
    const h = 52;
    setAt({ x: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), y: r.top > h + 12 ? r.top - h - 4 : r.bottom + 8 });
  };
  return (
    <div className="reactions">
      {list.map((r) => (
        <button key={r.emoji} type="button" className={`reaction${r.mine ? ' is-mine' : ''}`} onClick={() => toggle(r.emoji)} aria-pressed={r.mine} aria-label={t('{emoji} {n}', { emoji: r.emoji, n: r.count })}>
          <span aria-hidden>{r.emoji}</span>{r.count > 1 && <span className="reaction__n">{r.count}</span>}
        </button>
      ))}
      <span className="reactions__add-anchor">
        <button type="button" className="reaction reaction--add" onClick={(e) => { if (at) setAt(null); else openAt(e.currentTarget); }} aria-label={t('Add a reaction')} aria-expanded={!!at}>+</button>
      </span>
      {at && createPortal(
        <div className="reactions__picker" role="menu" style={{ left: at.x, top: at.y }}>
          {QUICK.map((e) => (
            <button key={e} type="button" role="menuitem" onClick={() => { setAt(null); toggle(e); }} aria-label={e}>{e}</button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** A file name that keeps its extension: the middle goes first when it is long. */
function shortFileName(name: string, max = 22): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : '';
  const stem = ext ? name.slice(0, dot) : name;
  const keep = Math.max(6, max - ext.length - 1);
  const head = Math.ceil(keep * 0.55);
  const tail = keep - head;
  return `${stem.slice(0, head)}…${stem.slice(-tail)}${ext}`;
}

const IMAGE_RE = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const HTML_RE = /\.(html?|xhtml)$/i;

/** A path the Bot wrote on its computer, as a path inside its Library (or null when it is elsewhere). */
function libraryPath(botId: string, raw: string): string | null {
  let p = raw.trim().replace(/^file:\/\//i, '').replace(/^["']|["']$/g, '');
  const prefix = `/root/corbot/files/${botId}/`;
  if (p.startsWith(prefix)) p = p.slice(prefix.length);
  else if (p.startsWith('/')) return null;
  p = p.replace(/^\.\//, '');
  return p || null;
}

/** Lines "MEDIA:/absolute/path" (the agent engine's way of handing over a picture or page) become media items. */
function parseMedia(text: string, botId: string): { text: string; media: { name: string; path: string }[] } {
  const media: { name: string; path: string }[] = [];
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*MEDIA:\s*(.+?)\s*$/.exec(line);
    const rel = m ? libraryPath(botId, m[1]) : null;
    if (rel) media.push({ name: rel.split('/').pop() || rel, path: rel });
    else kept.push(line);
  }
  return { text: kept.join('\n').trim(), media };
}

/** A picture of a message, shown in the thread and enlarged in a dialog on click. */
function ImageCard({ botId, name, path: rel }: { botId: string; name: string; path: string }) {
  const t = useT();
  const [big, setBig] = useState(false);
  const base = `/api/library/file?botId=${encodeURIComponent(botId)}&path=${encodeURIComponent(rel)}`;
  return (
    <>
      <figure className="image-card">
        <button type="button" className="image-card__btn" onClick={() => setBig(true)} aria-label={`${t('Enlarge')} ${name}`} title={t('Enlarge')}>
          <img className="image-card__img" src={base} alt={name} loading="lazy" />
        </button>
        <figcaption className="image-card__cap">
          <span className="image-card__name" title={name}>{shortFileName(name)}</span>
          <a className="file-card__act" href={`${base}&download=1`} download={name} aria-label={t('Download')} title={t('Download')}><Icon name="download" size={15} opacity={0.62} /></a>
          <a className="file-card__act" href={base} target="_blank" rel="noreferrer" aria-label={t('Open')} title={t('Open')}><Icon name="external" size={15} opacity={0.62} /></a>
        </figcaption>
      </figure>
      {big && (
        <Modal onClose={() => setBig(false)} className="image-modal" label={name}>
          <div className="image-modal__body">
            <img className="image-modal__img" src={base} alt={name} />
            <button type="button" className="image-modal__close" onClick={() => setBig(false)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.8} /></button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** A file of a message: icon, name, size, Download and Open (the built-in viewer's inline copy). */
function FileCard({ botId, name, path: rel, size }: { botId: string; name: string; path: string; size: number }) {
  const t = useT();
  const base = `/api/library/file?botId=${encodeURIComponent(botId)}&path=${encodeURIComponent(rel)}`;
  return (
    <div className="file-card">
      <span className="file-card__icon" aria-hidden><Icon name="file" size={20} /></span>
      <span className="file-card__body">
        <span className="file-card__name" title={name}>{shortFileName(name)}</span>
        <span className="file-card__size">{fileSize(size)}</span>
      </span>
      <a className="file-card__act" href={`${base}&download=1`} download={name} aria-label={t('Download')} title={t('Download')}><Icon name="download" size={17} opacity={0.62} /></a>
      <a className="file-card__act" href={base} target="_blank" rel="noreferrer" aria-label={t('Open')} title={t('Open')}><Icon name="external" size={17} opacity={0.62} /></a>
    </div>
  );
}

const Bubble = memo(function Bubble({ row, side, pos, meta, onReply, onJump }: {
  row: Row; side: 'left' | 'right'; pos: string;
  meta: RowMeta | undefined;
  onReply: (row: Row) => void;
  onJump: (seq: number) => void;
}) {
  const t = useT(); // the time under the bubble follows the language
  const b = row.body as MessageBody;
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [confirm, setConfirm] = useState(false);
  const parsed = parseMedia(b.text || '', row.botId);
  const shownText = parsed.text;
  const items = [
    ...parsed.media.map((m) => ({ ...m, size: 0 })),
    ...(b.attachments ?? []).map((a) => ({ name: a.name, path: a.path, size: a.size })),
  ];
  const hasHtml = items.some((x) => HTML_RE.test(x.name) || HTML_RE.test(x.path));
  const copy = () => { navigator.clipboard?.writeText(shownText || b.text).catch(() => undefined); };
  return (
    <div className={`bubble-wrap is-${side}${hasHtml ? ' has-html' : ''}`} id={`row-${row.seq}`}>
      <div className={`bubble is-${side === 'right' ? 'user' : 'agent'}${pos}${b.streaming ? ' is-streaming' : ''}${hasHtml ? ' has-html' : ''}`}>
        {b.quote && (
          <button type="button" className="bubble__quote" onClick={() => onJump(b.quote!.seq)}>
            <span className="bubble__quote-text">{b.quote.text}</span>
          </button>
        )}
        {side === 'right'
          ? (shownText ? <div className="bubble__plain">{shownText}</div> : null)
          : (shownText ? <Markdown text={shownText} /> : null)}
        {items.length > 0 && (
          <div className={`bubble__files${hasHtml ? ' bubble__files--html' : ''}`}>
            {items.map((it) => (
              IMAGE_RE.test(it.name) || IMAGE_RE.test(it.path)
                ? <ImageCard key={`img:${it.path}`} botId={row.botId} name={it.name} path={it.path} />
                : HTML_RE.test(it.name) || HTML_RE.test(it.path)
                  ? <HtmlFileArtifact key={`html:${it.path}`} botId={row.botId} path={it.path} name={it.name} />
                  : <FileCard key={`file:${it.path}`} botId={row.botId} name={it.name} path={it.path} size={it.size} />
            ))}
          </div>
        )}
        {b.citations && b.citations.length > 0 && (
          <div className="bubble__cites">
            {b.citations.slice(0, 6).map((c, i) => {
              let host = c.url;
              try { host = new URL(c.url).hostname.replace(/^www\./, ''); } catch { /* keep */ }
              return <a key={i} className="cite-chip" href={c.url} target="_blank" rel="noreferrer noopener" title={c.title ?? c.url}>{host}</a>;
            })}
          </div>
        )}
      </div>
      {side === 'left' && !b.streaming && b.turnUsage ? (
        <span className="bubble__perf">
          <span className="bubble__speed">{new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(b.turnUsage.tokensPerSecond)} t/s</span>
          <span className="bubble__perf-time">{clock(row.createdAt)} · {duration(b.turnUsage.durationMs)}</span>
        </span>
      ) : (
        <span className="bubble__time">{clock(row.createdAt)}</span>
      )}
      {!b.streaming && (
        <span className="bubble__more-anchor">
          <button type="button" className="bubble__more" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { const at = anchorOf(e.currentTarget); setConfirm(false); setMenu((v) => (v ? null : at)); }} aria-label={t('Message actions')} aria-expanded={!!menu}>
            <Icon name="more" size={12} opacity={0.6} />
          </button>
          <AnchoredMenu
            at={menu}
            onClose={() => { setMenu(null); setConfirm(false); }}
            items={[
                { label: t('Reply'), onSelect: () => onReply(row) },
                { label: t('Copy'), onSelect: copy },
                ...(side === 'left' && shownText.trim() ? [{ label: t('Read aloud'), onSelect: () => { void previewVoice({ botId: row.botId, text: shownText.slice(0, 3000) }).catch(() => undefined); } }] : []),
                { label: meta?.pinned ? t('Unpin') : t('Pin'), onSelect: () => (meta?.pinned ? api.unpin(row.botId, row.seq) : api.pin(row.botId, row.seq)).catch(() => undefined) },
                { label: t('Mark as unread'), onSelect: () => api.markUnread(row.botId).catch(() => undefined) },
                // Deleting asks first, and the question is asked in place: the menu stays open.
                ...(confirm
                  ? [{ label: t('Confirm delete'), onSelect: () => api.deleteRow(row.botId, row.seq).catch(() => undefined), danger: true }]
                  : [{ label: t('Delete'), onSelect: () => setConfirm(true), danger: true, keepOpen: true }]),
            ]}
          />
        </span>
      )}
      {!b.streaming && (
        <div className="bubble__meta">
          {meta?.pinned && <span className="bubble__pin" title={t('Pinned')}><Icon name="pin" size={11} /></span>}
          <Reactions botId={row.botId} seq={row.seq} meta={meta} />
        </div>
      )}
    </div>
  );
});

function SenderLabel({ from }: { from: NonNullable<MessageBody['from']> }) {
  const t = useT();
  const bot = useStore((s) => (from.kind === 'bot' ? s.bots.find((b) => b.id === from.id) : undefined));
  return (
    <div className="sender-label">
      {bot ? <BotAvatarFor bot={bot} size={16} /> : from.kind === 'routine' ? <Icon name="clock" size={12} opacity={0.56} /> : from.kind === 'voice' ? <Icon name="voice_a" size={12} opacity={0.56} /> : <BotAvatar shape="blob" color="gray" size={16} />}
      <span>{from.kind === 'routine' ? t('Routine · {name}', { name: from.name }) : from.kind === 'voice' ? t('Asked on a voice call') : t('From {name}', { name: from.name })}</span>
    </div>
  );
}

const MAX_WORK_MS = 12 * 60 * 60 * 1000;

/** How long a finished run of steps took, from the row before it to the row after it. */
function workedMs(item: Extract<Item, { kind: 'steps' }>): number | null {
  const end = item.endTs ?? item.rows[item.rows.length - 1].createdAt;
  if (!item.startTs) return null;
  const ms = end - item.startTs;
  return ms >= 1000 && ms < MAX_WORK_MS ? ms : null;
}

function argsText(args: unknown): string | null {
  if (args === undefined || args === null) return null;
  if (typeof args === 'string') return args.trim() ? args.slice(0, 2000) : null;
  if (typeof args === 'object' && Object.keys(args as object).length === 0) return null;
  try {
    const text = JSON.stringify(args, null, 2);
    return text.length > 2000 ? `${text.slice(0, 2000)}\n…` : text;
  } catch { return null; }
}

const STEP_NOTE: Partial<Record<ToolCallBody['status'], string>> = {
  error: tx('Failed'), denied: tx('Not allowed'), 'awaiting-approval': tx('Waiting for your OK'),
};

function StepRow({ call }: { call: ToolCallBody }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const args = argsText(call.args);
  const note = STEP_NOTE[call.status];
  const body = (
    <>
      <span className="step__mark" aria-hidden>{call.status === 'running' ? <span className="step__spin" /> : <span className="step__dot" />}</span>
      <span className="step__label">{serverLabel(call.label) || call.name}</span>
      {call.summary && <span className="step__summary">{call.summary}</span>}
      {note && <span className="step__note">{t(note)}</span>}
    </>
  );
  return (
    <li className={`step is-${call.status}`}>
      {args ? (
        <button type="button" className="step__row is-clickable" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? t('Hide details') : t('Show details')}>{body}</button>
      ) : <div className="step__row">{body}</div>}
      {open && args && <pre className="step__args">{args}</pre>}
      {call.screenshot && <img className="step__shot" src={call.screenshot} alt="" />}
    </li>
  );
}

/**
 * A run of tool calls, folded into one chip. While the turn runs it shows what the bot is doing right
 * now and the step count; afterwards it reads "Worked for 2m 10s · 7 steps". Click to see every step.
 */
function Steps({ item, active, open: unfinished, extra }: {
  item: Extract<Item, { kind: 'steps' }>;
  /** The bot is working on this run of steps right now. */
  active: boolean;
  /** The turn this run belongs to has not ended (it may be paused, waiting for the person). */
  open: boolean;
  /** Steps the server has counted that have no row yet. */
  extra: number;
}) {
  const t = useT();
  // While the Bot works, every step is shown as it happens: nothing to unfold to know what it is doing.
  const [open, setOpen] = useState(active);
  const calls = item.rows.map((r) => r.body as ToolCallBody);
  const n = calls.length + (unfinished ? extra : 0);
  const count = tn('{n} step', '{n} steps', n);
  const current = [...calls].reverse().find((c) => c.status === 'running') ?? calls[calls.length - 1];
  const worked = unfinished ? null : workedMs(item);
  const flag = calls.some((c) => c.status === 'awaiting-approval') ? 'waiting' : calls.some((c) => c.status === 'error' || c.status === 'denied') ? 'problem' : null;
  return (
    <div className={`steps${open ? ' is-open' : ''}${active ? ' is-active' : ''}`}>
      <button type="button" className="steps__toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        {active ? (
          <>
            <span className="step__spin" aria-hidden />
            <span className="steps__now" key={current.callId}>{serverLabel(current.label) || current.name}</span>
            <span className="steps__sep" aria-hidden>·</span>
          </>
        ) : (
          <>
            {flag && <span className={`steps__flag is-${flag}`} title={flag === 'waiting' ? t('A step is waiting for your OK') : t('A step did not finish')} />}
            {worked !== null && <><span className="steps__worked">{t('Worked for {time}', { time: duration(worked) })}</span><span className="steps__sep" aria-hidden>·</span></>}
          </>
        )}
        <span className="steps__count">{count}</span>
        <Icon name="chev_right" size={10} opacity={0.66} className="steps__chev" />
      </button>
      {open && <ul className="steps__list">{calls.map((c) => <StepRow key={c.callId} call={c} />)}</ul>}
    </div>
  );
}

function SystemRow({ row }: { row: Row }) {
  const b = row.body;
  if (b.type === 'event') return <div className="system-event">{serverText(b.text)}</div>;
  if (b.type === 'notice') return <div className={`notice is-${b.tone ?? 'info'}`}>{serverText(b.text)}</div>;
  if (b.type === 'card') return <CardRow row={row} />;
  return null;
}

interface Props {
  bot: Bot; rows: Row[]; live: LiveState | undefined; loaded: boolean;
  /** Older messages exist before the ones held: a page is fetched when reaching the top. */
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  /** What the composer answers, set from here. */
  onReply: (row: Row) => void;
  /** A search hit was chosen: the view scrolls to it and marks it. */
  focusSeq: number | null;
  /** The search box is open. */
  searching: boolean;
  onCloseSearch: () => void;
}

export function Transcript({ bot, rows, live, loaded, hasMore, loadingOlder, onLoadOlder, onReply, focusSeq, searching, onCloseSearch }: Props) {
  const t = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Before an older page is inserted: its height and position, to keep the same message under the eye.
  const olderAnchor = useRef<{ height: number; top: number; count: number } | null>(null);
  const loadOlderNow = () => {
    if (loadingOlder || !hasMore || olderAnchor.current) return;
    const el = scrollRef.current;
    if (el) olderAnchor.current = { height: el.scrollHeight, top: el.scrollTop, count: rows.length };
    onLoadOlder();
  };
  const [showJump, setShowJump] = useState(false);
  const items = useMemo(() => buildItems(rows), [rows]);
  const meta = useStore((s) => s.rowMeta[bot.id]);
  const lastSeen = useStore((s) => s.lastSeen[bot.id] ?? 0);
  const seeUpTo = useStore((s) => s.seeUpTo);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ seq: number; createdAt: number; role: string; snippet: string }[] | null>(null);
  const [flash, setFlash] = useState<number | null>(null);
  const jumpTo = useCallback((seq: number) => {
    const el = scrollRef.current?.querySelector(`#row-${seq}`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(seq);
    setTimeout(() => setFlash((v) => (v === seq ? null : v)), 1600);
  }, []);
  const pins = useMemo(() => rows.filter((r) => meta?.[r.seq]?.pinned && r.body.type === 'message' && !r.body.deleted), [rows, meta]);

  // The search box asks the server, so a hit in an older page of the conversation is found too.
  useEffect(() => {
    if (!searching) { setHits(null); setQuery(''); return; }
    const q = query.trim();
    if (q.length < 2) { setHits(null); return; }
    const id = setTimeout(() => { api.searchRows(bot.id, q).then((r) => setHits(r.results)).catch(() => setHits([])); }, 220);
    return () => clearTimeout(id);
  }, [searching, query, bot.id]);

  // A chosen search hit scrolls into view once its row is on screen.
  useEffect(() => { if (focusSeq) jumpTo(focusSeq); }, [focusSeq, jumpTo]);

  const running = !!live?.isRunning;
  const waiting = isWaitingForYou(live);
  const last = rows[rows.length - 1];
  const streamingNow = last?.body.type === 'message' && last.body.role === 'assistant' && !!last.body.streaming;
  const showActivity = (running && !streamingNow) || waiting;

  // The chip that is still growing: the last thing in the transcript while the turn runs.
  const lastItem = items[items.length - 1];
  const openKey = (running || waiting) && lastItem?.kind === 'steps' ? lastItem.key : null;
  const activeKey = running && !waiting ? openKey : null;
  // `live.steps` counts the whole turn; anything beyond the rows we hold for this turn has no row yet.
  const turnSteps = useMemo(() => {
    let n = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const b = rows[i].body;
      if (b.type === 'message' && b.role === 'user') break;
      if (b.type === 'tool-call') n++;
    }
    return n;
  }, [rows]);
  const serverSteps = running ? live?.steps ?? 0 : 0;
  const extraSteps = Math.max(0, serverSteps - turnSteps);

  // Keep pinned to the bottom while new content arrives, unless the user scrolled up. When an older
  // page was inserted, stay on the message that was on screen instead.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const a = olderAnchor.current;
    // Wait for the rows to actually change: a re-render while loading must not consume the anchor.
    if (a) {
      if (rows.length === a.count) return;
      el.scrollTop = el.scrollHeight - a.height + a.top;
      olderAnchor.current = null;
      return;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  });
  // Jump to bottom when switching bots.
  useLayoutEffect(() => {
    stick.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [bot.id]);

  const onScroll = () => {
    const el = scrollRef.current!;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = dist < 40;
    setShowJump(dist > 200);
    if (dist < 40 && rows.length) seeUpTo(bot.id, rows[rows.length - 1].seq);
    // Reaching the top brings the previous page of a long conversation, like any chat.
    if (el.scrollTop < 90 && hasMore && !loadingOlder) loadOlderNow();
  };

  const jump = () => {
    const el = scrollRef.current!;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const firstNew = rows.find((r) => r.seq > lastSeen && (r.body.type !== 'message' || !r.body.deleted))?.seq;

  return (
    <div className="transcript-wrap">
    <ThreadTabs bot={bot} />
    {searching && (
      <div className="chat-search">
        <input className="text-input chat-search__input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search this conversation')} aria-label={t('Search this conversation')} autoFocus />
        <button type="button" className="link-btn" onClick={onCloseSearch}>{t('Close')}</button>
        {hits && hits.length === 0 && query.trim().length >= 2 && <div className="chat-search__empty">{t('Nothing matches.')}</div>}
        {hits && hits.length > 0 && (
          <ul className="chat-search__hits">
            {hits.map((h) => (
              <li key={h.seq}>
                <button type="button" onClick={() => { jumpTo(h.seq); onCloseSearch(); }}>
                  <span className="chat-search__role">{h.role === 'user' ? t('You') : bot.name}</span>
                  <span className="chat-search__snippet">{h.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )}
    {pins.length > 0 && (
      <div className="pins-bar">
        <Icon name="pin" size={12} opacity={0.6} />
        {pins.slice(-4).map((p) => (
          <button key={p.seq} type="button" className="pins-bar__item" onClick={() => jumpTo(p.seq)}>
            {(p.body as MessageBody).text.slice(0, 60)}
          </button>
        ))}
      </div>
    )}
    <div className="transcript" ref={scrollRef} onScroll={onScroll}>
      <div className="transcript__col">
        {loaded && rows.length > 0 && hasMore && (
          <div className="load-older">
            <button type="button" className="link-btn link-btn--small" disabled={loadingOlder} onClick={loadOlderNow}>{loadingOlder ? t('Loading…') : t('Load older messages')}</button>
          </div>
        )}
        {loaded && rows.length === 0 && <EmptyChat bot={bot} />}
        {items.map((it) => {
          switch (it.kind) {
            case 'divider':
              return <div key={it.key} className="divider">{dividerLabel(it.ts)}</div>;
            case 'steps':
              return <Steps key={it.key} item={it} active={it.key === activeKey} open={it.key === openKey} extra={extraSteps} />;
            case 'row':
              return <SystemRow key={it.key} row={it.row} />;
            case 'group':
              return (
                <div key={it.key} className={`group is-${it.side}`}>
                  {it.from && <SenderLabel from={it.from} />}
                  {it.rows.map((r, i) => (
                    <Fragment key={r.seq}>
                      {r.seq === firstNew && <div className="divider divider--new">{t('New')}</div>}
                      <div className={flash === r.seq ? 'row-flash' : undefined}>
                        <Bubble row={r} side={it.side} pos={cornerClass(i, it.rows.length)} meta={meta?.[r.seq]} onReply={onReply} onJump={jumpTo} />
                      </div>
                    </Fragment>
                  ))}
                </div>
              );
          }
        })}
        {showActivity && live && <ThinkingBlock bot={bot} live={live} rows={rows} steps={openKey ? 0 : serverSteps} />}
      </div>
    </div>
      {showJump && (
        <button type="button" className="jump-btn" onClick={jump} aria-label={t('Scroll to bottom')}>
          <Icon name="arrow_down" size={16} />
        </button>
      )}
    </div>
  );
}

function EmptyChat({ bot }: { bot: Bot }) {
  const t = useT();
  return (
    <div className="empty-chat">
      <BotAvatarFor bot={bot} size={72} />
      <div className="empty-chat__title">{bot.name}</div>
      <div className="empty-chat__sub">{bot.description || (bot.mode === 'teammate' ? t('A Bot for the whole team. Hand it a task and it will see it through.') : t('Your personal assistant. Hand it a task and it will see it through.'))}</div>
    </div>
  );
}
