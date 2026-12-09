import { createPortal } from 'react-dom';
import { Menu, type MenuItem } from './Menu';

export interface Anchor { x: number; y: number }

/**
 * A menu drawn on the page itself, at a point, instead of inside its parent. A menu anchored by its
 * parent is cut off by any scrolling container around it (a strip of tabs, a sidebar, a tree).
 */
export function AnchoredMenu({ at, items, onClose }: { at: Anchor | null; items: MenuItem[]; onClose: () => void }) {
  if (!at) return null;
  return createPortal(
    <div className="menu-anchor" style={{ left: at.x, top: at.y }}>
      <Menu onClose={onClose} items={items} />
    </div>,
    document.body,
  );
}

/** Where a menu opens for a button: under it, kept inside the window. */
export function anchorOf(el: HTMLElement): Anchor {
  const r = el.getBoundingClientRect();
  return { x: Math.min(r.left, window.innerWidth - 220), y: r.bottom + 4 };
}
