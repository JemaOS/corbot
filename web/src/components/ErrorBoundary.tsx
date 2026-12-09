import { Component, type ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  children: ReactNode;
  /** Render nothing on error instead of the panel: for the layers that float above the app. */
  silent?: boolean;
  /** What the first button does; the panel always offers a reload as well. */
  onBack?: () => void;
  backLabel?: string;
}

interface State { error: Error | null }

/**
 * A render error must never take the whole app down: React drops the tree it cannot draw, which
 * leaves a blank page. This keeps the page alive and says what happened instead.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State { return { error }; }

  componentDidCatch(error: Error, info: unknown) { console.error('[corbot] a screen could not be drawn', error, info); }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.silent) return null;
    return (
      <div className="crash" role="alert">
        <div className="crash__title">{t('Something went wrong.')}</div>
        <div className="crash__sub">{t('This screen could not be shown. Nothing was lost.')}</div>
        <div className="crash__actions">
          {this.props.onBack && (
            <button type="button" className="btn btn--primary btn--sm" onClick={() => { this.setState({ error: null }); this.props.onBack?.(); }}>
              {this.props.backLabel ?? t('Back to chat')}
            </button>
          )}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => location.reload()}>{t('Reload')}</button>
        </div>
      </div>
    );
  }
}
