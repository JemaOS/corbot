import { useMemo, useState } from 'react';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { Modal } from './modals/Modal';

/** Wrap a fragment into a full document so CSS and scripts in a reply run on their own, isolated. */
function srcDoc(code: string): string {
  if (/<html[\s>]/i.test(code)) return code;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:12px">${code}</body></html>`;
}

/**
 * An HTML block of a reply, shown as a live preview beside its code: tabs Aperçu / Code, a Copy
 * button and an Enlarge button that opens the preview in a large dialog. The preview runs in a
 * sandboxed frame (scripts allowed, no access to the app).
 */
export function HtmlArtifact({ code, expanded = false, onClose, initialView = 'preview' }: { code: string; expanded?: boolean; onClose?: () => void; initialView?: 'preview' | 'code' }) {
  const t = useT();
  const [view, setView] = useState<'preview' | 'code'>(initialView);
  const [copied, setCopied] = useState(false);
  const [big, setBig] = useState(false);
  const doc = useMemo(() => srcDoc(code), [code]);

  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => undefined);
  };

  const bar = (
    <div className="html-artifact__bar">
      <span className="html-artifact__lang">HTML</span>
      <div className="html-artifact__seg" role="tablist" aria-label={t('View')}>
        <button type="button" role="tab" aria-selected={view === 'preview'} className={view === 'preview' ? 'is-active' : ''} onClick={() => setView('preview')}>{t('Preview')}</button>
        <button type="button" role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'is-active' : ''} onClick={() => setView('code')}>{t('Code')}</button>
      </div>
      <button type="button" className="html-artifact__tool" onClick={copy}>
        <Icon name={copied ? 'check' : 'copy'} size={13} opacity={0.7} /> {copied ? t('Copied') : t('Copy')}
      </button>
      {!expanded && (
        <button type="button" className="html-artifact__tool" onClick={() => setBig(true)}>
          <Icon name="expand" size={13} opacity={0.7} /> {t('Enlarge')}
        </button>
      )}
      {expanded && onClose && (
        <button type="button" className="html-artifact__tool html-artifact__close" onClick={onClose} aria-label={t('Close')}>
          <Icon name="close" size={13} opacity={0.7} />
        </button>
      )}
    </div>
  );

  const body = view === 'preview' ? (
    <iframe
      className="html-artifact__frame"
      title={t('HTML preview')}
      sandbox="allow-scripts allow-forms allow-modals allow-popups"
      srcDoc={doc}
      loading="lazy"
    />
  ) : (
    <pre className="html-artifact__code"><code>{code}</code></pre>
  );

  if (expanded) {
    return <div className="html-artifact html-artifact--expanded">{bar}{body}</div>;
  }
  return (
    <>
      <div className="html-artifact">
        {bar}
        {body}
      </div>
      {big && (
        <Modal onClose={() => setBig(false)} className="html-artifact-modal" label={t('HTML preview')}>
          <HtmlArtifact code={code} expanded initialView={view} onClose={() => setBig(false)} />
        </Modal>
      )}
    </>
  );
}
