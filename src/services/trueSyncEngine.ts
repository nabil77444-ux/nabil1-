import { Capacitor } from '@capacitor/core';
import {
  collection,
  doc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  query,
  serverTimestamp,
  setDoc,
  waitForPendingWrites,
  where,
} from 'firebase/firestore';
import {
  ACTIVE_FIRESTORE_TRANSPORT,
  auth,
  db,
  firebaseProjectId,
  firestoreDatabaseId,
  isFirestoreInternalAssertionError,
  isFirestoreOfflineError,
  isFirestoreQuotaError,
} from '../lib/firebase';
import { normalizePhone } from '../lib/cardOwnership';
import { safeNumber, safeTimestampMs } from '../lib/safeUtils';
import { getOfflineSyncQueue } from '../lib/offlineSyncQueue';
import { getCachedAvailableCards, getPendingOfflineSales } from '../lib/offlineCards';
import { centralRealtimeStore } from './centralRealtimeStore';
import { autoSyncEngine } from './autoSyncEngine';
import {
  clearQuotaExceeded,
  isQuotaExceededActive,
  markQuotaExceeded,
  trackFirestoreReads,
} from '../lib/quotaOptimizer';
import type { TopupRequest, UserProfile } from '../types/taibah';

export type CloudHealthLevel = 'healthy' | 'warning' | 'error';

export interface CollectionHealthResult {
  key: string;
  labelAr: string;
  collectionName: string;
  ok: boolean;
  latencyMs: number;
  docsChecked: number;
  errorCode?: string;
  errorAr?: string;
}

export interface CloudDiagnosticsReport {
  checkedAtMs: number;
  overall: CloudHealthLevel;
  online: boolean;
  serverReachable: boolean;
  projectId: string;
  databaseId: string;
  pingMs: number;
  transportChannel: string;
  authState: 'authenticated' | 'unauthenticated';
  userRole: string;
  uid: string;
  ownerId: string;
  ownerPhoneNormalized: string;
  cachedCardsCount: number;
  pendingOfflineCount: number;
  hasPendingWrites: boolean;
  lastSyncedAt: number | null;
  collections: CollectionHealthResult[];
  summaryAr: string;
}

export interface AdminWatchdogSummary {
  checkedAtMs: number;
  stuckProcessingTopups: number;
  mismatchedApprovedTopups: number;
  pendingOfflineCount: number;
  hasIssues: boolean;
  issues: Array<{ kind: string; label: string; count: number; route: 'topup_requests' | 'reports' | 'settings' }>;
}

export interface DirectCustomerCloudEntry {
  key: string;
  name: string;
  phone: string;
  count: number;
  lastAt: number;
  sourceLabel?: string;
}

/**
 * Smart Exponential Retry for flaky mobile / Starlink connections.
 * Never retries permission denials, quota exhaustion, or internal assertion errors.
 */
export async function withExponentialRetry<T>(
  fn: () => Promise<T>,
  options?: { retries?: number; baseDelayMs?: number }
): Promise<T> {
  const retries = options?.retries ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 350;
  let lastErr: unknown;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code || '').toLowerCase()
          : '';
      const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
      if (
        code === 'permission-denied' ||
        code === 'invalid-argument' ||
        code === 'not-found' ||
        code === 'already-exists' ||
        isFirestoreQuotaError(err) ||
        isFirestoreInternalAssertionError(err) ||
        msg.startsWith('topup_already_processed') ||
        msg.startsWith('stock_shortage')
      ) {
        throw err;
      }
      if (attempt < retries - 1) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastErr;
}

export function translateFirestoreErrorAr(err: unknown): { code: string; messageAr: string } {
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();

  if (rawCode === 'permission-denied' || msg.includes('permission') || msg.includes('insufficient')) {
    return { code: 'permission-denied', messageAr: 'تم رفض الصلاحيات في قواعد الأمان (firestore.rules)' };
  }
  if (rawCode === 'unauthenticated' || msg.includes('unauthenticated')) {
    return { code: 'unauthenticated', messageAr: 'جلسة المصادقة غير موثّقة أو منتهية الصلاحية' };
  }
  if (rawCode === 'failed-precondition') {
    if (msg.includes('index')) {
      return { code: 'failed-precondition', messageAr: 'يتطلب الاستعلام فهرساً مركّباً في قاعدة البيانات' };
    }
    return { code: 'failed-precondition', messageAr: 'حالة الكاش أو الاستعلام غير جاهزة حالياً' };
  }
  if (rawCode === 'deadline-exceeded' || msg === 'timeout' || msg.includes('deadline')) {
    return { code: 'deadline-exceeded', messageAr: 'انتهت مهلة انتظار رد السيرفر (12 ثانية)' };
  }
  if (rawCode === 'not-found') {
    return { code: 'not-found', messageAr: 'المستند أو المجموعة غير موجودة بعد على السيرفر' };
  }
  if (rawCode === 'cancelled' || rawCode === 'aborted') {
    return { code: rawCode, messageAr: 'تم إلغاء الطلب مؤقتاً أثناء إعادة الاتصال' };
  }
  if (msg.includes('indexeddb') || msg.includes('backing store') || msg.includes('corrupt')) {
    return { code: 'idb-corrupt', messageAr: 'تلف في كاش IndexedDB المحلي — اضغط إصلاح الكاش' };
  }
  if (isFirestoreQuotaError(err)) {
    return { code: 'resource-exhausted', messageAr: 'تم بلوغ الحصة اليومية للقراءة في الخطة مؤقتاً' };
  }
  if (isFirestoreOfflineError(err) || rawCode === 'unavailable' || msg.includes('offline')) {
    return { code: rawCode || 'unavailable', messageAr: 'خادم Firestore غير متاح حالياً أو الاتصال منقطع' };
  }
  if (isFirestoreInternalAssertionError(err)) {
    return { code: 'sdk-state', messageAr: 'اضطراب داخلي مؤقت في قناة البث — أعد تحميل التطبيق' };
  }
  return {
    code: rawCode || 'unknown',
    messageAr: err instanceof Error ? err.message.slice(0, 120) : 'خطأ غير معروف في قراءة الجدول',
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs = 12000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = window.setTimeout(() => reject(new Error('TIMEOUT')), timeoutMs);
    promise
      .then((res) => {
        window.clearTimeout(id);
        resolve(res);
      })
      .catch((err) => {
        window.clearTimeout(id);
        reject(err);
      });
  });
}

function detectTransportChannel(): string {
  const isNative = (() => {
    try {
      return Capacitor.isNativePlatform();
    } catch {
      return false;
    }
  })();
  return isNative ? `${ACTIVE_FIRESTORE_TRANSPORT} (هاتف)` : ACTIVE_FIRESTORE_TRANSPORT;
}

/**
 * Safely clears ONLY Firestore's local IndexedDB cache without touching Firebase Auth
 * (`firebaseLocalStorageDb`) or offline cards (`taibah_offline_cards_db`).
 */
export async function repairCorruptedFirestoreCacheSafely(): Promise<{ ok: boolean; clearedCount: number; message: string }> {
  let clearedCount = 0;
  try {
    if (typeof indexedDB === 'undefined') {
      return { ok: false, clearedCount: 0, message: 'متصفح الجهاز لا يدعم IndexedDB.' };
    }
    const idb = indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    const namesToDelete = new Set<string>();
    if (typeof idb.databases === 'function') {
      const list = await idb.databases().catch(() => []);
      for (const entry of list) {
        const name = String(entry?.name || '');
        const lower = name.toLowerCase();
        // STRICT SAFETY: NEVER touch Auth DB or Taibah Offline Cards DB!
        if (
          lower.startsWith('firestore/') &&
          !lower.includes('firebaselocalstorage') &&
          !lower.includes('taibah_offline_cards') &&
          !lower.includes('taibah_auth')
        ) {
          namesToDelete.add(name);
        }
      }
    } else {
      namesToDelete.add(`firestore/[DEFAULT]/${firebaseProjectId}/${firestoreDatabaseId || '(default)'}`);
    }

    for (const dbName of namesToDelete) {
      await new Promise<void>((resolve) => {
        try {
          const req = indexedDB.deleteDatabase(dbName);
          req.onsuccess = () => {
            clearedCount += 1;
            resolve();
          };
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
          window.setTimeout(resolve, 1500);
        } catch {
          resolve();
        }
      });
    }

    return {
      ok: true,
      clearedCount,
      message:
        clearedCount > 0
          ? `تم تنظيف ${clearedCount} قاعدة كاش مؤقتة بأمان دون تسجيل خروج أو مساس ببيانات السيرفر.`
          : 'تم فحص الكاش المحلي والتأكد من سلامته دون وجود ملفات تالفة.',
    };
  } catch (err) {
    return {
      ok: false,
      clearedCount,
      message: err instanceof Error ? err.message : 'تعذر تنظيف الكاش المحلي.',
    };
  }
}

/**
 * Flush Firestore pending writes safely with bounded timeout so UI never hangs.
 */
export async function waitForServerWriteAck(timeoutMs = 4500): Promise<boolean> {
  try {
    await withTimeout(waitForPendingWrites(db), timeoutMs);
    return true;
  } catch {
    return false;
  }
}

/**
 * Compute lightweight local cloud link health without making extra Firestore reads
 * (used continuously by the HomeScreen cloud icon badge).
 */
export function getPassiveCloudHealth(params: {
  isOnline: boolean;
  firestoreConnected: boolean;
  isSyncing: boolean;
  pendingOfflineCount: number;
  lastError?: string | null;
}): CloudHealthLevel {
  if (!params.isOnline) {
    return params.pendingOfflineCount > 0 ? 'warning' : 'error';
  }
  if (params.lastError && /permission|رفض|صلاحيات|index|فهرس|corrupt|تلف/i.test(params.lastError)) {
    return 'error';
  }
  if (params.isSyncing || params.pendingOfflineCount > 0 || isQuotaExceededActive()) {
    return 'warning';
  }
  if (!params.firestoreConnected) {
    return 'error';
  }
  return 'healthy';
}

/**
 * Execute full real-time Cloud Link & Database Health Diagnostics across live collections.
 */
export async function runCloudDiagnostics(
  profile: UserProfile | null,
  options?: { liveConnected?: boolean }
): Promise<CloudDiagnosticsReport> {
  const checkedAtMs = Date.now();
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  const currentAuthUser = auth.currentUser;
  const uid = profile?.uid || currentAuthUser?.uid || '';
  const role = profile?.role || 'client';
  const isAdmin = role === 'super_admin';
  const isAgent = role === 'agent';
  const ownerPhoneNormalized = normalizePhone(profile?.phone || '');
  const liveConnected = Boolean(options?.liveConnected);
  const pendingOfflineCount =
    getOfflineSyncQueue(uid || undefined).length + getPendingOfflineSales(uid || undefined).length;

  let cachedCardsCount = centralRealtimeStore.getAllCards().length;
  try {
    if (uid) {
      const localPool = getCachedAvailableCards(uid);
      if (localPool.length > cachedCardsCount) {
        cachedCardsCount = localPool.length;
      }
    }
  } catch {
    // ignore
  }

  const lastSyncedAt = autoSyncEngine.getSnapshot().lastSyncedAt;

  // 1. Lightweight Single-Doc Server Ping (`settings/global`, fallback `users/{uid}`)
  let pingMs = 0;
  let serverReachable = liveConnected && online;
  if (online && !isQuotaExceededActive()) {
    const pingStart = performance.now();
    try {
      await withTimeout(getDocFromServer(doc(db, 'settings', 'global')), 12000);
      trackFirestoreReads(1, 'diag_ping');
      clearQuotaExceeded();
      serverReachable = true;
      pingMs = Math.max(1, Math.round(performance.now() - pingStart));
    } catch (firstErr) {
      if (isFirestoreQuotaError(firstErr)) {
        markQuotaExceeded();
      }
      if (uid && !isFirestoreQuotaError(firstErr)) {
        try {
          await withTimeout(getDocFromServer(doc(db, 'users', uid)), 12000);
          trackFirestoreReads(1, 'diag_ping');
          clearQuotaExceeded();
          serverReachable = true;
          pingMs = Math.max(1, Math.round(performance.now() - pingStart));
        } catch (secondErr) {
          if (isFirestoreQuotaError(secondErr)) {
            markQuotaExceeded();
          }
          pingMs = Math.max(1, Math.round(performance.now() - pingStart));
          const notNetworkFail =
            !isFirestoreOfflineError(secondErr) && !String(secondErr).includes('TIMEOUT');
          serverReachable = liveConnected || notNetworkFail;
        }
      } else {
        pingMs = Math.max(1, Math.round(performance.now() - pingStart));
        const notNetworkFail =
          !isFirestoreOfflineError(firstErr) && !String(firstErr).includes('TIMEOUT');
        serverReachable = liveConnected || notNetworkFail;
      }
    }
  }

  // 2. Pending writes check
  let hasPendingWrites = pendingOfflineCount > 0;
  if (online && serverReachable) {
    const acked = await waitForServerWriteAck(2500);
    if (!acked) hasPendingWrites = true;
  }

  // 3. Real collection health probes (strictly role-scoped so rules validate cleanly!)
  const probeDefs: Array<{
    key: string;
    labelAr: string;
    collectionName: string;
    run: () => Promise<number>;
  }> = [
    {
      key: 'cards',
      labelAr: 'الكروت والمخزون',
      collectionName: 'cards',
      run: async () => {
        const q = isAdmin
          ? query(collection(db, 'cards'), limit(1))
          : query(collection(db, 'cards'), where('ownerId', '==', uid), limit(1));
        const s = await getDocsFromServer(q);
        return s.size;
      },
    },
    {
      key: 'users',
      labelAr: 'الحسابات والوكلاء',
      collectionName: 'users',
      run: async () => {
        if (isAdmin) {
          const s = await getDocsFromServer(query(collection(db, 'users'), limit(1)));
          return s.size;
        }
        const d = await getDocFromServer(doc(db, 'users', uid));
        return d.exists() ? 1 : 0;
      },
    },
    {
      key: 'packages',
      labelAr: 'الباقات والأسعار',
      collectionName: 'packages',
      run: async () => {
        const s = await getDocsFromServer(query(collection(db, 'packages'), limit(1)));
        return s.size;
      },
    },
    {
      key: 'sales',
      labelAr: 'المبيعات والفواتير',
      collectionName: 'sales',
      run: async () => {
        const q = isAdmin
          ? query(collection(db, 'sales'), limit(1))
          : query(collection(db, 'sales'), where('sellerId', '==', uid), limit(1));
        const s = await getDocsFromServer(q);
        return s.size;
      },
    },
    {
      key: 'customers',
      labelAr: 'الحسابات والزبائن',
      collectionName: 'customers',
      run: async () => {
        const q = isAdmin
          ? query(collection(db, 'customers'), limit(1))
          : query(collection(db, 'customers'), where('ownerId', '==', uid), limit(1));
        const s = await getDocsFromServer(q);
        return s.size;
      },
    },
    {
      key: 'ledgerEntries',
      labelAr: 'الدفتر المحاسبي',
      collectionName: 'ledgerEntries',
      run: async () => {
        const q = isAdmin
          ? query(collection(db, 'ledgerEntries'), limit(1))
          : query(collection(db, 'ledgerEntries'), where('ownerId', '==', uid), limit(1));
        const s = await getDocsFromServer(q);
        return s.size;
      },
    },
    {
      key: 'topupRequests',
      labelAr: 'طلبات التغذية',
      collectionName: 'topupRequests',
      run: async () => {
        const q = isAdmin
          ? query(collection(db, 'topupRequests'), limit(1))
          : isAgent
            ? query(collection(db, 'topupRequests'), where('targetId', '==', uid), limit(1))
            : query(collection(db, 'topupRequests'), where('requesterId', '==', uid), limit(1));
        const s = await getDocsFromServer(q);
        return s.size;
      },
    },
    {
      key: 'notifications',
      labelAr: 'الإشعارات اللحظية',
      collectionName: 'notifications',
      run: async () => {
        const q = isAdmin
          ? query(collection(db, 'notifications'), limit(1))
          : query(collection(db, 'notifications'), where('recipientId', '==', uid), limit(1));
        const s = await getDocsFromServer(q);
        return s.size;
      },
    },
    {
      key: 'settings',
      labelAr: 'إعدادات الشبكة',
      collectionName: 'settings/global',
      run: async () => {
        const d = await getDocFromServer(doc(db, 'settings', 'global'));
        return d.exists() ? 1 : 0;
      },
    },
  ];

  if (isAdmin) {
    probeDefs.push(
      {
        key: 'paymentReceipts',
        labelAr: 'سندات القبض',
        collectionName: 'paymentReceipts',
        run: async () => {
          const s = await getDocsFromServer(query(collection(db, 'paymentReceipts'), limit(1)));
          return s.size;
        },
      },
      {
        key: 'auditLogs',
        labelAr: 'سجل التدقيق الرقابي',
        collectionName: 'auditLogs',
        run: async () => {
          const s = await getDocsFromServer(query(collection(db, 'auditLogs'), limit(1)));
          return s.size;
        },
      }
    );
  }

  let collections: CollectionHealthResult[];
  if (!online || !currentAuthUser || !uid) {
    collections = probeDefs.map((p) => ({
      key: p.key,
      labelAr: p.labelAr,
      collectionName: p.collectionName,
      ok: false,
      latencyMs: 0,
      docsChecked: 0,
      errorCode: !online ? 'offline' : 'unauthenticated',
      errorAr: !online
        ? 'الجهاز غير متصل بالإنترنت حالياً'
        : 'جلسة المصادقة السحابية غير مفعّلة بعد',
    }));
  } else {
    // Execute lightweight limit(1) probes sequentially (BATCH_SIZE = 1) with 1 auto-retry
    // on deadline-exceeded / timeout so mobile & preview streams never saturate.
    collections = [];
    const runProbeWithRetry = async (
      probe: (typeof probeDefs)[number]
    ): Promise<CollectionHealthResult> => {
      const t0 = performance.now();
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const count = await withTimeout(probe.run(), 12000);
          trackFirestoreReads(Math.max(1, count), `diag_${probe.key}`);
          return {
            key: probe.key,
            labelAr: probe.labelAr,
            collectionName: probe.collectionName,
            ok: true,
            latencyMs: Math.max(1, Math.round(performance.now() - t0)),
            docsChecked: count,
          };
        } catch (err) {
          lastErr = err;
          if (isFirestoreQuotaError(err)) {
            markQuotaExceeded();
            break;
          }
          const rawMsg = (
            (err instanceof Error ? err.message : String(err || '')) +
            ' ' +
            (typeof err === 'object' && err !== null && 'code' in err
              ? String((err as { code?: unknown }).code || '')
              : '')
          ).toLowerCase();
          const isTimeoutErr =
            rawMsg.includes('deadline-exceeded') ||
            rawMsg.includes('timeout') ||
            rawMsg.includes('timed out');
          if (attempt === 0 && isTimeoutErr) {
            await new Promise((res) => setTimeout(res, 250));
            continue;
          }
          break;
        }
      }
      const info = translateFirestoreErrorAr(lastErr);
      return {
        key: probe.key,
        labelAr: probe.labelAr,
        collectionName: probe.collectionName,
        ok: false,
        latencyMs: Math.max(1, Math.round(performance.now() - t0)),
        docsChecked: 0,
        errorCode: info.code,
        errorAr: info.messageAr,
      };
    };

    const BATCH_SIZE = 1;
    for (let i = 0; i < probeDefs.length; i += BATCH_SIZE) {
      const batch = probeDefs.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(batch.map(runProbeWithRetry));
      collections.push(...batchResults);
    }
  }

  const failedCount = collections.filter((c) => !c.ok).length;
  let overall: CloudHealthLevel = 'healthy';
  let summaryAr = 'الربط السحابي وجميع جداول قاعدة البيانات سليمة 100%';

  if (!online || !serverReachable || failedCount > 0) {
    if (!online && pendingOfflineCount > 0) {
      overall = 'warning';
      summaryAr = `وضع أوفلاين آمن — توجد ${pendingOfflineCount} عمليات محفوظة بانتظار الرفع`;
    } else {
      overall = 'error';
      summaryAr = !online
        ? 'لا يوجد اتصال بالإنترنت حالياً'
        : !serverReachable
          ? 'تعذّر الوصول إلى خادم Firebase حالياً'
          : `تم رصد مشكلة في ${failedCount} من أصل ${collections.length} جدول — راجع التفاصيل أدناه`;
    }
  } else if (hasPendingWrites || pendingOfflineCount > 0 || pingMs > 1800) {
    overall = 'warning';
    summaryAr =
      pendingOfflineCount > 0
        ? `متصل بالسيرفر مع ${pendingOfflineCount} عملية أوفلاين بانتظار الرفع`
        : pingMs > 1800
          ? `متصل ولكن سرعة الاستجابة بطيئة (${pingMs}ms)`
          : 'توجد كتابات قيد التأكيد على السيرفر';
  }

  return {
    checkedAtMs,
    overall,
    online,
    serverReachable,
    projectId: firebaseProjectId || '—',
    databaseId: firestoreDatabaseId || '(default)',
    pingMs,
    transportChannel: detectTransportChannel(),
    authState: currentAuthUser ? 'authenticated' : 'unauthenticated',
    userRole: role,
    uid,
    ownerId: uid,
    ownerPhoneNormalized,
    cachedCardsCount,
    pendingOfflineCount,
    hasPendingWrites,
    lastSyncedAt,
    collections,
    summaryAr,
  };
}

/**
 * Lightweight silent Admin Watchdog detecting stuck/mismatched topups or pending offline ops.
 */
export function computeAdminWatchdog(topupRequests: TopupRequest[]): AdminWatchdogSummary {
  const now = Date.now();
  let stuckProcessingTopups = 0;
  let mismatchedApprovedTopups = 0;

  for (const r of topupRequests || []) {
    const st = String(r.status || '').trim().toLowerCase();
    if (st === 'processing') {
      const updatedMs = safeTimestampMs(r.updatedAt, 0);
      if (updatedMs > 0 && now - updatedMs > 60_000) {
        stuckProcessingTopups += 1;
      }
    }
    if (st === 'approved') {
      const expected = safeNumber(r.requestedTotalCards ?? r.totalCards, 0);
      const delivered = safeNumber(r.transferredCount, expected);
      if (expected > 0 && delivered !== expected) {
        mismatchedApprovedTopups += 1;
      }
    }
  }

  const pendingOfflineCount =
    getOfflineSyncQueue().length + getPendingOfflineSales().length;
  const issues: AdminWatchdogSummary['issues'] = [];
  if (stuckProcessingTopups > 0) {
    issues.push({
      kind: 'stuck_topup',
      label: `طلبات تغذية معلّقة لأكثر من دقيقة`,
      count: stuckProcessingTopups,
      route: 'topup_requests',
    });
  }
  if (mismatchedApprovedTopups > 0) {
    issues.push({
      kind: 'mismatch_topup',
      label: `تغذيات سابقة بعدد كروت غير متطابق`,
      count: mismatchedApprovedTopups,
      route: 'topup_requests',
    });
  }
  if (pendingOfflineCount > 0) {
    issues.push({
      kind: 'offline_queue',
      label: `عمليات أوفلاين بانتظار الرفع للسحابة`,
      count: pendingOfflineCount,
      route: 'settings',
    });
  }

  return {
    checkedAtMs: now,
    stuckProcessingTopups,
    mismatchedApprovedTopups,
    pendingOfflineCount,
    hasIssues: issues.length > 0,
    issues,
  };
}

/**
 * Sync saved direct-sale customers with Firestore (`directCustomers`) using deterministic IDs
 * so customer lists are automatically restored after clearing data or switching phones.
 */
export async function syncDirectCustomersFromCloud(
  ownerUid: string,
  localEntries: DirectCustomerCloudEntry[]
): Promise<DirectCustomerCloudEntry[]> {
  if (
    !ownerUid ||
    !auth.currentUser ||
    isQuotaExceededActive() ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    return localEntries;
  }
  try {
    const q = query(collection(db, 'directCustomers'), where('ownerId', '==', ownerUid), limit(80));
    const snap = await withTimeout(getDocs(q), 5000);
    trackFirestoreReads(snap.size, 'directCustomers');
    const merged = new Map<string, DirectCustomerCloudEntry>();
    for (const entry of localEntries) {
      if (entry?.key) merged.set(entry.key, entry);
    }
    snap.forEach((docSnap) => {
      const data = docSnap.data() as {
        customerKey?: string;
        name?: string;
        phone?: string;
        count?: number;
        lastAtMs?: number;
        sourceLabel?: string;
      };
      const k = String(data.customerKey || '').trim();
      if (!k) return;
      const existing = merged.get(k);
      const cloudLastAt = safeNumber(data.lastAtMs, 0);
      const cloudCount = safeNumber(data.count, 1);
      if (!existing || cloudLastAt >= existing.lastAt || cloudCount > existing.count) {
        merged.set(k, {
          key: k,
          name: String(data.name || existing?.name || '').trim(),
          phone: String(data.phone || existing?.phone || '').trim(),
          count: Math.max(cloudCount, existing?.count || 0),
          lastAt: Math.max(cloudLastAt, existing?.lastAt || 0),
          sourceLabel: data.sourceLabel || existing?.sourceLabel || 'مشتري سابق',
        });
      }
    });
    return Array.from(merged.values())
      .sort((a, b) => (b.count || 0) - (a.count || 0) || (b.lastAt || 0) - (a.lastAt || 0))
      .slice(0, 100);
  } catch {
    return localEntries;
  }
}

export async function upsertDirectCustomerCloud(
  ownerUid: string,
  entry: DirectCustomerCloudEntry
): Promise<void> {
  if (!ownerUid || !entry?.key || !auth.currentUser) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const safeKey = entry.key.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `c_${Date.now()}`;
  const docId = `${ownerUid}_${safeKey}`.slice(0, 120);
  try {
    await setDoc(
      doc(db, 'directCustomers', docId),
      {
        ownerId: ownerUid,
        customerKey: safeKey,
        name: String(entry.name || entry.phone || 'زبون مباشر').slice(0, 100),
        phone: normalizePhone(entry.phone || '').slice(0, 25),
        count: Math.max(1, Math.floor(safeNumber(entry.count, 1))),
        lastAtMs: safeNumber(entry.lastAt, Date.now()),
        sourceLabel: String(entry.sourceLabel || 'مشتري سابق').slice(0, 40),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch {
    // Non-blocking background cloud mirror
  }
}

export function buildDiagnosticsCopyText(report: CloudDiagnosticsReport): string {
  const lines = [
    'تقرير فحص ربط السحابة — كروت طيبة نت (TAIBAH NET)',
    `الوقت: ${new Date(report.checkedAtMs).toLocaleString('ar-YE')}`,
    `الحالة العامة: ${report.overall === 'healthy' ? 'سليم 100%' : report.overall === 'warning' ? 'تحذير / مزامنة جارية' : 'خلل يتطلب مراجعة'}`,
    `الملخص: ${report.summaryAr}`,
    `المشروع: ${report.projectId} | القاعدة: ${report.databaseId}`,
    `الإنترنت: ${report.online ? 'متصل' : 'منقطع'} | السيرفر: ${report.serverReachable ? 'يستجيب' : 'لا يستجيب'} | Ping: ${report.pingMs}ms`,
    `القناة: ${report.transportChannel}`,
    `المصادقة: ${report.authState === 'authenticated' ? 'مسجل الدخول' : 'غير موثّق'} | الرتبة: ${report.userRole}`,
    `UID: ${report.uid || '—'} | الهاتف المطبّع: ${report.ownerPhoneNormalized || '—'}`,
    `الكروت المخزّنة محلياً: ${report.cachedCardsCount} | طابور الأوفلاين: ${report.pendingOfflineCount} | كتابات معلّقة: ${report.hasPendingWrites ? 'نعم' : 'لا'}`,
    '--- حالة الجداول ---',
    ...report.collections.map(
      (c) =>
        `${c.ok ? '[سليم]' : '[خلل]'} ${c.labelAr} (${c.collectionName}) — ${c.latencyMs}ms${c.errorAr ? ` | ${c.errorAr}` : ''}`
    ),
  ];
  return lines.join('\n');
}

export const taibahTrueSyncEngine = {
  runCloudDiagnostics,
  repairCorruptedFirestoreCacheSafely,
  waitForServerWriteAck,
  getPassiveCloudHealth,
  computeAdminWatchdog,
  withExponentialRetry,
  translateFirestoreErrorAr,
  syncDirectCustomersFromCloud,
  upsertDirectCustomerCloud,
  buildDiagnosticsCopyText,
};
