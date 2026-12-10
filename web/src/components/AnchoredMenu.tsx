import { createPortal } from 'react-dom';
import { Menu, type MenuItem } from './Menu';

export interface Anchor { x: number; y: number }

/**
 * A menu drawn on the page itself, at a point, instead of inside its parent. A menu anchored by its
 * parent is cut off by any scrolling container around it (a strip of tabs, a sidebar, a tree).
 */
export function AnchoredMenu({ at, items, onClose }: { at: Anchor | null; items: MenuItem[]; onClose: () => void }) {
  if (!at) return null;
  // A menu that would run past the bottom of the window opens upward instead.
  const room = window.innerHeight - at.y;
  const up = room < 240 && at.y > 240;
  return createPortal(
    <div className="menu-anchor" style={{ left: at.x, top: at.y }}>
      <Menu onClose={onClose} items={items} placement={up ? 'above' : 'below'} />
    </div>,
    document.body,
  );
}

/** Where a menu opens for a button: under it, kept inside the window. A button that is gone opens the menu at the corner. */
export function anchorOf(el: HTMLElement | null): Anchor {
  const r = el?.getBoundingClientRect();
  if (!r) return { x: 8, y: 8 };
  return { x: Math.min(r.left, window.innerWidth - 220), y: r.bottom + 4 };
}
