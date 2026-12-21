import { useMemo } from 'react';
import { useT } from '../i18n';
import { ArtifactCard, type ArtifactView } from './ArtifactCard';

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
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
          srcDoc={doc}
          loading="lazy"
        />
      }
    />
  );
}
