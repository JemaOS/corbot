import { useEffect, useState } from 'react';
import { useT } from '../../../i18n';
import { fileSize } from '../../../lib/files';
import { Glyph } from '../glyphs';
import type { LibFile } from './model';
import { fileUrl } from './model';

/** A very small Markdown reader: headings, emphasis, code and lists. Nothing is injected as HTML. */
function Markdown({ text }: { text: string }) {
  const lines = text.split('\n');
  const inline = (s: string) => {
    const out: React.ReactNode[] = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
    let last = 0, m: RegExpExecArray | null, i = 0;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith('**')) out.push(<strong key={i++}>{tok.slice(2, -2)}</strong>);
      else if (tok.startsWith('`')) out.push(<code key={i++}>{tok.slice(1, -1)}</code>);
      else out.push(<em key={i++}>{tok.slice(1, -1)}</em>);
      last = m.index + tok.length;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  return (
    <div className="lb-md">
      {lines.map((l, i) => {
        const h = l.match(/^(#{1,4})\s+(.*)$/);
        if (h) { const Tag = (`h${h[1].length}` as 'h1' | 'h2' | 'h3' | 'h4'); return <Tag key={i}>{inline(h[2])}</Tag>; }
        if (/^[-*]\s+/.test(l)) return <p key={i} className="lb-md__item">• {inline(l.replace(/^[-*]\s+/, ''))}</p>;
        if (!l.trim()) return <div key={i} className="lb-md__gap" />;
        return <p key={i}>{inline(l)}</p>;
      })}
    </div>
  );
}

/** Text shown as text: fetched once, capped so a huge file cannot freeze the window. */
function TextBody({ file, markdown }: { file: LibFile; markdown: boolean }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    setText(null); setError(false);
    fetch(fileUrl(file), { credentials: 'include' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((s) => { if (alive) setText(s.slice(0, 400_000)); })
      .catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [file]);
  if (error) return <div className="cfg-empty">{t('This file could not be read.')}</div>;
  if (text === null) return <div className="cfg-empty">{t('Loading…')}</div>;
  return markdown ? <Markdown text={text} /> : <pre className="lb-pre">{text}</pre>;
}

/** The viewer beside the files: shows a file, and walks through the pictures of the list. */
export function LibraryViewer({ file, pictures, onPick, onClose }: {
  file: LibFile;
  pictures: LibFile[];
  onPick: (f: LibFile) => void;
  onClose: () => void;
}) {
  const t = useT();
  const at = pictures.findIndex((p) => p.botId === file.botId && p.path === file.path);
  const step = (d: number) => { if (at < 0) return; const n = pictures[(at + d + pictures.length) % pictures.length]; onPick(n); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const url = fileUrl(file);
  const body = () => {
    if (file.preview === 'image') return <img className="lb-view__image" src={url} alt={file.name} />;
    if (file.preview === 'pdf') return <iframe className="lb-view__frame" src={url} title={file.name} sandbox="" />;
    if (file.preview === 'audio') return <audio className="lb-view__media" src={url} controls />;
    if (file.preview === 'video') return <video className="lb-view__media" src={url} controls />;
    if (file.preview === 'markdown') return <TextBody file={file} markdown />;
    if (file.preview === 'text' || file.preview === 'spreadsheet') return <TextBody file={file} markdown={false} />;
    return <div className="cfg-empty">{t('This kind of file cannot be shown here.')}</div>;
  };
  return (
    <aside className="lb-view" aria-label={file.name}>
      <header className="lb-view__head">
        <span className="lb-view__name" title={file.name}>{file.name}</span>
        <a className="lb-view__action" href={fileUrl(file, true)} download={file.name} aria-label={t('Download')}><Glyph name="download" size={15} /></a>
        <a className="lb-view__action" href={url} target="_blank" rel="noreferrer" aria-label={t('Open')}><Glyph name="open" size={15} /></a>
        <button type="button" className="lb-view__action" onClick={onClose} aria-label={t('Close')}><Glyph name="close" size={15} /></button>
      </header>
      <div className="lb-view__body">{body()}</div>
      <footer className="lb-view__foot">
        <span>{fileSize(file.size)} · {file.botName}</span>
        {at >= 0 && pictures.length > 1 && (
          <span className="lb-view__nav">
            <button type="button" onClick={() => step(-1)} aria-label={t('Previous')}>‹</button>
            <span>{at + 1} / {pictures.length}</span>
            <button type="button" onClick={() => step(1)} aria-label={t('Next')}>›</button>
          </span>
        )}
      </footer>
    </aside>
  );
}
