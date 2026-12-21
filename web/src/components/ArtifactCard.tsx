import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { Modal } from './modals/Modal';

export type ArtifactView = 'preview' | 'code';

/**
 * The chrome shared by a reply's rich blocks (HTML, Mermaid): language label, Preview / Code
 * tabs, Copy, and Enlarge opening the same block in a large dialog. The preview itself is given
 * by the caller so each kind renders its own way.
 */
export function ArtifactCard({ label, code, preview, expanded = false, onClose, initialView = 'preview' }: {
  label: string;
  code: string;
  preview: ReactNode;
  expanded?: boolean;
  onClose?: () => void;
  initialView?: ArtifactView;
}) {
  const t = useT();
  const [view, setView] = useState<ArtifactView>(initialView);
  const [copied, setCopied] = useState(false);
  const [big, setBig] = useState(false);

  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => undefined);
  };

  const bar = (
    <div className="artifact__bar">
      <span className="artifact__lang">{label}</span>
      <div className="artifact__seg" role="tablist" aria-label={t('View')}>
        <button type="button" role="tab" aria-selected={view === 'preview'} className={view === 'preview' ? 'is-active' : ''} onClick={() => setView('preview')}>{t('Preview')}</button>
        <button type="button" role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'is-active' : ''} onClick={() => setView('code')}>{t('Code')}</button>
      </div>
      <button type="button" className="artifact__tool" onClick={copy}>
        <Icon name={copied ? 'check' : 'copy'} size={13} opacity={0.7} /> {copied ? t('Copied') : t('Copy')}
      </button>
      {!expanded && (
        <button type="button" className="artifact__tool" onClick={() => setBig(true)}>
          <Icon name="expand" size={13} opacity={0.7} /> {t('Enlarge')}
        </button>
      )}
      {expanded && onClose && (
        <button type="button" className="artifact__tool artifact__close" onClick={onClose} aria-label={t('Close')}>
          <Icon name="close" size={13} opacity={0.7} />
        </button>
      )}
    </div>
  );

  return (
    <>
      <div className={`artifact${expanded ? ' artifact--expanded' : ''}`}>
        {bar}
        {view === 'preview' ? preview : <pre className="artifact__code"><code>{code}</code></pre>}
      </div>
      {big && (
        <Modal onClose={() => setBig(false)} className="artifact-modal" label={label}>
          <ArtifactCard label={label} code={code} preview={preview} expanded initialView={view} onClose={() => setBig(false)} />
        </Modal>
      )}
    </>
  );
}
