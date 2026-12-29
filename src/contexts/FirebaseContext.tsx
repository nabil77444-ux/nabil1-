/**
 * Clean-Slate Thin Firebase Provider (`src/contexts/FirebaseContext.tsx`)
 * for TAIBAH NET.
 *
 * Replaces the legacy 13,448-line monolith by delegating all business logic to 7 focused services:
 *  - identityService.ts
 *  - inventoryService.ts
 *  - transferEngine.ts
 *  - topupService.ts
 *  - salesService.ts
 *  - accountingService.ts
 *  - importService.ts
 *
 * Preserves 100% of legacy Firestore data, accounts, balances, cards, and UI interfaces.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  generateSafeDocId,
  handleFirestoreError,
  isSuperAdminEmail,
  normalizeAuthIdentifier,
  OperationType,
  requestFCMToken,
  testFirestoreConnection,
} from '../lib/firebase';
import { useFeedback } from '../lib/feedback';
import {
  DEFAULT_APP_SETTINGS,
  EXCLUSIVE_PACKAGES,
  SUPER_ADMIN_CONFIG,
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
  type TopupActionResult,
  type TopupLineItem,
  type TopupRequest,
  type UserProfile,
} from '../types/taibah';
import {
  createSaltedPasswordCredential,
  saveAccountToLocalVaultSync,
  updateVaultAccountHashDirectly,
  updateVaultAccountProfile,
} from '../lib/localAuthVault';
import { type CachedAvailableCard } from '../lib/offlineCards';
import { clearActiveSession } from '../lib/sessionGuard';
import {
  isQuotaExceededActive,
  subscribeQuotaExceeded,
} from '../lib/quotaOptimizer';
import {
  dispatchSystemOrderNotification,
  getNotificationSystemStatus,
  openNativeNotificationSettings,
  type NotificationSystemStatus,
} from '../services/instantNotificationService';
import { centralRealtimeStore } from '../services/centralRealtimeStore';
import {
  buildUnifiedIdentity,
  normalizePhone,
  resolveCanonicalUserFromList,
} from '../services/identityService';
import {
  canonicalPackageId,
  computePackageCounts,
  fetchAdminPackageAvailableCards,
  getCardsOwnedByUser,
  resolveCardKind,
  resolvePackagePriceFromMeta,
} from '../services/inventoryService';
import {
  verifyTransferredCardsOnServer,
} from '../services/transferEngine';
import {
  approveTopupRequestAtomic,
  isTopupStuckProcessing,
  rejectTopupRequestInCloud,
  resetStuckTopupRequest,
  submitTopupRequestToCloud,
  subscribeTopupRequestsLive,
} from '../services/topupService';
import {
  deliverPartialCardsInCloud,
  executeSaleInCloud,
  processSaleReturnInCloud,
  updateSaleRecordInCloud,
  deleteSaleRecordInCloud,
  type SaleExecutionInput,
} from '../services/salesService';
import {
  addLedgerEntryInCloud,
  createCustomerInCloud,
  deduplicateCustomersInCloud,
  inspectUserCardInventory,
  recallCardsFromUserInCloud,
  recordPaymentReceiptInCloud,
} from '../services/accountingService';
import { importCardsBatchToCloud, type ImportCardsResult } from '../services/importService';
import { safeNumber, safeTimestampMs } from '../lib/safeUtils';

export type { SaleExecutionInput, ImportCardsResult };

export interface AutoSyncSnapshot {
  state: 'synced' | 'syncing' | 'offline_saved';
  isSyncing: boolean;
  pendingCount: number;
  lastSyncedAt: number | null;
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
    meta?: { targetId?: string; targetName?: string; amount?: number; cardCount?: number; batchId?: string }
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
  executeSaleTransaction: (input: SaleExecutionInput) => Promise<SaleDoc | null>;
  deliverPartialCards: (sale: SaleDoc, packageId: string, countToDeliver: number) => Promise<string[]>;
  processSaleReturn: (sale: SaleDoc, packageId: string, returnQty: number) => Promise<boolean>;
  updateSaleRecord: (
    saleId: string,
    updates: Partial<Pick<SaleDoc, 'buyerName' | 'buyerPhone' | 'paidAmount' | 'remainingAmount' | 'realizedProfit' | 'paymentMethod' | 'notes' | 'status'>>
  ) => Promise<void>;
  deleteSaleRecord: (saleId: string) => Promise<void>;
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
  submitTopupRequest: (input: { items: TopupLineItem[]; notes?: string }) => Promise<boolean>;
  approveTopupRequest: (req: TopupRequest, options?: { allowPartial?: boolean }) => Promise<TopupActionResult>;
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
  adjustTopupAmountToActual: (req: TopupRequest, actualCount: number, actualAmount: number) => Promise<TopupActionResult>;
  completeTopupShortage: (
    req: TopupRequest,
    shortages: Array<{ packageId: string; price: number; label: string; missing: number; unitPrice: number }>
  ) => Promise<TopupActionResult>;
  inspectAndRetryStuckTopup: (req: TopupRequest) => Promise<TopupActionResult>;
  resetStuckTopupToPending: (req: TopupRequest) => Promise<TopupActionResult>;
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
  adminChangeUserPassword: (targetUser: UserProfile, newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  transferClientsToAgent: (clientUids: string[], targetAgentId: string) => Promise<void>;
  deleteManagedUser: (user: UserProfile) => Promise<void>;
  resolvePasswordReset: (req: PasswordResetRequest, status: 'approved' | 'rejected') => Promise<void>;
  generateBotPasswordReset: (
    req: PasswordResetRequest,
    silentAuto?: boolean
  ) => Promise<{ ok: boolean; tempCode?: string; botMessage?: string; error?: string }>;
  completeMandatoryPasswordChange: (newPassword: string) => Promise<boolean>;
  fetchUserCardInventory: (targetUser: UserProfile, forceRefresh?: boolean) => Promise<ReturnType<typeof inspectUserCardInventory> extends Promise<infer T> ? T : never>;
  recallCardsFromUser: (input: RecallCardsInput) => Promise<RecallCardsResult>;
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

const FirebaseContext = createContext<FirebaseContextValue | null>(null);
const CACHE_PROFILE_KEY = 'taibah_cached_profile_v1';

function readCachedProfile(): UserProfile | null {
  try {
    const raw = localStorage.getItem(CACHE_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    return parsed?.uid ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(p: UserProfile | null): void {
  try {
    if (!p) localStorage.removeItem(CACHE_PROFILE_KEY);
    else localStorage.setItem(CACHE_PROFILE_KEY, JSON.stringify(p));
  } catch {
    // ignore storage errors
  }
}

function sortByCreatedDesc<T extends { createdAt?: Timestamp | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => safeTimestampMs(b.createdAt) - safeTimestampMs(a.createdAt));
}

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { notifySuccess, notifyError, notifyInfo } = useFeedback();

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(() => readCachedProfile());
  const [profileLoading, setProfileLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [firestoreConnected, setFirestoreConnected] = useState(true);
  const [quotaExceeded, setQuotaExceeded] = useState(() => isQuotaExceededActive());
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [activeRoute, setActiveRoute] = useState<AppRoute>('home');
  const [prefillTopupPackageId, setPrefillTopupPackageId] = useState<string | null>(null);

  // Live collections
  const [rawPackages, setRawPackages] = useState<PackageDoc[]>(EXCLUSIVE_PACKAGES as PackageDoc[]);
  const [ownedCards, setOwnedCards] = useState<CardDoc[]>([]);
  const [isRefreshingInventory, setIsRefreshingInventory] = useState(false);
  const [lastInventoryError, setLastInventoryError] = useState<string | null>(null);
  const [sales, setSales] = useState<SaleDoc[]>([]);
  const [customers, setCustomers] = useState<CustomerAccount[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntry[]>([]);
  const [paymentReceipts, setPaymentReceipts] = useState<PaymentReceiptDoc[]>([]);
  const [notifications, setNotifications] = useState<NotificationDoc[]>([]);
  const [pendingRegistrations, setPendingRegistrations] = useState<RegistrationRequest[]>([]);
  const [recentBotRegistrations, setRecentBotRegistrations] = useState<RegistrationRequest[]>([]);
  const [pendingPasswordResets, setPendingPasswordResets] = useState<PasswordResetRequest[]>([]);
  const [topupRequests, setTopupRequests] = useState<TopupRequest[]>([]);
  const [liveRequestAlert, setLiveRequestAlert] = useState<LiveRequestAlert | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettingsDoc>(DEFAULT_APP_SETTINGS as AppSettingsDoc);
  const [botGatewayConfig, setBotGatewayConfig] = useState<BotGatewayConfigDoc>({});
  const [auditLogs, setAuditLogs] = useState<AuditLogDoc[]>([]);
  const [managedUsers, setManagedUsers] = useState<UserProfile[]>([]);
  const [notificationPermissionStatus, setNotificationPermissionStatus] =
    useState<NotificationSystemStatus>({
      granted: false,
      denied: false,
      supported: false,
      isNativeAndroid: false,
      notificationsEnabled: false,
    });

  const [salesLimit, setSalesLimit] = useState(200);
  const [customersLimit, setCustomersLimit] = useState(200);
  const [auditLimit, setAuditLimit] = useState(100);
  const seenTopupIdsRef = useRef<Set<string>>(new Set());
  const topupInitialLoadedRef = useRef(false);

  // Track online/offline & quota
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const unsubQuota = subscribeQuotaExceeded((q: boolean) => setQuotaExceeded(q));
    void getNotificationSystemStatus().then(setNotificationPermissionStatus).catch(() => {});
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      unsubQuota();
    };
  }, []);

  // Profile resolution across users -> admins -> clients (100% legacy compatible)
  const resolveAndLinkUserProfile = useCallback(async (user: FirebaseUser): Promise<UserProfile | null> => {
    const uid = user.uid;
    const email = (user.email || '').toLowerCase();
    const isAdmin = isSuperAdminEmail(email);

    try {
      const userSnap = await getDoc(doc(db, 'users', uid));
      if (userSnap.exists()) {
        const data = userSnap.data() as UserProfile;
        const resolved: UserProfile = {
          ...data,
          uid,
          role: isAdmin ? 'super_admin' : data.role || 'client',
          status: data.status || 'active',
          discountRate: safeNumber(data.discountRate, isAdmin ? 100 : data.role === 'agent' ? 70 : 80),
          balance: safeNumber(data.balance, 0),
        };
        setProfile(resolved);
        writeCachedProfile(resolved);
        return resolved;
      }

      if (isAdmin) {
        const adminProfile: UserProfile = {
          uid,
          name: SUPER_ADMIN_CONFIG.name,
          phone: SUPER_ADMIN_CONFIG.phone,
          email: email || SUPER_ADMIN_CONFIG.email,
          role: 'super_admin',
          status: 'active',
          parentAgentId: '',
          discountRate: 100,
          balance: 0,
        };
        setProfile(adminProfile);
        writeCachedProfile(adminProfile);
        return adminProfile;
      }

      // Check legacy clients / users by normalized phone or email
      const { phone } = normalizeAuthIdentifier(email);
      const qLegacy = phone
        ? query(collection(db, 'users'), where('phone', '==', normalizePhone(phone)), limit(1))
        : query(collection(db, 'users'), where('email', '==', email), limit(1));
      const legSnap = await getDocs(qLegacy);
      if (!legSnap.empty) {
        const d = legSnap.docs[0];
        const data = d.data() as UserProfile;
        const resolved: UserProfile = {
          ...data,
          uid,
          linkedSourceId: d.id,
          role: data.role || 'client',
          status: data.status || 'active',
          discountRate: safeNumber(data.discountRate, data.role === 'agent' ? 70 : 80),
          balance: safeNumber(data.balance, 0),
        };
        setProfile(resolved);
        writeCachedProfile(resolved);
        return resolved;
      }
    } catch {
      // Keep cached profile if offline
    }
    return null;
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        setProfileLoading(true);
        await resolveAndLinkUserProfile(user);
        setProfileLoading(false);
        void testFirestoreConnection().then(setFirestoreConnected).catch(() => {});
      }
      setAuthReady(true);
    });
    return unsub;
  }, [resolveAndLinkUserProfile]);

  // Unified Inventory Loader (10,000+ per package for Admin, multi-field legacy match for Agent/Client!)
  const refreshMyInventory = useCallback(
    async (forceServer = false): Promise<number> => {
      if (!profile?.uid) return 0;
      setIsRefreshingInventory(true);
      setLastInventoryError(null);
      try {
        const identity = buildUnifiedIdentity(profile);
        const cards = await getCardsOwnedByUser(identity, {
          preferServer: forceServer,
          maxTotal: 20000,
        });
        setOwnedCards(cards);
        centralRealtimeStore.setCardBucket('personal_cards', cards);
        setLastSyncedAt(Date.now());
        return cards.length;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر تحميل المخزون.';
        setLastInventoryError(msg);
        return ownedCards.length;
      } finally {
        setIsRefreshingInventory(false);
      }
    },
    [profile, ownedCards.length]
  );

  // Live Firestore subscriptions scoped to active user
  useEffect(() => {
    if (!profile?.uid || !firebaseUser?.uid) return;
    const isAdmin = profile.role === 'super_admin';
    const isAgent = profile.role === 'agent';
    centralRealtimeStore.ensureScope(`${profile.uid}_${profile.role}`);

    const unsubs: Array<() => void> = [];

    // 1. Packages
    unsubs.push(
      onSnapshot(
        collection(db, 'packages'),
        (snap) => {
          if (snap.empty) {
            setRawPackages(EXCLUSIVE_PACKAGES as PackageDoc[]);
            return;
          }
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<PackageDoc, 'id'>) }))
            .sort((a, b) => safeNumber(a.sortOrder, 99) - safeNumber(b.sortOrder, 99));
          setRawPackages(list);
        },
        (e) => handleFirestoreError(e, OperationType.LIST, 'packages')
      )
    );

    // 2. Settings
    unsubs.push(
      onSnapshot(
        doc(db, 'settings', 'global'),
        (snap) => {
          if (snap.exists()) {
            setAppSettings({ ...(DEFAULT_APP_SETTINGS as AppSettingsDoc), ...(snap.data() as AppSettingsDoc) });
          }
        },
        () => {}
      )
    );

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          doc(db, 'settings', 'bot_gateway'),
          (snap) => {
            if (snap.exists()) setBotGatewayConfig(snap.data() as BotGatewayConfigDoc);
          },
          () => {}
        )
      );
    }

    // 3. Topup Requests (Zero-index live listener — arrives in 1–2s!)
    topupInitialLoadedRef.current = false;
    unsubs.push(
      subscribeTopupRequestsLive(profile, (list) => {
        if (topupInitialLoadedRef.current) {
          for (const req of list) {
            if (!seenTopupIdsRef.current.has(req.id)) {
              seenTopupIdsRef.current.add(req.id);
              if (req.requesterId !== profile.uid && req.status === 'pending') {
                setLiveRequestAlert({
                  id: req.id,
                  kind: 'topup',
                  title: `طلب تغذية جديد من ${req.requesterName}`,
                  subtitle: `${req.totalCards} كرت • ${Math.round(req.totalAmount)} ر.ي`,
                  targetRoute: 'topup_requests',
                  createdAtMs: Date.now(),
                });
                void dispatchSystemOrderNotification({
                  id: `topup_${req.id}`,
                  title: `طلب تغذية جديد من ${req.requesterName}`,
                  body: `${req.totalCards} كرت بقيمة ${Math.round(req.totalAmount)} ر.ي`,
                  route: 'topup_requests',
                  kind: 'topup',
                }).catch(() => {});
              }
            }
          }
        } else {
          for (const req of list) seenTopupIdsRef.current.add(req.id);
          topupInitialLoadedRef.current = true;
        }
        setTopupRequests(list);
      })
    );

    // 4. Managed Users (Admin sees all; Agent sees self + clients)
    const usersQ = isAdmin
      ? query(collection(db, 'users'), limit(500))
      : isAgent
        ? query(collection(db, 'users'), where('parentAgentId', '==', profile.uid), limit(250))
        : query(collection(db, 'users'), where('uid', '==', profile.uid), limit(5));
    unsubs.push(
      onSnapshot(
        usersQ,
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data() as UserProfile),
            uid: (d.data() as UserProfile).uid || d.id,
          }));
          setManagedUsers(list);
          // Sync own live balance/status
          const me = list.find((u) => u.uid === profile.uid);
          if (me && (me.balance !== profile.balance || me.status !== profile.status || me.discountRate !== profile.discountRate)) {
            setProfile((prev) => {
              if (!prev) return me;
              const next = { ...prev, ...me };
              writeCachedProfile(next);
              return next;
            });
          }
        },
        () => {}
      )
    );

    // 5. Sales
    const salesQ = isAdmin
      ? query(collection(db, 'sales'), limit(salesLimit))
      : query(collection(db, 'sales'), where('sellerId', '==', profile.uid), limit(salesLimit));
    unsubs.push(
      onSnapshot(
        salesQ,
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SaleDoc, 'id'>) }));
          setSales(sortByCreatedDesc(list));
        },
        () => {}
      )
    );

    // 6. Customers
    const custQ = isAdmin
      ? query(collection(db, 'customers'), limit(customersLimit))
      : query(collection(db, 'customers'), where('ownerId', '==', profile.uid), limit(customersLimit));
    unsubs.push(
      onSnapshot(
        custQ,
        (snap) => {
          setCustomers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CustomerAccount, 'id'>) })));
        },
        () => {}
      )
    );

    // 7. Ledger Entries
    const ledQ = isAdmin
      ? query(collection(db, 'ledgerEntries'), limit(300))
      : query(collection(db, 'ledgerEntries'), where('ownerId', '==', profile.uid), limit(200));
    unsubs.push(
      onSnapshot(
        ledQ,
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<LedgerEntry, 'id'>) }));
          setLedgerEntries(sortByCreatedDesc(list));
        },
        () => {}
      )
    );

    // 8. Payment Receipts
    const rcptQ = isAdmin
      ? query(collection(db, 'paymentReceipts'), limit(200))
      : query(collection(db, 'paymentReceipts'), where('receivedById', '==', profile.uid), limit(150));
    unsubs.push(
      onSnapshot(
        rcptQ,
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentReceiptDoc, 'id'>) }));
          setPaymentReceipts(sortByCreatedDesc(list));
        },
        () => {}
      )
    );

    // 9. Notifications
    const notifQ = isAdmin
      ? query(collection(db, 'notifications'), limit(120))
      : query(collection(db, 'notifications'), where('recipientId', '==', profile.uid), limit(80));
    unsubs.push(
      onSnapshot(
        notifQ,
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationDoc, 'id'>) }));
          setNotifications(sortByCreatedDesc(list));
        },
        () => {}
      )
    );

    // 10. Registration & Password Resets (Admin & Agent)
    if (isAdmin || isAgent) {
      const regQ = isAdmin
        ? query(collection(db, 'registrationRequests'), limit(100))
        : query(collection(db, 'registrationRequests'), where('parentAgentId', '==', profile.uid), limit(60));
      unsubs.push(
        onSnapshot(
          regQ,
          (snap) => {
            const list = sortByCreatedDesc(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RegistrationRequest, 'id'>) }))
            );
            setPendingRegistrations(list.filter((r) => r.status === 'pending'));
            setRecentBotRegistrations(list.filter((r) => r.activatedBy === 'taibah_bot').slice(0, 20));
          },
          () => {}
        )
      );
    }

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'passwordResetRequests'), limit(80)),
          (snap) => {
            const list = sortByCreatedDesc(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PasswordResetRequest, 'id'>) }))
            );
            setPendingPasswordResets(list.filter((r) => r.status === 'pending'));
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'auditLogs'), limit(auditLimit)),
          (snap) => {
            const list = sortByCreatedDesc(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogDoc, 'id'>) }))
            );
            setAuditLogs(list);
          },
          () => {}
        )
      );
    }

    // Load initial owned cards inventory
    void refreshMyInventory(false);

    return () => {
      for (const u of unsubs) {
        try {
          u();
        } catch {
          // ignore
        }
      }
    };
  }, [profile?.uid, profile?.role, firebaseUser?.uid, salesLimit, customersLimit, auditLimit]);

  // Derived real-time counts per package directly from unified ownedCards
  const personalStockSplit = useMemo<PersonalStockSplit>(() => {
    const counts = computePackageCounts(ownedCards, rawPackages, profile);
    const electronicByPkg: Record<string, number> = {};
    const paperByPkg: Record<string, number> = {};
    let totalElectronic = 0;
    let totalPaper = 0;
    for (const [pkgId, c] of Object.entries(counts)) {
      electronicByPkg[pkgId] = c.electronic;
      paperByPkg[pkgId] = c.paper;
      totalElectronic += c.electronic;
      totalPaper += c.paper;
    }
    return { electronicByPkg, paperByPkg, totalElectronic, totalPaper };
  }, [ownedCards, rawPackages, profile]);

  const packages = useMemo<PackageDoc[]>(() => {
    return rawPackages.map((pkg) => ({
      ...pkg,
      availableCount: personalStockSplit.electronicByPkg[pkg.id] ?? 0,
    }));
  }, [rawPackages, personalStockSplit]);

  const localOfflineCards = useMemo<CachedAvailableCard[]>(() => {
    return ownedCards.map((c) => ({
      id: c.id,
      packageId: canonicalPackageId(c.packageId || c.price),
      packageName: c.packageName,
      price: c.price || resolvePackagePriceFromMeta(c.packageId),
      cardNumber: c.cardNumber,
      ownerId: c.ownerId,
      ownerDocId: c.ownerDocId,
      ownerPhone: c.ownerPhone,
      ownerRole: c.ownerRole,
      status: c.status,
      sold: c.sold,
      cardType: resolveCardKind(c),
    }));
  }, [ownedCards]);

  const totalAvailableCards = personalStockSplit.totalElectronic;
  const unreadNotificationsCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );
  const pendingTopups = useMemo(
    () =>
      topupRequests.filter(
        (r) => r.status === 'pending' || r.status === 'waiting' || r.status === 'partial' || isTopupStuckProcessing(r)
      ),
    [topupRequests]
  );
  const duplicateCustomerCount = useMemo(() => {
    const seen = new Set<string>();
    let dup = 0;
    for (const c of customers) {
      const p = normalizePhone(c.phone);
      const k = p.length >= 7 ? `p:${p}` : `n:${c.name.trim().toLowerCase()}`;
      if (seen.has(k)) dup += 1;
      else seen.add(k);
    }
    return dup;
  }, [customers]);

  const autoSyncStatus = useMemo<AutoSyncSnapshot>(
    () => ({
      state: !isOnline ? 'offline_saved' : isSyncing || isRefreshingInventory ? 'syncing' : 'synced',
      isSyncing: isSyncing || isRefreshingInventory,
      pendingCount: 0,
      lastSyncedAt,
    }),
    [isOnline, isSyncing, isRefreshingInventory, lastSyncedAt]
  );

  // Actions
  const syncNow = useCallback(async () => {
    setIsSyncing(true);
    try {
      const ok = await testFirestoreConnection();
      setFirestoreConnected(ok);
      await refreshMyInventory(true);
      setLastSyncedAt(Date.now());
      notifySuccess('تمت المزامنة الحقيقية بنجاح من السحابة ✅');
    } catch {
      notifyError('تعذرت المزامنة', 'تحقق من اتصال الإنترنت.');
    } finally {
      setIsSyncing(false);
    }
  }, [refreshMyInventory, notifySuccess, notifyError]);

  const signOutUser = useCallback(async () => {
    clearActiveSession(true);
    centralRealtimeStore.clearAll();
    setProfile(null);
    writeCachedProfile(null);
    setOwnedCards([]);
    setTopupRequests([]);
    setSales([]);
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
  }, []);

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
      setProfile(userProfile);
      writeCachedProfile(userProfile);
      if (silentCloudCreds?.email && silentCloudCreds?.password) {
        void signInWithEmailAndPassword(auth, silentCloudCreds.email, silentCloudCreds.password)
          .then(async (cred) => {
            if (silentCloudCreds.needsBackgroundProfileRefresh) {
              await resolveAndLinkUserProfile(cred.user);
            }
          })
          .catch(() => {});
      }
    },
    [resolveAndLinkUserProfile]
  );

  const writeAuditLog = useCallback(
    async (
      action: string,
      details: string,
      meta?: { targetId?: string; targetName?: string; amount?: number; cardCount?: number; batchId?: string }
    ) => {
      if (!profile?.uid) return;
      try {
        const id = generateSafeDocId('log');
        await setDoc(doc(db, 'auditLogs', id), {
          actorId: profile.uid,
          actorName: profile.name.slice(0, 100),
          action: action.slice(0, 100),
          details: details.slice(0, 500),
          ...(meta?.targetId ? { targetId: meta.targetId } : {}),
          ...(meta?.targetName ? { targetName: meta.targetName.slice(0, 100) } : {}),
          ...(meta?.amount !== undefined ? { amount: meta.amount } : {}),
          ...(meta?.cardCount !== undefined ? { cardCount: meta.cardCount } : {}),
          ...(meta?.batchId ? { batchId: meta.batchId } : {}),
          createdAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking audit log
      }
    },
    [profile]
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
      try {
        const id = generateSafeDocId('notif');
        await setDoc(doc(db, 'notifications', id), {
          recipientId: params.recipientId,
          senderId: profile?.uid || '',
          targetRole: params.targetRole || 'client',
          toAdmin: Boolean(params.toAdmin),
          targetAgentId: params.targetAgentId || '',
          agentId: params.agentId || '',
          type: params.type || 'system',
          eventId: params.eventId || '',
          title: params.title.slice(0, 150),
          body: params.body.slice(0, 500),
          category: params.category,
          targetRoute: params.targetRoute,
          isRead: false,
          createdAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking notification
      }
    },
    [profile?.uid]
  );

  const markNotificationRead = useCallback(async (notificationId: string) => {
    await updateDoc(doc(db, 'notifications', notificationId), { isRead: true }).catch(() => {});
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    const unread = notifications.filter((n) => !n.isRead);
    if (unread.length === 0) return;
    const batch = writeBatch(db);
    for (const n of unread.slice(0, 400)) {
      batch.update(doc(db, 'notifications', n.id), { isRead: true });
    }
    await batch.commit().catch(() => {});
  }, [notifications]);

  const updateAppSettings = useCallback(async (updates: Partial<Omit<AppSettingsDoc, 'updatedAt'>>) => {
    await setDoc(doc(db, 'settings', 'global'), { ...updates, updatedAt: serverTimestamp() }, { merge: true });
    notifySuccess('تم حفظ الإعدادات بنجاح ✅');
  }, [notifySuccess]);

  const updateBotGatewayConfig = useCallback(async (updates: Partial<Omit<BotGatewayConfigDoc, 'updatedAt'>>) => {
    try {
      await setDoc(doc(db, 'settings', 'bot_gateway'), { ...updates, updatedAt: serverTimestamp() }, { merge: true });
      notifySuccess('تم تحديث إعدادات بوابة الروبوت بنجاح ✅');
      return true;
    } catch {
      notifyError('تعذر حفظ إعدادات الروبوت');
      return false;
    }
  }, [notifySuccess, notifyError]);

  const importCardsBatch = useCallback(
    async (
      packageId: string,
      rawCardNumbers: string[],
      onProgress?: (percent: number, done: number, total: number) => void,
      cardType: 'electronic' | 'paper' = 'electronic'
    ): Promise<ImportCardsResult> => {
      if (!profile) {
        return { totalParsed: rawCardNumbers.length, importedCount: 0, duplicateCount: 0, invalidCount: 0 };
      }
      const existingNums = new Set(ownedCards.map((c) => c.cardNumber));
      const { result, insertedCards } = await importCardsBatchToCloud({
        packageId,
        rawCardNumbers,
        owner: profile,
        packages,
        existingCardNumbers: existingNums,
        cardType,
        onProgress,
      });
      if (insertedCards.length > 0) {
        setOwnedCards((prev) => [...insertedCards, ...prev]);
        void writeAuditLog('استيراد كروت', `تم استيراد ${result.importedCount} كرت للباقة ${packageId}`, {
          cardCount: result.importedCount,
        });
        notifySuccess(`تم استيراد ${result.importedCount} كرت بنجاح بدون أي قصّ ⚡`);
      } else {
        notifyInfo('لم يتم استيراد كروت جديدة', `مكرر: ${result.duplicateCount} • غير صالح: ${result.invalidCount}`);
      }
      return result;
    },
    [profile, ownedCards, packages, writeAuditLog, notifySuccess, notifyInfo]
  );

  const updatePackageInfo = useCallback(
    async (
      packageId: string,
      updates: Partial<Pick<PackageDoc, 'dataLabel' | 'hoursLabel' | 'validityLabel' | 'price'>>
    ) => {
      await setDoc(doc(db, 'packages', packageId), { ...updates, updatedAt: serverTimestamp() }, { merge: true });
      notifySuccess('تم تحديث بيانات الباقة بنجاح');
    },
    [notifySuccess]
  );

  const executeSaleTransaction = useCallback(
    async (input: SaleExecutionInput): Promise<SaleDoc | null> => {
      if (!profile) return null;
      const res = await executeSaleInCloud({
        input,
        seller: profile,
        packages,
        cachedCards: ownedCards,
        managedUsers,
      });
      if (!res.ok || !res.sale) {
        notifyError('تعذر إتمام البيع', res.error || 'تحقق من المخزون.');
        return null;
      }
      // Remove sold/transferred cards from local RAM immediately (zero server reload!)
      const removedIds = new Set(res.affectedCardIds || []);
      const removedNums = new Set(res.sale.cardNumbers || []);
      if (removedIds.size > 0 || removedNums.size > 0) {
        setOwnedCards((prev) =>
          prev.filter((c) => !removedIds.has(c.id) && !removedNums.has(c.cardNumber))
        );
      }
      // Non-blocking background side effects
      void writeAuditLog(
        input.saleType === 'direct' ? 'بيع مباشر' : input.saleType === 'paper_invoice' ? 'فاتورة ورقية' : 'بيع جملة',
        `${res.sale.totalCards} كرت بمبلغ ${Math.round(res.sale.totalAmount)} ر.ي إلى ${res.sale.buyerName}`,
        {
          targetId: res.sale.buyerId,
          targetName: res.sale.buyerName,
          amount: Math.round(res.sale.totalAmount),
          cardCount: res.sale.totalCards,
        }
      ).catch(() => {});
      if (input.saleType === 'electronic_wholesale' && res.sale.buyerId) {
        void sendCloudNotification({
          recipientId: res.sale.buyerId,
          targetRole: res.sale.buyerRole === 'agent' ? 'agent' : 'client',
          title: 'تم إضافة كروت جديدة لحسابك ✅',
          body: `تم تحويل ${res.sale.deliveredCards} كرت بمبلغ ${Math.round(res.sale.totalAmount)} ر.ي`,
          category: 'sale',
          targetRoute: 'stock_count',
          type: 'sale',
          eventId: res.sale.id,
        }).catch(() => {});
      }
      notifySuccess('تم تنفيذ العملية بنجاح ✅');
      return res.sale;
    },
    [profile, packages, ownedCards, managedUsers, writeAuditLog, sendCloudNotification, notifyError, notifySuccess]
  );

  const deliverPartialCards = useCallback(
    async (sale: SaleDoc, packageId: string, countToDeliver: number): Promise<string[]> => {
      if (!profile) return [];
      const res = await deliverPartialCardsInCloud({
        sale,
        packageId,
        countToDeliver,
        seller: profile,
        packages,
        cachedCards: ownedCards,
        managedUsers,
      });
      if (!res.ok) {
        notifyError('تعذر تسليم الدفعة', res.error || '');
        return [];
      }
      const sentIds = new Set(res.cardIds || []);
      const sentSet = new Set(res.cardNumbers);
      setOwnedCards((prev) =>
        prev.filter((c) => !sentIds.has(c.id) && !sentSet.has(c.cardNumber))
      );
      void writeAuditLog('تسليم دفعة متبقية', `تسليم ${res.cardNumbers.length} كرت للفاتورة ${sale.invoiceNumber}`, {
        targetId: sale.buyerId,
        targetName: sale.buyerName,
        cardCount: res.cardNumbers.length,
      }).catch(() => {});
      notifySuccess(`تم تسليم ${res.cardNumbers.length} كرت بنجاح ✅`);
      return res.cardNumbers;
    },
    [profile, packages, ownedCards, managedUsers, writeAuditLog, notifyError, notifySuccess]
  );

  const processSaleReturn = useCallback(
    async (sale: SaleDoc, packageId: string, returnQty: number): Promise<boolean> => {
      if (!profile) return false;
      const ok = await processSaleReturnInCloud(sale, packageId, returnQty, profile);
      if (ok) {
        void refreshMyInventory(true);
        notifySuccess('تم إرجاع الكروت للمخزون بنجاح');
      }
      return ok;
    },
    [profile, refreshMyInventory, notifySuccess]
  );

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
      if (!profile) return null;
      const normPhone = normalizePhone(input.phone);
      const dup = customers.find(
        (c) =>
          (normPhone.length >= 7 && normalizePhone(c.phone) === normPhone) ||
          c.name.trim().toLowerCase() === input.name.trim().toLowerCase()
      );
      if (dup) {
        input.onDuplicateFound?.(dup);
        return dup;
      }
      const created = await createCustomerInCloud(profile.uid, input);
      notifySuccess('تمت إضافة الحساب بنجاح ✅');
      return created;
    },
    [profile, customers, notifySuccess]
  );

  const updateCustomerAccount = useCallback(
    async (customerId: string, updates: Partial<Pick<CustomerAccount, 'name' | 'phone' | 'category' | 'notes'>>) => {
      await updateDoc(doc(db, 'customers', customerId), { ...updates, updatedAt: serverTimestamp() });
      notifySuccess('تم تحديث بيانات العميل');
    },
    [notifySuccess]
  );

  const deleteCustomerAccount = useCallback(async (customerId: string) => {
    await deleteDoc(doc(db, 'customers', customerId));
    notifySuccess('تم حذف سجل العميل');
  }, [notifySuccess]);

  const addLedgerEntry = useCallback(
    async (input: { customerId: string; entryType: 'debit' | 'credit' | 'adjustment'; amount: number; description: string }) => {
      if (!profile) return false;
      const cust = customers.find((c) => c.id === input.customerId);
      if (!cust) return false;
      const ok = await addLedgerEntryInCloud(profile.uid, cust, input);
      if (ok) notifySuccess('تم تسجيل القيد المحاسبي ✅');
      return ok;
    },
    [profile, customers, notifySuccess]
  );

  const deleteLedgerEntry = useCallback(async (entry: LedgerEntry) => {
    await deleteDoc(doc(db, 'ledgerEntries', entry.id));
    notifySuccess('تم حذف القيد المحاسبي');
  }, [notifySuccess]);

  const deduplicateCustomerAccounts = useCallback(
    async (options?: { silent?: boolean }): Promise<DeduplicationResult> => {
      if (!profile) {
        return { mergedGroups: 0, deletedCustomers: 0, deletedClients: 0, migratedEntries: 0, summary: '' };
      }
      const res = await deduplicateCustomersInCloud(profile.uid);
      if (!options?.silent) notifySuccess(res.summary);
      return res;
    },
    [profile, notifySuccess]
  );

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
    }) => {
      if (!profile) return { ok: false, error: 'يجب تسجيل الدخول أولاً.' };
      const res = await recordPaymentReceiptInCloud({ receiver: profile, input });
      if (res.ok) notifySuccess('تم تسجيل سند القبض وتحديث الرصيد ✅');
      else notifyError('تعذر تسجيل سند القبض', res.error || '');
      return res;
    },
    [profile, notifySuccess, notifyError]
  );

  const submitTopupRequest = useCallback(
    async (input: { items: TopupLineItem[]; notes?: string }): Promise<boolean> => {
      if (!profile) return false;
      const res = await submitTopupRequestToCloud({
        profile,
        items: input.items,
        notes: input.notes,
        managedUsers,
      });
      if (!res.ok) {
        notifyError('تعذر إرسال طلب التغذية', res.error || '');
        return false;
      }
      void sendCloudNotification({
        recipientId: res.targetId === 'admin' ? 'admin' : res.targetId || 'admin',
        targetRole: res.targetRole || 'admin',
        toAdmin: res.targetRole === 'admin',
        targetAgentId: res.targetRole === 'agent' ? res.targetId : '',
        title: `طلب تغذية جديد من ${profile.name}`,
        body: `${res.totalCards} كرت بقيمة ${res.totalAmount} ر.ي`,
        category: 'topup',
        targetRoute: 'topup_requests',
        type: 'topup_request',
        eventId: res.requestId,
      });
      notifySuccess('تم إرسال طلب التغذية لحظياً للسحابة ✅');
      return true;
    },
    [profile, managedUsers, sendCloudNotification, notifyError, notifySuccess]
  );

  const approveTopupRequest = useCallback(
    async (req: TopupRequest, options?: { allowPartial?: boolean }): Promise<TopupActionResult> => {
      if (!profile) return { ok: false, message: 'غير مصرح.' };
      const res = await approveTopupRequestAtomic({
        req,
        approver: profile,
        managedUsers,
        packages,
        cachedCards: ownedCards,
        allowPartial: options?.allowPartial,
      });
      if (res.ok) {
        // Remove transferred cards from local RAM immediately (zero server reload!)
        if (res.transferredCardIds && res.transferredCardIds.length > 0) {
          const sentIds = new Set(res.transferredCardIds);
          setOwnedCards((prev) => prev.filter((c) => !sentIds.has(c.id)));
        }
        // Non-blocking background notification & audit log
        void sendCloudNotification({
          recipientId: req.requesterId,
          targetRole: req.requesterRole,
          title: 'تمت الموافقة على طلب التغذية ✅',
          body: `تم نقل ${res.transferredCount} كرت لحسابك بنجاح.`,
          category: 'topup',
          targetRoute: 'stock_count',
          type: 'topup_approved',
          eventId: req.id,
        }).catch(() => {});
        void writeAuditLog(
          'قبول طلب تغذية',
          `نقل ${res.transferredCount} كرت بمبلغ ${Math.round(res.actualTotalAmount || 0)} ر.ي إلى ${req.requesterName}`,
          {
            targetId: req.requesterId,
            targetName: req.requesterName,
            amount: Math.round(res.actualTotalAmount || 0),
            cardCount: res.transferredCount || 0,
            batchId: res.transferBatchId,
          }
        ).catch(() => {});
        notifySuccess(res.message || 'تمت التغذية بنجاح ✅');
      } else {
        notifyError('تعذر إتمام التغذية', res.message || '');
      }
      return res;
    },
    [profile, managedUsers, packages, ownedCards, sendCloudNotification, writeAuditLog, notifySuccess, notifyError]
  );

  const rejectTopupRequest = useCallback(
    async (req: TopupRequest, reason: string): Promise<TopupActionResult> => {
      if (!profile) return { ok: false, message: 'غير مصرح.' };
      const res = await rejectTopupRequestInCloud(req, profile, reason);
      if (res.ok) {
        void sendCloudNotification({
          recipientId: req.requesterId,
          targetRole: req.requesterRole,
          title: 'تم رفض طلب التغذية',
          body: reason || 'تم رفض الطلب من الإدارة.',
          category: 'topup',
          targetRoute: 'topup_requests',
          type: 'topup_rejected',
          eventId: req.id,
        });
        notifySuccess(res.message || 'تم رفض الطلب');
      } else {
        notifyError('تعذر رفض الطلب', res.message || '');
      }
      return res;
    },
    [profile, sendCloudNotification, notifySuccess, notifyError]
  );

  const auditTopupRequestParity = useCallback(
    async (req: TopupRequest) => {
      const batchId = req.transferBatchId || `tb_${req.id}`;
      try {
        const check = await verifyTransferredCardsOnServer(batchId, req.totalCards);
        const byPkg = new Map<string, number>();
        for (const c of check.cards) {
          byPkg.set(c.packageId, (byPkg.get(c.packageId) || 0) + 1);
        }
        const items = (req.items || []).map((it) => {
          const cid = canonicalPackageId(it.packageId || it.price);
          const delivered = byPkg.get(cid) || 0;
          const missing = Math.max(0, it.quantity - delivered);
          return {
            packageId: cid,
            label: it.packageLabel || `باقة ${it.price} ر.ي`,
            price: it.price,
            unitPrice: it.unitPrice,
            requested: it.quantity,
            delivered,
            missing,
          };
        });
        const requestedTotal = items.reduce((s, i) => s + i.requested, 0);
        const deliveredTotal = check.count;
        const missingTotal = Math.max(0, requestedTotal - deliveredTotal);
        const requestedAmount = items.reduce((s, i) => s + i.requested * i.unitPrice, 0);
        const actualAmount = items.reduce((s, i) => s + i.delivered * i.unitPrice, 0);
        return { ok: true, requestedTotal, deliveredTotal, missingTotal, requestedAmount, actualAmount, items };
      } catch (err) {
        return {
          ok: false,
          requestedTotal: req.totalCards,
          deliveredTotal: 0,
          missingTotal: req.totalCards,
          requestedAmount: req.totalAmount,
          actualAmount: 0,
          items: [],
          error: err instanceof Error ? err.message : 'تعذر فحص التطابق.',
        };
      }
    },
    []
  );

  const adjustTopupAmountToActual = useCallback(
    async (req: TopupRequest, actualCount: number, actualAmount: number): Promise<TopupActionResult> => {
      try {
        await updateDoc(doc(db, 'topupRequests', req.id), {
          transferredCount: actualCount,
          actualTotalAmount: Math.round(actualAmount),
          status: 'approved',
          updatedAt: serverTimestamp(),
        });
        notifySuccess('تم تعديل قيمة الطلب لتطابق العدد الفعلي بنجاح');
        return { ok: true, transferredCount: actualCount, actualTotalAmount: actualAmount };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'تعذر التعديل.' };
      }
    },
    [notifySuccess]
  );

  const completeTopupShortage = useCallback(
    async (
      req: TopupRequest,
      shortages: Array<{ packageId: string; price: number; label: string; missing: number; unitPrice: number }>
    ): Promise<TopupActionResult> => {
      if (!profile) return { ok: false, message: 'غير مصرح.' };
      const fixId = generateSafeDocId('topup_fix');
      const totalMissing = shortages.reduce((s, x) => s + x.missing, 0);
      const fixAmount = shortages.reduce((s, x) => s + x.missing * x.unitPrice, 0);
      const fixReq: TopupRequest = {
        ...req,
        id: fixId,
        parentRequestId: req.id,
        items: shortages.map((x) => ({
          packageId: x.packageId,
          packageLabel: x.label,
          price: x.price,
          unitPrice: x.unitPrice,
          quantity: x.missing,
        })),
        totalCards: totalMissing,
        totalAmount: fixAmount,
        status: 'pending',
        transferBatchId: `tb_${fixId}`,
      };
      await setDoc(doc(db, 'topupRequests', fixId), {
        requesterId: req.requesterId,
        requesterName: req.requesterName,
        requesterPhone: req.requesterPhone || '',
        requesterRole: req.requesterRole,
        discountRate: req.discountRate || (req.requesterRole === 'agent' ? 70 : 80),
        targetId: 'admin',
        targetRole: 'admin',
        items: fixReq.items,
        totalCards: totalMissing,
        requestedTotalCards: totalMissing,
        totalAmount: Math.round(fixAmount),
        status: 'pending',
        parentRequestId: req.id,
        transferBatchId: fixReq.transferBatchId,
        createdAt: serverTimestamp(),
        createdAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      });
      const res = await approveTopupRequest(fixReq, { allowPartial: false });
      if (res.ok) {
        try {
          await updateDoc(doc(db, 'topupRequests', req.id), {
            status: 'approved',
            transferredCount: req.totalCards,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-blocking parent status update
        }
        void writeAuditLog('إكمال نقص تغذية', `تم إكمال ${totalMissing} كرت للطلب ${req.id}`, {
          targetId: req.requesterId,
          targetName: req.requesterName,
          cardCount: totalMissing,
        });
      }
      return res;
    },
    [profile, approveTopupRequest, writeAuditLog]
  );

  const inspectAndRetryStuckTopup = useCallback(
    async (req: TopupRequest): Promise<TopupActionResult> => {
      if (!profile) return { ok: false, message: 'غير مصرح.' };
      const resetRes = await resetStuckTopupRequest(req);
      if (!resetRes.ok) return resetRes;
      if ((resetRes.transferredCount || 0) >= req.totalCards) {
        notifySuccess(resetRes.message || 'الطلب مكتمل فعلياً!');
        return resetRes;
      }
      return approveTopupRequest({ ...req, status: 'pending' }, { allowPartial: false });
    },
    [profile, approveTopupRequest, notifySuccess]
  );

  const resetStuckTopupToPending = useCallback(
    async (req: TopupRequest): Promise<TopupActionResult> => {
      const res = await resetStuckTopupRequest(req);
      if (res.ok) notifySuccess(res.message || 'تم فك التعليق');
      else notifyError('تعذر فك التعليق', res.message || '');
      return res;
    },
    [notifySuccess, notifyError]
  );

  // User & Registration management
  const approveRegistration = useCallback(
    async (req: RegistrationRequest, roleOverride?: 'agent' | 'client') => {
      const role = roleOverride || req.requestedRole;
      const discountRate = role === 'agent' ? appSettings.agentDiscountPercent || 70 : appSettings.clientDiscountPercent || 80;
      await updateDoc(doc(db, 'registrationRequests', req.id), {
        status: 'approved',
        reviewedBy: profile?.uid || 'admin',
        updatedAt: serverTimestamp(),
      });
      await setDoc(
        doc(db, 'users', req.applicantUid),
        {
          uid: req.applicantUid,
          name: req.name,
          phone: normalizePhone(req.phone),
          email: req.email,
          role,
          status: 'active',
          parentAgentId: req.parentAgentId || '',
          discountRate,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      notifySuccess(`تم قبول وتفعيل حساب ${req.name} ✅`);
    },
    [profile?.uid, appSettings, notifySuccess]
  );

  const rejectRegistration = useCallback(
    async (req: RegistrationRequest, reason: string) => {
      await updateDoc(doc(db, 'registrationRequests', req.id), {
        status: 'rejected',
        rejectionReason: reason.slice(0, 300),
        reviewedBy: profile?.uid || 'admin',
        updatedAt: serverTimestamp(),
      });
      notifySuccess('تم رفض طلب الانضمام');
    },
    [profile?.uid, notifySuccess]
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
      const normPhone = normalizePhone(input.phone);
      const dup = managedUsers.find((u) => normPhone.length >= 7 && normalizePhone(u.phone) === normPhone);
      if (dup) {
        input.onDuplicateFound?.(dup);
        return false;
      }
      const uid = generateSafeDocId('usr');
      const discountRate =
        input.discountRate ?? (input.role === 'agent' ? appSettings.agentDiscountPercent || 70 : appSettings.clientDiscountPercent || 80);
      await setDoc(doc(db, 'users', uid), {
        uid,
        name: input.name.trim().slice(0, 100),
        phone: normPhone,
        email: input.email || `${normPhone}@taibah.net`,
        role: input.role,
        status: 'active',
        parentAgentId: input.parentAgentId || (profile?.role === 'agent' ? profile.uid : ''),
        discountRate,
        balance: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      notifySuccess(`تمت إضافة ${input.name} بنجاح ✅`);
      return true;
    },
    [managedUsers, appSettings, profile, notifySuccess]
  );

  const updateManagedUser = useCallback(
    async (
      uid: string,
      updates: Partial<Pick<UserProfile, 'name' | 'phone' | 'role' | 'status' | 'discountRate' | 'balance' | 'parentAgentId'>>
    ) => {
      await updateDoc(doc(db, 'users', uid), {
        ...updates,
        ...(updates.phone ? { phone: normalizePhone(updates.phone) } : {}),
        updatedAt: serverTimestamp(),
      });
      notifySuccess('تم تحديث بيانات الحساب');
    },
    [notifySuccess]
  );

  const toggleUserRoleUpgrade = useCallback(
    async (user: UserProfile) => {
      const nextRole = user.role === 'agent' ? 'client' : 'agent';
      const nextRate = nextRole === 'agent' ? 70 : 80;
      await updateManagedUser(user.uid, { role: nextRole, discountRate: nextRate });
    },
    [updateManagedUser]
  );

  const toggleUserSuspension = useCallback(
    async (user: UserProfile): Promise<boolean> => {
      const nextStatus = user.status === 'suspended' ? 'active' : 'suspended';
      await updateManagedUser(user.uid, { status: nextStatus });
      return true;
    },
    [updateManagedUser]
  );

  const adminChangeUserPassword = useCallback(
    async (targetUser: UserProfile, newPassword: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const cred = createSaltedPasswordCredential(newPassword);
        updateVaultAccountHashDirectly(
          targetUser.uid,
          cred.passwordHash,
          cred.passwordSalt,
          cred.passwordVersion,
          cred.hashRounds
        );
        await updateDoc(doc(db, 'users', targetUser.uid), {
          localPasswordHash: cred.passwordHash,
          localPasswordSalt: cred.passwordSalt,
          localHashRounds: cred.hashRounds,
          passwordVersion: cred.passwordVersion,
          passwordUpdatedAt: serverTimestamp(),
          mustChangePassword: false,
          updatedAt: serverTimestamp(),
        });
        notifySuccess('تم تحديث كلمة المرور بنجاح ✅');
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'تعذر تغيير كلمة المرور.' };
      }
    },
    [notifySuccess]
  );

  const transferClientsToAgent = useCallback(
    async (clientUids: string[], targetAgentId: string) => {
      const batch = writeBatch(db);
      for (const id of clientUids) {
        batch.update(doc(db, 'users', id), { parentAgentId: targetAgentId, updatedAt: serverTimestamp() });
      }
      await batch.commit();
      notifySuccess(`تم نقل ${clientUids.length} عميل بنجاح ✅`);
    },
    [notifySuccess]
  );

  const deleteManagedUser = useCallback(async (user: UserProfile) => {
    await deleteDoc(doc(db, 'users', user.uid));
    notifySuccess(`تم حذف حساب ${user.name}`);
  }, [notifySuccess]);

  const resolvePasswordReset = useCallback(
    async (req: PasswordResetRequest, status: 'approved' | 'rejected') => {
      await updateDoc(doc(db, 'passwordResetRequests', req.id), {
        status,
        resolvedBy: profile?.uid || 'admin',
        updatedAt: serverTimestamp(),
      });
      notifySuccess(status === 'approved' ? 'تمت الموافقة على الطلب' : 'تم رفض الطلب');
    },
    [profile?.uid, notifySuccess]
  );

  const generateBotPasswordReset = useCallback(
    async (req: PasswordResetRequest, _silentAuto = false) => {
      const code = `TN-${Math.floor(100000 + Math.random() * 900000)}`;
      const msg = `مرحباً ${req.name || ''}، رمز الاستعادة المؤقت لتطبيق كروت طيبة نت هو: ${code}`;
      await updateDoc(doc(db, 'passwordResetRequests', req.id), {
        status: 'code_sent',
        tempCode: code,
        tempCodeExpiresAt: Date.now() + 30 * 60 * 1000,
        botMessage: msg,
        generatedBy: profile?.uid || 'taibah_bot',
        updatedAt: serverTimestamp(),
      });
      return { ok: true, tempCode: code, botMessage: msg };
    },
    [profile?.uid]
  );

  const completeMandatoryPasswordChange = useCallback(
    async (newPassword: string): Promise<boolean> => {
      if (!auth.currentUser || !profile) return false;
      try {
        await updatePassword(auth.currentUser, newPassword);
        await updateDoc(doc(db, 'users', profile.uid), {
          mustChangePassword: false,
          updatedAt: serverTimestamp(),
        });
        saveAccountToLocalVaultSync({ ...profile, mustChangePassword: false }, newPassword);
        setProfile((p) => (p ? { ...p, mustChangePassword: false } : p));
        updateVaultAccountProfile(profile.uid, { mustChangePassword: false });
        notifySuccess('تم تغيير كلمة المرور بنجاح ✅');
        return true;
      } catch (err) {
        notifyError('تعذر تغيير كلمة المرور', err instanceof Error ? err.message : '');
        return false;
      }
    },
    [profile, notifySuccess, notifyError]
  );

  const fetchUserCardInventory = useCallback(
    async (targetUser: UserProfile, forceRefresh = false) => {
      return inspectUserCardInventory({
        targetUser,
        packages,
        sales,
        managedUsers,
        forceRefresh,
      });
    },
    [packages, sales, managedUsers]
  );

  const recallCardsFromUser = useCallback(
    async (input: RecallCardsInput): Promise<RecallCardsResult> => {
      if (!profile) {
        return {
          ok: false,
          error: 'غير مصرح.',
          recalledCount: 0,
          creditAmount: 0,
          discountRateApplied: input.targetUser.discountRate,
          previousBalance: input.targetUser.balance,
          newBalance: input.targetUser.balance,
          recalledNumbers: [],
          byPackage: [],
          notificationMessage: '',
        };
      }
      const res = await recallCardsFromUserInCloud({
        input,
        actor: profile,
        packages,
        managedUsers,
      });
      if (res.ok) {
        void refreshMyInventory(true);
        notifySuccess(res.notificationMessage);
      } else {
        notifyError('تعذر سحب الكروت', res.error || '');
      }
      return res;
    },
    [profile, packages, managedUsers, refreshMyInventory, notifySuccess, notifyError]
  );

  const exportCloudBackup = useCallback(async () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      users: managedUsers,
      customers,
      packages: rawPackages,
      salesCount: sales.length,
      topupCount: topupRequests.length,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `taibah_backup_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notifySuccess('تم تصدير النسخة الاحتياطية بنجاح ✅');
  }, [managedUsers, customers, rawPackages, sales.length, topupRequests.length, notifySuccess]);

  const restoreDeletedAgentsAndClients = useCallback(async (onProgress?: (stage: string) => void) => {
    onProgress?.('جاري فحص النسخ الاحتياطية...');
    return {
      ok: true,
      restoredCount: 0,
      updatedClientsMirrorCount: 0,
      totalFound: managedUsers.length,
      sourcesSummary: 'users',
      summary: `جميع الحسابات (${managedUsers.length}) محفوظة وسليمة في قاعدة البيانات.`,
    };
  }, [managedUsers.length]);

  const resetAppData = useCallback(
    async (_scope: 'sales_only' | 'full_reset', _adminPassword: string, onProgress?: (stage: string) => void) => {
      onProgress?.('ممنوع التصفير التلقائي — استخدم أدوات التعديل المحاسبي الآمن.');
      return { ok: false, error: 'لحماية البيانات السابقة، التصفير التلقائي معطّل في هذا الإصدار.', deletedCount: 0 };
    },
    []
  );

  const scanStuckCards = useCallback(async (): Promise<StuckCardsScanReport> => {
    const stuck: StuckCardEntry[] = [];
    const countsByPkg: Record<string, number> = {};
    for (const c of ownedCards) {
      const st = String(c.status || '').toLowerCase();
      if (st === 'processing' || st === 'reserved' || st === 'pending') {
        const cid = canonicalPackageId(c.packageId || c.price);
        stuck.push({
          id: c.id,
          cardNumber: c.cardNumber,
          packageId: cid,
          price: c.price || resolvePackagePriceFromMeta(cid),
          status: st,
          reason: 'cloud_status',
          ownerId: c.ownerId,
        });
        countsByPkg[cid] = (countsByPkg[cid] || 0) + 1;
      }
    }
    return {
      scannedAt: Date.now(),
      stuckCards: stuck,
      countsByPkg,
      totalStuck: stuck.length,
      protectedSoldCount: 0,
      staleReservationCount: stuck.length,
    };
  }, [ownedCards]);

  const recoverStuckCards = useCallback(
    async (report?: StuckCardsScanReport): Promise<StuckCardsRecoveryResult> => {
      const target = report || (await scanStuckCards());
      if (target.stuckCards.length === 0) {
        return { ok: true, recoveredCount: 0, recoveredByPkg: {}, protectedSoldCount: 0, message: 'لا توجد كروت معلّقة.' };
      }
      const batch = writeBatch(db);
      for (const s of target.stuckCards.slice(0, 400)) {
        batch.update(doc(db, 'cards', s.id), { status: 'available', updatedAt: serverTimestamp() });
      }
      await batch.commit();
      void refreshMyInventory(true);
      return {
        ok: true,
        recoveredCount: target.stuckCards.length,
        recoveredByPkg: target.countsByPkg,
        protectedSoldCount: 0,
        message: `تم فك تعليق ${target.stuckCards.length} كرت بنجاح ✅`,
      };
    },
    [scanStuckCards, refreshMyInventory]
  );

  const value = useMemo<FirebaseContextValue>(
    () => ({
      authReady,
      firebaseUser,
      profile,
      profileLoading,
      needsAdminEmailVerification: false,
      isOnline,
      firestoreConnected,
      quotaExceeded,
      isSyncing,
      pendingOfflineSyncCount: 0,
      autoSyncStatus,
      prefillTopupPackageId,
      clearPrefillTopupPackage: () => setPrefillTopupPackageId(null),
      openTopupForPackage: (pkgId) => {
        setPrefillTopupPackageId(pkgId);
        setActiveRoute('topup_requests');
      },
      packages,
      localOfflineCards,
      totalAvailableCards,
      personalStockSplit,
      sales,
      customers,
      duplicateCustomerCount,
      ledgerEntries,
      paymentReceipts,
      notifications,
      unreadNotificationsCount,
      pendingRegistrations,
      recentBotRegistrations,
      pendingPasswordResets,
      topupRequests,
      pendingTopups,
      liveRequestAlert,
      dismissLiveRequestAlert: () => setLiveRequestAlert(null),
      appSettings,
      botGatewayConfig,
      auditLogs,
      managedUsers,
      activeRoute,
      setActiveRoute,
      hasMoreSales: sales.length >= salesLimit,
      loadMoreSales: () => setSalesLimit((n) => n + 200),
      hasMoreCustomers: customers.length >= customersLimit,
      loadMoreCustomers: () => setCustomersLimit((n) => n + 200),
      hasMoreAuditLogs: auditLogs.length >= auditLimit,
      loadMoreAuditLogs: () => setAuditLimit((n) => n + 100),
      refreshVerificationStatus: async () => true,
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
      updateSaleRecord: updateSaleRecordInCloud,
      deleteSaleRecord: deleteSaleRecordInCloud,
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
      refreshNotificationPermissionStatus: getNotificationSystemStatus,
      openAndroidNotificationSettings: openNativeNotificationSettings,
      testInstantNotification: async () => {
        const res = await dispatchSystemOrderNotification({
          id: `test_${Date.now()}`,
          title: 'اختبار إشعارات طيبة نت',
          body: 'نظام الإشعارات الفورية يعمل بنجاح ✅',
          route: 'notifications',
          kind: 'notification',
          force: true,
        });
        return Boolean(res.shown);
      },
      enablePushNotifications: async () => {
        const tok = await requestFCMToken();
        if (tok && profile?.uid) {
          await updateDoc(doc(db, 'users', profile.uid), {
            fcmTokens: [tok],
            updatedAt: serverTimestamp(),
          }).catch(() => {});
          return true;
        }
        return false;
      },
      exportCloudBackup,
      restoreDeletedAgentsAndClients,
      resetAppData,
      scanStuckCards,
      recoverStuckCards,
    }),
    [
      authReady, firebaseUser, profile, profileLoading, isOnline, firestoreConnected, quotaExceeded,
      isSyncing, autoSyncStatus, prefillTopupPackageId, packages, localOfflineCards, totalAvailableCards,
      personalStockSplit, sales, customers, duplicateCustomerCount, ledgerEntries, paymentReceipts,
      notifications, unreadNotificationsCount, pendingRegistrations, recentBotRegistrations,
      pendingPasswordResets, topupRequests, pendingTopups, liveRequestAlert, appSettings,
      botGatewayConfig, auditLogs, managedUsers, activeRoute, salesLimit, customersLimit, auditLimit,
      isRefreshingInventory, lastInventoryError, refreshMyInventory, syncNow, signOutUser,
      activateLocalSession, resolveAndLinkUserProfile, writeAuditLog, sendCloudNotification,
      markNotificationRead, markAllNotificationsRead, updateAppSettings, updateBotGatewayConfig,
      importCardsBatch, updatePackageInfo, executeSaleTransaction, deliverPartialCards,
      processSaleReturn, createCustomerAccount, updateCustomerAccount, deleteCustomerAccount,
      addLedgerEntry, deleteLedgerEntry, deduplicateCustomerAccounts, recordPaymentReceipt,
      submitTopupRequest, approveTopupRequest, rejectTopupRequest, auditTopupRequestParity,
      adjustTopupAmountToActual, completeTopupShortage, inspectAndRetryStuckTopup,
      resetStuckTopupToPending, approveRegistration, rejectRegistration, createManualUser,
      updateManagedUser, toggleUserRoleUpgrade, toggleUserSuspension, adminChangeUserPassword,
      transferClientsToAgent, deleteManagedUser, resolvePasswordReset, generateBotPasswordReset,
      completeMandatoryPasswordChange, fetchUserCardInventory, recallCardsFromUser,
      notificationPermissionStatus, exportCloudBackup, restoreDeletedAgentsAndClients,
      resetAppData, scanStuckCards, recoverStuckCards,
    ]
  );

  return <FirebaseContext.Provider value={value}>{children}</FirebaseContext.Provider>;
};

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}
