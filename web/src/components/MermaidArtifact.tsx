import { useEffect, useId, useState } from 'react';
import { useT } from '../i18n';
import { ArtifactCard, type ArtifactView } from './ArtifactCard';

const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const DARK_THEME = {
  darkMode: 'true',
  background: 'transparent',
  primaryColor: '#242424',
  primaryTextColor: '#F5F5F5',
  primaryBorderColor: '#8C8C8C',
  lineColor: '#D0D0D0',
  secondaryColor: '#2B2B2B',
  tertiaryColor: '#1D1D1D',
  mainBkg: '#242424',
  nodeBorder: '#8C8C8C',
  clusterBkg: '#1C1C1C',
  clusterBorder: '#5A5A5A',
  titleColor: '#F5F5F5',
  edgeLabelBackground: '#161616',
  textColor: '#F5F5F5',
  fontFamily: FONT,
  fontSize: '15px',
};

const LIGHT_THEME = {
  darkMode: 'false',
  background: 'transparent',
  primaryColor: '#F7F7F7',
  primaryTextColor: '#1C1C1C',
  primaryBorderColor: '#9A9A9A',
  lineColor: '#555555',
  secondaryColor: '#EFEFEF',
  tertiaryColor: '#FAFAFA',
  mainBkg: '#F7F7F7',
  nodeBorder: '#9A9A9A',
  clusterBkg: '#F2F2F2',
  clusterBorder: '#C4C4C4',
  titleColor: '#1C1C1C',
  edgeLabelBackground: '#FCFCFC',
  textColor: '#1C1C1C',
  fontFamily: FONT,
  fontSize: '15px',
};

/** The page's dark/light theme, followed live so a diagram matches the surface it sits on. */
function useDarkTheme(): boolean {
  const read = () => document.documentElement.getAttribute('data-theme') === 'dark';
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

/** Draws Mermaid source as an inline SVG. Strict security level: labels are never raw HTML. */
function MermaidPreview({ code }: { code: string }) {
  const t = useT();
  const dark = useDarkTheme();
  const rawId = useId();
  const id = `mm-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [svg, setSvg] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeVariables: (dark ? DARK_THEME : LIGHT_THEME) as Record<string, string>,
          flowchart: { curve: 'basis' },
        });
        const out = await mermaid.render(id, code);
        if (!alive) return;
        setSvg(out.svg);
      } catch (e: any) {
        if (!alive) return;
        setSvg('');
        setError(String(e?.message ?? e).split('\n').filter(Boolean).slice(0, 2).join(' '));
      }
    })();
    return () => { alive = false; };
  }, [id, code, dark]);

  if (error) {
    return <div className="artifact__diagram artifact__diagram--error">{t('The diagram could not be drawn.')} <span>{error}</span></div>;
  }
  if (!svg) {
    return <div className="artifact__diagram artifact__diagram--loading">{t('Loading…')}</div>;
  }
  return <div className="artifact__diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** A Mermaid block of a reply: drawn diagram, source, copy and the same large dialog as HTML. */
export function MermaidArtifact({ code, expanded = false, onClose, initialView = 'preview' }: {
  code: string;
  expanded?: boolean;
  onClose?: () => void;
  initialView?: ArtifactView;
}) {
  return (
    <ArtifactCard
      label="Mermaid"
      code={code}
      expanded={expanded}
      onClose={onClose}
      initialView={initialView}
      preview={<MermaidPreview code={code} />}
    />
  );
}
