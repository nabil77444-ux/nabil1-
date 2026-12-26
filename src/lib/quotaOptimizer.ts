/**
 * Firestore Quota Optimizer — Session Read Tracker, Quota Guard & Sync Cooldown.
 *
 * Central utility ensuring zero wasted reads across the entire app:
 * 1. Tracks every billed Firestore read inside the current session (live counter for Diagnostics).
 * 2. Remembers `resource-exhausted` gracefully until midnight Pacific reset (or next live success)
 *    WITHOUT ever wiping cached local cards or blocking offline/cached screens.
 * 3. Enforces a 15-second cooldown on manual Sync taps so rapid presses cannot burn quota.
 * 4. Stores lightweight per-collection delta sync timestamps (`lastSyncMs`).
 */

export const QUOTA_EXCEEDED_MESSAGE_AR =
  'تم بلوغ حصة القراءة اليومية لـ Firebase — يعمل التطبيق الآن من الذاكرة المحلية بأمان حتى تجدّد الحصة';

export const MANUAL_SYNC_COOLDOWN_MS = 15_000;

const QUOTA_STORAGE_KEY = 'taibah_quota_exceeded_until_v1';
const SYNC_META_STORAGE_KEY = 'taibah_sync_meta_last_ms_v1';
const DELTA_TS_PREFIX = 'taibah_delta_ts_v1_';

let sessionReadCount = 0;
const sessionReadBreakdown: Record<string, number> = {};
const readListeners = new Set<(total: number) => void>();
const quotaListeners = new Set<(exceeded: boolean) => void>();
const cooldownMap = new Map<string, number>();

/**
 * Compute next midnight Pacific Time (when Firestore free daily read quota resets).
 * Uses approximate UTC-7/UTC-8 boundary safely capped to at most 24h from now.
 */
function getNextQuotaResetMs(): number {
  const now = Date.now();
  const d = new Date(now);
  // Firestore resets at 00:00 America/Los_Angeles (07:00 UTC PDT / 08:00 UTC PST).
  const reset = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 0, 0));
  if (reset.getTime() <= now) {
    reset.setUTCDate(reset.getUTCDate() + 1);
  }
  return Math.min(reset.getTime(), now + 24 * 60 * 60 * 1000);
}

export function trackFirestoreReads(count: number, source = 'other'): void {
  const safe = Math.max(0, Math.floor(Number(count) || 0));
  if (safe === 0) return;
  sessionReadCount += safe;
  sessionReadBreakdown[source] = (sessionReadBreakdown[source] || 0) + safe;
  for (const cb of readListeners) {
    try {
      cb(sessionReadCount);
    } catch {
      // ignore listener errors
    }
  }
}

export function getSessionReadCount(): number {
  return sessionReadCount;
}

export function getSessionReadBreakdown(): Record<string, number> {
  return { ...sessionReadBreakdown };
}

export function subscribeSessionReads(cb: (total: number) => void): () => void {
  readListeners.add(cb);
  cb(sessionReadCount);
  return () => {
    readListeners.delete(cb);
  };
}

export function resetSessionReadCount(): void {
  sessionReadCount = 0;
  for (const key of Object.keys(sessionReadBreakdown)) {
    delete sessionReadBreakdown[key];
  }
  for (const cb of readListeners) {
    try {
      cb(0);
    } catch {
      // ignore
    }
  }
}

function readPersistedQuotaUntil(): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = Number(localStorage.getItem(QUOTA_STORAGE_KEY) || '0');
    return Number.isFinite(raw) ? raw : 0;
  } catch {
    return 0;
  }
}

let inMemoryQuotaUntil = readPersistedQuotaUntil();

export function isQuotaExceededActive(): boolean {
  if (inMemoryQuotaUntil <= 0) return false;
  if (Date.now() >= inMemoryQuotaUntil) {
    clearQuotaExceeded();
    return false;
  }
  return true;
}

export function markQuotaExceeded(customDurationMs?: number): void {
  const wasActive = isQuotaExceededActive();
  const until =
    typeof customDurationMs === 'number' && customDurationMs > 0
      ? Date.now() + customDurationMs
      : getNextQuotaResetMs();
  inMemoryQuotaUntil = until;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(QUOTA_STORAGE_KEY, String(until));
    }
  } catch {
    // ignore storage errors
  }
  if (!wasActive) {
    for (const cb of quotaListeners) {
      try {
        cb(true);
      } catch {
        // ignore
      }
    }
  }
}

export function clearQuotaExceeded(): void {
  const wasActive = inMemoryQuotaUntil > 0;
  inMemoryQuotaUntil = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(QUOTA_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  if (wasActive) {
    for (const cb of quotaListeners) {
      try {
        cb(false);
      } catch {
        // ignore
      }
    }
  }
}

export function subscribeQuotaExceeded(cb: (exceeded: boolean) => void): () => void {
  quotaListeners.add(cb);
  cb(isQuotaExceededActive());
  return () => {
    quotaListeners.delete(cb);
  };
}

export function getSyncCooldownRemainingMs(
  key = 'manual_sync',
  cooldownMs = MANUAL_SYNC_COOLDOWN_MS
): number {
  const last = cooldownMap.get(key) || 0;
  if (last <= 0) return 0;
  const remaining = cooldownMs - (Date.now() - last);
  return remaining > 0 ? remaining : 0;
}

export function markSyncTimestamp(key = 'manual_sync'): void {
  cooldownMap.set(key, Date.now());
}

export function readDeltaSyncMs(scopeKey: string): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = Number(localStorage.getItem(`${DELTA_TS_PREFIX}${scopeKey}`) || '0');
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function writeDeltaSyncMs(scopeKey: string, ms = Date.now()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(`${DELTA_TS_PREFIX}${scopeKey}`, String(ms));
  } catch {
    // ignore
  }
}

export function readGlobalSyncMetaMs(): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = Number(localStorage.getItem(SYNC_META_STORAGE_KEY) || '0');
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function writeGlobalSyncMetaMs(ms = Date.now()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SYNC_META_STORAGE_KEY, String(ms));
  } catch {
    // ignore
  }
}
