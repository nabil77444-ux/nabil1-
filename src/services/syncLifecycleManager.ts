import { Capacitor } from '@capacitor/core';
import { autoSyncEngine } from './autoSyncEngine';

/**
 * Sync Lifecycle Manager (`syncLifecycleManager.ts`) for TAIBAH NET.
 * Coordinates clean app resume & genuine offline->online network transitions
 * without tearing down healthy Firestore watch streams unnecessarily.
 */

class SyncLifecycleManager {
  private started = false;
  private wasOffline = false;
  private appHandle: { remove: () => Promise<void> } | null = null;
  private netHandle: { remove: () => Promise<void> } | null = null;
  private onFreshPull: (() => void) | null = null;

  public start(onFreshPull?: () => void): void {
    this.onFreshPull = onFreshPull || null;
    if (this.started) return;
    this.started = true;
    this.wasOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;

    if (typeof window !== 'undefined') {
      window.addEventListener('offline', this.handleOffline);
      window.addEventListener('online', this.handleOnline);
    }

    let isNative = false;
    try {
      isNative = Capacitor.isNativePlatform();
    } catch {
      isNative = false;
    }

    if (isNative) {
      void import('@capacitor/app')
        .then(async ({ App }) => {
          if (!this.started) return;
          const handle = await App.addListener('appStateChange', ({ isActive }) => {
            if (!this.started || !isActive) return;
            autoSyncEngine.scheduleSync('lifecycle_foreground', 300, true);
          });
          if (!this.started) {
            void handle.remove().catch(() => {});
          } else {
            this.appHandle = handle;
          }
        })
        .catch(() => {});

      void import('@capacitor/network')
        .then(async ({ Network }) => {
          if (!this.started) return;
          const handle = await Network.addListener('networkStatusChange', (status) => {
            if (!this.started) return;
            if (!status?.connected) {
              this.wasOffline = true;
              return;
            }
            if (this.wasOffline) {
              this.wasOffline = false;
              autoSyncEngine.scheduleSync('lifecycle_net_recover', 250, true);
              this.onFreshPull?.();
            }
          });
          if (!this.started) {
            void handle.remove().catch(() => {});
          } else {
            this.netHandle = handle;
          }
        })
        .catch(() => {});
    }
  }

  private handleOffline = () => {
    this.wasOffline = true;
  };

  private handleOnline = () => {
    this.wasOffline = false;
    autoSyncEngine.scheduleSync('lifecycle_online', 250, true);
    this.onFreshPull?.();
  };

  public stop(): void {
    this.started = false;
    this.onFreshPull = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', this.handleOffline);
      window.removeEventListener('online', this.handleOnline);
    }
    if (this.appHandle) {
      void this.appHandle.remove().catch(() => {});
      this.appHandle = null;
    }
    if (this.netHandle) {
      void this.netHandle.remove().catch(() => {});
      this.netHandle = null;
    }
  }
}

export const syncLifecycleManager = new SyncLifecycleManager();
