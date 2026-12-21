import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { captureClientViewFromUrl, installClientViewFetch } from './lib/clientView';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/chat.css';
import './styles/cards.css';
import './styles/details.css';
import './styles/modals.css';
import './styles/viewer.css';
import './styles/voice.css';
import './styles/responsive.css';
import './styles/glass.css';

// Per-tab client view token in ?client=: kept for this tab and added to its API calls before the app boots.
captureClientViewFromUrl();
installClientViewFetch();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
      // A deploy replaces the service worker: take the new one and reload the page once, so nobody stays on an old build.
      let reloading = false;
      const reload = () => { if (!reloading) { reloading = true; window.location.reload(); } };
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reload(); });
      reg.update().catch(() => undefined);
      setInterval(() => { void reg.update().catch(() => undefined); }, 5 * 60_000);
    }).catch(() => undefined);
  });
}
