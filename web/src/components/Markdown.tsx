import { isValidElement, memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { HtmlArtifact } from './HtmlArtifact';

/** An HTML code block becomes a live preview with Copy and Enlarge; other blocks stay plain code. */
function Pre({ children }: { children?: ReactNode }) {
  if (isValidElement(children)) {
    const props = children.props as { className?: string; children?: ReactNode };
    const lang = /language-([\w-]+)/.exec(props.className ?? '')?.[1]?.toLowerCase();
    if (lang === 'html' || lang === 'htm' || lang === 'xhtml') {
      const raw = Array.isArray(props.children) ? props.children.join('') : String(props.children ?? '');
      return <HtmlArtifact code={raw.replace(/\n$/, '')} />;
    }
  }
  return <pre>{children}</pre>;
}

const components: Components = {
  a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
  pre: Pre,
  table: ({ node: _n, ...props }) => (
    <div className="md-table"><table {...props} /></div>
  ),
};

/** Assistant message markdown: paragraphs, lists, blockquotes, inline code, code blocks (screen 02), tables. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
