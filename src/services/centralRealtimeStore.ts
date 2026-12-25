/**
 * Centralized Real-Time Listener Registry (`centralRealtimeStore.ts`) for TAIBAH NET.
 *
 * Guarantees zero duplicate or leaked Firestore `onSnapshot` subscriptions when the active user
 * signs out, switches accounts, or reconnects on unstable mobile networks.
 */

type UnsubscribeFn = () => void;

class CentralRealtimeStore {
  private subscriptions = new Map<string, UnsubscribeFn>();
  private activeScopeKey = '';

  /**
   * Bind a named subscription to the registry; automatically tears down any prior listener
   * registered under the same key to prevent duplicate snapshot traffic.
   */
  public register(key: string, unsubscribe: UnsubscribeFn): void {
    this.unregister(key);
    this.subscriptions.set(key, unsubscribe);
  }

  /**
   * Safely detach and invoke a single named unsubscribe function.
   */
  public unregister(key: string): void {
    const existing = this.subscriptions.get(key);
    if (!existing) return;
    this.subscriptions.delete(key);
    try {
      existing();
    } catch {
      // Ignore cleanup errors on closed Firestore instances
    }
  }

  /**
   * Switch active user/session scope — clears every listener from the previous scope automatically.
   */
  public ensureScope(scopeKey: string): void {
    if (this.activeScopeKey && this.activeScopeKey !== scopeKey) {
      this.clearAll();
    }
    this.activeScopeKey = scopeKey;
  }

  /**
   * Unsubscribe and remove all active listeners cleanly (e.g. sign-out or unmount).
   */
  public clearAll(): void {
    for (const unsub of this.subscriptions.values()) {
      try {
        unsub();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.subscriptions.clear();
  }
}

export const centralRealtimeStore = new CentralRealtimeStore();
