import { Capacitor } from '@capacitor/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { isDemoMode } from './lib/demo-env';
import './index.css';

function renderApp() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

const demoMode = isDemoMode();

if (demoMode) {
  void import('./lib/demo-mode')
    .then(({ installDemoRuntime }) => {
      installDemoRuntime();
      renderApp();
    })
    .catch(() => {
      renderApp();
    });
} else {
  if (!Capacitor.isNativePlatform() && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let notifiedUpdate = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || notifiedUpdate) return;
        notifiedUpdate = true;
        window.dispatchEvent(new CustomEvent('pocketdeck:sw-updated'));
      });

      navigator.serviceWorker
        .register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
              void reg.update().catch(() => {});
            }
          });
        })
        .catch(() => {});
    });
  }
  renderApp();
}
