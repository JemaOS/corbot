import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** 50% black scrim + centered dialog. Escape and scrim click close. Focus is trapped loosely (restored on close). */
export function Modal({ onClose, children, className, label, top }: { onClose: () => void; children: ReactNode; className?: string; label: string; top?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // The latest onClose, without making the effect below run again on every render: a parent that passes
  // a fresh arrow function on each keystroke would otherwise have its focus moved back and forth on each
  // letter (focus left the field, came back a moment later, and keys were lost in between).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close.current(); } };
    window.addEventListener('keydown', k);
    const t = setTimeout(() => {
      const root = ref.current;
      const el = root?.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, select') ?? root?.querySelector<HTMLElement>('[autofocus], button');
      el?.focus();
    });
    return () => { window.removeEventListener('keydown', k); clearTimeout(t); prev?.focus?.(); };
  }, []);
  return createPortal(
    <div className="modal-root">
      <div className="modal-scrim" onMouseDown={onClose} />
      <div ref={ref} className={`modal ${className ?? ''}`} role="dialog" aria-modal="true" aria-label={label} style={top !== undefined ? { marginTop: top } : undefined}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
