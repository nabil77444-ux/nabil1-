import { Capacitor } from '@capacitor/core';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { notifyUpdaterReady } from './services/updaterService';

// Confirm active OTA bundle immediately at native app startup so @capgo/capacitor-updater never rolls back
try {
  notifyUpdaterReady();
} catch {
  // Non-fatal on web preview
}

// Disable & unregister any stale Web Service Worker inside native Android APK/OTA WebView
// to eliminate ChunkLoadError and PWA-vs-OTA caching conflicts permanently.
if (typeof window !== 'undefined') {
  try {
    if (Capacitor.isNativePlatform() && 'serviceWorker' in navigator) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => false))))
        .catch(() => {});
      if ('caches' in window) {
        void window.caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys
                .filter((k) => /workbox|precache|vite-pwa|taibah-sw|runtime/i.test(k))
                .map((k) => window.caches.delete(k).catch(() => false))
            )
          )
          .catch(() => {});
      }
    }
  } catch {
    // Non-fatal guard
  }
}

// Global resilience guard: prevent transient Firestore offline/quota/assertion or
// native-plugin web-preview promise rejections from crashing the UI or kicking out the user.
if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = (reason instanceof Error ? reason.message : String(reason || '')).toLowerCase();
    const code =
      reason && typeof reason === 'object' && 'code' in reason
        ? String((reason as { code?: unknown }).code || '').toLowerCase()
        : '';

    const isFirestoreAssertion =
      msg.includes('internal assertion failed') ||
      (msg.includes('firestore') && msg.includes('unexpected state'));

    if (isFirestoreAssertion) {
      try {
        sessionStorage.setItem('taibah_fs_mem_fallback_v1', '1');
      } catch {
        // ignore
      }
    }

    const isRecoverableAsyncError =
      code === 'unavailable' ||
      code === 'resource-exhausted' ||
      code === 'failed-precondition' ||
      code === 'cloud/timeout' ||
      msg.includes('could not reach cloud firestore') ||
      msg.includes('client is offline') ||
      msg.includes('firestore shutting down') ||
      msg.includes('already been terminated') ||
      msg.includes('quota') ||
      isFirestoreAssertion ||
      msg.includes('not implemented on web') ||
      msg.includes('plugin is not implemented') ||
      msg.includes('network-request-failed');

    if (isRecoverableAsyncError) {
      event.preventDefault();
    }
  });

  window.addEventListener('error', (event) => {
    const msg = (event.error instanceof Error ? event.error.message : String(event.message || '')).toLowerCase();
    const isFirestoreInternalAssertion =
      msg.includes('internal assertion failed') ||
      (msg.includes('firestore') && msg.includes('unexpected state'));
    if (isFirestoreInternalAssertion) {
      try {
        sessionStorage.setItem('taibah_fs_mem_fallback_v1', '1');
      } catch {
        // ignore
      }
      event.preventDefault();
    }
  });
}

createRoot(document.getElementById('root')!).render(<App />);
