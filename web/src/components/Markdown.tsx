import { isValidElement, memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { HtmlArtifact } from './HtmlArtifact';
import { MermaidArtifact } from './MermaidArtifact';
import { TableCard } from './TableCard';

/** HTML and Mermaid code blocks become previews with Copy and Enlarge; other blocks stay plain code. */
function Pre({ children }: { children?: ReactNode }) {
  if (isValidElement(children)) {
    const props = children.props as { className?: string; children?: ReactNode };
    const lang = /language-([\w-]+)/.exec(props.className ?? '')?.[1]?.toLowerCase();
    if (lang === 'html' || lang === 'htm' || lang === 'xhtml' || lang === 'mermaid') {
      const raw = Array.isArray(props.children) ? props.children.join('') : String(props.children ?? '');
      const code = raw.replace(/\n$/, '');
      return lang === 'mermaid' ? <MermaidArtifact code={code} /> : <HtmlArtifact code={code} />;
    }
  }
  return <pre>{children}</pre>;
}

const components: Components = {
  a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
  pre: Pre,
  table: ({ node, children }) => <TableCard node={node}>{children}</TableCard>,
};

/** Assistant message markdown: paragraphs, lists, blockquotes, inline code, code blocks (screen 02), tables. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
