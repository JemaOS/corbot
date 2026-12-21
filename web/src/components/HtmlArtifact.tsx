import { useMemo } from 'react';
import { useT } from '../i18n';
import { ArtifactCard, type ArtifactView } from './ArtifactCard';

const IFRAME_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock';
const IFRAME_ALLOW = 'fullscreen; autoplay; pointer-lock';

/** Wrap a fragment into a full document so CSS and scripts in a reply run on their own, isolated. */
function srcDoc(code: string): string {
  if (/<html[\s>]/i.test(code)) return code;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:12px">${code}</body></html>`;
}

/** An HTML block of a reply: live preview in a sandboxed frame, code, copy and a large dialog. */
export function HtmlArtifact({ code, expanded = false, onClose, initialView = 'preview' }: {
  code: string;
  expanded?: boolean;
  onClose?: () => void;
  initialView?: ArtifactView;
}) {
  const t = useT();
  const doc = useMemo(() => srcDoc(code), [code]);
  return (
    <ArtifactCard
      label="HTML"
      code={code}
      expanded={expanded}
      onClose={onClose}
      initialView={initialView}
      preview={
        <iframe
          className="artifact__frame"
          title={t('HTML preview')}
          sandbox={IFRAME_SANDBOX}
          allow={IFRAME_ALLOW}
          srcDoc={doc}
          loading="lazy"
        />
      }
    />
  );
}

/**
 * An HTML file of a Bot's Library shown in the chat with the same card as an HTML code block
 * (preview, code, copy, enlarge). The preview streams the file into a sandboxed frame, so even a
 * twenty-megabyte page or game runs without being pasted into the message itself.
 */
export function HtmlFileArtifact({ botId, path: rel, name, expanded = false, onClose, initialView = 'preview' }: {
  botId: string;
  path: string;
  name?: string;
  expanded?: boolean;
  onClose?: () => void;
  initialView?: ArtifactView;
}) {
  const t = useT();
  const q = `botId=${encodeURIComponent(botId)}&path=${encodeURIComponent(rel)}`;
  const loadCode = async () => {
    // Only the beginning of a very large file is shown (and copied): the whole source would freeze the page.
    const res = await fetch(`/api/library/file?${q}`, { credentials: 'include', headers: { Range: 'bytes=0-399999' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return res.status === 206 ? `${text}\n\n… ${t('The file is large; only the beginning is shown.')}` : text;
  };
  return (
    <ArtifactCard
      label="HTML"
      loadCode={loadCode}
      expanded={expanded}
      onClose={onClose}
      initialView={initialView}
      preview={
        <iframe
          className="artifact__frame"
          title={name || t('HTML preview')}
          src={`/api/library/file/preview?${q}`}
          sandbox={IFRAME_SANDBOX}
          allow={IFRAME_ALLOW}
          loading="lazy"
        />
      }
    />
  );
}
