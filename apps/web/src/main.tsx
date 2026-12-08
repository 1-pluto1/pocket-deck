import { Capacitor } from '@capacitor/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { installDemoRuntime, isDemoMode } from './lib/demo-mode';
import './index.css';

const demoMode = isDemoMode();
if (demoMode) {
  installDemoRuntime();
}

if (!demoMode && !Capacitor.isNativePlatform() && 'serviceWorker' in navigator) {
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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
