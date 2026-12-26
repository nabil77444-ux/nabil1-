import type { CardDoc } from '../types/taibah';
import { normalizePhone } from '../lib/cardOwnership';
import { safeNumber } from '../lib/safeUtils';

/**
 * Centralized Real-Time Listener Registry & Indexed Memory Store (`centralRealtimeStore.ts`)
 * for TAIBAH NET.
 *
 * 1. Guarantees zero duplicate or leaked Firestore `onSnapshot` subscriptions when the active user
 *    signs out, switches accounts, or reconnects on unstable mobile networks.
 * 2. Maintains O(1) live in-memory indexes (`Map<ownerKey, CardDoc[]>` and `Map<packagePrice, CardDoc[]>`)
 *    so Inspection, Reports, and Topup screens open in <100ms without re-downloading entire collections.
 */

type UnsubscribeFn = () => void;
type StoreChangeListener = () => void;

class CentralRealtimeStore {
  private subscriptions = new Map<string, UnsubscribeFn>();
  private activeScopeKey = '';

  // Live indexed card caches (single source per card ID)
  private cardsById = new Map<string, CardDoc>();
  private cardsByOwnerKey = new Map<string, CardDoc[]>();
  private cardsByPackagePrice = new Map<number, CardDoc[]>();
  private cardsVersion = 0;
  private lastCardsSyncAtMs = 0;
  private changeListeners = new Set<StoreChangeListener>();

  // Lightweight cached collection buckets keyed by source name
  private cardBuckets = new Map<string, Map<string, CardDoc>>();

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
   * Switch active user/session scope — clears every listener and cached index from the previous scope automatically.
   */
  public ensureScope(scopeKey: string): void {
    if (this.activeScopeKey && this.activeScopeKey !== scopeKey) {
      this.clearAll();
    }
    this.activeScopeKey = scopeKey;
  }

  /**
   * Unsubscribe and remove all active listeners & in-memory indexes cleanly (e.g. sign-out).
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
    this.cardBuckets.clear();
    this.cardsById.clear();
    this.cardsByOwnerKey.clear();
    this.cardsByPackagePrice.clear();
    this.cardsVersion += 1;
    this.lastCardsSyncAtMs = 0;
    this.emitChange();
  }

  /**
   * Subscribe to indexed card cache updates (returns unsubscribe function).
   */
  public subscribeCards(listener: StoreChangeListener): UnsubscribeFn {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(): void {
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors
      }
    }
  }

  /**
   * Replace a named card source bucket and rebuild O(1) owner & package-price indexes immediately.
   */
  public setCardBucket(bucketKey: string, cards: CardDoc[]): void {
    const map = new Map<string, CardDoc>();
    for (const c of cards) {
      if (c && c.id) {
        map.set(c.id, c);
      }
    }
    this.cardBuckets.set(bucketKey, map);
    this.rebuildCardIndexes();
  }

  /**
   * Merge/upsert cards directly into a bucket (e.g. from on-demand inspection or topup transfer).
   */
  public upsertCards(bucketKey: string, cards: CardDoc[]): void {
    if (!cards.length) return;
    let map = this.cardBuckets.get(bucketKey);
    if (!map) {
      map = new Map<string, CardDoc>();
      this.cardBuckets.set(bucketKey, map);
    }
    for (const c of cards) {
      if (c && c.id) {
        map.set(c.id, c);
      }
    }
    this.rebuildCardIndexes();
  }

  public clearCardBucket(bucketKey: string): void {
    if (!this.cardBuckets.has(bucketKey)) return;
    this.cardBuckets.delete(bucketKey);
    this.rebuildCardIndexes();
  }

  private rebuildCardIndexes(): void {
    const merged = new Map<string, CardDoc>();
    for (const bucket of this.cardBuckets.values()) {
      for (const [id, card] of bucket.entries()) {
        merged.set(id, card);
      }
    }

    const byOwner = new Map<string, CardDoc[]>();
    const byPrice = new Map<number, CardDoc[]>();

    const pushOwnerKey = (rawKey: unknown, card: CardDoc) => {
      if (typeof rawKey !== 'string' && typeof rawKey !== 'number') return;
      const clean = String(rawKey).trim();
      if (!clean) return;
      let list = byOwner.get(clean);
      if (!list) {
        list = [];
        byOwner.set(clean, list);
      }
      list.push(card);
    };

    for (const card of merged.values()) {
      // Owner keys: ownerId, ownerDocId, normalized ownerPhone, clientId, assignedTo
      pushOwnerKey(card.ownerId, card);
      if (card.ownerDocId && card.ownerDocId !== card.ownerId) {
        pushOwnerKey(card.ownerDocId, card);
      }
      const normPhone = normalizePhone(card.ownerPhone);
      if (normPhone.length >= 7) {
        pushOwnerKey(`phone:${normPhone}`, card);
      }
      if (card.clientId && card.clientId !== card.ownerId) {
        pushOwnerKey(card.clientId, card);
      }
      if (card.assignedTo && card.assignedTo !== card.ownerId && card.assignedTo !== card.clientId) {
        pushOwnerKey(card.assignedTo, card);
      }

      // Price index
      const rawPrice = safeNumber(card.price, 0) || safeNumber(String(card.packageId || '').replace(/[^\d]/g, ''), 0);
      if (rawPrice > 0) {
        let pList = byPrice.get(rawPrice);
        if (!pList) {
          pList = [];
          byPrice.set(rawPrice, pList);
        }
        pList.push(card);
      }
    }

    this.cardsById = merged;
    this.cardsByOwnerKey = byOwner;
    this.cardsByPackagePrice = byPrice;
    this.cardsVersion += 1;
    this.lastCardsSyncAtMs = Date.now();
    this.emitChange();
  }

  public getCardsVersion(): number {
    return this.cardsVersion;
  }

  public getLastCardsSyncAtMs(): number {
    return this.lastCardsSyncAtMs;
  }

  public getAllCards(): CardDoc[] {
    return Array.from(this.cardsById.values());
  }

  public getCardsByPackagePrice(price: number): CardDoc[] {
    return this.cardsByPackagePrice.get(price) || [];
  }

  /**
   * Instant O(1) multi-key lookup across owner tokens & normalized phone.
   */
  public getCardsForOwnerKeys(keys: string[], normalizedPhone?: string): CardDoc[] {
    const out = new Map<string, CardDoc>();
    for (const k of keys) {
      const clean = (k || '').trim();
      if (!clean) continue;
      const list = this.cardsByOwnerKey.get(clean);
      if (!list) continue;
      for (const c of list) {
        out.set(c.id, c);
      }
    }
    const normPhone = normalizePhone(normalizedPhone);
    if (normPhone.length >= 7) {
      const list = this.cardsByOwnerKey.get(`phone:${normPhone}`);
      if (list) {
        for (const c of list) {
          out.set(c.id, c);
        }
      }
    }
    return Array.from(out.values());
  }
}

export const centralRealtimeStore = new CentralRealtimeStore();
