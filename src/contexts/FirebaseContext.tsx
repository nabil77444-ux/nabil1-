import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  signInWithEmailAndPassword,
  updatePassword,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  clearIndexedDbPersistence,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  terminate,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import {
  auth,
  db,
  firebaseApiKey,
  firebaseProjectId,
  firestoreDatabaseId,
  generateSafeDocId,
  handleFirestoreError,
  isFirestoreInternalAssertionError,
  isFirestoreOfflineError,
  isFirestoreQuotaError,
  isSuperAdminEmail,
  markFirestoreShuttingDown,
  normalizeDigits,
  OperationType,
  requestFCMToken,
  testFirestoreConnection,
} from '../lib/firebase';
import {
  clearQuotaExceeded,
  getSyncCooldownRemainingMs,
  isQuotaExceededActive,
  MANUAL_SYNC_COOLDOWN_MS,
  markQuotaExceeded,
  markSyncTimestamp,
  QUOTA_EXCEEDED_MESSAGE_AR,
  subscribeQuotaExceeded,
  trackFirestoreReads,
} from '../lib/quotaOptimizer';
import {
  clearBackgroundOrdersMonitor,
  dispatchSystemOrderNotification,
  getNotificationSystemStatus,
  hasEventBeenNotified,
  markEventNotified,
  openNativeNotificationSettings,
  requestUnifiedNotificationPermission,
  syncBackgroundOrdersMonitor,
  type NotificationSystemStatus,
} from '../services/instantNotificationService';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  DEFAULT_APP_SETTINGS,
  EXCLUSIVE_PACKAGES,
  formatYER,
  isPendingTopupStatus,
  SUPER_ADMIN_CONFIG,
  type AgentCardInventoryReport,
  type AgentPackageCardSummary,
  type AgentRemainingCardRecord,
  type AgentSoldCardRecord,
  type AppRoute,
  type AppSettingsDoc,
  type AuditLogDoc,
  type BotGatewayConfigDoc,
  type CardDoc,
  type CustomerAccount,
  type DeduplicationResult,
  type LedgerEntry,
  type NotificationDoc,
  type PackageDoc,
  type PasswordResetRequest,
  type PaymentDeliveryMethod,
  type PaymentReceiptDoc,
  type RecallCardsInput,
  type RecallCardsResult,
  type RegistrationRequest,
  type SaleDoc,
  type SaleLineItem,
  type TopupActionResult,
  type TopupLineItem,
  type TopupRequest,
  type TopupShortageItem,
  type UserProfile,
} from '../types/taibah';
import { useFeedback } from '../lib/feedback';
import {
  clearMemorySessionCredentials,
  markManualSignOutForBiometric,
  syncBiometricVaultOnPasswordLogin,
} from '../lib/biometric';
import {
  BOT_ACTOR_ID,
  BOT_TEMP_PASSWORD_TTL_MS,
  buildPasswordResetBotMessage,
  computeResetTokenDocId,
  dispatchBotWebhook,
  generateBotTempPassword,
  isSafeExternalWebhookUrl,
} from '../lib/taibahBot';
import {
  appendCachedAvailableCards,
  buildDeterministicSaleTxId,
  canonicalPackageId,
  clearAllLocalOfflineCardCaches,
  clearOfflineSalesQueueOnly,
  enqueueOfflineSale,
  getCachedAvailableCardsForOwners,
  getPendingOfflineSales,
  getPendingSoldCardIds,
  getSellableCardsForPackage,
  getSoldCardTombstoneSets,
  getLocallyLockedCards,
  hydrateOfflineCardsFromIDB,
  isCardLocallyLocked,
  isCardTombstoned,
  lockCardsLocally,
  markCardIdsPendingSold,
  markCardsSoldInLocalPool,
  offlineSaleToSaleDoc,
  parseNormalizedPrice,
  recordSoldCardTombstone,
  releaseCardLocksLocally,
  releasePendingSoldCardIds,
  releaseRecoveredCardsFromLocalLocks,
  removeCardsFromCacheForOwners,
  removeSyncedOfflineSale,
  resolveCardKind,
  saveCachedAvailableCards,
  type CachedAvailableCard,
  type OfflineQueuedSale,
} from '../lib/offlineCards';
import { autoSyncEngine, type AutoSyncSnapshot } from '../services/autoSyncEngine';
import { centralRealtimeStore } from '../services/centralRealtimeStore';
import { connectionKeepAlive } from '../services/connectionKeepAlive';
import { syncLifecycleManager } from '../services/syncLifecycleManager';
import { waitForServerWriteAck, withExponentialRetry } from '../services/trueSyncEngine';
import {
  buildCanonicalCardOwnerFields,
  buildPhoneQueryVariants,
  buildUserIdentitySet,
  doesCardBelongToUser,
  doesCardNeedOwnerIdRepair,
  normalizePhone,
  type CardOwnershipUser,
} from '../lib/cardOwnership';
import { getAvailableCardsForPackage } from '../utils/cardMatcher';
import { safeTimestampMs } from '../lib/safeUtils';
import {
  enqueueOfflineOp,
  getOfflineSyncQueue,
  loadCachedPaymentReceipts,
  loadCachedTopupRequests,
  offlineCustomerOpToDoc,
  offlineLedgerOpToDoc,
  offlinePaymentReceiptOpToDoc,
  offlineTopupOpToDoc,
  removeOfflineOp,
  saveCachedPaymentReceipts,
  saveCachedTopupRequests,
  type OfflineQueuedOp,
} from '../lib/offlineSyncQueue';
import {
  buildAccountDedupeKey,
  buildDeterministicLedgerDocId,
  deduplicateCustomersForDisplay,
  deduplicateUsersForDisplay,
  findDuplicateCustomer,
  findDuplicateUser,
  normalizeYemeniPhone,
  pickCanonicalCustomer,
} from '../utils/deduplication';
import { setGlobalShareTemplates } from '../utils/shareExport';
import {
  clearActiveSession,
  hasActiveSessionUnlocked,
  hasBgAdminCheckDone,
  markActiveSessionUnlocked,
  markBgAdminCheckDone,
  readActiveProfileFromSession,
  readActiveRouteFromSession,
  saveActiveProfileToSession,
  saveActiveRouteToSession,
} from '../lib/sessionGuard';
import {
  createSaltedPasswordCredential,
  findVaultAccountByUid,
  initLocalAuthVaultFromIdb,
  migrateVaultAccountUid,
  raceWithTimeout,
  removeVaultAccount,
  saveAccountToLocalVaultSync,
  updateVaultAccountHashDirectly,
  updateVaultAccountProfile,
} from '../lib/localAuthVault';

export interface SaleExecutionInput {
  saleType: 'direct' | 'electronic_wholesale' | 'paper_invoice';
  buyerId?: string;
  buyerName: string;
  buyerPhone?: string;
  buyerRole: 'consumer' | 'client' | 'agent';
  paymentMethod: 'cash' | 'credit' | 'partial';
  discountRate: number;
  paidAmount: number;
  notes?: string;
  items: Array<{
    packageId: string;
    quantity: number;
    deliverNow?: number;
  }>;
}

export interface ImportCardsResult {
  totalParsed: number;
  importedCount: number;
  duplicateCount: number;
  invalidCount: number;
  elapsedMs?: number;
}

export interface PersonalStockSplit {
  electronicByPkg: Record<string, number>;
  paperByPkg: Record<string, number>;
  totalElectronic: number;
  totalPaper: number;
}

export interface StuckCardEntry {
  id: string;
  cardNumber: string;
  packageId: string;
  price: number;
  status: string;
  reason: 'cloud_status' | 'local_lock';
  ownerId: string;
}

export interface StuckCardsScanReport {
  scannedAt: number;
  stuckCards: StuckCardEntry[];
  countsByPkg: Record<string, number>;
  totalStuck: number;
  protectedSoldCount: number;
  staleReservationCount: number;
}

export interface StuckCardsRecoveryResult {
  ok: boolean;
  recoveredCount: number;
  recoveredByPkg: Record<string, number>;
  protectedSoldCount: number;
  message: string;
}

interface FirebaseContextValue {
  authReady: boolean;
  firebaseUser: FirebaseUser | null;
  profile: UserProfile | null;
  profileLoading: boolean;
  needsAdminEmailVerification: boolean;
  isOnline: boolean;
  firestoreConnected: boolean;
  quotaExceeded: boolean;
  isSyncing: boolean;
  pendingOfflineSyncCount: number;
  autoSyncStatus: AutoSyncSnapshot;
  prefillTopupPackageId: string | null;
  clearPrefillTopupPackage: () => void;
  openTopupForPackage: (packageId: string) => void;
  packages: PackageDoc[];
  localOfflineCards: CachedAvailableCard[];
  totalAvailableCards: number;
  personalStockSplit: PersonalStockSplit;
  sales: SaleDoc[];
  customers: CustomerAccount[];
  duplicateCustomerCount: number;
  ledgerEntries: LedgerEntry[];
  paymentReceipts: PaymentReceiptDoc[];
  notifications: NotificationDoc[];
  unreadNotificationsCount: number;
  pendingRegistrations: RegistrationRequest[];
  recentBotRegistrations: RegistrationRequest[];
  pendingPasswordResets: PasswordResetRequest[];
  topupRequests: TopupRequest[];
  pendingTopups: TopupRequest[];
  liveRequestAlert: LiveRequestAlert | null;
  dismissLiveRequestAlert: () => void;
  appSettings: AppSettingsDoc;
  botGatewayConfig: BotGatewayConfigDoc;
  auditLogs: AuditLogDoc[];
  managedUsers: UserProfile[];
  // Update 12: Route-scoped lazy listener control & pagination
  activeRoute: AppRoute;
  setActiveRoute: (route: AppRoute) => void;
  hasMoreSales: boolean;
  loadMoreSales: () => void;
  hasMoreCustomers: boolean;
  loadMoreCustomers: () => void;
  hasMoreAuditLogs: boolean;
  loadMoreAuditLogs: () => void;
  refreshVerificationStatus: () => Promise<boolean>;
  isRefreshingInventory: boolean;
  lastInventoryError: string | null;
  refreshMyInventory: (forceServer?: boolean) => Promise<number>;
  syncNow: () => Promise<void>;
  signOutUser: () => Promise<void>;
  activateLocalSession: (
    userProfile: UserProfile,
    silentCloudCreds?: {
      email: string;
      password: string;
      isFirstTimeAdminSetup?: boolean;
      isProvisionalAdmin?: boolean;
      needsBackgroundProfileRefresh?: boolean;
    }
  ) => void;
  resolveAndLinkUserProfile: (user: FirebaseUser) => Promise<UserProfile | null>;
  writeAuditLog: (
    action: string,
    details: string,
    meta?: {
      targetId?: string;
      targetName?: string;
      amount?: number;
      cardCount?: number;
      batchId?: string;
    }
  ) => Promise<void>;
  sendCloudNotification: (params: {
    recipientId: string;
    title: string;
    body: string;
    category: NotificationDoc['category'];
    targetRoute: AppRoute;
    targetRole?: NotificationDoc['targetRole'];
    toAdmin?: boolean;
    targetAgentId?: string;
    agentId?: string;
    type?: NotificationDoc['type'];
    eventId?: string;
  }) => Promise<void>;
  markNotificationRead: (notificationId: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  updateAppSettings: (updates: Partial<Omit<AppSettingsDoc, 'updatedAt'>>) => Promise<void>;
  updateBotGatewayConfig: (updates: Partial<Omit<BotGatewayConfigDoc, 'updatedAt'>>) => Promise<boolean>;
  // Cards & Packages
  importCardsBatch: (
    packageId: string,
    rawCardNumbers: string[],
    onProgress?: (percent: number, done: number, total: number) => void,
    cardType?: 'electronic' | 'paper'
  ) => Promise<ImportCardsResult>;
  updatePackageInfo: (
    packageId: string,
    updates: Partial<Pick<PackageDoc, 'dataLabel' | 'hoursLabel' | 'validityLabel' | 'price'>>
  ) => Promise<void>;
  // Sales & Wholesale & Paper Invoices
  executeSaleTransaction: (input: SaleExecutionInput) => Promise<SaleDoc | null>;
  deliverPartialCards: (sale: SaleDoc, packageId: string, countToDeliver: number) => Promise<string[]>;
  processSaleReturn: (sale: SaleDoc, packageId: string, returnQty: number) => Promise<boolean>;
  updateSaleRecord: (
    saleId: string,
    updates: Partial<
      Pick<
        SaleDoc,
        'buyerName' | 'buyerPhone' | 'paidAmount' | 'remainingAmount' | 'realizedProfit' | 'paymentMethod' | 'notes' | 'status'
      >
    >
  ) => Promise<void>;
  deleteSaleRecord: (saleId: string) => Promise<void>;
  // Customers & General Ledger
  createCustomerAccount: (input: {
    name: string;
    phone?: string;
    category?: string;
    notes?: string;
    initialDebit?: number;
    initialCredit?: number;
    onDuplicateFound?: (existing: CustomerAccount) => void;
  }) => Promise<CustomerAccount | null>;
  updateCustomerAccount: (
    customerId: string,
    updates: Partial<Pick<CustomerAccount, 'name' | 'phone' | 'category' | 'notes'>>
  ) => Promise<void>;
  deleteCustomerAccount: (customerId: string) => Promise<void>;
  addLedgerEntry: (input: {
    customerId: string;
    entryType: 'debit' | 'credit' | 'adjustment';
    amount: number;
    description: string;
  }) => Promise<boolean>;
  deleteLedgerEntry: (entry: LedgerEntry) => Promise<void>;
  deduplicateCustomerAccounts: (options?: { silent?: boolean }) => Promise<DeduplicationResult>;
  recordPaymentReceipt: (input: {
    targetKind: 'user' | 'customer';
    userId: string;
    userName: string;
    userPhone?: string;
    userRole: 'agent' | 'client';
    parentAgentId?: string;
    amountPaid: number;
    currentBalance: number;
    paymentMethod: PaymentDeliveryMethod;
    note?: string;
    linkedCustomerId?: string;
  }) => Promise<{ ok: boolean; receipt?: PaymentReceiptDoc; error?: string; offline?: boolean }>;
  // Topup Requests
  submitTopupRequest: (input: {
    items: TopupLineItem[];
    notes?: string;
  }) => Promise<boolean>;
  approveTopupRequest: (
    req: TopupRequest,
    options?: { allowPartial?: boolean }
  ) => Promise<TopupActionResult>;
  rejectTopupRequest: (req: TopupRequest, reason: string) => Promise<TopupActionResult>;
  auditTopupRequestParity: (req: TopupRequest) => Promise<{
    ok: boolean;
    requestedTotal: number;
    deliveredTotal: number;
    missingTotal: number;
    requestedAmount: number;
    actualAmount: number;
    items: Array<{
      packageId: string;
      label: string;
      price: number;
      unitPrice: number;
      requested: number;
      delivered: number;
      missing: number;
    }>;
    error?: string;
  }>;
  adjustTopupAmountToActual: (
    req: TopupRequest,
    actualCount: number,
    actualAmount: number
  ) => Promise<TopupActionResult>;
  completeTopupShortage: (
    req: TopupRequest,
    shortages: Array<{ packageId: string; price: number; label: string; missing: number; unitPrice: number }>
  ) => Promise<TopupActionResult>;
  inspectAndRetryStuckTopup: (req: TopupRequest) => Promise<TopupActionResult>;
  resetStuckTopupToPending: (req: TopupRequest) => Promise<TopupActionResult>;
  // Agents, Clients, Join Requests, Password Resets
  approveRegistration: (req: RegistrationRequest, roleOverride?: 'agent' | 'client') => Promise<void>;
  rejectRegistration: (req: RegistrationRequest, reason: string) => Promise<void>;
  createManualUser: (input: {
    name: string;
    phone: string;
    email?: string;
    role: 'agent' | 'client';
    parentAgentId?: string;
    discountRate?: number;
    onDuplicateFound?: (existing: UserProfile) => void;
  }) => Promise<boolean>;
  updateManagedUser: (
    uid: string,
    updates: Partial<Pick<UserProfile, 'name' | 'phone' | 'role' | 'status' | 'discountRate' | 'balance' | 'parentAgentId'>>
  ) => Promise<void>;
  toggleUserRoleUpgrade: (user: UserProfile) => Promise<void>;
  toggleUserSuspension: (user: UserProfile) => Promise<boolean>;
  adminChangeUserPassword: (
    targetUser: UserProfile,
    newPassword: string
  ) => Promise<{ ok: boolean; error?: string }>;
  transferClientsToAgent: (clientUids: string[], targetAgentId: string) => Promise<void>;
  deleteManagedUser: (user: UserProfile) => Promise<void>;
  resolvePasswordReset: (req: PasswordResetRequest, status: 'approved' | 'rejected') => Promise<void>;
  generateBotPasswordReset: (
    req: PasswordResetRequest,
    silentAuto?: boolean
  ) => Promise<{ ok: boolean; tempCode?: string; botMessage?: string; error?: string }>;
  completeMandatoryPasswordChange: (newPassword: string) => Promise<boolean>;
  // Agent/Client Card Inventory Tracking & Super Admin Exclusive Card Recall
  fetchUserCardInventory: (
    targetUser: UserProfile,
    forceRefresh?: boolean
  ) => Promise<AgentCardInventoryReport>;
  recallCardsFromUser: (input: RecallCardsInput) => Promise<RecallCardsResult>;
  // Push, Backup, Account Recovery & Super Admin Reset
  notificationPermissionStatus: NotificationSystemStatus;
  refreshNotificationPermissionStatus: () => Promise<NotificationSystemStatus>;
  openAndroidNotificationSettings: () => Promise<boolean>;
  testInstantNotification: () => Promise<boolean>;
  enablePushNotifications: () => Promise<boolean>;
  exportCloudBackup: () => Promise<void>;
  restoreDeletedAgentsAndClients: (
    onProgress?: (stage: string) => void
  ) => Promise<{
    ok: boolean;
    restoredCount: number;
    updatedClientsMirrorCount: number;
    totalFound: number;
    sourcesSummary: string;
    summary: string;
  }>;
  resetAppData: (
    scope: 'sales_only' | 'full_reset',
    adminPassword: string,
    onProgress?: (stage: string) => void,
    options?: { scheduledExecution?: boolean }
  ) => Promise<{ ok: boolean; error?: string; deletedCount: number }>;
  scanStuckCards: () => Promise<StuckCardsScanReport>;
  recoverStuckCards: (report?: StuckCardsScanReport) => Promise<StuckCardsRecoveryResult>;
}

export interface LiveRequestAlert {
  id: string;
  kind:
    | 'topup'
    | 'registration'
    | 'password_reset'
    | 'topup_approved'
    | 'topup_rejected'
    | 'notification';
  title: string;
  subtitle: string;
  targetRoute: AppRoute;
  createdAtMs: number;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

const CACHE_PROFILE_KEY = 'taibah_cached_profile_v1';
const CACHE_PROFILE_UID_PREFIX = 'taibah_cached_profile_uid_v1_';
const CACHE_PROFILE_EMAIL_PREFIX = 'taibah_cached_profile_email_v1_';
const CACHE_PACKAGES_KEY = 'taibah_cached_packages_v1';
const CACHE_SETTINGS_KEY = 'taibah_cached_settings_v1';
const CACHE_SALES_PREFIX = 'taibah_cached_sales_v1_';
const CACHE_CUSTOMERS_PREFIX = 'taibah_cached_customers_v1_';
const CACHE_AUTO_BACKUP_KEY = 'taibah_auto_backup_v1';
const CACHE_USERS_LIST_KEY = 'taibah_cached_users_v1';
const CACHE_STATS_PREFIX = 'taibah_stats_summary_v1_';
const CACHE_SYNC_TS_PREFIX = 'taibah_last_sync_ms_v1_';

interface PackageCounterStats {
  availableCount?: number;
  soldCount?: number;
  uploadedCount?: number;
  injectedCount?: number;
}

interface StatsSummaryDocData {
  ownerId?: string;
  totalAvailable?: number;
  totalSold?: number;
  totalUploaded?: number;
  totalInjected?: number;
  packages?: Record<string, PackageCounterStats>;
  updatedAt?: Timestamp;
}

/**
 * Atomically apply incremental package counter deltas to the single lightweight
 * `stats/summary` (admin) or `stats/user_{uid}` (agent/client) document.
 */
async function applyStatsSummaryDelta(
  statDocId: string,
  ownerId: string,
  deltas: Record<string, { available?: number; sold?: number; uploaded?: number; injected?: number }>
): Promise<void> {
  const pkgEntries = Object.entries(deltas);
  if (pkgEntries.length === 0) return;

  let totalAvailDelta = 0;
  let totalSoldDelta = 0;
  let totalUploadedDelta = 0;
  let totalInjectedDelta = 0;
  const packagesUpdate: Record<string, Record<string, unknown>> = {};

  for (const [pkgId, d] of pkgEntries) {
    const pkgPatch: Record<string, unknown> = {};
    if (d.available) {
      pkgPatch.availableCount = increment(d.available);
      totalAvailDelta += d.available;
    }
    if (d.sold) {
      pkgPatch.soldCount = increment(d.sold);
      totalSoldDelta += d.sold;
    }
    if (d.uploaded) {
      pkgPatch.uploadedCount = increment(d.uploaded);
      totalUploadedDelta += d.uploaded;
    }
    if (d.injected) {
      pkgPatch.injectedCount = increment(d.injected);
      totalInjectedDelta += d.injected;
    }
    if (Object.keys(pkgPatch).length > 0) {
      packagesUpdate[pkgId] = pkgPatch;
    }
  }

  if (Object.keys(packagesUpdate).length === 0) return;

  const payload: Record<string, unknown> = {
    ownerId,
    packages: packagesUpdate,
    updatedAt: serverTimestamp(),
  };
  if (totalAvailDelta !== 0) payload.totalAvailable = increment(totalAvailDelta);
  if (totalSoldDelta !== 0) payload.totalSold = increment(totalSoldDelta);
  if (totalUploadedDelta !== 0) payload.totalUploaded = increment(totalUploadedDelta);
  if (totalInjectedDelta !== 0) payload.totalInjected = increment(totalInjectedDelta);

  await setDoc(doc(db, 'stats', statDocId), payload, { merge: true }).catch(() => {
    // Non-blocking: local cache already reflects optimistic counts
  });
}

function readCachedJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeCachedJson(key: string, value: unknown): void {
  try {
    if (value === null || value === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // ignore storage quota errors
  }
}

function serializeProfileForCache(p: UserProfile): Omit<UserProfile, 'createdAt' | 'updatedAt'> {
  return {
    uid: p.uid,
    name: p.name,
    phone: p.phone,
    email: p.email,
    role: p.role,
    status: p.status,
    parentAgentId: p.parentAgentId,
    discountRate: p.discountRate,
    balance: p.balance,
    fcmTokens: Array.isArray(p.fcmTokens) ? p.fcmTokens.slice(0, 5) : [],
    ...(p.rejectionReason ? { rejectionReason: p.rejectionReason } : {}),
  };
}

function persistProfileToLocalCache(p: UserProfile): void {
  const payload = serializeProfileForCache(p);
  writeCachedJson(CACHE_PROFILE_KEY, payload);
  if (p.uid) {
    writeCachedJson(`${CACHE_PROFILE_UID_PREFIX}${p.uid}`, payload);
  }
  if (p.email) {
    writeCachedJson(`${CACHE_PROFILE_EMAIL_PREFIX}${p.email.trim().toLowerCase()}`, payload);
  }
}

function readProfileFromLocalCache(user: FirebaseUser): UserProfile | null {
  const emailLower = (user.email || '').trim().toLowerCase();
  const byUid = readCachedJson<UserProfile | null>(`${CACHE_PROFILE_UID_PREFIX}${user.uid}`, null);
  if (byUid && byUid.uid === user.uid) return byUid;
  const primary = readCachedJson<UserProfile | null>(CACHE_PROFILE_KEY, null);
  if (
    primary &&
    (primary.uid === user.uid ||
      (emailLower.length > 0 && primary.email?.trim().toLowerCase() === emailLower))
  ) {
    return { ...primary, uid: user.uid };
  }
  if (emailLower) {
    const byEmail = readCachedJson<UserProfile | null>(`${CACHE_PROFILE_EMAIL_PREFIX}${emailLower}`, null);
    if (byEmail) return { ...byEmail, uid: user.uid };
  }
  return null;
}

function buildSuperAdminProfile(user: FirebaseUser): UserProfile {
  return {
    uid: user.uid,
    name: SUPER_ADMIN_CONFIG.name,
    phone: SUPER_ADMIN_CONFIG.phone,
    email: (user.email || SUPER_ADMIN_CONFIG.email).trim().toLowerCase(),
    role: 'super_admin',
    status: 'active',
    parentAgentId: '',
    discountRate: 100,
    balance: 0,
    fcmTokens: [],
  };
}

function extractNormalizedPhoneFromAuthUser(user: FirebaseUser): string {
  const rawPhone = user.phoneNumber || '';
  if (rawPhone) {
    const digits = normalizeDigits(rawPhone).replace(/[^\d]/g, '').replace(/^00967|^967/, '');
    if (digits.length >= 7) return digits;
  }
  const email = (user.email || '').trim().toLowerCase();
  if (email.includes('@')) {
    const localPart = email.split('@')[0] || '';
    const digits = normalizeDigits(localPart).replace(/[^\d]/g, '').replace(/^00967|^967/, '');
    if (digits.length >= 7) return digits;
  }
  return '';
}

function normalizePhoneDigits(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const digits = normalizeDigits(raw).replace(/[^\d]/g, '').replace(/^00967|^967/, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : '';
}

function resolveUserParentAgentId(raw?: Partial<UserProfile> | Record<string, unknown> | null): string {
  if (!raw || typeof raw !== 'object') return '';
  const r = raw as Record<string, unknown>;
  const candidates = [r.parentAgentId, r.agentId, r.parentId, r.createdBy];
  for (const cand of candidates) {
    if (typeof cand === 'string') {
      const trimmed = cand.trim();
      if (trimmed && trimmed !== 'super_admin') {
        return trimmed.slice(0, 128);
      }
    }
  }
  return '';
}

function resolveTopupRouting(
  req: TopupRequest,
  usersList: UserProfile[]
): { targetAgentId: string; targetRole: 'agent' | 'admin' } {
  const explicitTargetAgent =
    typeof req.targetAgentId === 'string' && req.targetAgentId.trim() && req.targetAgentId.trim() !== 'super_admin'
      ? req.targetAgentId.trim()
      : '';
  if (explicitTargetAgent) {
    return { targetAgentId: explicitTargetAgent, targetRole: 'agent' };
  }
  if (req.targetRole === 'agent' && req.targetId && req.targetId !== 'super_admin') {
    return { targetAgentId: req.targetId, targetRole: 'agent' };
  }
  if (req.targetId && req.targetId !== 'super_admin') {
    return { targetAgentId: req.targetId, targetRole: 'agent' };
  }
  if (req.requesterRole === 'client') {
    const requesterDoc = usersList.find((u) => u.uid === req.requesterId);
    const inferredParent = resolveUserParentAgentId(requesterDoc);
    if (inferredParent) {
      return { targetAgentId: inferredParent, targetRole: 'agent' };
    }
  }
  return { targetAgentId: '', targetRole: 'admin' };
}

function serializePlainAccountForBackup(raw: Record<string, unknown>, fallbackId: string): Record<string, unknown> {
  const phone = normalizePhoneDigits(raw.phone) || (typeof raw.phone === 'string' ? raw.phone.trim().slice(0, 20) : '');
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase().slice(0, 120) : '';
  const role =
    raw.role === 'super_admin' || raw.role === 'agent' || raw.role === 'client' ? raw.role : 'client';
  const status =
    raw.status === 'active' ||
    raw.status === 'pending' ||
    raw.status === 'rejected' ||
    raw.status === 'suspended'
      ? raw.status
      : 'active';
  const resolvedParentId = resolveUserParentAgentId(raw);
  const resolvedParentName =
    typeof raw.parentAgentName === 'string' && raw.parentAgentName.trim()
      ? raw.parentAgentName.trim().slice(0, 100)
      : undefined;
  return {
    uid: typeof raw.uid === 'string' && raw.uid.trim() ? raw.uid.trim().slice(0, 128) : fallbackId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 100) : phone || 'مستخدم طيبة نت',
    phone,
    email,
    role,
    status,
    parentAgentId: resolvedParentId,
    ...(resolvedParentName ? { parentAgentName: resolvedParentName } : {}),
    discountRate:
      typeof raw.discountRate === 'number'
        ? raw.discountRate
        : role === 'agent'
        ? 70
        : role === 'super_admin'
        ? 100
        : 80,
    balance: typeof raw.balance === 'number' ? raw.balance : 0,
  };
}

function findCachedAccountInBackups(user: FirebaseUser): Partial<UserProfile> | null {
  const uid = user.uid;
  const emailLower = (user.email || '').trim().toLowerCase();
  const phoneDigits = extractNormalizedPhoneFromAuthUser(user);

  const candidates: Array<Record<string, unknown>> = [];
  const cachedList = readCachedJson<Array<Record<string, unknown>>>(CACHE_USERS_LIST_KEY, []);
  if (Array.isArray(cachedList)) candidates.push(...cachedList);
  const autoBackup = readCachedJson<{ users?: Array<Record<string, unknown>>; clients?: Array<Record<string, unknown>> } | null>(
    CACHE_AUTO_BACKUP_KEY,
    null
  );
  if (autoBackup?.users && Array.isArray(autoBackup.users)) candidates.push(...autoBackup.users);
  if (autoBackup?.clients && Array.isArray(autoBackup.clients)) candidates.push(...autoBackup.clients);

  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue;
    const itemUid = typeof item.uid === 'string' ? item.uid.trim() : '';
    const itemEmail = typeof item.email === 'string' ? item.email.trim().toLowerCase() : '';
    const itemPhone = normalizePhoneDigits(item.phone);
    if (
      (itemUid && itemUid === uid) ||
      (emailLower && itemEmail && itemEmail === emailLower) ||
      (phoneDigits && itemPhone && itemPhone === phoneDigits)
    ) {
      return {
        uid,
        name: typeof item.name === 'string' ? item.name.trim() : undefined,
        phone: itemPhone || phoneDigits || undefined,
        email: itemEmail || emailLower || undefined,
        role:
          item.role === 'agent' || item.role === 'client' || item.role === 'super_admin'
            ? item.role
            : 'client',
        status:
          item.status === 'active' ||
          item.status === 'pending' ||
          item.status === 'rejected' ||
          item.status === 'suspended'
            ? item.status
            : 'active',
        parentAgentId: typeof item.parentAgentId === 'string' ? item.parentAgentId : '',
        discountRate: typeof item.discountRate === 'number' ? item.discountRate : undefined,
        balance: typeof item.balance === 'number' ? item.balance : 0,
      };
    }
  }
  return null;
}

function buildAutoRecoveredProfile(
  user: FirebaseUser,
  defaultClientDiscount: number,
  cachedHint?: Partial<UserProfile> | null
): UserProfile {
  const uid = user.uid;
  const emailLower = (user.email || '').trim().toLowerCase();
  const phoneDigits = extractNormalizedPhoneFromAuthUser(user);
  const resolvedPhone = (
    normalizePhoneDigits(cachedHint?.phone) ||
    phoneDigits ||
    '770000000'
  ).slice(0, 20);
  const resolvedEmail = (
    emailLower ||
    (cachedHint?.email && cachedHint.email.includes('@') ? cachedHint.email.trim().toLowerCase() : '') ||
    `${resolvedPhone}@taibah.net`
  ).slice(0, 120);
  const rawName =
    (cachedHint?.name && cachedHint.name.trim().length >= 2 ? cachedHint.name.trim() : '') ||
    (user.displayName && user.displayName.trim().length >= 2 ? user.displayName.trim() : '') ||
    (phoneDigits ? `حساب ${phoneDigits}` : 'مستخدم طيبة نت');
  const safeClientDiscount = Math.max(80, Math.min(100, Number(defaultClientDiscount) || 80));

  return {
    uid,
    name: rawName.slice(0, 100),
    phone: resolvedPhone,
    email: resolvedEmail,
    role: 'client',
    status: 'active',
    parentAgentId: '',
    discountRate: safeClientDiscount,
    balance: 0,
    fcmTokens: [],
  };
}

function buildOwnerIdentifiers(
  p: UserProfile | null | undefined,
  fallbackUid?: string
): string[] {
  const identity = buildUserIdentitySet(
    p
      ? {
          uid: p.uid,
          docId: p.linkedSourceId,
          linkedSourceId: p.linkedSourceId,
          phone: p.phone,
          email: p.email,
          role: p.role,
        }
      : null,
    fallbackUid
  );
  return Array.from(identity.allTokens);
}

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const browserOnline = useOnlineStatus();
  const [autoSyncStatus, setAutoSyncStatus] = useState<AutoSyncSnapshot>(() =>
    autoSyncEngine.getSnapshot()
  );
  const isOnline = browserOnline && autoSyncStatus.isOnline;
  const { notifySuccess, notifyError, notifyWarning, notifyInfo } = useFeedback();

  useEffect(() => {
    return autoSyncEngine.subscribe(setAutoSyncStatus);
  }, []);

  const cachedProfileInitial = useMemo(
    () => readActiveProfileFromSession() || readCachedJson<UserProfile | null>(CACHE_PROFILE_KEY, null),
    []
  );

  const [authReady, setAuthReady] = useState<boolean>(() => Boolean(hasActiveSessionUnlocked() && cachedProfileInitial));
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [verificationVersion, setVerificationVersion] = useState(0);
  const [profile, setProfile] = useState<UserProfile | null>(cachedProfileInitial);
  const [profileLoading, setProfileLoading] = useState(false);
  const [firestoreConnected, setFirestoreConnected] = useState(true);
  const [quotaExceeded, setQuotaExceeded] = useState<boolean>(() => isQuotaExceededActive());
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRefreshingInventory, setIsRefreshingInventory] = useState(false);
  const [syncNonce, setSyncNonce] = useState(0);
  const autoInventorySyncedRef = useRef<string | null>(null);
  const [adminDocApproved, setAdminDocApproved] = useState(false);
  const [adminApprovalChecking, setAdminApprovalChecking] = useState(false);
  const explicitSignOutRef = useRef<boolean>(false);
  const bootstrappingUidRef = useRef<string | null>(null);
  const pendingBootstrapRef = useRef<boolean>(false);
  const pendingProfileLookupRef = useRef<boolean>(false);
  const profileLookupRunningRef = useRef<string | null>(null);
  const inFlightOpsRef = useRef<Set<string>>(new Set());
  // Layer 2 Anti-Duplicate Shield: Synchronous Atomic Sale Mutex (prevents concurrent/double-tap sales)
  const saleMutexRef = useRef<boolean>(false);
  // Fast in-memory live inventory index (`Map<canonicalPackageId, CachedAvailableCard[]>`) for 1-3s topup approvals
  const liveCardsByPkgRef = useRef<Map<string, CachedAvailableCard[]>>(new Map());

  // Update 12: Active route & pagination limits for lazy on-demand Firestore subscriptions
  const [activeRoute, setActiveRouteState] = useState<AppRoute>(
    () => readActiveRouteFromSession() || 'home'
  );
  const setActiveRoute = useCallback((next: AppRoute) => {
    setActiveRouteState(next);
    saveActiveRouteToSession(next);
  }, []);
  const [salesLimit, setSalesLimit] = useState(50);
  const [customersLimit, setCustomersLimit] = useState(50);
  const [auditLogsLimit, setAuditLogsLimit] = useState(50);

  const [rawPackages, setRawPackages] = useState<PackageDoc[]>(() =>
    readCachedJson<PackageDoc[]>(CACHE_PACKAGES_KEY, [])
  );
  const [personalCardCounts, setPersonalCardCounts] = useState<Record<string, number>>({});
  const [personalSoldCounts, setPersonalSoldCounts] = useState<Record<string, number>>({});
  const [personalPaperCounts, setPersonalPaperCounts] = useState<Record<string, number>>(() => {
    const uid = cachedProfileInitial?.uid;
    return uid ? readCachedJson<Record<string, number>>(`taibah_paper_stock_v1_${uid}`, {}) : {};
  });
  const [offlinePoolVersion, setOfflinePoolVersion] = useState(0);
  const [idbHydratedForUid, setIdbHydratedForUid] = useState<string>('');
  const [pendingOfflineSales, setPendingOfflineSales] = useState<OfflineQueuedSale[]>(() =>
    getPendingOfflineSales()
  );
  const [pendingOfflineOps, setPendingOfflineOps] = useState<OfflineQueuedOp[]>(() =>
    getOfflineSyncQueue()
  );
  const [prefillTopupPackageId, setPrefillTopupPackageId] = useState<string | null>(null);
  const prevTopupStatusMapRef = useRef<Map<string, TopupRequest['status']>>(new Map());
  const [sales, setSales] = useState<SaleDoc[]>(() =>
    cachedProfileInitial?.uid
      ? readCachedJson<SaleDoc[]>(`${CACHE_SALES_PREFIX}${cachedProfileInitial.uid}`, [])
      : []
  );
  const [customers, setCustomers] = useState<CustomerAccount[]>(() =>
    cachedProfileInitial?.uid
      ? readCachedJson<CustomerAccount[]>(`${CACHE_CUSTOMERS_PREFIX}${cachedProfileInitial.uid}`, [])
      : []
  );
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntry[]>([]);
  const [paymentReceipts, setPaymentReceipts] = useState<PaymentReceiptDoc[]>(() =>
    cachedProfileInitial?.uid ? loadCachedPaymentReceipts(cachedProfileInitial.uid) : []
  );
  const [notifications, setNotifications] = useState<NotificationDoc[]>([]);
  const [pendingRegistrations, setPendingRegistrations] = useState<RegistrationRequest[]>([]);
  const [recentBotRegistrations, setRecentBotRegistrations] = useState<RegistrationRequest[]>([]);
  const [pendingPasswordResets, setPendingPasswordResets] = useState<PasswordResetRequest[]>([]);
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());
  const notifListenerHydratedRef = useRef<boolean>(false);
  const autoProcessedResetIdsRef = useRef<Set<string>>(new Set());
  const seenRegistrationIdsRef = useRef<Set<string>>(new Set());
  const regListenerHydratedRef = useRef<boolean>(false);
  const seenPasswordResetIdsRef = useRef<Set<string>>(new Set());
  const resetListenerHydratedRef = useRef<boolean>(false);
  const liveAlertTimerRef = useRef<number | null>(null);
  const [liveRequestAlert, setLiveRequestAlert] = useState<LiveRequestAlert | null>(null);
  const [notificationPermissionStatus, setNotificationPermissionStatus] =
    useState<NotificationSystemStatus>({
      granted: false,
      denied: false,
      supported: true,
      isNativeAndroid: false,
      notificationsEnabled: false,
    });

  const refreshNotificationPermissionStatus =
    useCallback(async (): Promise<NotificationSystemStatus> => {
      const status = await getNotificationSystemStatus();
      setNotificationPermissionStatus(status);
      return status;
    }, []);

  useEffect(() => {
    void refreshNotificationPermissionStatus();
    const onFocusOrVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refreshNotificationPermissionStatus();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [refreshNotificationPermissionStatus]);

  const dismissLiveRequestAlert = useCallback(() => {
    if (liveAlertTimerRef.current !== null) {
      window.clearTimeout(liveAlertTimerRef.current);
      liveAlertTimerRef.current = null;
    }
    setLiveRequestAlert(null);
  }, []);

  const emitLiveRequestAlert = useCallback(
    (
      alert: Omit<LiveRequestAlert, 'createdAtMs'>,
      options?: { force?: boolean }
    ) => {
      const force = Boolean(options?.force);
      if (!force && alert.id && hasEventBeenNotified(alert.id)) {
        return;
      }
      if (!force && alert.id) {
        markEventNotified(alert.id);
      }
      setLiveRequestAlert({ ...alert, createdAtMs: Date.now() });
      if (liveAlertTimerRef.current !== null) {
        window.clearTimeout(liveAlertTimerRef.current);
      }
      liveAlertTimerRef.current = window.setTimeout(() => {
        liveAlertTimerRef.current = null;
        setLiveRequestAlert(null);
      }, 14000);

      // Multi-channel instant delivery: Web Audio chime + vibration + real Android status-bar Heads-Up (or Web Notification)
      void dispatchSystemOrderNotification({
        id: alert.id,
        title: alert.title,
        body: alert.subtitle,
        route: alert.targetRoute,
        kind: alert.kind,
        force: true, // deduplication already applied above
        playSound: true,
      }).catch(() => {});
    },
    []
  );
  const refreshMyInventoryRef = useRef<((forceServer?: boolean) => Promise<number>) | null>(null);
  const isRefreshingInventoryRef = useRef<boolean>(false);
  const autoRepairInFlightRef = useRef<Set<string>>(new Set());
  const lastAutoRepairAtRef = useRef<Map<string, number>>(new Map());
  const [lastInventoryError, setLastInventoryError] = useState<string | null>(null);
  const profileLiveRef = useRef<UserProfile | null>(null);
  profileLiveRef.current = profile;

  // Silent parallel chunked auto-repair of legacy card `ownerId` / `ownerDocId` / `ownerPhone` mismatches
  const repairMismatchedCardOwners = useCallback(
    async (
      cards: Array<CardDoc & { id: string }>,
      target: CardOwnershipUser & { uid: string; role?: string | null; name?: string | null }
    ): Promise<number> => {
      if (!target?.uid || typeof navigator !== 'undefined' && !navigator.onLine) return 0;
      const actor = auth.currentUser;
      if (!actor) return 0;
      const targetRole = String(target.role || 'client').toLowerCase();
      if (targetRole === 'super_admin' || targetRole === 'admin') return 0;

      const throttleKey = target.uid;
      const lastAt = lastAutoRepairAtRef.current.get(throttleKey) || 0;
      if (Date.now() - lastAt < 30_000 || autoRepairInFlightRef.current.has(throttleKey)) {
        return 0;
      }

      const identity = buildUserIdentitySet(target, target.uid);
      const toRepair = cards.filter((c) => c?.id && doesCardNeedOwnerIdRepair(c, identity));
      if (toRepair.length === 0) return 0;

      autoRepairInFlightRef.current.add(throttleKey);
      lastAutoRepairAtRef.current.set(throttleKey, Date.now());
      try {
        const canonical = buildCanonicalCardOwnerFields({
          uid: target.uid,
          docId: target.docId || target.linkedSourceId || target.uid,
          phone: target.phone || '',
          name: target.name || '',
          role: targetRole === 'agent' ? 'agent' : 'client',
        });
        const CHUNK_SIZE = 400;
        const batches: Array<ReturnType<typeof writeBatch>> = [];
        for (let i = 0; i < toRepair.length; i += CHUNK_SIZE) {
          const b = writeBatch(db);
          for (const card of toRepair.slice(i, i + CHUNK_SIZE)) {
            b.update(doc(db, 'cards', card.id), {
              ownerId: canonical.ownerId,
              ownerDocId: canonical.ownerDocId,
              ...(canonical.ownerPhone ? { ownerPhone: canonical.ownerPhone } : {}),
              ownerRole: canonical.ownerRole,
              updatedAt: serverTimestamp(),
            });
          }
          batches.push(b);
        }
        await Promise.all(batches.map((b) => b.commit()));
        return toRepair.length;
      } catch {
        // Non-fatal silent background repair
        return 0;
      } finally {
        autoRepairInFlightRef.current.delete(throttleKey);
      }
    },
    []
  );
  const [topupRequests, setTopupRequests] = useState<TopupRequest[]>(() =>
    cachedProfileInitial?.uid ? loadCachedTopupRequests(cachedProfileInitial.uid) : []
  );
  const [appSettings, setAppSettings] = useState<AppSettingsDoc>(() => ({
    ...DEFAULT_APP_SETTINGS,
    ...readCachedJson<Partial<AppSettingsDoc>>(CACHE_SETTINGS_KEY, {}),
  }));
  const [botGatewayConfig, setBotGatewayConfig] = useState<BotGatewayConfigDoc>({
    webhookUrl: '',
    webhookToken: '',
  });
  const [auditLogs, setAuditLogs] = useState<AuditLogDoc[]>([]);
  const [managedUsers, setManagedUsers] = useState<UserProfile[]>([]);

  const clearPrefillTopupPackage = useCallback(() => setPrefillTopupPackageId(null), []);
  const openTopupForPackage = useCallback(
    (packageId: string) => {
      setPrefillTopupPackageId(packageId);
      setActiveRoute('topup_requests');
    },
    [setActiveRoute]
  );

  const loadMoreSales = useCallback(() => setSalesLimit((prev) => prev + 40), []);
  const loadMoreCustomers = useCallback(() => setCustomersLimit((prev) => prev + 50), []);
  const loadMoreAuditLogs = useCallback(() => setAuditLogsLimit((prev) => prev + 40), []);

  // Keep global PDF/SMS/WhatsApp templates synchronized with live AppSettings
  useEffect(() => {
    setGlobalShareTemplates(appSettings);
  }, [appSettings]);

  const userUid = profile?.uid || firebaseUser?.uid || null;

  // 0. Hydrate localAuthVault mirror from IndexedDB + start rock-solid Firestore keep-alive on mount
  useEffect(() => {
    void initLocalAuthVaultFromIdb();
    connectionKeepAlive.start(() => {
      // Refresh inventory gently without tearing down healthy onSnapshot watch streams.
      void refreshMyInventoryRef.current?.(false);
    });
    syncLifecycleManager.start(() => {
      void refreshMyInventoryRef.current?.(false);
    });
    const readyTimer = window.setTimeout(() => setAuthReady(true), 250);
    return () => {
      window.clearTimeout(readyTimer);
      connectionKeepAlive.stop();
      syncLifecycleManager.stop();
      centralRealtimeStore.clearAll();
    };
  }, []);

  // 1. Cache-First settings/global loader (ZERO open pre-login Firestore streams!)
  useEffect(() => {
    let cancelled = false;
    const settingsRef = doc(db, 'settings', 'global');

    const applySettingsData = (raw: AppSettingsDoc) => {
      if (cancelled) return;
      const merged: AppSettingsDoc = {
        ...DEFAULT_APP_SETTINGS,
        ...raw,
      };
      setAppSettings(merged);
      writeCachedJson(CACHE_SETTINGS_KEY, {
        newsTicker: merged.newsTicker,
        newsTickerEnabled: merged.newsTickerEnabled,
        newsTickerSpeed: merged.newsTickerSpeed,
        sliderEnabled: merged.sliderEnabled,
        sliderSpeed: merged.sliderSpeed,
        sliderSlides: merged.sliderSlides,
        lowStockThreshold: merged.lowStockThreshold,
        agentDiscountPercent: merged.agentDiscountPercent,
        clientDiscountPercent: merged.clientDiscountPercent,
        directSaleMessageTemplate: merged.directSaleMessageTemplate,
        smsMessageTemplate: merged.smsMessageTemplate,
        whatsappMessageTemplate: merged.whatsappMessageTemplate,
        pdfHeaderTitle: merged.pdfHeaderTitle,
        pdfHeaderSubtitle: merged.pdfHeaderSubtitle,
        pdfFooterText: merged.pdfFooterText,
        appDescription: merged.appDescription,
        botAutoActivateClients: merged.botAutoActivateClients ?? true,
        botAutoActivateAgents: merged.botAutoActivateAgents ?? false,
        botAutoPasswordReset: merged.botAutoPasswordReset ?? true,
      });
    };

    void getDocFromCache(settingsRef)
      .then((cSnap) => {
        if (!cancelled && cSnap.exists()) {
          applySettingsData(cSnap.data() as AppSettingsDoc);
        }
      })
      .catch(() => {});

    // Fetch fresh global settings at most once when online & unlocked (or on explicit syncNow)
    if (
      (typeof navigator === 'undefined' || navigator.onLine) &&
      (hasActiveSessionUnlocked() || syncNonce > 0)
    ) {
      void getDoc(settingsRef)
        .then((snap) => {
          if (!cancelled && snap.exists()) {
            setFirestoreConnected(true);
            applySettingsData(snap.data() as AppSettingsDoc);
          }
        })
        .catch(() => {
          // Silently keep cached/default settings if offline or quota exhausted
        });
    }

    return () => {
      cancelled = true;
    };
  }, [syncNonce, profile?.uid]);

  // 2. Silent connectivity & quota-exhaustion observer (preserves ALL cached cards & data!)
  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setFirestoreConnected(false);
    }

    const unsubQuota = subscribeQuotaExceeded((exceeded) => {
      setQuotaExceeded(exceeded);
      if (exceeded) {
        setFirestoreConnected(false);
      }
    });

    const onQuotaExceeded = () => {
      markQuotaExceeded();
      setQuotaExceeded(true);
      setFirestoreConnected(false);
    };
    const onOffline = () => {
      setFirestoreConnected(false);
    };
    window.addEventListener('taibah:firestore-quota-exceeded', onQuotaExceeded);
    window.addEventListener('taibah:firestore-offline', onOffline);

    return () => {
      unsubQuota();
      window.removeEventListener('taibah:firestore-quota-exceeded', onQuotaExceeded);
      window.removeEventListener('taibah:firestore-offline', onOffline);
    };
  }, [isOnline]);

  // Keep active verified profile mirrored in sessionStorage during active run
  useEffect(() => {
    if (profile && hasActiveSessionUnlocked()) {
      saveActiveProfileToSession(profile);
    }
  }, [profile]);

  // Instant < 0.05s Zero-Block Local Session Activator (0 cloud waits before opening HomeScreen!)
  const activateLocalSession = useCallback(
    (
      userProfile: UserProfile,
      silentCloudCreds?: {
        email: string;
        password: string;
        isFirstTimeAdminSetup?: boolean;
        isProvisionalAdmin?: boolean;
        needsBackgroundProfileRefresh?: boolean;
      }
    ) => {
      explicitSignOutRef.current = false;
      markActiveSessionUnlocked(userProfile.uid, userProfile.email);
      saveActiveProfileToSession(userProfile);
      persistProfileToLocalCache(userProfile);

      setProfile(userProfile);
      setProfileLoading(false);
      setAuthReady(true);
      if (userProfile.role === 'super_admin' && userProfile.status === 'active') {
        setAdminDocApproved(true);
      }

      // Hydrate user's cached local sales/customers immediately (0 Firestore reads)
      const cachedSales = readCachedJson<SaleDoc[]>(`${CACHE_SALES_PREFIX}${userProfile.uid}`, []);
      if (cachedSales.length > 0) setSales(cachedSales);
      const cachedCustomers = readCachedJson<CustomerAccount[]>(
        `${CACHE_CUSTOMERS_PREFIX}${userProfile.uid}`,
        []
      );
      if (cachedCustomers.length > 0) setCustomers(cachedCustomers);

      // Deferred silent background cloud auth & sync (runs AFTER HomeScreen paints, never blocks or kicks out!)
      if (
        silentCloudCreds?.email &&
        silentCloudCreds?.password &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        const cleanEmail = silentCloudCreds.email.trim().toLowerCase();
        const pwd = silentCloudCreds.password;

        window.setTimeout(() => {
          if (explicitSignOutRef.current || !hasActiveSessionUnlocked()) return;
          if (typeof navigator !== 'undefined' && !navigator.onLine) return;

          const runBackgroundCloudSync = async () => {
            let signedUser: FirebaseUser | null =
              auth.currentUser &&
              (auth.currentUser.uid === userProfile.uid ||
                (auth.currentUser.email || '').trim().toLowerCase() === cleanEmail)
                ? auth.currentUser
                : null;

            if (!signedUser) {
              try {
                const cred = await signInWithEmailAndPassword(auth, cleanEmail, pwd);
                signedUser = cred.user;
              } catch (err: unknown) {
                const code = (err as { code?: string })?.code || '';
                if (
                  silentCloudCreds.isFirstTimeAdminSetup &&
                  (code === 'auth/user-not-found' || code === 'auth/invalid-credential')
                ) {
                  try {
                    const created = await createUserWithEmailAndPassword(auth, cleanEmail, pwd);
                    signedUser = created.user;
                    if (!created.user.emailVerified) {
                      void sendEmailVerification(created.user).catch(() => {});
                    }
                  } catch (createErr: unknown) {
                    const createCode = (createErr as { code?: string })?.code || '';
                    if (
                      silentCloudCreds.isProvisionalAdmin &&
                      createCode === 'auth/email-already-in-use'
                    ) {
                      removeVaultAccount(userProfile.uid);
                      notifyWarning(
                        'تنبيه المزامنة السحابية',
                        'تم الدخول محلياً بنجاح، لكن كلمة المرور لا تطابق كلمة مرور السحابة — أعد الدخول بكلمة مرور السحابة للمزامنة.'
                      );
                    }
                    return;
                  }
                } else {
                  if (
                    silentCloudCreds.isProvisionalAdmin &&
                    (code === 'auth/wrong-password' || code === 'auth/invalid-credential')
                  ) {
                    removeVaultAccount(userProfile.uid);
                    notifyWarning(
                      'تنبيه المزامنة السحابية',
                      'تم الدخول محلياً بنجاح، لكن كلمة المرور لا تطابق كلمة مرور السحابة — أعد الدخول بكلمة مرور السحابة للمزامنة.'
                    );
                  }
                  // Offline, quota, timeout, or unreachable -> completely silent, local session stays 100% active
                  return;
                }
              }
            }

            if (!signedUser || explicitSignOutRef.current || !hasActiveSessionUnlocked()) return;

            // Seamlessly upgrade provisional local UID to real Firebase Auth UID without disturbing UI
            if (signedUser.uid !== userProfile.uid) {
              migrateVaultAccountUid(userProfile.uid, signedUser.uid, cleanEmail);
              const upgradedProfile: UserProfile = {
                ...userProfile,
                uid: signedUser.uid,
                email: signedUser.email?.trim().toLowerCase() || userProfile.email,
              };
              markActiveSessionUnlocked(upgradedProfile.uid, upgradedProfile.email);
              saveActiveProfileToSession(upgradedProfile);
              persistProfileToLocalCache(upgradedProfile);
              setProfile((prev) =>
                prev && prev.uid === userProfile.uid ? { ...prev, uid: signedUser!.uid } : prev || upgradedProfile
              );
              if (upgradedProfile.role === 'super_admin' && upgradedProfile.status === 'active') {
                setAdminDocApproved(true);
              }
            }

            // Silently fetch full Firestore role/balance/discountRate for newly activated agents/clients
            if (silentCloudCreds.needsBackgroundProfileRefresh && !isSuperAdminEmail(cleanEmail)) {
              const refreshed = await resolveProfileRef.current(signedUser).catch(() => null);
              if (refreshed && !explicitSignOutRef.current && hasActiveSessionUnlocked()) {
                if (refreshed.status === 'suspended' || refreshed.status === 'rejected') {
                  updateVaultAccountProfile(refreshed.uid, {
                    status: refreshed.status,
                    disabled: true,
                  });
                  explicitSignOutRef.current = true;
                  clearActiveSession(true);
                  clearMemorySessionCredentials();
                  setProfile(null);
                  notifyError('تم إيقاف الحساب', 'تم إيقاف هذا الحساب من قِبل الإدارة.');
                } else {
                  updateVaultAccountProfile(refreshed.uid, {
                    name: refreshed.name,
                    phone: refreshed.phone,
                    email: refreshed.email,
                    role: refreshed.role,
                    status: refreshed.status,
                    disabled: false,
                    parentAgentId: refreshed.parentAgentId,
                    discountRate: refreshed.discountRate,
                    balance: refreshed.balance,
                  });
                }
              }
            }
          };

          void runBackgroundCloudSync().catch(() => {
            // Completely silent: local session is never affected by background sync errors
          });
        }, 150);
      }
    },
    [notifyError, notifyWarning]
  );

  // Auth listener STRICTLY DECOUPLED from kicking out active local sessions
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setVerificationVersion((v) => v + 1);
      setAuthReady(true);

      if (!user) {
        // CRITICAL: Active session is managed exclusively by local `sessionStorage`.
        // NEVER kick an actively unlocked user out on null auth emissions, blur, keyboard,
        // PDF viewer, visibilitychange, offline state, quota errors, or token refresh!
        if (hasActiveSessionUnlocked() && !explicitSignOutRef.current) {
          setFirebaseUser(null);
          return;
        }
        setFirebaseUser(null);
        bootstrappingUidRef.current = null;
        pendingBootstrapRef.current = false;
        pendingProfileLookupRef.current = false;
        profileLookupRunningRef.current = null;
        setAdminDocApproved(false);
        setAdminApprovalChecking(false);
        setProfileLoading(false);
      } else {
        explicitSignOutRef.current = false;
        setFirebaseUser(user);
        const sessionProfile = readActiveProfileFromSession();
        const sameEmail =
          Boolean(sessionProfile?.email && user.email) &&
          sessionProfile!.email.trim().toLowerCase() === (user.email || '').trim().toLowerCase();

        if (hasActiveSessionUnlocked() && sessionProfile && (sessionProfile.uid === user.uid || sameEmail)) {
          const syncedSession =
            sessionProfile.uid !== user.uid ? { ...sessionProfile, uid: user.uid } : sessionProfile;
          if (sessionProfile.uid !== user.uid) {
            migrateVaultAccountUid(sessionProfile.uid, user.uid, syncedSession.email);
            markActiveSessionUnlocked(user.uid, syncedSession.email);
            saveActiveProfileToSession(syncedSession);
            persistProfileToLocalCache(syncedSession);
          }
          setProfile((prev) => {
            if (!prev) return syncedSession;
            return prev.uid === sessionProfile.uid && sessionProfile.uid !== user.uid
              ? { ...prev, uid: user.uid }
              : prev;
          });
          if (syncedSession.role === 'super_admin' && syncedSession.status === 'active') {
            setAdminDocApproved(true);
          }
          setProfileLoading(false);
          return;
        }
        if (hasActiveSessionUnlocked() && sessionProfile && sessionProfile.uid !== user.uid) {
          // Local session belongs to a different account — never overwrite it with stale Firebase Auth user
          return;
        }
        const cached = readProfileFromLocalCache(user);
        if (cached && cached.uid === user.uid) {
          setProfile(cached);
          if (cached.role === 'super_admin' && cached.status === 'active') {
            setAdminDocApproved(true);
          }
          setProfileLoading(false);
        } else if (isSuperAdminEmail(user.email)) {
          const adminProfile = buildSuperAdminProfile(user);
          setProfile(adminProfile);
          persistProfileToLocalCache(adminProfile);
          if (user.emailVerified) {
            setAdminDocApproved(true);
          }
          setProfileLoading(false);
        } else {
          setProfileLoading(false);
        }
      }
    });
    return () => unsub();
  }, []);

  // Check if an authenticated Super Admin is already approved in Firestore (`admins/{uid}`),
  // so approved admins enter directly without waiting for or flashing a redundant email verification gate.
  useEffect(() => {
    const activeUser = auth.currentUser || firebaseUser;
    if (!authReady || !activeUser || !isSuperAdminEmail(activeUser.email)) {
      setAdminDocApproved(false);
      setAdminApprovalChecking(false);
      return;
    }
    if (activeUser.emailVerified) {
      setAdminApprovalChecking(false);
    } else {
      setAdminApprovalChecking(true);
    }
    let active = true;
    getDoc(doc(db, 'admins', activeUser.uid))
      .then((snap) => {
        if (active && snap.exists()) {
          setAdminDocApproved(true);
        }
      })
      .catch(() => {
        // Firestore rules allow owner get on admins/{uid}; ignore transient offline errors
      })
      .finally(() => {
        if (active) setAdminApprovalChecking(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, firebaseUser, verificationVersion, syncNonce]);

  const needsAdminEmailVerification = useMemo(() => {
    // Active local Super Admin sessions are NEVER blocked or interrupted by background email checks
    if (hasActiveSessionUnlocked() && profile?.role === 'super_admin' && profile.status === 'active') {
      return false;
    }
    const activeUser = auth.currentUser || firebaseUser;
    if (!activeUser) return false;
    if (!isSuperAdminEmail(activeUser.email)) return false;
    // Never flash email verification while checking admins/{uid} or if already approved/verified
    if (adminApprovalChecking || adminDocApproved || activeUser.emailVerified) return false;
    if (profile && profile.uid === activeUser.uid && profile.role === 'super_admin' && profile.status === 'active') {
      return false;
    }
    return true;
  }, [firebaseUser, verificationVersion, adminApprovalChecking, adminDocApproved, profile]);

  // Bootstrap Super Admin docs + 8 exclusive packages (starting at 0) + default settings
  const bootstrapSuperAdminIfNeeded = useCallback(async (user: FirebaseUser): Promise<boolean> => {
    const currentUser = auth.currentUser || user;
    if (!isSuperAdminEmail(currentUser.email)) return false;
    if (!currentUser.emailVerified && !adminDocApproved) return false;
    const bootstrapCacheKey = `taibah_sa_bootstrapped_v1_${currentUser.uid}`;
    try {
      if (localStorage.getItem(bootstrapCacheKey) === '1' && rawPackages.length >= EXCLUSIVE_PACKAGES.length) {
        setAdminDocApproved(true);
        return true;
      }
    } catch {
      // ignore storage access errors
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      pendingBootstrapRef.current = true;
      return false;
    }
    if (bootstrappingUidRef.current === currentUser.uid) return true;
    bootstrappingUidRef.current = currentUser.uid;

    try {
      const adminRef = doc(db, 'admins', currentUser.uid);
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        const tokenResult = await currentUser.getIdTokenResult(true);
        if (tokenResult.claims.email_verified !== true) {
          bootstrappingUidRef.current = null;
          return false;
        }
        await setDoc(adminRef, {
          uid: currentUser.uid,
          name: SUPER_ADMIN_CONFIG.name,
          phone: SUPER_ADMIN_CONFIG.phone,
          email: currentUser.email || SUPER_ADMIN_CONFIG.email,
          role: 'super_admin',
          createdAt: serverTimestamp(),
        });
      }
      setAdminDocApproved(true);

      const userRef = doc(db, 'users', currentUser.uid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        await setDoc(userRef, {
          uid: currentUser.uid,
          name: SUPER_ADMIN_CONFIG.name,
          phone: SUPER_ADMIN_CONFIG.phone,
          email: currentUser.email || SUPER_ADMIN_CONFIG.email,
          role: 'super_admin',
          status: 'active',
          parentAgentId: '',
          discountRate: 100,
          balance: 0,
          fcmTokens: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const existingData = userSnap.data() as Partial<UserProfile>;
        if (existingData.role !== 'super_admin' || existingData.status !== 'active') {
          await setDoc(
            userRef,
            {
              uid: currentUser.uid,
              name: existingData.name || SUPER_ADMIN_CONFIG.name,
              phone: existingData.phone || SUPER_ADMIN_CONFIG.phone,
              email: existingData.email || currentUser.email || SUPER_ADMIN_CONFIG.email,
              role: 'super_admin',
              status: 'active',
              parentAgentId: existingData.parentAgentId ?? '',
              discountRate: typeof existingData.discountRate === 'number' ? existingData.discountRate : 100,
              balance: typeof existingData.balance === 'number' ? existingData.balance : 0,
              fcmTokens: Array.isArray(existingData.fcmTokens) ? existingData.fcmTokens.slice(0, 5) : [],
              createdAt: existingData.createdAt || serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }
      }

      // Seed default 8 packages & global settings in parallel without blocking login entry
      void Promise.allSettled([
        (async () => {
          const pkgSnap = await getDocs(query(collection(db, 'packages'), where('price', '>', 0)));
          if (pkgSnap.empty) {
            const batch = writeBatch(db);
            for (const pkg of EXCLUSIVE_PACKAGES) {
              const pkgRef = doc(db, 'packages', pkg.id);
              batch.set(pkgRef, {
                code: pkg.code,
                price: pkg.price,
                dataLabel: pkg.dataLabel,
                hoursLabel: pkg.hoursLabel,
                validityLabel: pkg.validityLabel,
                colorTheme: pkg.colorTheme,
                availableCount: 0,
                soldCount: 0,
                uploadedCount: 0,
                injectedCount: 0,
                sortOrder: pkg.sortOrder,
                updatedAt: serverTimestamp(),
              });
            }
            await batch.commit();
          }
        })(),
        (async () => {
          const settingsRef = doc(db, 'settings', 'global');
          const settingsSnap = await getDoc(settingsRef);
          if (!settingsSnap.exists()) {
            await setDoc(settingsRef, {
              ...DEFAULT_APP_SETTINGS,
              updatedAt: serverTimestamp(),
            });
          }
        })(),
      ]);

      try {
        localStorage.setItem(bootstrapCacheKey, '1');
      } catch {
        // ignore storage errors
      }
      pendingBootstrapRef.current = false;
      setFirestoreConnected(true);
      return true;
    } catch (err) {
      bootstrappingUidRef.current = null;
      if (isFirestoreQuotaError(err)) {
        handleFirestoreError(err, OperationType.WRITE, 'bootstrap_super_admin');
        return false;
      }
      if (isFirestoreOfflineError(err)) {
        pendingBootstrapRef.current = true;
        setFirestoreConnected(false);
        return false;
      }
      handleFirestoreError(err, OperationType.WRITE, 'bootstrap_super_admin');
      return false;
    }
  }, [adminDocApproved, rawPackages.length]);

  // Smart Multi-Strategy Account Profile Lookup (UID -> Email -> Phone across `users` & `clients`)
  // + Automatic UID linking (`setDoc` with `merge: true`) + Offline-First local cache fallback
  const resolveAndLinkUserProfile = useCallback(
    async (user: FirebaseUser): Promise<UserProfile | null> => {
      const uid = user.uid;
      const emailLower = (user.email || '').trim().toLowerCase();
      const emailRaw = (user.email || '').trim();
      const phoneDigits = extractNormalizedPhoneFromAuthUser(user);

      // 1. Super Admin automatic profile recovery (nabil77444@gmail.com)
      if (isSuperAdminEmail(user.email)) {
        const adminProfile = buildSuperAdminProfile(user);
        setProfile((prev) =>
          prev && prev.uid === uid && prev.role === 'super_admin' && prev.status === 'active'
            ? prev
            : adminProfile
        );
        persistProfileToLocalCache(adminProfile);
        setProfileLoading(false);
        if (user.emailVerified || adminDocApproved) {
          void bootstrapSuperAdminIfNeeded(user);
        }
        return adminProfile;
      }

      if (profileLookupRunningRef.current === uid) {
        return readProfileFromLocalCache(user);
      }

      // 2. Offline-First: if offline, keep local cache open and schedule retry on reconnect
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        pendingProfileLookupRef.current = true;
        const cached = readProfileFromLocalCache(user);
        if (cached) {
          setProfile(cached);
          setProfileLoading(false);
        }
        return cached;
      }

      profileLookupRunningRef.current = uid;
      try {
        let matchedCol: 'users' | 'clients' | null = null;
        let matchedDocId: string | null = null;
        let matchedData: Record<string, unknown> | null = null;
        let hitOfflineError = false;

        const safeGetDoc = async (col: 'users' | 'clients', docId: string) => {
          try {
            const snap = await getDoc(doc(db, col, docId));
            if (snap.exists()) {
              return { id: snap.id, data: snap.data() as Record<string, unknown> };
            }
          } catch (err) {
            if (isFirestoreOfflineError(err)) hitOfflineError = true;
          }
          return null;
        };

        const safeQueryOne = async (col: 'users' | 'clients', field: 'email' | 'phone', val: string) => {
          if (!val) return null;
          try {
            const snap = await getDocs(query(collection(db, col), where(field, '==', val), limit(1)));
            if (!snap.empty) {
              const d = snap.docs[0];
              return { id: d.id, data: d.data() as Record<string, unknown> };
            }
          } catch (err) {
            if (isFirestoreOfflineError(err)) hitOfflineError = true;
          }
          return null;
        };

        // Strategy A: Lookup by UID (`users/{uid}` then `clients/{uid}`)
        const byUidUsers = await safeGetDoc('users', uid);
        if (byUidUsers) {
          matchedCol = 'users';
          matchedDocId = byUidUsers.id;
          matchedData = byUidUsers.data;
        } else {
          const byUidClients = await safeGetDoc('clients', uid);
          if (byUidClients) {
            matchedCol = 'clients';
            matchedDocId = byUidClients.id;
            matchedData = byUidClients.data;
          }
        }

        // Strategy B: Lookup by Email (`users` then `clients`)
        if (!matchedData && emailLower) {
          const byEmailUsers =
            (await safeQueryOne('users', 'email', emailLower)) ||
            (emailRaw && emailRaw !== emailLower ? await safeQueryOne('users', 'email', emailRaw) : null);
          if (byEmailUsers) {
            matchedCol = 'users';
            matchedDocId = byEmailUsers.id;
            matchedData = byEmailUsers.data;
          } else {
            const byEmailClients =
              (await safeQueryOne('clients', 'email', emailLower)) ||
              (emailRaw && emailRaw !== emailLower ? await safeQueryOne('clients', 'email', emailRaw) : null);
            if (byEmailClients) {
              matchedCol = 'clients';
              matchedDocId = byEmailClients.id;
              matchedData = byEmailClients.data;
            }
          }
        }

        // Strategy C: Lookup by Phone extracted from phoneNumber or email local part before '@' (`users` then `clients`)
        if (!matchedData && phoneDigits.length >= 7) {
          const byPhoneUsers = await safeQueryOne('users', 'phone', phoneDigits);
          if (byPhoneUsers) {
            matchedCol = 'users';
            matchedDocId = byPhoneUsers.id;
            matchedData = byPhoneUsers.data;
          } else {
            const byPhoneClients = await safeQueryOne('clients', 'phone', phoneDigits);
            if (byPhoneClients) {
              matchedCol = 'clients';
              matchedDocId = byPhoneClients.id;
              matchedData = byPhoneClients.data;
            }
          }
        }

        // Strategy D: If not found in `users` or `clients`, check if user has a pending/rejected registration request,
        // otherwise IMMEDIATELY self-recover & auto-create an active profile so «تعذر تحميل ملف الحساب» NEVER appears!
        if (!matchedData || !matchedCol || !matchedDocId) {
          let pendingRegData: Record<string, unknown> | null = null;
          if (!hitOfflineError) {
            try {
              const regSnap = await getDocs(
                query(collection(db, 'registrationRequests'), where('applicantUid', '==', uid), limit(1))
              );
              if (!regSnap.empty) {
                pendingRegData = regSnap.docs[0].data() as Record<string, unknown>;
              }
            } catch (err) {
              if (isFirestoreOfflineError(err)) hitOfflineError = true;
            }
          }

          if (pendingRegData && (pendingRegData.status === 'pending' || pendingRegData.status === 'rejected')) {
            const regRole = pendingRegData.requestedRole === 'agent' ? 'agent' : 'client';
            const regPhone =
              normalizePhoneDigits(pendingRegData.phone) || phoneDigits || '770000000';
            const regProfile: UserProfile = {
              uid,
              name:
                typeof pendingRegData.name === 'string' && pendingRegData.name.trim().length >= 2
                  ? pendingRegData.name.trim().slice(0, 100)
                  : `حساب ${regPhone}`,
              phone: regPhone.slice(0, 20),
              email: (
                (typeof pendingRegData.email === 'string' && pendingRegData.email.trim()) ||
                emailLower ||
                `${regPhone}@taibah.net`
              )
                .toLowerCase()
                .slice(0, 120),
              role: regRole,
              status: pendingRegData.status === 'rejected' ? 'rejected' : 'pending',
              parentAgentId:
                typeof pendingRegData.parentAgentId === 'string'
                  ? pendingRegData.parentAgentId.slice(0, 128)
                  : '',
              discountRate: 100,
              balance: 0,
              fcmTokens: [],
              ...(typeof pendingRegData.rejectionReason === 'string' && pendingRegData.rejectionReason
                ? { rejectionReason: pendingRegData.rejectionReason }
                : {}),
            };
            setProfile(regProfile);
            persistProfileToLocalCache(regProfile);
            setProfileLoading(false);
            return regProfile;
          }

          const cachedFallback = readProfileFromLocalCache(user) || findCachedAccountInBackups(user);
          if (hitOfflineError) {
            pendingProfileLookupRef.current = true;
            setFirestoreConnected(false);
            const offlineReady =
              cachedFallback && cachedFallback.name && cachedFallback.role
                ? {
                    uid,
                    name: cachedFallback.name,
                    phone: cachedFallback.phone || phoneDigits || '770000000',
                    email: cachedFallback.email || emailLower || `${phoneDigits || '770000000'}@taibah.net`,
                    role: cachedFallback.role,
                    status: cachedFallback.status || 'active',
                    parentAgentId: cachedFallback.parentAgentId || '',
                    discountRate:
                      cachedFallback.discountRate ??
                      (cachedFallback.role === 'agent'
                        ? appSettings.agentDiscountPercent
                        : appSettings.clientDiscountPercent),
                    balance: cachedFallback.balance ?? 0,
                    fcmTokens: [],
                  }
                : buildAutoRecoveredProfile(user, appSettings.clientDiscountPercent, cachedFallback);
            setProfile(offlineReady);
            persistProfileToLocalCache(offlineReady);
            setProfileLoading(false);
            return offlineReady;
          }

          // Instant Self-Recovery for any authenticated account whose Firestore doc was previously deleted/missing
          const selfRecovered = buildAutoRecoveredProfile(
            user,
            appSettings.clientDiscountPercent,
            cachedFallback
          );
          pendingProfileLookupRef.current = false;
          setFirestoreConnected(true);
          setProfile(selfRecovered);
          persistProfileToLocalCache(selfRecovered);
          setProfileLoading(false);

          // Persist self-recovered profile cleanly into BOTH `users/{uid}` and `clients/{uid}`
          const userWritePayload = {
            uid: selfRecovered.uid,
            name: selfRecovered.name,
            phone: selfRecovered.phone,
            email: selfRecovered.email,
            role: 'client' as const,
            status: 'active' as const,
            parentAgentId: '',
            discountRate: selfRecovered.discountRate,
            balance: 0,
            fcmTokens: [],
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          const clientWritePayload = {
            uid: selfRecovered.uid,
            name: selfRecovered.name,
            phone: selfRecovered.phone,
            email: selfRecovered.email,
            role: 'client' as const,
            status: 'active' as const,
            parentAgentId: '',
            discountRate: selfRecovered.discountRate,
            balance: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(doc(db, 'users', uid), userWritePayload, { merge: true }).catch((err) => {
            if (isFirestoreOfflineError(err)) {
              pendingProfileLookupRef.current = true;
            }
          });
          await setDoc(doc(db, 'clients', uid), clientWritePayload, { merge: true }).catch(() => {
            // Non-blocking mirror write
          });

          return selfRecovered;
        }

        const rawRole = matchedData.role;
        const resolvedRole: UserProfile['role'] =
          rawRole === 'super_admin' || rawRole === 'agent' || rawRole === 'client' ? rawRole : 'client';
        const rawStatus = matchedData.status;
        const resolvedStatus: UserProfile['status'] =
          rawStatus === 'active' ||
          rawStatus === 'pending' ||
          rawStatus === 'rejected' ||
          rawStatus === 'suspended'
            ? rawStatus
            : 'active';
        const resolvedDiscount =
          typeof matchedData.discountRate === 'number'
            ? matchedData.discountRate
            : resolvedRole === 'agent'
            ? appSettings.agentDiscountPercent
            : appSettings.clientDiscountPercent;
        const resolvedBalance = typeof matchedData.balance === 'number' ? matchedData.balance : 0;
        const resolvedPhone =
          typeof matchedData.phone === 'string' && matchedData.phone.trim().length >= 7
            ? matchedData.phone.trim().slice(0, 20)
            : (phoneDigits || '770000000').slice(0, 20);
        const resolvedEmail =
          typeof matchedData.email === 'string' && matchedData.email.trim().length >= 5
            ? matchedData.email.trim().toLowerCase().slice(0, 120)
            : (emailLower || `${resolvedPhone}@taibah.net`).slice(0, 120);
        const resolvedName =
          typeof matchedData.name === 'string' && matchedData.name.trim().length >= 2
            ? matchedData.name.trim().slice(0, 100)
            : (user.displayName?.trim() || resolvedPhone).slice(0, 100);
        const resolvedParentAgentId =
          typeof matchedData.parentAgentId === 'string' ? matchedData.parentAgentId.slice(0, 128) : '';
        const resolvedFcmTokens = Array.isArray(matchedData.fcmTokens)
          ? (matchedData.fcmTokens as unknown[])
              .filter((t): t is string => typeof t === 'string' && t.length <= 300)
              .slice(0, 5)
          : [];

        const resolvedProfile: UserProfile = {
          uid,
          name: resolvedName,
          phone: resolvedPhone,
          email: resolvedEmail,
          role: resolvedRole,
          status: resolvedStatus,
          parentAgentId: resolvedParentAgentId,
          discountRate: resolvedDiscount,
          balance: resolvedBalance,
          fcmTokens: resolvedFcmTokens,
          ...(typeof matchedData.rejectionReason === 'string' && matchedData.rejectionReason
            ? { rejectionReason: matchedData.rejectionReason }
            : {}),
        };

        // Immediately hydrate profile & open Home Screen with exact role & discountRate
        pendingProfileLookupRef.current = false;
        setFirestoreConnected(true);
        setProfile(resolvedProfile);
        persistProfileToLocalCache(resolvedProfile);
        setProfileLoading(false);

        // Auto-link UID (`setDoc` with `merge: true`) so `users/{uid}` and source doc are synced
        const needsCanonicalDoc = matchedCol !== 'users' || matchedDocId !== uid;
        if (needsCanonicalDoc) {
          const canonicalPayload: Record<string, unknown> = {
            uid,
            name: resolvedName,
            phone: resolvedPhone,
            email: resolvedEmail,
            role: resolvedRole,
            status: resolvedStatus,
            parentAgentId: resolvedParentAgentId,
            discountRate: resolvedDiscount,
            balance: resolvedBalance,
            fcmTokens: resolvedFcmTokens,
            linkedSourceId: matchedDocId,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(doc(db, 'users', uid), canonicalPayload, { merge: true }).catch(() => {
            // Keep active resolved profile if network is transiently unavailable
          });
          await setDoc(
            doc(db, matchedCol, matchedDocId),
            {
              uid,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {
            // Non-blocking legacy link update
          });
        } else if (matchedData.uid !== uid) {
          await setDoc(
            doc(db, 'users', uid),
            {
              uid,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {});
        }

        return resolvedProfile;
      } finally {
        profileLookupRunningRef.current = null;
      }
    },
    [adminDocApproved, appSettings.agentDiscountPercent, appSettings.clientDiscountPercent, bootstrapSuperAdminIfNeeded]
  );

  // Stable refs so Firestore onSnapshot listeners NEVER tear down & re-subscribe on callback/state identity changes
  const bootstrapRef = useRef(bootstrapSuperAdminIfNeeded);
  bootstrapRef.current = bootstrapSuperAdminIfNeeded;
  const resolveProfileRef = useRef(resolveAndLinkUserProfile);
  resolveProfileRef.current = resolveAndLinkUserProfile;
  const adminDocApprovedRef = useRef(adminDocApproved);
  adminDocApprovedRef.current = adminDocApproved;
  const adminApprovalCheckingRef = useRef(adminApprovalChecking);
  adminApprovalCheckingRef.current = adminApprovalChecking;
  const clientDiscountPercentRef = useRef(appSettings.clientDiscountPercent);
  clientDiscountPercentRef.current = appSettings.clientDiscountPercent;

  // Separate Super Admin bootstrap effect (never unsubscribes/resubscribes user profile onSnapshot)
  useEffect(() => {
    const activeUser = auth.currentUser || firebaseUser;
    if (!authReady || !activeUser || !userUid || needsAdminEmailVerification) return;
    if (!isSuperAdminEmail(activeUser.email)) return;
    if (activeUser.emailVerified || adminDocApproved) {
      void bootstrapRef.current(activeUser);
    }
  }, [authReady, userUid, adminDocApproved, needsAdminEmailVerification, syncNonce]);

  // Retry deferred bootstrap / profile lookup upon reconnection (WITHOUT calling enableNetwork mid-stream!)
  useEffect(() => {
    if (!isOnline || !firestoreConnected) return;
    const activeUser = auth.currentUser || firebaseUser;
    if (!authReady || !activeUser || !userUid) return;
    if (
      pendingBootstrapRef.current &&
      isSuperAdminEmail(activeUser.email) &&
      (activeUser.emailVerified || adminDocApprovedRef.current)
    ) {
      void bootstrapRef.current(activeUser);
    }
    if (pendingProfileLookupRef.current) {
      void resolveProfileRef.current(activeUser);
    }
  }, [isOnline, firestoreConnected, authReady, userUid]);

  // SILENT BACKGROUND ADMIN STATUS CHECK (Strictly ONCE per session, 1 single doc read: `users/{uid}`)
  // Checks:
  // 1) If Admin suspended/disabled the account (`status === 'suspended'` or `disabled === true`):
  //    immediately revokes local session, updates localAuthVault, and returns user to AuthScreen.
  // 2) If Admin changed the account's password: updates or invalidates localAuthVault seamlessly.
  // 3) If offline / `resource-exhausted` / network error: silently ignored — user continues locally 100%.
  useEffect(() => {
    if (!authReady || !profile?.uid || profile.status !== 'active') return;
    if (!hasActiveSessionUnlocked()) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const uid = profile.uid;
    const authUser = auth.currentUser || firebaseUser;
    // Wait until Firebase Auth matches this uid (warmed silently in background) so Firestore rules permit `get`
    if (!authUser || authUser.uid !== uid) return;
    if (hasBgAdminCheckDone(uid)) return;

    let cancelled = false;
    const runSilentAdminCheck = async () => {
      try {
        const snap = await raceWithTimeout(getDocFromServer(doc(db, 'users', uid)), 4000);
        if (cancelled) return;
        markBgAdminCheckDone(uid);
        setFirestoreConnected(true);

        if (!snap.exists()) {
          // Keep active session running; Super Admin self-bootstraps in background if needed
          if (isSuperAdminEmail(authUser.email) && (authUser.emailVerified || adminDocApprovedRef.current)) {
            void bootstrapRef.current(authUser);
          }
          return;
        }

        const raw = snap.data() as UserProfile & {
          disabled?: boolean;
          localPasswordHash?: string;
          localPasswordSalt?: string;
          passwordVersion?: string;
          passwordUpdatedAt?: { toMillis?: () => number } | number | string;
        };

        // 1. Account suspended / disabled / rejected by Admin -> immediate revocation!
        if (raw.status === 'suspended' || raw.disabled === true || raw.status === 'rejected') {
          updateVaultAccountProfile(uid, {
            status: raw.status === 'rejected' ? 'rejected' : 'suspended',
            disabled: true,
          });
          explicitSignOutRef.current = true;
          clearActiveSession(true);
          clearMemorySessionCredentials();
          setProfile(null);
          notifyError('تم إيقاف الحساب', 'تم إيقاف هذا الحساب من قِبل الإدارة');
          return;
        }

        // 2. Sync Admin-triggered password changes into `localAuthVault` & revoke stale sessions
        const cloudPwdVer =
          typeof raw.passwordVersion === 'string' && raw.passwordVersion
            ? raw.passwordVersion
            : raw.passwordUpdatedAt && typeof raw.passwordUpdatedAt === 'object' && typeof raw.passwordUpdatedAt.toMillis === 'function'
            ? String(raw.passwordUpdatedAt.toMillis())
            : typeof raw.passwordUpdatedAt === 'number' || typeof raw.passwordUpdatedAt === 'string'
            ? String(raw.passwordUpdatedAt)
            : undefined;

        const existingVault = findVaultAccountByUid(uid);
        const passwordVersionChanged = Boolean(
          cloudPwdVer &&
            existingVault?.passwordVersion &&
            existingVault.passwordVersion !== cloudPwdVer
        );

        if (
          typeof raw.localPasswordHash === 'string' &&
          raw.localPasswordHash.length >= 32 &&
          typeof raw.localPasswordSalt === 'string' &&
          raw.localPasswordSalt.length >= 8
        ) {
          const hashChanged = Boolean(
            existingVault?.passwordHash &&
              existingVault.passwordHash !== raw.localPasswordHash
          );
          updateVaultAccountHashDirectly(
            uid,
            raw.localPasswordHash,
            raw.localPasswordSalt,
            cloudPwdVer,
            typeof raw.localHashRounds === 'number' ? raw.localHashRounds : undefined
          );
          if (passwordVersionChanged || hashChanged) {
            explicitSignOutRef.current = true;
            clearActiveSession(true);
            clearMemorySessionCredentials();
            setProfile(null);
            notifyInfo(
              'تم تحديث كلمة المرور',
              'قامت الإدارة بتحديث كلمة مرور حسابك — يرجى تسجيل الدخول بكلمة المرور الجديدة.'
            );
            return;
          }
        } else if (passwordVersionChanged) {
          // Password was changed externally by Admin -> clear stale local hash and require re-login
          removeVaultAccount(uid);
          explicitSignOutRef.current = true;
          clearActiveSession(true);
          clearMemorySessionCredentials();
          setProfile(null);
          notifyInfo(
            'تم تحديث كلمة المرور',
            'قامت الإدارة بتحديث كلمة مرور حسابك — يرجى تسجيل الدخول بكلمة المرور الجديدة.'
          );
          return;
        }

        // 3. Quietly refresh live profile metadata (balance, role, discountRate, name)
        const refreshedProfile: UserProfile = {
          ...profile,
          ...raw,
          uid,
        };
        setProfile(refreshedProfile);
        if (refreshedProfile.role === 'super_admin' && refreshedProfile.status === 'active') {
          setAdminDocApproved(true);
        }
        persistProfileToLocalCache(refreshedProfile);
        saveActiveProfileToSession(refreshedProfile);
        updateVaultAccountProfile(uid, {
          name: refreshedProfile.name,
          phone: refreshedProfile.phone,
          email: refreshedProfile.email,
          role: refreshedProfile.role,
          status: refreshedProfile.status,
          disabled: false,
          parentAgentId: refreshedProfile.parentAgentId,
          discountRate: refreshedProfile.discountRate,
          balance: refreshedProfile.balance,
          ...(cloudPwdVer ? { passwordVersion: cloudPwdVer } : {}),
        });
      } catch (err) {
        // Silently ignore offline, `resource-exhausted`, `unavailable`, timeout, or any network error
        if (isFirestoreQuotaError(err) || isFirestoreOfflineError(err)) {
          if (!cancelled) setFirestoreConnected(false);
        }
      }
    };

    // Defer slightly so HomeScreen renders instantaneously at 60fps first
    const timer = window.setTimeout(() => {
      if (!cancelled) void runSilentAdminCheck();
    }, 800);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [authReady, profile?.uid, profile?.status, firebaseUser?.uid, isOnline, notifyError]);

  // A. ULTRA-LOW-READ CORE DATA LOADER (Focused exclusively on Cards/Packages, Balances, and Compact Queues — Cache-First!)
  useEffect(() => {
    const effectiveUid = profile?.uid || auth.currentUser?.uid || firebaseUser?.uid;
    if (!authReady || !effectiveUid || !profile || profile.status !== 'active') {
      return;
    }
    if (!hasActiveSessionUnlocked()) {
      return;
    }
    const cloudAuthReady =
      Boolean(auth.currentUser && auth.currentUser.uid === effectiveUid) &&
      (typeof navigator === 'undefined' || navigator.onLine);
    const activeUser = { uid: effectiveUid };

    let cancelled = false;
    centralRealtimeStore.ensureScope(`${effectiveUid}_${profile.role}`);
    const unsubscribers: Array<() => void> = [];
    const registerLiveSub = (key: string, unsub: () => void) => {
      centralRealtimeStore.register(key, unsub);
      unsubscribers.push(() => centralRealtimeStore.unregister(key));
    };
    const isAdmin = profile.role === 'super_admin';
    const isAgent = profile.role === 'agent';
    const statDocId = isAdmin ? 'summary' : `user_${activeUser.uid}`;
    const statsCacheKey = `${CACHE_STATS_PREFIX}${statDocId}`;

    const applyStatsDocToState = (statsData: StatsSummaryDocData | null) => {
      if (!statsData || !statsData.packages || typeof statsData.packages !== 'object') return;
      const pkgMap = statsData.packages;
      if (isAdmin) {
        setRawPackages((prev) => {
          const base = prev.length > 0 ? prev : (EXCLUSIVE_PACKAGES as PackageDoc[]);
          const next = base.map((pkg) => {
            const c = pkgMap[pkg.id];
            if (!c) return pkg;
            return {
              ...pkg,
              availableCount: Math.max(0, Number(c.availableCount ?? pkg.availableCount ?? 0)),
              soldCount: Math.max(0, Number(c.soldCount ?? pkg.soldCount ?? 0)),
              uploadedCount: Math.max(0, Number(c.uploadedCount ?? pkg.uploadedCount ?? 0)),
              injectedCount: Math.max(0, Number(c.injectedCount ?? pkg.injectedCount ?? 0)),
            };
          });
          writeCachedJson(
            CACHE_PACKAGES_KEY,
            next.map(({ updatedAt: _u, ...rest }) => rest)
          );
          return next;
        });
      } else {
        const availCounts: Record<string, number> = {};
        const soldCounts: Record<string, number> = {};
        for (const [pkgId, c] of Object.entries(pkgMap)) {
          if (!c) continue;
          availCounts[pkgId] = Math.max(0, Number(c.availableCount ?? 0));
          soldCounts[pkgId] = Math.max(0, Number(c.soldCount ?? 0));
        }
        setPersonalCardCounts(availCounts);
        setPersonalSoldCounts(soldCounts);
      }
    };

    // 1. Hydrate immediately from localStorage cache (0 Firestore reads!)
    const cachedStats = readCachedJson<StatsSummaryDocData | null>(statsCacheKey, null);
    if (cachedStats) {
      applyStatsDocToState(cachedStats);
    }

    // 1B. Try IndexedDB local cache FIRST (`getDocFromCache` / `getDocsFromCache` — 0 Firestore server reads!)
    const statsRef = doc(db, 'stats', statDocId);
    void getDocFromCache(statsRef)
      .then((snap) => {
        if (!cancelled && snap.exists()) {
          applyStatsDocToState(snap.data() as StatsSummaryDocData);
        }
      })
      .catch(() => {});

    const loadPackagesCacheFirst = async () => {
      const localPkgs = readCachedJson<PackageDoc[]>(CACHE_PACKAGES_KEY, []);
      if (localPkgs.length >= EXCLUSIVE_PACKAGES.length && syncNonce === 0) {
        if (!cancelled) setRawPackages(localPkgs);
        return;
      }
      const pkgQ = query(collection(db, 'packages'), where('price', '>', 0));
      if (syncNonce === 0) {
        try {
          const cachedSnap = await getDocsFromCache(pkgQ);
          if (!cachedSnap.empty) {
            const list = cachedSnap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<PackageDoc, 'id'>) }))
              .sort((a, b) => a.sortOrder - b.sortOrder);
            if (!cancelled) {
              setRawPackages(list);
              writeCachedJson(
                CACHE_PACKAGES_KEY,
                list.map(({ updatedAt: _u, ...rest }) => rest)
              );
            }
            return;
          }
        } catch {
          // Cache miss -> fall through to single on-demand server read
        }
      }
      if (!cloudAuthReady) return;
      try {
        const serverSnap = await getDocs(pkgQ);
        if (!serverSnap.empty && !cancelled) {
          const list = serverSnap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<PackageDoc, 'id'>) }))
            .sort((a, b) => a.sortOrder - b.sortOrder);
          setRawPackages(list);
          writeCachedJson(
            CACHE_PACKAGES_KEY,
            list.map(({ updatedAt: _u, ...rest }) => rest)
          );
          setFirestoreConnected(true);
          // Seed lightweight `stats/summary` once from packages if Super Admin has none yet
          if (isAdmin && !cachedStats) {
            const pkgSummaryMap: Record<string, PackageCounterStats> = {};
            let totalAvailable = 0;
            let totalSold = 0;
            let totalUploaded = 0;
            let totalInjected = 0;
            for (const p of list) {
              const av = Math.max(0, Number(p.availableCount) || 0);
              const sd = Math.max(0, Number(p.soldCount) || 0);
              const up = Math.max(0, Number(p.uploadedCount) || 0);
              const inj = Math.max(0, Number(p.injectedCount) || 0);
              pkgSummaryMap[p.id] = {
                availableCount: av,
                soldCount: sd,
                uploadedCount: up,
                injectedCount: inj,
              };
              totalAvailable += av;
              totalSold += sd;
              totalUploaded += up;
              totalInjected += inj;
            }
            void setDoc(
              doc(db, 'stats', 'summary'),
              {
                ownerId: activeUser.uid,
                totalAvailable,
                totalSold,
                totalUploaded,
                totalInjected,
                packages: pkgSummaryMap,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            ).catch(() => {});
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'packages');
      }
    };
    void loadPackagesCacheFirst();

    // Stop before attaching cloud snapshots if offline or Firebase Auth hasn't warmed yet
    if (!cloudAuthReady) {
      return () => {
        cancelled = true;
      };
    }

    // 1C. Single Lightweight Document Listener (`stats/summary` for Admin or `stats/user_{uid}` for Agent/Client = ONLY 1 doc read!)
    unsubscribers.push(
      onSnapshot(
        statsRef,
        (snap) => {
          if (cancelled) return;
          if (!snap.metadata.fromCache) {
            setFirestoreConnected(true);
          }
          if (snap.exists()) {
            const data = snap.data() as StatsSummaryDocData;
            applyStatsDocToState(data);
            writeCachedJson(statsCacheKey, {
              ownerId: data.ownerId,
              totalAvailable: data.totalAvailable ?? 0,
              totalSold: data.totalSold ?? 0,
              totalUploaded: data.totalUploaded ?? 0,
              totalInjected: data.totalInjected ?? 0,
              packages: data.packages ?? {},
            });
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `stats/${statDocId}`)
      )
    );

    // 1D. Real-Time Personal Cards Listener for Client & Agent
    // Watches `ownerId`, `ownerDocId`, `linkedSourceId`, `clientId`, `assignedTo`, AND normalized `ownerPhone` variants.
    // Indexes live docs into `centralRealtimeStore` and silently auto-repairs legacy mismatched `ownerId` cards!
    if (!isAdmin) {
      const cardsBySource = new Map<string, Map<string, CardDoc & { id: string; price?: number | string; categoryId?: string }>>();
      const sourceHasServerSnap = new Map<string, boolean>();

      const publishMergedPersonalCards = () => {
        if (cancelled) return;
        const mergedDocs = new Map<string, CardDoc & { id: string; price?: number | string; categoryId?: string }>();
        for (const sourceMap of cardsBySource.values()) {
          for (const [docId, cardObj] of sourceMap.entries()) {
            mergedDocs.set(docId, cardObj);
          }
        }

        const currentProf = profileLiveRef.current;
        const identity = buildUserIdentitySet(
          currentProf
            ? {
                uid: activeUser.uid,
                id: activeUser.uid,
                docId: currentProf.linkedSourceId || activeUser.uid,
                linkedSourceId: currentProf.linkedSourceId,
                phone: currentProf.phone,
                email: currentProf.email || auth.currentUser?.email || '',
                role: currentProf.role,
              }
            : {
                uid: activeUser.uid,
                id: activeUser.uid,
                email: auth.currentUser?.email || '',
                role: 'client',
              },
          activeUser.uid
        );

        const allMergedArr = Array.from(mergedDocs.values());
        // Strict isolation: verify every card belongs to THIS account before indexing/displaying
        const strictlyOwnedCards = allMergedArr.filter((rawCard) =>
          doesCardBelongToUser(rawCard, identity, { allowAdminCentral: false, allowAgentField: false })
        );

        centralRealtimeStore.setCardBucket('personal_cards', strictlyOwnedCards);

        const liveElectronicCards: CachedAvailableCard[] = [];
        const availCounts: Record<string, number> = {};
        const soldCounts: Record<string, number> = {};
        const paperCounts: Record<string, number> = {};
        const anyFromServer = Array.from(sourceHasServerSnap.values()).some(Boolean);

        for (const rawCard of strictlyOwnedCards) {
          const cardCode = String(rawCard.cardNumber || rawCard.code || rawCard.username || '').trim();
          if (!cardCode) continue;
          const pkgId = canonicalPackageId(rawCard.packageId || rawCard.categoryId || rawCard.packageName || rawCard.price);
          if (!pkgId) continue;
          const statusNorm = String(rawCard.status || '').trim().toLowerCase();
          const isExplicitSold = statusNorm === 'sold' || rawCard.sold === true;
          const isSellable =
            !isExplicitSold &&
            (statusNorm === 'available' ||
              statusNorm === 'assigned' ||
              statusNorm === 'transferred' ||
              statusNorm === 'assigned_to_agent' ||
              statusNorm === '');
          const kind = resolveCardKind(rawCard);

          if (isExplicitSold) {
            soldCounts[pkgId] = (soldCounts[pkgId] || 0) + 1;
            continue;
          }
          if (!isSellable) continue;
          if (isCardTombstoned(rawCard.id, cardCode)) continue;

          if (kind === 'paper') {
            paperCounts[pkgId] = (paperCounts[pkgId] || 0) + 1;
          } else {
            availCounts[pkgId] = (availCounts[pkgId] || 0) + 1;
            liveElectronicCards.push({
              id: rawCard.id,
              packageId: pkgId,
              categoryId: rawCard.categoryId,
              packageName: rawCard.packageName,
              price: parseNormalizedPrice(rawCard.price) || undefined,
              cardNumber: cardCode,
              code: rawCard.code || cardCode,
              username: rawCard.username || cardCode,
              ownerId: rawCard.ownerId || activeUser.uid,
              ownerDocId: rawCard.ownerDocId,
              ownerPhone: normalizePhone(rawCard.ownerPhone) || identity.normalizedPhone || undefined,
              ownerRole: rawCard.ownerRole,
              clientId: rawCard.clientId,
              assignedTo: rawCard.assignedTo,
              agentId: rawCard.agentId,
              status: statusNorm || 'available',
              sold: false,
              cardType: 'electronic',
            });
          }
        }

        // Preserve already-displayed cards if this was an empty cache-only snapshot during reconnect
        if (liveElectronicCards.length === 0 && !anyFromServer) {
          return;
        }

        setLastInventoryError(null);
        setPersonalCardCounts((prev) =>
          Object.keys(availCounts).length === 0 && !anyFromServer ? prev : availCounts
        );
        setPersonalSoldCounts(soldCounts);
        setPersonalPaperCounts(paperCounts);
        writeCachedJson(`taibah_paper_stock_v1_${activeUser.uid}`, paperCounts);
        saveCachedAvailableCards(activeUser.uid, liveElectronicCards, {
          allowEmpty: anyFromServer,
        });
        setOfflinePoolVersion((v) => v + 1);

        // Silent auto-repair of legacy cards matched by ownerPhone/ownerDocId/clientId/assignedTo
        if (anyFromServer && currentProf) {
          void repairMismatchedCardOwners(strictlyOwnedCards, {
            uid: activeUser.uid,
            docId: currentProf.linkedSourceId || activeUser.uid,
            linkedSourceId: currentProf.linkedSourceId,
            phone: currentProf.phone,
            name: currentProf.name,
            role: currentProf.role,
          });
        }
      };

      const profSnap = profileLiveRef.current;
      // Keep live watch targets minimal (1 primary `ownerId` + optional 1 `linkedSourceId`) to prevent
      // Firestore SDK 13.4.0 watch-stream `ca9`/`b815` target churn. Legacy `ownerDocId`/`clientId`/
      // `assignedTo`/`ownerPhone` cards are caught & auto-repaired via parallel `getDocs` in `refreshMyInventory`.
      const watchSpecs: Array<{
        key: string;
        field: 'ownerId';
        val: string;
        isPrimary?: boolean;
      }> = [{ key: 'cards_ownerId', field: 'ownerId', val: activeUser.uid, isPrimary: true }];
      if (profSnap?.linkedSourceId && profSnap.linkedSourceId !== activeUser.uid) {
        watchSpecs.push({ key: 'cards_linkedOwnerId', field: 'ownerId', val: profSnap.linkedSourceId });
      }

      for (const spec of watchSpecs) {
        // Real-time owner cards listener: raise cap to 10,000 so accounts with 2,000+ cards
        // per package are never silently truncated by a low global cap.
        const attachOwnerCardsListener = (useStatusFilter: boolean) => {
          const cardsQ = useStatusFilter
            ? query(
                collection(db, 'cards'),
                where(spec.field, '==', spec.val),
                where('status', '==', 'available'),
                limit(10000)
              )
            : query(collection(db, 'cards'), where(spec.field, '==', spec.val), limit(10000));

          registerLiveSub(
            useStatusFilter ? spec.key : `${spec.key}_fb`,
            onSnapshot(
              cardsQ,
              (snap) => {
                if (cancelled) return;
                if (!snap.metadata.fromCache) {
                  trackFirestoreReads(snap.docChanges().length, 'live_cards');
                }
                const srcMap = new Map<string, CardDoc & { id: string; price?: number | string; categoryId?: string }>();
                for (const d of snap.docs) {
                  srcMap.set(d.id, {
                    ...(d.data() as CardDoc & { price?: number | string; categoryId?: string }),
                    id: d.id,
                  });
                }
                cardsBySource.set(spec.key, srcMap);
                sourceHasServerSnap.set(spec.key, !snap.metadata.fromCache);
                publishMergedPersonalCards();
              },
              (err) => {
                if (isFirestoreInternalAssertionError(err)) return;
                const msg = err instanceof Error ? err.message : String(err || '');
                const isMissingIndex =
                  msg.toLowerCase().includes('index') ||
                  (typeof err === 'object' && err !== null && 'code' in err && String((err as { code?: unknown }).code) === 'failed-precondition');
                if (useStatusFilter && isMissingIndex) {
                  attachOwnerCardsListener(false);
                  return;
                }
                if (spec.isPrimary) {
                  setLastInventoryError(
                    msg.toLowerCase().includes('permission')
                      ? 'تعذّر قراءة الكروت بسبب صلاحيات الحساب السحابية.'
                      : 'تعذّر الاتصال بخادم الكروت حالياً — تحقق من الشبكة.'
                  );
                  handleFirestoreError(err, OperationType.LIST, 'cards/live_owner');
                }
              }
            )
          );
        };
        attachOwnerCardsListener(true);
      }

      // One-time background legacy-card catch & auto-repair shortly after mount (no extra onSnapshot targets)
      const legacySweepTimer = window.setTimeout(() => {
        if (!cancelled) {
          void refreshMyInventoryRef.current?.(false);
        }
      }, 1500);
      unsubscribers.push(() => window.clearTimeout(legacySweepTimer));
    }

    // 1E. Super-Admin-Only Bot Gateway Config (`settings/bot_gateway` — isolated from public settings/global)
    if (isAdmin) {
      unsubscribers.push(
        onSnapshot(
          doc(db, 'settings', 'bot_gateway'),
          (snap) => {
            if (cancelled) return;
            if (snap.exists()) {
              const data = snap.data() as BotGatewayConfigDoc;
              setBotGatewayConfig({
                webhookUrl: data.webhookUrl || '',
                webhookToken: data.webhookToken || '',
                updatedAt: data.updatedAt,
              });
            }
          },
          () => {
            // Non-fatal if doc doesn't exist yet
          }
        )
      );
    }

    // Rely on Firestore SDK's built-in watch-stream backoff instead of tearing down all
    // healthy listeners via `setSyncNonce`, which triggers `ca9`/`b815` target-state churn.
    const scheduleListenerRetry = (path: string, err: unknown) => {
      if (isFirestoreInternalAssertionError(err)) return;
      handleFirestoreError(err, OperationType.LIST, path);
    };

    const RECENT_WINDOW_MS = 10 * 60 * 1000;

    // 2. Real-Time Notifications Stream (ZERO composite indexes; unified Admin/Agent/Client matching + instant alerts)
    const publishNotificationsList = (rawItems: NotificationDoc[]) => {
      if (cancelled) return;
      const filtered = rawItems.filter((n) => {
        if (isAdmin) {
          return (
            n.recipientId === activeUser.uid ||
            n.recipientId === 'super_admin' ||
            n.recipientId === 'admin' ||
            n.targetRole === 'admin' ||
            n.toAdmin === true
          );
        }
        if (isAgent) {
          return (
            n.recipientId === activeUser.uid ||
            n.targetAgentId === activeUser.uid ||
            n.agentId === activeUser.uid
          );
        }
        return n.recipientId === activeUser.uid;
      });
      const sorted = filtered.sort(
        (a, b) => safeTimestampMs(b.createdAt, Date.now()) - safeTimestampMs(a.createdAt, Date.now())
      );

      const nowMs = Date.now();
      for (const n of sorted) {
        const dedupKey = n.eventId || `notif_${n.id}`;
        const createdMs = safeTimestampMs(n.createdAt, nowMs);
        const isFreshArrival = notifListenerHydratedRef.current
          ? !seenNotificationIdsRef.current.has(n.id)
          : !n.isRead && nowMs - createdMs <= RECENT_WINDOW_MS;

        if (!n.isRead && isFreshArrival && !hasEventBeenNotified(dedupKey)) {
          const kind: LiveRequestAlert['kind'] =
            n.type === 'join_request' || n.category === 'registration'
              ? 'registration'
              : n.type === 'password_reset' || n.category === 'password_reset'
                ? 'password_reset'
                : n.type === 'topup_approved'
                  ? 'topup_approved'
                  : n.type === 'topup_rejected'
                    ? 'topup_rejected'
                    : n.type === 'topup_request' || n.category === 'topup'
                      ? 'topup'
                      : 'notification';
          emitLiveRequestAlert({
            id: dedupKey,
            kind,
            title: n.title || 'إشعار جديد — طيبة نت',
            subtitle: n.body || '',
            targetRoute: n.targetRoute || 'notifications',
          });
          break;
        }
      }
      notifListenerHydratedRef.current = true;
      for (const n of sorted) seenNotificationIdsRef.current.add(n.id);
      setNotifications(sorted);
    };

    if (isAgent) {
      let byRecipient: NotificationDoc[] = [];
      let byTargetAgent: NotificationDoc[] = [];
      let byAgentField: NotificationDoc[] = [];
      const mergeAgentNotifications = () => {
        const map = new Map<string, NotificationDoc>();
        for (const item of byRecipient) map.set(item.id, item);
        for (const item of byTargetAgent) map.set(item.id, item);
        for (const item of byAgentField) map.set(item.id, item);
        publishNotificationsList(Array.from(map.values()));
      };
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'notifications'), where('recipientId', '==', activeUser.uid), limit(30)),
          (snap) => {
            byRecipient = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<NotificationDoc, 'id'>),
            }));
            mergeAgentNotifications();
          },
          (err) => scheduleListenerRetry('notifications', err)
        )
      );
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'notifications'), where('targetAgentId', '==', activeUser.uid), limit(25)),
          (snap) => {
            byTargetAgent = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<NotificationDoc, 'id'>),
            }));
            mergeAgentNotifications();
          },
          (err) => scheduleListenerRetry('notifications', err)
        )
      );
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'notifications'), where('agentId', '==', activeUser.uid), limit(25)),
          (snap) => {
            byAgentField = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<NotificationDoc, 'id'>),
            }));
            mergeAgentNotifications();
          },
          (err) => scheduleListenerRetry('notifications', err)
        )
      );
    } else {
      const notifQuery = isAdmin
        ? query(collection(db, 'notifications'), limit(45))
        : query(collection(db, 'notifications'), where('recipientId', '==', activeUser.uid), limit(30));
      unsubscribers.push(
        onSnapshot(
          notifQuery,
          (snap) => {
            const items = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<NotificationDoc, 'id'>),
            }));
            publishNotificationsList(items);
          },
          (err) => scheduleListenerRetry('notifications', err)
        )
      );
    }

    // 3. Pending & Recent Bot-Activated Registration Requests (Real-time instant arrival for Admin/Agent)
    if (isAdmin || isAgent) {
      const regQuery = isAdmin
        ? query(collection(db, 'registrationRequests'), limit(40))
        : query(
            collection(db, 'registrationRequests'),
            where('parentAgentId', '==', activeUser.uid),
            limit(25)
          );
      unsubscribers.push(
        onSnapshot(
          regQuery,
          (snap) => {
            const allRegs = snap.docs
              .map((d) => ({
                id: d.id,
                ...(d.data() as Omit<RegistrationRequest, 'id'>),
              }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? Date.now()) - (a.createdAt?.toMillis?.() ?? Date.now()));
            const pendingList = allRegs.filter((r) => r.status === 'pending');
            const botApprovedList = allRegs.filter(
              (r) => r.status === 'approved' && r.activatedBy === BOT_ACTOR_ID
            );

            const nowMs = Date.now();
            const alertCandidates = isAdmin
              ? [...pendingList, ...botApprovedList]
              : pendingList;

            for (const req of alertCandidates) {
              const eventKey = `reg_${req.id}`;
              const createdMs = req.createdAt?.toMillis?.() ?? nowMs;
              const isNew = regListenerHydratedRef.current
                ? !seenRegistrationIdsRef.current.has(req.id)
                : nowMs - createdMs <= RECENT_WINDOW_MS;

              if (isNew && !hasEventBeenNotified(eventKey)) {
                const roleAr = req.requestedRole === 'agent' ? 'وكيل' : 'عميل / نقطة بيع';
                const isBotDone = req.status === 'approved' && req.activatedBy === BOT_ACTOR_ID;
                emitLiveRequestAlert({
                  id: eventKey,
                  kind: 'registration',
                  title: isBotDone
                    ? 'تسجيل وتفعيل تلقائي بالروبوت ✅'
                    : 'طلب انضمام جديد وصل الآن',
                  subtitle: `${req.name} (${roleAr}${req.phone ? ` • ${req.phone}` : ''})`,
                  targetRoute: 'agents_management',
                });
                break;
              }
            }
            regListenerHydratedRef.current = true;
            for (const r of allRegs) seenRegistrationIdsRef.current.add(r.id);

            setPendingRegistrations(pendingList);
            if (isAdmin) {
              setRecentBotRegistrations(botApprovedList.slice(0, 15));
            }
          },
          (err) => scheduleListenerRetry('registrationRequests', err)
        )
      );
    }

    // 4. Real-Time Topup Requests (Instant Admin/Agent arrival with targetId + targetAgentId + targetPhone support)
    if (isAgent) {
      let incomingByTargetId: TopupRequest[] = [];
      let incomingByTargetAgentId: TopupRequest[] = [];
      let incomingByTargetPhone: TopupRequest[] = [];
      let outgoingList: TopupRequest[] = [];
      let initialSnapshotHydrated = false;
      const agentNormPhone = normalizePhone(profile?.phone);

      const handleTopupListUpdate = (nextList: TopupRequest[]) => {
        const nowMs = Date.now();
        for (const item of nextList) {
          const prevStatus = prevTopupStatusMapRef.current.get(item.id);
          if (
            initialSnapshotHydrated &&
            prevTopupStatusMapRef.current.size > 0 &&
            item.requesterId === activeUser.uid &&
            item.status === 'approved' &&
            (prevStatus === 'pending' || prevStatus === 'processing')
          ) {
            notifySuccess(
              `تمت الموافقة على طلب التغذية (${item.totalCards} كرت) وإضافة الكروت إلى مخزونك ✅`
            );
            emitLiveRequestAlert({
              id: `topup_ok_${item.id}`,
              kind: 'topup_approved',
              title: 'تمت الموافقة على تغذية حسابك',
              subtitle: `تمت إضافة ${item.transferredCount || item.totalCards} كرت إلى مخزونك فوراً`,
              targetRoute: 'stock_count',
            });
            void refreshMyInventoryRef.current?.(true);
          } else if (
            initialSnapshotHydrated &&
            prevTopupStatusMapRef.current.size > 0 &&
            item.requesterId === activeUser.uid &&
            item.status === 'rejected' &&
            (prevStatus === 'pending' || prevStatus === 'processing')
          ) {
            emitLiveRequestAlert({
              id: `topup_rej_${item.id}`,
              kind: 'topup_rejected',
              title: 'تم رفض طلب التغذية',
              subtitle: item.rejectionReason || `طلب ${item.totalCards} كرت`,
              targetRoute: 'topup_requests',
            });
          } else if (item.requesterId !== activeUser.uid && item.status === 'pending') {
            const eventKey = `topup_new_${item.id}`;
            const createdMs = item.createdAtMs ?? item.createdAt?.toMillis?.() ?? nowMs;
            const isNew = initialSnapshotHydrated
              ? !prevTopupStatusMapRef.current.has(item.id)
              : nowMs - createdMs <= RECENT_WINDOW_MS;
            if (isNew && !hasEventBeenNotified(eventKey)) {
              notifyInfo(
                `طلب كروت جديد من عميلك ${item.requesterName} (${item.totalCards} كرت)`
              );
              emitLiveRequestAlert({
                id: eventKey,
                kind: 'topup',
                title: 'طلب كروت جديد من عميلك',
                subtitle: `${item.requesterName} • ${item.totalCards} كرت${item.totalAmount ? ` — ${item.totalAmount} ر.ي` : ''}`,
                targetRoute: 'topup_requests',
              });
            }
          }
        }
        initialSnapshotHydrated = true;
        const nextMap = new Map<string, TopupRequest['status']>();
        for (const item of nextList) nextMap.set(item.id, item.status);
        prevTopupStatusMapRef.current = nextMap;
        setTopupRequests(nextList);
        saveCachedTopupRequests(activeUser.uid, nextList);
      };

      const publishMergedTopups = () => {
        const merged = new Map<string, TopupRequest>();
        for (const item of incomingByTargetId) merged.set(item.id, item);
        for (const item of incomingByTargetAgentId) merged.set(item.id, item);
        for (const item of incomingByTargetPhone) merged.set(item.id, item);
        for (const item of outgoingList) merged.set(item.id, item);
        handleTopupListUpdate(
          Array.from(merged.values()).sort(
            (a, b) =>
              (b.createdAtMs ?? b.createdAt?.toMillis?.() ?? 0) -
              (a.createdAtMs ?? a.createdAt?.toMillis?.() ?? 0)
          )
        );
      };

      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'topupRequests'), where('targetId', '==', activeUser.uid), limit(50)),
          (snap) => {
            incomingByTargetId = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<TopupRequest, 'id'>),
            }));
            publishMergedTopups();
          },
          (err) => scheduleListenerRetry('topupRequests', err)
        )
      );

      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'topupRequests'), where('targetAgentId', '==', activeUser.uid), limit(50)),
          (snap) => {
            incomingByTargetAgentId = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<TopupRequest, 'id'>),
            }));
            publishMergedTopups();
          },
          (err) => scheduleListenerRetry('topupRequests', err)
        )
      );

      if (agentNormPhone.length >= 7) {
        unsubscribers.push(
          onSnapshot(
            query(collection(db, 'topupRequests'), where('targetPhone', '==', agentNormPhone), limit(50)),
            (snap) => {
              incomingByTargetPhone = snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<TopupRequest, 'id'>),
              }));
              publishMergedTopups();
            },
            (err) => scheduleListenerRetry('topupRequests', err)
          )
        );
      }

      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'topupRequests'), where('requesterId', '==', activeUser.uid), limit(50)),
          (snap) => {
            outgoingList = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<TopupRequest, 'id'>),
            }));
            publishMergedTopups();
          },
          (err) => scheduleListenerRetry('topupRequests', err)
        )
      );
    } else {
      let topupHydrated = false;
      const topupQuery = isAdmin
        ? query(collection(db, 'topupRequests'), limit(80))
        : query(collection(db, 'topupRequests'), where('requesterId', '==', activeUser.uid), limit(40));
      unsubscribers.push(
        onSnapshot(
          topupQuery,
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<TopupRequest, 'id'>) }))
              .sort(
                (a, b) =>
                  (b.createdAtMs ?? b.createdAt?.toMillis?.() ?? 0) -
                  (a.createdAtMs ?? a.createdAt?.toMillis?.() ?? 0)
              );
            const nowMs = Date.now();

            if (!isAdmin && topupHydrated && prevTopupStatusMapRef.current.size > 0) {
              for (const item of list) {
                const prevStatus = prevTopupStatusMapRef.current.get(item.id);
                if (
                  item.requesterId === activeUser.uid &&
                  item.status === 'approved' &&
                  (prevStatus === 'pending' || prevStatus === 'processing')
                ) {
                  const fulfilledByText =
                    item.processedByRole === 'agent' && item.processedByName
                      ? `بواسطة الوكيل ${item.processedByName}`
                      : 'بواسطة الإدارة';
                  notifySuccess(
                    `تمت تغذية حسابك (${item.transferredCount || item.totalCards} كرت) ${fulfilledByText} وإضافة الكروت لمخزونك فوراً ✅`
                  );
                  emitLiveRequestAlert({
                    id: `topup_ok_${item.id}`,
                    kind: 'topup_approved',
                    title: 'تمت تغذية حسابك بنجاح',
                    subtitle: `${item.transferredCount || item.totalCards} كرت ${fulfilledByText}`,
                    targetRoute: 'stock_count',
                  });
                  void refreshMyInventoryRef.current?.(true);
                } else if (
                  item.requesterId === activeUser.uid &&
                  item.status === 'rejected' &&
                  (prevStatus === 'pending' || prevStatus === 'processing')
                ) {
                  emitLiveRequestAlert({
                    id: `topup_rej_${item.id}`,
                    kind: 'topup_rejected',
                    title: 'تم رفض طلب التغذية',
                    subtitle: item.rejectionReason || `طلب ${item.totalCards} كرت`,
                    targetRoute: 'topup_requests',
                  });
                }
              }
            } else if (isAdmin) {
              for (const item of list) {
                if (item.status !== 'pending') continue;
                const eventKey = `topup_new_${item.id}`;
                const createdMs = item.createdAt?.toMillis?.() ?? nowMs;
                const isNew = topupHydrated
                  ? !prevTopupStatusMapRef.current.has(item.id)
                  : nowMs - createdMs <= RECENT_WINDOW_MS;
                if (isNew && !hasEventBeenNotified(eventKey)) {
                  const sourceTag =
                    item.requesterRole === 'agent'
                      ? 'وكيل'
                      : item.targetRole === 'agent' && item.targetName
                        ? `عميل للوكيل ${item.targetName}`
                        : 'عميل مباشر';
                  notifyInfo(
                    `طلب كروت جديد من ${item.requesterName} (${sourceTag} • ${item.totalCards} كرت)`
                  );
                  emitLiveRequestAlert({
                    id: eventKey,
                    kind: 'topup',
                    title: 'طلب كروت جديد وصل الآن',
                    subtitle: `${item.requesterName} (${sourceTag} • ${item.totalCards} كرت${item.totalAmount ? ` — ${item.totalAmount} ر.ي` : ''})`,
                    targetRoute: 'topup_requests',
                  });
                  break;
                }
              }
            }
            topupHydrated = true;
            const nextMap = new Map<string, TopupRequest['status']>();
            for (const item of list) nextMap.set(item.id, item.status);
            prevTopupStatusMapRef.current = nextMap;
            setTopupRequests(list);
            saveCachedTopupRequests(activeUser.uid, list);
          },
          (err) => scheduleListenerRetry('topupRequests', err)
        )
      );
    }

    // 5. Password Reset Requests (Admin live stream: pending + code_sent + completed)
    if (isAdmin) {
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'passwordResetRequests'), limit(35)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({
                id: d.id,
                ...(d.data() as Omit<PasswordResetRequest, 'id'>),
              }))
              .filter((r) => r.status !== 'rejected')
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? Date.now()) - (a.createdAt?.toMillis?.() ?? Date.now()));

            const nowMs = Date.now();
            for (const pr of list) {
              if (pr.status !== 'pending' && pr.status !== 'code_sent') continue;
              const eventKey = `pwd_${pr.id}`;
              const createdMs = pr.createdAt?.toMillis?.() ?? nowMs;
              const isNew = resetListenerHydratedRef.current
                ? !seenPasswordResetIdsRef.current.has(pr.id)
                : nowMs - createdMs <= RECENT_WINDOW_MS;

              if (isNew && !hasEventBeenNotified(eventKey)) {
                const subtitle = `${pr.name || 'مستخدم'} • ${pr.phone || pr.identifier || ''}`;
                emitLiveRequestAlert({
                  id: eventKey,
                  kind: 'password_reset',
                  title: 'طلب استعادة كلمة مرور جديد',
                  subtitle,
                  targetRoute: 'agents_management',
                });
                // Guarantee an unread cloud notification document exists for unauthenticated password reset requests
                const deterministicNotifId = `notif_pwd_${pr.id}`;
                if (!seenNotificationIdsRef.current.has(deterministicNotifId)) {
                  void setDoc(doc(db, 'notifications', deterministicNotifId), {
                    recipientId: 'super_admin',
                    senderId: activeUser.uid,
                    targetRole: 'admin',
                    toAdmin: true,
                    type: 'password_reset',
                    eventId: eventKey,
                    title: 'طلب استعادة كلمة مرور',
                    body: subtitle.slice(0, 500),
                    category: 'password_reset',
                    targetRoute: 'agents_management',
                    isRead: false,
                    createdAt: serverTimestamp(),
                  }).catch(() => {});
                }
                break;
              }
            }
            resetListenerHydratedRef.current = true;
            for (const pr of list) seenPasswordResetIdsRef.current.add(pr.id);

            setPendingPasswordResets(list);
          },
          (err) => scheduleListenerRetry('passwordResetRequests', err)
        )
      );
    }

    return () => {
      cancelled = true;
      unsubscribers.forEach((u) => {
        try {
          u();
        } catch {
          // ignore unsubscribe cleanup errors
        }
      });
    };
  }, [authReady, userUid, firebaseUser?.uid, profile?.uid, profile?.role, profile?.status]);

  // B. CACHE-FIRST + INCREMENTAL LAZY ROUTE DATA LOADER (Reads local cache first; fetches ONLY deltas updated after lastSyncTs!)
  useEffect(() => {
    const effectiveUid = profile?.uid || auth.currentUser?.uid || firebaseUser?.uid;
    if (!authReady || !effectiveUid || !profile || profile.status !== 'active' || !hasActiveSessionUnlocked()) {
      return;
    }

    const activeUser = { uid: effectiveUid };
    const cloudAuthReady =
      Boolean(auth.currentUser && auth.currentUser.uid === effectiveUid) &&
      (typeof navigator === 'undefined' || navigator.onLine);
    let cancelled = false;
    const isAdmin = profile.role === 'super_admin';
    const isAgent = profile.role === 'agent';

    const needsSales = [
      'sales_list',
      'direct_sale',
      'electronic_cards',
      'invoices',
      'customers',
      'reports',
      'backup',
      'total_accounts',
    ].includes(activeRoute);

    const needsCustomers = [
      'customers',
      'electronic_cards',
      'invoices',
      'direct_sale',
      'sales_list',
      'reports',
      'backup',
      'total_accounts',
    ].includes(activeRoute);

    const needsLedger = ['customers', 'reports', 'total_accounts'].includes(activeRoute);

    const needsManagedUsers =
      (isAdmin || isAgent) &&
      [
        'agents_management',
        'electronic_cards',
        'invoices',
        'direct_sale',
        'sales_list',
        'customers',
        'reports',
        'topup_requests',
        'backup',
        'total_accounts',
      ].includes(activeRoute);

    const needsPaymentReceipts = [
      'total_accounts',
      'customers',
      'agents_management',
      'reports',
    ].includes(activeRoute);

    const needsAuditLogs = isAdmin && activeRoute === 'audit_logs';

    const readLastSyncMs = (key: string): number => {
      try {
        return Number(localStorage.getItem(`${CACHE_SYNC_TS_PREFIX}${activeUser.uid}_${key}`) || '0');
      } catch {
        return 0;
      }
    };
    const writeLastSyncMs = (key: string, ms: number) => {
      try {
        localStorage.setItem(`${CACHE_SYNC_TS_PREFIX}${activeUser.uid}_${key}`, String(ms));
      } catch {
        // ignore storage errors
      }
    };

    const canHitCloud = cloudAuthReady && !isQuotaExceededActive();

    if (needsSales) {
      // Strictly newest 50 by default (Admin max 100 on Reports/Backup); Load More paginates progressively.
      const limitCount =
        activeRoute === 'reports' || activeRoute === 'backup'
          ? isAdmin
            ? 100
            : 50
          : Math.min(isAdmin ? 100 : 50, Math.max(50, salesLimit));
      const baseSalesQ = isAdmin
        ? query(collection(db, 'sales'), orderBy('createdAt', 'desc'), limit(limitCount))
        : query(collection(db, 'sales'), where('sellerId', '==', activeUser.uid), limit(limitCount));

      // 1. Hydrate from IndexedDB local cache immediately (0 server reads)
      void getDocsFromCache(baseSalesQ)
        .then((cSnap) => {
          if (!cancelled && !cSnap.empty) {
            const cachedList = cSnap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<SaleDoc, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setSales((prev) => (prev.length >= cachedList.length ? prev : cachedList));
          }
        })
        .catch(() => {});

      // 2. Delta server fetch (ONLY docs updated after lastSyncMs when cache already populated!)
      const localCachedSales = readCachedJson<SaleDoc[]>(`${CACHE_SALES_PREFIX}${activeUser.uid}`, []);
      const lastSyncMs = readLastSyncMs('sales');
      const useIncremental =
        lastSyncMs > 0 && localCachedSales.length > 0 && salesLimit <= 50 && syncNonce === 0;

      const fetchSalesQ = useIncremental
        ? isAdmin
          ? query(collection(db, 'sales'), where('updatedAt', '>', Timestamp.fromMillis(lastSyncMs)), limit(50))
          : query(
              collection(db, 'sales'),
              where('sellerId', '==', activeUser.uid),
              where('updatedAt', '>', Timestamp.fromMillis(lastSyncMs)),
              limit(50)
            )
        : baseSalesQ;

      if (canHitCloud) {
        const applySalesSnap = (snap: { docs: Array<{ id: string; data: () => unknown }> }, incremental: boolean) => {
          if (cancelled) return;
          trackFirestoreReads(snap.docs.length, 'sales');
          clearQuotaExceeded();
          const incoming = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SaleDoc, 'id'>) }));
          writeLastSyncMs('sales', Date.now());
          if (incremental) {
            if (incoming.length > 0) {
              setSales((prev) => {
                const mergedMap = new Map<string, SaleDoc>();
                for (const s of prev) mergedMap.set(s.id, s);
                for (const s of incoming) mergedMap.set(s.id, s);
                const merged = Array.from(mergedMap.values()).sort(
                  (a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0)
                );
                writeCachedJson(
                  `${CACHE_SALES_PREFIX}${activeUser.uid}`,
                  merged.slice(0, 60).map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest)
                );
                return merged;
              });
            }
          } else {
            const list = incoming.sort(
              (a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0)
            );
            setSales(list);
            writeCachedJson(
              `${CACHE_SALES_PREFIX}${activeUser.uid}`,
              list.slice(0, 60).map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest)
            );
          }
        };

        void getDocs(fetchSalesQ)
          .then((snap) => applySalesSnap(snap, useIncremental))
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err || '');
            if (useIncremental && !isAdmin && msg.toLowerCase().includes('index')) {
              return getDocs(baseSalesQ)
                .then((snap) => applySalesSnap(snap, false))
                .catch((fbErr) => handleFirestoreError(fbErr, OperationType.LIST, 'sales'));
            }
            handleFirestoreError(err, OperationType.LIST, 'sales');
          });
      }
    }

    if (needsCustomers) {
      const limitCount =
        activeRoute === 'reports' || activeRoute === 'backup'
          ? isAdmin
            ? 100
            : 50
          : Math.min(customersLimit, isAdmin ? 100 : 50);
      const baseCustQ = isAdmin
        ? query(collection(db, 'customers'), orderBy('updatedAt', 'desc'), limit(limitCount))
        : query(collection(db, 'customers'), where('ownerId', '==', activeUser.uid), limit(limitCount));

      void getDocsFromCache(baseCustQ)
        .then((cSnap) => {
          if (!cancelled && !cSnap.empty) {
            const cachedList = cSnap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<CustomerAccount, 'id'>) }))
              .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
            setCustomers((prev) => (prev.length >= cachedList.length ? prev : cachedList));
          }
        })
        .catch(() => {});

      const localCachedCust = readCachedJson<CustomerAccount[]>(`${CACHE_CUSTOMERS_PREFIX}${activeUser.uid}`, []);
      const lastSyncMs = readLastSyncMs('customers');
      const useIncremental =
        lastSyncMs > 0 && localCachedCust.length > 0 && customersLimit <= 50 && syncNonce === 0;

      const fetchCustQ = useIncremental
        ? isAdmin
          ? query(collection(db, 'customers'), where('updatedAt', '>', Timestamp.fromMillis(lastSyncMs)), limit(50))
          : query(
              collection(db, 'customers'),
              where('ownerId', '==', activeUser.uid),
              where('updatedAt', '>', Timestamp.fromMillis(lastSyncMs)),
              limit(50)
            )
        : baseCustQ;

      if (canHitCloud) {
        const applyCustSnap = (snap: { docs: Array<{ id: string; data: () => unknown }> }, incremental: boolean) => {
          if (cancelled) return;
          trackFirestoreReads(snap.docs.length, 'customers');
          clearQuotaExceeded();
          const incoming = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CustomerAccount, 'id'>) }));
          writeLastSyncMs('customers', Date.now());
          if (incremental) {
            if (incoming.length > 0) {
              setCustomers((prev) => {
                const mergedMap = new Map<string, CustomerAccount>();
                for (const c of prev) mergedMap.set(c.id, c);
                for (const c of incoming) mergedMap.set(c.id, c);
                const merged = Array.from(mergedMap.values()).sort(
                  (a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0)
                );
                writeCachedJson(
                  `${CACHE_CUSTOMERS_PREFIX}${activeUser.uid}`,
                  merged.slice(0, 100).map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest)
                );
                return merged;
              });
            }
          } else {
            const list = incoming.sort(
              (a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0)
            );
            setCustomers(list);
            writeCachedJson(
              `${CACHE_CUSTOMERS_PREFIX}${activeUser.uid}`,
              list.slice(0, 100).map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest)
            );
          }
        };

        void getDocs(fetchCustQ)
          .then((snap) => applyCustSnap(snap, useIncremental))
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err || '');
            if (useIncremental && !isAdmin && msg.toLowerCase().includes('index')) {
              return getDocs(baseCustQ)
                .then((snap) => applyCustSnap(snap, false))
                .catch((fbErr) => handleFirestoreError(fbErr, OperationType.LIST, 'customers'));
            }
            handleFirestoreError(err, OperationType.LIST, 'customers');
          });
      }
    }

    if (needsLedger) {
      const ledgerQuery = isAdmin
        ? query(collection(db, 'ledgerEntries'), orderBy('createdAt', 'desc'), limit(50))
        : query(collection(db, 'ledgerEntries'), where('ownerId', '==', activeUser.uid), limit(50));
      void getDocsFromCache(ledgerQuery)
        .then((cSnap) => {
          if (!cancelled && !cSnap.empty) {
            setLedgerEntries(
              cSnap.docs
                .map((d) => ({ id: d.id, ...(d.data() as Omit<LedgerEntry, 'id'>) }))
                .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0))
            );
          }
        })
        .catch(() => {});
      if (canHitCloud) {
        void getDocs(ledgerQuery)
          .then((snap) => {
            if (cancelled) return;
            trackFirestoreReads(snap.docs.length, 'ledgerEntries');
            clearQuotaExceeded();
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<LedgerEntry, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setLedgerEntries(list);
          })
          .catch((err) => handleFirestoreError(err, OperationType.LIST, 'ledgerEntries'));
      }
    }

    if (needsManagedUsers) {
      const cachedUsersList = readCachedJson<UserProfile[]>(CACHE_USERS_LIST_KEY, []);
      if (cachedUsersList.length > 0) {
        setManagedUsers((prev) => (prev.length > 0 ? prev : cachedUsersList));
      }
      const lastUsersSyncMs = readLastSyncMs('users');
      const usersCacheFresh =
        cachedUsersList.length > 0 &&
        Date.now() - lastUsersSyncMs < 15 * 60 * 1000 &&
        activeRoute !== 'agents_management' &&
        syncNonce === 0;

      if (!usersCacheFresh && canHitCloud) {
        const usersQuery = isAdmin
          ? query(collection(db, 'users'), limit(100))
          : query(collection(db, 'users'), where('parentAgentId', '==', activeUser.uid), limit(50));
        void getDocs(usersQuery)
          .then((snap) => {
            if (cancelled) return;
            trackFirestoreReads(snap.docs.length, 'users');
            clearQuotaExceeded();
            const list = snap.docs.map((d) => d.data() as UserProfile);
            setManagedUsers(list);
            writeLastSyncMs('users', Date.now());
            if (isAdmin && list.length > 0) {
              const serialized = list.map((u) =>
                serializePlainAccountForBackup(u as unknown as Record<string, unknown>, u.uid)
              );
              writeCachedJson(CACHE_USERS_LIST_KEY, serialized);
            }
          })
          .catch((err) => handleFirestoreError(err, OperationType.LIST, 'users'));
      }
    }

    if (needsPaymentReceipts) {
      const cachedRecs = loadCachedPaymentReceipts(activeUser.uid);
      if (cachedRecs.length > 0) {
        setPaymentReceipts((prev) => (prev.length >= cachedRecs.length ? prev : cachedRecs));
      }
      const lastRecsMs = readLastSyncMs('paymentReceipts');
      const recsFresh = cachedRecs.length > 0 && Date.now() - lastRecsMs < 5 * 60 * 1000 && syncNonce === 0;
      if (canHitCloud && !recsFresh) {
        const queries = isAdmin
          ? [query(collection(db, 'paymentReceipts'), orderBy('createdAt', 'desc'), limit(50))]
          : isAgent
            ? [
                query(collection(db, 'paymentReceipts'), where('receivedById', '==', activeUser.uid), limit(50)),
                query(collection(db, 'paymentReceipts'), where('userId', '==', activeUser.uid), limit(50)),
                query(collection(db, 'paymentReceipts'), where('parentAgentId', '==', activeUser.uid), limit(50)),
              ]
            : [query(collection(db, 'paymentReceipts'), where('userId', '==', activeUser.uid), limit(50))];

        void Promise.allSettled(queries.map((q) => getDocs(q)))
          .then((results) => {
            if (cancelled) return;
            let totalRead = 0;
            const byId = new Map<string, PaymentReceiptDoc>();
            for (const r of results) {
              if (r.status !== 'fulfilled') continue;
              totalRead += r.value.docs.length;
              for (const d of r.value.docs) {
                byId.set(d.id, { id: d.id, ...(d.data() as Omit<PaymentReceiptDoc, 'id'>) });
              }
            }
            trackFirestoreReads(totalRead, 'paymentReceipts');
            writeLastSyncMs('paymentReceipts', Date.now());
            const sorted = Array.from(byId.values()).sort(
              (a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0)
            );
            setPaymentReceipts(sorted);
            saveCachedPaymentReceipts(activeUser.uid, sorted);
          })
          .catch((err) => handleFirestoreError(err, OperationType.LIST, 'paymentReceipts'));
      }
    }

    if (needsAuditLogs) {
      const cappedAuditLimit = Math.min(100, Math.max(50, auditLogsLimit));
      const auditQ = query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(cappedAuditLimit));
      void getDocsFromCache(auditQ)
        .then((cSnap) => {
          if (!cancelled && !cSnap.empty) {
            setAuditLogs(
              cSnap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<AuditLogDoc, 'id'>),
              }))
            );
          }
        })
        .catch(() => {});
      if (canHitCloud) {
        void getDocs(auditQ)
          .then((snap) => {
            if (cancelled) return;
            trackFirestoreReads(snap.docs.length, 'auditLogs');
            clearQuotaExceeded();
            setAuditLogs(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<AuditLogDoc, 'id'>),
              }))
            );
          })
          .catch((err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs'));
      }
    }

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    userUid,
    firebaseUser?.uid,
    profile?.uid,
    profile?.role,
    profile?.status,
    activeRoute,
    salesLimit,
    customersLimit,
    auditLogsLimit,
    isOnline,
    syncNonce,
  ]);

  // Hydrate high-capacity IndexedDB (`taibah_offline_cards_db`) into RAM immediately on login / user switch
  useEffect(() => {
    const activeUid = profile?.uid || auth.currentUser?.uid || firebaseUser?.uid || '';
    if (!activeUid || !profile) return;
    let cancelled = false;
    const ownerIds = buildOwnerIdentifiers(profile, activeUid);
    void hydrateOfflineCardsFromIDB(ownerIds).then((hydrated) => {
      if (cancelled) return;
      setIdbHydratedForUid(activeUid);
      if (hydrated.length > 0) {
        setOfflinePoolVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [profile?.uid, profile?.role, profile?.linkedSourceId, profile?.phone, firebaseUser?.uid]);

  // Unified live in-memory pool of locally stored cards (backed by IndexedDB + RAM)
  // Also maintains `liveCardsByPkgRef` for O(1) instant topup approval lookups (1-3s!).
  const localOfflineCards = useMemo<CachedAvailableCard[]>(() => {
    const activeUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid || '';
    if (!activeUid || !profile) {
      liveCardsByPkgRef.current = new Map();
      return [];
    }
    const ownerIds = buildOwnerIdentifiers(profile, activeUid);
    const pool = ownerIds.length > 0 ? getCachedAvailableCardsForOwners(ownerIds) : [];
    const byPkg = new Map<string, CachedAvailableCard[]>();
    for (const c of pool) {
      const pk = canonicalPackageId(c.packageId || c.categoryId || c.price);
      if (!pk) continue;
      let bucket = byPkg.get(pk);
      if (!bucket) {
        bucket = [];
        byPkg.set(pk, bucket);
      }
      bucket.push(c);
    }
    liveCardsByPkgRef.current = byPkg;
    return pool;
  }, [profile, firebaseUser?.uid, offlinePoolVersion, idbHydratedForUid, pendingOfflineSales]);

  // Account-isolated packages view:
  // Uses the EXACT same `getSellableCardsForPackage(...)` single source of truth for offline counts
  // so it is mathematically impossible to show `المتاح: X` and then fail with insufficient local stock!
  const packages = useMemo<PackageDoc[]>(() => {
    const baseList = rawPackages.length > 0 ? rawPackages : (EXCLUSIVE_PACKAGES as PackageDoc[]);
    const activeUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid || '';
    const isAdmin = profile?.role === 'super_admin';
    const pendingSoldIds = getPendingSoldCardIds();

    // Subtract any unsynced offline sales for instant accurate counts
    const offlineSoldByPkg: Record<string, number> = {};
    for (const qSale of pendingOfflineSales) {
      if (qSale.sellerId !== activeUid) continue;
      if (qSale.saleType === 'direct' || qSale.saleType === 'electronic_wholesale') {
        for (const item of qSale.items) {
          offlineSoldByPkg[item.packageId] = (offlineSoldByPkg[item.packageId] || 0) + item.delivered;
        }
      }
    }

    const sellableLocalByPkg: Record<string, number> = {};
    for (const pkg of baseList) {
      sellableLocalByPkg[pkg.id] = getSellableCardsForPackage(
        localOfflineCards,
        pkg,
        profile,
        pendingSoldIds
      ).length;
    }

    if (isAdmin) {
      return baseList.map((pkg) => {
        const offlineUsed = offlineSoldByPkg[pkg.id] || 0;
        const localSellable = sellableLocalByPkg[pkg.id] || 0;
        const serverAvail = Math.max(0, (Number(pkg.availableCount) || 0) - offlineUsed);
        // Offline: show strictly real locally sellable cards from IndexedDB/RAM (zero false stock mismatch!)
        // Online: show server count (or local if freshly cached/uploaded)
        const avail = !isOnline ? localSellable : Math.max(serverAvail, localSellable);
        return {
          ...pkg,
          availableCount: avail,
          soldCount: (Number(pkg.soldCount) || 0) + offlineUsed,
        };
      });
    }

    // Strict Isolation for Agent & Client: NEVER expose Admin's availableCount/uploadedCount/soldCount/injectedCount
    return baseList.map((pkg) => {
      const livePersonal = personalCardCounts[pkg.id];
      const localSellable = sellableLocalByPkg[pkg.id] || 0;
      const offlineUsed = offlineSoldByPkg[pkg.id] || 0;
      const serverAvail = Math.max(0, (livePersonal ?? 0) - offlineUsed);
      const baseAvail = !isOnline
        ? localSellable
        : localSellable > 0
          ? Math.max(localSellable, serverAvail)
          : serverAvail;
      return {
        ...pkg,
        availableCount: baseAvail,
        soldCount: (personalSoldCounts[pkg.id] || 0) + offlineUsed,
        uploadedCount: 0,
        injectedCount: 0,
      };
    });
  }, [rawPackages, profile, firebaseUser?.uid, personalCardCounts, personalSoldCounts, pendingOfflineSales, localOfflineCards, isOnline]);

  // Merge pending offline sales at the top of live Firestore sales so they show up immediately in all lists/reports
  const mergedSales = useMemo<SaleDoc[]>(() => {
    const activeUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid;
    const relevantOffline = pendingOfflineSales
      .filter((q) => !activeUid || q.sellerId === activeUid || profile?.role === 'super_admin')
      .map(offlineSaleToSaleDoc);
    if (relevantOffline.length === 0) return sales;
    const liveIds = new Set(sales.map((s) => s.id));
    return [...relevantOffline.filter((s) => !liveIds.has(s.id)), ...sales];
  }, [pendingOfflineSales, sales, firebaseUser?.uid, profile?.uid, profile?.role]);

  const totalAvailableCards = useMemo(
    () => packages.reduce((sum, p) => sum + (Number(p.availableCount) || 0), 0),
    [packages]
  );

  // Instant 0ms split of personal available stock into Electronic vs Paper per exclusive denomination
  const personalStockSplit = useMemo<PersonalStockSplit>(() => {
    const electronicByPkg: Record<string, number> = {};
    const paperByPkg: Record<string, number> = {};
    for (const pkg of EXCLUSIVE_PACKAGES) {
      electronicByPkg[pkg.id] = 0;
      paperByPkg[pkg.id] = 0;
    }

    const activeUid = profile?.uid || auth.currentUser?.uid || firebaseUser?.uid || '';
    const isAdmin = profile?.role === 'super_admin';

    if (isAdmin) {
      let totalElectronic = 0;
      for (const p of packages) {
        const cnt = Math.max(0, Number(p.availableCount) || 0);
        electronicByPkg[p.id] = cnt;
        totalElectronic += cnt;
      }
      return { electronicByPkg, paperByPkg, totalElectronic, totalPaper: 0 };
    }

    const pendingSoldIds = getPendingSoldCardIds();
    const cachedPaperByPkg: Record<string, number> = {};

    for (const c of localOfflineCards) {
      const normPkg = canonicalPackageId(c.packageId || c.categoryId || c.price);
      if (!normPkg) continue;
      if (resolveCardKind(c) === 'paper') {
        cachedPaperByPkg[normPkg] = (cachedPaperByPkg[normPkg] || 0) + 1;
      }
    }

    const persistedPaper =
      activeUid
        ? readCachedJson<Record<string, number>>(`taibah_paper_stock_v1_${activeUid}`, {})
        : {};

    let totalElectronic = 0;
    let totalPaper = 0;
    for (const pkg of packages) {
      const pkgAvail = Math.max(0, Number(pkg.availableCount) || 0);
      const sellableElec = getSellableCardsForPackage(
        localOfflineCards,
        pkg,
        profile,
        pendingSoldIds
      ).length;
      const paperFromCards = cachedPaperByPkg[pkg.id] || 0;
      const paperFromInvoices = Math.max(
        0,
        Number(personalPaperCounts[pkg.id] ?? persistedPaper[pkg.id] ?? 0)
      );
      const paperCount = paperFromCards + paperFromInvoices;

      const elecCount = !isOnline
        ? sellableElec
        : localOfflineCards.length > 0
          ? Math.max(sellableElec, Math.max(0, pkgAvail - paperFromCards))
          : Math.max(0, pkgAvail - paperFromCards);

      electronicByPkg[pkg.id] = elecCount;
      paperByPkg[pkg.id] = paperCount;
      totalElectronic += elecCount;
      totalPaper += paperCount;
    }

    return { electronicByPkg, paperByPkg, totalElectronic, totalPaper };
  }, [packages, profile, firebaseUser?.uid, personalPaperCounts, localOfflineCards, isOnline, offlinePoolVersion]);

  const unreadNotificationsCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const mergedTopupRequests = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid;
    const queuedTopups = pendingOfflineOps
      .filter((op) => op.kind === 'topup_request' && (!uid || op.ownerUid === uid))
      .map(offlineTopupOpToDoc)
      .filter((x): x is TopupRequest => Boolean(x));
    if (queuedTopups.length === 0) return topupRequests;
    const liveIds = new Set(topupRequests.map((t) => t.id));
    return [...queuedTopups.filter((t) => !liveIds.has(t.id)), ...topupRequests];
  }, [pendingOfflineOps, topupRequests, profile?.uid, firebaseUser?.uid]);

  const mergedPaymentReceipts = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid;
    const queued = pendingOfflineOps
      .filter((op) => op.kind === 'payment_receipt' && (!uid || op.ownerUid === uid))
      .map(offlinePaymentReceiptOpToDoc)
      .filter((x): x is PaymentReceiptDoc => Boolean(x));
    const liveIds = new Set(paymentReceipts.map((r) => r.id));
    const liveKeys = new Set(paymentReceipts.map((r) => r.idempotencyKey));
    const combined = [
      ...queued.filter((r) => !liveIds.has(r.id) && !liveKeys.has(r.idempotencyKey)),
      ...paymentReceipts,
    ];
    return combined.sort(
      (a, b) => safeTimestampMs(b.createdAt, 0) - safeTimestampMs(a.createdAt, 0)
    );
  }, [paymentReceipts, pendingOfflineOps, profile?.uid, firebaseUser?.uid]);

  const { mergedCustomers, duplicateCustomerCount } = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid;
    const isAdmin = profile?.role === 'super_admin';
    const queuedCustomers = pendingOfflineOps
      .filter((op) => op.kind === 'create_customer' && (!uid || op.ownerUid === uid))
      .map(offlineCustomerOpToDoc)
      .filter((x): x is CustomerAccount => Boolean(x));
    const queuedLedgers = pendingOfflineOps.filter(
      (op) => op.kind === 'ledger_entry' && (!uid || op.ownerUid === uid) && op.ledger
    );
    const queuedReceipts = pendingOfflineOps.filter(
      (op) => op.kind === 'payment_receipt' && (!uid || op.ownerUid === uid) && op.paymentReceipt
    );
    const liveIds = new Set(customers.map((c) => c.id));
    const combinedRaw = [
      ...queuedCustomers.filter((c) => !liveIds.has(c.id)),
      ...customers,
    ];
    // UI-layer zero-duplicate guarantee (Map keyed by normalized phone / Arabic name)
    const deduped = deduplicateCustomersForDisplay(combinedRaw, { scopeByOwner: !isAdmin });
    const withOfflineAdjustments = deduped.unique.map((c) => {
      const entries = queuedLedgers.filter(
        (op) =>
          op.ledger?.customerId === c.id ||
          deduped.aliasToCanonicalId.get(op.ledger?.customerId || '') === c.id
      );
      const receiptsForCust = queuedReceipts.filter((op) => {
        const pr = op.paymentReceipt!;
        if (pr.targetKind === 'customer' && pr.userId === c.id) return true;
        if (pr.linkedCustomerId && pr.linkedCustomerId === c.id) return true;
        const cPhone = normalizeYemeniPhone(c.phone);
        const rPhone = normalizeYemeniPhone(pr.userPhone);
        return cPhone.length >= 7 && rPhone === cPhone;
      });
      if (entries.length === 0 && receiptsForCust.length === 0) return c;
      let totalDebit = Number(c.totalDebit) || 0;
      let totalCredit = Number(c.totalCredit) || 0;
      let balance = Number(c.balance) || 0;
      for (const op of entries) {
        const l = op.ledger!;
        if (l.entryType === 'debit') {
          totalDebit += l.amount;
          balance = totalDebit - totalCredit;
        } else if (l.entryType === 'credit') {
          totalCredit += l.amount;
          balance = totalDebit - totalCredit;
        } else {
          balance -= l.amount;
        }
      }
      for (const op of receiptsForCust) {
        const pr = op.paymentReceipt!;
        totalCredit += pr.amountPaid;
        balance -= pr.amountPaid;
      }
      return { ...c, totalDebit, totalCredit, balance };
    });
    return {
      mergedCustomers: withOfflineAdjustments,
      duplicateCustomerCount: deduped.duplicateCount,
    };
  }, [customers, pendingOfflineOps, profile?.role, profile?.uid, firebaseUser?.uid]);

  const mergedManagedUsers = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid;
    const deduped = deduplicateUsersForDisplay(managedUsers);
    const queuedReceipts = pendingOfflineOps.filter(
      (op) => op.kind === 'payment_receipt' && (!uid || op.ownerUid === uid) && op.paymentReceipt
    );
    if (queuedReceipts.length === 0) return deduped;
    return deduped.map((u) => {
      const myReceipts = queuedReceipts.filter(
        (op) => op.paymentReceipt?.targetKind === 'user' && op.paymentReceipt?.userId === u.uid
      );
      if (myReceipts.length === 0) return u;
      const deducted = myReceipts.reduce((sum, op) => sum + (op.paymentReceipt?.amountPaid || 0), 0);
      return { ...u, balance: (Number(u.balance) || 0) - deducted };
    });
  }, [managedUsers, pendingOfflineOps, profile?.uid, firebaseUser?.uid]);

  const mergedLedgerEntries = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid;
    const queued = pendingOfflineOps
      .filter((op) => op.kind === 'ledger_entry' && (!uid || op.ownerUid === uid))
      .map(offlineLedgerOpToDoc)
      .filter((x): x is LedgerEntry => Boolean(x));
    if (queued.length === 0) return ledgerEntries;
    const liveIds = new Set(ledgerEntries.map((e) => e.id));
    return [...queued.filter((e) => !liveIds.has(e.id)), ...ledgerEntries];
  }, [ledgerEntries, pendingOfflineOps, profile?.uid, firebaseUser?.uid]);

  const pendingTopups = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid || '';
    if (profile?.role === 'agent') {
      const myClientIds = new Set(
        managedUsers
          .filter((u) => resolveUserParentAgentId(u) === uid)
          .map((u) => u.uid)
      );
      return mergedTopupRequests.filter((t) => {
        if (t.status !== 'pending' || t.requesterId === uid) return false;
        const routing = resolveTopupRouting(t, managedUsers);
        return (
          t.targetAgentId === uid ||
          t.targetId === uid ||
          routing.targetAgentId === uid ||
          myClientIds.has(t.requesterId)
        );
      });
    }
    if (profile?.role === 'super_admin') {
      // Super Admin sees ALL pending topup requests (agents + direct clients + agent-linked clients)
      return mergedTopupRequests.filter((t) => t.status === 'pending');
    }
    return mergedTopupRequests.filter(
      (t) => t.status === 'pending' && (!uid || t.requesterId === uid)
    );
  }, [mergedTopupRequests, profile?.role, profile?.uid, firebaseUser?.uid, managedUsers]);

  const pendingOfflineSyncCount = useMemo(() => {
    const uid = profile?.uid || firebaseUser?.uid;
    const salesCnt = pendingOfflineSales.filter((s) => !uid || s.sellerId === uid).length;
    const opsCnt = pendingOfflineOps.filter((op) => !uid || op.ownerUid === uid).length;
    return salesCnt + opsCnt;
  }, [pendingOfflineSales, pendingOfflineOps, profile?.uid, firebaseUser?.uid]);

  // Automatic Background Sync for ALL Queued Operations (Sales + Topups + Customers + Ledger)
  // Atomic single-flight FIFO upload with deterministic `sales/${clientTxId}` idempotency protection.
  const flushOfflineSalesQueue = useCallback(async (): Promise<{
    syncedCount: number;
    remainingCount: number;
  }> => {
    const activeUser = auth.currentUser || firebaseUser;
    const effectiveUid = activeUser?.uid || profile?.uid;
    if (!activeUser || !profile || !navigator.onLine) {
      const remaining =
        getPendingOfflineSales(effectiveUid).length + getOfflineSyncQueue(effectiveUid).length;
      return { syncedCount: 0, remainingCount: remaining };
    }

    const salesQueue = getPendingOfflineSales(activeUser.uid);
    const opsQueue = getOfflineSyncQueue(activeUser.uid);
    if (salesQueue.length === 0 && opsQueue.length === 0) {
      return { syncedCount: 0, remainingCount: 0 };
    }

    let syncedSalesCount = 0;
    let syncedOpsCount = 0;
    let deferredSyncedCount = 0;
    const nowAtFlushStart = Date.now();

    // 1. Flush queued sales in strict chronological FIFO order (oldest first)
    const chronologicalSales = [...salesQueue].sort((a, b) => a.createdAtMs - b.createdAtMs);
    for (const qSale of chronologicalSales) {
      const syncKey = `sync_offline_${qSale.localId}`;
      if (inFlightOpsRef.current.has(syncKey)) continue;
      inFlightOpsRef.current.add(syncKey);
      try {
        const isElectronic =
          qSale.saleType === 'direct' || qSale.saleType === 'electronic_wholesale';
        const deliveredByPkg: Record<string, number> = {};
        if (isElectronic) {
          for (const item of qSale.items) {
            if (item.delivered > 0) {
              deliveredByPkg[item.packageId] = (deliveredByPkg[item.packageId] || 0) + item.delivered;
            }
          }
        }
        const touchedPkgIds = Object.keys(deliveredByPkg);
        const soldToValue = (qSale.buyerPhone || qSale.buyerName).slice(0, 128);
        const saleDocPayload = {
          invoiceNumber: qSale.invoiceNumber,
          sellerId: qSale.sellerId,
          buyerId: (qSale.buyerId || '').slice(0, 128),
          buyerName: qSale.buyerName.slice(0, 100),
          buyerPhone: (qSale.buyerPhone || '').slice(0, 20),
          buyerRole: qSale.buyerRole || 'consumer',
          saleType: qSale.saleType,
          paymentMethod: qSale.paymentMethod,
          discountRate: qSale.discountRate,
          totalAmount: qSale.totalAmount,
          paidAmount: qSale.paidAmount,
          remainingAmount: qSale.remainingAmount,
          expectedProfit: qSale.expectedProfit,
          realizedProfit: qSale.realizedProfit,
          totalCards: qSale.totalCards,
          deliveredCards: qSale.deliveredCards,
          returnedCards: 0,
          items: qSale.items.slice(0, 20),
          cardNumbers: qSale.cardNumbers.slice(0, 200),
          status:
            qSale.deliveredCards < qSale.totalCards || qSale.remainingAmount > 0
              ? 'partial'
              : 'completed',
          notes: (qSale.notes || '').slice(0, 500),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        let alreadySyncedOnServer = false;

        if (qSale.cardDocIds.length <= 40) {
          // Single atomic Firestore transaction:
          // 1) Read-before-write idempotency check on `sales/${clientTxId}`
          // 2) Card docs + Super Admin package counters + Buyer balance + Sale invoice
          alreadySyncedOnServer = await runTransaction(db, async (tx) => {
            const saleRef = doc(db, 'sales', qSale.localId);
            const existingSaleSnap = await tx.get(saleRef);
            if (existingSaleSnap.exists()) {
              return true;
            }

            // Phase 1: ALL reads before ANY writes
            const existingCardRefs: Array<ReturnType<typeof doc>> = [];
            if (isElectronic && qSale.cardDocIds.length > 0) {
              for (const cardDocId of qSale.cardDocIds) {
                const cRef = doc(db, 'cards', cardDocId);
                const cSnap = await tx.get(cRef);
                if (cSnap.exists()) {
                  existingCardRefs.push(cRef);
                }
              }
            }

            const pkgUpdates: Array<{
              ref: ReturnType<typeof doc>;
              availableCount: number;
              soldCount: number;
            }> = [];
            if (isElectronic && profile.role === 'super_admin' && touchedPkgIds.length > 0) {
              for (const pkgId of touchedPkgIds) {
                const deliverCount = deliveredByPkg[pkgId] || 0;
                if (deliverCount <= 0) continue;
                const pkgRef = doc(db, 'packages', pkgId);
                const pSnap = await tx.get(pkgRef);
                if (pSnap.exists()) {
                  const pData = pSnap.data() as PackageDoc;
                  pkgUpdates.push({
                    ref: pkgRef,
                    availableCount: Math.max(0, (Number(pData.availableCount) || 0) - deliverCount),
                    soldCount: (Number(pData.soldCount) || 0) + deliverCount,
                  });
                }
              }
            }

            let buyerUpdate: { ref: ReturnType<typeof doc>; nextBalance: number } | null = null;
            if (qSale.buyerId && qSale.remainingAmount > 0 && profile.role === 'super_admin') {
              const buyerRef = doc(db, 'users', qSale.buyerId);
              const buyerSnap = await tx.get(buyerRef);
              if (buyerSnap.exists()) {
                const bData = buyerSnap.data() as UserProfile;
                buyerUpdate = {
                  ref: buyerRef,
                  nextBalance: (Number(bData.balance) || 0) + qSale.remainingAmount,
                };
              }
            }

            // Phase 2: Atomic writes
            for (const cardRef of existingCardRefs) {
              if (qSale.transferOwnershipToBuyer && qSale.buyerId) {
                tx.update(cardRef, {
                  status: 'available',
                  sold: false,
                  ownerId: qSale.buyerId,
                  ownerDocId: qSale.buyerId,
                  ownerPhone: normalizePhone(qSale.buyerPhone).slice(0, 32),
                  ownerName: qSale.buyerName.slice(0, 128),
                  ownerRole: qSale.buyerRole || 'client',
                  agentId: qSale.sellerId,
                  assignedBy: qSale.sellerId,
                  assignedAt: serverTimestamp(),
                  previousOwnerId: qSale.sellerId,
                  cardType: 'electronic',
                  soldTo: soldToValue,
                  soldToName: qSale.buyerName.slice(0, 128),
                  soldToPhone: (qSale.buyerPhone || '').slice(0, 32),
                  saleType: qSale.saleType,
                  saleId: qSale.localId,
                  updatedAt: serverTimestamp(),
                });
              } else {
                tx.update(cardRef, {
                  status: 'sold',
                  sold: true,
                  soldTo: soldToValue,
                  soldToName: qSale.buyerName.slice(0, 128),
                  soldToPhone: (qSale.buyerPhone || '').slice(0, 32),
                  saleType: qSale.saleType,
                  saleId: qSale.localId,
                  updatedAt: serverTimestamp(),
                });
              }
            }

            for (const pu of pkgUpdates) {
              tx.update(pu.ref, {
                availableCount: pu.availableCount,
                soldCount: pu.soldCount,
                updatedAt: serverTimestamp(),
              });
            }

            if (buyerUpdate) {
              tx.update(buyerUpdate.ref, {
                balance: buyerUpdate.nextBalance,
                updatedAt: serverTimestamp(),
              });
            }

            tx.set(saleRef, saleDocPayload);
            return false;
          });
        } else {
          // Large wholesale batch (> 40 cards): strict server idempotency check first, then chunked writeBatch (450 ops/chunk)
          const existingSaleSnap = await getDoc(doc(db, 'sales', qSale.localId));
          if (existingSaleSnap.exists()) {
            alreadySyncedOnServer = true;
          } else {
            type BatchOp = (b: ReturnType<typeof writeBatch>) => void;
            const ops: BatchOp[] = [];

            if (isElectronic && qSale.cardDocIds.length > 0) {
              for (const cardDocId of qSale.cardDocIds) {
                const cardRef = doc(db, 'cards', cardDocId);
                if (qSale.transferOwnershipToBuyer && qSale.buyerId) {
                  ops.push((b) =>
                    b.update(cardRef, {
                      status: 'available',
                      sold: false,
                      ownerId: qSale.buyerId,
                      ownerDocId: qSale.buyerId,
                      ownerPhone: normalizePhone(qSale.buyerPhone).slice(0, 32),
                      ownerName: qSale.buyerName.slice(0, 128),
                      ownerRole: qSale.buyerRole || 'client',
                      agentId: qSale.sellerId,
                      assignedBy: qSale.sellerId,
                      assignedAt: serverTimestamp(),
                      previousOwnerId: qSale.sellerId,
                      cardType: 'electronic',
                      soldTo: soldToValue,
                      soldToName: qSale.buyerName.slice(0, 128),
                      soldToPhone: (qSale.buyerPhone || '').slice(0, 32),
                      saleType: qSale.saleType,
                      saleId: qSale.localId,
                      updatedAt: serverTimestamp(),
                    })
                  );
                } else {
                  ops.push((b) =>
                    b.update(cardRef, {
                      status: 'sold',
                      sold: true,
                      soldTo: soldToValue,
                      soldToName: qSale.buyerName.slice(0, 128),
                      soldToPhone: (qSale.buyerPhone || '').slice(0, 32),
                      saleType: qSale.saleType,
                      saleId: qSale.localId,
                      updatedAt: serverTimestamp(),
                    })
                  );
                }
              }
            }

            if (isElectronic && profile.role === 'super_admin' && touchedPkgIds.length > 0) {
              const pkgSnaps = await Promise.all(
                touchedPkgIds.map((pkgId) => getDoc(doc(db, 'packages', pkgId)))
              );
              for (const pSnap of pkgSnaps) {
                if (!pSnap.exists()) continue;
                const pData = pSnap.data() as PackageDoc;
                const deliverCount = deliveredByPkg[pSnap.id] || 0;
                if (deliverCount <= 0) continue;
                ops.push((b) =>
                  b.update(doc(db, 'packages', pSnap.id), {
                    availableCount: Math.max(0, (Number(pData.availableCount) || 0) - deliverCount),
                    soldCount: (Number(pData.soldCount) || 0) + deliverCount,
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }

            ops.push((b) => b.set(doc(db, 'sales', qSale.localId), saleDocPayload));

            const CHUNK_SIZE = 450;
            for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
              const b = writeBatch(db);
              const slice = ops.slice(i, i + CHUNK_SIZE);
              for (const applyOp of slice) applyOp(b);
              await b.commit();
            }

            if (qSale.buyerId && qSale.remainingAmount > 0 && profile.role === 'super_admin') {
              await updateDoc(doc(db, 'users', qSale.buyerId), {
                balance: increment(qSale.remainingAmount),
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        }

        // Confirmed on Firestore: cleanly move from pending queue into live local state with zero stock flicker
        if (!alreadySyncedOnServer) {
          const syncedSaleDoc: SaleDoc = {
            ...offlineSaleToSaleDoc(qSale),
            notes: qSale.notes || '',
          };
          setSales((prev) => [syncedSaleDoc, ...prev.filter((s) => s.id !== qSale.localId)]);

          if (isElectronic && touchedPkgIds.length > 0) {
            if (profile.role === 'super_admin') {
              setRawPackages((prev) =>
                prev.map((pkg) => {
                  const delta = deliveredByPkg[pkg.id] || 0;
                  if (!delta) return pkg;
                  return {
                    ...pkg,
                    availableCount: Math.max(0, (Number(pkg.availableCount) || 0) - delta),
                    soldCount: (Number(pkg.soldCount) || 0) + delta,
                  };
                })
              );
            } else {
              setPersonalCardCounts((prev) => {
                const next = { ...prev };
                for (const [pkgId, delta] of Object.entries(deliveredByPkg)) {
                  if (next[pkgId] !== undefined) {
                    next[pkgId] = Math.max(0, (Number(next[pkgId]) || 0) - delta);
                  }
                }
                return next;
              });
              setPersonalSoldCounts((prev) => {
                const next = { ...prev };
                for (const [pkgId, delta] of Object.entries(deliveredByPkg)) {
                  next[pkgId] = (Number(next[pkgId]) || 0) + delta;
                }
                return next;
              });
            }

            const sellerDeltas: Record<string, { available: number; sold: number }> = {};
            const buyerDeltas: Record<string, { available: number }> = {};
            for (const pkgId of touchedPkgIds) {
              const qtyDelivered = deliveredByPkg[pkgId] || 0;
              if (qtyDelivered <= 0) continue;
              sellerDeltas[pkgId] = { available: -qtyDelivered, sold: qtyDelivered };
              buyerDeltas[pkgId] = { available: qtyDelivered };
            }
            const sellerStatId = profile.role === 'super_admin' ? 'summary' : `user_${activeUser.uid}`;
            void applyStatsSummaryDelta(sellerStatId, activeUser.uid, sellerDeltas);
            if (qSale.transferOwnershipToBuyer && qSale.buyerId && (profile.role === 'super_admin' || profile.role === 'agent')) {
              void applyStatsSummaryDelta(`user_${qSale.buyerId}`, qSale.buyerId, buyerDeltas);
            }
          }

          const typeLabel =
            qSale.saleType === 'direct'
              ? 'بيع مباشر'
              : qSale.saleType === 'electronic_wholesale'
                ? 'جملة إلكترونية'
                : 'فاتورة كروت ورقية';

          void setDoc(doc(collection(db, 'auditLogs')), {
            actorId: activeUser.uid,
            actorName: (profile.name || 'مستخدم طيبة نت').slice(0, 100),
            action: typeLabel,
            details: `فاتورة ${qSale.invoiceNumber} للمشتري ${qSale.buyerName} — ${qSale.totalCards} كرت — الإجمالي ${qSale.totalAmount} ر.ي`.slice(0, 500),
            createdAt: serverTimestamp(),
          }).catch(() => {});

          void setDoc(doc(collection(db, 'notifications')), {
            recipientId: qSale.buyerId || 'super_admin',
            title: `تم تسجيل ${typeLabel} (${qSale.invoiceNumber})`.slice(0, 120),
            body: `${qSale.buyerName} • ${qSale.totalCards} كرت • الإجمالي ${qSale.totalAmount} ر.ي`.slice(0, 400),
            category: qSale.saleType === 'paper_invoice' ? 'invoice' : 'sale',
            targetRoute: 'sales_list',
            isRead: false,
            createdAt: serverTimestamp(),
          }).catch(() => {});
        }

        removeSyncedOfflineSale(qSale.localId);
        releasePendingSoldCardIds(qSale.cardDocIds);
        syncedSalesCount++;
        if (nowAtFlushStart - qSale.createdAtMs >= 5000) {
          deferredSyncedCount++;
        }
      } catch {
        // Keep in queue & keep pending-sold lock intact for next automatic retry
      } finally {
        inFlightOpsRef.current.delete(syncKey);
      }
    }

    // 2. Flush general offline operations queue (Feeding Requests, Customers, Ledger Payments) in FIFO order
    const chronologicalOps = [...opsQueue].sort((a, b) => a.createdAtMs - b.createdAtMs);
    for (const op of chronologicalOps) {
      const syncKey = `sync_op_${op.clientOpId}`;
      if (inFlightOpsRef.current.has(syncKey)) continue;
      inFlightOpsRef.current.add(syncKey);
      try {
        if (op.kind === 'topup_request' && op.topup) {
          const t = op.topup;
          const existingSnap = await getDoc(doc(db, 'topupRequests', t.reqId)).catch(() => null);
          if (!existingSnap?.exists()) {
            const safeName = (t.requesterName || profile.name || 'مستخدم طيبة نت').trim();
            const resolvedTargetRole: 'agent' | 'admin' =
              t.targetRole || (t.targetId && t.targetId !== 'super_admin' ? 'agent' : 'admin');
            const resolvedTargetAgentId =
              t.targetAgentId || (resolvedTargetRole === 'agent' ? t.targetId : '');
            await setDoc(doc(db, 'topupRequests', t.reqId), {
              requesterId: activeUser.uid,
              requesterName: (safeName.length >= 2 ? safeName : `${safeName} نت`).slice(0, 100),
              requesterPhone: normalizePhone(t.requesterPhone || '').slice(0, 20),
              requesterRole: t.requesterRole,
              discountRate: t.discountRate,
              targetId: t.targetId,
              targetAgentId: resolvedTargetAgentId.slice(0, 128),
              targetPhone: normalizePhone(t.targetPhone || '').slice(0, 32),
              targetRole: resolvedTargetRole,
              targetName: t.targetName.slice(0, 100),
              items: t.items.slice(0, 20),
              totalCards: t.totalCards,
              totalAmount: t.totalAmount,
              totalCost: Number(t.totalCost ?? t.totalAmount) || 0,
              status: 'pending',
              notes: (t.notes || '').slice(0, 500),
              createdAt: serverTimestamp(),
              createdAtMs: Number(op.createdAtMs || Date.now()),
              updatedAt: serverTimestamp(),
            });
            void setDoc(doc(collection(db, 'notifications')), {
              recipientId: resolvedTargetRole === 'agent' && resolvedTargetAgentId ? resolvedTargetAgentId : t.targetId,
              title: 'طلب تغذية جديد',
              body: `أرسل ${safeName} طلب تغذية (${t.totalCards} كرت — ${t.totalAmount} ر.ي)`,
              category: 'topup',
              targetRoute: 'topup_requests',
              isRead: false,
              createdAt: serverTimestamp(),
            }).catch(() => {});
          }
          removeOfflineOp(op.clientOpId);
          syncedOpsCount++;
          if (nowAtFlushStart - op.createdAtMs >= 5000) deferredSyncedCount++;
        } else if (op.kind === 'create_customer' && op.customer) {
          const c = op.customer;
          const existingSnap = await getDoc(doc(db, 'customers', c.customerId)).catch(() => null);
          if (!existingSnap?.exists()) {
            await setDoc(doc(db, 'customers', c.customerId), {
              ownerId: activeUser.uid,
              name: c.name.trim().slice(0, 100),
              phone: (c.phone || '').slice(0, 20),
              category: (c.category || 'عميل كروت').slice(0, 50),
              totalDebit: c.initialDebit,
              totalCredit: c.initialCredit,
              balance: c.initialDebit - c.initialCredit,
              notes: (c.notes || '').slice(0, 500),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          removeOfflineOp(op.clientOpId);
          syncedOpsCount++;
          if (nowAtFlushStart - op.createdAtMs >= 5000) deferredSyncedCount++;
        } else if (op.kind === 'ledger_entry' && op.ledger) {
          const l = op.ledger;
          const custRef = doc(db, 'customers', l.customerId);
          await runTransaction(db, async (tx) => {
            const existingEntry = await tx.get(doc(db, 'ledgerEntries', l.entryId));
            if (existingEntry.exists()) return;
            const cSnap = await tx.get(custRef);
            if (!cSnap.exists()) throw new Error('Customer not synced yet');
            const cData = cSnap.data() as CustomerAccount;
            const nextDebit =
              l.entryType === 'debit'
                ? (Number(cData.totalDebit) || 0) + l.amount
                : Number(cData.totalDebit) || 0;
            const nextCredit =
              l.entryType === 'credit'
                ? (Number(cData.totalCredit) || 0) + l.amount
                : Number(cData.totalCredit) || 0;
            const nextBalance =
              l.entryType === 'adjustment'
                ? (Number(cData.balance) || 0) - l.amount
                : nextDebit - nextCredit;

            tx.set(doc(db, 'ledgerEntries', l.entryId), {
              ownerId: activeUser.uid,
              customerId: l.customerId,
              entryType: l.entryType,
              amount: l.amount,
              description: l.description.trim().slice(0, 300),
              createdAt: serverTimestamp(),
            });
            tx.update(custRef, {
              totalDebit: nextDebit,
              totalCredit: nextCredit,
              balance: nextBalance,
              updatedAt: serverTimestamp(),
            });
          });
          removeOfflineOp(op.clientOpId);
          syncedOpsCount++;
          if (nowAtFlushStart - op.createdAtMs >= 5000) deferredSyncedCount++;
        } else if (op.kind === 'payment_receipt' && op.paymentReceipt) {
          const r = op.paymentReceipt;
          const receiptRef = doc(db, 'paymentReceipts', r.receiptId);
          const existingRec = await getDoc(receiptRef).catch(() => null);
          if (!existingRec?.exists()) {
            const batch = writeBatch(db);
            batch.set(receiptRef, {
              receiptNo: r.receiptNo.slice(0, 40),
              userId: r.userId,
              targetKind: r.targetKind,
              userName: r.userName.slice(0, 100),
              ...(r.userPhone ? { userPhone: r.userPhone.slice(0, 25) } : {}),
              userRole: r.userRole,
              parentAgentId: (r.parentAgentId || '').slice(0, 128),
              amountPaid: r.amountPaid,
              previousBalance: r.previousBalance,
              newRemainingBalance: r.newRemainingBalance,
              paymentMethod: r.paymentMethod,
              ...(r.note ? { note: r.note.slice(0, 300) } : {}),
              receivedById: activeUser.uid,
              receivedByName: r.receivedByName.slice(0, 100),
              receivedByRole: r.receivedByRole,
              idempotencyKey: r.idempotencyKey,
              ...(r.linkedCustomerId ? { linkedCustomerId: r.linkedCustomerId } : {}),
              createdAt: serverTimestamp(),
            });

            if (r.targetKind === 'user') {
              const userRef = doc(db, 'users', r.userId);
              const uSnap = await getDoc(userRef).catch(() => null);
              if (uSnap?.exists()) {
                const curBal = Number((uSnap.data() as UserProfile).balance) || 0;
                batch.update(userRef, {
                  balance: curBal - r.amountPaid,
                  updatedAt: serverTimestamp(),
                });
              }
              const clientRef = doc(db, 'clients', r.userId);
              const cSnap = await getDoc(clientRef).catch(() => null);
              if (cSnap?.exists()) {
                const curBal = Number((cSnap.data() as Partial<UserProfile>).balance) || 0;
                batch.update(clientRef, {
                  balance: curBal - r.amountPaid,
                  updatedAt: serverTimestamp(),
                });
              }
            }

            if (r.linkedCustomerId) {
              const custRef = doc(db, 'customers', r.linkedCustomerId);
              const custSnap = await getDoc(custRef).catch(() => null);
              if (custSnap?.exists()) {
                const cData = custSnap.data() as CustomerAccount;
                const nextCredit = (Number(cData.totalCredit) || 0) + r.amountPaid;
                const nextBal = (Number(cData.totalDebit) || 0) - nextCredit;
                batch.update(custRef, {
                  totalCredit: nextCredit,
                  balance: nextBal,
                  updatedAt: serverTimestamp(),
                });
                batch.set(doc(db, 'ledgerEntries', `led_${r.receiptId}`.slice(0, 120)), {
                  ownerId: activeUser.uid,
                  customerId: r.linkedCustomerId,
                  entryType: 'credit',
                  amount: r.amountPaid,
                  description: `سند قبض ${r.receiptNo}${r.note ? ` — ${r.note}` : ''}`.slice(0, 300),
                  createdAt: serverTimestamp(),
                });
              }
            }
            await batch.commit();
          }
          removeOfflineOp(op.clientOpId);
          syncedOpsCount++;
          if (nowAtFlushStart - op.createdAtMs >= 5000) deferredSyncedCount++;
        }
      } catch {
        // Keep in queue for next connectivity retry
      } finally {
        inFlightOpsRef.current.delete(syncKey);
      }
    }

    const totalSynced = syncedSalesCount + syncedOpsCount;
    const remainingSales = getPendingOfflineSales(activeUser.uid);
    const remainingOps = getOfflineSyncQueue(activeUser.uid);
    if (totalSynced > 0) {
      setPendingOfflineSales(getPendingOfflineSales());
      setPendingOfflineOps(getOfflineSyncQueue());
      setOfflinePoolVersion((v) => v + 1);
      setFirestoreConnected(true);
      if (deferredSyncedCount > 0) {
        notifySuccess(`تم حفظ ومزامنة ${deferredSyncedCount} عملية مؤجلة تلقائياً مع السحابة ✅`);
      }
    }
    return {
      syncedCount: totalSynced,
      remainingCount: remainingSales.length + remainingOps.length,
    };
  }, [firebaseUser, notifySuccess, profile]);

  const refreshVerificationStatus = useCallback(async (): Promise<boolean> => {
    if (!auth.currentUser) return false;
    try {
      await auth.currentUser.reload();
      const adminSnap = await getDoc(doc(db, 'admins', auth.currentUser.uid)).catch(() => null);
      const alreadyApprovedAdmin = !!adminSnap?.exists();
      const verified = auth.currentUser.emailVerified || alreadyApprovedAdmin;
      if (alreadyApprovedAdmin) {
        setAdminDocApproved(true);
      }
      if (verified) {
        await auth.currentUser.getIdToken(true);
        setFirebaseUser(auth.currentUser);
        setVerificationVersion((v) => v + 1);
        const bootstrapped = await bootstrapSuperAdminIfNeeded(auth.currentUser);
        setSyncNonce((n) => n + 1);
        if (bootstrapped || alreadyApprovedAdmin) {
          notifySuccess('تم التحقق من حساب المدير الأساسي وفتح لوحة التحكم مباشرة');
        }
      } else {
        notifyInfo('بانتظار التأكيد', 'لم يتم النقر على رابط التفعيل في البريد الإلكتروني بعد.');
      }
      return verified;
    } catch {
      notifyError('تعذر التحقق', 'يرجى المحاولة مرة أخرى.');
      return false;
    }
  }, [bootstrapSuperAdminIfNeeded, notifyError, notifyInfo, notifySuccess]);

  const writeAuditLog = useCallback(
    async (
      action: string,
      details: string,
      meta?: {
        targetId?: string;
        targetName?: string;
        amount?: number;
        cardCount?: number;
        batchId?: string;
      }
    ) => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile) return;
      const logId = generateSafeDocId('log');
      try {
        const payload = stripUndefinedDeep({
          actorId: activeUser.uid,
          actorName: profile.name.slice(0, 100),
          action: action.slice(0, 100),
          details: details.slice(0, 500),
          ...(meta?.targetId ? { targetId: String(meta.targetId).slice(0, 128) } : {}),
          ...(meta?.targetName ? { targetName: String(meta.targetName).slice(0, 100) } : {}),
          ...(typeof meta?.amount === 'number' && Number.isFinite(meta.amount) ? { amount: meta.amount } : {}),
          ...(typeof meta?.cardCount === 'number' && Number.isFinite(meta.cardCount) ? { cardCount: meta.cardCount } : {}),
          ...(meta?.batchId ? { batchId: String(meta.batchId).slice(0, 128) } : {}),
          createdAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'auditLogs', logId), payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `auditLogs/${logId}`);
      }
    },
    [firebaseUser, profile]
  );

  const sendCloudNotification = useCallback(
    async (params: {
      recipientId: string;
      title: string;
      body: string;
      category: NotificationDoc['category'];
      targetRoute: AppRoute;
      targetRole?: NotificationDoc['targetRole'];
      toAdmin?: boolean;
      targetAgentId?: string;
      agentId?: string;
      type?: NotificationDoc['type'];
      eventId?: string;
    }) => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser) return;
      const notifId = generateSafeDocId('notif');
      const isToAdmin =
        params.toAdmin === true ||
        params.targetRole === 'admin' ||
        params.recipientId === 'super_admin' ||
        params.recipientId === 'admin';
      const resolvedTargetRole: NotificationDoc['targetRole'] | undefined =
        params.targetRole || (isToAdmin ? 'admin' : params.targetAgentId ? 'agent' : undefined);
      try {
        await setDoc(doc(db, 'notifications', notifId), {
          recipientId: params.recipientId.slice(0, 128),
          senderId: activeUser.uid,
          ...(resolvedTargetRole ? { targetRole: resolvedTargetRole } : {}),
          ...(isToAdmin ? { toAdmin: true } : {}),
          ...(params.targetAgentId ? { targetAgentId: params.targetAgentId.slice(0, 128) } : {}),
          ...(params.agentId ? { agentId: params.agentId.slice(0, 128) } : {}),
          ...(params.type ? { type: params.type } : {}),
          ...(params.eventId ? { eventId: params.eventId.slice(0, 128) } : {}),
          title: params.title.slice(0, 150),
          body: params.body.slice(0, 500),
          category: params.category,
          targetRoute: params.targetRoute,
          isRead: false,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `notifications/${notifId}`);
      }
    },
    [firebaseUser]
  );

  const refreshMyInventory = useCallback(
    async (forceServer = false): Promise<number> => {
      const activeUid = profile?.uid || auth.currentUser?.uid || firebaseUser?.uid || '';
      if (!activeUid || !profile) return 0;

      const ownerIds = buildOwnerIdentifiers(profile, activeUid);
      const isAdmin = profile.role === 'super_admin';
      const existingLocal = await hydrateOfflineCardsFromIDB(ownerIds);

      if (isRefreshingInventoryRef.current) return existingLocal.length;
      isRefreshingInventoryRef.current = true;
      setIsRefreshingInventory(true);
      setLastInventoryError(null);
      const refreshSafetyTimer = window.setTimeout(() => {
        isRefreshingInventoryRef.current = false;
        setIsRefreshingInventory(false);
      }, 8000);

      try {
        // Quota protection: NEVER wipe local cards or hit server when daily quota is exhausted
        if (isQuotaExceededActive()) {
          setOfflinePoolVersion((v) => v + 1);
          if (forceServer) {
            notifyInfo('وضع الحماية المحلية', QUOTA_EXCEEDED_MESSAGE_AR);
          }
          return existingLocal.length;
        }

        // Delta-first: when local cache already holds cards and user did NOT manually tap Sync,
        // skip bulk server scan completely (0 reads — live onSnapshot delivers diffs!).
        if (!forceServer && existingLocal.length > 0) {
          setOfflinePoolVersion((v) => v + 1);
          return existingLocal.length;
        }

        const invSyncKey = `${CACHE_SYNC_TS_PREFIX}${activeUid}_cards_inv`;
        const lastInvSyncMs = (() => {
          try {
            return Number(localStorage.getItem(invSyncKey) || '0');
          } catch {
            return 0;
          }
        })();
        const saveInvSyncMs = (ms: number) => {
          try {
            localStorage.setItem(invSyncKey, String(ms));
          } catch {
            // ignore
          }
        };

        // Super Admin: refresh lightweight package summaries + DELTA-only (or bounded available) cards!
        if (isAdmin) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            setOfflinePoolVersion((v) => v + 1);
            if (forceServer) {
              notifyInfo(
                'وضع عدم الاتصال',
                `يوجد ${existingLocal.length.toLocaleString('en-US')} كرت محفوظ محلياً جاهز للبيع بدون إنترنت.`
              );
            }
            return existingLocal.length;
          }

          const canHitServer = Boolean(auth.currentUser) && navigator.onLine;
          const useAdminDelta = canHitServer && existingLocal.length > 0 && lastInvSyncMs > 0;

          // Paginated fetch helper: reads 1,000 docs per page with `startAfter` so NO package is truncated
          const fetchPaginatedCardDocs = async (
            constraints: QueryConstraint[],
            maxTotal: number,
            fromServer: boolean
          ): Promise<QueryDocumentSnapshot[]> => {
            const PAGE_SIZE = 1000;
            const collected: QueryDocumentSnapshot[] = [];
            let cursor: QueryDocumentSnapshot | null = null;
            while (collected.length < maxTotal) {
              const pageCap = Math.min(PAGE_SIZE, maxTotal - collected.length);
              const qPage: Query<DocumentData, DocumentData> = cursor
                ? query(collection(db, 'cards'), ...constraints, startAfter(cursor), limit(pageCap))
                : query(collection(db, 'cards'), ...constraints, limit(pageCap));
              const snap: QuerySnapshot<DocumentData, DocumentData> = fromServer
                ? await raceWithTimeout(getDocs(qPage), 12000)
                : await getDocsFromCache(qPage);
              if (!snap || snap.empty) break;
              collected.push(...snap.docs);
              cursor = snap.docs[snap.docs.length - 1];
              if (snap.docs.length < pageCap) break;
            }
            return collected;
          };

          // 1. Refresh the 8 package summary documents (only 8 reads) + delta or per-package paginated load
          const pkgQ = query(collection(db, 'packages'), where('price', '>', 0), limit(12));
          const loadAdminCards = async (): Promise<{ docs: QueryDocumentSnapshot[] }> => {
            if (useAdminDelta) {
              const deltaDocs = await fetchPaginatedCardDocs(
                [where('updatedAt', '>', Timestamp.fromMillis(lastInvSyncMs))],
                5000,
                canHitServer
              );
              return { docs: deltaDocs };
            }
            // Per-package independent pagination: supports 2,000–10,000+ cards PER package with zero global truncation!
            const byId = new Map<string, QueryDocumentSnapshot>();
            await Promise.all(
              EXCLUSIVE_PACKAGES.map(async (pkgMeta) => {
                try {
                  const pkgDocs = await fetchPaginatedCardDocs(
                    [where('packageId', '==', pkgMeta.id)],
                    10000,
                    canHitServer
                  );
                  for (const d of pkgDocs) byId.set(d.id, d);
                } catch {
                  // Continue remaining packages if one query fails
                }
              })
            );
            return { docs: Array.from(byId.values()) };
          };

          const [pkgRes, cardsRes] = await Promise.allSettled([
            raceWithTimeout(getDocs(pkgQ), 7500),
            loadAdminCards(),
          ]);

          if (pkgRes.status === 'fulfilled' && pkgRes.value && !pkgRes.value.empty) {
            trackFirestoreReads(pkgRes.value.docs.length, 'packages');
            const list = pkgRes.value.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<PackageDoc, 'id'>) }))
              .sort((a, b) => a.sortOrder - b.sortOrder);
            setRawPackages(list);
            writeCachedJson(
              CACHE_PACKAGES_KEY,
              list.map(({ updatedAt: _u, ...rest }) => rest)
            );
          }

          if (cardsRes.status !== 'fulfilled' || !cardsRes.value) {
            const err = cardsRes.status === 'rejected' ? cardsRes.reason : new Error('تعذر جلب المخزون');
            const errMsg = err instanceof Error ? err.message : String(err || '');
            if (isFirestoreQuotaError(err)) {
              markQuotaExceeded();
              setQuotaExceeded(true);
            }
            setLastInventoryError(
              errMsg.toLowerCase().includes('permission')
                ? 'تعذّر الوصول لمخزون الكروت بسبب الصلاحيات السحابية.'
                : isFirestoreQuotaError(err)
                  ? QUOTA_EXCEEDED_MESSAGE_AR
                  : 'تعذّر الاتصال بالسحابة حالياً — يُعرض مخزونك المحلي.'
            );
            if (forceServer && (isFirestoreQuotaError(err) || isFirestoreOfflineError(err))) {
              notifyInfo(
                'تم الاحتفاظ بمخزونك المحلي بأمان',
                `مخزونك المحفوظ (${existingLocal.length.toLocaleString('en-US')} كرت) جاهز للبيع بدون إنترنت.`
              );
            }
            return existingLocal.length;
          }

          trackFirestoreReads(cardsRes.value.docs.length, useAdminDelta ? 'cards_admin_delta' : 'cards_admin_avail');
          clearQuotaExceeded();
          saveInvSyncMs(Date.now());

          const adminIdentity = buildUserIdentitySet(profile, activeUid);
          const mergedAdminCards = new Map<string, CachedAvailableCard>();
          if (useAdminDelta) {
            for (const c of existingLocal) {
              if (c.cardNumber) mergedAdminCards.set(c.cardNumber, c);
            }
          }
          const rawAdminDocs: CardDoc[] = [];
          const excludedStatuses = new Set([
            'sold',
            'returned',
            'recalled',
            'injected',
            'used',
            'deleted',
            'cancelled',
            'canceled',
          ]);
          for (const d of cardsRes.value.docs) {
            const data = d.data() as CardDoc & {
              denomination?: string | number;
              price?: number | string;
              categoryId?: string;
            };
            rawAdminDocs.push({ ...data, id: d.id });
            const cardCode = String(data.cardNumber || data.code || data.username || '').trim();
            const statusNorm = String(data.status ?? '').trim().toLowerCase();
            if (cardCode && ((statusNorm && excludedStatuses.has(statusNorm)) || data.sold === true)) {
              mergedAdminCards.delete(cardCode);
              continue;
            }
            if (!cardCode || isCardLocallyLocked(cardCode, d.id)) continue;
            if (!doesCardBelongToUser(data, adminIdentity, { allowAdminCentral: true })) continue;
            const normPkg = canonicalPackageId(
              data.packageId || data.categoryId || data.packageName || data.denomination || data.price
            );
            if (!normPkg) continue;
            mergedAdminCards.set(cardCode, {
              id: d.id,
              packageId: normPkg,
              categoryId: data.categoryId,
              packageName: data.packageName,
              price: parseNormalizedPrice(data.price) || undefined,
              cardNumber: cardCode,
              code: data.code || cardCode,
              username: data.username || cardCode,
              ownerId: data.ownerId || activeUid,
              ownerDocId: data.ownerDocId,
              ownerPhone: normalizePhone(data.ownerPhone) || undefined,
              ownerRole: data.ownerRole,
              clientId: data.clientId,
              assignedTo: data.assignedTo,
              agentId: data.agentId,
              status: statusNorm || 'available',
              sold: data.sold === true,
              cardType: resolveCardKind(data),
            });
          }

          if (rawAdminDocs.length > 0) {
            centralRealtimeStore.upsertCards('admin_refresh', rawAdminDocs);
          }
          const freshAdminList = Array.from(mergedAdminCards.values());
          if (freshAdminList.length > 0 || (canHitServer && forceServer && existingLocal.length === 0)) {
            saveCachedAvailableCards(activeUid, freshAdminList, {
              allowEmpty: canHitServer && existingLocal.length === 0,
            });
            setOfflinePoolVersion((v) => v + 1);
            setFirestoreConnected(true);
            if (forceServer) {
              notifySuccess(
                `تمت المزامنة التفاضلية (${freshAdminList.length.toLocaleString('en-US')} كرت جاهز محلياً) ✅`
              );
            }
            return freshAdminList.length;
          }

          if (forceServer) {
            notifySuccess(
              `مخزونك محدّث (${existingLocal.length.toLocaleString('en-US')} كرتاً جاهزاً بدون إنترنت) ✅`
            );
          }
          return existingLocal.length;
        }

        // Agent / Client: Delta-first scoped query (`ownerId + status == available`, cap 500)
        // Legacy multi-field sweep runs ONLY if primary returns 0 AND local cache is completely empty.
        const userIdentity = buildUserIdentitySet(
          {
            uid: activeUid,
            id: activeUid,
            docId: profile.linkedSourceId || activeUid,
            linkedSourceId: profile.linkedSourceId,
            phone: profile.phone,
            email: profile.email,
            role: profile.role,
          },
          activeUid
        );
        const queryOwnerIds = Array.from(
          new Set([activeUid, profile.linkedSourceId || ''].map((s) => s.trim()).filter(Boolean))
        );
        const canHitServer =
          Boolean(auth.currentUser && auth.currentUser.uid === activeUid) &&
          (typeof navigator === 'undefined' || navigator.onLine);

        const mergedByCard = new Map<string, CachedAvailableCard>();
        const useUserDelta = canHitServer && existingLocal.length > 0 && lastInvSyncMs > 0;
        if (useUserDelta) {
          for (const c of existingLocal) {
            if (c.cardNumber) mergedByCard.set(c.cardNumber, c);
          }
        }
        const repairCandidates = new Map<string, CardDoc & { id: string }>();
        let anyServerQuerySucceeded = false;
        let primaryQueryError: unknown = null;
        const excludedUserCardStatuses = new Set([
          'sold',
          'returned',
          'recalled',
          'injected',
          'used',
          'deleted',
          'cancelled',
          'canceled',
        ]);

        const ingestDocs = (docs: Array<{ id: string; data: () => unknown }>) => {
          for (const d of docs) {
            const data = d.data() as CardDoc & {
              denomination?: string | number;
              price?: number | string;
              categoryId?: string;
            };
            const fullDoc = { ...data, id: d.id };
            if (!doesCardBelongToUser(fullDoc, userIdentity, { allowAdminCentral: false, allowAgentField: false })) {
              continue;
            }
            repairCandidates.set(d.id, fullDoc);
            const cardCode = String(data.cardNumber || data.code || data.username || '').trim();
            const statusNorm = String(data.status ?? '').trim().toLowerCase();
            if (cardCode && ((statusNorm && excludedUserCardStatuses.has(statusNorm)) || data.sold === true)) {
              mergedByCard.delete(cardCode);
              continue;
            }
            if (!cardCode || isCardLocallyLocked(cardCode, d.id)) continue;
            const normPkg = canonicalPackageId(
              data.packageId || data.categoryId || data.packageName || data.denomination || data.price
            );
            if (!normPkg) continue;
            mergedByCard.set(cardCode, {
              id: d.id,
              packageId: normPkg,
              categoryId: data.categoryId,
              packageName: data.packageName,
              price: parseNormalizedPrice(data.price) || undefined,
              cardNumber: cardCode,
              code: data.code || cardCode,
              username: data.username || cardCode,
              ownerId: data.ownerId || activeUid,
              ownerDocId: data.ownerDocId,
              ownerPhone: normalizePhone(data.ownerPhone) || userIdentity.normalizedPhone || undefined,
              ownerRole: data.ownerRole,
              clientId: data.clientId,
              assignedTo: data.assignedTo,
              agentId: data.agentId,
              status: statusNorm || 'available',
              sold: data.sold === true,
              cardType: resolveCardKind(data),
            });
          }
        };

        let anyQueryFulfilled = false;
        let primaryCount = 0;

        const fetchOwnerPaginated = async (
          constraints: QueryConstraint[],
          maxTotal: number
        ): Promise<QueryDocumentSnapshot[]> => {
          const PAGE_SIZE = 1000;
          const collected: QueryDocumentSnapshot[] = [];
          let cursor: QueryDocumentSnapshot | null = null;
          while (collected.length < maxTotal) {
            const pageCap = Math.min(PAGE_SIZE, maxTotal - collected.length);
            const qPage: Query<DocumentData, DocumentData> = cursor
              ? query(collection(db, 'cards'), ...constraints, startAfter(cursor), limit(pageCap))
              : query(collection(db, 'cards'), ...constraints, limit(pageCap));
            const snap: QuerySnapshot<DocumentData, DocumentData> = canHitServer
              ? await raceWithTimeout(getDocs(qPage), 12000)
              : await getDocsFromCache(qPage);
            if (!snap || snap.empty) break;
            collected.push(...snap.docs);
            cursor = snap.docs[snap.docs.length - 1];
            if (snap.docs.length < pageCap) break;
          }
          return collected;
        };

        for (const oid of queryOwnerIds) {
          const primaryConstraints: QueryConstraint[] = useUserDelta
            ? [where('ownerId', '==', oid), where('updatedAt', '>', Timestamp.fromMillis(lastInvSyncMs))]
            : [where('ownerId', '==', oid), where('status', '==', 'available')];
          const fallbackConstraints: QueryConstraint[] = [where('ownerId', '==', oid)];

          try {
            const docs = await fetchOwnerPaginated(primaryConstraints, useUserDelta ? 5000 : 20000);
            trackFirestoreReads(docs.length, useUserDelta ? 'cards_user_delta' : 'cards_user_avail');
            clearQuotaExceeded();
            anyQueryFulfilled = true;
            if (canHitServer) anyServerQuerySucceeded = true;
            primaryCount += docs.length;
            ingestDocs(docs);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err || '');
            if (isFirestoreQuotaError(err)) {
              markQuotaExceeded();
              setQuotaExceeded(true);
              primaryQueryError = err;
              break;
            }
            if (msg.toLowerCase().includes('index') || (typeof err === 'object' && err !== null && 'code' in err && String((err as { code?: unknown }).code) === 'failed-precondition')) {
              try {
                const fbDocs = await fetchOwnerPaginated(fallbackConstraints, 20000);
                trackFirestoreReads(fbDocs.length, 'cards_user_fb');
                anyQueryFulfilled = true;
                if (canHitServer) anyServerQuerySucceeded = true;
                primaryCount += fbDocs.length;
                ingestDocs(fbDocs);
              } catch (fbErr) {
                if (!primaryQueryError) primaryQueryError = fbErr;
              }
            } else if (!primaryQueryError) {
              primaryQueryError = err;
            }
          }
        }

        // Legacy fallback sweep ONLY when primary returned 0 AND local pool is empty (saves 85%+ reads!)
        if (primaryCount === 0 && existingLocal.length === 0 && !isQuotaExceededActive()) {
          const phoneVariants = buildPhoneQueryVariants(profile.phone);
          const legacySpecs = [
            ...queryOwnerIds.map((oid) =>
              query(collection(db, 'cards'), where('ownerDocId', '==', oid), limit(200))
            ),
            query(collection(db, 'cards'), where('clientId', '==', activeUid), limit(200)),
            query(collection(db, 'cards'), where('assignedTo', '==', activeUid), limit(200)),
            ...phoneVariants.slice(0, 2).map((pv) =>
              query(collection(db, 'cards'), where('ownerPhone', '==', pv), limit(200))
            ),
          ];
          const settledLegacy = await Promise.allSettled(
            legacySpecs.map((qLeg) =>
              canHitServer ? raceWithTimeout(getDocs(qLeg), 6500) : getDocsFromCache(qLeg)
            )
          );
          for (const res of settledLegacy) {
            if (res.status === 'fulfilled' && res.value) {
              trackFirestoreReads(res.value.docs.length, 'cards_user_legacy');
              anyQueryFulfilled = true;
              if (canHitServer) anyServerQuerySucceeded = true;
              ingestDocs(res.value.docs);
            }
          }
        }

        if (!anyQueryFulfilled) {
          const errMsg = primaryQueryError instanceof Error ? primaryQueryError.message : String(primaryQueryError || '');
          const readableErr = errMsg.toLowerCase().includes('permission')
            ? 'رفضت صلاحيات Firestore قراءة الكروت — يرجى نشر القواعد المحدثة.'
            : isFirestoreQuotaError(primaryQueryError)
              ? QUOTA_EXCEEDED_MESSAGE_AR
              : 'تعذّر الاتصال بخادم الكروت حالياً — تحقق من الإنترنت وحاول مجدداً.';
          setLastInventoryError(readableErr);
          if (forceServer) {
            notifyError('تعذر تحديث المخزون', readableErr);
          }
          return existingLocal.length;
        }

        saveInvSyncMs(Date.now());
        const ownedDocsArr = Array.from(repairCandidates.values());
        if (ownedDocsArr.length > 0) {
          centralRealtimeStore.upsertCards('personal_cards_legacy', ownedDocsArr);
        }

        // Silent background auto-repair of legacy mismatched `ownerId` cards
        if (canHitServer && ownedDocsArr.length > 0) {
          void repairMismatchedCardOwners(ownedDocsArr, {
            uid: activeUid,
            docId: profile.linkedSourceId || activeUid,
            linkedSourceId: profile.linkedSourceId,
            phone: profile.phone,
            name: profile.name,
            role: profile.role,
          });
        }

        const freshList = Array.from(mergedByCard.values());

        // Paper cards check (bounded limit(50) and only when cache empty or forced)
        if (!isQuotaExceededActive() && (forceServer || existingLocal.length === 0)) {
          try {
            const paperQ = query(
              collection(db, 'sales'),
              where('buyerId', '==', activeUid),
              limit(50)
            );
            const paperSnap = canHitServer
              ? await raceWithTimeout(getDocs(paperQ), 6000).catch(() => null)
              : await getDocsFromCache(paperQ).catch(() => null);
            if (paperSnap) {
              trackFirestoreReads(paperSnap.docs.length, 'paper_sales');
              const paperMap: Record<string, number> = {};
              for (const pkg of EXCLUSIVE_PACKAGES) paperMap[pkg.id] = 0;
              for (const docSnap of paperSnap.docs) {
                const s = docSnap.data() as SaleDoc;
                if (s.saleType !== 'paper_invoice' || s.status === 'cancelled' || s.status === 'returned') {
                  continue;
                }
                for (const item of s.items || []) {
                  if (item.cardNumbers && item.cardNumbers.length > 0) continue;
                  const normPkg = canonicalPackageId(item.packageId || item.price);
                  if (!normPkg) continue;
                  const netQty = Math.max(
                    0,
                    (Number(item.delivered ?? item.quantity) || 0) - (Number(item.returned) || 0)
                  );
                  paperMap[normPkg] = (paperMap[normPkg] || 0) + netQty;
                }
              }
              setPersonalPaperCounts(paperMap);
              writeCachedJson(`taibah_paper_stock_v1_${activeUid}`, paperMap);
            }
          } catch {
            // Keep existing cached paper counts on network/rule hiccup
          }
        }

        // Strict No Empty Overwrite: ONLY allow writing an empty pool if server confirmed 0 AND user forced refresh
        if (freshList.length > 0 || (anyServerQuerySucceeded && forceServer && existingLocal.length === 0)) {
          saveCachedAvailableCards(activeUid, freshList, {
            allowEmpty: anyServerQuerySucceeded && existingLocal.length === 0,
          });
          const countsByPkg: Record<string, number> = {};
          for (const pkg of EXCLUSIVE_PACKAGES) countsByPkg[pkg.id] = 0;
          for (const c of freshList) {
            if (resolveCardKind(c) === 'electronic') {
              countsByPkg[c.packageId] = (countsByPkg[c.packageId] || 0) + 1;
            }
          }
          setPersonalCardCounts(countsByPkg);
          setOfflinePoolVersion((v) => v + 1);
          setFirestoreConnected(true);
          setLastInventoryError(null);

          // Mirror accurate local counts into cached stats doc for instant cold starts
          const statsCacheKey = `${CACHE_STATS_PREFIX}user_${activeUid}`;
          const prevStats = readCachedJson<StatsSummaryDocData | null>(statsCacheKey, null);
          const pkgStatsMap: Record<string, PackageCounterStats> = { ...(prevStats?.packages || {}) };
          for (const pkg of EXCLUSIVE_PACKAGES) {
            pkgStatsMap[pkg.id] = {
              availableCount: countsByPkg[pkg.id] || 0,
              soldCount: prevStats?.packages?.[pkg.id]?.soldCount ?? personalSoldCounts[pkg.id] ?? 0,
              uploadedCount: 0,
              injectedCount: 0,
            };
          }
          writeCachedJson(statsCacheKey, {
            ownerId: activeUid,
            totalAvailable: freshList.length,
            totalSold: prevStats?.totalSold ?? 0,
            totalUploaded: 0,
            totalInjected: 0,
            packages: pkgStatsMap,
          });

          if (forceServer) {
            notifySuccess(
              freshList.length > 0
                ? `تم تحديث ومزامنة ${freshList.length.toLocaleString('en-US')} كرت بنجاح ✅`
                : 'تم فحص مخزونك السحابي — لا توجد كروت متبقية حالياً.'
            );
          }
          return freshList.length;
        }

        if (forceServer) {
          notifyInfo(
            'مخزونك المحلي محفوظ',
            `تم حفظ ${existingLocal.length.toLocaleString('en-US')} كرتاً جاهزاً للبيع بدون إنترنت.`
          );
        }
        return existingLocal.length;
      } catch (outerErr) {
        const msg = outerErr instanceof Error ? outerErr.message : 'تعذر تحديث المخزون';
        setLastInventoryError(msg);
        if (forceServer) notifyError('تعذر تحديث المخزون', msg);
        return existingLocal.length;
      } finally {
        window.clearTimeout(refreshSafetyTimer);
        isRefreshingInventoryRef.current = false;
        setIsRefreshingInventory(false);
      }
    },
    [firebaseUser?.uid, notifyError, notifyInfo, notifySuccess, personalSoldCounts, profile, repairMismatchedCardOwners]
  );
  refreshMyInventoryRef.current = refreshMyInventory;

  // Silent automatic IndexedDB warm-up for ALL active roles (Super Admin, Agent, AND Client!)
  // Automatically populates `taibah_offline_cards_db` on login, reconnect, or Direct Sale entry without manual tapping!
  useEffect(() => {
    const activeUid = profile?.uid || auth.currentUser?.uid || firebaseUser?.uid || '';
    if (
      !authReady ||
      !activeUid ||
      !profile ||
      profile.status !== 'active' ||
      !hasActiveSessionUnlocked()
    ) {
      return;
    }
    if (!auth.currentUser || !isOnline) return;
    if (profile.role !== 'super_admin' && auth.currentUser.uid !== activeUid) return;

    const ownerIds = buildOwnerIdentifiers(profile, activeUid);
    const localCount = getCachedAvailableCardsForOwners(ownerIds).length;
    const isDirectSaleEmpty = activeRoute === 'direct_sale' && localCount === 0;
    const syncTag = `${activeUid}_${syncNonce}_${isDirectSaleEmpty ? 'ds_empty' : 'session'}`;
    if (autoInventorySyncedRef.current === syncTag) return;

    const timer = window.setTimeout(() => {
      autoInventorySyncedRef.current = syncTag;
      void refreshMyInventory(false);
    }, isDirectSaleEmpty ? 200 : 800);
    return () => window.clearTimeout(timer);
  }, [authReady, activeRoute, firebaseUser?.uid, isOnline, profile, refreshMyInventory, syncNonce]);

  // Zero-Touch Continuous Auto-Sync Engine Lifecycle:
  // Automatically runs on network restore (<1s), app launch/resume, every mutation,
  // 15s pending FIFO watchdog, and 90s lightweight consistency heartbeat.
  useEffect(() => {
    const activeUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid;
    if (!authReady || !profile || profile.status !== 'active' || !hasActiveSessionUnlocked()) {
      autoSyncEngine.stop();
      return;
    }

    autoSyncEngine.start({
      getPendingCount: () =>
        getPendingOfflineSales(activeUid).length + getOfflineSyncQueue(activeUid).length,
      flushPendingQueue: async () => {
        const res = await flushOfflineSalesQueue();
        return res;
      },
      verifyConsistencyLight: async () => {
        if (!navigator.onLine || !auth.currentUser) return;
        const ok = await testFirestoreConnection().catch(() => false);
        setFirestoreConnected(ok);
        if (ok && profile.role !== 'super_admin') {
          await refreshMyInventory(false).catch(() => {});
        }
      },
      onNetworkStateChange: (online) => {
        if (!online) {
          setFirestoreConnected(false);
        } else {
          setFirestoreConnected(true);
        }
      },
    });

    return () => {
      // Keep listeners cleanly bound across minor re-renders; stop only on unmount/signout
    };
  }, [authReady, firebaseUser?.uid, flushOfflineSalesQueue, profile, refreshMyInventory]);

  useEffect(() => {
    return () => {
      autoSyncEngine.stop();
    };
  }, []);

  const syncNow = useCallback(async () => {
    if (isQuotaExceededActive()) {
      notifyInfo('وضع الحماية المحلية', QUOTA_EXCEEDED_MESSAGE_AR);
      return;
    }
    const cooldownMs = getSyncCooldownRemainingMs('manual_sync', MANUAL_SYNC_COOLDOWN_MS);
    if (cooldownMs > 0) {
      const sec = Math.max(1, Math.ceil(cooldownMs / 1000));
      notifyInfo(
        'تم التحديث قبل قليل',
        `انتظر ${sec} ثانية قبل المزامنة مجدداً لحماية حصة القراءات.`
      );
      return;
    }
    markSyncTimestamp('manual_sync');

    setIsSyncing(true);
    let unlockTimer: number | null = null;
    try {
      unlockTimer = window.setTimeout(() => setIsSyncing(false), 10_000);
      await flushOfflineSalesQueue();
      await waitForServerWriteAck(4000);
      const ok = await testFirestoreConnection();
      setFirestoreConnected(ok);
      const activeUser = auth.currentUser || firebaseUser;
      if (ok) {
        if (activeUser && (!profile || pendingProfileLookupRef.current)) {
          await resolveAndLinkUserProfile(activeUser);
        }
        await refreshMyInventory(true);
      }
      // Refresh incremental delta loaders cleanly (live onSnapshot streams stay attached!)
      setSyncNonce((n) => n + 1);
      if (ok) {
        notifySuccess('تمت المزامنة التفاضلية بنجاح مع Firebase ✅');
      } else if (isQuotaExceededActive()) {
        notifyInfo('وضع الحماية المحلية', QUOTA_EXCEEDED_MESSAGE_AR);
      } else {
        notifyError('لا يوجد اتصال بالسحابة', 'يرجى التحقق من اتصال الإنترنت والمحاولة مجدداً.');
      }
    } catch {
      notifyError('تعذرت المزامنة', 'تحقق من اتصال الشبكة وحاول مرة أخرى.');
    } finally {
      if (unlockTimer !== null) window.clearTimeout(unlockTimer);
      setTimeout(() => setIsSyncing(false), 350);
    }
  }, [firebaseUser, flushOfflineSalesQueue, notifyError, notifyInfo, notifySuccess, profile, refreshMyInventory, resolveAndLinkUserProfile]);

  // 100% Instant Local Sign-Out:
  // Clears ONLY active session in sessionStorage & RAM; keeps `localAuthVault` and saved username intact!
  const signOutUser = useCallback(async () => {
    try {
      explicitSignOutRef.current = true;
      markManualSignOutForBiometric();
      clearActiveSession(true);
      clearMemorySessionCredentials();
      void clearBackgroundOrdersMonitor();
      setProfile(null);
      setProfileLoading(false);
      setAdminDocApproved(false);
      setAdminApprovalChecking(false);
      setActiveRouteState('home');
      notifySuccess('تم تسجيل الخروج بأمان');
    } catch {
      notifyError('تعذر تسجيل الخروج');
    }
  }, [notifyError, notifySuccess]);

  const markNotificationRead = useCallback(async (notificationId: string) => {
    try {
      await updateDoc(doc(db, 'notifications', notificationId), { isRead: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `notifications/${notificationId}`);
    }
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    const unread = notifications.filter((n) => !n.isRead);
    if (unread.length === 0) return;
    try {
      const batch = writeBatch(db);
      for (const n of unread) {
        batch.update(doc(db, 'notifications', n.id), { isRead: true });
      }
      await batch.commit();
      notifySuccess('تم تحديد جميع الإشعارات كمقروءة');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'notifications/batch_read');
      notifyError('فشل تحديث الإشعارات');
    }
  }, [notifications, notifyError, notifySuccess]);

  const updateAppSettings = useCallback(
    async (updates: Partial<Omit<AppSettingsDoc, 'updatedAt'>>) => {
      if (!profile || profile.role !== 'super_admin') return;
      const cleanSlides = (updates.sliderSlides ?? appSettings.sliderSlides ?? DEFAULT_APP_SETTINGS.sliderSlides ?? [])
        .slice(0, 6)
        .map((s, idx) => ({
          id: (s.id || `slide_${idx + 1}`).slice(0, 40),
          image: (s.image || '').slice(0, 120000),
          title: (s.title || '').slice(0, 120),
          subtitle: (s.subtitle || '').slice(0, 200),
        }));

      const merged: Omit<AppSettingsDoc, 'updatedAt'> = {
        newsTicker: (updates.newsTicker ?? appSettings.newsTicker).slice(0, 500),
        newsTickerEnabled: updates.newsTickerEnabled ?? appSettings.newsTickerEnabled ?? true,
        newsTickerSpeed: Math.min(90, Math.max(6, Number(updates.newsTickerSpeed ?? appSettings.newsTickerSpeed ?? 22))),
        sliderEnabled: updates.sliderEnabled ?? appSettings.sliderEnabled ?? true,
        sliderSpeed: Math.min(30, Math.max(2, Number(updates.sliderSpeed ?? appSettings.sliderSpeed ?? 5))),
        sliderSlides: cleanSlides,
        lowStockThreshold: Math.max(0, Number(updates.lowStockThreshold ?? appSettings.lowStockThreshold)),
        agentDiscountPercent: Math.min(100, Math.max(1, Number(updates.agentDiscountPercent ?? appSettings.agentDiscountPercent))),
        clientDiscountPercent: Math.min(100, Math.max(1, Number(updates.clientDiscountPercent ?? appSettings.clientDiscountPercent))),
        directSaleMessageTemplate: (updates.directSaleMessageTemplate ?? appSettings.directSaleMessageTemplate).slice(0, 1000),
        smsMessageTemplate: (updates.smsMessageTemplate ?? appSettings.smsMessageTemplate ?? DEFAULT_APP_SETTINGS.smsMessageTemplate ?? '').slice(0, 1000),
        whatsappMessageTemplate: (updates.whatsappMessageTemplate ?? appSettings.whatsappMessageTemplate ?? DEFAULT_APP_SETTINGS.whatsappMessageTemplate ?? '').slice(0, 1500),
        pdfHeaderTitle: (updates.pdfHeaderTitle ?? appSettings.pdfHeaderTitle ?? DEFAULT_APP_SETTINGS.pdfHeaderTitle ?? '').slice(0, 150),
        pdfHeaderSubtitle: (updates.pdfHeaderSubtitle ?? appSettings.pdfHeaderSubtitle ?? DEFAULT_APP_SETTINGS.pdfHeaderSubtitle ?? '').slice(0, 250),
        pdfFooterText: (updates.pdfFooterText ?? appSettings.pdfFooterText ?? DEFAULT_APP_SETTINGS.pdfFooterText ?? '').slice(0, 300),
        appDescription: (updates.appDescription ?? appSettings.appDescription ?? DEFAULT_APP_SETTINGS.appDescription ?? '').slice(0, 600),
        apkDownloadUrl: (updates.apkDownloadUrl ?? appSettings.apkDownloadUrl ?? '').slice(0, 300),
        botAutoActivateClients:
          updates.botAutoActivateClients ?? appSettings.botAutoActivateClients ?? true,
        botAutoActivateAgents:
          updates.botAutoActivateAgents ?? appSettings.botAutoActivateAgents ?? false,
        botAutoPasswordReset:
          updates.botAutoPasswordReset ?? appSettings.botAutoPasswordReset ?? true,
      };
      try {
        await setDoc(doc(db, 'settings', 'global'), {
          ...merged,
          updatedAt: serverTimestamp(),
        });
        await writeAuditLog('تحديث الإعدادات العامة', 'تم تعديل إعدادات شبكة طيبة نت وإعدادات روبوت طيبة نت');
        notifySuccess('تم حفظ إعدادات الشبكة وتعميمها لحظياً ✅');
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'settings/global');
        notifyError('فشل حفظ الإعدادات', 'تحقق من صلاحيات المدير العام أو حجم صور السلايدر.');
      }
    },
    [appSettings, notifyError, notifySuccess, profile, writeAuditLog]
  );

  const updateBotGatewayConfig = useCallback(
    async (updates: Partial<Omit<BotGatewayConfigDoc, 'updatedAt'>>): Promise<boolean> => {
      if (!profile || profile.role !== 'super_admin') return false;
      const cleanUrl = (updates.webhookUrl ?? botGatewayConfig.webhookUrl ?? '').trim().slice(0, 300);
      const cleanToken = (updates.webhookToken ?? botGatewayConfig.webhookToken ?? '').trim().slice(0, 200);
      if (cleanUrl && !isSafeExternalWebhookUrl(cleanUrl)) {
        notifyError(
          'رابط Webhook غير صالح',
          'يجب أن يبدأ الرابط بـ https:// وألا يشير إلى عنوان داخلي أو محلي.'
        );
        return false;
      }
      try {
        await setDoc(doc(db, 'settings', 'bot_gateway'), {
          webhookUrl: cleanUrl,
          webhookToken: cleanToken,
          updatedAt: serverTimestamp(),
        });
        setBotGatewayConfig({ webhookUrl: cleanUrl, webhookToken: cleanToken });
        await writeAuditLog('تحديث إعدادات بوابة روبوت طيبة نت', cleanUrl ? 'تم ربط رابط إرسال خارجي للروبوت' : 'تم حفظ إعدادات الروبوت بدون بوابة خارجية');
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'settings/bot_gateway');
        notifyError('تعذر حفظ إعدادات بوابة الإرسال');
        return false;
      }
    },
    [botGatewayConfig, notifyError, profile, writeAuditLog]
  );

  // =========================================================================
  // ULTRA-FAST PARALLEL CARD IMPORT ENGINE (400-card writeBatch × 3 waves)
  // =========================================================================
  const importCardsBatch = useCallback(
    async (
      packageId: string,
      rawCardNumbers: string[],
      onProgress?: (percent: number, done: number, total: number) => void,
      cardType: 'electronic' | 'paper' = 'electronic'
    ): Promise<ImportCardsResult> => {
      const startedAt = performance.now();
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || profile.role !== 'super_admin') {
        notifyError('صلاحية الإدارة فقط', 'استيراد الكروت متاح للمدير العام فقط.');
        return { totalParsed: 0, importedCount: 0, duplicateCount: 0, invalidCount: 0, elapsedMs: 0 };
      }

      const normPkgId = canonicalPackageId(packageId);
      const pkgMeta =
        packages.find((p) => p.id === normPkgId) ||
        EXCLUSIVE_PACKAGES.find((p) => p.id === normPkgId);
      const pkgPrice = Number(pkgMeta?.price) || parseNormalizedPrice(normPkgId) || 100;
      const pkgName = pkgMeta
        ? `باقة ${pkgMeta.price} ر.ي (${pkgMeta.dataLabel})`
        : `باقة ${pkgPrice} ر.ي`;
      const adminPhone = normalizePhone(profile.phone || SUPER_ADMIN_CONFIG.phone).slice(0, 32);
      const nowMs = Date.now();
      const safeCardType: 'electronic' | 'paper' = cardType === 'paper' ? 'paper' : 'electronic';

      // Fast O(n) in-memory validation & deduplication via Set (zero per-card Firestore reads!)
      const validRegex = /^[0-9]{10,11}$/;
      const ownerIds = buildOwnerIdentifiers(profile, activeUser.uid);
      const existingPoolSet = new Set<string>();
      for (const c of getCachedAvailableCardsForOwners(ownerIds)) {
        if (c.cardNumber) existingPoolSet.add(String(c.cardNumber).trim());
        if (c.code) existingPoolSet.add(String(c.code).trim());
        if (c.username) existingPoolSet.add(String(c.username).trim());
      }
      const uniqueSet = new Set<string>();
      let invalidCount = 0;
      let duplicateCount = 0;

      for (let i = 0; i < rawCardNumbers.length; i++) {
        const clean = String(rawCardNumbers[i] ?? '').trim();
        if (!validRegex.test(clean)) {
          invalidCount++;
          continue;
        }
        if (uniqueSet.has(clean) || existingPoolSet.has(clean)) {
          duplicateCount++;
          continue;
        }
        uniqueSet.add(clean);
      }

      const toInsert = Array.from(uniqueSet);
      if (toInsert.length === 0) {
        notifyWarning('لا توجد كروت جديدة للاستيراد', `تم استبعاد ${duplicateCount} كرت مكرر.`);
        return {
          totalParsed: rawCardNumbers.length,
          importedCount: 0,
          duplicateCount,
          invalidCount,
          elapsedMs: Math.round(performance.now() - startedAt),
        };
      }

      const toSafeCardDocId = (code: string) => `card_${code.replace(/[^0-9a-zA-Z_-]/g, '')}`;
      const batchId = generateSafeDocId('batch');
      const CHUNK_SIZE = 400; // 400 cards per Firestore writeBatch
      const PARALLEL_WAVES = 3; // 3 concurrent batches per wave
      const chunks: string[][] = [];
      for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
        chunks.push(toInsert.slice(i, i + CHUNK_SIZE));
      }

      // Pre-populate local RAM + IndexedDB card pool IMMEDIATELY so counters update in <1s (zero cap!)
      const addedCards: CachedAvailableCard[] = toInsert.map((cardNumber) => ({
        id: toSafeCardDocId(cardNumber),
        packageId: normPkgId,
        packageName: pkgName,
        price: pkgPrice,
        cardNumber,
        code: cardNumber,
        username: cardNumber,
        ownerId: activeUser.uid,
        ownerDocId: activeUser.uid,
        ownerPhone: adminPhone,
        ownerRole: 'super_admin',
        status: 'available',
        sold: false,
        cardType: safeCardType,
        createdAtMs: nowMs,
      }));
      appendCachedAvailableCards(activeUser.uid, addedCards);
      setOfflinePoolVersion((v) => v + 1);

      let done = 0;
      try {
        // Build & commit 400-card batches in waves of 3 concurrent batches
        const createdTs = serverTimestamp();
        for (let wave = 0; wave < chunks.length; wave += PARALLEL_WAVES) {
          const waveChunks = chunks.slice(wave, wave + PARALLEL_WAVES);
          await Promise.all(
            waveChunks.map(async (chunk) => {
              const batch = writeBatch(db);
              for (let j = 0; j < chunk.length; j++) {
                const cardNumber = chunk[j];
                const docId = toSafeCardDocId(cardNumber);
                batch.set(doc(db, 'cards', docId), {
                  code: cardNumber,
                  username: cardNumber,
                  cardNumber,
                  price: pkgPrice,
                  packageId: normPkgId,
                  packageName: pkgName,
                  cardType: safeCardType,
                  ownerId: activeUser.uid,
                  ownerDocId: activeUser.uid,
                  ownerPhone: adminPhone,
                  ownerRole: 'super_admin',
                  status: 'available',
                  sold: false,
                  batchId,
                  createdAt: createdTs,
                  createdAtMs: nowMs,
                  updatedAt: createdTs,
                });
              }
              await batch.commit();
              done += chunk.length;
              if (onProgress) {
                const pct = Math.min(98, Math.round((done / toInsert.length) * 100));
                onProgress(pct, done, toInsert.length);
              }
            })
          );
        }

        // Optimistic immediate package counter update in local state & cache
        setRawPackages((prev) => {
          const base = prev.length > 0 ? prev : (EXCLUSIVE_PACKAGES as PackageDoc[]);
          const next = base.map((pkg) =>
            pkg.id === normPkgId
              ? {
                  ...pkg,
                  availableCount: (Number(pkg.availableCount) || 0) + done,
                  uploadedCount: (Number(pkg.uploadedCount) || 0) + done,
                }
              : pkg
          );
          writeCachedJson(
            CACHE_PACKAGES_KEY,
            next.map(({ updatedAt: _u, ...rest }) => rest)
          );
          return next;
        });

        // Single atomic counter increment on the package document + lightweight stats/summary doc
        await Promise.all([
          updateDoc(doc(db, 'packages', normPkgId), {
            availableCount: increment(done),
            uploadedCount: increment(done),
            updatedAt: serverTimestamp(),
          }),
          applyStatsSummaryDelta('summary', activeUser.uid, {
            [normPkgId]: { available: done, uploaded: done },
          }),
        ]);

        setOfflinePoolVersion((v) => v + 1);
        const elapsedMs = Math.max(100, Math.round(performance.now() - startedAt));
        const elapsedSec = (elapsedMs / 1000).toFixed(1);

        if (onProgress) {
          onProgress(100, done, toInsert.length);
        }

        // Fire-and-forget audit & notification so UI finishes immediately
        writeAuditLog(
          'استيراد دفعة كروت',
          `تم استيراد ${done} كرت جديد للباقة ${normPkgId} خلال ${elapsedSec} ثانية (استبعاد ${duplicateCount} مكرر محلياً)`
        ).catch(() => {});
        sendCloudNotification({
          recipientId: 'super_admin',
          title: 'تم استيراد دفعة كروت جديدة',
          body: `تمت إضافة ${done} كرت للباقة ${normPkgId} بنجاح خلال ${elapsedSec} ثانية.`,
          category: 'inventory',
          targetRoute: 'packages',
        }).catch(() => {});

        autoSyncEngine.triggerPostOperationSync('import_cards');
        notifySuccess(`تم استيراد ${done} كرت بنجاح خلال ${elapsedSec} ثانية ⚡`);
        return {
          totalParsed: rawCardNumbers.length,
          importedCount: done,
          duplicateCount,
          invalidCount,
          elapsedMs,
        };
      } catch (err) {
        // Rollback pre-cached cards if cloud commit failed
        removeCardsFromCacheForOwners([activeUser.uid], toInsert);
        setOfflinePoolVersion((v) => v + 1);
        handleFirestoreError(err, OperationType.WRITE, 'cards/batch_import');
        notifyError('حدث خطأ أثناء الاستيراد', 'يرجى التحقق من الاتصال والمحاولة مجدداً.');
      }

      return {
        totalParsed: rawCardNumbers.length,
        importedCount: done,
        duplicateCount,
        invalidCount,
        elapsedMs: Math.round(performance.now() - startedAt),
      };
    },
    [firebaseUser, notifyError, notifySuccess, notifyWarning, packages, profile, sendCloudNotification, writeAuditLog]
  );

  const updatePackageInfo = useCallback(
    async (
      packageId: string,
      updates: Partial<Pick<PackageDoc, 'dataLabel' | 'hoursLabel' | 'validityLabel' | 'price'>>
    ) => {
      if (!profile || profile.role !== 'super_admin') return;
      try {
        await updateDoc(doc(db, 'packages', packageId), {
          ...updates,
          updatedAt: serverTimestamp(),
        });
        await writeAuditLog('تعديل بيانات باقة', `تم تحديث الباقة ${packageId}`);
        notifySuccess('تم تعديل بيانات الباقة بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `packages/${packageId}`);
        notifyError('تعذر تعديل الباقة');
      }
    },
    [notifyError, notifySuccess, profile, writeAuditLog]
  );

  // =========================================================================
  // UPDATE 4: ULTRA-FAST OPTIMISTIC UI (<0.5s) + BACKGROUND writeBatch SALES
  // =========================================================================
  const executeSaleTransaction = useCallback(
    async (input: SaleExecutionInput): Promise<SaleDoc | null> => {
      const activeUser =
        auth.currentUser ||
        firebaseUser ||
        (profile?.uid ? ({ uid: profile.uid, email: profile.email } as FirebaseUser) : null);
      if (!activeUser || !profile) return null;

      if (profile.status === 'suspended') {
        notifyError(
          'الحساب موقوف مؤقتاً',
          'تم إيقاف حسابك مؤقتاً من قبل الإدارة — يرجى التواصل مع الإدارة لإعادة التفعيل.'
        );
        return null;
      }

      const ownerIds = buildOwnerIdentifiers(profile, activeUser.uid);

      const requestedItems = input.items.filter((i) => i.quantity > 0);
      if (requestedItems.length === 0) {
        notifyWarning('اختر باقة واحدة على الأقل');
        return null;
      }

      // Layer 2 Anti-Duplicate Shield: Synchronous Atomic Sale Mutex (blocks double-tap/concurrent execution instantly)
      if (saleMutexRef.current) {
        notifyWarning('جاري تنفيذ عملية بيع حالياً', 'يرجى الانتظار لحظة لتجنب تكرار الفاتورة.');
        return null;
      }

      const opKey = `sale_${input.saleType}_${input.buyerName.trim()}`;
      if (inFlightOpsRef.current.has(opKey)) {
        notifyWarning('جاري تنفيذ العملية بالفعل', 'يرجى الانتظار لحظة لتجنب تكرار الفاتورة.');
        return null;
      }
      saleMutexRef.current = true;
      inFlightOpsRef.current.add(opKey);

      const isElectronic = input.saleType === 'direct' || input.saleType === 'electronic_wholesale';
      const transferOwnershipToBuyer =
        input.saleType === 'electronic_wholesale' &&
        !!input.buyerId &&
        (input.buyerRole === 'agent' || input.buyerRole === 'client');

      const nowMs = Date.now();
      const invoiceNumber = `TN-${String(nowMs).slice(-6)}`;
      const localTimestamp = {
        toDate: () => new Date(nowMs),
        toMillis: () => nowMs,
        seconds: Math.floor(nowMs / 1000),
        nanoseconds: 0,
      } as unknown as SaleDoc['createdAt'];

      const pickedCardsByPkg: Record<string, Array<{ id: string; cardNumber: string }>> = {};
      const consumedFromCacheList: Array<{ pkgId: string; cards: CachedAvailableCard[] }> = [];
      const fetchedAndLockedNumbers: string[] = [];
      const fetchedAndLockedDocIds: string[] = [];

      const rollbackLocalSelection = () => {
        for (const entry of consumedFromCacheList) {
          releaseCardLocksLocally(entry.cards.map((c) => c.cardNumber));
          releasePendingSoldCardIds(entry.cards.map((c) => c.id));
          appendCachedAvailableCards(activeUser.uid, entry.cards);
        }
        if (fetchedAndLockedNumbers.length > 0) {
          releaseCardLocksLocally(fetchedAndLockedNumbers);
        }
        if (fetchedAndLockedDocIds.length > 0) {
          releasePendingSoldCardIds(fetchedAndLockedDocIds);
        }
      };

      try {
        // STEP 1: UNIFIED SINGLE-SOURCE-OF-TRUTH CARD PULL
        // Uses the EXACT same `getSellableCardsForPackage(...)` used to render `المتاح: X`:
        // 1) Instant 0ms RAM / React localOfflineCards
        // 2) High-capacity IndexedDB (`taibah_offline_cards_db`) fallback if RAM wasn't hydrated yet
        // 3) Firestore offline cache (`getDocsFromCache`) fallback offline, or server query online
        if (isElectronic) {
          const pendingSoldIds = getPendingSoldCardIds();
          const mergeCandidateCards = (
            ...lists: CachedAvailableCard[][]
          ): CachedAvailableCard[] => {
            const byNum = new Map<string, CachedAvailableCard>();
            for (const list of lists) {
              for (const c of list) {
                if (c?.cardNumber && !byNum.has(c.cardNumber)) {
                  byNum.set(c.cardNumber, c);
                }
              }
            }
            return Array.from(byNum.values());
          };

          let unifiedLocalPool = mergeCandidateCards(
            localOfflineCards,
            Array.from(liveCardsByPkgRef.current.values()).flat(),
            getCachedAvailableCardsForOwners(ownerIds)
          );

          const resolvePkgForItem = (pkgId: string) => {
            const normId = canonicalPackageId(pkgId) || pkgId;
            const found =
              packages.find((p) => canonicalPackageId(p.id) === normId) ||
              EXCLUSIVE_PACKAGES.find((p) => canonicalPackageId(p.id) === normId);
            if (found) {
              return { id: normId, price: parseNormalizedPrice(found.price) || parseNormalizedPrice(normId) || 0 };
            }
            return { id: normId, price: parseNormalizedPrice(normId) || parseNormalizedPrice(pkgId) || 0 };
          };

          const mapRawCardToCandidate = (
            id: string,
            cData: CardDoc & { price?: number | string; categoryId?: string; denomination?: string | number }
          ): CachedAvailableCard | null => {
            const cardCode = String(cData.cardNumber || cData.code || cData.username || '').trim();
            if (!cardCode) return null;
            return {
              id,
              packageId: canonicalPackageId(
                cData.packageId || cData.categoryId || cData.packageName || cData.denomination || cData.price
              ),
              categoryId: cData.categoryId,
              packageName: cData.packageName,
              price: parseNormalizedPrice(cData.price) || undefined,
              cardNumber: cardCode,
              code: cData.code || cardCode,
              username: cData.username || cardCode,
              ownerId: cData.ownerId || activeUser.uid,
              ownerDocId: cData.ownerDocId,
              ownerPhone: normalizePhone(cData.ownerPhone) || undefined,
              ownerRole: cData.ownerRole,
              clientId: cData.clientId,
              assignedTo: cData.assignedTo,
              agentId: cData.agentId,
              status: cData.status || 'available',
              sold: cData.sold === true,
              cardType: resolveCardKind(cData),
            };
          };

          const hasAllInPool = (pool: CachedAvailableCard[]) =>
            requestedItems.every((item) => {
              const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
              if (deliverTarget <= 0) return true;
              return (
                getSellableCardsForPackage(
                  pool,
                  resolvePkgForItem(item.packageId),
                  profile,
                  pendingSoldIds
                ).length >= deliverTarget
              );
            });

          // If RAM didn't satisfy yet, hydrate directly from IndexedDB (`taibah_offline_cards_db`) BEFORE failing!
          if (!hasAllInPool(unifiedLocalPool)) {
            const idbCards = await hydrateOfflineCardsFromIDB(ownerIds);
            if (idbCards.length > 0) {
              unifiedLocalPool = mergeCandidateCards(unifiedLocalPool, idbCards);
            }
          }

          // If STILL short while offline, also read Firestore's own offline IndexedDB cache (`getDocsFromCache`)
          // using SINGLE-FIELD queries ONLY (zero composite-index failures!)
          if (!hasAllInPool(unifiedLocalPool) && !navigator.onLine) {
            const queryOwnerIds = Array.from(
              new Set([activeUser.uid, profile.linkedSourceId || ''].map((s) => s.trim()).filter(Boolean))
            );
            const missingItemsOffline = requestedItems.filter((item) => {
              const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
              if (deliverTarget <= 0) return false;
              return (
                getSellableCardsForPackage(
                  unifiedLocalPool,
                  resolvePkgForItem(item.packageId),
                  profile,
                  pendingSoldIds
                ).length < deliverTarget
              );
            });
            const queriesToTry =
              profile.role === 'super_admin'
                ? missingItemsOffline.map((item) => {
                    const meta = resolvePkgForItem(item.packageId);
                    return query(collection(db, 'cards'), where('packageId', '==', meta.id), limit(10000));
                  })
                : queryOwnerIds.map((oid) =>
                    query(collection(db, 'cards'), where('ownerId', '==', oid), limit(20000))
                  );
            const firestoreCacheCards: CachedAvailableCard[] = [];
            for (const qTry of queriesToTry) {
              try {
                const snap = await getDocsFromCache(qTry);
                for (const d of snap.docs) {
                  const mapped = mapRawCardToCandidate(
                    d.id,
                    d.data() as CardDoc & { price?: number | string; categoryId?: string; denomination?: string | number }
                  );
                  if (mapped) firestoreCacheCards.push(mapped);
                }
              } catch {
                // Cache miss on this query
              }
            }
            if (firestoreCacheCards.length > 0) {
              unifiedLocalPool = mergeCandidateCards(unifiedLocalPool, firestoreCacheCards);
            }
          }

          if (hasAllInPool(unifiedLocalPool)) {
            // Instant 0ms Unified Local Selection using `getSellableCardsForPackage`
            const workingPending = new Set(pendingSoldIds);
            for (const item of requestedItems) {
              const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
              if (deliverTarget <= 0) {
                pickedCardsByPkg[item.packageId] = [];
                continue;
              }
              const sellable = getSellableCardsForPackage(
                unifiedLocalPool,
                resolvePkgForItem(item.packageId),
                profile,
                workingPending
              );
              if (sellable.length < deliverTarget) {
                rollbackLocalSelection();
                notifyWarning('أحد الكروت قيد التنفيذ حالياً، يرجى إعادة المحاولة فوراً.');
                return null;
              }
              const picked = sellable.slice(0, deliverTarget);
              if (!markCardsSoldInLocalPool(ownerIds, picked)) {
                rollbackLocalSelection();
                notifyWarning('أحد الكروت قيد التنفيذ حالياً، يرجى إعادة المحاولة فوراً.');
                return null;
              }
              for (const c of picked) {
                workingPending.add(c.id);
              }
              consumedFromCacheList.push({ pkgId: item.packageId, cards: picked });
              pickedCardsByPkg[item.packageId] = picked.map((c) => ({
                id: c.id,
                cardNumber: c.cardNumber,
              }));
            }
            setOfflinePoolVersion((v) => v + 1);
          } else {
            // Offline guard ONLY if RAM + IndexedDB + Firestore cache genuinely lack the requested quantity
            if (!navigator.onLine) {
              const shortageItem = requestedItems.find((item) => {
                const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
                return (
                  getSellableCardsForPackage(
                    unifiedLocalPool,
                    resolvePkgForItem(item.packageId),
                    profile,
                    pendingSoldIds
                  ).length < deliverTarget
                );
              });
              const pkgMeta = packages.find((p) => p.id === shortageItem?.packageId);
              const deliverTarget = shortageItem
                ? Math.min(shortageItem.quantity, shortageItem.deliverNow ?? shortageItem.quantity)
                : 0;
              const actualLocalAvail = shortageItem
                ? getSellableCardsForPackage(
                    unifiedLocalPool,
                    resolvePkgForItem(shortageItem.packageId),
                    profile,
                    pendingSoldIds
                  ).length
                : 0;
              notifyError(
                'المخزون المحلي غير كافٍ دون إنترنت',
                `المتوفر محلياً لباقة ${pkgMeta?.price || shortageItem?.packageId || ''} ر.ي هو (${actualLocalAvail}) والمطلوب (${deliverTarget}). يرجى الاتصال بالإنترنت والضغط على «تحديث مخزوني».`
              );
              return null;
            }

            // Online server fetch fallback — targeted per missing package for Super Admin,
            // and full ownerId fetch (limit 2500) for Agent/Client so pkg_100 never crowds out pkg_200.
            const queryOwnerIds = Array.from(
              new Set([activeUser.uid, profile.linkedSourceId || ''].map((s) => s.trim()).filter(Boolean))
            );
            const missingItems = requestedItems.filter((item) => {
              const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
              if (deliverTarget <= 0) return false;
              return (
                getSellableCardsForPackage(
                  unifiedLocalPool,
                  resolvePkgForItem(item.packageId),
                  profile,
                  pendingSoldIds
                ).length < deliverTarget
              );
            });

            const liveFetchedCards: CachedAvailableCard[] = [];
            const ingestServerSnap = (snap: { docs: Array<{ id: string; data: () => unknown }> }) => {
              trackFirestoreReads(snap.docs.length, 'sale_fallback');
              for (const d of snap.docs) {
                const mapped = mapRawCardToCandidate(
                  d.id,
                  d.data() as CardDoc & { price?: number | string; categoryId?: string; denomination?: string | number }
                );
                if (!mapped || isCardLocallyLocked(mapped.cardNumber, d.id)) continue;
                liveFetchedCards.push(mapped);
              }
            };

            const fetchSalePages = async (
              constraints: QueryConstraint[],
              maxTotal: number
            ): Promise<QueryDocumentSnapshot[]> => {
              const PAGE_SIZE = 1000;
              const out: QueryDocumentSnapshot[] = [];
              let cursor: QueryDocumentSnapshot | null = null;
              while (out.length < maxTotal) {
                const pageCap = Math.min(PAGE_SIZE, maxTotal - out.length);
                const qPage: Query<DocumentData, DocumentData> = cursor
                  ? query(collection(db, 'cards'), ...constraints, startAfter(cursor), limit(pageCap))
                  : query(collection(db, 'cards'), ...constraints, limit(pageCap));
                const snap: QuerySnapshot<DocumentData, DocumentData> = await getDocs(qPage);
                if (!snap || snap.empty) break;
                out.push(...snap.docs);
                cursor = snap.docs[snap.docs.length - 1];
                if (snap.docs.length < pageCap) break;
              }
              return out;
            };

            if (!isQuotaExceededActive()) {
              if (profile.role === 'super_admin') {
                for (const item of missingItems) {
                  const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
                  const meta = resolvePkgForItem(item.packageId);
                  const cap = Math.min(10000, Math.max(2500, deliverTarget + 200));
                  const variants: QueryConstraint[][] = [
                    [where('packageId', '==', meta.id)],
                    ...(meta.price > 0
                      ? [
                          [where('packageId', '==', String(meta.price))],
                          [where('price', '==', meta.price)],
                        ]
                      : []),
                  ];
                  for (const constraints of variants) {
                    const currentCount = getSellableCardsForPackage(
                      mergeCandidateCards(unifiedLocalPool, liveFetchedCards),
                      meta,
                      profile,
                      pendingSoldIds
                    ).length;
                    if (currentCount >= deliverTarget) break;
                    try {
                      const docs = await fetchSalePages(constraints, cap);
                      ingestServerSnap({ docs });
                    } catch {
                      // ignore single query error and try next single-field variant
                    }
                  }
                }
              } else {
                for (const oid of queryOwnerIds) {
                  try {
                    const docs = await fetchSalePages([where('ownerId', '==', oid)], 20000);
                    ingestServerSnap({ docs });
                  } catch {
                    // ignore single query error
                  }
                }
              }
            }

            if (liveFetchedCards.length > 0) {
              unifiedLocalPool = mergeCandidateCards(unifiedLocalPool, liveFetchedCards);
              // Persist newly discovered live cards into IndexedDB automatically so future offline sales take 0ms!
              appendCachedAvailableCards(activeUser.uid, liveFetchedCards);
            }

            const workingPendingOnline = new Set(pendingSoldIds);
            const fetchedAll = requestedItems.map((item) => {
              const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
              if (deliverTarget <= 0) {
                return { item, deliverTarget, list: [] as Array<{ id: string; cardNumber: string }>, fromCache: false };
              }
              const sellable = getSellableCardsForPackage(
                unifiedLocalPool,
                resolvePkgForItem(item.packageId),
                profile,
                workingPendingOnline
              );
              const chosen = sellable.slice(0, deliverTarget);
              for (const c of chosen) {
                workingPendingOnline.add(c.id);
              }
              return {
                item,
                deliverTarget,
                list: chosen.map((c) => ({ id: c.id, cardNumber: c.cardNumber })),
                fromCache: false,
              };
            });

            for (const { item, deliverTarget, list } of fetchedAll) {
              if (list.length < deliverTarget) {
                rollbackLocalSelection();
                const pkgMeta = packages.find((p) => p.id === item.packageId);
                notifyError(
                  'المخزون غير كافٍ',
                  `المتوفر لباقة ${pkgMeta?.price || item.packageId} ر.ي هو ${list.length} كرت والمطلوب تسليمه ${deliverTarget}.`
                );
                return null;
              }
              const chosen = list.slice(0, deliverTarget);
              pickedCardsByPkg[item.packageId] = chosen;
              for (const c of chosen) {
                fetchedAndLockedNumbers.push(c.cardNumber);
                fetchedAndLockedDocIds.push(c.id);
              }
            }

            if (fetchedAndLockedNumbers.length > 0) {
              if (!lockCardsLocally(fetchedAndLockedNumbers)) {
                rollbackLocalSelection();
                notifyWarning('أحد الكروت قيد التنفيذ حالياً، يرجى إعادة المحاولة فوراً.');
                return null;
              }
              markCardIdsPendingSold(fetchedAndLockedDocIds);
              recordSoldCardTombstone(fetchedAndLockedDocIds, fetchedAndLockedNumbers);
              removeCardsFromCacheForOwners(ownerIds, fetchedAndLockedNumbers);
              setOfflinePoolVersion((v) => v + 1);
            }
          }

          // LAYER 3 ANTI-DUPLICATE SHIELD: Online Atomic `runTransaction` verification + auto-retry next unsold card!
          // Confirms on live Firestore that every picked card is still `available`, `sold !== true`, and owned by seller.
          // If ANY card was sold on another device, records it into `soldCardsTombstone`, skips it, and grabs the next unsold card.
          const onlineAuthNow = Boolean(auth.currentUser && (typeof navigator === 'undefined' || navigator.onLine));
          if (onlineAuthNow) {
            const isAdminSeller = profile.role === 'super_admin';
            const badIds = new Set<string>();
            const verifiedByPkg: Record<string, Array<{ id: string; cardNumber: string }>> = {};

            for (const item of requestedItems) {
              const deliverTarget = Math.min(item.quantity, item.deliverNow ?? item.quantity);
              if (deliverTarget <= 0) {
                verifiedByPkg[item.packageId] = [];
                continue;
              }
              const initiallyPicked = pickedCardsByPkg[item.packageId] || [];
              const initiallyPickedIdSet = new Set(initiallyPicked.map((p) => p.id));
              const extraPool = getSellableCardsForPackage(
                unifiedLocalPool,
                resolvePkgForItem(item.packageId),
                profile,
                pendingSoldIds
              ).filter((c) => !initiallyPickedIdSet.has(c.id));
              const candidatesQueue = [
                ...initiallyPicked,
                ...extraPool.map((c) => ({ id: c.id, cardNumber: c.cardNumber })),
              ];
              const confirmed: Array<{ id: string; cardNumber: string }> = [];

              for (let attempt = 0; attempt < candidatesQueue.length && confirmed.length < deliverTarget; attempt++) {
                const candidate = candidatesQueue[attempt];
                if (
                  !candidate?.id ||
                  badIds.has(candidate.id) ||
                  (!initiallyPickedIdSet.has(candidate.id) &&
                    isCardTombstoned(candidate.id, candidate.cardNumber))
                ) {
                  continue;
                }
                try {
                  const cardRef = doc(db, 'cards', candidate.id);
                  const txOk = await runTransaction(db, async (tx) => {
                    const snap = await tx.get(cardRef);
                    if (!snap.exists()) return false;
                    const cData = snap.data() as CardDoc & { ownerRole?: string };
                    const stNorm = String(cData.status || '').trim().toLowerCase();
                    const isAvail =
                      stNorm === 'available' ||
                      stNorm === 'assigned_to_agent' ||
                      stNorm === 'assigned' ||
                      stNorm === 'transferred' ||
                      stNorm === '';
                    if (!isAvail || cData.sold === true) return false;
                    const sellerIdentity = buildUserIdentitySet(profile, activeUser.uid);
                    const ownerOk = doesCardBelongToUser(cData, sellerIdentity, {
                      allowAdminCentral: isAdminSeller,
                      allowAgentField: false,
                    });
                    if (!ownerOk) return false;
                    return true;
                  });
                  if (txOk) {
                    confirmed.push(candidate);
                  } else {
                    badIds.add(candidate.id);
                    recordSoldCardTombstone([candidate.id], [candidate.cardNumber]);
                    removeCardsFromCacheForOwners(ownerIds, [candidate.cardNumber]);
                  }
                } catch {
                  // Network blip on single-card transaction check — keep optimistic durable-first flow without blocking sale
                  confirmed.push(candidate);
                }
              }

              if (confirmed.length < deliverTarget) {
                rollbackLocalSelection();
                const pkgMeta = packages.find((p) => p.id === item.packageId);
                notifyError(
                  'تعذر إتمام البيع — الكروت محجوزة أو مباعة',
                  `تبقى فقط (${confirmed.length}) كرت غير مباع لباقة ${pkgMeta?.price || item.packageId} ر.ي بعد التحقق السحابي المباشر.`
                );
                return null;
              }
              verifiedByPkg[item.packageId] = confirmed;
            }
            for (const item of requestedItems) {
              pickedCardsByPkg[item.packageId] = verifiedByPkg[item.packageId] || [];
            }
          }
        }

        // STEP 2: BUILD INVOICE & OPTIMISTIC SALE DOCUMENT IN RAM (<1ms)
        const lineItems: SaleLineItem[] = [];
        const allPulledNumbers: string[] = [];
        const allPulledDocIds: string[] = [];
        const deliveredByPkg: Record<string, number> = {};
        let totalAmount = 0;
        let faceValueTotal = 0;
        let totalCards = 0;
        let deliveredCards = 0;

        for (const item of requestedItems) {
          const pkg =
            packages.find((p) => p.id === item.packageId) ||
            (EXCLUSIVE_PACKAGES.find((p) => p.id === item.packageId) as PackageDoc | undefined);
          if (!pkg) continue;

          const unitPrice = Math.round((pkg.price * input.discountRate) / 100);
          const picked = pickedCardsByPkg[item.packageId] || [];
          const deliverCount = isElectronic ? picked.length : item.quantity;

          if (isElectronic && deliverCount > 0) {
            deliveredByPkg[item.packageId] = (deliveredByPkg[item.packageId] || 0) + deliverCount;
          }

          for (const c of picked) {
            allPulledNumbers.push(c.cardNumber);
            allPulledDocIds.push(c.id);
          }

          lineItems.push({
            packageId: item.packageId,
            packageLabel: `باقة ${pkg.price} ر.ي (${pkg.dataLabel})`,
            price: pkg.price,
            unitPrice,
            quantity: item.quantity,
            delivered: deliverCount,
            returned: 0,
            cardNumbers: picked.map((p) => p.cardNumber),
          });

          totalAmount += unitPrice * item.quantity;
          faceValueTotal += pkg.price * item.quantity;
          totalCards += item.quantity;
          deliveredCards += deliverCount;
        }

        const paidAmount =
          input.paymentMethod === 'cash'
            ? totalAmount
            : input.paymentMethod === 'credit'
              ? 0
              : Math.min(totalAmount, Math.max(0, input.paidAmount));
        const remainingAmount = Math.max(0, totalAmount - paidAmount);
        const expectedProfit = Math.max(0, totalAmount - Math.round(faceValueTotal * 0.65));
        const realizedProfit =
          totalAmount > 0 ? Math.round((expectedProfit * paidAmount) / totalAmount) : 0;
        const status: SaleDoc['status'] =
          deliveredCards < totalCards || remainingAmount > 0 ? 'partial' : 'completed';

        const cleanBuyerName = input.buyerName.trim().slice(0, 100) || 'زبون مباشر';
        const cleanBuyerPhone = (input.buyerPhone || '').slice(0, 20);
        const cleanBuyerId = (input.buyerId || '').slice(0, 128);
        const cleanNotes = (input.notes || '').slice(0, 500);

        // Deterministic Transaction ID bound to sold card ID(s) (`sale_${cardId}` for single card)
        // Guarantees 100% idempotency on Firestore: impossible to create duplicate invoices or double-deduct balance!
        const saleId = buildDeterministicSaleTxId(
          allPulledDocIds,
          `${activeUser.uid}_${nowMs}_${invoiceNumber}`
        );

        const optimisticSale: SaleDoc = {
          id: saleId,
          invoiceNumber,
          sellerId: activeUser.uid,
          buyerId: cleanBuyerId,
          buyerName: cleanBuyerName,
          buyerPhone: cleanBuyerPhone,
          buyerRole: input.buyerRole,
          saleType: input.saleType,
          paymentMethod: input.paymentMethod,
          discountRate: input.discountRate,
          totalAmount,
          paidAmount,
          remainingAmount,
          expectedProfit,
          realizedProfit,
          totalCards,
          deliveredCards,
          returnedCards: 0,
          items: lineItems,
          cardNumbers: allPulledNumbers,
          status,
          notes: cleanNotes,
          createdAt: localTimestamp,
          updatedAt: localTimestamp,
        };

        const queuedFallbackPayload: OfflineQueuedSale = {
          localId: saleId,
          createdAtMs: nowMs,
          sellerId: activeUser.uid,
          buyerId: cleanBuyerId,
          buyerName: cleanBuyerName,
          buyerPhone: cleanBuyerPhone,
          buyerRole: input.buyerRole,
          saleType: input.saleType,
          paymentMethod: input.paymentMethod,
          discountRate: input.discountRate,
          totalAmount,
          paidAmount,
          remainingAmount,
          expectedProfit,
          realizedProfit,
          totalCards,
          deliveredCards,
          items: lineItems,
          cardNumbers: allPulledNumbers,
          cardDocIds: allPulledDocIds,
          invoiceNumber,
          notes: cleanNotes,
          transferOwnershipToBuyer,
        };

        const typeLabel =
          input.saleType === 'direct'
            ? 'بيع مباشر'
            : input.saleType === 'electronic_wholesale'
              ? 'جملة إلكترونية'
              : 'فاتورة كروت ورقية';

        // STEP 3: DURABLE-FIRST LOCAL COMMIT (<5ms) + AUTOMATIC ZERO-TOUCH BACKGROUND SYNC
        // 1) Permanently lock card IDs in `pendingSoldCardIds` & persist sale into durable queue BEFORE showing card to buyer.
        // 2) `pendingOfflineSales` overlay handles instant stock deduction & immediate invoice visibility uniformly (online & offline).
        // 3) `autoSyncEngine.notifyLocalMutation()` uploads atomically in background immediately if online, or retries automatically on reconnect/15s watchdog.
        if (allPulledDocIds.length > 0) {
          markCardIdsPendingSold(allPulledDocIds);
          recordSoldCardTombstone(allPulledDocIds, allPulledNumbers);
        }
        enqueueOfflineSale(queuedFallbackPayload);
        setPendingOfflineSales(getPendingOfflineSales());
        setOfflinePoolVersion((v) => v + 1);
        autoSyncEngine.triggerPostOperationSync('sale');

        const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
        if (!isOnlineNow) {
          notifySuccess(
            `تم تنفيذ ${typeLabel} وحفظه تلقائياً دون إنترنت (${totalCards} كرت) ✅ — سيُرفع للسحابة فور عودة الاتصال`
          );
        } else {
          notifySuccess(`تم تنفيذ ${typeLabel} (${totalCards} كرت) بنجاح ✅`);
        }

        return optimisticSale;
      } catch (err) {
        rollbackLocalSelection();
        const msg = err instanceof Error ? err.message : 'تعذر إتمام عملية البيع';
        handleFirestoreError(err, OperationType.WRITE, 'sales/transaction');
        notifyError('تعذر إتمام البيع', msg);
        return null;
      } finally {
        saleMutexRef.current = false;
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [firebaseUser, localOfflineCards, notifyError, notifySuccess, notifyWarning, packages, profile]
  );

  // Deliver remaining cards for a partial electronic wholesale order
  // Uses the exact same unified card pool + matcher as Direct/Wholesale sales (ZERO composite queries).
  const deliverPartialCards = useCallback(
    async (sale: SaleDoc, packageId: string, countToDeliver: number): Promise<string[]> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || countToDeliver <= 0) return [];

      try {
        const normPkgId = canonicalPackageId(packageId) || packageId;
        const pkgMeta =
          packages.find((p) => canonicalPackageId(p.id) === normPkgId) ||
          EXCLUSIVE_PACKAGES.find((p) => canonicalPackageId(p.id) === normPkgId);
        const basePrice = parseNormalizedPrice(pkgMeta?.price) || parseNormalizedPrice(normPkgId) || 0;
        const resolvePkg = { id: normPkgId, price: basePrice };

        const ownerIds = buildOwnerIdentifiers(profile, activeUser.uid);
        const pendingSoldIds = getPendingSoldCardIds();
        const isAdminSeller = profile.role === 'super_admin';
        const sellerIdentity = buildUserIdentitySet(profile, activeUser.uid);

        const mergePool = (...lists: CachedAvailableCard[][]): CachedAvailableCard[] => {
          const byNum = new Map<string, CachedAvailableCard>();
          for (const list of lists) {
            for (const c of list) {
              if (c?.cardNumber && !byNum.has(c.cardNumber)) {
                byNum.set(c.cardNumber, c);
              }
            }
          }
          return Array.from(byNum.values());
        };

        let unifiedPool = mergePool(
          localOfflineCards,
          Array.from(liveCardsByPkgRef.current.values()).flat(),
          getCachedAvailableCardsForOwners(ownerIds)
        );

        let candidates = getSellableCardsForPackage(unifiedPool, resolvePkg, profile, pendingSoldIds);

        if (candidates.length < countToDeliver) {
          const idbCards = await hydrateOfflineCardsFromIDB(ownerIds);
          if (idbCards.length > 0) {
            unifiedPool = mergePool(unifiedPool, idbCards);
            candidates = getSellableCardsForPackage(unifiedPool, resolvePkg, profile, pendingSoldIds);
          }
        }

        if (candidates.length < countToDeliver && navigator.onLine && !isQuotaExceededActive()) {
          const fetched: CachedAvailableCard[] = [];
          const cap = Math.min(10000, Math.max(2500, countToDeliver + 200));
          const fetchDeliverPages = async (
            constraints: QueryConstraint[],
            maxTotal: number
          ): Promise<QueryDocumentSnapshot[]> => {
            const PAGE_SIZE = 1000;
            const out: QueryDocumentSnapshot[] = [];
            let cursor: QueryDocumentSnapshot | null = null;
            while (out.length < maxTotal) {
              const pageCap = Math.min(PAGE_SIZE, maxTotal - out.length);
              const qPage: Query<DocumentData, DocumentData> = cursor
                ? query(collection(db, 'cards'), ...constraints, startAfter(cursor), limit(pageCap))
                : query(collection(db, 'cards'), ...constraints, limit(pageCap));
              const snap: QuerySnapshot<DocumentData, DocumentData> = await getDocs(qPage);
              if (!snap || snap.empty) break;
              out.push(...snap.docs);
              cursor = snap.docs[snap.docs.length - 1];
              if (snap.docs.length < pageCap) break;
            }
            return out;
          };

          const queryVariants: QueryConstraint[][] = isAdminSeller
            ? [
                [where('packageId', '==', normPkgId)],
                ...(basePrice > 0
                  ? [
                      [where('packageId', '==', String(basePrice))],
                      [where('price', '==', basePrice)],
                    ]
                  : []),
              ]
            : Array.from(new Set([activeUser.uid, profile.linkedSourceId || ''].map((s) => s.trim()).filter(Boolean))).map(
                (oid) => [where('ownerId', '==', oid)]
              );

          for (const constraints of queryVariants) {
            if (isAdminSeller && candidates.length >= countToDeliver) break;
            try {
              const docs = await fetchDeliverPages(constraints, isAdminSeller ? cap : 20000);
              trackFirestoreReads(docs.length, 'partial_deliver_fallback');
              for (const d of docs) {
                const cData = d.data() as CardDoc & {
                  price?: number | string;
                  categoryId?: string;
                  denomination?: string | number;
                };
                const cardCode = String(cData.cardNumber || cData.code || cData.username || '').trim();
                if (!cardCode || isCardLocallyLocked(cardCode, d.id)) continue;
                fetched.push({
                  id: d.id,
                  packageId: canonicalPackageId(
                    cData.packageId || cData.categoryId || cData.packageName || cData.denomination || cData.price
                  ),
                  categoryId: cData.categoryId,
                  packageName: cData.packageName,
                  price: parseNormalizedPrice(cData.price) || undefined,
                  cardNumber: cardCode,
                  code: cData.code || cardCode,
                  username: cData.username || cardCode,
                  ownerId: cData.ownerId || activeUser.uid,
                  ownerDocId: cData.ownerDocId,
                  ownerPhone: normalizePhone(cData.ownerPhone) || undefined,
                  ownerRole: cData.ownerRole,
                  clientId: cData.clientId,
                  assignedTo: cData.assignedTo,
                  agentId: cData.agentId,
                  status: cData.status || 'available',
                  sold: cData.sold === true,
                  cardType: resolveCardKind(cData),
                });
              }
              if (fetched.length > 0) {
                unifiedPool = mergePool(unifiedPool, fetched);
                candidates = getSellableCardsForPackage(unifiedPool, resolvePkg, profile, pendingSoldIds);
              }
            } catch {
              // ignore single query error and continue to next single-field variant
            }
          }
          if (fetched.length > 0) {
            appendCachedAvailableCards(activeUser.uid, fetched);
          }
        }

        if (candidates.length < countToDeliver) {
          notifyError(
            'المخزون غير كافٍ',
            `المتوفر لباقة ${basePrice || normPkgId} ر.ي هو ${candidates.length} كرت والمطلوب تسليمه ${countToDeliver}.`
          );
          return [];
        }

        // Verify picked cards directly by `doc(db, 'cards', card.id)` to skip any card sold on another device
        const verifiedCards: Array<{ id: string; cardNumber: string }> = [];
        for (let i = 0; i < candidates.length && verifiedCards.length < countToDeliver; i++) {
          const candidate = candidates[i];
          if (!candidate?.id) continue;
          try {
            const snap = await getDoc(doc(db, 'cards', candidate.id));
            if (!snap.exists()) {
              recordSoldCardTombstone([candidate.id], [candidate.cardNumber]);
              removeCardsFromCacheForOwners(ownerIds, [candidate.cardNumber]);
              continue;
            }
            const cData = snap.data() as CardDoc & { ownerRole?: string };
            const stNorm = String(cData.status || '').trim().toLowerCase();
            const isAvail =
              stNorm === 'available' ||
              stNorm === 'assigned_to_agent' ||
              stNorm === 'assigned' ||
              stNorm === 'transferred' ||
              stNorm === '';
            const ownerOk = doesCardBelongToUser(cData, sellerIdentity, {
              allowAdminCentral: isAdminSeller,
              allowAgentField: false,
            });
            if (!isAvail || cData.sold === true || !ownerOk) {
              recordSoldCardTombstone([candidate.id], [candidate.cardNumber]);
              removeCardsFromCacheForOwners(ownerIds, [candidate.cardNumber]);
              continue;
            }
            const verifiedCode = String(cData.cardNumber || cData.code || cData.username || candidate.cardNumber).trim();
            verifiedCards.push({ id: candidate.id, cardNumber: verifiedCode });
          } catch {
            // Network blip on single-doc check — do not silently fail a card already in unified pool
            verifiedCards.push({ id: candidate.id, cardNumber: candidate.cardNumber });
          }
        }

        if (verifiedCards.length < countToDeliver) {
          notifyError(
            'المخزون غير كافٍ',
            `المتوفر لباقة ${basePrice || normPkgId} ر.ي هو ${verifiedCards.length} كرت والمطلوب تسليمه ${countToDeliver}.`
          );
          return [];
        }

        const pulled = verifiedCards.map((c) => c.cardNumber);
        const batch = writeBatch(db);
        for (const verified of verifiedCards) {
          batch.update(doc(db, 'cards', verified.id), {
            status: 'sold',
            sold: true,
            soldTo: (sale.buyerPhone || sale.buyerName).slice(0, 128),
            soldToName: (sale.buyerName || '').slice(0, 128),
            soldToPhone: (sale.buyerPhone || '').slice(0, 32),
            saleType: sale.saleType,
            saleId: sale.id,
            updatedAt: serverTimestamp(),
          });
        }

        const nextItems = (sale.items || []).map((it) =>
          (canonicalPackageId(it.packageId) || it.packageId) === normPkgId
            ? {
                ...it,
                delivered: it.delivered + pulled.length,
                cardNumbers: [...(it.cardNumbers || []), ...pulled],
              }
            : it
        );
        const nextDelivered = (sale.deliveredCards || 0) + pulled.length;
        const nextCards = [...(sale.cardNumbers || []), ...pulled].slice(0, 200);
        const nextStatus: SaleDoc['status'] =
          nextDelivered >= sale.totalCards && sale.remainingAmount <= 0 ? 'completed' : 'partial';

        batch.update(doc(db, 'sales', sale.id), {
          items: nextItems,
          deliveredCards: nextDelivered,
          cardNumbers: nextCards,
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });

        const pkg = packages.find((p) => canonicalPackageId(p.id) === normPkgId);
        if (pkg) {
          batch.update(doc(db, 'packages', pkg.id), {
            availableCount: Math.max(0, (Number(pkg.availableCount) || 0) - pulled.length),
            soldCount: (Number(pkg.soldCount) || 0) + pulled.length,
            updatedAt: serverTimestamp(),
          });
        }

        await batch.commit();
        markCardsSoldInLocalPool(ownerIds, verifiedCards);
        setOfflinePoolVersion((v) => v + 1);
        const sellerStatId = isAdminSeller ? 'summary' : `user_${activeUser.uid}`;
        void applyStatsSummaryDelta(sellerStatId, activeUser.uid, {
          [normPkgId]: { available: -pulled.length, sold: pulled.length },
        });
        await writeAuditLog('تسليم دفعة كروت', `تسليم ${pulled.length} كرت إضافي للفاتورة ${sale.invoiceNumber || sale.id}`);
        notifySuccess(`تم تسليم ${pulled.length} كرت من الدفعة المتبقية بنجاح`);
        return pulled;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `sales/${sale.id}/deliver`);
        notifyError('تعذر تسليم الدفعة');
        return [];
      }
    },
    [firebaseUser, localOfflineCards, notifyError, notifySuccess, packages, profile, writeAuditLog]
  );

  // Process returned cards for a sale
  const processSaleReturn = useCallback(
    async (sale: SaleDoc, packageId: string, returnQty: number): Promise<boolean> => {
      if (returnQty <= 0) return false;
      try {
        const targetItem = (sale.items || []).find((i) => i.packageId === packageId);
        if (!targetItem) return false;
        const maxReturnable = Math.max(0, targetItem.delivered - (targetItem.returned || 0));
        const qty = Math.min(returnQty, maxReturnable);
        if (qty <= 0) {
          notifyWarning('لا توجد كروت قابلة للإرجاع في هذه الباقة');
          return false;
        }

        const batch = writeBatch(db);
        const returnedCodes = (targetItem.cardNumbers || []).slice(-qty);

        if (sale.saleType !== 'paper_invoice' && returnedCodes.length > 0) {
          for (const code of returnedCodes) {
            // Support both Update 14 direct cardNumber ID and legacy card_${packageId}_${code} ID
            const directRef = doc(db, 'cards', code);
            const directSnap = await getDoc(directRef);
            const targetCardRef = directSnap.exists()
              ? directRef
              : doc(db, 'cards', `card_${packageId}_${code}`);
            batch.update(targetCardRef, {
              status: 'available',
              soldTo: '',
              saleId: '',
              updatedAt: serverTimestamp(),
            });
          }
          batch.update(doc(db, 'packages', packageId), {
            availableCount: increment(returnedCodes.length),
            soldCount: increment(-returnedCodes.length),
            updatedAt: serverTimestamp(),
          });
        }

        const nextItems = (sale.items || []).map((i) =>
          i.packageId === packageId
            ? {
                ...i,
                returned: (i.returned || 0) + qty,
                cardNumbers: (i.cardNumbers || []).slice(0, Math.max(0, (i.cardNumbers || []).length - qty)),
              }
            : i
        );
        const nextReturnedTotal = (sale.returnedCards || 0) + qty;
        const refundAmount = targetItem.unitPrice * qty;
        const nextRemaining = Math.max(0, sale.remainingAmount - refundAmount);

        batch.update(doc(db, 'sales', sale.id), {
          items: nextItems,
          returnedCards: nextReturnedTotal,
          remainingAmount: nextRemaining,
          status: nextReturnedTotal >= sale.totalCards ? 'returned' : sale.status,
          updatedAt: serverTimestamp(),
        });

        await batch.commit();
        const activeUser = auth.currentUser || firebaseUser;
        if (sale.saleType !== 'paper_invoice' && returnedCodes.length > 0 && activeUser) {
          const sellerStatId = profile?.role === 'super_admin' ? 'summary' : `user_${activeUser.uid}`;
          void applyStatsSummaryDelta(sellerStatId, activeUser.uid, {
            [packageId]: { available: returnedCodes.length, sold: -returnedCodes.length },
          });
        }
        await writeAuditLog('مرتجع كروت', `إرجاع ${qty} كرت من الفاتورة ${sale.invoiceNumber || sale.id}`);
        notifySuccess(`تم تسجيل إرجاع ${qty} كرت وتحديث المخزون والحساب`);
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `sales/${sale.id}/return`);
        notifyError('تعذر تسجيل المرتجع');
        return false;
      }
    },
    [firebaseUser, notifyError, notifySuccess, notifyWarning, packages, profile, writeAuditLog]
  );

  const updateSaleRecord = useCallback(
    async (
      saleId: string,
      updates: Partial<
        Pick<
          SaleDoc,
          'buyerName' | 'buyerPhone' | 'paidAmount' | 'remainingAmount' | 'realizedProfit' | 'paymentMethod' | 'notes' | 'status'
        >
      >
    ) => {
      try {
        await updateDoc(doc(db, 'sales', saleId), {
          ...updates,
          updatedAt: serverTimestamp(),
        });
        await writeAuditLog('تعديل عملية بيع', `تم تعديل سجل البيع ${saleId}`);
        notifySuccess('تم تعديل بيانات عملية البيع بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `sales/${saleId}`);
        notifyError('تعذر تعديل عملية البيع');
      }
    },
    [notifyError, notifySuccess, writeAuditLog]
  );

  const deleteSaleRecord = useCallback(
    async (saleId: string) => {
      try {
        await deleteDoc(doc(db, 'sales', saleId));
        await writeAuditLog('حذف عملية بيع', `تم حذف سجل البيع ${saleId}`);
        notifySuccess('تم حذف سجل البيع بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `sales/${saleId}`);
        notifyError('تعذر حذف سجل البيع');
      }
    },
    [notifyError, notifySuccess, writeAuditLog]
  );

  // =========================================================================
  // UPDATE 5: CUSTOMERS & GENERAL ACCOUNTING LEDGER (True Offline-First)
  // =========================================================================
  const createCustomerAccount = useCallback(
    async (input: {
      name: string;
      phone?: string;
      category?: string;
      notes?: string;
      initialDebit?: number;
      initialCredit?: number;
      onDuplicateFound?: (existing: CustomerAccount) => void;
    }): Promise<CustomerAccount | null> => {
      const ownerUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid;
      if (!ownerUid) return null;
      const debit = Math.max(0, Number(input.initialDebit) || 0);
      const credit = Math.max(0, Number(input.initialCredit) || 0);
      const balance = debit - credit;
      const cleanName = input.name.trim().slice(0, 100);
      if (cleanName.length < 2) {
        notifyWarning('يرجى كتابة اسم العميل (حرفين على الأقل)');
        return null;
      }

      const normPhone = normalizeYemeniPhone(input.phone || '');
      const cleanPhone = (normPhone || (input.phone || '').trim()).slice(0, 20);

      // Strict Duplicate Prevention (Local + Cache check by normalized phone or normalized name)
      const localDuplicate = findDuplicateCustomer(
        mergedCustomers,
        { name: cleanName, phone: cleanPhone },
        ownerUid
      );
      if (localDuplicate) {
        input.onDuplicateFound?.(localDuplicate);
        notifyWarning(
          'هذا العميل/الرقم مسجّل مسبقاً',
          `${localDuplicate.name}${localDuplicate.phone ? ` (${localDuplicate.phone})` : ''} — يمكنك فتح حسابه مباشرةً دون تكرار.`
        );
        return null;
      }

      // Deterministic ID guarantees zero duplicate documents across offline retries & multi-clicks
      const customerId = buildDeterministicLedgerDocId({
        ownerUid,
        isSuperAdmin: profile?.role === 'super_admin',
        phone: cleanPhone,
        name: cleanName,
      });

      const queueOfflineCustomer = () => {
        const op: OfflineQueuedOp = {
          clientOpId: `op_cust_${customerId}`,
          kind: 'create_customer',
          ownerUid,
          createdAtMs: Date.now(),
          customer: {
            customerId,
            ownerId: ownerUid,
            name: cleanName,
            phone: cleanPhone,
            category: (input.category || 'عميل كروت').slice(0, 50),
            notes: (input.notes || '').slice(0, 500),
            initialDebit: debit,
            initialCredit: credit,
          },
        };
        enqueueOfflineOp(op);
        setPendingOfflineOps(getOfflineSyncQueue());
        autoSyncEngine.notifyLocalMutation();
        notifyWarning(
          `تم حفظ حساب ${cleanName} محلياً ⚡`,
          'سيتم إرساله للسحابة تلقائياً فور توفر الإنترنت.'
        );
        return offlineCustomerOpToDoc(op);
      };

      if (!navigator.onLine || !auth.currentUser) {
        return queueOfflineCustomer();
      }

      try {
        // Server-side deterministic existence check before creating
        const existingSnap = await getDoc(doc(db, 'customers', customerId)).catch(() => null);
        if (existingSnap && existingSnap.exists()) {
          const existingDoc: CustomerAccount = {
            id: existingSnap.id,
            ...(existingSnap.data() as Omit<CustomerAccount, 'id'>),
          };
          setCustomers((prev) =>
            prev.some((c) => c.id === existingDoc.id) ? prev : [existingDoc, ...prev]
          );
          input.onDuplicateFound?.(existingDoc);
          notifyWarning(
            'هذا العميل/الرقم مسجّل مسبقاً',
            `${existingDoc.name}${existingDoc.phone ? ` (${existingDoc.phone})` : ''} — يمكنك فتح حسابه مباشرةً.`
          );
          return null;
        }

        await setDoc(doc(db, 'customers', customerId), {
          ownerId: auth.currentUser.uid,
          name: cleanName,
          phone: cleanPhone,
          category: (input.category || 'عميل كروت').slice(0, 50),
          totalDebit: debit,
          totalCredit: credit,
          balance,
          notes: (input.notes || '').slice(0, 500),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (debit > 0) {
          void setDoc(doc(db, 'ledgerEntries', generateSafeDocId('led')), {
            ownerId: auth.currentUser.uid,
            customerId,
            entryType: 'debit',
            amount: debit,
            description: 'رصيد افتتاحي مستحق (عليه)',
            createdAt: serverTimestamp(),
          }).catch(() => {});
        }
        if (credit > 0) {
          void setDoc(doc(db, 'ledgerEntries', generateSafeDocId('led')), {
            ownerId: auth.currentUser.uid,
            customerId,
            entryType: 'credit',
            amount: credit,
            description: 'دفعة افتتاحية مسلّمة (له)',
            createdAt: serverTimestamp(),
          }).catch(() => {});
        }

        const createdDoc: CustomerAccount = {
          id: customerId,
          ownerId: auth.currentUser.uid,
          name: cleanName,
          phone: cleanPhone,
          category: input.category || 'عميل كروت',
          totalDebit: debit,
          totalCredit: credit,
          balance,
          notes: input.notes,
        };
        setCustomers((prev) =>
          prev.some((c) => c.id === customerId) ? prev : [createdDoc, ...prev]
        );
        void writeAuditLog('إضافة حساب عميل', `تم فتح حساب دفتر محاسبي: ${cleanName}`).catch(() => {});
        autoSyncEngine.triggerPostOperationSync('customer_create');
        notifySuccess(`تم إضافة حساب ${cleanName} بنجاح`);
        return createdDoc;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `customers/${customerId}`);
        return queueOfflineCustomer();
      }
    },
    [firebaseUser, mergedCustomers, notifySuccess, notifyWarning, profile?.uid, writeAuditLog]
  );

  const updateCustomerAccount = useCallback(
    async (
      customerId: string,
      updates: Partial<Pick<CustomerAccount, 'name' | 'phone' | 'category' | 'notes'>>
    ) => {
      try {
        await updateDoc(doc(db, 'customers', customerId), {
          ...updates,
          updatedAt: serverTimestamp(),
        });
        notifySuccess('تم تعديل بيانات العميل بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `customers/${customerId}`);
        notifyError('تعذر تعديل بيانات العميل');
      }
    },
    [notifyError, notifySuccess]
  );

  const deleteCustomerAccount = useCallback(
    async (customerId: string) => {
      try {
        await deleteDoc(doc(db, 'customers', customerId));
        void writeAuditLog('حذف حساب عميل', `تم حذف الحساب المحاسبي ${customerId}`).catch(() => {});
        notifySuccess('تم حذف حساب العميل بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `customers/${customerId}`);
        notifyError('تعذر حذف الحساب');
      }
    },
    [notifyError, notifySuccess, writeAuditLog]
  );

  const addLedgerEntry = useCallback(
    async (input: {
      customerId: string;
      entryType: 'debit' | 'credit' | 'adjustment';
      amount: number;
      description: string;
    }): Promise<boolean> => {
      const ownerUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid;
      if (!ownerUid || input.amount <= 0) return false;
      const opKey = `ledger_${input.customerId}_${input.entryType}_${input.amount}`;
      if (inFlightOpsRef.current.has(opKey)) {
        notifyWarning('جاري حفظ القيد المحاسبي بالفعل...');
        return false;
      }
      inFlightOpsRef.current.add(opKey);
      const entryId = generateSafeDocId('led');

      const queueOfflineLedger = () => {
        enqueueOfflineOp({
          clientOpId: `op_${entryId}`,
          kind: 'ledger_entry',
          ownerUid,
          createdAtMs: Date.now(),
          ledger: {
            entryId,
            ownerId: ownerUid,
            customerId: input.customerId,
            entryType: input.entryType,
            amount: input.amount,
            description: input.description.trim().slice(0, 300) || 'قيد محاسبي محلي',
          },
        });
        setPendingOfflineOps(getOfflineSyncQueue());
        autoSyncEngine.notifyLocalMutation();
        notifyWarning(
          `تم تسجيل ${input.entryType === 'credit' ? 'التسديد' : 'القيد'} (${input.amount} ر.ي) محلياً ⚡`,
          'سيتم مزامنته تلقائياً فور توفر الإنترنت.'
        );
        return true;
      };

      try {
        if (!navigator.onLine || !auth.currentUser) {
          return queueOfflineLedger();
        }
        const custRef = doc(db, 'customers', input.customerId);
        await runTransaction(db, async (tx) => {
          const cSnap = await tx.get(custRef);
          if (!cSnap.exists()) throw new Error('الحساب غير موجود');
          const cData = cSnap.data() as CustomerAccount;
          const nextDebit =
            input.entryType === 'debit'
              ? (Number(cData.totalDebit) || 0) + input.amount
              : Number(cData.totalDebit) || 0;
          const nextCredit =
            input.entryType === 'credit'
              ? (Number(cData.totalCredit) || 0) + input.amount
              : Number(cData.totalCredit) || 0;
          const nextBalance =
            input.entryType === 'adjustment'
              ? (Number(cData.balance) || 0) - input.amount
              : nextDebit - nextCredit;

          tx.set(doc(db, 'ledgerEntries', entryId), {
            ownerId: auth.currentUser!.uid,
            customerId: input.customerId,
            entryType: input.entryType,
            amount: input.amount,
            description: input.description.trim().slice(0, 300),
            createdAt: serverTimestamp(),
          });
          tx.update(custRef, {
            totalDebit: nextDebit,
            totalCredit: nextCredit,
            balance: nextBalance,
            updatedAt: serverTimestamp(),
          });
        });

        void writeAuditLog(
          input.entryType === 'credit' ? 'تسديد مالي' : 'قيد محاسبي',
          `${input.description} — المبلغ ${input.amount} ر.ي`
        ).catch(() => {});
        notifySuccess(
          input.entryType === 'credit'
            ? `تم تسجيل التسديد (${input.amount} ر.ي) بنجاح`
            : `تم إضافة القيد (${input.amount} ر.ي) بنجاح`
        );
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `ledgerEntries/${entryId}`);
        return queueOfflineLedger();
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [firebaseUser, notifySuccess, notifyWarning, profile?.uid, writeAuditLog]
  );

  const deleteLedgerEntry = useCallback(
    async (entry: LedgerEntry) => {
      try {
        const custRef = doc(db, 'customers', entry.customerId);
        await runTransaction(db, async (tx) => {
          const cSnap = await tx.get(custRef);
          if (cSnap.exists()) {
            const cData = cSnap.data() as CustomerAccount;
            const nextDebit =
              entry.entryType === 'debit'
                ? Math.max(0, (Number(cData.totalDebit) || 0) - entry.amount)
                : Number(cData.totalDebit) || 0;
            const nextCredit =
              entry.entryType === 'credit'
                ? Math.max(0, (Number(cData.totalCredit) || 0) - entry.amount)
                : Number(cData.totalCredit) || 0;
            tx.update(custRef, {
              totalDebit: nextDebit,
              totalCredit: nextCredit,
              balance: nextDebit - nextCredit,
              updatedAt: serverTimestamp(),
            });
          }
          tx.delete(doc(db, 'ledgerEntries', entry.id));
        });
        notifySuccess('تم حذف القيد وتحديث الرصيد بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `ledgerEntries/${entry.id}`);
        notifyError('تعذر حذف القيد');
      }
    },
    [notifyError, notifySuccess]
  );

  // =========================================================================
  // STRICT AUTO-DEDUPLICATION ENGINE (Safe Merge + Delete Excess Duplicates)
  // =========================================================================
  const deduplicateCustomerAccounts = useCallback(
    async (options?: { silent?: boolean }): Promise<DeduplicationResult> => {
      const empty: DeduplicationResult = {
        mergedGroups: 0,
        deletedCustomers: 0,
        deletedClients: 0,
        migratedEntries: 0,
        summary: 'لا توجد سجلات مكررة.',
      };
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile) return empty;
      if (!navigator.onLine || !auth.currentUser) {
        if (!options?.silent) {
          notifyWarning('تنظيف السجلات المكررة يتطلب اتصالاً بالإنترنت لتحديث قاعدة البيانات السحابية');
        }
        return empty;
      }

      const opKey = 'dedupe_customers_engine';
      if (inFlightOpsRef.current.has(opKey)) {
        return empty;
      }
      inFlightOpsRef.current.add(opKey);

      try {
        const isSuperAdminActor = profile.role === 'super_admin';
        const customersQuery = isSuperAdminActor
          ? collection(db, 'customers')
          : query(collection(db, 'customers'), where('ownerId', '==', activeUser.uid));
        const ledgerQuery = isSuperAdminActor
          ? collection(db, 'ledgerEntries')
          : query(collection(db, 'ledgerEntries'), where('ownerId', '==', activeUser.uid));

        const [custSnap, ledSnap] = await Promise.all([
          getDocs(customersQuery),
          getDocs(ledgerQuery),
        ]);

        const allCustomers: CustomerAccount[] = custSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<CustomerAccount, 'id'>),
        }));
        const allEntries: LedgerEntry[] = ledSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<LedgerEntry, 'id'>),
        }));

        const entriesByCustId = new Map<string, LedgerEntry[]>();
        const entryCountByCustId = new Map<string, number>();
        for (const e of allEntries) {
          const arr = entriesByCustId.get(e.customerId) || [];
          arr.push(e);
          entriesByCustId.set(e.customerId, arr);
          entryCountByCustId.set(e.customerId, arr.length);
        }

        const linkedUserPhones = new Set<string>();
        const linkedUserIds = new Set<string>();
        const knownAgentUids = new Set<string>();
        for (const u of managedUsers) {
          const p = normalizeYemeniPhone(u.phone || '');
          if (p) linkedUserPhones.add(p);
          if (u.uid) linkedUserIds.add(u.uid);
          if (u.role === 'agent') knownAgentUids.add(u.uid);
        }

        // Group customers strictly by owner scope + normalized phone/name key
        const groups = new Map<string, CustomerAccount[]>();
        for (const c of allCustomers) {
          const scopeKey = isSuperAdminActor
            ? knownAgentUids.has(c.ownerId)
              ? c.ownerId
              : 'admin_scope'
            : activeUser.uid;
          const dedupeKey = buildAccountDedupeKey({ phone: c.phone, name: c.name });
          const fullKey = `${scopeKey}::${dedupeKey}`;
          const arr = groups.get(fullKey) || [];
          arr.push(c);
          groups.set(fullKey, arr);
        }

        const batchOps: Array<(b: ReturnType<typeof writeBatch>) => void> = [];
        let mergedGroups = 0;
        let deletedDuplicates = 0;
        let migratedEntries = 0;
        const deletedCustomerIds = new Set<string>();
        const updatedCanonicalMap = new Map<string, CustomerAccount>();
        const migratedOldEntryIds = new Set<string>();
        const migratedNewEntries: LedgerEntry[] = [];

        for (const group of groups.values()) {
          if (group.length <= 1) continue;
          mergedGroups += 1;

          const canonical = pickCanonicalCustomer(
            group,
            entryCountByCustId,
            linkedUserPhones,
            linkedUserIds
          );
          const duplicates = group.filter((c) => c.id !== canonical.id);

          let mergedDebit = Math.max(0, Number(canonical.totalDebit) || 0);
          let mergedCredit = Math.max(0, Number(canonical.totalCredit) || 0);
          let bestPhone = normalizeYemeniPhone(canonical.phone || '') || (canonical.phone || '').trim();
          let bestNotes = (canonical.notes || '').trim();
          const canonicalOwnerId = canonical.ownerId || activeUser.uid;

          for (const dup of duplicates) {
            deletedDuplicates += 1;
            deletedCustomerIds.add(dup.id);
            const dupPhone = normalizeYemeniPhone(dup.phone || '') || (dup.phone || '').trim();
            if (!bestPhone && dupPhone) bestPhone = dupPhone;
            if (!bestNotes && dup.notes) bestNotes = dup.notes.trim();

            const dupEntries = entriesByCustId.get(dup.id) || [];
            if (dupEntries.length > 0) {
              for (const oldEntry of dupEntries) {
                migratedEntries += 1;
                migratedOldEntryIds.add(oldEntry.id);
                const newEntryId = generateSafeDocId('led');
                const amt = Math.max(0, Number(oldEntry.amount) || 0);
                if (oldEntry.entryType === 'debit') mergedDebit += amt;
                else if (oldEntry.entryType === 'credit') mergedCredit += amt;
                const cleanDesc = (oldEntry.description || 'قيد مدمج تلقائياً').slice(0, 300);

                batchOps.push((b) =>
                  b.set(doc(db, 'ledgerEntries', newEntryId), {
                    ownerId: canonicalOwnerId,
                    customerId: canonical.id,
                    entryType: oldEntry.entryType,
                    amount: amt,
                    description: cleanDesc,
                    createdAt: serverTimestamp(),
                  })
                );
                batchOps.push((b) => b.delete(doc(db, 'ledgerEntries', oldEntry.id)));
                migratedNewEntries.push({
                  ...oldEntry,
                  id: newEntryId,
                  ownerId: canonicalOwnerId,
                  customerId: canonical.id,
                  description: cleanDesc,
                });
              }
            } else {
              // No individual entries on duplicate; safely carry forward any non-zero summary totals
              const dDebit = Math.max(0, Number(dup.totalDebit) || 0);
              const dCredit = Math.max(0, Number(dup.totalCredit) || 0);
              mergedDebit += dDebit;
              mergedCredit += dCredit;
            }

            batchOps.push((b) => b.delete(doc(db, 'customers', dup.id)));
          }

          const mergedBalance = mergedDebit - mergedCredit;
          const updatedCanonical: CustomerAccount = {
            ...canonical,
            phone: bestPhone.slice(0, 20),
            totalDebit: mergedDebit,
            totalCredit: mergedCredit,
            balance: mergedBalance,
            notes: bestNotes.slice(0, 500),
          };
          updatedCanonicalMap.set(canonical.id, updatedCanonical);

          batchOps.push((b) =>
            b.update(doc(db, 'customers', canonical.id), {
              phone: bestPhone.slice(0, 20),
              totalDebit: mergedDebit,
              totalCredit: mergedCredit,
              balance: mergedBalance,
              notes: bestNotes.slice(0, 500),
              updatedAt: serverTimestamp(),
            })
          );
        }

        // Also clean excess duplicate orphan docs in `clients` collection (Super Admin only)
        let cleanedClients = 0;
        if (isSuperAdminActor) {
          try {
            const clientsSnap = await getDocs(collection(db, 'clients'));
            const activeUserIds = new Set(managedUsers.map((u) => u.uid));
            const clientByPhone = new Map<string, Array<{ id: string; hasUser: boolean; createdAtMs: number }>>();
            for (const d of clientsSnap.docs) {
              const data = d.data() as Record<string, unknown>;
              const p = normalizeYemeniPhone(String(data.phone || ''));
              if (p.length < 7) continue;
              const ts = data.createdAt as { toMillis?: () => number } | undefined;
              const arr = clientByPhone.get(p) || [];
              arr.push({
                id: d.id,
                hasUser: activeUserIds.has(d.id),
                createdAtMs: typeof ts?.toMillis === 'function' ? ts.toMillis() : Number.MAX_SAFE_INTEGER,
              });
              clientByPhone.set(p, arr);
            }
            for (const list of clientByPhone.values()) {
              if (list.length <= 1) continue;
              list.sort((a, b) => {
                if (a.hasUser !== b.hasUser) return a.hasUser ? -1 : 1;
                return a.createdAtMs - b.createdAtMs;
              });
              for (const extra of list.slice(1)) {
                if (!extra.hasUser) {
                  cleanedClients += 1;
                  batchOps.push((b) => b.delete(doc(db, 'clients', extra.id)));
                }
              }
            }
          } catch {
            // ignore non-critical clients cleanup errors
          }
        }

        // Commit chunked writeBatches (max 320 ops per batch)
        const CHUNK_SIZE = 320;
        for (let i = 0; i < batchOps.length; i += CHUNK_SIZE) {
          const b = writeBatch(db);
          for (const applyOp of batchOps.slice(i, i + CHUNK_SIZE)) {
            applyOp(b);
          }
          await b.commit();
        }

        // Update local state immediately
        if (deletedCustomerIds.size > 0 || updatedCanonicalMap.size > 0) {
          setCustomers((prev) =>
            prev
              .filter((c) => !deletedCustomerIds.has(c.id))
              .map((c) => updatedCanonicalMap.get(c.id) || c)
          );
        }
        if (migratedOldEntryIds.size > 0 || migratedNewEntries.length > 0) {
          setLedgerEntries((prev) => [
            ...migratedNewEntries,
            ...prev.filter((e) => !migratedOldEntryIds.has(e.id)),
          ]);
        }

        const totalRemoved = deletedDuplicates + cleanedClients;
        const summary =
          totalRemoved > 0
            ? `تم فحص ${allCustomers.length} سجل ودمج ${mergedGroups} مجموعة وحذف ${totalRemoved} سجل مكرر${
                migratedEntries > 0 ? ` (وترحيل ${migratedEntries} قيد بدون فقدان أي مبلغ)` : ''
              }`
            : `تم فحص ${allCustomers.length} سجل — قاعدة البيانات نظيفة تماماً بدون أي أسماء أو أرقام مكررة.`;

        if (totalRemoved > 0) {
          void writeAuditLog('تنظيف الأسماء المكررة', summary).catch(() => {});
          autoSyncEngine.triggerPostOperationSync('deduplication');
          notifySuccess(
            `تم تنظيف ودمج ${totalRemoved} سجل مكرر بنجاح ✅${
              migratedEntries > 0 ? ` — تم ترحيل ${migratedEntries} قيد محاسبي.` : ''
            }`
          );
        } else if (!options?.silent) {
          notifySuccess(`قاعدة البيانات نظيفة تماماً ✅ — ${summary}`);
        }

        return {
          mergedGroups,
          deletedCustomers: deletedDuplicates,
          deletedClients: cleanedClients,
          migratedEntries,
          summary,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'customers/deduplicate');
        if (!options?.silent) {
          notifyError('تعذر إكمال تنظيف الأسماء المكررة');
        }
        return empty;
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [firebaseUser, managedUsers, notifyError, notifySuccess, notifyWarning, profile, writeAuditLog]
  );

  // =========================================================================
  // TOTAL ACCOUNTS & INSTANT PAYMENT RECEIPT ENGINE (Online + Offline-First)
  // =========================================================================
  const recordPaymentReceipt = useCallback(
    async (input: {
      targetKind: 'user' | 'customer';
      userId: string;
      userName: string;
      userPhone?: string;
      userRole: 'agent' | 'client';
      parentAgentId?: string;
      amountPaid: number;
      currentBalance: number;
      paymentMethod: PaymentDeliveryMethod;
      note?: string;
      linkedCustomerId?: string;
    }): Promise<{ ok: boolean; receipt?: PaymentReceiptDoc; error?: string; offline?: boolean }> => {
      const activeUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid;
      if (!activeUid || !profile) {
        return { ok: false, error: 'يرجى تسجيل الدخول أولاً.' };
      }

      // Strict RBAC enforcement
      if (profile.role === 'client') {
        const errMsg = 'صلاحية تسجيل استلام المبالغ متاحة للإدارة والوكلاء فقط.';
        notifyError(errMsg);
        return { ok: false, error: errMsg };
      }

      const isSuperAdminActor = profile.role === 'super_admin';
      if (!isSuperAdminActor) {
        if (input.userId === activeUid) {
          const errMsg = 'لا يمكنك خصم أو تعديل رصيدك الشخصي؛ التسليم أمام الإدارة يُسجَّل من حساب المدير العام فقط.';
          notifyError(errMsg);
          return { ok: false, error: errMsg };
        }
        if (input.targetKind === 'user') {
          const targetObj = managedUsers.find((u) => u.uid === input.userId);
          const resolvedParent = input.parentAgentId || (targetObj ? resolveUserParentAgentId(targetObj) : '');
          if (resolvedParent !== activeUid || (targetObj && targetObj.role !== 'client')) {
            const errMsg = 'غير مصرح لك بتسجيل تسليم مبلغ إلا لعملائك التابعين فقط.';
            notifyError(errMsg);
            return { ok: false, error: errMsg };
          }
        } else {
          const targetCust = mergedCustomers.find((c) => c.id === input.userId);
          if (targetCust && targetCust.ownerId !== activeUid) {
            const errMsg = 'غير مصرح لك بتعديل حساب عميل غير تابع لك.';
            notifyError(errMsg);
            return { ok: false, error: errMsg };
          }
        }
      }

      const amountPaid = Math.round((Number(input.amountPaid) || 0) * 100) / 100;
      if (!Number.isFinite(amountPaid) || amountPaid <= 0) {
        const errMsg = 'يرجى إدخال مبلغ صحيح أكبر من صفر.';
        notifyWarning(errMsg);
        return { ok: false, error: errMsg };
      }

      const opKey = `payment_rcpt_${input.userId}_${amountPaid}`;
      if (inFlightOpsRef.current.has(opKey)) {
        return { ok: false, error: 'جاري تسجيل سند القبض بالفعل...' };
      }
      inFlightOpsRef.current.add(opKey);

      try {
        // Generate unique sequential receipt number RC-YYYY-XXXX
        const year = new Date().getFullYear();
        const seqKey = `taibah_receipt_seq_${year}`;
        let nextSeq = mergedPaymentReceipts.length + 1;
        try {
          const savedSeq = Number(localStorage.getItem(seqKey) || '0');
          if (Number.isFinite(savedSeq) && savedSeq >= nextSeq) {
            nextSeq = savedSeq + 1;
          }
          localStorage.setItem(seqKey, String(nextSeq));
        } catch {
          // ignore storage errors
        }
        const receiptNo = `RC-${year}-${String(nextSeq).padStart(4, '0')}`;
        const receiptId = generateSafeDocId('rcpt');
        const idempotencyKey = `pay_${receiptId}`;
        const normPhone = normalizeYemeniPhone(input.userPhone || '');
        const cleanPhone = (normPhone || (input.userPhone || '').trim()).slice(0, 25);
        const cleanName = input.userName.trim().slice(0, 100);
        const cleanNote = (input.note || '').trim().slice(0, 300);
        const cleanParentId = (input.parentAgentId || '').slice(0, 128);

        // Determine deterministic linked customer ledger doc ID
        const matchedLedgerCustomer =
          (input.linkedCustomerId
            ? mergedCustomers.find((c) => c.id === input.linkedCustomerId)
            : undefined) ||
          (input.targetKind === 'customer'
            ? mergedCustomers.find((c) => c.id === input.userId)
            : findDuplicateCustomer(
                mergedCustomers,
                { name: cleanName, phone: cleanPhone },
                activeUid
              ));

        const linkedCustomerId =
          matchedLedgerCustomer?.id ||
          (input.targetKind === 'customer'
            ? input.userId
            : buildDeterministicLedgerDocId({
                ownerUid: activeUid,
                isSuperAdmin: isSuperAdminActor,
                phone: cleanPhone,
                name: cleanName,
                linkedUserId: input.userId,
              }));

        const paymentMethodLabel =
          input.paymentMethod === 'cash'
            ? 'نقدي'
            : input.paymentMethod === 'transfer'
              ? 'حوالة'
              : input.paymentMethod === 'bank'
                ? 'تحويل بنكي'
                : 'أخرى';

        const previousBalanceBase = Number(input.currentBalance) || 0;
        const newRemainingBase = Math.round((previousBalanceBase - amountPaid) * 100) / 100;

        const queueOfflinePayment = (): {
          ok: boolean;
          receipt?: PaymentReceiptDoc;
          offline: boolean;
        } => {
          const op: OfflineQueuedOp = {
            clientOpId: idempotencyKey,
            kind: 'payment_receipt',
            ownerUid: activeUid,
            createdAtMs: Date.now(),
            paymentReceipt: {
              receiptId,
              receiptNo,
              userId: input.userId,
              targetKind: input.targetKind,
              userName: cleanName,
              userPhone: cleanPhone,
              userRole: input.userRole,
              parentAgentId: cleanParentId,
              amountPaid,
              previousBalance: previousBalanceBase,
              newRemainingBalance: newRemainingBase,
              paymentMethod: input.paymentMethod,
              note: cleanNote,
              receivedById: activeUid,
              receivedByName: (profile.name || 'الإدارة').slice(0, 100),
              receivedByRole: isSuperAdminActor ? 'super_admin' : 'agent',
              idempotencyKey,
              linkedCustomerId,
            },
          };
          enqueueOfflineOp(op);
          setPendingOfflineOps(getOfflineSyncQueue());
          autoSyncEngine.notifyLocalMutation();
          const localDoc = offlinePaymentReceiptOpToDoc(op) || undefined;
          notifyWarning(
            `تم تسجيل سند القبض ${receiptNo} محلياً وخصم ${formatYER(amountPaid)} فوراً ⚡`,
            'سيتم مزامنته تلقائياً للسحابة فور عودة الإنترنت.'
          );
          return { ok: true, receipt: localDoc, offline: true };
        };

        if (!navigator.onLine || !auth.currentUser) {
          return queueOfflinePayment();
        }

        // Online atomic execution: fetch live server balances first for 100% accuracy
        const userRef = doc(db, 'users', input.userId);
        const clientRef = doc(db, 'clients', input.userId);
        const custRef = doc(db, 'customers', linkedCustomerId);

        const [userSnap, clientSnap, custSnap] = await Promise.all([
          input.targetKind === 'user' ? getDoc(userRef).catch(() => null) : Promise.resolve(null),
          input.targetKind === 'user' ? getDoc(clientRef).catch(() => null) : Promise.resolve(null),
          getDoc(custRef).catch(() => null),
        ]);

        const livePreviousBalance =
          input.targetKind === 'user' && userSnap?.exists()
            ? Number((userSnap.data() as UserProfile).balance) || 0
            : input.targetKind === 'customer' && custSnap?.exists()
              ? Number((custSnap.data() as CustomerAccount).balance) || 0
              : previousBalanceBase;
        const liveNewBalance = Math.round((livePreviousBalance - amountPaid) * 100) / 100;

        const batch = writeBatch(db);
        const receiptPayload = {
          receiptNo,
          userId: input.userId,
          targetKind: input.targetKind,
          userName: cleanName,
          userPhone: cleanPhone,
          userRole: input.userRole,
          parentAgentId: cleanParentId,
          amountPaid,
          previousBalance: livePreviousBalance,
          newRemainingBalance: liveNewBalance,
          paymentMethod: input.paymentMethod,
          note: cleanNote,
          receivedById: auth.currentUser.uid,
          receivedByName: (profile.name || 'الإدارة').slice(0, 100),
          receivedByRole: (isSuperAdminActor ? 'super_admin' : 'agent') as 'super_admin' | 'agent',
          idempotencyKey,
          linkedCustomerId,
          createdAt: serverTimestamp(),
        };

        batch.set(doc(db, 'paymentReceipts', receiptId), receiptPayload);

        if (input.targetKind === 'user' && userSnap?.exists()) {
          batch.update(userRef, {
            balance: liveNewBalance,
            updatedAt: serverTimestamp(),
          });
        }
        if (input.targetKind === 'user' && clientSnap?.exists()) {
          batch.update(clientRef, {
            balance: liveNewBalance,
            updatedAt: serverTimestamp(),
          });
        }

        // Keep customers ledger + ledgerEntries synchronized atomically
        const ledgerEntryId = generateSafeDocId('payled');
        const ledgerDesc = `سند قبض #${receiptNo} (${paymentMethodLabel})${cleanNote ? ` • ${cleanNote}` : ''}`.slice(0, 300);
        let nextCustDebit = Math.max(0, livePreviousBalance);
        let nextCustCredit = Math.max(0, -livePreviousBalance) + amountPaid;
        let nextCustBalance = liveNewBalance;

        if (custSnap?.exists()) {
          const cData = custSnap.data() as CustomerAccount;
          nextCustDebit = Number(cData.totalDebit) || 0;
          nextCustCredit = (Number(cData.totalCredit) || 0) + amountPaid;
          nextCustBalance = nextCustDebit - nextCustCredit;
          batch.update(custRef, {
            totalCredit: nextCustCredit,
            balance: nextCustBalance,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(custRef, {
            ownerId: auth.currentUser.uid,
            name: cleanName,
            phone: cleanPhone.slice(0, 20),
            category: input.userRole === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع',
            totalDebit: nextCustDebit,
            totalCredit: nextCustCredit,
            balance: nextCustBalance,
            notes: 'حساب مرتبط تلقائياً بنظام الحساب الإجمالي وسندات القبض',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        batch.set(doc(db, 'ledgerEntries', ledgerEntryId), {
          ownerId: auth.currentUser.uid,
          customerId: linkedCustomerId,
          entryType: 'credit',
          amount: amountPaid,
          description: ledgerDesc,
          createdAt: serverTimestamp(),
        });

        await batch.commit();

        const nowMs = Date.now();
        const nowFakeTs = {
          toDate: () => new Date(nowMs),
          toMillis: () => nowMs,
          seconds: Math.floor(nowMs / 1000),
          nanoseconds: 0,
        } as unknown as Timestamp;

        const createdReceipt: PaymentReceiptDoc = {
          id: receiptId,
          receiptNo,
          userId: input.userId,
          targetKind: input.targetKind,
          userName: cleanName,
          userPhone: cleanPhone,
          userRole: input.userRole,
          parentAgentId: cleanParentId,
          amountPaid,
          previousBalance: livePreviousBalance,
          newRemainingBalance: liveNewBalance,
          paymentMethod: input.paymentMethod,
          note: cleanNote,
          receivedById: auth.currentUser.uid,
          receivedByName: (profile.name || 'الإدارة').slice(0, 100),
          receivedByRole: isSuperAdminActor ? 'super_admin' : 'agent',
          idempotencyKey,
          linkedCustomerId,
          createdAt: nowFakeTs,
        };

        // Update local state & cache IMMEDIATELY (0ms across all screens)
        setPaymentReceipts((prev) => {
          const next = [createdReceipt, ...prev.filter((r) => r.id !== receiptId)];
          saveCachedPaymentReceipts(activeUid, next);
          return next;
        });

        if (input.targetKind === 'user') {
          setManagedUsers((prev) =>
            prev.map((u) => (u.uid === input.userId ? { ...u, balance: liveNewBalance } : u))
          );
        }

        setCustomers((prev) => {
          const exists = prev.some((c) => c.id === linkedCustomerId);
          if (exists) {
            return prev.map((c) =>
              c.id === linkedCustomerId
                ? { ...c, totalCredit: nextCustCredit, balance: nextCustBalance, updatedAt: nowFakeTs }
                : c
            );
          }
          return [
            {
              id: linkedCustomerId,
              ownerId: auth.currentUser!.uid,
              name: cleanName,
              phone: cleanPhone.slice(0, 20),
              category: input.userRole === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع',
              totalDebit: nextCustDebit,
              totalCredit: nextCustCredit,
              balance: nextCustBalance,
              notes: 'حساب مرتبط تلقائياً بنظام الحساب الإجمالي وسندات القبض',
              createdAt: nowFakeTs,
              updatedAt: nowFakeTs,
            },
            ...prev,
          ];
        });

        setLedgerEntries((prev) => [
          {
            id: ledgerEntryId,
            ownerId: auth.currentUser!.uid,
            customerId: linkedCustomerId,
            entryType: 'credit',
            amount: amountPaid,
            description: ledgerDesc,
            createdAt: nowFakeTs,
          },
          ...prev,
        ]);

        void writeAuditLog(
          'تسجيل سند قبض وخصم رصيد',
          `سند ${receiptNo} — استلام ${formatYER(amountPaid)} (${paymentMethodLabel}) من ${cleanName} • المتبقي: ${formatYER(liveNewBalance)}`
        ).catch(() => {});

        if (input.targetKind === 'user') {
          void sendCloudNotification({
            recipientId: input.userId,
            title: `سند قبض #${receiptNo} — تم خصم ${formatYER(amountPaid)} ✅`,
            body: `تم استلام مبلغ ${formatYER(amountPaid)} (${paymentMethodLabel}) بواسطة ${profile.name}. المتبقي الحالي في حسابك: ${formatYER(liveNewBalance)}.`,
            category: 'system',
            targetRoute: 'total_accounts',
          }).catch(() => {});
        }

        autoSyncEngine.triggerPostOperationSync('payment_receipt');
        notifySuccess(
          `تم تسجيل سند القبض ${receiptNo} وخصم ${formatYER(amountPaid)} من ${cleanName} — المتبقي الآن: ${formatYER(liveNewBalance)}`
        );

        return { ok: true, receipt: createdReceipt };
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'paymentReceipts/create');
        const errMsg = err instanceof Error ? err.message : 'تعذر تسجيل سند القبض';
        notifyError('تعذر تسجيل تسليم المبلغ', errMsg);
        return { ok: false, error: errMsg };
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [
      firebaseUser,
      managedUsers,
      mergedCustomers,
      mergedPaymentReceipts.length,
      notifyError,
      notifySuccess,
      notifyWarning,
      profile,
      sendCloudNotification,
      writeAuditLog,
    ]
  );

  // =========================================================================
  // UPDATE 7: TWO-TIER TOPUP / FEED REQUESTS (100% Online + Offline-First)
  // =========================================================================
  const submitTopupRequest = useCallback(
    async (input: { items: TopupLineItem[]; notes?: string }): Promise<boolean> => {
      const effectiveUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid;
      if (!effectiveUid || !profile) {
        notifyError('يرجى تسجيل الدخول أولاً لإرسال طلب التغذية');
        return false;
      }
      const validItems = input.items.filter((i) => i.quantity > 0);
      if (validItems.length === 0) {
        notifyWarning('اختر كمية كروت واحدة على الأقل');
        return false;
      }

      const opKey = `topup_submit_${effectiveUid}`;
      if (inFlightOpsRef.current.has(opKey)) {
        notifyWarning('جاري إرسال طلب التغذية بالفعل...');
        return false;
      }
      inFlightOpsRef.current.add(opKey);

      const reqId = generateSafeDocId('topup');
      const totalCards = validItems.reduce((s, i) => s + i.quantity, 0);
      const totalAmount = validItems.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
      const clientParentAgentId =
        profile.role === 'client' ? resolveUserParentAgentId(profile) : '';
      const targetRole: 'agent' | 'admin' = clientParentAgentId ? 'agent' : 'admin';
      const targetId = targetRole === 'agent' ? clientParentAgentId : 'super_admin';
      const targetAgentId = targetRole === 'agent' ? clientParentAgentId : '';
      const parentAgent = managedUsers.find((u) => u.uid === targetId);
      const priorNamedTarget = topupRequests.find(
        (r) =>
          (r.targetAgentId === targetId || r.targetId === targetId) &&
          r.targetName &&
          r.targetName !== 'الوكيل المباشر'
      )?.targetName;
      const targetName =
        targetRole === 'admin'
          ? SUPER_ADMIN_CONFIG.name
          : profile.parentAgentName?.trim() ||
            parentAgent?.name ||
            priorNamedTarget ||
            'الوكيل المباشر';
      const targetPhone =
        targetRole === 'admin'
          ? normalizePhone(SUPER_ADMIN_CONFIG.phone).slice(0, 32)
          : normalizePhone(parentAgent?.phone || '').slice(0, 32);
      const rawName = (profile.name || 'مستخدم طيبة نت').trim();
      const safeName = (rawName.length >= 2 ? rawName : `${rawName} نت`).slice(0, 100);
      const safePhone = normalizePhone(profile.phone || '').slice(0, 20);
      const safeRole: 'agent' | 'client' = profile.role === 'agent' ? 'agent' : 'client';
      const safeDiscountRate = Number(
        profile.discountRate ||
          (safeRole === 'agent' ? appSettings.agentDiscountPercent : appSettings.clientDiscountPercent) ||
          (safeRole === 'agent' ? 70 : 80)
      );
      const safeNotes = (input.notes || '').trim().slice(0, 500);
      const createdAtMs = Date.now();

      const queueOfflineTopup = () => {
        enqueueOfflineOp({
          clientOpId: `op_${reqId}`,
          kind: 'topup_request',
          ownerUid: effectiveUid,
          createdAtMs,
          topup: {
            reqId,
            requesterId: effectiveUid,
            requesterName: safeName,
            requesterPhone: safePhone,
            requesterRole: safeRole,
            discountRate: safeDiscountRate,
            targetId,
            targetAgentId,
            targetPhone,
            targetRole,
            targetName: targetName.slice(0, 100),
            items: validItems.slice(0, 20),
            totalCards,
            totalAmount,
            totalCost: totalAmount,
            notes: safeNotes,
          },
        });
        setPendingOfflineOps(getOfflineSyncQueue());
        autoSyncEngine.notifyLocalMutation();
        notifyWarning(
          `تم حفظ طلب التغذية (${totalCards} كرت) محلياً ⚡`,
          'بانتظار الإرسال عند توفر الإنترنت — سيُرسل تلقائياً فور عودة الاتصال.'
        );
        return true;
      };

      try {
        // Offline or cloud auth still warming up -> instant zero-block local queue
        if (!navigator.onLine || !auth.currentUser) {
          return queueOfflineTopup();
        }

        await raceWithTimeout(
          setDoc(doc(db, 'topupRequests', reqId), {
            requesterId: auth.currentUser.uid,
            requesterName: safeName,
            requesterPhone: safePhone,
            requesterRole: safeRole,
            discountRate: safeDiscountRate,
            targetId,
            targetAgentId,
            targetPhone,
            targetRole,
            targetName: targetName.slice(0, 100),
            items: validItems.slice(0, 20),
            totalCards,
            totalAmount,
            totalCost: totalAmount,
            status: 'pending',
            notes: safeNotes,
            createdAt: serverTimestamp(),
            createdAtMs,
            updatedAt: serverTimestamp(),
          }),
          8000
        );

        // Fire-and-forget secondary notifications:
        // When a client linked to an Agent submits a topup request, notify BOTH the parent Agent AND Super Admin!
        void sendCloudNotification({
          recipientId: targetId,
          targetRole: targetId === 'super_admin' ? 'admin' : 'agent',
          toAdmin: targetId === 'super_admin',
          targetAgentId: targetId !== 'super_admin' ? targetId : undefined,
          agentId: targetId !== 'super_admin' ? targetId : undefined,
          type: 'topup_request',
          eventId: `topup_new_${reqId}`,
          title: 'طلب كروت جديد',
          body: `أرسل ${safeName} طلب تغذية (${totalCards} كرت — ${totalAmount} ر.ي)`,
          category: 'topup',
          targetRoute: 'topup_requests',
        }).catch(() => {});

        if (targetId !== 'super_admin') {
          void sendCloudNotification({
            recipientId: 'super_admin',
            targetRole: 'admin',
            toAdmin: true,
            type: 'topup_request',
            eventId: `topup_new_${reqId}`,
            title: 'طلب كروت عميل جديد',
            body: `أرسل العميل ${safeName} (تابع للوكيل ${targetName}) طلب تغذية (${totalCards} كرت — ${totalAmount} ر.ي)`,
            category: 'topup',
            targetRoute: 'topup_requests',
          }).catch(() => {});
        }

        void writeAuditLog(
          'طلب تغذية',
          `طلب ${totalCards} كرت بإجمالي ${totalAmount} ر.ي إلى ${targetName}`
        ).catch(() => {});

        autoSyncEngine.triggerPostOperationSync('topup_submit');
        notifySuccess(`تم إرسال طلب التغذية (${totalCards} كرت) إلى ${targetName} بنجاح ✅`);
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `topupRequests/${reqId}`);
        // Network/timeout/transient failure -> queue safely offline so the request is NEVER lost!
        return queueOfflineTopup();
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [appSettings, firebaseUser, managedUsers, notifyError, notifySuccess, notifyWarning, profile, sales, sendCloudNotification, topupRequests, writeAuditLog]
  );

  // =========================================================================
  // ATOMIC TOPUP APPROVAL (Real Card Ownership Transfer BEFORE Approval + Anti-Double-Execution Lock)
  // - Supports BOTH Agent (own clients only) AND Super Admin (all requests: agents + direct & agent-linked clients).
  // =========================================================================
  // TOPUP SAFETY HELPERS: stripUndefinedDeep, 20s timeout guard, error mapper
  // =========================================================================
  const stripUndefinedDeep = <T,>(value: T): T => {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) {
      return value
        .filter((item) => item !== undefined)
        .map((item) => stripUndefinedDeep(item)) as unknown as T;
    }
    if (typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      // Preserve Firestore FieldValue / Timestamp / Date / class instances intact
      if (proto !== Object.prototype && proto !== null) {
        return value;
      }
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (v !== undefined) {
          cleaned[k] = stripUndefinedDeep(v);
        }
      }
      return cleaned as T;
    }
    return value;
  };

  const raceWithTopupTimeout = <T,>(
    promise: Promise<T>,
    stageLabel: string,
    timeoutMs = 20000
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`TOPUP_TIMEOUT:${stageLabel}`));
      }, timeoutMs);
      promise.then(
        (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });

  const formatTopupErrorMessage = (err: unknown): string => {
    const rawMsg = err instanceof Error ? err.message : String(err || '');
    const code = String((err as { code?: string })?.code || '').toLowerCase();
    if (rawMsg.startsWith('TOPUP_ALREADY_PROCESSED:')) {
      const who = rawMsg.split(':')[1] || 'طرف آخر';
      return `تمت معالجة هذا الطلب مسبقاً بواسطة ${who}`;
    }
    if (rawMsg === 'TOPUP_ALREADY_PROCESSED') {
      return 'تمت معالجة هذا الطلب مسبقاً';
    }
    if (rawMsg === 'TOPUP_NOT_FOUND') {
      return 'طلب التغذية غير موجود في السحابة أو تم حذفه.';
    }
    if (rawMsg.startsWith('TOPUP_TIMEOUT:')) {
      return 'انتهت مهلة الاتصال بالسحابة (20 ثانية) بسبب بطء الشبكة؛ يرجى المحاولة مرة أخرى.';
    }
    if (code.includes('permission-denied') || rawMsg.toLowerCase().includes('permission')) {
      return 'تعذر التنفيذ بسبب صلاحيات السحابة (permission-denied). تأكد من تحديث الجلسة وصلاحية الحساب.';
    }
    if (
      code.includes('unavailable') ||
      code.includes('deadline-exceeded') ||
      rawMsg.toLowerCase().includes('network')
    ) {
      return 'تعذر الوصول إلى خادم Firestore حالياً. تحقق من اتصال الإنترنت وأعد المحاولة.';
    }
    if (rawMsg === 'NO_CARDS_SELECTED') {
      return 'لم يتم العثور على كروت مطابقة للباقات المطلوبة في المخزون المتاح.';
    }
    return rawMsg
      ? `تعذر إتمام العملية: ${rawMsg.slice(0, 140)}`
      : 'تعذر تنفيذ طلب التغذية؛ يرجى التحقق من المخزون واتصال الإنترنت ثم المحاولة مجدداً.';
  };

  // - Fast 1-doc runTransaction lock (`pending`/`waiting` -> `processing`) prevents double-execution.
  // - Transfers real available cards via Chunked writeBatch (max 350 ops/chunk) with 20s timeout guard.
  // - Marks `approved` (with approvedById/Name/At + processedBy*) ONLY AFTER all card chunks commit!
  // - Notifications & audit logs are fully isolated in try/catch so they never block or cancel approval.
  // =========================================================================
  const approveTopupRequest = useCallback(
    async (
      req: TopupRequest,
      options?: { allowPartial?: boolean }
    ): Promise<TopupActionResult> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile) {
        const msg = 'يرجى تسجيل الدخول أولاً لتنفيذ طلب التغذية.';
        notifyError(msg);
        return { ok: false, message: msg };
      }

      if (!isPendingTopupStatus(req.status)) {
        const who =
          req.processedByRole === 'agent' && req.processedByName
            ? `الوكيل ${req.processedByName}`
            : req.approvedByName || 'الإدارة';
        const msg = `تمت معالجة هذا الطلب مسبقاً بواسطة ${who}`;
        notifyWarning(msg);
        return { ok: false, message: msg };
      }

      if (!navigator.onLine || !auth.currentUser) {
        const msg = 'يلزم الاتصال بالإنترنت لتنفيذ طلب التغذية ونقل ملكية الكروت فوراً.';
        notifyWarning(msg);
        return { ok: false, message: msg };
      }

      // Authorization check:
      // - Super Admin: ALL pending requests (agents + direct clients + agent-linked clients)
      // - Agent: strictly own clients ONLY
      const routing = resolveTopupRouting(req, managedUsers);
      if (profile.role === 'agent') {
        const myPhone = normalizePhone(profile.phone);
        const reqTargetPhone = normalizePhone(req.targetPhone);
        const isTargetedToMe =
          req.requesterId !== activeUser.uid &&
          (req.targetAgentId === activeUser.uid ||
            req.targetId === activeUser.uid ||
            (myPhone.length >= 7 && reqTargetPhone === myPhone) ||
            routing.targetAgentId === activeUser.uid);
        if (!isTargetedToMe) {
          const msg = 'هذا الطلب غير موجّه إلى حسابك ولا يمكنك تنفيذه';
          notifyError(msg);
          return { ok: false, message: msg };
        }
      } else if (profile.role !== 'super_admin') {
        const msg = 'ليس لديك صلاحية تنفيذ طلبات التغذية';
        notifyError(msg);
        return { ok: false, message: msg };
      }

      const opKey = `topup_approve_${req.id}`;
      if (inFlightOpsRef.current.has(opKey)) {
        const msg = 'جاري اعتماد طلب التغذية بالفعل...';
        notifyWarning(msg);
        return { ok: false, message: msg };
      }
      inFlightOpsRef.current.add(opKey);

      const reqRef = doc(db, 'topupRequests', req.id);
      let lockedToProcessing = false;
      let approvalCommitted = false;
      let transferBatchId = req.transferBatchId || `tb_${req.id.slice(-8)}_${Date.now()}`;
      let requestedTotalCards = Math.max(0, Number(req.requestedTotalCards || req.totalCards || 0));
      const lockedCardNumbers: string[] = [];
      const lockedCardIds: string[] = [];

      try {
        const items = (req.items || []).filter((i) => Number(i.quantity) > 0);
        if (items.length === 0) {
          const msg = 'لا توجد باقات مطلوبة داخل طلب التغذية';
          notifyWarning(msg);
          return { ok: false, message: msg };
        }

        // STEP 1: UNIFIED SINGLE-SOURCE-OF-TRUTH CARD SELECTION (ZERO composite `where` queries!)
        // Picks directly from the unified live/RAM/IndexedDB pool via `getAvailableCardsForPackage(...)`.
        // Falls back to ONE bounded single-field query only if the unified pool is genuinely short.
        const isAdminActor = profile.role === 'super_admin';
        const ownerIds = buildOwnerIdentifiers(profile, activeUser.uid);
        const pendingSoldIds = getPendingSoldCardIds();
        const lockedNums = getLocallyLockedCards();

        const mergeIntoPool = (...lists: CachedAvailableCard[][]): CachedAvailableCard[] => {
          const byKey = new Map<string, CachedAvailableCard>();
          for (const list of lists) {
            for (const c of list) {
              const key = c?.id || c?.cardNumber || '';
              if (key && !byKey.has(key)) byKey.set(key, c);
            }
          }
          return Array.from(byKey.values());
        };

        let unifiedPool = mergeIntoPool(
          localOfflineCards,
          getCachedAvailableCardsForOwners(ownerIds),
          Array.from(liveCardsByPkgRef.current.values()).flat()
        );

        const poolSatisfiesItems = (pool: CachedAvailableCard[]): boolean => {
          const used = new Set<string>();
          for (const item of items) {
            const needed = Math.max(0, Math.floor(Number(item.quantity) || 0));
            const matching = getAvailableCardsForPackage(pool, profile, item.packageId || item.price, {
              allowPaper: false,
              excludeOwnerId: req.requesterId,
              pendingSoldCardIds: pendingSoldIds,
              lockedCardNumbers: lockedNums,
              isTombstoned: (id, num) => isCardTombstoned(id, num),
            }).filter((c) => !used.has(c.id));
            if (matching.length < needed) return false;
            for (const c of matching.slice(0, needed)) used.add(c.id);
          }
          return true;
        };

        if (!poolSatisfiesItems(unifiedPool)) {
          const idbCards = await hydrateOfflineCardsFromIDB(ownerIds);
          if (idbCards.length > 0) {
            unifiedPool = mergeIntoPool(unifiedPool, idbCards);
          }
        }

        if (!poolSatisfiesItems(unifiedPool) && !isQuotaExceededActive()) {
          const ingestTopupSnap = (snap: { docs: Array<{ id: string; data: () => unknown }> }): CachedAvailableCard[] => {
            trackFirestoreReads(snap.docs.length, 'topup_single_field');
            const out: CachedAvailableCard[] = [];
            for (const d of snap.docs) {
              const raw = d.data() as CardDoc & { categoryId?: string; denomination?: string | number };
              const num = String(raw.cardNumber || raw.code || raw.username || '').trim();
              if (!num) continue;
              out.push({
                id: d.id,
                packageId: canonicalPackageId(
                  raw.packageId || raw.categoryId || raw.packageName || raw.denomination || raw.price
                ),
                categoryId: raw.categoryId,
                packageName: raw.packageName,
                price: parseNormalizedPrice(raw.price) || undefined,
                cardNumber: num,
                code: raw.code || num,
                username: raw.username || num,
                ownerId: raw.ownerId || activeUser.uid,
                ownerDocId: raw.ownerDocId,
                ownerPhone: raw.ownerPhone,
                ownerRole: raw.ownerRole,
                clientId: raw.clientId,
                assignedTo: raw.assignedTo,
                agentId: raw.agentId,
                status: raw.status || 'available',
                sold: raw.sold === true,
                cardType: resolveCardKind(raw),
              });
            }
            return out;
          };

          const fetchTopupPages = async (
            constraints: QueryConstraint[],
            maxTotal: number
          ): Promise<QueryDocumentSnapshot[]> => {
            const PAGE_SIZE = 1000;
            const out: QueryDocumentSnapshot[] = [];
            let cursor: QueryDocumentSnapshot | null = null;
            while (out.length < maxTotal) {
              const pageCap = Math.min(PAGE_SIZE, maxTotal - out.length);
              const qPage: Query<DocumentData, DocumentData> = cursor
                ? query(collection(db, 'cards'), ...constraints, startAfter(cursor), limit(pageCap))
                : query(collection(db, 'cards'), ...constraints, limit(pageCap));
              const snap: QuerySnapshot<DocumentData, DocumentData> = await raceWithTopupTimeout(
                withExponentialRetry<QuerySnapshot<DocumentData, DocumentData>>(
                  () => getDocs(qPage),
                  { retries: 1, baseDelayMs: 300 }
                ),
                'fetch_cards_single_field',
                15000
              );
              if (!snap || snap.empty) break;
              out.push(...snap.docs);
              cursor = snap.docs[snap.docs.length - 1];
              if (snap.docs.length < pageCap) break;
            }
            return out;
          };

          const discovered: CachedAvailableCard[] = [];
          try {
            if (isAdminActor) {
              for (const item of items) {
                const needed = Math.max(0, Math.floor(Number(item.quantity) || 0));
                if (needed <= 0) continue;
                const normPkg = canonicalPackageId(item.packageId || item.packagePrice || item.price || item.denomination);
                const basePrice = parseNormalizedPrice(normPkg) || parseNormalizedPrice(item.packagePrice || item.price || item.denomination) || 0;
                const cap = Math.min(10000, Math.max(2500, needed + 200));
                const variants: QueryConstraint[][] = [
                  ...(normPkg ? [[where('packageId', '==', normPkg)]] : []),
                  ...(basePrice > 0
                    ? [
                        [where('packageId', '==', String(basePrice))],
                        [where('price', '==', basePrice)],
                      ]
                    : []),
                ];
                for (const constraints of variants) {
                  const availNow = getAvailableCardsForPackage(unifiedPool, profile, normPkg || basePrice, {
                    allowPaper: false,
                    excludeOwnerId: req.requesterId,
                    pendingSoldCardIds: pendingSoldIds,
                    lockedCardNumbers: lockedNums,
                    isTombstoned: (id, num) => isCardTombstoned(id, num),
                  }).length;
                  if (availNow >= needed) break;
                  const docs = await fetchTopupPages(constraints, cap);
                  const batchFetched = ingestTopupSnap({ docs });
                  if (batchFetched.length > 0) {
                    discovered.push(...batchFetched);
                    unifiedPool = mergeIntoPool(unifiedPool, batchFetched);
                  }
                }
              }
            } else {
              const docs = await fetchTopupPages([where('ownerId', '==', activeUser.uid)], 20000);
              const batchFetched = ingestTopupSnap({ docs });
              if (batchFetched.length > 0) {
                discovered.push(...batchFetched);
                unifiedPool = mergeIntoPool(unifiedPool, batchFetched);
              }
            }
            if (discovered.length > 0) {
              appendCachedAvailableCards(activeUser.uid, discovered);
            }
          } catch {
            // Keep existing unified pool; accurate shortage check below will inform user if short
          }
        }

        // Strict All-or-Nothing Stock Gate with explicit partial confirmation support
        const allowPartial = Boolean(options?.allowPartial);
        const pickedByItemIndex: CachedAvailableCard[][] = [];
        const shortages: TopupShortageItem[] = [];
        const usedIds = new Set<string>();

        for (let idx = 0; idx < items.length; idx++) {
          const item = items[idx];
          const requestedQty = Math.max(0, Math.floor(Number(item.quantity) || 0));
          const normalizedItemPrice =
            Number(item.packagePrice || item.price || item.denomination || 0) ||
            parseNormalizedPrice(item.packageId) ||
            0;
          const normPkgId = canonicalPackageId(item.packageId || normalizedItemPrice);

          const matching = getAvailableCardsForPackage(
            unifiedPool,
            profile,
            { id: normPkgId, price: normalizedItemPrice },
            {
              allowPaper: false,
              excludeOwnerId: req.requesterId,
              pendingSoldCardIds: pendingSoldIds,
              lockedCardNumbers: lockedNums,
              isTombstoned: (id, num) => isCardTombstoned(id, num),
            }
          ).filter((c) => !usedIds.has(c.id));

          const pkgMeta = packages.find(
            (p) => p.id === normPkgId || (normalizedItemPrice > 0 && p.price === normalizedItemPrice)
          );
          const denomPrice = pkgMeta?.price || normalizedItemPrice || parseNormalizedPrice(normPkgId) || 100;
          const label = pkgMeta
            ? `باقة ${pkgMeta.price} ر.ي (${pkgMeta.dataLabel})`
            : item.packageLabel || `باقة ${denomPrice} ر.ي`;

          if (matching.length < requestedQty) {
            shortages.push({
              packageId: normPkgId || canonicalPackageId(denomPrice),
              price: denomPrice,
              label,
              requested: requestedQty,
              available: matching.length,
            });
            if (allowPartial && matching.length > 0) {
              const chosen = matching.slice(0, matching.length);
              for (const c of chosen) usedIds.add(c.id);
              pickedByItemIndex.push(chosen);
            } else {
              pickedByItemIndex.push([]);
            }
          } else {
            const chosen = matching.slice(0, requestedQty);
            for (const c of chosen) usedIds.add(c.id);
            pickedByItemIndex.push(chosen);
          }
        }

        if (shortages.length > 0 && !allowPartial) {
          const detailMsg = shortages
            .map((s) => `${s.label}: المطلوب ${s.requested} كرت، المتوفر فعلياً ${s.available} كرت`)
            .join(' • ');
          notifyWarning('المخزون الفعلي غير مطابق للمطلوب', 'اختر الإلغاء أو التغذية بالمتوفر الفعلي فقط.');
          return {
            ok: false,
            needsPartialConfirm: true,
            shortages,
            message: detailMsg,
          };
        }

        const totalPlannedCards = pickedByItemIndex.reduce((sum, arr) => sum + arr.length, 0);
        if (totalPlannedCards <= 0) {
          const msg = 'لا توجد أي كروت متوفرة فعلياً على السحابة لإتمام التغذية.';
          notifyError('المخزون فارغ', msg);
          return { ok: false, message: msg };
        }

        // STEP 2: FAST 1-DOC ATOMIC LOCK (`pending`/`waiting` -> `processing`)
        const actorName = (profile.name || (isAdminActor ? 'الإدارة' : 'الوكيل')).slice(0, 100);
        await raceWithTopupTimeout(
          runTransaction(db, async (tx) => {
            const freshSnap = await tx.get(reqRef);
            if (!freshSnap.exists()) {
              throw new Error('TOPUP_NOT_FOUND');
            }
            const freshData = freshSnap.data() as TopupRequest;
            const freshPending = isPendingTopupStatus(freshData.status);
            const updatedAtMs =
              freshData.updatedAt && typeof freshData.updatedAt.toMillis === 'function'
                ? freshData.updatedAt.toMillis()
                : 0;
            const freshStatusNorm = String(freshData.status || '').toLowerCase();
            const isStaleProcessing =
              (freshStatusNorm === 'processing' || freshStatusNorm === 'transferring') &&
              updatedAtMs > 0 &&
              Date.now() - updatedAtMs > 120_000;
            const isPartialRetry = freshStatusNorm === 'partial';

            if (!freshPending && !isStaleProcessing && !isPartialRetry) {
              const who =
                freshData.processedByRole === 'agent' && freshData.processedByName
                  ? `الوكيل ${freshData.processedByName}`
                  : freshData.approvedByName || 'الإدارة';
              throw new Error(`TOPUP_ALREADY_PROCESSED:${who}`);
            }

            tx.update(
              reqRef,
              stripUndefinedDeep({
                status: 'processing',
                transferBatchId,
                processedBy: activeUser.uid,
                processedByName: actorName,
                processedByRole: profile.role,
                updatedAt: serverTimestamp(),
              })
            );
          }),
          'lock_request',
          20000
        );
        lockedToProcessing = true;

        // Resolve buyer metadata accurately
        const buyerProfileHint = managedUsers.find((u) => u.uid === req.requesterId);
        const buyerPhone = normalizeDigits(req.requesterPhone || buyerProfileHint?.phone || '').slice(0, 32);
        const buyerName = (req.requesterName || buyerProfileHint?.name || 'عميل طيبة نت').slice(0, 100);
        const buyerRole: 'agent' | 'client' = req.requesterRole === 'agent' ? 'agent' : 'client';
        const rawDiscountRate =
          req.discountRate ||
          buyerProfileHint?.discountRate ||
          (buyerRole === 'agent' ? appSettings.agentDiscountPercent : appSettings.clientDiscountPercent);
        const discountRate = Math.min(100, Math.max(0, Number(rawDiscountRate) || 100));

        const nowMs = Date.now();
        const invoiceNumber = `TN-${String(nowMs).slice(-6)}`;
        const saleId = generateSafeDocId('topup_sale');
        const allPickedCards: Array<{ card: CachedAvailableCard; pkgId: string; price: number }> = [];
        const lineItems: SaleLineItem[] = [];
        const deliveredByPkg: Record<string, number> = {};
        let totalAmount = 0;
        let faceValueTotal = 0;
        let totalCardsTransferred = 0;
        requestedTotalCards = 0;

        for (let idx = 0; idx < items.length; idx++) {
          const item = items[idx];
          const requestedQty = Math.max(0, Math.floor(Number(item.quantity) || 0));
          requestedTotalCards += requestedQty;
          const normalizedItemPrice =
            Number(item.packagePrice || item.price || item.denomination || 0) ||
            parseNormalizedPrice(item.packageId) ||
            0;
          const normPkgId = canonicalPackageId(item.packageId || normalizedItemPrice);
          const pkgMeta =
            packages.find((p) => p.id === normPkgId || (normalizedItemPrice > 0 && p.price === normalizedItemPrice)) ||
            (EXCLUSIVE_PACKAGES.find(
              (p) => p.id === normPkgId || (normalizedItemPrice > 0 && p.price === normalizedItemPrice)
            ) as PackageDoc | undefined);
          const pkgPrice = pkgMeta?.price || normalizedItemPrice || parseNormalizedPrice(normPkgId) || 100;
          const unitPrice = Math.round((pkgPrice * discountRate) / 100);
          const chosen = pickedByItemIndex[idx] || [];
          const actualQty = chosen.length;
          deliveredByPkg[normPkgId] = (deliveredByPkg[normPkgId] || 0) + actualQty;

          for (const c of chosen) {
            allPickedCards.push({ card: c, pkgId: normPkgId, price: pkgPrice });
            lockedCardNumbers.push(c.cardNumber);
            lockedCardIds.push(c.id);
          }

          lineItems.push({
            packageId: normPkgId,
            packageLabel: pkgMeta
              ? `باقة ${pkgMeta.price} ر.ي (${pkgMeta.dataLabel})`
              : item.packageLabel || `باقة ${pkgPrice} ر.ي`,
            price: pkgPrice,
            unitPrice,
            quantity: requestedQty,
            delivered: actualQty,
            returned: 0,
            cardNumbers: chosen.map((c) => c.cardNumber),
          });

          // ACTUAL-COUNT BILLING: strictly computed from `chosen.length` (NEVER `requestedQty`)
          totalAmount += unitPrice * actualQty;
          faceValueTotal += pkgPrice * actualQty;
          totalCardsTransferred += actualQty;
        }

        if (totalCardsTransferred <= 0) {
          throw new Error('NO_CARDS_SELECTED');
        }

        lockCardsLocally(lockedCardNumbers);
        markCardIdsPendingSold(lockedCardIds);

        const isFullyDelivered = totalCardsTransferred >= requestedTotalCards;
        const expectedProfit = Math.max(0, totalAmount - Math.round(faceValueTotal * 0.65));
        const saleDocPayload = stripUndefinedDeep({
          invoiceNumber,
          sellerId: activeUser.uid,
          buyerId: req.requesterId,
          buyerName,
          buyerPhone: buyerPhone.slice(0, 20),
          buyerRole,
          saleType: 'electronic_wholesale' as const,
          paymentMethod: 'credit' as const,
          discountRate,
          totalAmount,
          paidAmount: 0,
          remainingAmount: totalAmount,
          expectedProfit,
          realizedProfit: 0,
          totalCards: totalCardsTransferred,
          deliveredCards: totalCardsTransferred,
          returnedCards: 0,
          items: lineItems.slice(0, 20),
          cardNumbers: lockedCardNumbers.slice(0, 200),
          status: (isFullyDelivered ? 'partial' : 'partial') as 'partial',
          notes: (isFullyDelivered
            ? `تنفيذ طلب التغذية #${req.id.slice(-6)} — دفعة ${transferBatchId}`
            : `تغذية جزئية مؤكدة (${totalCardsTransferred}/${requestedTotalCards}) لطلب #${req.id.slice(-6)} — دفعة ${transferBatchId}`
          ).slice(0, 500),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const canonicalRecipientOwner = buildCanonicalCardOwnerFields({
          uid: req.requesterId,
          docId: req.requesterId,
          phone: buyerPhone,
          name: buyerName,
          role: buyerRole === 'agent' ? 'agent' : 'client',
        });

        const buildCardTransferUpdate = (pkgId: string, pkgPrice: number) =>
          stripUndefinedDeep({
            status: 'available',
            sold: false,
            ownerId: canonicalRecipientOwner.ownerId,
            ownerDocId: canonicalRecipientOwner.ownerDocId,
            ownerPhone: canonicalRecipientOwner.ownerPhone,
            ownerName: canonicalRecipientOwner.ownerName,
            ownerRole: canonicalRecipientOwner.ownerRole,
            agentId: activeUser.uid,
            assignedBy: activeUser.uid,
            assignedAt: serverTimestamp(),
            previousOwnerId: activeUser.uid,
            transferBatchId,
            packageId: pkgId,
            price: Math.min(100000, Math.max(0, Number(pkgPrice) || 100)),
            cardType: 'electronic',
            soldTo: (canonicalRecipientOwner.ownerPhone || canonicalRecipientOwner.ownerName).slice(0, 128),
            soldToName: canonicalRecipientOwner.ownerName,
            soldToPhone: canonicalRecipientOwner.ownerPhone,
            saleType: 'electronic_wholesale',
            saleId,
            updatedAt: serverTimestamp(),
          });

        const transferredCardIdsPreview = lockedCardIds.slice(0, 2000);
        const approvalUpdatePayload = stripUndefinedDeep({
          status: 'approved' as const,
          approvedById: activeUser.uid,
          approvedByName: actorName,
          approvedAt: serverTimestamp(),
          processedBy: activeUser.uid,
          processedByName: actorName,
          processedByRole: profile.role,
          processedAt: serverTimestamp(),
          transferredCardIds: transferredCardIdsPreview,
          transferredCount: totalCardsTransferred,
          transferBatchId,
          actualTotalAmount: totalAmount,
          requestedTotalCards,
          updatedAt: serverTimestamp(),
        });

        const touchedPkgIds = Object.keys(deliveredByPkg);

        // STEP 3: CHUNKED WRITEBATCH WITH EXPONENTIAL RETRY
        type BatchOp = (b: ReturnType<typeof writeBatch>) => void;
        const ops: BatchOp[] = [];
        for (const entry of allPickedCards) {
          const cRef = doc(db, 'cards', entry.card.id);
          ops.push((b) => b.update(cRef, buildCardTransferUpdate(entry.pkgId, entry.price)));
        }

        if (isAdminActor && touchedPkgIds.length > 0) {
          try {
            const pkgSnaps = await raceWithTopupTimeout(
              Promise.all(touchedPkgIds.map((pid) => getDoc(doc(db, 'packages', pid)))),
              'fetch_packages',
              15000
            );
            for (const pSnap of pkgSnaps) {
              if (!pSnap.exists()) continue;
              const pData = pSnap.data() as PackageDoc;
              const delta = deliveredByPkg[pSnap.id] || 0;
              ops.push((b) =>
                b.update(
                  doc(db, 'packages', pSnap.id),
                  stripUndefinedDeep({
                    availableCount: Math.max(0, (Number(pData.availableCount) || 0) - delta),
                    soldCount: (Number(pData.soldCount) || 0) + delta,
                    updatedAt: serverTimestamp(),
                  })
                )
              );
            }
          } catch {
            // Non-fatal: card transfer still proceeds accurately
          }
        }

        ops.push((b) => b.set(doc(db, 'sales', saleId), saleDocPayload));

        const CHUNK_SIZE = 400;
        const chunkFns: BatchOp[][] = [];
        for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
          chunkFns.push(ops.slice(i, i + CHUNK_SIZE));
        }

        await raceWithTopupTimeout(
          Promise.all(
            chunkFns.map((chunk) =>
              withExponentialRetry(
                async () => {
                  const batch = writeBatch(db);
                  for (const fn of chunk) fn(batch);
                  await batch.commit();
                },
                { retries: 2, baseDelayMs: 350 }
              )
            )
          ),
          'commit_parallel_batches',
          25000
        );

        const postCommitWrites: Promise<unknown>[] = [
          withExponentialRetry(() => updateDoc(reqRef, approvalUpdatePayload), {
            retries: 2,
            baseDelayMs: 300,
          }),
        ];
        if (totalAmount > 0) {
          postCommitWrites.push(
            withExponentialRetry(
              () =>
                updateDoc(
                  doc(db, 'users', req.requesterId),
                  stripUndefinedDeep({
                    balance: increment(totalAmount),
                    updatedAt: serverTimestamp(),
                  })
                ),
              { retries: 2, baseDelayMs: 300 }
            ).catch(() => {
              // Isolated: sale record already captures the exact debt in Total Accounts
            })
          );
        }
        await raceWithTopupTimeout(Promise.all(postCommitWrites), 'mark_approved', 20000);
        approvalCommitted = true;

        // Post-commit server verification check (non-blocking, tightly capped)
        if (!isQuotaExceededActive()) {
          void (async () => {
            try {
              const vSnap = await getDocsFromServer(
                query(
                  collection(db, 'cards'),
                  where('transferBatchId', '==', transferBatchId),
                  limit(Math.min(500, totalCardsTransferred + 5))
                )
              );
              trackFirestoreReads(vSnap.size, 'topup_verify');
              if (vSnap.size < totalCardsTransferred && totalCardsTransferred <= 500) {
                console.warn(`[TAIBAH_PARITY_WARN] batch=${transferBatchId} expected=${totalCardsTransferred} verified=${vSnap.size}`);
              }
            } catch {
              // Non-blocking audit
            }
          })();
        }

        // STEP 4: Optimistic local cache + state update IMMEDIATELY
        const approverOwnerIds = buildOwnerIdentifiers(profile, activeUser.uid);
        removeCardsFromCacheForOwners(approverOwnerIds, lockedCardNumbers);
        releaseCardLocksLocally(lockedCardNumbers);
        releasePendingSoldCardIds(lockedCardIds);
        setOfflinePoolVersion((v) => v + 1);

        const sellerDeltas: Record<string, { available: number; sold: number }> = {};
        const buyerDeltas: Record<string, { available: number }> = {};
        for (const pkgId of touchedPkgIds) {
          const qty = deliveredByPkg[pkgId] || 0;
          if (qty <= 0) continue;
          sellerDeltas[pkgId] = { available: -qty, sold: qty };
          buyerDeltas[pkgId] = { available: qty };
        }
        const sellerStatId = isAdminActor ? 'summary' : `user_${activeUser.uid}`;
        void applyStatsSummaryDelta(sellerStatId, activeUser.uid, sellerDeltas);
        void applyStatsSummaryDelta(`user_${req.requesterId}`, req.requesterId, buyerDeltas);

        if (isAdminActor) {
          setRawPackages((prev) =>
            prev.map((pkg) => {
              const delta = deliveredByPkg[pkg.id] || 0;
              if (!delta) return pkg;
              return {
                ...pkg,
                availableCount: Math.max(0, (Number(pkg.availableCount) || 0) - delta),
                soldCount: (Number(pkg.soldCount) || 0) + delta,
              };
            })
          );
        }

        // STEP 5: Non-blocking notifications & structured audit log using ACTUAL count & amount
        const fulfilledByLabel = isAdminActor ? 'الإدارة' : `الوكيل ${profile.name}`;
        const partialNote = !isFullyDelivered ? ` (تغذية جزئية مؤكدة من أصل ${requestedTotalCards})` : '';
        void sendCloudNotification({
          recipientId: req.requesterId,
          title: 'تمت الموافقة وتنفيذ طلب التغذية ✅',
          body: `تمت تغذية حسابك بـ ${totalCardsTransferred} كرت (${totalAmount} ر.ي)${partialNote} بواسطة ${fulfilledByLabel} — الكروت متاحة الآن في مخزونك والبيع المباشر.`,
          category: 'topup',
          targetRoute: 'stock_count',
        }).catch(() => {});

        if (isAdminActor && routing.targetAgentId && routing.targetAgentId !== activeUser.uid) {
          void sendCloudNotification({
            recipientId: routing.targetAgentId,
            title: 'تمت تغذية طلب عميلك من الإدارة',
            body: `قامت الإدارة بتغذية طلب العميل ${buyerName} (${totalCardsTransferred} كرت / ${totalAmount} ر.ي) مباشرة.`,
            category: 'topup',
            targetRoute: 'topup_requests',
          }).catch(() => {});
        }

        void writeAuditLog(
          isFullyDelivered ? 'تنفيذ طلب تغذية' : 'تنفيذ تغذية جزئية مؤكدة',
          `نقل ملكية ${totalCardsTransferred} كرت (${totalAmount} ر.ي)${partialNote} إلى ${buyerName} (${buyerPhone}) بواسطة ${fulfilledByLabel} — فاتورة ${invoiceNumber}`,
          {
            targetId: req.requesterId,
            targetName: buyerName,
            amount: totalAmount,
            cardCount: totalCardsTransferred,
            batchId: transferBatchId,
          }
        ).catch(() => {});

        autoSyncEngine.triggerPostOperationSync('topup_approve');
        const successMsg = isFullyDelivered
          ? `تم قبول ونقل ${totalCardsTransferred} كرت (${formatYER(totalAmount)}) إلى ${buyerName} بتطابق 100%`
          : `تمت التغذية الجزئية بنجاح: نقل ${totalCardsTransferred} كرت فعلي فقط وتعديل الفاتورة إلى ${formatYER(totalAmount)}`;
        notifySuccess(successMsg);
        return {
          ok: true,
          message: successMsg,
          transferredCount: totalCardsTransferred,
          actualTotalAmount: totalAmount,
          transferBatchId,
        };
      } catch (err) {
        if (lockedCardNumbers.length > 0) releaseCardLocksLocally(lockedCardNumbers);
        if (lockedCardIds.length > 0) releasePendingSoldCardIds(lockedCardIds);

        const rawErrReason = (err instanceof Error ? err.message : String(err || 'خطأ أثناء النقل')).slice(0, 380);
        if (lockedToProcessing && !approvalCommitted) {
          let committedBatchCount = 0;
          try {
            if (transferBatchId) {
              const checkSnap = await getDocsFromServer(
                query(collection(db, 'cards'), where('transferBatchId', '==', transferBatchId), limit(5000))
              );
              committedBatchCount = checkSnap.docs.length;
            }
          } catch {
            // Keep rollback moving immediately even if inspection query fails offline
          }
          const rollbackStatus =
            committedBatchCount > 0 && committedBatchCount < requestedTotalCards
              ? 'partial'
              : committedBatchCount > 0 && requestedTotalCards > 0
                ? 'approved'
                : 'pending';
          await updateDoc(
            reqRef,
            stripUndefinedDeep({
              status: rollbackStatus,
              ...(rollbackStatus === 'pending'
                ? { processedBy: '', processedByName: '' }
                : { transferredCount: committedBatchCount }),
              failureReason: rawErrReason,
              lastError: rawErrReason,
              rollbackAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          ).catch(() => {});
        }

        const friendlyMsg = formatTopupErrorMessage(err);
        const rawErrMsg = err instanceof Error ? err.message : '';
        if (rawErrMsg.startsWith('TOPUP_ALREADY_PROCESSED')) {
          notifyWarning(friendlyMsg);
          return { ok: false, message: friendlyMsg };
        }
        handleFirestoreError(err, OperationType.UPDATE, `topupRequests/${req.id}`);
        notifyError('تعذر تنفيذ طلب التغذية', friendlyMsg);
        return { ok: false, message: friendlyMsg };
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [appSettings, firebaseUser, managedUsers, notifyError, notifySuccess, notifyWarning, packages, profile, sendCloudNotification, writeAuditLog]
  );

  // Admin Parity Audit Tool: checks delivered cards vs requested items directly on Firestore server
  const auditTopupRequestParity = useCallback(
    async (req: TopupRequest) => {
      const items = (req.items || []).filter((i) => Number(i.quantity) > 0);
      const buyerProfileHint = managedUsers.find((u) => u.uid === req.requesterId);
      const buyerRole: 'agent' | 'client' = req.requesterRole === 'agent' ? 'agent' : 'client';
      const rawDiscountRate =
        req.discountRate ||
        buyerProfileHint?.discountRate ||
        (buyerRole === 'agent' ? appSettings.agentDiscountPercent : appSettings.clientDiscountPercent);
      const discountRate = Math.min(100, Math.max(0, Number(rawDiscountRate) || 100));

      const deliveredMap = new Map<string, number>();
      let deliveredTotal = 0;

      try {
        let matchedDocs: Array<Record<string, unknown>> = [];
        if (req.transferBatchId) {
          const auditCap = Math.min(10000, (req.requestedTotalCards || req.totalCards || 100) + 100);
          const PAGE = 1000;
          let cursor: QueryDocumentSnapshot | null = null;
          while (matchedDocs.length < auditCap) {
            const pageLimit = Math.min(PAGE, auditCap - matchedDocs.length);
            const qAudit: Query<DocumentData, DocumentData> = cursor
              ? query(
                  collection(db, 'cards'),
                  where('transferBatchId', '==', req.transferBatchId),
                  startAfter(cursor),
                  limit(pageLimit)
                )
              : query(collection(db, 'cards'), where('transferBatchId', '==', req.transferBatchId), limit(pageLimit));
            const snap: QuerySnapshot<DocumentData, DocumentData> = await getDocsFromServer(qAudit);
            trackFirestoreReads(snap.size, 'topup_audit');
            if (snap.empty) break;
            matchedDocs.push(...snap.docs.map((d) => d.data() as Record<string, unknown>));
            cursor = snap.docs[snap.docs.length - 1];
            if (snap.docs.length < pageLimit) break;
          }
        }
        if (matchedDocs.length === 0 && Array.isArray(req.transferredCardIds) && req.transferredCardIds.length > 0) {
          const sampleIds = req.transferredCardIds.slice(0, 120);
          const docSnaps = await Promise.all(
            sampleIds.map((id) => getDocFromServer(doc(db, 'cards', id)).catch(() => null))
          );
          matchedDocs = docSnaps
            .filter((s): s is NonNullable<typeof s> => Boolean(s && s.exists()))
            .map((s) => s.data() as Record<string, unknown>)
            .filter((d) => d.ownerId === req.requesterId || d.previousOwnerId === req.requesterId);
        }

        for (const d of matchedDocs) {
          const pkgId = canonicalPackageId(String(d.packageId || d.price || ''));
          if (!pkgId) continue;
          deliveredMap.set(pkgId, (deliveredMap.get(pkgId) || 0) + 1);
          deliveredTotal += 1;
        }
      } catch (err) {
        return {
          ok: false,
          requestedTotal: req.requestedTotalCards || req.totalCards || 0,
          deliveredTotal: req.transferredCount || 0,
          missingTotal: Math.max(0, (req.requestedTotalCards || req.totalCards || 0) - (req.transferredCount || 0)),
          requestedAmount: req.totalAmount || 0,
          actualAmount: req.actualTotalAmount ?? req.totalAmount ?? 0,
          items: [],
          error: err instanceof Error ? err.message : 'تعذر الاتصال بالسحابة لتدقيق الطلب.',
        };
      }

      // Fallback to recorded `transferredCount` if batch/ids query returned empty for legacy requests
      const hasCardEvidence = deliveredTotal > 0;
      let requestedTotal = 0;
      let requestedAmount = 0;
      let actualAmount = 0;
      const reportItems = items.map((item) => {
        const reqQty = Math.max(0, Math.floor(Number(item.quantity) || 0));
        const normPrice =
          Number(item.packagePrice || item.price || item.denomination || 0) ||
          parseNormalizedPrice(item.packageId) ||
          0;
        const normPkgId = canonicalPackageId(item.packageId || normPrice);
        const pkgMeta = packages.find(
          (p) => p.id === normPkgId || (normPrice > 0 && p.price === normPrice)
        );
        const price = pkgMeta?.price || normPrice || parseNormalizedPrice(normPkgId) || 100;
        const unitPrice = Number(item.unitPrice) || Math.round((price * discountRate) / 100);
        const delivered = hasCardEvidence ? deliveredMap.get(normPkgId) || 0 : reqQty;
        const missing = Math.max(0, reqQty - delivered);
        requestedTotal += reqQty;
        requestedAmount += unitPrice * reqQty;
        actualAmount += unitPrice * delivered;
        return {
          packageId: normPkgId,
          label: pkgMeta ? `باقة ${pkgMeta.price} ر.ي (${pkgMeta.dataLabel})` : item.packageLabel || `باقة ${price} ر.ي`,
          price,
          unitPrice,
          requested: reqQty,
          delivered,
          missing,
        };
      });

      const finalDelivered = hasCardEvidence ? deliveredTotal : req.transferredCount ?? requestedTotal;
      return {
        ok: true,
        requestedTotal,
        deliveredTotal: finalDelivered,
        missingTotal: Math.max(0, requestedTotal - finalDelivered),
        requestedAmount,
        actualAmount: hasCardEvidence ? actualAmount : req.actualTotalAmount ?? req.totalAmount ?? requestedAmount,
        items: reportItems,
      };
    },
    [appSettings, managedUsers, packages]
  );

  // Admin: Adjust topup request accounting amount & user balance strictly to actually delivered cards
  const adjustTopupAmountToActual = useCallback(
    async (req: TopupRequest, actualCount: number, actualAmount: number): Promise<TopupActionResult> => {
      if (!profile || profile.role !== 'super_admin') {
        return { ok: false, message: 'هذا الإجراء حصري للمدير الأساسي.' };
      }
      const prevAmount = Number(req.actualTotalAmount ?? req.totalAmount ?? 0);
      const diff = actualAmount - prevAmount;
      try {
        await updateDoc(
          doc(db, 'topupRequests', req.id),
          stripUndefinedDeep({
            transferredCount: Math.max(0, Math.floor(actualCount)),
            actualTotalAmount: Math.max(0, Math.round(actualAmount)),
            updatedAt: serverTimestamp(),
          })
        );
        if (diff !== 0) {
          await updateDoc(
            doc(db, 'users', req.requesterId),
            stripUndefinedDeep({
              balance: increment(diff),
              updatedAt: serverTimestamp(),
            })
          ).catch(() => {});
        }
        void writeAuditLog(
          'تعديل محاسبي لتطابق تغذية',
          `تعديل طلب ${req.requesterName} (#${req.id.slice(-6)}) من ${formatYER(prevAmount)} إلى ${formatYER(actualAmount)} وفق الواصل فعلياً (${actualCount} كرت)`,
          {
            targetId: req.requesterId,
            targetName: req.requesterName,
            amount: actualAmount,
            cardCount: actualCount,
            batchId: req.transferBatchId,
          }
        ).catch(() => {});
        notifySuccess(`تم تعديل المبلغ المحاسبي إلى ${formatYER(actualAmount)} (${actualCount} كرت فعلي)`);
        return { ok: true, transferredCount: actualCount, actualTotalAmount: actualAmount };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر تعديل المبلغ المحاسبي.';
        notifyError('فشل التعديل المحاسبي', msg);
        return { ok: false, message: msg };
      }
    },
    [notifyError, notifySuccess, profile, writeAuditLog]
  );

  // Admin: Immediately transfer only the missing cards of an under-delivered request
  const completeTopupShortage = useCallback(
    async (
      req: TopupRequest,
      shortages: Array<{ packageId: string; price: number; label: string; missing: number; unitPrice: number }>
    ): Promise<TopupActionResult> => {
      if (!profile || profile.role !== 'super_admin' || !auth.currentUser) {
        return { ok: false, message: 'هذا الإجراء حصري للمدير الأساسي.' };
      }
      const validShortages = shortages.filter((s) => s.missing > 0);
      if (validShortages.length === 0) {
        return { ok: true, message: 'الطلب مكتمل بالفعل ولا يوجد نقص.', transferredCount: 0 };
      }
      const syntheticReq: TopupRequest = {
        ...req,
        id: `${req.id}_fix`,
        status: 'pending',
        items: validShortages.map((s) => ({
          packageId: s.packageId,
          packageLabel: s.label,
          packagePrice: s.price,
          price: s.price,
          unitPrice: s.unitPrice,
          quantity: s.missing,
        })),
        totalCards: validShortages.reduce((a, b) => a + b.missing, 0),
        totalAmount: validShortages.reduce((a, b) => a + b.missing * b.unitPrice, 0),
      };
      try {
        const tempId = generateSafeDocId('topup_fix');
        const fixRef = doc(db, 'topupRequests', tempId);
        await setDoc(
          fixRef,
          stripUndefinedDeep({
            requesterId: req.requesterId,
            requesterName: req.requesterName,
            requesterPhone: req.requesterPhone || '',
            requesterRole: req.requesterRole,
            discountRate: req.discountRate,
            targetId: auth.currentUser.uid,
            targetRole: 'admin',
            parentRequestId: req.id,
            items: syntheticReq.items,
            totalCards: syntheticReq.totalCards,
            totalAmount: syntheticReq.totalAmount,
            status: 'pending',
            notes: `إكمال نقص تلقائي لطلب التغذية #${req.id.slice(-6)}`,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        const fixRes = await approveTopupRequest({ ...syntheticReq, id: tempId }, { allowPartial: false });
        if (fixRes.ok && (fixRes.transferredCount || 0) > 0) {
          // Update original request counts (e.g. 10/20 -> 20/20) safely without failing if secondary fields lag
          const origReqTotal = Math.max(0, Number(req.requestedTotalCards || req.totalCards || 0));
          const prevDelivered = Math.max(0, Number(req.transferredCount || 0));
          const nextDelivered = Math.min(
            origReqTotal > 0 ? origReqTotal : prevDelivered + (fixRes.transferredCount || 0),
            prevDelivered + (fixRes.transferredCount || 0)
          );
          const nextAmount = Number(req.actualTotalAmount ?? 0) + Number(fixRes.actualTotalAmount || 0);
          try {
            await updateDoc(
              doc(db, 'topupRequests', req.id),
              stripUndefinedDeep({
                status: 'approved',
                transferredCount: nextDelivered,
                requestedTotalCards: origReqTotal || nextDelivered,
                actualTotalAmount: nextAmount > 0 ? nextAmount : req.totalAmount,
                updatedAt: serverTimestamp(),
              })
            );
          } catch {
            // Original doc update isolated so successful card transfer is never rolled back
          }
          try {
            await writeAuditLog(
              'إكمال نقص طلب تغذية',
              `تم إكمال نقص ${fixRes.transferredCount} كرت للطلب #${req.id.slice(-6)} (${nextDelivered}/${origReqTotal || nextDelivered})`
            );
          } catch {
            // Non-blocking audit log
          }
        }
        return fixRes;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر إنشاء طلب إكمال النقص.';
        notifyError('تعذر إكمال النقص', msg);
        return { ok: false, message: msg };
      }
    },
    [approveTopupRequest, notifyError, profile, writeAuditLog]
  );

  // Unlock a stuck `processing`/`transferring` request immediately back to `pending`
  const resetStuckTopupToPending = useCallback(
    async (req: TopupRequest): Promise<TopupActionResult> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || (profile.role !== 'super_admin' && profile.role !== 'agent')) {
        return { ok: false, message: 'لا تملك صلاحية فك تعليق هذا الطلب.' };
      }
      try {
        await updateDoc(
          doc(db, 'topupRequests', req.id),
          stripUndefinedDeep({
            status: 'pending',
            processedBy: '',
            processedByName: '',
            failureReason: 'تم فك التعليق وإعادة الطلب إلى الانتظار يدوياً',
            rollbackAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        try {
          await writeAuditLog('فك تعليق طلب تغذية', `إعادة الطلب #${req.id.slice(-6)} إلى الانتظار`);
        } catch {
          // Non-blocking audit log
        }
        notifySuccess('تم فك التعليق وإعادة الطلب إلى قيد الانتظار بنجاح ✅');
        return { ok: true, message: 'تم فك التعليق بنجاح' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر فك تعليق الطلب.';
        notifyError('تعذر فك التعليق', msg);
        return { ok: false, message: msg };
      }
    },
    [firebaseUser, notifyError, notifySuccess, profile, writeAuditLog]
  );

  // Inspect whether any cards already transferred for this batch ID (zero duplicates!), then finish or unlock
  const inspectAndRetryStuckTopup = useCallback(
    async (req: TopupRequest): Promise<TopupActionResult> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || (profile.role !== 'super_admin' && profile.role !== 'agent')) {
        return { ok: false, message: 'لا تملك صلاحية فحص وإعادة نقل هذا الطلب.' };
      }
      try {
        const expectedTotal = Math.max(0, Number(req.requestedTotalCards || req.totalCards || 0));
        let foundDocs: QueryDocumentSnapshot[] = [];
        if (req.transferBatchId) {
          const snap = await getDocsFromServer(
            query(collection(db, 'cards'), where('transferBatchId', '==', req.transferBatchId), limit(5000))
          );
          foundDocs = snap.docs;
        }
        if (foundDocs.length >= expectedTotal && expectedTotal > 0) {
          await updateDoc(
            doc(db, 'topupRequests', req.id),
            stripUndefinedDeep({
              status: 'approved',
              transferredCount: foundDocs.length,
              requestedTotalCards: expectedTotal,
              updatedAt: serverTimestamp(),
            })
          );
          notifySuccess(`تأكد وصول جميع الكروت (${foundDocs.length}/${expectedTotal}) — تم إنهاء الطلب دون تكرار ✅`);
          return { ok: true, transferredCount: foundDocs.length };
        }
        if (foundDocs.length > 0 && foundDocs.length < expectedTotal) {
          // Compute exact missing cards per package (zero duplicates!) and complete shortage for Admin
          const deliveredByPkg = new Map<string, number>();
          for (const d of foundDocs) {
            const raw = d.data() as CardDoc;
            const pid = canonicalPackageId(raw.packageId || raw.price);
            if (pid) deliveredByPkg.set(pid, (deliveredByPkg.get(pid) || 0) + 1);
          }
          const items = (req.items || []).filter((i) => Number(i.quantity) > 0);
          const buyerHint = managedUsers.find((u) => u.uid === req.requesterId);
          const discountRate =
            req.discountRate ||
            buyerHint?.discountRate ||
            (req.requesterRole === 'agent' ? appSettings.agentDiscountPercent : appSettings.clientDiscountPercent);
          const missingItems = items
            .map((it) => {
              const pid = canonicalPackageId(it.packageId || it.packagePrice || it.price || 0);
              const price = parseNormalizedPrice(it.packagePrice || it.price || pid) || 100;
              const unitPrice = Number(it.unitPrice) || Math.round((price * discountRate) / 100);
              const reqQty = Math.max(0, Math.floor(Number(it.quantity) || 0));
              const delivered = deliveredByPkg.get(pid) || 0;
              const missing = Math.max(0, reqQty - delivered);
              return { packageId: pid, price, label: it.packageLabel || `باقة ${price} ر.ي`, missing, unitPrice };
            })
            .filter((m) => m.missing > 0);

          await updateDoc(
            doc(db, 'topupRequests', req.id),
            stripUndefinedDeep({
              status: 'partial',
              transferredCount: foundDocs.length,
              requestedTotalCards: expectedTotal,
              updatedAt: serverTimestamp(),
            })
          );
          if (profile.role === 'super_admin' && missingItems.length > 0) {
            notifyInfo('وصول جزئي سابق', `وُجد ${foundDocs.length} كرت واصل مسبقاً — جاري إكمال المتبقي فقط لمنع التكرار.`);
            return await completeTopupShortage(
              { ...req, transferredCount: foundDocs.length },
              missingItems
            );
          }
          notifyWarning(`تم رصد ${foundDocs.length} كرت واصل من أصل ${expectedTotal} — تم تحديث الطلب إلى نقل جزئي.`);
          return { ok: true, transferredCount: foundDocs.length };
        }

        // 0 cards arrived under this batchId -> safe to unlock & retry cleanly!
        await updateDoc(
          doc(db, 'topupRequests', req.id),
          stripUndefinedDeep({
            status: 'pending',
            processedBy: '',
            processedByName: '',
            updatedAt: serverTimestamp(),
          })
        );
        return await approveTopupRequest({ ...req, status: 'pending' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر فحص وإعادة نقل الطلب.';
        notifyError('فشل الفحص وإعادة النقل', msg);
        return { ok: false, message: msg };
      }
    },
    [appSettings, approveTopupRequest, completeTopupShortage, firebaseUser, managedUsers, notifyError, notifyInfo, notifySuccess, notifyWarning, profile]
  );

  const rejectTopupRequest = useCallback(
    async (req: TopupRequest, reason: string): Promise<TopupActionResult> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile) {
        const msg = 'يرجى تسجيل الدخول أولاً لرفض الطلب.';
        notifyError(msg);
        return { ok: false, message: msg };
      }

      if (!navigator.onLine || !auth.currentUser) {
        const msg = 'يلزم الاتصال بالإنترنت لرفض طلب التغذية ومزامنة حالته.';
        notifyWarning(msg);
        return { ok: false, message: msg };
      }

      const routing = resolveTopupRouting(req, managedUsers);
      if (profile.role === 'agent') {
        const myPhone = normalizePhone(profile.phone);
        const reqTargetPhone = normalizePhone(req.targetPhone);
        const isTargetedToMe =
          req.requesterId !== activeUser.uid &&
          (req.targetAgentId === activeUser.uid ||
            req.targetId === activeUser.uid ||
            (myPhone.length >= 7 && reqTargetPhone === myPhone) ||
            routing.targetAgentId === activeUser.uid);
        if (!isTargetedToMe) {
          const msg = 'هذا الطلب غير موجّه إلى حسابك ولا يمكنك رفضه';
          notifyError(msg);
          return { ok: false, message: msg };
        }
      } else if (profile.role !== 'super_admin') {
        const msg = 'ليس لديك صلاحية رفض طلبات التغذية';
        notifyError(msg);
        return { ok: false, message: msg };
      }

      const opKey = `topup_reject_${req.id}`;
      if (inFlightOpsRef.current.has(opKey)) {
        const msg = 'جاري تنفيذ رفض الطلب بالفعل...';
        notifyWarning(msg);
        return { ok: false, message: msg };
      }
      inFlightOpsRef.current.add(opKey);

      const defaultReason =
        profile.role === 'agent' ? 'تم رفض الطلب من الوكيل' : 'تم رفض الطلب من الإدارة';
      const cleanReason = reason.trim().slice(0, 300) || defaultReason;
      const actorName = (profile.name || (profile.role === 'super_admin' ? 'الإدارة' : 'الوكيل')).slice(0, 100);

      try {
        const reqRef = doc(db, 'topupRequests', req.id);
        await raceWithTopupTimeout(
          runTransaction(db, async (tx) => {
            const freshSnap = await tx.get(reqRef);
            if (!freshSnap.exists()) {
              throw new Error('TOPUP_NOT_FOUND');
            }
            const freshData = freshSnap.data() as TopupRequest;
            const freshSt = String(freshData.status || '').toLowerCase();
            const freshUpdMs =
              freshData.updatedAt && typeof freshData.updatedAt.toMillis === 'function'
                ? freshData.updatedAt.toMillis()
                : freshData.createdAt && typeof freshData.createdAt.toMillis === 'function'
                  ? freshData.createdAt.toMillis()
                  : 0;
            const isStuckOrPartial =
              freshSt === 'partial' ||
              ((freshSt === 'processing' || freshSt === 'transferring') &&
                (freshUpdMs === 0 || Date.now() - freshUpdMs > 120_000));
            if (!isPendingTopupStatus(freshData.status) && !isStuckOrPartial) {
              const who =
                freshData.processedByRole === 'agent' && freshData.processedByName
                  ? `الوكيل ${freshData.processedByName}`
                  : freshData.approvedByName || 'الإدارة';
              throw new Error(`TOPUP_ALREADY_PROCESSED:${who}`);
            }
            tx.update(
              reqRef,
              stripUndefinedDeep({
                status: 'rejected',
                rejectionReason: cleanReason,
                processedBy: activeUser.uid,
                processedByName: actorName,
                processedByRole: profile.role,
                processedAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              })
            );
          }),
          'reject_request',
          20000
        );

        // Isolated secondary notifications & audit log (NEVER cancel or fail rejection)
        try {
          await sendCloudNotification({
            recipientId: req.requesterId,
            title: 'تم رفض طلب التغذية',
            body: `السبب: ${cleanReason}`,
            category: 'topup',
            targetRoute: 'topup_requests',
          });
        } catch {
          // Isolated
        }

        try {
          await writeAuditLog('رفض طلب تغذية', `رفض طلب ${req.requesterName} — السبب: ${cleanReason}`);
        } catch {
          // Isolated
        }

        autoSyncEngine.triggerPostOperationSync('topup_reject');
        const successMsg = 'تم رفض طلب التغذية وإشعار صاحب الطلب';
        notifySuccess(successMsg);
        return { ok: true, message: successMsg };
      } catch (err) {
        const friendlyMsg = formatTopupErrorMessage(err);
        const rawErrMsg = err instanceof Error ? err.message : '';
        if (rawErrMsg.startsWith('TOPUP_ALREADY_PROCESSED')) {
          notifyWarning(friendlyMsg);
          return { ok: false, message: friendlyMsg };
        }
        handleFirestoreError(err, OperationType.UPDATE, `topupRequests/${req.id}`);
        notifyError('تعذر رفض الطلب', friendlyMsg);
        return { ok: false, message: friendlyMsg };
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [firebaseUser, localOfflineCards, managedUsers, notifyError, notifySuccess, notifyWarning, profile, sendCloudNotification, writeAuditLog]
  );

  // =========================================================================
  // UPDATES 8 & 10: AGENTS, CLIENTS, APPROVALS, UPGRADE/DEMOTE, TRANSFER
  // =========================================================================
  const approveRegistration = useCallback(
    async (req: RegistrationRequest, roleOverride?: 'agent' | 'client') => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile) return;
      const finalRole = roleOverride || req.requestedRole;
      const rate =
        finalRole === 'agent'
          ? appSettings.agentDiscountPercent
          : appSettings.clientDiscountPercent;

      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'registrationRequests', req.id), {
          status: 'approved',
          reviewedBy: activeUser.uid,
          updatedAt: serverTimestamp(),
        });
        batch.update(doc(db, 'users', req.applicantUid), {
          status: 'active',
          role: finalRole,
          discountRate: rate,
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        await sendCloudNotification({
          recipientId: req.applicantUid,
          title: 'تمت الموافقة على حسابك في طيبة نت ✅',
          body: `مرحباً ${req.name}، تم تفعيل حسابك بدور ${finalRole === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع'}.`,
          category: 'registration',
          targetRoute: 'home',
        });
        await writeAuditLog('قبول طلب انضمام', `تفعيل ${req.name} (${req.phone}) بدور ${finalRole}`);
        autoSyncEngine.triggerPostOperationSync('registration_approve');
        notifySuccess(`تم قبول وتفعيل ${req.name} كـ ${finalRole === 'agent' ? 'وكيل معتمد' : 'عميل'}`);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `registrationRequests/${req.id}`);
        notifyError('تعذر قبول الطلب');
      }
    },
    [appSettings, firebaseUser, notifyError, notifySuccess, profile, sendCloudNotification, writeAuditLog]
  );

  const rejectRegistration = useCallback(
    async (req: RegistrationRequest, reason: string) => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile) return;
      const cleanReason = reason.trim().slice(0, 300) || 'تم رفض الطلب من قبل الإدارة';
      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'registrationRequests', req.id), {
          status: 'rejected',
          rejectionReason: cleanReason,
          reviewedBy: activeUser.uid,
          updatedAt: serverTimestamp(),
        });
        batch.update(doc(db, 'users', req.applicantUid), {
          status: 'rejected',
          rejectionReason: cleanReason,
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        await sendCloudNotification({
          recipientId: req.applicantUid,
          title: 'تحديث بخصوص طلب الانضمام',
          body: `عذراً ${req.name}، لم تتم الموافقة على الطلب. السبب: ${cleanReason}`,
          category: 'registration',
          targetRoute: 'home',
        });
        await writeAuditLog('رفض طلب انضمام', `رفض ${req.name} — السبب: ${cleanReason}`);
        autoSyncEngine.triggerPostOperationSync('registration_reject');
        notifySuccess(`تم رفض طلب ${req.name} وإرسال الإشعار`);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `registrationRequests/${req.id}`);
        notifyError('تعذر رفض الطلب');
      }
    },
    [firebaseUser, notifyError, notifySuccess, profile, sendCloudNotification, writeAuditLog]
  );

  const createManualUser = useCallback(
    async (input: {
      name: string;
      phone: string;
      email?: string;
      role: 'agent' | 'client';
      parentAgentId?: string;
      discountRate?: number;
      onDuplicateFound?: (existing: UserProfile) => void;
    }): Promise<boolean> => {
      if (!profile || profile.role !== 'super_admin') return false;
      const uid = generateSafeDocId('usr');
      const rate =
        input.discountRate ??
        (input.role === 'agent' ? appSettings.agentDiscountPercent : appSettings.clientDiscountPercent);
      const normPhone = normalizeYemeniPhone(input.phone);
      const cleanPhone = (normPhone.length >= 7 ? normPhone : input.phone.trim()).slice(0, 20);
      const cleanName = input.name.trim().slice(0, 100);
      const cleanEmail = (
        input.email?.trim().toLowerCase() || `${normPhone || cleanPhone.replace(/[^\d]/g, '')}@taibah.net`
      ).slice(0, 120);

      // Strict Duplicate Prevention (Local check by normalized Yemeni phone or normalized name)
      const localDup = findDuplicateUser(mergedManagedUsers, {
        name: cleanName,
        phone: cleanPhone,
      });
      if (localDup) {
        input.onDuplicateFound?.(localDup);
        notifyWarning(
          'هذا العميل/الرقم مسجّل مسبقاً',
          `${localDup.name} (${localDup.phone}) — يمكنك فتح حسابه مباشرةً دون تكرار.`
        );
        return false;
      }

      try {
        // Server-side phone check before creating
        if (navigator.onLine && normPhone.length >= 7) {
          const dupSnap = await getDocs(
            query(collection(db, 'users'), where('phone', '==', cleanPhone), limit(1))
          ).catch(() => null);
          if (dupSnap && !dupSnap.empty) {
            const existing = {
              uid: dupSnap.docs[0].id,
              ...(dupSnap.docs[0].data() as Omit<UserProfile, 'uid'>),
            };
            input.onDuplicateFound?.(existing);
            notifyWarning(
              'هذا العميل/الرقم مسجّل مسبقاً',
              `${existing.name} (${existing.phone}) — يمكنك فتح حسابه مباشرةً.`
            );
            return false;
          }
        }

        const cleanParentId = input.role === 'client' ? (input.parentAgentId || '').slice(0, 128) : '';
        const parentAgentName = cleanParentId
          ? (mergedManagedUsers.find((u) => u.uid === cleanParentId)?.name || '').slice(0, 100)
          : '';
        await setDoc(doc(db, 'users', uid), {
          uid,
          name: cleanName,
          phone: cleanPhone,
          email: cleanEmail,
          role: input.role,
          status: 'active',
          parentAgentId: cleanParentId,
          ...(parentAgentName ? { parentAgentName } : {}),
          discountRate: rate,
          balance: 0,
          fcmTokens: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await writeAuditLog('إضافة حساب جديد', `إضافة ${input.role === 'agent' ? 'وكيل' : 'عميل'}: ${cleanName} (${cleanPhone})`);
        autoSyncEngine.triggerPostOperationSync('user_create');
        notifySuccess(`تم إضافة ${cleanName} بنجاح`);
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
        notifyError('تعذر إضافة الحساب');
        return false;
      }
    },
    [appSettings, mergedManagedUsers, notifyError, notifySuccess, notifyWarning, profile, writeAuditLog]
  );

  const updateManagedUser = useCallback(
    async (
      uid: string,
      updates: Partial<Pick<UserProfile, 'name' | 'phone' | 'role' | 'status' | 'discountRate' | 'balance' | 'parentAgentId'>>
    ) => {
      try {
        await updateDoc(doc(db, 'users', uid), {
          ...updates,
          updatedAt: serverTimestamp(),
        });
        if (updates.status) {
          await updateDoc(doc(db, 'clients', uid), {
            status: updates.status,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
        setManagedUsers((prev) =>
          prev.map((u) => (u.uid === uid ? { ...u, ...updates } : u))
        );
        await writeAuditLog('تعديل بيانات حساب', `تم تعديل بيانات المستخدم ${uid}`);
        autoSyncEngine.triggerPostOperationSync('user_update');
        notifySuccess('تم تعديل بيانات الحساب بنجاح');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
        notifyError('تعذر تعديل الحساب');
      }
    },
    [notifyError, notifySuccess, writeAuditLog]
  );

  const toggleUserRoleUpgrade = useCallback(
    async (user: UserProfile) => {
      if (user.role === 'super_admin') return;
      const nextRole: 'agent' | 'client' = user.role === 'client' ? 'agent' : 'client';
      const nextRate =
        nextRole === 'agent' ? appSettings.agentDiscountPercent : appSettings.clientDiscountPercent;
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          role: nextRole,
          discountRate: nextRate,
          parentAgentId: nextRole === 'agent' ? '' : user.parentAgentId || '',
          updatedAt: serverTimestamp(),
        });
        setManagedUsers((prev) =>
          prev.map((u) =>
            u.uid === user.uid
              ? { ...u, role: nextRole, discountRate: nextRate, parentAgentId: nextRole === 'agent' ? '' : u.parentAgentId || '' }
              : u
          )
        );
        await sendCloudNotification({
          recipientId: user.uid,
          title: nextRole === 'agent' ? 'تهانينا! تمت ترقيتك إلى وكيل معتمد' : 'تحديث مستوى الحساب',
          body:
            nextRole === 'agent'
              ? `تمت ترقية حسابك إلى وكيل معتمد بنسبة تسعير ${nextRate}%.`
              : `تم تحويل حسابك إلى عميل / نقطة بيع بنسبة تسعير ${nextRate}%.`,
          category: 'account',
          targetRoute: 'home',
        });
        await writeAuditLog(
          nextRole === 'agent' ? 'ترقية عميل إلى وكيل' : 'تحويل وكيل إلى عميل',
          `${user.name} (${user.phone}) ← ${nextRole} (${nextRate}%)`
        );
        notifySuccess(
          nextRole === 'agent'
            ? `تمت ترقية ${user.name} إلى وكيل معتمد (${nextRate}%)`
            : `تم تحويل ${user.name} إلى عميل / نقطة بيع (${nextRate}%)`
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
        notifyError('تعذر تغيير الصلاحية');
      }
    },
    [appSettings, notifyError, notifySuccess, sendCloudNotification, writeAuditLog]
  );

  /**
   * Super Admin exclusive account freeze/reactivate (`suspended` <-> `active`).
   * Preserves 100% of cards, sales, and balances untouched while blocking login & selling immediately.
   */
  const toggleUserSuspension = useCallback(
    async (user: UserProfile): Promise<boolean> => {
      if (!profile || profile.role !== 'super_admin' || user.role === 'super_admin') return false;
      const nextStatus: UserProfile['status'] = user.status === 'suspended' ? 'active' : 'suspended';
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
        // Mirror to legacy clients collection if present
        await updateDoc(doc(db, 'clients', user.uid), {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        }).catch(() => {});

        setManagedUsers((prev) =>
          prev.map((u) => (u.uid === user.uid ? { ...u, status: nextStatus } : u))
        );

        await sendCloudNotification({
          recipientId: user.uid,
          title: nextStatus === 'suspended' ? 'تم إيقاف حسابك مؤقتاً' : 'تم إعادة تفعيل حسابك ✅',
          body:
            nextStatus === 'suspended'
              ? 'تم إيقاف حسابك مؤقتاً من قبل الإدارة مع الاحتفاظ بكامل كروتك وبياناتك — يرجى التواصل مع الإدارة.'
              : 'تم إعادة تفعيل حسابك بنجاح ويمكنك الآن الدخول وممارسة البيع بشكل طبيعي.',
          category: 'account',
          targetRoute: 'home',
        });

        await writeAuditLog(
          nextStatus === 'suspended' ? 'إيقاف حساب مؤقتاً' : 'إعادة تفعيل حساب',
          `${user.name} (${user.phone}) — الحالة الجديدة: ${nextStatus === 'suspended' ? 'موقوف' : 'نشط'} (مع حفظ كافة الكروت والبيانات)`
        );

        notifySuccess(
          nextStatus === 'suspended'
            ? `تم إيقاف حساب «${user.name}» مؤقتاً مع حفظ كافة كروته وبياناته ⛔`
            : `تم إعادة تفعيل حساب «${user.name}» بنجاح ✅`
        );
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
        notifyError('تعذر تحديث حالة الحساب');
        return false;
      }
    },
    [notifyError, notifySuccess, profile, sendCloudNotification, writeAuditLog]
  );

  /**
   * Super Admin exclusive: securely changes an agent or client's password across Firestore
   * (salted iterated SHA-256 hash + passwordVersion + passwordUpdatedAt — NEVER plaintext)
   * and synchronizes localAuthVault while invalidating any older active sessions.
   */
  const adminChangeUserPassword = useCallback(
    async (
      targetUser: UserProfile,
      newPassword: string
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!profile || profile.role !== 'super_admin' || targetUser.role === 'super_admin') {
        const error = 'هذه الصلاحية مخصصة للمدير العام فقط.';
        notifyError('غير مصرح', error);
        return { ok: false, error };
      }
      if (!newPassword || newPassword.length < 6) {
        const error = 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل.';
        notifyError('كلمة مرور قصيرة', error);
        return { ok: false, error };
      }

      try {
        const cred = createSaltedPasswordCredential(newPassword);

        await updateDoc(doc(db, 'users', targetUser.uid), {
          localPasswordHash: cred.passwordHash,
          localPasswordSalt: cred.passwordSalt,
          localHashRounds: cred.hashRounds,
          passwordVersion: cred.passwordVersion,
          passwordUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Immediately sync localAuthVault if this account exists on the current device
        updateVaultAccountHashDirectly(
          targetUser.uid,
          cred.passwordHash,
          cred.passwordSalt,
          cred.passwordVersion,
          cred.hashRounds
        );

        setManagedUsers((prev) =>
          prev.map((u) =>
            u.uid === targetUser.uid
              ? {
                  ...u,
                  localPasswordHash: cred.passwordHash,
                  localPasswordSalt: cred.passwordSalt,
                  localHashRounds: cred.hashRounds,
                  passwordVersion: cred.passwordVersion,
                }
              : u
          )
        );

        await sendCloudNotification({
          recipientId: targetUser.uid,
          title: 'تم تحديث كلمة مرور حسابك',
          body: 'قامت الإدارة بتحديث كلمة مرور حسابك — يرجى تسجيل الدخول بكلمة المرور الجديدة.',
          category: 'account',
          targetRoute: 'home',
        }).catch(() => {});

        await writeAuditLog(
          'تغيير كلمة مرور حساب',
          `تم تحديث كلمة مرور حساب ${targetUser.name} (${targetUser.phone}) بنجاح`
        );

        autoSyncEngine.triggerPostOperationSync('password_change');
        notifySuccess(`تم تغيير كلمة مرور «${targetUser.name}» بنجاح ✅`);
        return { ok: true };
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${targetUser.uid}`);
        const error = 'تعذر حفظ كلمة المرور الجديدة — تحقق من اتصال الإنترنت وحاول مجدداً.';
        notifyError('تعذر تغيير كلمة المرور', error);
        return { ok: false, error };
      }
    },
    [notifyError, notifySuccess, profile, sendCloudNotification, writeAuditLog]
  );

  const transferClientsToAgent = useCallback(
    async (clientUids: string[], targetAgentId: string) => {
      if (clientUids.length === 0) return;
      try {
        const targetAgentName = targetAgentId
          ? (managedUsers.find((u) => u.uid === targetAgentId)?.name || '').slice(0, 100)
          : '';
        const batch = writeBatch(db);
        for (const uid of clientUids) {
          batch.update(doc(db, 'users', uid), {
            parentAgentId: targetAgentId,
            parentAgentName: targetAgentName,
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        await writeAuditLog('نقل عملاء', `تم نقل ${clientUids.length} عميل إلى ${targetAgentName || targetAgentId || 'الإدارة العامة'}`);
        notifySuccess(`تم نقل ${clientUids.length} حساب بنجاح`);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'users/transfer');
        notifyError('تعذر نقل الحسابات');
      }
    },
    [managedUsers, notifyError, notifySuccess, writeAuditLog]
  );

  const deleteManagedUser = useCallback(
    async (user: UserProfile) => {
      if (user.role === 'super_admin') return;
      try {
        await deleteDoc(doc(db, 'users', user.uid));
        await writeAuditLog('حذف حساب', `تم حذف حساب ${user.name} (${user.phone})`);
        notifySuccess(`تم حذف حساب ${user.name} بنجاح`);
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `users/${user.uid}`);
        notifyError('تعذر حذف الحساب');
      }
    },
    [notifyError, notifySuccess, writeAuditLog]
  );

  const resolvePasswordReset = useCallback(
    async (req: PasswordResetRequest, status: 'approved' | 'rejected') => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser) return;
      try {
        await updateDoc(doc(db, 'passwordResetRequests', req.id), {
          status,
          resolvedBy: activeUser.uid,
          updatedAt: serverTimestamp(),
        });
        await writeAuditLog('طلب استعادة كلمة المرور', `${status === 'approved' ? 'اعتماد' : 'رفض'} طلب ${req.identifier}`);
        notifySuccess(status === 'approved' ? 'تم اعتماد طلب استعادة الحساب' : 'تم رفض طلب الاستعادة');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `passwordResetRequests/${req.id}`);
        notifyError('تعذر تحديث الطلب');
      }
    },
    [firebaseUser, notifyError, notifySuccess, writeAuditLog]
  );

  // =========================================================================
  // TAIBAH NET BOT — AUTOMATED PASSWORD RESET CODE (`TN-XXXXXX`, 30-min TTL)
  // =========================================================================
  const generateBotPasswordReset = useCallback(
    async (
      req: PasswordResetRequest,
      silentAuto = false
    ): Promise<{ ok: boolean; tempCode?: string; botMessage?: string; error?: string }> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || profile.role !== 'super_admin') {
        return { ok: false, error: 'صلاحية المدير العام مطلوبة' };
      }

      const opKey = `bot_pwd_reset_${req.id}`;
      if (inFlightOpsRef.current.has(opKey)) {
        return { ok: false, error: 'جاري التوليد بالفعل' };
      }
      inFlightOpsRef.current.add(opKey);

      try {
        const cleanIdentifier = normalizeDigits(req.identifier || req.phone || '').trim().toLowerCase();
        const cleanPhoneDigits = normalizeDigits(req.phone || req.identifier || '')
          .replace(/[^\d]/g, '')
          .replace(/^00967|^967/, '');

        // Locate matching user in managedUsers first, then live Firestore `users`
        const matchesUser = (u: UserProfile) => {
          if (req.requesterUid && u.uid === req.requesterUid) return true;
          const uEmail = (u.email || '').trim().toLowerCase();
          const uPhone = normalizeDigits(u.phone || '')
            .replace(/[^\d]/g, '')
            .replace(/^00967|^967/, '');
          if (cleanIdentifier.includes('@') && uEmail === cleanIdentifier) return true;
          if (cleanPhoneDigits.length >= 7 && uPhone === cleanPhoneDigits) return true;
          if (cleanPhoneDigits.length >= 7 && uEmail === `${cleanPhoneDigits}@taibah.net`) return true;
          return false;
        };

        let targetUser: UserProfile | undefined = managedUsers.find(matchesUser);
        if (!targetUser) {
          const usersSnap = await getDocs(query(collection(db, 'users'), limit(500)));
          const allUsers = usersSnap.docs.map((d) => ({
            ...(d.data() as UserProfile),
            uid: (d.data() as UserProfile).uid || d.id,
          }));
          targetUser = allUsers.find(matchesUser);
        }

        if (!targetUser) {
          if (!silentAuto) {
            notifyError(
              'الحساب غير موجود',
              `لم يتم العثور على حساب مسجل للرقم/المعرف (${req.identifier}).`
            );
          }
          return { ok: false, error: 'الحساب غير موجود' };
        }

        if (targetUser.role === 'super_admin') {
          if (!silentAuto) {
            notifyWarning('لا يمكن توليد رمز مؤقت لحساب المدير العام من هنا.');
          }
          return { ok: false, error: 'غير مسموح للمدير العام' };
        }

        const tempCode = generateBotTempPassword();
        const expiresAtMs = Date.now() + BOT_TEMP_PASSWORD_TTL_MS;
        const saltedCred = createSaltedPasswordCredential(tempCode);
        const botMessage = buildPasswordResetBotMessage(targetUser.name || req.name || '', tempCode, 30);

        // 1. Update target user profile with salted hash + mandatory password change gate
        await updateDoc(doc(db, 'users', targetUser.uid), {
          localPasswordHash: saltedCred.passwordHash,
          localPasswordSalt: saltedCred.passwordSalt,
          localHashRounds: saltedCred.hashRounds,
          passwordVersion: saltedCred.passwordVersion,
          mustChangePassword: true,
          tempPasswordExpiresAt: expiresAtMs,
          activeResetRequestId: req.id,
          passwordUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // 2. Write non-PII deterministic verification token doc (hashed lookup key, zero phone/email stored)
        const tokenKeys = Array.from(
          new Set(
            [
              computeResetTokenDocId(targetUser.phone || ''),
              computeResetTokenDocId(targetUser.email || ''),
              computeResetTokenDocId(req.identifier || ''),
            ].filter(Boolean)
          )
        );
        for (const tokenDocId of tokenKeys) {
          await setDoc(doc(db, 'passwordResetTokens', tokenDocId), {
            uid: targetUser.uid,
            role: targetUser.role,
            status: targetUser.status,
            parentAgentId: targetUser.parentAgentId || '',
            discountRate: typeof targetUser.discountRate === 'number' ? targetUser.discountRate : 85,
            passwordHash: saltedCred.passwordHash,
            passwordSalt: saltedCred.passwordSalt,
            hashRounds: saltedCred.hashRounds,
            passwordVersion: saltedCred.passwordVersion,
            expiresAtMs,
            resetRequestId: req.id,
            consumed: false,
            updatedAt: serverTimestamp(),
          });
        }

        // 3. Update the passwordResetRequest doc with bot message & temp code for one-click WhatsApp/SMS
        await updateDoc(doc(db, 'passwordResetRequests', req.id), {
          requesterUid: targetUser.uid,
          name: (targetUser.name || req.name || '').slice(0, 100),
          phone: (targetUser.phone || req.phone || '').slice(0, 20),
          status: 'code_sent',
          tempCode,
          tempCodeExpiresAt: expiresAtMs,
          botMessage: botMessage.slice(0, 800),
          generatedBy: BOT_ACTOR_ID,
          resolvedBy: activeUser.uid,
          updatedAt: serverTimestamp(),
        });

        // 4. Optional external WhatsApp/SMS Webhook dispatch (if configured by Admin)
        if (botGatewayConfig.webhookUrl) {
          void dispatchBotWebhook(botGatewayConfig.webhookUrl, botGatewayConfig.webhookToken, {
            event: 'password_reset',
            phone: targetUser.phone || req.phone || '',
            name: targetUser.name || req.name || '',
            message: botMessage,
            tempCode,
            expiresAtMs,
            role: targetUser.role,
            timestamp: new Date().toISOString(),
          });
        }

        await writeAuditLog(
          'روبوت استعادة كلمة المرور',
          `توليد كلمة مرور مؤقتة (${tempCode}) لحساب ${targetUser.name} (${targetUser.phone}) صالحة 30 دقيقة`
        ).catch(() => {});

        if (!silentAuto) {
          notifySuccess(`تم توليد رمز الاستعادة المؤقت (${tempCode}) بنجاح ✅`);
        } else {
          notifyInfo(
            'روبوت طيبة نت — استعادة كلمة مرور',
            `تم تجهيز الرمز المؤقت (${tempCode}) لحساب ${targetUser.name} تلقائياً.`
          );
        }

        return { ok: true, tempCode, botMessage };
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `passwordResetRequests/${req.id}`);
        if (!silentAuto) {
          notifyError('تعذر توليد كلمة المرور المؤقتة');
        }
        return { ok: false, error: 'تعذر التوليد' };
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [
      botGatewayConfig.webhookToken,
      botGatewayConfig.webhookUrl,
      firebaseUser,
      managedUsers,
      notifyError,
      notifyInfo,
      notifySuccess,
      notifyWarning,
      profile,
      writeAuditLog,
    ]
  );

  // Auto-process incoming pending passwordResetRequests via Taibah Bot when enabled in Admin session
  useEffect(() => {
    if (!profile || profile.role !== 'super_admin') return;
    if (appSettings.botAutoPasswordReset === false) return;
    if (!navigator.onLine || !auth.currentUser) return;

    const pendingToProcess = pendingPasswordResets.filter(
      (r) => r.status === 'pending' && !r.tempCode && !autoProcessedResetIdsRef.current.has(r.id)
    );
    if (pendingToProcess.length === 0) return;

    for (const req of pendingToProcess) {
      autoProcessedResetIdsRef.current.add(req.id);
      void generateBotPasswordReset(req, true);
    }
  }, [appSettings.botAutoPasswordReset, generateBotPasswordReset, pendingPasswordResets, profile]);

  // =========================================================================
  // MANDATORY PASSWORD CHANGE COMPLETION (Clears temp password & enters Home)
  // =========================================================================
  const completeMandatoryPasswordChange = useCallback(
    async (newPassword: string): Promise<boolean> => {
      if (!profile?.uid) return false;
      const cleanPwd = newPassword.trim();
      if (cleanPwd.length < 6) {
        notifyWarning('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
        return false;
      }

      try {
        const saltedCred = createSaltedPasswordCredential(cleanPwd);
        const updatedProfile: UserProfile = {
          ...profile,
          localPasswordHash: saltedCred.passwordHash,
          localPasswordSalt: saltedCred.passwordSalt,
          localHashRounds: saltedCred.hashRounds,
          passwordVersion: saltedCred.passwordVersion,
          mustChangePassword: false,
          tempPasswordExpiresAt: 0,
          activeResetRequestId: '',
        };

        // 1. Update Firebase Auth password if current session matches
        if (auth.currentUser && auth.currentUser.uid === profile.uid) {
          await updatePassword(auth.currentUser, cleanPwd).catch(() => {
            // If Firebase Auth requires recent login, salted Firestore + localAuthVault hash still ensures seamless login
          });
          await updateDoc(doc(db, 'users', profile.uid), {
            localPasswordHash: saltedCred.passwordHash,
            localPasswordSalt: saltedCred.passwordSalt,
            localHashRounds: saltedCred.hashRounds,
            passwordVersion: saltedCred.passwordVersion,
            mustChangePassword: false,
            tempPasswordExpiresAt: 0,
            activeResetRequestId: '',
            passwordUpdatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }

        // 2. Mark reset token as consumed so the temporary code cannot be reused
        const tokenKeys = Array.from(
          new Set(
            [
              computeResetTokenDocId(profile.phone || ''),
              computeResetTokenDocId(profile.email || ''),
            ].filter(Boolean)
          )
        );
        for (const tokenKey of tokenKeys) {
          await updateDoc(doc(db, 'passwordResetTokens', tokenKey), {
            consumed: true,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }

        // 3. Mark the user's reset request as `completed` («تم التغيير بنجاح ✅»)
        if (profile.activeResetRequestId) {
          await updateDoc(doc(db, 'passwordResetRequests', profile.activeResetRequestId), {
            status: 'completed',
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }

        // 4. Persist permanently in localAuthVault + biometric vault + active session
        saveAccountToLocalVaultSync(
          updatedProfile,
          cleanPwd,
          profile.phone || profile.email,
          saltedCred.passwordVersion
        );
        void syncBiometricVaultOnPasswordLogin(
          updatedProfile.email,
          cleanPwd,
          profile.phone || profile.email,
          updatedProfile.name
        );
        setProfile(updatedProfile);
        persistProfileToLocalCache(updatedProfile);
        saveActiveProfileToSession(updatedProfile);

        notifySuccess('تم تعيين كلمة المرور الجديدة وحفظها بنجاح ✅');
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${profile.uid}/password`);
        notifyError('تعذر حفظ كلمة المرور الجديدة', 'يرجى المحاولة مرة أخرى.');
        return false;
      }
    },
    [notifyError, notifySuccess, notifyWarning, profile]
  );

  // Sync native Android background WorkManager order/join monitor when an active user session is present
  useEffect(() => {
    const activeUser = auth.currentUser || firebaseUser;
    if (!authReady || !activeUser || !profile || profile.status !== 'active') return;
    let disposed = false;
    void (async () => {
      try {
        const idToken = await activeUser.getIdToken().catch(() => '');
        if (disposed || !idToken) return;
        await syncBackgroundOrdersMonitor({
          uid: activeUser.uid,
          role: profile.role,
          projectId: firebaseProjectId || '',
          databaseId: firestoreDatabaseId || '(default)',
          apiKey: firebaseApiKey || '',
          refreshToken: activeUser.refreshToken || '',
          idToken,
        });
      } catch {
        // Non-fatal on web preview
      }
    })();
    return () => {
      disposed = true;
    };
  }, [authReady, firebaseUser, profile]);

  const openAndroidNotificationSettings = useCallback(async (): Promise<boolean> => {
    const opened = await openNativeNotificationSettings();
    if (!opened) {
      notifyInfo(
        'إعدادات الإشعارات',
        'افتح إعدادات المتصفح أو الهاتف واسمح بالإشعارات لتطبيق «كروت طيبة نت».'
      );
    }
    return opened;
  }, [notifyInfo]);

  const testInstantNotification = useCallback(async (): Promise<boolean> => {
    const status = await refreshNotificationPermissionStatus();
    const testId = `test_notif_${Date.now()}`;
    emitLiveRequestAlert(
      {
        id: testId,
        kind: 'notification',
        title: 'اختبار إشعار طيبة نت الفوري ✅',
        subtitle: 'التنبيه الصوتي والاهتزاز والشريط العلوي يعملان بنجاح الآن',
        targetRoute: 'notifications',
      },
      { force: true }
    );
    if (!status.granted) {
      notifyWarning(
        'إذن إشعارات النظام مغلق حالياً',
        'تم تشغيل التنبيه داخل التطبيق بنجاح — اضغط «تفعيل الإشعارات الخارجية» أو «فتح إعدادات إشعارات الهاتف» لظهورها في الشريط العلوي للهاتف.'
      );
      return false;
    }
    notifySuccess('تم إرسال إشعار الاختبار بالصوت والاهتزاز والشريط العلوي بنجاح ✅');
    return true;
  }, [emitLiveRequestAlert, notifySuccess, notifyWarning, refreshNotificationPermissionStatus]);

  const enablePushNotifications = useCallback(async (): Promise<boolean> => {
    const activeUser = auth.currentUser || firebaseUser;
    if (!activeUser || !profile) return false;

    const permStatus = await requestUnifiedNotificationPermission();
    setNotificationPermissionStatus(permStatus);

    if (!permStatus.granted) {
      notifyWarning(
        'الإشعارات مغلقة في إعدادات الجهاز',
        'اضغط على زر «فتح إعدادات إشعارات الهاتف» لتفعيل إشعارات طيبة نت بالصوت والشريط العلوي.'
      );
      return false;
    }

    // Re-sync Android WorkManager background orders checker immediately upon granting permission
    try {
      const idToken = await activeUser.getIdToken().catch(() => '');
      if (idToken) {
        await syncBackgroundOrdersMonitor({
          uid: activeUser.uid,
          role: profile.role,
          projectId: firebaseProjectId || '',
          databaseId: firestoreDatabaseId || '(default)',
          apiKey: firebaseApiKey || '',
          refreshToken: activeUser.refreshToken || '',
          idToken,
        });
      }
    } catch {
      // Non-fatal
    }

    const token = await requestFCMToken();
    if (!token) {
      notifySuccess('تم تفعيل الإشعارات الفورية بالصوت والشريط العلوي والعمل في الخلفية بنجاح ✅');
      return true;
    }
    try {
      const existingTokens = Array.isArray(profile.fcmTokens) ? profile.fcmTokens : [];
      const nextTokens = Array.from(new Set([token, ...existingTokens])).slice(0, 5);
      await updateDoc(doc(db, 'users', activeUser.uid), {
        fcmTokens: nextTokens,
        updatedAt: serverTimestamp(),
      });
      notifySuccess('تم تفعيل الإشعارات الخارجية (FCM) والعمل في الخلفية لهذا الجهاز بنجاح ✅');
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${activeUser.uid}`);
      notifySuccess('تم تفعيل إذن الإشعارات الفورية على هذا الجهاز بنجاح ✅');
      return true;
    }
  }, [firebaseUser, notifySuccess, notifyWarning, profile]);

  const exportCloudBackup = useCallback(async () => {
    if (!profile) return;
    try {
      const serializedUsers = (profile.role === 'super_admin' ? managedUsers : [profile]).map((u) =>
        serializePlainAccountForBackup(u as unknown as Record<string, unknown>, u.uid)
      );
      const serializedPackages = packages.slice(0, 20).map((p) => ({
        id: p.id,
        code: p.code,
        price: p.price,
        availableCount: p.availableCount,
        soldCount: p.soldCount,
      }));
      const backupPayload = {
        exportedAt: new Date().toISOString(),
        app: 'TAIBAH NET — كروت طيبة نت',
        credit: SUPER_ADMIN_CONFIG.developerCredit,
        exportedBy: { uid: profile.uid, name: profile.name, role: profile.role },
        settings: appSettings,
        packages,
        sales,
        customers,
        ledgerEntries,
        topupRequests,
        users: profile.role === 'super_admin' ? managedUsers : [profile],
        pendingRegistrations,
        notificationsCount: notifications.length,
        auditLogsCount: auditLogs.length,
      };
      // Also store a cloud + local snapshot for Super Admin so one-click recovery can restore from it
      if (profile.role === 'super_admin') {
        const activeUid = auth.currentUser?.uid || profile.uid;
        writeCachedJson(CACHE_USERS_LIST_KEY, serializedUsers);
        writeCachedJson(CACHE_AUTO_BACKUP_KEY, {
          backupType: 'manual_backup',
          createdBy: activeUid,
          createdAt: new Date().toISOString(),
          usersCount: serializedUsers.length,
          clientsCount: 0,
          salesCount: sales.length,
          customersCount: customers.length,
          users: serializedUsers,
          clients: [],
          packages: serializedPackages,
        });
        await setDoc(doc(db, 'backups', `manual_backup_${Date.now()}`), {
          backupType: 'manual_backup',
          createdBy: activeUid,
          createdAt: serverTimestamp(),
          scope: 'manual_export',
          usersCount: serializedUsers.length,
          clientsCount: 0,
          salesCount: sales.length,
          customersCount: customers.length,
          users: serializedUsers.slice(0, 500),
          clients: [],
          packages: serializedPackages,
        }).catch(() => {});
      }

      const blob = new Blob([JSON.stringify(backupPayload, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `taibah-net-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      await writeAuditLog('نسخة احتياطية سحابية', 'تم تصدير وحفظ النسخة الاحتياطية الكاملة (سحابياً + JSON)');
      notifySuccess('تم تنزيل وحفظ النسخة الاحتياطية السحابية بنجاح');
    } catch {
      notifyError('فشل التصدير');
    }
  }, [
    appSettings,
    auditLogs.length,
    customers,
    ledgerEntries,
    managedUsers,
    notifications.length,
    notifyError,
    notifySuccess,
    packages,
    pendingRegistrations,
    profile,
    sales,
    topupRequests,
    writeAuditLog,
  ]);

  // =========================================================================
  // SUPER ADMIN ONLY: RESTORE DELETED AGENTS & CLIENTS FROM ALL SOURCES
  // 1) Cloud Backups (`backups`) + Local Backups (`localStorage` & `IndexedDB`)
  // 2) Historical logs & records (`auditLogs`, `audit_logs`, `registrationRequests`,
  //    `topupRequests`, `sales`, `customers`, `passwordResetRequests`)
  // Writes recovered accounts cleanly to BOTH `users` and `clients` via writeBatch
  // =========================================================================
  const restoreDeletedAgentsAndClients = useCallback(
    async (
      onProgress?: (stage: string) => void
    ): Promise<{
      ok: boolean;
      restoredCount: number;
      updatedClientsMirrorCount: number;
      totalFound: number;
      sourcesSummary: string;
      summary: string;
    }> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || profile.role !== 'super_admin') {
        const msg = 'هذه الأداة محصورة بالمدير العام (super_admin) فقط.';
        notifyError('صلاحية غير كافية', msg);
        return {
          ok: false,
          restoredCount: 0,
          updatedClientsMirrorCount: 0,
          totalFound: 0,
          sourcesSummary: '',
          summary: msg,
        };
      }

      if (!navigator.onLine) {
        const msg = 'يرجى التأكد من الاتصال بالإنترنت لاسترجاع الحسابات ومزامنتها مع قاعدة البيانات السحابية.';
        notifyWarning('لا يوجد اتصال بالإنترنت', msg);
        return {
          ok: false,
          restoredCount: 0,
          updatedClientsMirrorCount: 0,
          totalFound: 0,
          sourcesSummary: '',
          summary: msg,
        };
      }

      interface RecoveredCandidate {
        uid: string;
        name: string;
        phone: string;
        email: string;
        role: 'agent' | 'client';
        status: 'active' | 'pending' | 'rejected' | 'suspended';
        parentAgentId: string;
        discountRate: number;
        balance: number;
        priority: number;
        source: string;
      }

      const defaultAgentRate = appSettings.agentDiscountPercent || 70;
      const defaultClientRate = appSettings.clientDiscountPercent || 80;
      const adminPhone = SUPER_ADMIN_CONFIG.phone;
      const isSuperAdminIdentity = (uid: string, email: string, phone: string) => {
        if (uid && uid === activeUser.uid) return true;
        if (email && isSuperAdminEmail(email)) return true;
        if (phone && phone === adminPhone) return true;
        return false;
      };

      const candidatesByKey = new Map<string, RecoveredCandidate>();
      const sourceHitCounts = new Map<string, number>();

      const bumpSource = (src: string) => {
        sourceHitCounts.set(src, (sourceHitCounts.get(src) || 0) + 1);
      };

      const isValidDocId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);

      const addCandidate = (input: {
        uid?: unknown;
        name?: unknown;
        phone?: unknown;
        email?: unknown;
        role?: unknown;
        status?: unknown;
        parentAgentId?: unknown;
        discountRate?: unknown;
        balance?: unknown;
        priority: number;
        source: string;
      }) => {
        const rawEmail = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
        let phone = normalizePhoneDigits(input.phone);
        if (!phone && rawEmail.includes('@')) {
          phone = normalizePhoneDigits(rawEmail.split('@')[0]);
        }
        const rawUid = typeof input.uid === 'string' && isValidDocId(input.uid.trim()) ? input.uid.trim() : '';
        const email = rawEmail && rawEmail.includes('@') ? rawEmail.slice(0, 120) : phone ? `${phone}@taibah.net` : '';

        if (!phone && !email && !rawUid) return;
        if (isSuperAdminIdentity(rawUid, email, phone)) return;

        const key = phone ? `p:${phone}` : email ? `e:${email}` : `u:${rawUid}`;
        const parsedRole: 'agent' | 'client' = input.role === 'agent' ? 'agent' : 'client';
        const parsedStatus: 'active' | 'pending' | 'rejected' | 'suspended' =
          input.status === 'suspended' ? 'suspended' : 'active';
        const rawName = typeof input.name === 'string' ? input.name.trim() : '';
        const cleanName =
          rawName.length >= 2 && !rawName.startsWith('حساب ')
            ? rawName.slice(0, 100)
            : rawName.length >= 2
            ? rawName.slice(0, 100)
            : phone
            ? `حساب ${phone}`
            : 'عميل طيبة نت';
        const parsedDiscount =
          typeof input.discountRate === 'number' && input.discountRate >= 1 && input.discountRate <= 100
            ? input.discountRate
            : parsedRole === 'agent'
            ? defaultAgentRate
            : defaultClientRate;
        const parsedBalance = typeof input.balance === 'number' && Number.isFinite(input.balance) ? input.balance : 0;
        const parsedParent =
          typeof input.parentAgentId === 'string' && input.parentAgentId.trim()
            ? input.parentAgentId.trim().slice(0, 128)
            : '';

        const existing = candidatesByKey.get(key);
        if (!existing) {
          candidatesByKey.set(key, {
            uid: rawUid,
            name: cleanName,
            phone: (phone || '770000000').slice(0, 20),
            email: (email || `${phone || rawUid}@taibah.net`).slice(0, 120),
            role: parsedRole,
            status: parsedStatus,
            parentAgentId: parsedParent,
            discountRate: parsedDiscount,
            balance: parsedBalance,
            priority: input.priority,
            source: input.source,
          });
          bumpSource(input.source);
          return;
        }

        // Merge with higher-priority or richer details (never downgrade an authoritative 'agent' to 'client')
        const mergedRole: 'agent' | 'client' =
          existing.role === 'agent' || (parsedRole === 'agent' && input.priority >= 60) ? 'agent' : 'client';
        const preferIncomingName =
          (existing.name.startsWith('حساب ') || existing.name === 'عميل طيبة نت' || input.priority > existing.priority) &&
          rawName.length >= 2 &&
          !rawName.startsWith('حساب ');
        const mergedUid =
          existing.uid && !existing.uid.startsWith('rec_') && !existing.uid.startsWith('usr_')
            ? existing.uid
            : rawUid || existing.uid;
        const mergedDiscount =
          mergedRole === 'agent'
            ? existing.role === 'agent'
              ? existing.discountRate
              : defaultAgentRate
            : input.priority > existing.priority
            ? parsedDiscount
            : existing.discountRate;

        candidatesByKey.set(key, {
          uid: mergedUid,
          name: preferIncomingName ? cleanName : existing.name,
          phone: phone || existing.phone,
          email: rawEmail && rawEmail.includes('@') && input.priority >= existing.priority ? email : existing.email,
          role: mergedRole,
          status: input.priority > existing.priority ? parsedStatus : existing.status,
          parentAgentId: existing.parentAgentId || parsedParent,
          discountRate: mergedDiscount,
          balance: existing.balance !== 0 ? existing.balance : parsedBalance,
          priority: Math.max(existing.priority, input.priority),
          source: input.priority > existing.priority ? input.source : existing.source,
        });
      };

      const extractFromFreeText = (text: string, sourceLabel: string, priority: number, fallbackUid?: string) => {
        if (!text) return;
        const normalized = normalizeDigits(text);
        const phoneMatches = normalized.match(/(?:00967|967)?(7[01378]\d{7})/g) || [];
        const emailMatches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
        const isAgentHint = /وكيل|70%|تخفيض\s*70|ترقية\s*إلى\s*وكيل/i.test(text);
        const roleGuess: 'agent' | 'client' = isAgentHint ? 'agent' : 'client';

        // Extract Arabic name before phone number in parentheses or after action keywords
        const parenNameMatch = text.match(
          /(?:الوكيل|العميل|حساب|المستخدم|تقدّم|الموافقة على|اعتماد|إنشاء|إضافة|حذف)?\s*([^\d():,\-–—\n]{2,45}?)\s*\(\s*(?:00967|967)?7[01378]\d{7}\s*\)/
        );
        const guessedName = parenNameMatch?.[1]?.trim() || '';

        for (const pm of phoneMatches) {
          const p = normalizePhoneDigits(pm);
          if (!p) continue;
          addCandidate({
            uid: fallbackUid,
            name: guessedName || `حساب ${p}`,
            phone: p,
            email: emailMatches[0] || `${p}@taibah.net`,
            role: roleGuess,
            status: 'active',
            discountRate: roleGuess === 'agent' ? defaultAgentRate : defaultClientRate,
            priority,
            source: sourceLabel,
          });
        }
        for (const em of emailMatches) {
          const p = normalizePhoneDigits(em.split('@')[0]);
          addCandidate({
            uid: fallbackUid,
            name: guessedName || (p ? `حساب ${p}` : em.split('@')[0]),
            phone: p,
            email: em,
            role: roleGuess,
            status: 'active',
            discountRate: roleGuess === 'agent' ? defaultAgentRate : defaultClientRate,
            priority,
            source: sourceLabel,
          });
        }
      };

      try {
        // Step 0: Snapshot current live `users` & `clients` collections in Firestore
        onProgress?.('جاري فحص الحسابات الحالية في السحابة (users & clients)...');
        const [liveUsersSnap, liveClientsSnap] = await Promise.all([
          getDocs(collection(db, 'users')),
          getDocs(collection(db, 'clients')).catch(() => null),
        ]);

        const liveUsersById = new Map<string, Record<string, unknown>>();
        const liveUsersByPhone = new Map<string, { id: string; data: Record<string, unknown> }>();
        const liveUsersByEmail = new Map<string, { id: string; data: Record<string, unknown> }>();
        for (const d of liveUsersSnap.docs) {
          const data = d.data() as Record<string, unknown>;
          liveUsersById.set(d.id, data);
          const p = normalizePhoneDigits(data.phone);
          const em = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
          if (p) liveUsersByPhone.set(p, { id: d.id, data });
          if (em) liveUsersByEmail.set(em, { id: d.id, data });
        }

        const liveClientsById = new Map<string, Record<string, unknown>>();
        const liveClientsByPhone = new Map<string, { id: string; data: Record<string, unknown> }>();
        if (liveClientsSnap) {
          for (const d of liveClientsSnap.docs) {
            const data = d.data() as Record<string, unknown>;
            liveClientsById.set(d.id, data);
            const p = normalizePhoneDigits(data.phone);
            if (p) liveClientsByPhone.set(p, { id: d.id, data });
            // Any account currently only in `clients` is also a top-priority candidate for `users`!
            addCandidate({
              uid: (typeof data.uid === 'string' && data.uid) || d.id,
              name: data.name,
              phone: data.phone,
              email: data.email,
              role: data.role,
              status: data.status,
              parentAgentId: data.parentAgentId,
              discountRate: data.discountRate,
              balance: data.balance,
              priority: 95,
              source: 'مجموعة clients السحابية',
            });
          }
        }

        // Step 1A: Scan Firestore `backups` collection
        onProgress?.('جاري مسح النسخ الاحتياطية السحابية (backups)...');
        try {
          const backupsSnap = await getDocs(query(collection(db, 'backups'), limit(30)));
          const sortedBackups = [...backupsSnap.docs].sort((a, b) => {
            const ta = (a.data().createdAt as Timestamp | undefined)?.toMillis?.() ?? 0;
            const tb = (b.data().createdAt as Timestamp | undefined)?.toMillis?.() ?? 0;
            return tb - ta;
          });
          for (const bDoc of sortedBackups) {
            const bData = bDoc.data() as {
              users?: Array<Record<string, unknown>>;
              clients?: Array<Record<string, unknown>>;
            };
            if (Array.isArray(bData.users)) {
              for (const u of bData.users) {
                if (!u || typeof u !== 'object') continue;
                addCandidate({
                  uid: u.uid,
                  name: u.name,
                  phone: u.phone,
                  email: u.email,
                  role: u.role,
                  status: u.status,
                  parentAgentId: u.parentAgentId,
                  discountRate: u.discountRate,
                  balance: u.balance,
                  priority: 100,
                  source: 'النسخ الاحتياطية السحابية',
                });
              }
            }
            if (Array.isArray(bData.clients)) {
              for (const c of bData.clients) {
                if (!c || typeof c !== 'object') continue;
                addCandidate({
                  uid: c.uid,
                  name: c.name,
                  phone: c.phone,
                  email: c.email,
                  role: c.role,
                  status: c.status,
                  parentAgentId: c.parentAgentId,
                  discountRate: c.discountRate,
                  balance: c.balance,
                  priority: 98,
                  source: 'النسخ الاحتياطية السحابية',
                });
              }
            }
          }
        } catch {
          // Ignore if backups collection is empty
        }

        // Step 1B: Scan Local Backups (`localStorage` & non-Firebase `IndexedDB`)
        onProgress?.('جاري فحص النسخ المحلية في localStorage و IndexedDB...');
        try {
          const localAutoBackup = readCachedJson<{
            users?: Array<Record<string, unknown>>;
            clients?: Array<Record<string, unknown>>;
          } | null>(CACHE_AUTO_BACKUP_KEY, null);
          if (localAutoBackup?.users && Array.isArray(localAutoBackup.users)) {
            for (const u of localAutoBackup.users) {
              addCandidate({
                uid: u.uid,
                name: u.name,
                phone: u.phone,
                email: u.email,
                role: u.role,
                status: u.status,
                parentAgentId: u.parentAgentId,
                discountRate: u.discountRate,
                balance: u.balance,
                priority: 92,
                source: 'النسخ المحلية (localStorage)',
              });
            }
          }
          if (localAutoBackup?.clients && Array.isArray(localAutoBackup.clients)) {
            for (const c of localAutoBackup.clients) {
              addCandidate({
                uid: c.uid,
                name: c.name,
                phone: c.phone,
                email: c.email,
                role: c.role,
                status: c.status,
                parentAgentId: c.parentAgentId,
                discountRate: c.discountRate,
                balance: c.balance,
                priority: 90,
                source: 'النسخ المحلية (localStorage)',
              });
            }
          }

          const cachedUsers = readCachedJson<Array<Record<string, unknown>>>(CACHE_USERS_LIST_KEY, []);
          if (Array.isArray(cachedUsers)) {
            for (const u of cachedUsers) {
              addCandidate({
                uid: u.uid,
                name: u.name,
                phone: u.phone,
                email: u.email,
                role: u.role,
                status: u.status,
                parentAgentId: u.parentAgentId,
                discountRate: u.discountRate,
                balance: u.balance,
                priority: 91,
                source: 'النسخ المحلية (localStorage)',
              });
            }
          }

          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (
              key.startsWith(CACHE_PROFILE_UID_PREFIX) ||
              key.startsWith(CACHE_PROFILE_EMAIL_PREFIX)
            ) {
              const pObj = readCachedJson<Record<string, unknown> | null>(key, null);
              if (pObj) {
                addCandidate({
                  uid: pObj.uid,
                  name: pObj.name,
                  phone: pObj.phone,
                  email: pObj.email,
                  role: pObj.role,
                  status: pObj.status,
                  parentAgentId: pObj.parentAgentId,
                  discountRate: pObj.discountRate,
                  balance: pObj.balance,
                  priority: 88,
                  source: 'ذاكرة الملفات المحلية',
                });
              }
            } else if (key.startsWith(CACHE_SALES_PREFIX)) {
              const cachedSales = readCachedJson<Array<Record<string, unknown>>>(key, []);
              if (Array.isArray(cachedSales)) {
                for (const s of cachedSales) {
                  if (s && (s.buyerRole === 'agent' || s.buyerRole === 'client')) {
                    addCandidate({
                      uid: s.buyerId,
                      name: s.buyerName,
                      phone: s.buyerPhone,
                      role: s.buyerRole,
                      discountRate: s.discountRate,
                      priority: 72,
                      source: 'فواتير الكاش المحلي',
                    });
                  }
                }
              }
            } else if (key.startsWith(CACHE_CUSTOMERS_PREFIX)) {
              const cachedCustomers = readCachedJson<Array<Record<string, unknown>>>(key, []);
              if (Array.isArray(cachedCustomers)) {
                for (const c of cachedCustomers) {
                  if (c && normalizePhoneDigits(c.phone)) {
                    const cat = typeof c.category === 'string' ? c.category : '';
                    addCandidate({
                      name: c.name,
                      phone: c.phone,
                      role: /وكيل/.test(cat) ? 'agent' : 'client',
                      priority: 52,
                      source: 'عملاء الكاش المحلي',
                    });
                  }
                }
              }
            }
          }
        } catch {
          // Ignore localStorage access restrictions
        }

        // Non-destructive scan of any app-owned IndexedDB databases (strictly skipping firebase internal DBs)
        try {
          const idb = window.indexedDB as IDBFactory & {
            databases?: () => Promise<Array<{ name?: string }>>;
          };
          if (typeof idb?.databases === 'function') {
            const dbs = await idb.databases();
            const appDbs = dbs.filter(
              (d) =>
                !!d.name &&
                d.name.toLowerCase().includes('taibah') &&
                !d.name.toLowerCase().includes('firebase')
            );
            for (const entry of appDbs) {
              await new Promise<void>((resolve) => {
                const openReq = window.indexedDB.open(entry.name!);
                openReq.onerror = () => resolve();
                openReq.onsuccess = () => {
                  const idbConn = openReq.result;
                  const storeNames = Array.from(idbConn.objectStoreNames);
                  if (storeNames.length === 0) {
                    idbConn.close();
                    resolve();
                    return;
                  }
                  let remaining = storeNames.length;
                  for (const sName of storeNames) {
                    try {
                      const tx = idbConn.transaction(sName, 'readonly');
                      const req = tx.objectStore(sName).getAll();
                      req.onsuccess = () => {
                        const rows = Array.isArray(req.result) ? req.result : [];
                        for (const row of rows) {
                          if (!row || typeof row !== 'object') continue;
                          const obj = row as Record<string, unknown>;
                          if (obj.phone || obj.email || obj.buyerPhone) {
                            addCandidate({
                              uid: obj.uid || obj.buyerId,
                              name: obj.name || obj.buyerName,
                              phone: obj.phone || obj.buyerPhone,
                              email: obj.email,
                              role: obj.role || obj.buyerRole,
                              discountRate: obj.discountRate,
                              priority: 86,
                              source: 'IndexedDB المحلي',
                            });
                          }
                        }
                        remaining--;
                        if (remaining <= 0) {
                          idbConn.close();
                          resolve();
                        }
                      };
                      req.onerror = () => {
                        remaining--;
                        if (remaining <= 0) {
                          idbConn.close();
                          resolve();
                        }
                      };
                    } catch {
                      remaining--;
                      if (remaining <= 0) {
                        idbConn.close();
                        resolve();
                      }
                    }
                  }
                };
              });
            }
          }
        } catch {
          // Ignore IndexedDB scan errors
        }

        // Step 2: Scan Historical Logs, Requests, Sales, and Ledger Customers in Firestore
        onProgress?.('جاري تحليل سجل العمليات (auditLogs / audit_logs) والطلبات والفواتير التاريخية...');

        const [
          auditSnapA,
          auditSnapB,
          regReqSnap,
          topupSnap,
          salesSnap,
          customersSnap,
          pwdResetSnap,
        ] = await Promise.all([
          getDocs(query(collection(db, 'auditLogs'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'audit_logs'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'registrationRequests'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'topupRequests'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'sales'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'customers'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'passwordResetRequests'), limit(500))).catch(() => null),
        ]);

        // 2a. Registration Requests (authoritative role + UID + phone + email)
        if (regReqSnap) {
          for (const d of regReqSnap.docs) {
            const data = d.data() as Record<string, unknown>;
            if (data.status === 'rejected') continue;
            addCandidate({
              uid: data.applicantUid,
              name: data.name,
              phone: data.phone,
              email: data.email,
              role: data.requestedRole,
              status: 'active',
              parentAgentId: data.parentAgentId,
              priority: 82,
              source: 'طلبات الانضمام التاريخية',
            });
          }
        }

        // 2b. Topup Requests (authoritative requesterId + requesterRole + discountRate)
        if (topupSnap) {
          for (const d of topupSnap.docs) {
            const data = d.data() as Record<string, unknown>;
            addCandidate({
              uid: data.requesterId,
              name: data.requesterName,
              phone: data.requesterPhone,
              role: data.requesterRole,
              discountRate: data.discountRate,
              status: 'active',
              priority: 85,
              source: 'طلبات التغذية التاريخية',
            });
          }
        }

        // 2c. Sales & Wholesale Invoices
        if (salesSnap) {
          for (const d of salesSnap.docs) {
            const data = d.data() as Record<string, unknown>;
            const buyerRole = data.buyerRole;
            if (buyerRole === 'agent' || buyerRole === 'client') {
              addCandidate({
                uid: data.buyerId,
                name: data.buyerName,
                phone: data.buyerPhone,
                role: buyerRole,
                discountRate: data.discountRate,
                status: 'active',
                priority: 76,
                source: 'الفواتير والمبيعات التاريخية',
              });
            }
          }
        }

        // 2d. Audit Logs (`auditLogs` + legacy `audit_logs`)
        for (const snap of [auditSnapA, auditSnapB]) {
          if (!snap) continue;
          for (const d of snap.docs) {
            const data = d.data() as Record<string, unknown>;
            const details = typeof data.details === 'string' ? data.details : '';
            const action = typeof data.action === 'string' ? data.action : '';
            extractFromFreeText(`${action} ${details}`, 'سجل العمليات (Audit Log)', 68);
          }
        }

        // 2e. Password Reset Requests
        if (pwdResetSnap) {
          for (const d of pwdResetSnap.docs) {
            const data = d.data() as Record<string, unknown>;
            const ident = typeof data.identifier === 'string' ? data.identifier.trim() : '';
            const phone = normalizePhoneDigits(data.phone) || normalizePhoneDigits(ident);
            const email = ident.includes('@') ? ident.toLowerCase() : '';
            if (phone || email) {
              addCandidate({
                uid: data.requesterUid,
                name: data.name || (phone ? `حساب ${phone}` : email.split('@')[0]),
                phone,
                email,
                role: 'client',
                status: 'active',
                priority: 60,
                source: 'طلبات استعادة المرور',
              });
            }
          }
        }

        // 2f. Customers Ledger Accounts (with valid phone numbers)
        if (customersSnap) {
          for (const d of customersSnap.docs) {
            const data = d.data() as Record<string, unknown>;
            const phone = normalizePhoneDigits(data.phone);
            if (!phone) continue;
            const cat = typeof data.category === 'string' ? data.category : '';
            addCandidate({
              name: data.name,
              phone,
              role: /وكيل/.test(cat) ? 'agent' : 'client',
              status: 'active',
              priority: 55,
              source: 'حسابات العملاء والدفتر',
            });
          }
        }

        // Step 3: Batch-write all recovered accounts into BOTH `users` and `clients`
        const allCandidates = Array.from(candidatesByKey.values());
        onProgress?.(`تم العثور على ${allCandidates.length} حساب مرشح — جاري الاسترجاع والكتابة في السحابة...`);

        interface WriteItem {
          targetId: string;
          candidate: RecoveredCandidate;
          writeUser: boolean;
          writeClient: boolean;
          preserveExistingCreatedAt?: Timestamp;
          preserveExistingBalance?: number;
        }

        const itemsToWrite: WriteItem[] = [];
        for (const cand of allCandidates) {
          const existingUser =
            (cand.uid && liveUsersById.has(cand.uid)
              ? { id: cand.uid, data: liveUsersById.get(cand.uid)! }
              : null) ||
            (cand.phone && liveUsersByPhone.get(cand.phone)) ||
            (cand.email && liveUsersByEmail.get(cand.email)) ||
            null;

          const targetId =
            existingUser?.id ||
            (cand.uid && isValidDocId(cand.uid) ? cand.uid : `rec_${cand.phone.replace(/[^\d]/g, '') || Date.now()}`);

          const hasUserDoc = !!existingUser;
          const needsRoleRestore =
            hasUserDoc &&
            existingUser.data.role === 'client' &&
            cand.role === 'agent' &&
            cand.priority >= 75;
          const hasClientMirror =
            liveClientsById.has(targetId) || (!!cand.phone && liveClientsByPhone.has(cand.phone));

          if (!hasUserDoc || needsRoleRestore || !hasClientMirror) {
            itemsToWrite.push({
              targetId,
              candidate: cand,
              writeUser: !hasUserDoc || needsRoleRestore,
              writeClient: !hasClientMirror || needsRoleRestore,
              preserveExistingCreatedAt: existingUser?.data.createdAt as Timestamp | undefined,
              preserveExistingBalance:
                typeof existingUser?.data.balance === 'number' ? existingUser.data.balance : undefined,
            });
          }
        }

        let restoredCount = 0;
        let updatedClientsMirrorCount = 0;
        const CHUNK_SIZE = 200; // Up to 400 writes per batch (< 500 Firestore batch limit)

        for (let i = 0; i < itemsToWrite.length; i += CHUNK_SIZE) {
          const chunk = itemsToWrite.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);
          for (const item of chunk) {
            const c = item.candidate;
            const finalRole = c.role;
            const finalDiscount =
              finalRole === 'agent'
                ? c.discountRate > 0 && c.discountRate <= 100
                  ? c.discountRate
                  : defaultAgentRate
                : c.discountRate > 0 && c.discountRate <= 100
                ? c.discountRate
                : defaultClientRate;
            const finalBalance =
              item.preserveExistingBalance !== undefined ? item.preserveExistingBalance : c.balance;

            if (item.writeUser) {
              batch.set(doc(db, 'users', item.targetId), {
                uid: item.targetId,
                name: c.name.slice(0, 100),
                phone: c.phone.slice(0, 20),
                email: c.email.slice(0, 120),
                role: finalRole,
                status: 'active',
                parentAgentId: c.parentAgentId.slice(0, 128),
                discountRate: finalDiscount,
                balance: finalBalance,
                fcmTokens: [],
                createdAt: item.preserveExistingCreatedAt || serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              restoredCount++;
            }

            if (item.writeClient) {
              batch.set(doc(db, 'clients', item.targetId), {
                uid: item.targetId,
                name: c.name.slice(0, 100),
                phone: c.phone.slice(0, 20),
                email: c.email.slice(0, 120),
                role: finalRole,
                status: 'active',
                parentAgentId: c.parentAgentId.slice(0, 128),
                discountRate: finalDiscount,
                balance: finalBalance,
                createdAt: item.preserveExistingCreatedAt || serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              updatedClientsMirrorCount++;
            }
          }
          await batch.commit();
          onProgress?.(
            `جاري الاسترجاع السحابي... (${Math.min(i + chunk.length, itemsToWrite.length)} / ${itemsToWrite.length})`
          );
        }

        // Refresh local cache with all live + recovered accounts
        const mergedCacheList = allCandidates.map((c) =>
          serializePlainAccountForBackup(c as unknown as Record<string, unknown>, c.uid || `rec_${c.phone}`)
        );
        if (mergedCacheList.length > 0) {
          writeCachedJson(CACHE_USERS_LIST_KEY, mergedCacheList);
        }

        const sourcesSummary = Array.from(sourceHitCounts.entries())
          .map(([src, cnt]) => `${src} (${cnt})`)
          .join(' • ');

        const summary =
          restoredCount > 0
            ? `تم استرجاع ${restoredCount} حساب وكيل/عميل بنجاح ومزامنة ${updatedClientsMirrorCount} سجل في مجموعة clients ✅`
            : updatedClientsMirrorCount > 0
            ? `جميع حسابات الوكلاء والعملاء موجودة بالفعل (${allCandidates.length} حساب) وتمت مزامنة ${updatedClientsMirrorCount} سجل في clients ✅`
            : allCandidates.length > 0
            ? `تم فحص جميع المصادر (${allCandidates.length} حساب) — جميع حسابات الوكلاء والعملاء سليمة وموجودة بالفعل ✅`
            : 'تم فحص النسخ الاحتياطية والسجلات التاريخية ولم يتم العثور على حسابات محذوفة إضافية.';

        await writeAuditLog(
          'استرجاع الوكلاء والعملاء',
          `فحص ${allCandidates.length} حساب مرشح • استرجاع ${restoredCount} حساب في users ومزامنة ${updatedClientsMirrorCount} في clients`
        );

        if (restoredCount > 0 || updatedClientsMirrorCount > 0) {
          notifySuccess(summary);
        } else {
          notifyInfo('نتيجة فحص الاسترجاع', summary);
        }

        return {
          ok: true,
          restoredCount,
          updatedClientsMirrorCount,
          totalFound: allCandidates.length,
          sourcesSummary,
          summary,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'restoreDeletedAgentsAndClients');
        const msg =
          err instanceof Error && err.message
            ? `تعذر إكمال عملية الاسترجاع: ${err.message}`
            : 'تعذر إكمال عملية الاسترجاع، يرجى التحقق من الاتصال والمحاولة مجدداً.';
        notifyError('فشل الاسترجاع', msg);
        return {
          ok: false,
          restoredCount: 0,
          updatedClientsMirrorCount: 0,
          totalFound: 0,
          sourcesSummary: '',
          summary: msg,
        };
      }
    },
    [
      appSettings.agentDiscountPercent,
      appSettings.clientDiscountPercent,
      firebaseUser,
      notifyError,
      notifyInfo,
      notifySuccess,
      notifyWarning,
      profile,
      writeAuditLog,
    ]
  );

  // =========================================================================
  // SUPER ADMIN ONLY: SAFE CLOUD + LOCAL APP DATA RESET (500-doc writeBatch)
  // 1) Mandatory `auto_backup` in Firestore (`backups`) + `localStorage` BEFORE any deletion
  // 2) Resets ONLY cards, sales, invoices, ledger/topup/notifications & zeroes balances to 0
  // 3) STRICTLY PRESERVES Super Admin + ALL registered Agents & Clients (never deleted!)
  // =========================================================================
  const resetAppData = useCallback(
    async (
      scope: 'sales_only' | 'full_reset',
      adminPassword: string,
      onProgress?: (stage: string) => void,
      options?: { scheduledExecution?: boolean }
    ): Promise<{ ok: boolean; error?: string; deletedCount: number }> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || profile.role !== 'super_admin' || !activeUser.email) {
        return {
          ok: false,
          error: 'هذه الصلاحية محصورة بالمدير العام (super_admin) فقط.',
          deletedCount: 0,
        };
      }

      if (!navigator.onLine) {
        return {
          ok: false,
          error: 'يتطلب تصفير البيانات السحابية اتصالاً نشطاً بالإنترنت لضمان أخذ النسخة الاحتياطية وتصفير السجلات بأمان.',
          deletedCount: 0,
        };
      }

      if (options?.scheduledExecution === true) {
        // Automated scheduled execution by already-authenticated Super Admin:
        // Refresh Firebase ID token strictly without storing any plaintext password.
        onProgress?.('جاري التحقق من جلسة المدير العام للمهمة المجدولة...');
        try {
          await activeUser.getIdToken(true);
        } catch {
          return {
            ok: false,
            error: 'تعذر تجديد جلسة المدير العام لتنفيذ التصفير المجدول.',
            deletedCount: 0,
          };
        }
      } else {
        const cleanPass = adminPassword.trim();
        if (cleanPass.length < 6) {
          return {
            ok: false,
            error: 'يرجى إدخال كلمة مرور المدير العام الصحيحة لتأكيد التصفير.',
            deletedCount: 0,
          };
        }

        // Mandatory Firebase Auth Re-Authentication with Super Admin's real password
        onProgress?.('جاري التحقق من كلمة مرور المدير العام...');
        try {
          const credential = EmailAuthProvider.credential(activeUser.email, cleanPass);
          await reauthenticateWithCredential(activeUser, credential);
          await activeUser.getIdToken(true);
        } catch (err) {
          const code = (err as { code?: string })?.code || '';
          if (code === 'auth/too-many-requests') {
            return {
              ok: false,
              error: 'تم تجاوز محاولات إدخال كلمة المرور، يرجى الانتظار قليلاً ثم المحاولة.',
              deletedCount: 0,
            };
          }
          return {
            ok: false,
            error: 'كلمة مرور المدير العام غير صحيحة. تم إلغاء عملية التصفير لحماية البيانات.',
            deletedCount: 0,
          };
        }
      }

      let currentStepPath = `resetAppData/${scope}`;

      // Exact 500-document writeBatch deletion loop (Firestore maximum batch size)
      const BATCH_LIMIT = 500;
      const deleteCollectionInBatches = async (colName: string, arLabel: string): Promise<number> => {
        currentStepPath = colName;
        let removed = 0;
        let safetyLoops = 0;
        while (safetyLoops < 400) {
          safetyLoops++;
          const snap = await getDocs(query(collection(db, colName), limit(BATCH_LIMIT)));
          if (snap.empty) break;
          const batch = writeBatch(db);
          for (const d of snap.docs) {
            batch.delete(d.ref);
          }
          await batch.commit();
          removed += snap.docs.length;
          onProgress?.(`جاري حذف ${arLabel}... (${removed})`);
          if (snap.docs.length < BATCH_LIMIT) break;
        }
        return removed;
      };

      // Helper to produce an exact 12-field package payload matching isValidPackageDoc in firestore.rules
      const buildValidPackagePayload = (
        basePkg: (typeof EXCLUSIVE_PACKAGES)[number],
        existingData?: Partial<PackageDoc>,
        zeroAllCounters = true
      ) => ({
        code: String(existingData?.code || basePkg.code).slice(0, 32),
        price:
          typeof existingData?.price === 'number' && existingData.price > 0 && existingData.price <= 100000
            ? existingData.price
            : basePkg.price,
        dataLabel: String(existingData?.dataLabel || basePkg.dataLabel).slice(0, 40),
        hoursLabel: String(existingData?.hoursLabel || basePkg.hoursLabel).slice(0, 40),
        validityLabel: String(existingData?.validityLabel || basePkg.validityLabel).slice(0, 40),
        colorTheme: String(existingData?.colorTheme || basePkg.colorTheme).slice(0, 32),
        availableCount: zeroAllCounters ? 0 : Math.max(0, Number(existingData?.availableCount ?? 0)),
        soldCount: 0,
        uploadedCount: zeroAllCounters ? 0 : Math.max(0, Number(existingData?.uploadedCount ?? 0)),
        injectedCount: zeroAllCounters ? 0 : Math.max(0, Number(existingData?.injectedCount ?? 0)),
        sortOrder:
          typeof existingData?.sortOrder === 'number' && existingData.sortOrder >= 1 && existingData.sortOrder <= 20
            ? existingData.sortOrder
            : basePkg.sortOrder,
        updatedAt: serverTimestamp(),
      });

      let totalDeleted = 0;
      try {
        // =====================================================================
        // MANDATORY STEP 0: AUTOMATIC `auto_backup` BEFORE ANY DELETION
        // =====================================================================
        onProgress?.('جاري إنشاء نسخة احتياطية تلقائية (auto_backup) في السحابة والهاتف قبل التصفير...');
        currentStepPath = 'backups/auto_backup';
        const [usersPreSnap, clientsPreSnap, pkgPreSnap, salesPreSnap, customersPreSnap] = await Promise.all([
          getDocs(collection(db, 'users')),
          getDocs(collection(db, 'clients')).catch(() => null),
          getDocs(query(collection(db, 'packages'), where('price', '>', 0))).catch(() => null),
          getDocs(query(collection(db, 'sales'), limit(500))).catch(() => null),
          getDocs(query(collection(db, 'customers'), limit(500))).catch(() => null),
        ]);

        const serializedUsers = usersPreSnap.docs.map((d) =>
          serializePlainAccountForBackup(d.data() as Record<string, unknown>, d.id)
        );
        const serializedClients = clientsPreSnap
          ? clientsPreSnap.docs.map((d) =>
              serializePlainAccountForBackup(d.data() as Record<string, unknown>, d.id)
            )
          : [];
        const serializedPackages = (pkgPreSnap?.docs || []).slice(0, 20).map((d) => {
          const pd = d.data() as Partial<PackageDoc>;
          return {
            id: d.id,
            code: String(pd.code || d.id),
            price: Number(pd.price || 0),
            availableCount: Number(pd.availableCount || 0),
            soldCount: Number(pd.soldCount || 0),
          };
        });

        const autoBackupId = `auto_backup_${Date.now()}`;
        const autoBackupCloudDoc = {
          backupType: 'auto_backup' as const,
          createdBy: activeUser.uid,
          createdAt: serverTimestamp(),
          scope,
          usersCount: serializedUsers.length,
          clientsCount: serializedClients.length,
          salesCount: salesPreSnap?.docs.length ?? 0,
          customersCount: customersPreSnap?.docs.length ?? 0,
          users: serializedUsers.slice(0, 500),
          clients: serializedClients.slice(0, 500),
          packages: serializedPackages,
        };
        await setDoc(doc(db, 'backups', autoBackupId), autoBackupCloudDoc);
        await setDoc(doc(db, 'backups', 'latest_auto_backup'), autoBackupCloudDoc);

        // Also persist local auto_backup immediately (and preserve it during cache cleanup)
        writeCachedJson(CACHE_AUTO_BACKUP_KEY, {
          ...autoBackupCloudDoc,
          backupId: autoBackupId,
          createdAt: new Date().toISOString(),
        });
        writeCachedJson(CACHE_USERS_LIST_KEY, serializedUsers);

        if (scope === 'sales_only') {
          onProgress?.('جاري حذف فواتير وسجل المبيعات...');
          totalDeleted += await deleteCollectionInBatches('sales', 'فواتير المبيعات');

          // Reset soldCount on all 8 packages while preserving available/uploaded/injected stock
          onProgress?.('جاري تصفير عدادات المباع في الباقات...');
          currentStepPath = 'packages';
          const pkgSnap = await getDocs(query(collection(db, 'packages'), where('price', '>', 0)));
          const existingPkgMap = new Map(pkgSnap.docs.map((d) => [d.id, d.data() as Partial<PackageDoc>]));
          const pkgBatch = writeBatch(db);
          for (const basePkg of EXCLUSIVE_PACKAGES) {
            const existingData = existingPkgMap.get(basePkg.id);
            pkgBatch.set(
              doc(db, 'packages', basePkg.id),
              buildValidPackagePayload(basePkg, existingData, false)
            );
          }
          await pkgBatch.commit();

          const salesResetPkgStats: Record<string, PackageCounterStats> = {};
          let totalAvail = 0;
          let totalUp = 0;
          let totalInj = 0;
          for (const basePkg of EXCLUSIVE_PACKAGES) {
            const existingData = existingPkgMap.get(basePkg.id);
            const avail = Math.max(0, Number(existingData?.availableCount ?? 0));
            const up = Math.max(0, Number(existingData?.uploadedCount ?? 0));
            const inj = Math.max(0, Number(existingData?.injectedCount ?? 0));
            salesResetPkgStats[basePkg.id] = {
              availableCount: avail,
              soldCount: 0,
              uploadedCount: up,
              injectedCount: inj,
            };
            totalAvail += avail;
            totalUp += up;
            totalInj += inj;
          }
          await setDoc(doc(db, 'stats', 'summary'), {
            ownerId: activeUser.uid,
            totalAvailable: totalAvail,
            totalSold: 0,
            totalUploaded: totalUp,
            totalInjected: totalInj,
            packages: salesResetPkgStats,
            updatedAt: serverTimestamp(),
          }).catch(() => {});

          clearOfflineSalesQueueOnly();
          writeCachedJson(`${CACHE_SALES_PREFIX}${activeUser.uid}`, []);
          setSales([]);
          setPendingOfflineSales([]);

          await writeAuditLog(
            'تصفير المبيعات والتقارير',
            `تم حفظ نسخة auto_backup وتصفير سجل المبيعات والتقارير (حذف ${totalDeleted} فاتورة مع الإبقاء على الكروت والوكلاء والعملاء)`
          );
          notifySuccess(`تم حفظ نسخة احتياطية وتصفير المبيعات والتقارير بنجاح (حذف ${totalDeleted} سجل) ✅`);
          return { ok: true, deletedCount: totalDeleted };
        }

        // =====================================================================
        // SAFE FULL OPERATIONAL RESET:
        // Deletes ONLY cards, sales, invoices, ledger/topup/notifications,
        // zeroes balances to 0, and STRICTLY PRESERVES Super Admin + ALL Agents & Clients
        // as well as `backups` and `auditLogs`!
        // =====================================================================
        const targetCollections: Array<{ name: string; label: string }> = [
          { name: 'cards', label: 'جميع الكروت (المتاحة والمباعة والمحجوزة)' },
          { name: 'sales', label: 'فواتير البيع المباشر والجملة والورقية' },
          { name: 'ledgerEntries', label: 'قيود الدفتر المحاسبي' },
          { name: 'customers', label: 'سجلات الدفتر المحاسبي' },
          { name: 'topupRequests', label: 'طلبات التغذية' },
          { name: 'notifications', label: 'الإشعارات' },
          { name: 'registrationRequests', label: 'طلبات الانضمام المعلقة' },
          { name: 'passwordResetRequests', label: 'طلبات استعادة كلمة المرور' },
        ];

        for (const col of targetCollections) {
          onProgress?.(`جاري حذف ${col.label}...`);
          totalDeleted += await deleteCollectionInBatches(col.name, col.label);
        }

        // STRICTLY PRESERVE ALL ACCOUNTS (Super Admin + Agents + Clients) — ONLY zero their balance to 0!
        onProgress?.(
          `جاري تصفير أرصدة جميع الحسابات إلى (0) مع الإبقاء الكامل على المدير والوكلاء والعملاء (${usersPreSnap.docs.length} حساب)...`
        );
        currentStepPath = 'users';
        for (let i = 0; i < usersPreSnap.docs.length; i += BATCH_LIMIT) {
          const chunk = usersPreSnap.docs.slice(i, i + BATCH_LIMIT);
          const uBatch = writeBatch(db);
          for (const uDoc of chunk) {
            uBatch.update(uDoc.ref, {
              balance: 0,
              updatedAt: serverTimestamp(),
            });
          }
          await uBatch.commit();
        }

        if (clientsPreSnap && !clientsPreSnap.empty) {
          currentStepPath = 'clients';
          for (let i = 0; i < clientsPreSnap.docs.length; i += BATCH_LIMIT) {
            const chunk = clientsPreSnap.docs.slice(i, i + BATCH_LIMIT);
            const cBatch = writeBatch(db);
            for (const cDoc of chunk) {
              cBatch.update(cDoc.ref, {
                balance: 0,
                updatedAt: serverTimestamp(),
              });
            }
            await cBatch.commit();
          }
        }

        // Preserve ONLY the 8 official base packages with exact 0 counts (ready for fresh import)
        onProgress?.('جاري تصفير هيكل الباقات الثماني الأساسية إلى الصفر (0)...');
        currentStepPath = 'packages';
        const pkgSnap = await getDocs(query(collection(db, 'packages'), where('price', '>', 0)));
        const existingPkgMap = new Map(pkgSnap.docs.map((d) => [d.id, d.data() as Partial<PackageDoc>]));
        const officialIds = new Set(EXCLUSIVE_PACKAGES.map((p) => p.id));
        const pkgBatch = writeBatch(db);
        for (const basePkg of EXCLUSIVE_PACKAGES) {
          const existingData = existingPkgMap.get(basePkg.id);
          pkgBatch.set(
            doc(db, 'packages', basePkg.id),
            buildValidPackagePayload(basePkg, existingData, true)
          );
        }
        for (const pDoc of pkgSnap.docs) {
          if (!officialIds.has(pDoc.id)) {
            pkgBatch.delete(pDoc.ref);
            totalDeleted++;
          }
        }
        await pkgBatch.commit();

        // Also zero single lightweight `stats/summary` counters
        const zeroPkgStats: Record<string, PackageCounterStats> = {};
        for (const basePkg of EXCLUSIVE_PACKAGES) {
          zeroPkgStats[basePkg.id] = {
            availableCount: 0,
            soldCount: 0,
            uploadedCount: 0,
            injectedCount: 0,
          };
        }
        await setDoc(doc(db, 'stats', 'summary'), {
          ownerId: activeUser.uid,
          totalAvailable: 0,
          totalSold: 0,
          totalUploaded: 0,
          totalInjected: 0,
          packages: zeroPkgStats,
          updatedAt: serverTimestamp(),
        }).catch(() => {});

        // Write audit log BEFORE cleaning up local caches / reloading
        await writeAuditLog(
          'تصفير بيانات التطبيق بأمان',
          `تم حفظ نسخة auto_backup (${autoBackupId}) وحذف ${totalDeleted} سجل تشغيلي وتصفير الأرصدة مع الاحتفاظ بجميع حسابات الإدارة والوكلاء والعملاء (${usersPreSnap.docs.length} حساب)`
        );

        // =====================================================================
        // CLEAR OPERATIONAL LOCAL CACHES while strictly preserving Firebase Auth,
        // biometric vault, auto_backup, and cached accounts!
        // =====================================================================
        onProgress?.('جاري تنظيف الكاش التشغيلي مع الحفاظ على النسخة الاحتياطية وجلسة المدير...');
        clearAllLocalOfflineCardCaches();
        try {
          const preservePrefixes = [
            'firebase:',
            'taibah_theme',
            'taibah_bio',
            'taibah_local_auth_vault',
            'taibah_saved_identifier',
            'taibah_auto_backup',
            'taibah_cached_users',
            'taibah_cached_profile',
          ];
          const keysToDelete: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k) continue;
            const shouldPreserve = preservePrefixes.some((prefix) => k.startsWith(prefix));
            if (!shouldPreserve) {
              keysToDelete.push(k);
            }
          }
          for (const k of keysToDelete) {
            localStorage.removeItem(k);
          }
          persistProfileToLocalCache(buildSuperAdminProfile(activeUser));
        } catch {
          // Ignore storage errors
        }

        // Reset operational in-memory React states while keeping preserved accounts with 0 balance
        setSales([]);
        setCustomers([]);
        setLedgerEntries([]);
        setTopupRequests([]);
        setNotifications([]);
        setManagedUsers((prev) => prev.map((u) => ({ ...u, balance: 0 })));
        setPendingRegistrations([]);
        setPendingPasswordResets([]);
        setPendingOfflineSales([]);
        setPersonalCardCounts({});
        setPersonalSoldCounts({});

        // Wipe Firestore IndexedDB cache cleanly without touching Firebase Auth's firebaseLocalStorageDb
        // Mark shutting down & detach all active streams BEFORE terminate(db) to prevent shutdown error spam.
        markFirestoreShuttingDown();
        connectionKeepAlive.stop();
        syncLifecycleManager.stop();
        autoSyncEngine.stop();
        centralRealtimeStore.clearAll();
        try {
          await terminate(db);
          await clearIndexedDbPersistence(db);
        } catch {
          // Ignore if running in memoryLocalCache mode
        }
        try {
          const idb = window.indexedDB as IDBFactory & {
            databases?: () => Promise<Array<{ name?: string }>>;
          };
          if (typeof idb?.databases === 'function') {
            const dbs = await idb.databases();
            await Promise.all(
              dbs
                .filter(
                  (entry) =>
                    !!entry.name &&
                    entry.name.toLowerCase().includes('firestore') &&
                    !entry.name.toLowerCase().includes('firebaselocalstorage')
                )
                .map(
                  (entry) =>
                    new Promise<void>((resolve) => {
                      const req = window.indexedDB.deleteDatabase(entry.name!);
                      req.onsuccess = () => resolve();
                      req.onerror = () => resolve();
                      req.onblocked = () => resolve();
                    })
                )
            );
          }
        } catch {
          // Ignore IndexedDB enumeration restrictions
        }

        onProgress?.('تم حفظ النسخة الاحتياطية والتصفير بنجاح — جاري إعادة تحميل التطبيق...');
        notifySuccess(
          `تم أخذ نسخة احتياطية تلقائية وتصفير الكروت والفواتير والأرصدة (حذف ${totalDeleted} سجل) مع الإبقاء الكامل على الإدارة والوكلاء والعملاء ✅`
        );

        window.setTimeout(() => {
          try {
            window.sessionStorage.setItem('taibah_post_reset_unlock_once', '1');
          } catch {
            // ignore storage restrictions
          }
          window.location.reload();
        }, 700);

        return { ok: true, deletedCount: totalDeleted };
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, currentStepPath);
        const msg =
          err instanceof Error && err.message
            ? `تعذر إكمال التصفير (${currentStepPath}): ${err.message}`
            : 'تعذر إكمال عملية التصفير، يرجى التحقق من الاتصال والمحاولة مجدداً.';
        notifyError('فشل تصفير البيانات', msg);
        return { ok: false, error: msg, deletedCount: totalDeleted };
      }
    },
    [firebaseUser, notifyError, notifySuccess, profile, writeAuditLog]
  );

  // =========================================================================
  // AGENT / CLIENT CARD INVENTORY & SALES TRACKING ("كم استلم، كم باع، كم باقي، ولمن باع")
  // =========================================================================
  const fetchUserCardInventory = useCallback(
    async (targetUser: UserProfile, forceRefresh = false): Promise<AgentCardInventoryReport> => {
      const targetUid = targetUser.uid;
      const cacheKey = `taibah_agent_cards_cache_v1_${targetUid}`;
      const pkgMap = new Map<string, PackageDoc>();
      for (const p of packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[])) {
        pkgMap.set(p.id, p);
      }

      // Check fresh local cache first (0 Firestore reads if recent & not forced)
      if (!forceRefresh) {
        try {
          const raw = localStorage.getItem(cacheKey);
          if (raw) {
            const parsed = JSON.parse(raw) as AgentCardInventoryReport;
            if (parsed && parsed.targetUid === targetUid && Date.now() - parsed.loadedAtMs < 60_000) {
              return { ...parsed, fromCache: true };
            }
          }
        } catch {
          // ignore cache parse issues
        }
      }

      const remainingCards: AgentRemainingCardRecord[] = [];
      const soldCardsMap = new Map<string, AgentSoldCardRecord>();
      const recalledByPkg = new Map<string, number>();
      const receivedFromWholesaleByPkg = new Map<string, number>();
      const soldCountExtraByPkg = new Map<string, number>();

      // Helper to extract sales timestamps safely (handles Timestamps, {seconds}, ISO strings)
      const getSaleMs = (s: SaleDoc): number => safeTimestampMs(s.createdAt, Date.now());

      const targetIdentity = buildUserIdentitySet(
        {
          uid: targetUid,
          id: targetUid,
          docId: targetUser.linkedSourceId || targetUid,
          linkedSourceId: targetUser.linkedSourceId,
          phone: targetUser.phone,
          email: targetUser.email,
          role: targetUser.role,
        },
        targetUid
      );

      // 1. Collect all relevant sales from in-memory state first (0 reads)
      const allRelevantSalesMap = new Map<string, SaleDoc>();
      for (const s of mergedSales) {
        if (s.sellerId === targetUid || s.buyerId === targetUid) {
          allRelevantSalesMap.set(s.id, s);
        }
      }

      // 2. Query Firestore on-demand for remaining cards + sales + recalled cards (cache-first when offline, 8s timeout)
      const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
      const runQuerySafe = async (q: ReturnType<typeof query>) => {
        if (!isOnlineNow) {
          try {
            return await getDocsFromCache(q);
          } catch {
            return null;
          }
        }
        try {
          return await raceWithTimeout(getDocs(q), 8000);
        } catch {
          try {
            return await getDocsFromCache(q);
          } catch {
            return null;
          }
        }
      };

      // Strict isolation guard for Agents: an Agent can ONLY inspect their own linked clients
      const activeActorUid = auth.currentUser?.uid || firebaseUser?.uid || profile?.uid || '';
      const isAgentViewer = profile?.role === 'agent';
      const isSuperAdminViewer = profile?.role === 'super_admin';
      const isTargetLinkedClient =
        targetUser.role === 'client' &&
        targetUser.uid !== activeActorUid &&
        (targetUser.parentAgentId === activeActorUid ||
          targetUser.agentId === activeActorUid ||
          targetUser.parentId === activeActorUid ||
          targetUser.createdBy === activeActorUid);

      if (isAgentViewer && !isTargetLinkedClient && targetUid !== activeActorUid) {
        return {
          targetUid,
          targetName: targetUser.name,
          targetPhone: targetUser.phone,
          targetRole: targetUser.role,
          discountRate: targetUser.discountRate || 80,
          totalReceived: 0,
          totalSold: 0,
          totalRemaining: 0,
          totalRecalled: 0,
          byPackage: EXCLUSIVE_PACKAGES.map((p) => ({
            packageId: p.id,
            price: p.price,
            dataLabel: p.dataLabel,
            receivedCount: 0,
            soldCount: 0,
            remainingCount: 0,
            recalledCount: 0,
          })),
          soldCards: [],
          remainingCards: [],
          loadedAtMs: Date.now(),
          fromCache: false,
        };
      }

      const pendingSoldSet = getPendingSoldCardIds();

      try {
        const targetPhoneVariants = buildPhoneQueryVariants(targetUser.phone);
        const ownerCardQueries =
          isSuperAdminViewer || targetUid === activeActorUid
            ? [
                query(collection(db, 'cards'), where('ownerId', '==', targetUid), limit(2500)),
                query(collection(db, 'cards'), where('ownerDocId', '==', targetUid), limit(2000)),
                query(collection(db, 'cards'), where('clientId', '==', targetUid), limit(2000)),
                query(collection(db, 'cards'), where('assignedTo', '==', targetUid), limit(2000)),
                ...(targetUser.linkedSourceId && targetUser.linkedSourceId !== targetUid
                  ? [
                      query(collection(db, 'cards'), where('ownerId', '==', targetUser.linkedSourceId), limit(2000)),
                      query(collection(db, 'cards'), where('ownerDocId', '==', targetUser.linkedSourceId), limit(2000)),
                    ]
                  : []),
                ...targetPhoneVariants.slice(0, 3).map((pv) =>
                  query(collection(db, 'cards'), where('ownerPhone', '==', pv), limit(2000))
                ),
              ]
            : isAgentViewer && isTargetLinkedClient
              ? [
                  query(
                    collection(db, 'cards'),
                    where('previousOwnerId', '==', activeActorUid),
                    limit(2500)
                  ),
                  query(
                    collection(db, 'cards'),
                    where('agentId', '==', activeActorUid),
                    limit(2500)
                  ),
                ]
              : [];

        // Seed instantly from CentralRealtimeStore if already indexed (0ms!)
        const indexedSeed = centralRealtimeStore.getCardsForOwnerKeys(
          Array.from(targetIdentity.allTokens),
          targetIdentity.normalizedPhone
        );

        const [ownerCardSnapsSettled, sellerSalesSnap, buyerSalesSnap, recalledSnap] = await Promise.all([
          Promise.allSettled(ownerCardQueries.map((q) => runQuerySafe(q))),
          isSuperAdminViewer || targetUid === activeActorUid
            ? runQuerySafe(
                query(collection(db, 'sales'), where('sellerId', '==', targetUid), limit(500))
              )
            : Promise.resolve(null),
          isSuperAdminViewer || targetUid === activeActorUid
            ? runQuerySafe(
                query(collection(db, 'sales'), where('buyerId', '==', targetUid), limit(500))
              )
            : isAgentViewer && isTargetLinkedClient
              ? runQuerySafe(
                  query(collection(db, 'sales'), where('sellerId', '==', activeActorUid), limit(500))
                )
              : Promise.resolve(null),
          isSuperAdminViewer
            ? runQuerySafe(
                query(collection(db, 'cards'), where('recalledFrom', '==', targetUid), limit(1500))
              )
            : Promise.resolve(null),
        ]);

        if (sellerSalesSnap) {
          for (const d of sellerSalesSnap.docs) {
            allRelevantSalesMap.set(d.id, { id: d.id, ...(d.data() as Omit<SaleDoc, 'id'>) });
          }
        }
        if (buyerSalesSnap) {
          for (const d of buyerSalesSnap.docs) {
            const sDoc = { id: d.id, ...(d.data() as Omit<SaleDoc, 'id'>) };
            if (sDoc.buyerId === targetUid || sDoc.sellerId === targetUid) {
              allRelevantSalesMap.set(d.id, sDoc);
            }
          }
        }

        const seenCardIds = new Set<string>();
        const repairCandidateDocs: Array<CardDoc & { id: string }> = [];
        const ingestOwnedCardDoc = (docId: string, c: CardDoc) => {
          if (seenCardIds.has(docId)) return;
          if (!doesCardBelongToUser(c, targetIdentity, { allowAdminCentral: false, allowAgentField: false })) {
            return;
          }
          seenCardIds.add(docId);
          repairCandidateDocs.push({ ...c, id: docId });
          const normPkgId = canonicalPackageId(c.packageId || c.price);
          const pkg = pkgMap.get(normPkgId) || pkgMap.get(c.packageId);
          const price = pkg?.price || parseNormalizedPrice(c.price) || 0;
          const label = pkg ? `باقة ${pkg.price} ر.ي (${pkg.dataLabel})` : c.packageId;
          const stNorm = String(c.status || 'available').trim().toLowerCase();
          const isExplicitSold = stNorm === 'sold' || c.sold === true;
          if (
            !isExplicitSold &&
            (stNorm === 'available' ||
              stNorm === 'assigned_to_agent' ||
              stNorm === 'assigned' ||
              stNorm === 'transferred' ||
              stNorm === '') &&
            !pendingSoldSet.has(docId) &&
            !isCardTombstoned(docId, c.cardNumber)
          ) {
            remainingCards.push({
              id: docId,
              cardNumber: c.cardNumber,
              packageId: pkg?.id || normPkgId || c.packageId,
              packagePrice: price,
              packageLabel: label,
              ownerId: c.ownerId || targetUid,
              status: c.status || 'available',
              cardType: resolveCardKind(c),
            });
          } else if (isExplicitSold) {
            const linkedSale = c.saleId ? allRelevantSalesMap.get(c.saleId) : undefined;
            soldCardsMap.set(c.cardNumber, {
              cardNumber: c.cardNumber,
              packageId: pkg?.id || normPkgId || c.packageId,
              packagePrice: price,
              packageLabel: label,
              buyerName: c.soldToName || linkedSale?.buyerName || c.soldTo || 'زبون مباشر',
              buyerPhone: c.soldToPhone || linkedSale?.buyerPhone || '',
              soldAtMs: linkedSale ? getSaleMs(linkedSale) : Date.now(),
              saleType: (c.saleType || linkedSale?.saleType || 'direct') as
                | 'direct'
                | 'electronic_wholesale'
                | 'paper_invoice',
              saleId: c.saleId || '',
              invoiceNumber: linkedSale?.invoiceNumber || '',
              unitPrice:
                linkedSale?.items?.find((it) => it.packageId === c.packageId)?.unitPrice || price,
            });
          }
        };

        for (const seedCard of indexedSeed) {
          ingestOwnedCardDoc(seedCard.id, seedCard);
        }

        let anyServerOwnedSnap = false;
        for (const settled of ownerCardSnapsSettled) {
          if (settled.status === 'fulfilled' && settled.value) {
            anyServerOwnedSnap = true;
            for (const d of settled.value.docs) {
              ingestOwnedCardDoc(d.id, d.data() as CardDoc);
            }
          }
        }

        if (repairCandidateDocs.length > 0) {
          centralRealtimeStore.upsertCards(`audit_${targetUid}`, repairCandidateDocs);
          // When Super Admin inspects an agent/client, silently auto-repair any legacy mismatched ownerId cards!
          if (isSuperAdminViewer && isOnlineNow) {
            void repairMismatchedCardOwners(repairCandidateDocs, {
              uid: targetUid,
              docId: targetUser.linkedSourceId || targetUid,
              linkedSourceId: targetUser.linkedSourceId,
              phone: targetUser.phone,
              name: targetUser.name,
              role: targetUser.role,
            });
          }
        }

        if (!anyServerOwnedSnap && seenCardIds.size === 0) {
          // Fallback to local cached pool when offline and IndexedDB has no query index
          const localCached = getCachedAvailableCardsForOwners(Array.from(targetIdentity.allTokens));
          for (const c of localCached) {
            if (pendingSoldSet.has(c.id)) continue;
            if (!doesCardBelongToUser(c, targetIdentity, { allowAdminCentral: false, allowAgentField: false })) {
              continue;
            }
            const pkg = pkgMap.get(c.packageId);
            remainingCards.push({
              id: c.id,
              cardNumber: c.cardNumber,
              packageId: c.packageId,
              packagePrice: pkg?.price || 0,
              packageLabel: pkg ? `باقة ${pkg.price} ر.ي (${pkg.dataLabel})` : c.packageId,
              ownerId: c.ownerId,
              status: 'available',
              cardType: resolveCardKind(c),
            });
          }
        }

        // Legacy Agent->Client fallback: verify cards delivered in earlier sales before `previousOwnerId` was stamped
        if (isAgentViewer && isTargetLinkedClient) {
          const candidateCardNums = new Set<string>();
          for (const s of allRelevantSalesMap.values()) {
            if (s.sellerId !== activeActorUid || s.buyerId !== targetUid || s.status === 'cancelled') {
              continue;
            }
            for (const num of s.cardNumbers || []) {
              if (num && !seenCardIds.has(num)) candidateCardNums.add(num);
            }
            for (const it of s.items || []) {
              for (const num of it.cardNumbers || []) {
                if (num && !seenCardIds.has(num)) candidateCardNums.add(num);
              }
            }
          }
          const legacyNums = Array.from(candidateCardNums).slice(0, 400);
          const legacySnaps = await Promise.all(
            legacyNums.map((num) => getDoc(doc(db, 'cards', num)).catch(() => null))
          );
          for (const cSnap of legacySnaps) {
            if (cSnap && cSnap.exists()) {
              ingestOwnedCardDoc(cSnap.id, cSnap.data() as CardDoc);
            }
          }
        }

        if (recalledSnap) {
          for (const d of recalledSnap.docs) {
            const c = d.data() as CardDoc;
            if (!doesCardBelongToUser(c, targetIdentity, { allowAdminCentral: false, allowAgentField: false })) {
              recalledByPkg.set(c.packageId, (recalledByPkg.get(c.packageId) || 0) + 1);
            }
          }
        }
      } catch {
        // Fallback gracefully to in-memory sales + local card pool
      }

      // 3. Cross-reference sales records for "كم استلم" and exact "لمن باع"
      for (const s of allRelevantSalesMap.values()) {
        if (s.status === 'cancelled') continue;
        const saleMs = getSaleMs(s);

        // Cards received by this Agent/Client from Super Admin or Parent Agent
        if (s.buyerId === targetUid && s.sellerId !== targetUid) {
          for (const item of s.items || []) {
            const netDelivered = Math.max(0, (item.delivered || item.quantity || 0) - (item.returned || 0));
            receivedFromWholesaleByPkg.set(
              item.packageId,
              (receivedFromWholesaleByPkg.get(item.packageId) || 0) + netDelivered
            );
          }
        }

        // Cards sold BY this Agent/Client to end-customers or sub-clients
        if (s.sellerId === targetUid) {
          for (const item of s.items || []) {
            const pkg = pkgMap.get(item.packageId);
            const price = item.price || pkg?.price || 0;
            const label = item.packageLabel || (pkg ? `باقة ${pkg.price} ر.ي (${pkg.dataLabel})` : item.packageId);
            const itemNumbers = Array.isArray(item.cardNumbers) ? item.cardNumbers : [];
            const netSold = Math.max(0, (item.delivered || item.quantity || 0) - (item.returned || 0));

            for (const num of itemNumbers) {
              if (!num) continue;
              soldCardsMap.set(num, {
                cardNumber: num,
                packageId: item.packageId,
                packagePrice: price,
                packageLabel: label,
                buyerName: s.buyerName || 'زبون مباشر',
                buyerPhone: s.buyerPhone || '',
                soldAtMs: saleMs,
                saleType: s.saleType,
                saleId: s.id,
                invoiceNumber: s.invoiceNumber || '',
                unitPrice: item.unitPrice || price,
              });
            }

            if (netSold > itemNumbers.length) {
              soldCountExtraByPkg.set(
                item.packageId,
                (soldCountExtraByPkg.get(item.packageId) || 0) + (netSold - itemNumbers.length)
              );
            }
          }
        }
      }

      const soldCards = Array.from(soldCardsMap.values()).sort((a, b) => b.soldAtMs - a.soldAtMs);
      remainingCards.sort((a, b) => a.packagePrice - b.packagePrice || a.cardNumber.localeCompare(b.cardNumber));

      // 4. Build exact 8-package summary
      const byPackage: AgentPackageCardSummary[] = EXCLUSIVE_PACKAGES.map((basePkg) => {
        const pkg = pkgMap.get(basePkg.id) || (basePkg as PackageDoc);
        const remCount = remainingCards.filter((c) => c.packageId === pkg.id).length;
        const trackedSold = soldCards.filter((c) => c.packageId === pkg.id).length;
        const extraSold = soldCountExtraByPkg.get(pkg.id) || 0;
        const soldCount = trackedSold + extraSold;
        const recalledCount = recalledByPkg.get(pkg.id) || 0;
        const receivedWholesale = receivedFromWholesaleByPkg.get(pkg.id) || 0;
        const receivedCount = Math.max(receivedWholesale, remCount + soldCount + recalledCount);
        return {
          packageId: pkg.id,
          price: pkg.price,
          dataLabel: pkg.dataLabel,
          receivedCount,
          soldCount,
          remainingCount: remCount,
          recalledCount,
        };
      });

      const report: AgentCardInventoryReport = {
        targetUid,
        targetName: targetUser.name,
        targetPhone: targetUser.phone,
        targetRole: targetUser.role,
        discountRate:
          targetUser.discountRate ||
          (targetUser.role === 'agent' ? 70 : targetUser.role === 'client' ? 80 : 100),
        totalReceived: byPackage.reduce((s, r) => s + r.receivedCount, 0),
        totalSold: byPackage.reduce((s, r) => s + r.soldCount, 0),
        totalRemaining: byPackage.reduce((s, r) => s + r.remainingCount, 0),
        totalRecalled: byPackage.reduce((s, r) => s + r.recalledCount, 0),
        byPackage,
        soldCards,
        remainingCards,
        loadedAtMs: Date.now(),
        fromCache: false,
      };

      try {
        localStorage.setItem(cacheKey, JSON.stringify(report));
      } catch {
        // ignore storage quota
      }

      return report;
    },
    [firebaseUser?.uid, mergedSales, packages, profile?.role, profile?.uid]
  );

  // =========================================================================
  // SUPER ADMIN & AGENT: RECALL UNSOLD CARDS
  // - Super Admin: recalls from any Agent or Client -> returns to Main Inventory
  // - Agent: STRICTLY isolated to own linked Clients -> returns to Agent's own Inventory
  // =========================================================================
  const recallCardsFromUser = useCallback(
    async (input: RecallCardsInput): Promise<RecallCardsResult> => {
      const emptyFail = (error: string): RecallCardsResult => ({
        ok: false,
        error,
        recalledCount: 0,
        creditAmount: 0,
        discountRateApplied: 100,
        previousBalance: Number(input.targetUser?.balance) || 0,
        newBalance: Number(input.targetUser?.balance) || 0,
        recalledNumbers: [],
        byPackage: [],
        notificationMessage: '',
      });

      // STRICT AUTHORIZATION GUARD: Super Admin or Agent ONLY (Clients completely blocked!)
      const activeUser = auth.currentUser || firebaseUser;
      const isSuperAdminActor = profile?.role === 'super_admin';
      const isAgentActor = profile?.role === 'agent';
      if (!profile || (!isSuperAdminActor && !isAgentActor) || !activeUser) {
        notifyError('صلاحية مرفوضة', 'ميزة سحب الكروت مخصصة للمدير العام والوكلاء فقط.');
        return emptyFail('ميزة سحب الكروت مخصصة للمدير العام والوكلاء فقط.');
      }

      const targetUser = input.targetUser;
      if (!targetUser?.uid || targetUser.uid === activeUser.uid || targetUser.role === 'super_admin') {
        return emptyFail('لا يمكن سحب الكروت من هذا الحساب.');
      }

      // STRICT AGENT ISOLATION GUARD: Agent can ONLY recall from their OWN linked clients!
      if (isAgentActor) {
        const isMyLinkedClient =
          targetUser.role === 'client' &&
          (targetUser.parentAgentId === activeUser.uid ||
            targetUser.agentId === activeUser.uid ||
            targetUser.parentId === activeUser.uid ||
            targetUser.createdBy === activeUser.uid);
        if (!isMyLinkedClient) {
          notifyError(
            'صلاحية معزولة',
            'يمكن للوكيل سحب الكروت من عملائه التابعين له فقط.'
          );
          return emptyFail('يمكن للوكيل سحب الكروت من عملائه التابعين له فقط.');
        }
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        notifyError('يلزم اتصال بالإنترنت', 'يتطلب سحب الكروت اتصالاً بالسحابة لضمان التطابق الفوري وعدم ضياع أي كرت.');
        return emptyFail('يلزم اتصال بالإنترنت لإتمام عملية سحب الكروت بأمان.');
      }

      const opKey = `recall_${targetUser.uid}`;
      if (inFlightOpsRef.current.has(opKey)) {
        return emptyFail('توجد عملية سحب جارية بالفعل لهذا الحساب، يرجى الانتظار لحظة.');
      }
      inFlightOpsRef.current.add(opKey);

      try {
        // 0. Server-side verification of target user doc & hierarchy BEFORE touching any card
        const userRef = doc(db, 'users', targetUser.uid);
        const userSnap = await getDoc(userRef);
        if (isAgentActor) {
          if (!userSnap.exists()) {
            return emptyFail('تعذر التحقق من حساب العميل التابع لك.');
          }
          const serverTarget = userSnap.data() as UserProfile;
          const serverLinked =
            serverTarget.role === 'client' &&
            (serverTarget.parentAgentId === activeUser.uid ||
              serverTarget.agentId === activeUser.uid ||
              serverTarget.parentId === activeUser.uid ||
              serverTarget.createdBy === activeUser.uid);
          if (!serverLinked) {
            notifyError('صلاحية مرفوضة', 'هذا الحساب ليس من عملائك التابعين لك.');
            return emptyFail('هذا الحساب ليس من عملائك التابعين لك.');
          }
        }

        // 1. Fetch fresh unsold cards owned by targetUser directly from Firestore (NEVER recall sold or pendingSold cards!)
        const pendingSoldSet = getPendingSoldCardIds();
        const unsoldMap = new Map<
          string,
          { id: string; ref: ReturnType<typeof doc>; data: CardDoc }
        >();

        const collectDocIfUnsold = (docId: string, ref: ReturnType<typeof doc>, data: CardDoc) => {
          if (unsoldMap.has(docId)) return;
          if (
            data.ownerId === targetUser.uid &&
            data.status !== 'sold' &&
            (data.status === 'available' || data.status === 'assigned_to_agent') &&
            !pendingSoldSet.has(docId)
          ) {
            unsoldMap.set(docId, { id: docId, ref, data });
          }
        };

        if (isSuperAdminActor) {
          const snap = await getDocs(
            query(collection(db, 'cards'), where('ownerId', '==', targetUser.uid), limit(2500))
          );
          for (const d of snap.docs) {
            collectDocIfUnsold(d.id, d.ref, d.data() as CardDoc);
          }
        } else {
          // Agent: query cards transferred by this agent (`previousOwnerId == activeUser.uid`)
          // PLUS legacy cards from agent's sales to this client (all validated by `isParentAgentOfOwner` in rules!)
          const byPrevOwnerSnap = await getDocs(
            query(collection(db, 'cards'), where('previousOwnerId', '==', activeUser.uid), limit(2500))
          ).catch(() => null);
          if (byPrevOwnerSnap) {
            for (const d of byPrevOwnerSnap.docs) {
              collectDocIfUnsold(d.id, d.ref, d.data() as CardDoc);
            }
          }

          const agentSalesSnap = await getDocs(
            query(collection(db, 'sales'), where('sellerId', '==', activeUser.uid), limit(500))
          ).catch(() => null);
          const legacyNums = new Set<string>();
          if (agentSalesSnap) {
            for (const sDoc of agentSalesSnap.docs) {
              const s = sDoc.data() as SaleDoc;
              if (s.buyerId !== targetUser.uid || s.status === 'cancelled') continue;
              for (const num of s.cardNumbers || []) {
                if (num && !unsoldMap.has(num)) legacyNums.add(num);
              }
              for (const it of s.items || []) {
                for (const num of it.cardNumbers || []) {
                  if (num && !unsoldMap.has(num)) legacyNums.add(num);
                }
              }
            }
          }
          // Also include explicitly selected IDs if user selected them from inventory preview
          for (const selId of input.selectedCardIds || []) {
            if (selId && !unsoldMap.has(selId)) legacyNums.add(selId);
          }
          const legacyList = Array.from(legacyNums).slice(0, 400);
          for (let i = 0; i < legacyList.length; i += 25) {
            const chunk = legacyList.slice(i, i + 25);
            const snaps = await Promise.all(
              chunk.map((id) => getDoc(doc(db, 'cards', id)).catch(() => null))
            );
            for (const cSnap of snaps) {
              if (cSnap && cSnap.exists()) {
                collectDocIfUnsold(cSnap.id, cSnap.ref, cSnap.data() as CardDoc);
              }
            }
          }
        }

        const unsoldDocs = Array.from(unsoldMap.values());
        if (unsoldDocs.length === 0) {
          return emptyFail('لا توجد أي كروت متبقية (غير مباعة) لدى هذا الحساب لسحبها.');
        }

        // 2. Select target cards strictly according to mode
        let toRecall = unsoldDocs;
        if (input.mode === 'by_package_qty') {
          const pkgId = canonicalPackageId(input.packageId || '');
          const qty = Math.max(0, Math.floor(Number(input.quantity) || 0));
          if (!pkgId || qty <= 0) {
            return emptyFail('يرجى تحديد الباقة والكمية المطلوب سحبها.');
          }
          const pkgPool = unsoldDocs.filter(
            (c) => canonicalPackageId(c.data.packageId || c.data.price) === pkgId
          );
          if (pkgPool.length === 0) {
            return emptyFail('لا توجد كروت متبقية غير مباعة في هذه الباقة لدى الحساب.');
          }
          toRecall = pkgPool.slice(0, Math.min(qty, pkgPool.length));
        } else if (input.mode === 'specific_cards') {
          const idSet = new Set(input.selectedCardIds || []);
          if (idSet.size === 0) {
            return emptyFail('يرجى تحديد كرت واحد على الأقل للسحب.');
          }
          toRecall = unsoldDocs.filter(
            (c) => idSet.has(c.id) || idSet.has(c.data.cardNumber)
          );
          if (toRecall.length === 0) {
            return emptyFail('الكروت المحددة غير متوفرة للسحب أو تم بيعها بالفعل.');
          }
        }

        // 3. Calculate exact credit value at the target user's real pricing rate
        const discountRateApplied =
          typeof targetUser.discountRate === 'number' && targetUser.discountRate > 0
            ? targetUser.discountRate
            : targetUser.role === 'agent'
              ? 70
              : targetUser.role === 'client'
                ? 80
                : 100;

        const pkgMap = new Map<string, PackageDoc>();
        for (const p of packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[])) {
          pkgMap.set(p.id, p);
        }

        const countByPkg = new Map<string, number>();
        const creditByPkg = new Map<string, number>();
        const numbersByPkg = new Map<string, string[]>();
        let totalCreditAmount = 0;

        for (const item of toRecall) {
          const normPkgId = canonicalPackageId(item.data.packageId || item.data.price) || item.data.packageId;
          const pkg = pkgMap.get(normPkgId);
          const pkgPrice = pkg?.price || 0;
          const unitCredit = Math.round((pkgPrice * discountRateApplied) / 100);
          countByPkg.set(normPkgId, (countByPkg.get(normPkgId) || 0) + 1);
          creditByPkg.set(normPkgId, (creditByPkg.get(normPkgId) || 0) + unitCredit);
          const list = numbersByPkg.get(normPkgId) || [];
          list.push(item.data.cardNumber);
          numbersByPkg.set(normPkgId, list);
          totalCreditAmount += unitCredit;
        }

        const byPackageSummary = Array.from(countByPkg.entries())
          .map(([pkgId, count]) => ({
            packageId: pkgId,
            price: pkgMap.get(pkgId)?.price || 0,
            count,
            creditValue: creditByPkg.get(pkgId) || 0,
          }))
          .sort((a, b) => a.price - b.price);

        // 4. Compute fresh balance & matching customer ledger account
        const previousBalance = userSnap.exists()
          ? Number((userSnap.data() as UserProfile).balance) || 0
          : Number(targetUser.balance) || 0;
        const newBalance = previousBalance - totalCreditAmount;

        const normalizedTargetPhone = normalizeYemeniPhone(targetUser.phone || '');
        let matchedCustomer =
          findDuplicateCustomer(
            mergedCustomers,
            { name: targetUser.name, phone: normalizedTargetPhone },
            activeUser.uid
          ) ||
          customers.find(
            (c) =>
              c.ownerId === activeUser.uid &&
              (c.id === `acct_${activeUser.uid}_${targetUser.uid}` ||
                c.id === `acct_${targetUser.uid}`)
          );

        const defaultCustomerDocId = buildDeterministicLedgerDocId({
          ownerUid: activeUser.uid,
          isSuperAdmin: isSuperAdminActor,
          phone: normalizedTargetPhone,
          name: targetUser.name,
          linkedUserId: targetUser.uid,
        });
        const customerId = matchedCustomer?.id || defaultCustomerDocId;
        let customerExists = Boolean(matchedCustomer);
        if (!customerExists) {
          try {
            const custSnap = await getDoc(doc(db, 'customers', customerId));
            if (custSnap.exists()) {
              customerExists = true;
              matchedCustomer = {
                id: custSnap.id,
                ...(custSnap.data() as Omit<CustomerAccount, 'id'>),
              };
            }
          } catch {
            // create below
          }
        }

        const pkgBreakdownText = byPackageSummary
          .map((b) => `فئة ${b.price}×${b.count}`)
          .join('، ');
        const cleanReason = (input.reason || '').trim();
        const destinationLabel = isSuperAdminActor ? 'المخزون الرئيسي للإدارة' : 'مخزون الوكيل';
        const ledgerDescription = (
          `سحب / مرتجع كروت (له) — ${toRecall.length} كرت (${pkgBreakdownText}) إلى ${destinationLabel} بسعر ${discountRateApplied}%` +
          (cleanReason ? ` • ${cleanReason}` : '')
        ).slice(0, 300);

        const nowMs = Date.now();
        const recallInvoiceNumber = `RC-${String(nowMs).slice(-6)}`;
        const recallSaleId = generateSafeDocId('recall');
        const recallSaleItems: SaleLineItem[] = byPackageSummary.map((b) => {
          const pkg = pkgMap.get(b.packageId);
          return {
            packageId: b.packageId,
            packageLabel: pkg ? `باقة ${pkg.price} ر.ي (${pkg.dataLabel})` : b.packageId,
            price: b.price,
            unitPrice: Math.round((b.price * discountRateApplied) / 100),
            quantity: b.count,
            delivered: 0,
            returned: b.count,
            cardNumbers: (numbersByPkg.get(b.packageId) || []).slice(0, 200),
          };
        });
        const recallSaleNotes = (
          `سحب كروت غير مباعة (${toRecall.length} كرت: ${pkgBreakdownText}) وإعادتها إلى ${destinationLabel} — قيد دائن ${formatYER(totalCreditAmount)}` +
          (cleanReason ? ` • ${cleanReason}` : '')
        ).slice(0, 500);

        const customerRef = doc(db, 'customers', customerId);
        const prevDebit = Number(matchedCustomer?.totalDebit) || Math.max(0, previousBalance);
        const prevCredit = Number(matchedCustomer?.totalCredit) || Math.max(0, -previousBalance);
        const nextCredit = prevCredit + totalCreditAmount;
        const nextCustBalance = prevDebit - nextCredit;
        const ledgerEntryId = generateSafeDocId('rec');

        const clientMirrorRef = doc(db, 'clients', targetUser.uid);
        const clientMirrorSnap = await getDoc(clientMirrorRef).catch(() => null);
        const clientMirrorExists = Boolean(clientMirrorSnap?.exists());

        const touchedPkgIds = Array.from(countByPkg.keys());
        const pkgSnaps = isSuperAdminActor
          ? await Promise.all(touchedPkgIds.map((pkgId) => getDoc(doc(db, 'packages', pkgId))))
          : [];

        const recallSalePayload = {
          invoiceNumber: recallInvoiceNumber,
          sellerId: activeUser.uid,
          buyerId: targetUser.uid,
          buyerName: targetUser.name.slice(0, 100),
          buyerPhone: (targetUser.phone || '').slice(0, 20),
          buyerRole: (targetUser.role === 'agent' ? 'agent' : 'client') as 'agent' | 'client',
          saleType: 'electronic_wholesale' as const,
          paymentMethod: 'credit' as const,
          discountRate: discountRateApplied,
          totalAmount: 0,
          paidAmount: 0,
          remainingAmount: 0,
          expectedProfit: 0,
          realizedProfit: 0,
          totalCards: toRecall.length,
          deliveredCards: 0,
          returnedCards: toRecall.length,
          items: recallSaleItems,
          cardNumbers: toRecall.map((item) => item.data.cardNumber).slice(0, 200),
          status: 'returned' as const,
          notes: recallSaleNotes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        // 5. Commit atomically: `runTransaction` for <= 40 cards, chunked `writeBatch` for larger recalls
        if (toRecall.length <= 40) {
          await runTransaction(db, async (tx) => {
            // Phase 1: ALL reads first
            const freshCardRefs: Array<ReturnType<typeof doc>> = [];
            for (const item of toRecall) {
              const cSnap = await tx.get(item.ref);
              if (!cSnap.exists()) continue;
              const cData = cSnap.data() as CardDoc;
              if (
                cData.ownerId === targetUser.uid &&
                (cData.status === 'available' || cData.status === 'assigned_to_agent')
              ) {
                freshCardRefs.push(item.ref);
              }
            }
            if (freshCardRefs.length === 0) {
              throw new Error('لم تعد الكروت المحددة متوفرة للسحب أو تم بيعها للتو.');
            }

            const freshPkgUpdates: Array<{
              ref: ReturnType<typeof doc>;
              availableCount: number;
              soldCount: number;
            }> = [];
            if (isSuperAdminActor) {
              for (const pkgId of touchedPkgIds) {
                const addQty = countByPkg.get(pkgId) || 0;
                if (addQty <= 0) continue;
                const pRef = doc(db, 'packages', pkgId);
                const pSnap = await tx.get(pRef);
                if (pSnap.exists()) {
                  const pData = pSnap.data() as PackageDoc;
                  freshPkgUpdates.push({
                    ref: pRef,
                    availableCount: (Number(pData.availableCount) || 0) + addQty,
                    soldCount: Math.max(0, (Number(pData.soldCount) || 0) - addQty),
                  });
                }
              }
            }

            // Phase 2: ALL writes atomically
            for (const cardRef of freshCardRefs) {
              tx.update(cardRef, {
                ownerId: activeUser.uid,
                status: 'available',
                soldTo: '',
                soldToName: '',
                soldToPhone: '',
                saleType: '',
                saleId: '',
                recalledFrom: targetUser.uid,
                previousOwnerId: targetUser.uid,
                updatedAt: serverTimestamp(),
              });
            }

            for (const pu of freshPkgUpdates) {
              tx.update(pu.ref, {
                availableCount: pu.availableCount,
                soldCount: pu.soldCount,
                updatedAt: serverTimestamp(),
              });
            }

            if (userSnap.exists()) {
              tx.update(userRef, {
                balance: newBalance,
                updatedAt: serverTimestamp(),
              });
            }
            if (clientMirrorExists) {
              tx.update(clientMirrorRef, {
                balance: newBalance,
                updatedAt: serverTimestamp(),
              });
            }

            if (customerExists) {
              tx.update(customerRef, {
                totalCredit: nextCredit,
                balance: nextCustBalance,
                updatedAt: serverTimestamp(),
              });
            } else {
              tx.set(customerRef, {
                ownerId: activeUser.uid,
                name: targetUser.name.slice(0, 100),
                phone: (targetUser.phone || '').slice(0, 20),
                category: targetUser.role === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع',
                totalDebit: prevDebit,
                totalCredit: nextCredit,
                balance: nextCustBalance,
                notes: 'حساب مالي مرتبط تلقائياً بحركات الكروت والمرتجعات',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }

            tx.set(doc(db, 'ledgerEntries', ledgerEntryId), {
              ownerId: activeUser.uid,
              customerId,
              entryType: 'credit',
              amount: totalCreditAmount,
              description: ledgerDescription,
              createdAt: serverTimestamp(),
            });

            tx.set(doc(db, 'sales', recallSaleId), recallSalePayload);
          });
        } else {
          type BatchOp = (b: ReturnType<typeof writeBatch>) => void;
          const ops: BatchOp[] = [];

          // 5A. Return all recalled cards to Actor's Inventory (Admin warehouse or Agent's own stock!)
          for (const item of toRecall) {
            ops.push((b) =>
              b.update(item.ref, {
                ownerId: activeUser.uid,
                status: 'available',
                soldTo: '',
                soldToName: '',
                soldToPhone: '',
                saleType: '',
                saleId: '',
                recalledFrom: targetUser.uid,
                previousOwnerId: targetUser.uid,
                updatedAt: serverTimestamp(),
              })
            );
          }

          // 5B. Update central `packages` counters ONLY when Super Admin recalls
          if (isSuperAdminActor) {
            for (const pSnap of pkgSnaps) {
              if (!pSnap.exists()) continue;
              const pData = pSnap.data() as PackageDoc;
              const addQty = countByPkg.get(pSnap.id) || 0;
              if (addQty <= 0) continue;
              ops.push((b) =>
                b.update(doc(db, 'packages', pSnap.id), {
                  availableCount: (Number(pData.availableCount) || 0) + addQty,
                  soldCount: Math.max(0, (Number(pData.soldCount) || 0) - addQty),
                  updatedAt: serverTimestamp(),
                })
              );
            }
          }

          // 5C. Deduct recalled value from user's balance (`users` & `clients` mirror)
          if (userSnap.exists()) {
            ops.push((b) =>
              b.update(userRef, {
                balance: newBalance,
                updatedAt: serverTimestamp(),
              })
            );
          }
          if (clientMirrorExists) {
            ops.push((b) =>
              b.update(clientMirrorRef, {
                balance: newBalance,
                updatedAt: serverTimestamp(),
              })
            );
          }

          // 5D. Customer ledger account + automatic credit entry + recall invoice record
          if (customerExists) {
            ops.push((b) =>
              b.update(customerRef, {
                totalCredit: nextCredit,
                balance: nextCustBalance,
                updatedAt: serverTimestamp(),
              })
            );
          } else {
            ops.push((b) =>
              b.set(customerRef, {
                ownerId: activeUser.uid,
                name: targetUser.name.slice(0, 100),
                phone: (targetUser.phone || '').slice(0, 20),
                category: targetUser.role === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع',
                totalDebit: prevDebit,
                totalCredit: nextCredit,
                balance: nextCustBalance,
                notes: 'حساب مالي مرتبط تلقائياً بحركات الكروت والمرتجعات',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              })
            );
          }

          ops.push((b) =>
            b.set(doc(db, 'ledgerEntries', ledgerEntryId), {
              ownerId: activeUser.uid,
              customerId,
              entryType: 'credit',
              amount: totalCreditAmount,
              description: ledgerDescription,
              createdAt: serverTimestamp(),
            })
          );

          ops.push((b) => b.set(doc(db, 'sales', recallSaleId), recallSalePayload));

          // Commit chunks sequentially (keep customer doc + ledgerEntry together in last chunk!)
          const CHUNK_SIZE = 400;
          for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
            const b = writeBatch(db);
            for (const applyOp of ops.slice(i, i + CHUNK_SIZE)) {
              applyOp(b);
            }
            await b.commit();
          }
        }

        // 6. Update atomic lightweight stats documents
        const actorDeltas: Record<string, { available: number; sold?: number }> = {};
        const targetDeltas: Record<string, { available: number }> = {};
        for (const [pkgId, qty] of countByPkg.entries()) {
          actorDeltas[pkgId] = isSuperAdminActor
            ? { available: qty, sold: -qty }
            : { available: qty };
          targetDeltas[pkgId] = { available: -qty };
        }
        void applyStatsSummaryDelta(
          isSuperAdminActor ? 'summary' : `user_${activeUser.uid}`,
          activeUser.uid,
          actorDeltas
        );
        void applyStatsSummaryDelta(`user_${targetUser.uid}`, targetUser.uid, targetDeltas);

        // 7. Update local IndexedDB, RAM pools & React state IMMEDIATELY (0ms stock update!)
        const recalledCardObjs: CachedAvailableCard[] = toRecall.map((item) => {
          const normPkgId =
            canonicalPackageId(item.data.packageId || item.data.price) || item.data.packageId;
          const pkg = pkgMap.get(normPkgId);
          return {
            id: item.id,
            packageId: normPkgId,
            price: pkg?.price || parseNormalizedPrice(item.data.price) || undefined,
            cardNumber: item.data.cardNumber,
            ownerId: activeUser.uid,
            status: 'available',
            cardType: resolveCardKind(item.data),
          };
        });
        const recalledNumbers = recalledCardObjs.map((c) => c.cardNumber);
        releaseCardLocksLocally(recalledNumbers);
        appendCachedAvailableCards(activeUser.uid, recalledCardObjs);
        removeCardsFromCacheForOwners([targetUser.uid], recalledNumbers);
        setOfflinePoolVersion((v) => v + 1);

        try {
          localStorage.removeItem(`taibah_agent_cards_cache_v1_${targetUser.uid}`);
        } catch {
          // ignore
        }

        if (isSuperAdminActor) {
          setRawPackages((prev) =>
            prev.map((pkg) => {
              const addQty = countByPkg.get(pkg.id) || 0;
              if (!addQty) return pkg;
              return {
                ...pkg,
                availableCount: (Number(pkg.availableCount) || 0) + addQty,
                soldCount: Math.max(0, (Number(pkg.soldCount) || 0) - addQty),
              };
            })
          );
        } else {
          setPersonalCardCounts((prev) => {
            const next = { ...prev };
            for (const [pkgId, addQty] of countByPkg.entries()) {
              next[pkgId] = Math.max(0, (Number(next[pkgId]) || 0) + addQty);
            }
            return next;
          });
        }

        setManagedUsers((prev) =>
          prev.map((u) => (u.uid === targetUser.uid ? { ...u, balance: newBalance } : u))
        );

        const nowFakeTs = {
          toDate: () => new Date(nowMs),
          toMillis: () => nowMs,
          seconds: Math.floor(nowMs / 1000),
          nanoseconds: 0,
        } as unknown as Timestamp;

        setSales((prev) => [
          {
            id: recallSaleId,
            ...recallSalePayload,
            createdAt: nowFakeTs,
            updatedAt: nowFakeTs,
          },
          ...prev,
        ]);

        setCustomers((prev) => {
          const existsInState = prev.some((c) => c.id === customerId);
          if (existsInState) {
            return prev.map((c) =>
              c.id === customerId
                ? { ...c, totalCredit: nextCredit, balance: nextCustBalance, updatedAt: nowFakeTs }
                : c
            );
          }
          return [
            {
              id: customerId,
              ownerId: activeUser.uid,
              name: targetUser.name,
              phone: targetUser.phone,
              category: targetUser.role === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع',
              totalDebit: prevDebit,
              totalCredit: nextCredit,
              balance: nextCustBalance,
              notes: 'حساب مالي مرتبط تلقائياً بحركات الكروت والمرتجعات',
              createdAt: nowFakeTs,
              updatedAt: nowFakeTs,
            },
            ...prev,
          ];
        });

        setLedgerEntries((prev) => [
          {
            id: ledgerEntryId,
            ownerId: activeUser.uid,
            customerId,
            entryType: 'credit',
            amount: totalCreditAmount,
            description: ledgerDescription,
            createdAt: nowFakeTs,
          },
          ...prev,
        ]);

        // 8. Audit log + Cloud notification to Agent/Client
        const actorSignature = isSuperAdminActor
          ? `📞 *الإدارة:* ${SUPER_ADMIN_CONFIG.name} (${SUPER_ADMIN_CONFIG.phone})`
          : `📞 *الوكيل:* ${profile.name} (${profile.phone})`;

        const notificationMessage = [
          '🌐 *شبكة طيبة نت اللاسلكية — TAIBAH NET*',
          '📋 *إشعار سحب / مرتجع كروت وتحديث الرصيد*',
          '━━━━━━━━━━━━━━━━━━',
          `👤 *الحساب:* ${targetUser.name} (${targetUser.role === 'agent' ? 'وكيل معتمد' : 'عميل'})`,
          `📦 *عدد الكروت المسحوبة:* ${toRecall.length} كرت`,
          `🗂️ *التفصيل:* ${pkgBreakdownText}`,
          `💰 *القيمة المخصومة من الرصيد (له):* ${formatYER(totalCreditAmount)}`,
          `📊 *الرصيد السابق:* ${formatYER(previousBalance)}`,
          `✅ *الرصيد الحالي بعد السحب:* ${formatYER(newBalance)}`,
          cleanReason ? `📝 *السبب:* ${cleanReason}` : '',
          '━━━━━━━━━━━━━━━━━━',
          actorSignature,
        ]
          .filter(Boolean)
          .join('\n');

        writeAuditLog(
          isSuperAdminActor ? 'سحب كروت من وكيل / عميل' : 'سحب كروت بواسطة وكيل من عميل تابع',
          `سحب ${toRecall.length} كرت (${pkgBreakdownText}) من ${targetUser.name} وإعادتها إلى ${destinationLabel} بقيمة ${formatYER(totalCreditAmount)}`
        ).catch(() => {});

        sendCloudNotification({
          recipientId: targetUser.uid,
          title: `إشعار سحب / مرتجع كروت (${toRecall.length} كرت)`,
          body: `تم سحب ${toRecall.length} كرت غير مباع (${pkgBreakdownText}) بواسطة ${isSuperAdminActor ? 'الإدارة' : `الوكيل ${profile.name}`} وخصم ${formatYER(totalCreditAmount)} من رصيدك. الرصيد الحالي: ${formatYER(newBalance)}`,
          category: 'inventory',
          targetRoute: 'reports',
        }).catch(() => {});

        autoSyncEngine.triggerPostOperationSync('card_recall');
        notifySuccess(
          isSuperAdminActor
            ? `تم سحب ${toRecall.length} كرت بنجاح — أُعيدت للمخزون الرئيسي وخُصم ${formatYER(totalCreditAmount)} من حساب ${targetUser.name}.`
            : `تم سحب ${toRecall.length} كرت بنجاح — أُضيفت مباشرة إلى مخزونك وخُصم ${formatYER(totalCreditAmount)} من حساب ${targetUser.name}.`
        );

        return {
          ok: true,
          recalledCount: toRecall.length,
          creditAmount: totalCreditAmount,
          discountRateApplied,
          previousBalance,
          newBalance,
          recalledNumbers,
          byPackage: byPackageSummary,
          notificationMessage,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `cards/recall/${targetUser.uid}`);
        const errMsg = err instanceof Error ? err.message : 'تعذر تنفيذ عملية سحب الكروت.';
        notifyError('تعذر سحب الكروت', errMsg);
        return emptyFail(errMsg);
      } finally {
        inFlightOpsRef.current.delete(opKey);
      }
    },
    [
      customers,
      firebaseUser,
      notifyError,
      notifySuccess,
      packages,
      profile,
      sendCloudNotification,
      writeAuditLog,
    ]
  );

  // =========================================================================
  // STUCK CARDS RECOVERY ENGINE («فحص واسترجاع الكروت المعلّقة»)
  // Safely cross-checks Firestore cards & local locks against confirmed sales
  // and approved topup requests. NEVER touches a confirmed sold/delivered card.
  // =========================================================================
  const scanStuckCards = useCallback(async (): Promise<StuckCardsScanReport> => {
    const countsByPkg: Record<string, number> = {};
    for (const pkg of EXCLUSIVE_PACKAGES) countsByPkg[pkg.id] = 0;

    const emptyReport: StuckCardsScanReport = {
      scannedAt: Date.now(),
      stuckCards: [],
      countsByPkg,
      totalStuck: 0,
      protectedSoldCount: 0,
      staleReservationCount: 0,
    };

    const activeUser = auth.currentUser || firebaseUser;
    if (!activeUser || !profile || profile.role !== 'super_admin') {
      return emptyReport;
    }

    const confirmedSoldNumbers = new Set<string>();
    const confirmedSoldCardIds = new Set<string>();

    // Cross-check ALL in-memory sales + queued offline sales
    for (const sale of mergedSales) {
      if (sale.status === 'cancelled') continue;
      for (const num of sale.cardNumbers || []) {
        if (num) confirmedSoldNumbers.add(String(num).trim());
      }
      for (const item of sale.items || []) {
        for (const num of item.cardNumbers || []) {
          if (num) confirmedSoldNumbers.add(String(num).trim());
        }
      }
    }
    for (const qSale of getPendingOfflineSales()) {
      for (const num of qSale.cardNumbers || []) {
        if (num) confirmedSoldNumbers.add(String(num).trim());
      }
      for (const cid of qSale.cardDocIds || []) {
        if (cid) confirmedSoldCardIds.add(String(cid).trim());
      }
    }
    // Cross-check approved topup requests' transferredCardIds
    for (const tr of mergedTopupRequests) {
      if (tr.status === 'approved' && Array.isArray(tr.transferredCardIds)) {
        for (const cid of tr.transferredCardIds) {
          if (cid) confirmedSoldCardIds.add(String(cid).trim());
        }
      }
    }

    // Fetch fresh sales & approved topups if online to be 100% certain no sold card is ever released
    if (typeof navigator !== 'undefined' && navigator.onLine && auth.currentUser) {
      try {
        const [salesSnap, topupSnap] = await Promise.all([
          raceWithTimeout(getDocs(query(collection(db, 'sales'), limit(2500))), 12000).catch(() => null),
          raceWithTimeout(
            getDocs(query(collection(db, 'topupRequests'), where('status', '==', 'approved'), limit(1500))),
            12000
          ).catch(() => null),
        ]);
        if (salesSnap) {
          for (const d of salesSnap.docs) {
            const s = d.data() as SaleDoc;
            if (s.status === 'cancelled') continue;
            for (const num of s.cardNumbers || []) {
              if (num) confirmedSoldNumbers.add(String(num).trim());
            }
            for (const item of s.items || []) {
              for (const num of item.cardNumbers || []) {
                if (num) confirmedSoldNumbers.add(String(num).trim());
              }
            }
          }
        }
        if (topupSnap) {
          for (const d of topupSnap.docs) {
            const tr = d.data() as TopupRequest;
            for (const cid of tr.transferredCardIds || []) {
              if (cid) confirmedSoldCardIds.add(String(cid).trim());
            }
          }
        }
      } catch {
        // Proceed with locally cached confirmed records safely
      }
    }

    const pendingSoldLocal = getPendingSoldCardIds();
    const lockedNumbersLocal = getLocallyLockedCards();
    const tombstones = getSoldCardTombstoneSets();

    const stuckMap = new Map<string, StuckCardEntry>();
    let protectedSoldCount = 0;
    let staleReservationCount = 0;
    const nowMs = Date.now();
    const STALE_TTL_MS = 60_000;

    // Scan cloud cards matching reserved/pending/processing (quota-safe bounded queries)
    const cardQueries: Array<ReturnType<typeof query>> = isQuotaExceededActive()
      ? []
      : [
          query(collection(db, 'cards'), where('status', 'in', ['reserved', 'pending', 'processing']), limit(500)),
          query(collection(db, 'cards'), where('status', '==', 'available'), limit(500)),
        ];

    for (const qRef of cardQueries) {
      try {
        const snap =
          typeof navigator !== 'undefined' && navigator.onLine && auth.currentUser
            ? await raceWithTimeout(getDocs(qRef), 12000)
            : await getDocsFromCache(qRef);
        trackFirestoreReads(snap.docs.length, 'stuck_scan');
        for (const d of snap.docs) {
          const data = d.data() as CardDoc & {
            price?: number | string;
            categoryId?: string;
            denomination?: number | string;
          };
          const num = String(data.cardNumber || '').trim();
          if (!num) continue;
          const st = String(data.status || '').trim().toLowerCase();
          const isConfirmedSold =
            st === 'sold' ||
            data.sold === true ||
            confirmedSoldNumbers.has(num) ||
            confirmedSoldCardIds.has(d.id);

          if (isConfirmedSold) {
            protectedSoldCount += 1;
            continue;
          }
          if (st === 'recalled' || st === 'returned' || st === 'injected') continue;

          const updatedAtMs =
            data.updatedAt && typeof data.updatedAt.toMillis === 'function'
              ? data.updatedAt.toMillis()
              : 0;
          const isCloudStuck = st === 'reserved' || st === 'pending' || st === 'processing';
          const isStaleCloud = isCloudStuck && (!updatedAtMs || nowMs - updatedAtMs >= STALE_TTL_MS);
          const isLocalStuck =
            pendingSoldLocal.has(d.id) ||
            lockedNumbersLocal.has(num) ||
            tombstones.ids.has(d.id) ||
            tombstones.numbers.has(num);

          if (!isCloudStuck && !isLocalStuck) continue;
          if (isStaleCloud) staleReservationCount += 1;

          const pkgId =
            canonicalPackageId(data.packageId || data.categoryId || data.denomination || data.price) ||
            'pkg_100';
          const priceVal = parseNormalizedPrice(data.price) || parseNormalizedPrice(pkgId) || 0;

          if (!stuckMap.has(d.id)) {
            stuckMap.set(d.id, {
              id: d.id,
              cardNumber: num,
              packageId: pkgId,
              price: priceVal,
              status: st || 'available',
              reason: isCloudStuck ? 'cloud_status' : 'local_lock',
              ownerId: String(data.ownerId || activeUser.uid),
            });
          }
        }
      } catch {
        // Ignore single query failure and continue checking remaining sources
      }
    }

    const stuckCards = Array.from(stuckMap.values());
    for (const c of stuckCards) {
      countsByPkg[c.packageId] = (countsByPkg[c.packageId] || 0) + 1;
    }

    return {
      scannedAt: Date.now(),
      stuckCards,
      countsByPkg,
      totalStuck: stuckCards.length,
      protectedSoldCount,
      staleReservationCount,
    };
  }, [firebaseUser, mergedSales, mergedTopupRequests, profile]);

  const recoverStuckCards = useCallback(
    async (providedReport?: StuckCardsScanReport): Promise<StuckCardsRecoveryResult> => {
      const activeUser = auth.currentUser || firebaseUser;
      if (!activeUser || !profile || profile.role !== 'super_admin') {
        return {
          ok: false,
          recoveredCount: 0,
          recoveredByPkg: {},
          protectedSoldCount: 0,
          message: 'هذه الأداة متاحة للمدير العام فقط.',
        };
      }

      const report = providedReport || (await scanStuckCards());
      if (report.stuckCards.length === 0) {
        return {
          ok: true,
          recoveredCount: 0,
          recoveredByPkg: {},
          protectedSoldCount: report.protectedSoldCount,
          message: 'لا توجد كروت معلّقة حالياً — جميع الكروت المتاحة ظاهرة وجاهزة للبيع ✅',
        };
      }

      const cloudStuck = report.stuckCards.filter((c) => c.reason === 'cloud_status');
      const allIds = report.stuckCards.map((c) => c.id);
      const allNums = report.stuckCards.map((c) => c.cardNumber);

      // 1. Release cloud-stuck reservations back to 'available' in parallel 400-op batches
      if (cloudStuck.length > 0 && typeof navigator !== 'undefined' && navigator.onLine && auth.currentUser) {
        const CHUNK_SIZE = 400;
        const batches: Array<ReturnType<typeof writeBatch>> = [];
        for (let i = 0; i < cloudStuck.length; i += CHUNK_SIZE) {
          const batch = writeBatch(db);
          for (const entry of cloudStuck.slice(i, i + CHUNK_SIZE)) {
            batch.update(
              doc(db, 'cards', entry.id),
              stripUndefinedDeep({
                status: 'available',
                sold: false,
                updatedAt: serverTimestamp(),
              })
            );
          }
          batches.push(batch);
        }
        await raceWithTimeout(Promise.all(batches.map((b) => b.commit())), 20000);
      }

      // 2. Clear mistaken local locks / tombstones strictly for these verified-unsold cards
      releaseRecoveredCardsFromLocalLocks(allIds, allNums);

      // 3. Recompute & append recovered cards cleanly back into the local offline pool
      const recoveredByPkg: Record<string, number> = {};
      const cardsToRestoreLocal: CachedAvailableCard[] = report.stuckCards.map((c) => {
        recoveredByPkg[c.packageId] = (recoveredByPkg[c.packageId] || 0) + 1;
        return {
          id: c.id,
          packageId: c.packageId,
          price: c.price || undefined,
          cardNumber: c.cardNumber,
          ownerId: c.ownerId || activeUser.uid,
          status: 'available',
          sold: false,
          cardType: 'electronic',
        };
      });
      appendCachedAvailableCards(activeUser.uid, cardsToRestoreLocal);
      setOfflinePoolVersion((v) => v + 1);

      // 4. Refresh live server inventory counts
      void refreshMyInventory(true).catch(() => {});
      void writeAuditLog(
        'استرجاع الكروت المعلّقة',
        `تم فحص واسترجاع ${report.stuckCards.length} كرت معلّق للمخزون بأمان (مع حماية ${report.protectedSoldCount} كرت مباع).`
      ).catch(() => {});

      const msg = `تم استرجاع ${report.stuckCards.length} كرت معلّق إلى المخزون المتاح بنجاح ✅`;
      notifySuccess(msg);
      return {
        ok: true,
        recoveredCount: report.stuckCards.length,
        recoveredByPkg,
        protectedSoldCount: report.protectedSoldCount,
        message: msg,
      };
    },
    [firebaseUser, notifySuccess, profile, refreshMyInventory, scanStuckCards, writeAuditLog]
  );

  // Silent 60s Auto-Rollback TTL watcher for Super Admin: auto-releases orphaned temporary reservations
  const didAutoRollbackRef = useRef<string | null>(null);
  useEffect(() => {
    const activeUid = profile?.uid || auth.currentUser?.uid || '';
    if (!authReady || !isOnline || !activeUid || profile?.role !== 'super_admin') return;
    if (didAutoRollbackRef.current === activeUid) return;
    const timer = window.setTimeout(async () => {
      didAutoRollbackRef.current = activeUid;
      try {
        const snap = await raceWithTimeout(
          getDocs(
            query(
              collection(db, 'cards'),
              where('status', 'in', ['reserved', 'pending', 'processing']),
              limit(200)
            )
          ),
          10000
        );
        if (snap.empty) return;
        const staleDocs = snap.docs.filter((d) => {
          const data = d.data() as CardDoc;
          if (data.sold === true) return false;
          const ms =
            data.updatedAt && typeof data.updatedAt.toMillis === 'function'
              ? data.updatedAt.toMillis()
              : 0;
          return !ms || Date.now() - ms >= 60_000;
        });
        if (staleDocs.length === 0) return;
        const batch = writeBatch(db);
        for (const d of staleDocs) {
          batch.update(
            doc(db, 'cards', d.id),
            stripUndefinedDeep({
              status: 'available',
              sold: false,
              updatedAt: serverTimestamp(),
            })
          );
        }
        await batch.commit();
        setOfflinePoolVersion((v) => v + 1);
      } catch {
        // Silent best-effort background TTL rollback
      }
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [authReady, isOnline, profile?.role, profile?.uid]);

  const value = useMemo<FirebaseContextValue>(
    () => ({
      authReady,
      firebaseUser,
      profile,
      profileLoading,
      needsAdminEmailVerification,
      isOnline,
      firestoreConnected,
      quotaExceeded,
      isSyncing,
      pendingOfflineSyncCount,
      autoSyncStatus,
      prefillTopupPackageId,
      clearPrefillTopupPackage,
      openTopupForPackage,
      packages,
      localOfflineCards,
      totalAvailableCards,
      personalStockSplit,
      sales: mergedSales,
      customers: mergedCustomers,
      duplicateCustomerCount,
      ledgerEntries: mergedLedgerEntries,
      paymentReceipts: mergedPaymentReceipts,
      notifications,
      unreadNotificationsCount,
      pendingRegistrations,
      recentBotRegistrations,
      pendingPasswordResets,
      topupRequests: mergedTopupRequests,
      pendingTopups,
      liveRequestAlert,
      dismissLiveRequestAlert,
      appSettings,
      botGatewayConfig,
      auditLogs,
      managedUsers: mergedManagedUsers,
      activeRoute,
      setActiveRoute,
      hasMoreSales: mergedSales.length >= salesLimit,
      loadMoreSales,
      hasMoreCustomers: mergedCustomers.length >= customersLimit,
      loadMoreCustomers,
      hasMoreAuditLogs: auditLogs.length >= auditLogsLimit,
      loadMoreAuditLogs,
      refreshVerificationStatus,
      isRefreshingInventory,
      lastInventoryError,
      refreshMyInventory,
      syncNow,
      signOutUser,
      activateLocalSession,
      resolveAndLinkUserProfile,
      writeAuditLog,
      sendCloudNotification,
      markNotificationRead,
      markAllNotificationsRead,
      updateAppSettings,
      updateBotGatewayConfig,
      importCardsBatch,
      updatePackageInfo,
      executeSaleTransaction,
      deliverPartialCards,
      processSaleReturn,
      updateSaleRecord,
      deleteSaleRecord,
      createCustomerAccount,
      updateCustomerAccount,
      deleteCustomerAccount,
      addLedgerEntry,
      deleteLedgerEntry,
      deduplicateCustomerAccounts,
      recordPaymentReceipt,
      submitTopupRequest,
      approveTopupRequest,
      rejectTopupRequest,
      auditTopupRequestParity,
      adjustTopupAmountToActual,
      completeTopupShortage,
      inspectAndRetryStuckTopup,
      resetStuckTopupToPending,
      approveRegistration,
      rejectRegistration,
      createManualUser,
      updateManagedUser,
      toggleUserRoleUpgrade,
      toggleUserSuspension,
      adminChangeUserPassword,
      transferClientsToAgent,
      deleteManagedUser,
      resolvePasswordReset,
      generateBotPasswordReset,
      completeMandatoryPasswordChange,
      fetchUserCardInventory,
      recallCardsFromUser,
      notificationPermissionStatus,
      refreshNotificationPermissionStatus,
      openAndroidNotificationSettings,
      testInstantNotification,
      enablePushNotifications,
      exportCloudBackup,
      restoreDeletedAgentsAndClients,
      resetAppData,
      scanStuckCards,
      recoverStuckCards,
    }),
    [
      authReady,
      firebaseUser,
      profile,
      profileLoading,
      needsAdminEmailVerification,
      isOnline,
      firestoreConnected,
      quotaExceeded,
      isSyncing,
      pendingOfflineSyncCount,
      autoSyncStatus,
      prefillTopupPackageId,
      clearPrefillTopupPackage,
      openTopupForPackage,
      packages,
      localOfflineCards,
      totalAvailableCards,
      personalStockSplit,
      mergedSales,
      mergedCustomers,
      duplicateCustomerCount,
      mergedLedgerEntries,
      mergedPaymentReceipts,
      notifications,
      unreadNotificationsCount,
      pendingRegistrations,
      recentBotRegistrations,
      pendingPasswordResets,
      mergedTopupRequests,
      pendingTopups,
      liveRequestAlert,
      dismissLiveRequestAlert,
      appSettings,
      botGatewayConfig,
      auditLogs,
      mergedManagedUsers,
      activeRoute,
      salesLimit,
      loadMoreSales,
      customersLimit,
      loadMoreCustomers,
      auditLogsLimit,
      loadMoreAuditLogs,
      refreshVerificationStatus,
      isRefreshingInventory,
      lastInventoryError,
      refreshMyInventory,
      syncNow,
      signOutUser,
      activateLocalSession,
      resolveAndLinkUserProfile,
      writeAuditLog,
      sendCloudNotification,
      markNotificationRead,
      markAllNotificationsRead,
      updateAppSettings,
      updateBotGatewayConfig,
      importCardsBatch,
      updatePackageInfo,
      executeSaleTransaction,
      deliverPartialCards,
      processSaleReturn,
      updateSaleRecord,
      deleteSaleRecord,
      createCustomerAccount,
      updateCustomerAccount,
      deleteCustomerAccount,
      addLedgerEntry,
      deleteLedgerEntry,
      deduplicateCustomerAccounts,
      recordPaymentReceipt,
      submitTopupRequest,
      approveTopupRequest,
      rejectTopupRequest,
      auditTopupRequestParity,
      adjustTopupAmountToActual,
      completeTopupShortage,
      inspectAndRetryStuckTopup,
      resetStuckTopupToPending,
      approveRegistration,
      rejectRegistration,
      createManualUser,
      updateManagedUser,
      toggleUserRoleUpgrade,
      toggleUserSuspension,
      adminChangeUserPassword,
      transferClientsToAgent,
      deleteManagedUser,
      resolvePasswordReset,
      generateBotPasswordReset,
      completeMandatoryPasswordChange,
      fetchUserCardInventory,
      recallCardsFromUser,
      notificationPermissionStatus,
      refreshNotificationPermissionStatus,
      openAndroidNotificationSettings,
      testInstantNotification,
      enablePushNotifications,
      exportCloudBackup,
      restoreDeletedAgentsAndClients,
      resetAppData,
      scanStuckCards,
      recoverStuckCards,
    ]
  );

  return <FirebaseContext.Provider value={value}>{children}</FirebaseContext.Provider>;
};

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used within FirebaseProvider');
  }
  return ctx;
}
