import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { Modal } from './modals/Modal';

export type ArtifactView = 'preview' | 'code';

/**
 * The chrome shared by a reply's rich blocks (HTML, Mermaid): language label, Preview / Code
 * tabs, Copy, and Enlarge opening the same block in a large dialog. The preview itself is given
 * by the caller. The code is either passed inline, or fetched lazily through `loadCode` (an HTML
 * file of the Library can be tens of megabytes, so its source is only read for Code and Copy).
 */
export function ArtifactCard({ label, code, loadCode, preview, expanded = false, onClose, initialView = 'preview' }: {
  label: string;
  code?: string;
  loadCode?: () => Promise<string>;
  preview: ReactNode;
  expanded?: boolean;
  onClose?: () => void;
  initialView?: ArtifactView;
}) {
  const t = useT();
  const [view, setView] = useState<ArtifactView>(initialView);
  const [copied, setCopied] = useState(false);
  const [big, setBig] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);

  const ensure = async (): Promise<string> => {
    if (code !== undefined) return code;
    if (loaded !== null) return loaded;
    if (!loadCode) return '';
    setLoading(true);
    setCodeError(null);
    try {
      const text = await loadCode();
      setLoaded(text);
      return text;
    } catch {
      const msg = t('The code could not be loaded.');
      setCodeError(msg);
      return msg;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialView === 'code' && code === undefined && loaded === null && loadCode) void ensure();
    // Load once when the dialog opens straight on the Code tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copy = async () => {
    const text = await ensure();
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => undefined);
  };

  const openCode = () => {
    setView('code');
    if (code === undefined && loaded === null && loadCode) void ensure();
  };

  const shown = code !== undefined ? code : loaded ?? '';
  const bar = (
    <div className="artifact__bar">
      <span className="artifact__lang">{label}</span>
      <div className="artifact__seg" role="tablist" aria-label={t('View')}>
        <button type="button" role="tab" aria-selected={view === 'preview'} className={view === 'preview' ? 'is-active' : ''} onClick={() => setView('preview')}>{t('Preview')}</button>
        <button type="button" role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'is-active' : ''} onClick={openCode}>{t('Code')}</button>
      </div>
      <button type="button" className="artifact__tool" onClick={() => void copy()}>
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
        {view === 'preview' ? preview : (
          <pre className="artifact__code"><code>{loading || (code === undefined && loaded === null && !codeError) ? t('Loading…') : codeError ?? shown}</code></pre>
        )}
      </div>
      {big && (
        <Modal onClose={() => setBig(false)} className="artifact-modal" label={label}>
          <ArtifactCard label={label} code={code} loadCode={loadCode} preview={preview} expanded initialView={view} onClose={() => setBig(false)} />
        </Modal>
      )}
    </>
  );
}
