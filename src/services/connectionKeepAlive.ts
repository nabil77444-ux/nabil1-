import { Capacitor } from '@capacitor/core';
import { enableNetwork } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { autoSyncEngine } from './autoSyncEngine';

/**
 * Rock-Solid Firestore Connection Keep-Alive (`connectionKeepAlive.ts`) for TAIBAH NET.
 *
 * Prevents silent stale sockets / dropped streams on mobile networks (4G <-> Wi-Fi transitions,
 * Android background/foreground resume, browser tab switches) by:
 * 1. Watching `window.online`/`offline`, `document.visibilitychange`, Capacitor `App.appStateChange`,
 *    and `@capacitor/network` `networkStatusChange`.
 * 2. Re-enabling Firestore networking (`enableNetwork(db)`) automatically on reconnect/resume.
 * 3. Triggering `autoSyncEngine.scheduleSync(...)` within <1s to flush `offlineSyncQueue` seamlessly.
 */

type ReconnectCallback = (reason: string) => void;

class FirestoreConnectionKeepAlive {
  private started = false;
  private wasOffline = false;
  private lastConnectionType = '';
  private lastWakeAt = 0;
  private lastReconnectNotifyAt = 0;
  private networkHandle: { remove: () => Promise<void> } | null = null;
  private appHandle: { remove: () => Promise<void> } | null = null;
  private onReconnect: ReconnectCallback | null = null;

  private isNativeSafe(): boolean {
    try {
      return Capacitor.isNativePlatform();
    } catch {
      return false;
    }
  }

  private wakeNetworkAndFlush(reason: string, forceNetworkRecover: boolean): void {
    const now = Date.now();
    const shouldRecoverNetwork = forceNetworkRecover || this.wasOffline;

    // Coalesce burst events; avoid thrashing Firestore watch streams on rapid tab/app switches.
    if (now - this.lastWakeAt < (shouldRecoverNetwork ? 5000 : 2500)) return;
    this.lastWakeAt = now;

    if (shouldRecoverNetwork) {
      this.wasOffline = false;
      void enableNetwork(db).catch(() => {
        // Safe to ignore if already enabled or temporarily offline
      });
    }

    autoSyncEngine.scheduleSync(`keepalive_${reason}`, 350, false);

    // Only notify listeners to refresh on genuine offline->online or network interface changes.
    if (shouldRecoverNetwork && this.onReconnect && now - this.lastReconnectNotifyAt >= 12000) {
      this.lastReconnectNotifyAt = now;
      try {
        this.onReconnect(reason);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private handleOffline = () => {
    this.wasOffline = true;
  };

  private handleOnline = () => {
    this.wakeNetworkAndFlush('window_online', true);
  };

  private handleVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        // Never force enableNetwork(db) mid-stream while already online — only flush offline queue.
        this.wakeNetworkAndFlush('visibility_resume', false);
      }
    }
  };

  public start(onReconnect?: ReconnectCallback): void {
    this.onReconnect = onReconnect || null;
    if (this.started) return;
    this.started = true;
    this.wasOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;

    if (typeof window !== 'undefined') {
      window.addEventListener('offline', this.handleOffline);
      window.addEventListener('online', this.handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }

    if (this.isNativeSafe()) {
      void import('@capacitor/network')
        .then(async ({ Network }) => {
          if (!this.started) return;
          try {
            const initial = await Network.getStatus();
            this.lastConnectionType = String(initial?.connectionType || '');
            this.wasOffline = !initial?.connected;
          } catch {
            // ignore
          }
          const handle = await Network.addListener('networkStatusChange', (status) => {
            if (!this.started) return;
            const nextType = String(status?.connectionType || '');
            const switchedInterface =
              Boolean(this.lastConnectionType) &&
              Boolean(nextType) &&
              nextType !== this.lastConnectionType;
            this.lastConnectionType = nextType;
            if (!status?.connected) {
              this.wasOffline = true;
              return;
            }
            if (this.wasOffline || switchedInterface) {
              this.wakeNetworkAndFlush(switchedInterface ? `switch_${nextType}` : 'native_online', true);
            }
          });
          if (!this.started) {
            void handle.remove().catch(() => {});
          } else {
            this.networkHandle = handle;
          }
        })
        .catch(() => {
          // Graceful fallback to browser events on web/legacy devices
        });

      void import('@capacitor/app')
        .then(async ({ App }) => {
          if (!this.started) return;
          const handle = await App.addListener('appStateChange', ({ isActive }) => {
            if (!this.started || !isActive) return;
            this.wakeNetworkAndFlush('app_foreground', false);
          });
          if (!this.started) {
            void handle.remove().catch(() => {});
          } else {
            this.appHandle = handle;
          }
        })
        .catch(() => {
          // ignore
        });
    }
  }

  public stop(): void {
    this.started = false;
    this.onReconnect = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', this.handleOffline);
      window.removeEventListener('online', this.handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
    if (this.networkHandle) {
      void this.networkHandle.remove().catch(() => {});
      this.networkHandle = null;
    }
    if (this.appHandle) {
      void this.appHandle.remove().catch(() => {});
      this.appHandle = null;
    }
  }
}

export const connectionKeepAlive = new FirestoreConnectionKeepAlive();
