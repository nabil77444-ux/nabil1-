/**
 * Safe Storage & Cache Cleanup Service for TAIBAH NET
 *
 * Cleans ONLY temporary, abandoned, legacy, or corrupted storage entries
 * without EVER touching critical operational data:
 *  - localAuthVault (instant hybrid login)
 *  - offlineSyncQueue / taibah_offline_* (pending offline operations)
 *  - pendingSoldCardIds (anti-double-sale lock)
 *  - active cached cards & IndexedDB offline stores
 *  - biometric credentials & user preferences / theme / saved username
 *  - OTA update check metadata
 */

const PROTECTED_LOCAL_KEYS = new Set<string>([
  'taibah_net_auth_vault_v1',
  'taibah_auth_vault_v1',
  'taibah_local_auth_vault',
  'taibah_offline_sync_queue_v1',
  'taibah_offline_queue_v1',
  'taibah_pending_sold_card_ids_v1',
  'taibah_pending_sold_cards_v1',
  'taibah_offline_cards_cache_v1',
  'taibah_recent_direct_sales_v1',
  'taibah_saved_username',
  'taibah_saved_identifier',
  'taibah_saved_identifier_v1',
  'taibah_theme',
  'taibah_theme_v1',
  'taibah_dark_mode',
  'taibah_hide_numbers_v1',
  'taibah_last_update_check_at',
  'taibah_last_update_check_info_v1',
  'taibah_last_sync_at',
  'taibah_installed_ota_version',
  'taibah_applied_ota_version_v1',
  'taibah_applied_ota_build_number_v1',
  'taibah_ota_version',
  'taibah_biometric_enabled',
  'taibah_biometric_user',
  'taibah_biometric_vault',
  'taibah_remember_me',
]);

const PROTECTED_PREFIXES = [
  'taibah_net_auth',
  'taibah_auth_vault',
  'taibah_local_auth',
  'taibah_offline_',
  'taibah_pending_sold',
  'taibah_cards_cache',
  'taibah_biometric',
  'taibah_recent_direct_sales',
  'taibah_last_update',
  'taibah_last_sync',
  'taibah_ota_',
  'taibah_installed_',
  'taibah_applied_ota_',
  'taibah_theme',
  'taibah_dark',
  'taibah_hide_numbers',
  'taibah_saved_',
  'firebase:',
  'CapacitorStorage.',
];

const TEMPORARY_PREFIXES = [
  'taibah_tmp_',
  'taibah_temp_',
  'taibah_export_tmp_',
  'taibah_pdf_tmp_',
  'taibah_preview_',
  'taibah_draft_old_',
  'tmp_',
  'temp_',
];

const LAST_CLEANUP_KEY = 'taibah_last_safe_cleanup_at';

function isProtectedKey(key: string): boolean {
  if (PROTECTED_LOCAL_KEYS.has(key)) return true;
  return PROTECTED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isTemporaryKey(key: string): boolean {
  return TEMPORARY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export interface StorageCleanupResult {
  removedLocalKeys: number;
  removedSessionKeys: number;
  clearedBrowserCaches: number;
  freedBytesApprox: number;
  completedAt: string;
}

/**
 * Runs safe non-destructive cleanup of temporary/corrupted caches.
 * @param manual If true, runs immediately regardless of cooldown and clears safe browser preview caches.
 */
export async function runSafeStorageCleanup(manual = false): Promise<StorageCleanupResult> {
  let removedLocalKeys = 0;
  let removedSessionKeys = 0;
  let clearedBrowserCaches = 0;
  let freedBytesApprox = 0;

  try {
    if (!manual && typeof window !== 'undefined' && window.localStorage) {
      const lastRun = Number(window.localStorage.getItem(LAST_CLEANUP_KEY) || '0');
      // Auto-run at most once every 12 hours to avoid unnecessary work on rapid reloads
      if (Number.isFinite(lastRun) && lastRun > 0 && Date.now() - lastRun < 12 * 60 * 60 * 1000) {
        return {
          removedLocalKeys: 0,
          removedSessionKeys: 0,
          clearedBrowserCaches: 0,
          freedBytesApprox: 0,
          completedAt: new Date(lastRun).toISOString(),
        };
      }
    }

    // 1. Safe localStorage pass: remove ONLY explicitly temporary keys OR unparseable corrupted JSON leftovers
    if (typeof window !== 'undefined' && window.localStorage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (!key || key === LAST_CLEANUP_KEY) continue;
        if (isProtectedKey(key)) continue;

        const raw = window.localStorage.getItem(key);
        if (raw == null) continue;

        if (isTemporaryKey(key)) {
          keysToRemove.push(key);
          freedBytesApprox += raw.length * 2;
          continue;
        }

        // Remove clearly corrupted JSON only for non-protected taibah_* legacy keys
        if (key.startsWith('taibah_') && (raw.startsWith('{') || raw.startsWith('['))) {
          try {
            JSON.parse(raw);
          } catch {
            keysToRemove.push(key);
            freedBytesApprox += raw.length * 2;
          }
        }
      }

      for (const k of keysToRemove) {
        try {
          window.localStorage.removeItem(k);
          removedLocalKeys++;
        } catch {
          // ignore
        }
      }
    }

    // 2. Safe sessionStorage pass: remove temporary export/preview artifacts
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const sessionToRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const key = window.sessionStorage.key(i);
        if (!key) continue;
        if (isProtectedKey(key)) continue;
        if (isTemporaryKey(key) || (manual && key.startsWith('taibah_cache_'))) {
          const val = window.sessionStorage.getItem(key) || '';
          sessionToRemove.push(key);
          freedBytesApprox += val.length * 2;
        }
      }
      for (const k of sessionToRemove) {
        try {
          window.sessionStorage.removeItem(k);
          removedSessionKeys++;
        } catch {
          // ignore
        }
      }
    }

    // 3. Safe CacheStorage pass (ONLY temporary/obsolete caches, NEVER active SW/app shell caches)
    if (typeof window !== 'undefined' && 'caches' in window) {
      try {
        const cacheNames = await window.caches.keys();
        for (const name of cacheNames) {
          const lower = name.toLowerCase();
          if (
            lower.includes('temp') ||
            lower.includes('tmp') ||
            lower.includes('old') ||
            lower.includes('legacy') ||
            lower.includes('export-preview')
          ) {
            const deleted = await window.caches.delete(name);
            if (deleted) clearedBrowserCaches++;
          }
        }
      } catch {
        // ignore CacheStorage restrictions in WebView/iframe
      }
    }

    // 4. Safe IndexedDB pass: remove ONLY explicitly temporary/legacy preview DBs
    // (NEVER touch Firebase/Firestore persistence, taibah offline cards, auth vault, or invoices)
    if (
      typeof window !== 'undefined' &&
      'indexedDB' in window &&
      typeof window.indexedDB.databases === 'function'
    ) {
      try {
        const dbs = await window.indexedDB.databases();
        for (const dbInfo of dbs) {
          const dbName = String(dbInfo?.name || '').trim();
          if (!dbName) continue;
          const lower = dbName.toLowerCase();
          const isStrictlyProtectedDb =
            lower.includes('firebase') ||
            lower.includes('firestore') ||
            lower.includes('offline') ||
            lower.includes('cards') ||
            lower.includes('vault') ||
            lower.includes('auth') ||
            lower.includes('invoice') ||
            lower.includes('sync') ||
            lower.includes('workbox');
          if (isStrictlyProtectedDb) continue;

          if (
            lower.startsWith('taibah_tmp_') ||
            lower.startsWith('taibah_temp_') ||
            lower.startsWith('taibah_preview_') ||
            lower.startsWith('taibah_export_tmp_')
          ) {
            window.indexedDB.deleteDatabase(dbName);
            clearedBrowserCaches++;
          }
        }
      } catch {
        // Non-fatal on browsers without indexedDB.databases()
      }
    }

    const nowMs = Date.now();
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(LAST_CLEANUP_KEY, String(nowMs));
      } catch {
        // ignore quota errors
      }
    }

    return {
      removedLocalKeys,
      removedSessionKeys,
      clearedBrowserCaches,
      freedBytesApprox,
      completedAt: new Date(nowMs).toISOString(),
    };
  } catch {
    return {
      removedLocalKeys,
      removedSessionKeys,
      clearedBrowserCaches,
      freedBytesApprox,
      completedAt: new Date().toISOString(),
    };
  }
}
