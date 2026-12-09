import { useToasts } from '../lib/toast';
import { useT } from '../i18n';

/** The messages pushed with toast(), drawn at the bottom of the window. */
export function Toasts() {
  const t = useT();
  const toasts = useToasts((s) => s.toasts);
  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className="toast">
          <span className="toast__text">{t(x.text)}</span>
          {x.action && <button type="button" className="toast__action" onClick={() => { x.action!.run(); useToasts.getState().dismiss(x.id); }}>{t(x.action.label)}</button>}
          <button type="button" className="toast__close" onClick={() => useToasts.getState().dismiss(x.id)} aria-label={t('Close')}>×</button>
        </div>
      ))}
    </div>
  );
}
