import { StrictMode } from 'react';
import { watchRegistration } from './lib/swUpdate';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { LanguageProvider } from './i18n/LanguageContext';
import { initErrorMonitoring } from './lib/monitoring';
import './index.css';

// Error monitoring is a no-op unless VITE_SENTRY_DSN is configured. The SDK is
// loaded lazily, only when a DSN exists.
void initErrorMonitoring();

// Register the service worker so the app is installable and opens offline.
// Only in a production build: a service worker in dev serves stale modules and
// makes every edit look like it did not apply.
const _env = (import.meta as unknown as { env?: { PROD?: boolean } }).env ?? {};
if (_env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        // A new build waits. The banner asks the player and the worker swaps
        // on request; this listener performs exactly one reload.
        let reloading = false;
        watchRegistration(
          registration as unknown as Parameters<typeof watchRegistration>[0],
          Boolean(navigator.serviceWorker.controller),
          () => {
            if (reloading) return;
            reloading = true;
            window.location.reload();
          },
        );
      })
      .catch(() => {
        // A failed registration must never break the app.
      });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
);
