import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Icon } from './Icon';

interface HastNode {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function cellText(n: HastNode | undefined): string {
  if (!n) return '';
  if (n.type === 'text') return n.value ?? '';
  if (n.tagName === 'br') return '\n';
  if (n.tagName === 'img') return String(n.properties?.alt ?? '');
  return (n.children ?? []).map(cellText).join('');
}

/** Header and body cells as plain text, read from the table's syntax tree. */
function tableRows(node: HastNode | undefined): { head: string[]; rows: string[][] } {
  const trs: { isHead: boolean; cells: string[] }[] = [];
  const walk = (n: HastNode) => {
    if (n.tagName === 'tr') {
      let isHead = false;
      const cells: string[] = [];
      for (const c of n.children ?? []) {
        if (c.tagName === 'th' || c.tagName === 'td') {
          if (c.tagName === 'th') isHead = true;
          cells.push(cellText(c).trim());
        }
      }
      trs.push({ isHead, cells });
      return;
    }
    for (const c of n.children ?? []) walk(c);
  };
  if (node) walk(node);
  const firstIsHead = trs.length > 0 && trs[0].isHead;
  const head = firstIsHead ? trs[0].cells : (trs[0]?.cells.map(() => '') ?? []);
  const rows = (firstIsHead ? trs.slice(1) : trs).map((t) => t.cells);
  return { head, rows };
}

function toMarkdown(head: string[], rows: string[][]): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  const line = (cells: string[]) => `| ${cells.map(esc).join(' | ')} |`;
  return [line(head), `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => line(head.map((_, i) => r[i] ?? '')))].join('\n');
}

function toCsv(head: string[], rows: string[][]): string {
  const esc = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [head, ...rows].map((r) => head.map((_, i) => esc(r[i] ?? '')).join(',')).join('\r\n');
}

/** A Markdown table as a card, with Copy as Markdown and Copy as CSV under it. */
export const TableCard = memo(function TableCard({ node, children }: { node?: unknown; children?: ReactNode }) {
  const t = useT();
  const [copied, setCopied] = useState<'md' | 'csv' | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const { head, rows } = tableRows(node as HastNode | undefined);
  const hasData = rows.length > 0 || head.some((c) => c);

  const copy = (kind: 'md' | 'csv') => {
    const text = kind === 'csv' ? toCsv(head, rows) : toMarkdown(head, rows);
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(kind);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), 1600);
    }).catch(() => undefined);
  };

  return (
    <div className="md-table-card">
      <div className="md-table-card__scroll"><table>{children}</table></div>
      {hasData && (
        <div className="md-table-card__actions">
          <button type="button" className="md-table-card__copy" onClick={() => copy('md')}>
            <Icon name={copied === 'md' ? 'check' : 'copy'} size={13} opacity={0.65} /> {copied === 'md' ? t('Copied') : t('Copy as Markdown')}
          </button>
          <button type="button" className="md-table-card__copy" onClick={() => copy('csv')}>
            <Icon name={copied === 'csv' ? 'check' : 'copy'} size={13} opacity={0.65} /> {copied === 'csv' ? t('Copied') : t('Copy as CSV')}
          </button>
        </div>
      )}
    </div>
  );
});
