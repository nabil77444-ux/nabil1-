import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  CloudOff,
  Inbox,
  Loader2,
  MessageCircle,
  Minus,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { normalizeDigits } from '../lib/firebase';
import { openWhatsAppShare } from '../lib/exportUtils';
import { WholesaleInvoiceModal } from './WholesaleInvoiceModal';
const isOfflineQueuedTopupId = (reqId: string): boolean => String(reqId || '').startsWith('offline_');
import {
  EXCLUSIVE_PACKAGES,
  formatCount,
  formatDateTimeAr,
  formatYER,
  getPackageThemeStyle,
  getRoleArabicLabel,
  isPendingTopupStatus,
  SUPER_ADMIN_CONFIG,
  TAIBAH_ASSETS,
  type PackageDoc,
  type SaleDoc,
  type TopupLineItem,
  type TopupRequest,
  type TopupShortageItem,
} from '../types/taibah';

interface TopupRequestsScreenProps {
  hideNumbers: boolean;
}

interface GroupedRequester {
  requesterId: string;
  requesterName: string;
  requesterPhone: string;
  requesterRole: 'agent' | 'client';
  discountRate: number;
  targetName: string;
  parentAgentLabel?: string;
  requests: TopupRequest[];
  pendingCount: number;
  offlinePendingCount: number;
  totalCards: number;
  totalAmount: number;
}

function getParentAgentIdOf(user?: {
  parentAgentId?: string;
  agentId?: string;
  parentId?: string;
  createdBy?: string;
} | null): string {
  if (!user) return '';
  for (const cand of [user.parentAgentId, user.agentId, user.parentId, user.createdBy]) {
    if (typeof cand === 'string') {
      const t = cand.trim();
      if (t && t !== 'super_admin') return t;
    }
  }
  return '';
}

function getTopupUpdatedAtMs(req: TopupRequest): number {
  const upd = req.updatedAt;
  if (upd && typeof upd.toMillis === 'function') return upd.toMillis();
  const cr = req.createdAt;
  if (cr && typeof cr.toMillis === 'function') return cr.toMillis();
  if (typeof req.createdAtMs === 'number' && req.createdAtMs > 0) return req.createdAtMs;
  return 0;
}

function isStuckProcessingTopup(req: TopupRequest): boolean {
  const st = String(req.status || '').trim().toLowerCase();
  if (st !== 'processing' && st !== 'transferring') return false;
  const tsMs = getTopupUpdatedAtMs(req);
  if (tsMs <= 0) return true;
  return Date.now() - tsMs > 120_000;
}

export const TopupRequestsScreen: React.FC<TopupRequestsScreenProps> = ({ hideNumbers }) => {
  const {
    profile,
    packages,
    topupRequests,
    managedUsers,
    personalStockSplit,
    appSettings,
    isOnline,
    prefillTopupPackageId,
    clearPrefillTopupPackage,
    submitTopupRequest,
    approveTopupRequest,
    rejectTopupRequest,
    auditTopupRequestParity,
    adjustTopupAmountToActual,
    completeTopupShortage,
    inspectAndRetryStuckTopup,
    resetStuckTopupToPending,
  } = useFirebase();

  const displayPackages = packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[]);
  const isAdmin = profile?.role === 'super_admin';
  const isAgent = profile?.role === 'agent';
  const isClient = profile?.role === 'client';
  const canSubmitRequest = !isAdmin;

  // Agent 2-tab switcher: 'incoming' (طلبات عملائي) | 'outgoing' (طلباتي للإدارة)
  const [agentTab, setAgentTab] = useState<'incoming' | 'outgoing'>('incoming');
  // Super Admin filter bar: 'all' (الكل) | 'agents' (طلبات الوكلاء) | 'clients' (طلبات العملاء)
  const [adminFilter, setAdminFilter] = useState<'all' | 'agents' | 'clients'>('all');

  // Resolve client's parent agent ID & display name gracefully without reading agent PII docs
  const clientParentAgentId = useMemo(
    () => (isClient ? getParentAgentIdOf(profile) : ''),
    [isClient, profile]
  );

  const resolvedTargetLabel = useMemo(() => {
    if (isClient && clientParentAgentId) {
      const fromProfile = profile?.parentAgentName?.trim();
      if (fromProfile) return fromProfile;
      const fromUsers = managedUsers.find((u) => u.uid === clientParentAgentId)?.name;
      if (fromUsers) return fromUsers;
      const fromPrevTopup = topupRequests.find(
        (r) =>
          (r.targetAgentId === clientParentAgentId || r.targetId === clientParentAgentId) &&
          r.targetName &&
          r.targetName !== 'الوكيل المباشر'
      )?.targetName;
      if (fromPrevTopup) return fromPrevTopup;
      return 'وكيلك المباشر';
    }
    return SUPER_ADMIN_CONFIG.name;
  }, [isClient, clientParentAgentId, profile?.parentAgentName, managedUsers, topupRequests]);

  // Sub-clients belonging to this agent (for legacy backward compatibility)
  const mySubClientIds = useMemo(() => {
    if (!isAgent || !profile?.uid) return new Set<string>();
    return new Set(
      managedUsers
        .filter((u) => getParentAgentIdOf(u) === profile.uid)
        .map((u) => u.uid)
    );
  }, [isAgent, profile?.uid, managedUsers]);

  // Agent Incoming Requests (strictly from clients belonging to this agent, supporting phone routing)
  const agentIncomingRequests = useMemo(() => {
    if (!isAgent || !profile?.uid) return [];
    const uid = profile.uid;
    const myPhone = String(profile.phone || '').replace(/[^\d]/g, '').replace(/^00967|^967/, '');
    return topupRequests
      .filter((req) => {
        if (req.requesterId === uid) return false;
        const reqTargetPhone = String(req.targetPhone || '').replace(/[^\d]/g, '').replace(/^00967|^967/, '');
        return (
          req.targetAgentId === uid ||
          req.targetId === uid ||
          (myPhone.length >= 7 && reqTargetPhone === myPhone) ||
          mySubClientIds.has(req.requesterId)
        );
      })
      .sort((a, b) => {
        // Pending requests strictly pinned at the top, then newest-first
        const aPending = isPendingTopupStatus(a.status) ? 1 : 0;
        const bPending = isPendingTopupStatus(b.status) ? 1 : 0;
        if (aPending !== bPending) return bPending - aPending;
        return (
          (b.createdAtMs ?? b.createdAt?.toMillis?.() ?? 0) -
          (a.createdAtMs ?? a.createdAt?.toMillis?.() ?? 0)
        );
      });
  }, [isAgent, profile?.uid, profile?.phone, topupRequests, mySubClientIds]);

  const agentIncomingPendingCount = useMemo(
    () => agentIncomingRequests.filter((r) => isPendingTopupStatus(r.status)).length,
    [agentIncomingRequests]
  );

  // Agent Outgoing Requests (strictly agent's own requests sent to Super Admin)
  const agentOutgoingRequests = useMemo(() => {
    if (!isAgent || !profile?.uid) return [];
    return topupRequests
      .filter((req) => req.requesterId === profile.uid)
      .sort(
        (a, b) =>
          (b.createdAtMs ?? b.createdAt?.toMillis?.() ?? 0) -
          (a.createdAtMs ?? a.createdAt?.toMillis?.() ?? 0)
      );
  }, [isAgent, profile?.uid, topupRequests]);

  // Client Own Requests
  const clientOwnRequests = useMemo(() => {
    if (!isClient || !profile?.uid) return [];
    return topupRequests
      .filter((req) => req.requesterId === profile.uid)
      .sort(
        (a, b) =>
          (b.createdAtMs ?? b.createdAt?.toMillis?.() ?? 0) -
          (a.createdAtMs ?? a.createdAt?.toMillis?.() ?? 0)
      );
  }, [isClient, profile?.uid, topupRequests]);

  // Super Admin Requests: ALL requests (Agents + Direct Clients + Agent-linked Clients) with instant filter bar
  const allAdminVisibleRequests = useMemo(() => {
    if (!isAdmin) return [];
    return [...topupRequests].sort((a, b) => {
      const aPending = isPendingTopupStatus(a.status) ? 1 : 0;
      const bPending = isPendingTopupStatus(b.status) ? 1 : 0;
      if (aPending !== bPending) return bPending - aPending;
      return (
        (b.createdAtMs ?? b.createdAt?.toMillis?.() ?? 0) -
        (a.createdAtMs ?? a.createdAt?.toMillis?.() ?? 0)
      );
    });
  }, [isAdmin, topupRequests]);

  const adminFilterCounts = useMemo(() => {
    const allCount = allAdminVisibleRequests.length;
    const agentsCount = allAdminVisibleRequests.filter((r) => r.requesterRole === 'agent').length;
    const clientsCount = allAdminVisibleRequests.filter((r) => r.requesterRole === 'client').length;
    return { allCount, agentsCount, clientsCount };
  }, [allAdminVisibleRequests]);

  const adminFilteredRequests = useMemo(() => {
    if (adminFilter === 'agents') {
      return allAdminVisibleRequests.filter((r) => r.requesterRole === 'agent');
    }
    if (adminFilter === 'clients') {
      return allAdminVisibleRequests.filter((r) => r.requesterRole === 'client');
    }
    return allAdminVisibleRequests;
  }, [allAdminVisibleRequests, adminFilter]);

  // Group requests by Requester for Super Admin view
  const groupedAdminCards = useMemo<GroupedRequester[]>(() => {
    if (!isAdmin) return [];
    const map = new Map<string, GroupedRequester>();
    for (const req of adminFilteredRequests) {
      const isOff = isOfflineQueuedTopupId(req.id);
      const requesterDoc = managedUsers.find((u) => u.uid === req.requesterId);
      const linkedAgentUid =
        req.targetAgentId && req.targetAgentId !== 'super_admin'
          ? req.targetAgentId
          : req.targetRole === 'agent' && req.targetId && req.targetId !== 'super_admin'
            ? req.targetId
            : getParentAgentIdOf(requesterDoc);
      const linkedAgentDoc = linkedAgentUid
        ? managedUsers.find((u) => u.uid === linkedAgentUid)
        : undefined;
      const parentAgentLabel =
        req.requesterRole === 'client' && linkedAgentUid
          ? linkedAgentDoc?.name ||
            (req.targetName && req.targetName !== SUPER_ADMIN_CONFIG.name ? req.targetName : 'وكيل معتمد')
          : '';

      const existing = map.get(req.requesterId);
      const isReqPending = isPendingTopupStatus(req.status);
      if (existing) {
        existing.requests.push(req);
        if (isReqPending) existing.pendingCount += 1;
        if (isOff) existing.offlinePendingCount += 1;
        existing.totalCards += Number(req.totalCards) || 0;
        existing.totalAmount += Number(req.totalAmount) || 0;
        if (!existing.parentAgentLabel && parentAgentLabel) {
          existing.parentAgentLabel = parentAgentLabel;
        }
      } else {
        map.set(req.requesterId, {
          requesterId: req.requesterId,
          requesterName: req.requesterName,
          requesterPhone: req.requesterPhone || '',
          requesterRole: req.requesterRole,
          discountRate:
            req.discountRate ||
            (req.requesterRole === 'agent'
              ? appSettings.agentDiscountPercent
              : appSettings.clientDiscountPercent),
          targetName: parentAgentLabel || req.targetName || SUPER_ADMIN_CONFIG.name,
          parentAgentLabel,
          requests: [req],
          pendingCount: isReqPending ? 1 : 0,
          offlinePendingCount: isOff ? 1 : 0,
          totalCards: Number(req.totalCards) || 0,
          totalAmount: Number(req.totalAmount) || 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.pendingCount - a.pendingCount);
  }, [isAdmin, adminFilteredRequests, managedUsers, appSettings]);

  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const selectedGroup = useMemo(
    () => groupedAdminCards.find((g) => g.requesterId === selectedGroupId) || null,
    [groupedAdminCards, selectedGroupId]
  );

  // New topup request modal (for Agents & Clients)
  const [showNewModal, setShowNewModal] = useState(false);
  const [reqCart, setReqCart] = useState<Record<string, number>>({});
  const [reqNotes, setReqNotes] = useState('');
  const [submittingNew, setSubmittingNew] = useState(false);

  // Per-request execution lock (NEVER locks other cards or leaves buttons stuck)
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);
  const [processingAction, setProcessingAction] = useState<'approve' | 'reject' | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'error' | 'success';
    text: string;
  } | null>(null);

  // Last submitted request summary for optional WhatsApp copy button
  const [lastSubmittedSummary, setLastSubmittedSummary] = useState<{
    items: TopupLineItem[];
    totalCards: number;
    totalAmount: number;
    notes: string;
    targetLabel: string;
    wasOffline: boolean;
  } | null>(null);

  // Reject reason modal
  const [rejectTarget, setRejectTarget] = useState<TopupRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Partial-transfer confirmation modal (when real server stock < requested)
  const [partialConfirm, setPartialConfirm] = useState<{
    req: TopupRequest;
    shortages: TopupShortageItem[];
  } | null>(null);

  // Admin parity audit modal («تدقيق التطابق»)
  const [parityState, setParityState] = useState<{
    req: TopupRequest;
    loading: boolean;
    busy: boolean;
    report: Awaited<ReturnType<typeof auditTopupRequestParity>> | null;
  } | null>(null);

  // Unified post-approval wholesale invoice modal
  const [approvedInvoice, setApprovedInvoice] = useState<{
    sale: SaleDoc;
    title: string;
    balance: number | null;
  } | null>(null);

  const handleOpenParityAudit = async (req: TopupRequest) => {
    setParityState({ req, loading: true, busy: false, report: null });
    try {
      const report = await auditTopupRequestParity(req);
      setParityState({ req, loading: false, busy: false, report });
    } catch {
      setParityState({
        req,
        loading: false,
        busy: false,
        report: {
          ok: false,
          requestedTotal: req.requestedTotalCards || req.totalCards || 0,
          deliveredTotal: req.transferredCount || 0,
          missingTotal: Math.max(0, (req.requestedTotalCards || req.totalCards || 0) - (req.transferredCount || 0)),
          requestedAmount: req.totalAmount || 0,
          actualAmount: req.actualTotalAmount ?? req.totalAmount ?? 0,
          items: [],
          error: 'تعذر تدقيق الطلب حالياً، تحقق من الإنترنت.',
        },
      });
    }
  };

  // Safe per-request approve handler with guaranteed finally unlock + 22s UI fail-safe
  const handleApproveRequest = async (req: TopupRequest, allowPartial = false) => {
    if (processingRequestId === req.id) return;
    setActionFeedback(null);
    setProcessingRequestId(req.id);
    setProcessingAction('approve');
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        approveTopupRequest(req, allowPartial ? { allowPartial: true } : undefined),
        new Promise<{
          ok: false;
          message: string;
          needsPartialConfirm?: boolean;
          shortages?: TopupShortageItem[];
        }>((resolve) => {
          safetyTimer = setTimeout(() => {
            resolve({
              ok: false,
              message: 'استغرقت العملية وقتاً أطول من المعتاد (20 ثانية). تحقق من الإنترنت وأعد المحاولة.',
            });
          }, 22000);
        }),
      ]);
      if (result.ok) {
        setPartialConfirm(null);
        setActionFeedback({
          type: 'success',
          text: result.message || 'تم قبول التغذية ونقل الكروت بنجاح',
        });
        if ('invoiceSale' in result && result.invoiceSale) {
          const matchedUser = managedUsers.find((u) => u.uid === req.requesterId);
          const nextBal = matchedUser
            ? Math.round((matchedUser.balance || 0) + (result.invoiceSale.remainingAmount || 0))
            : null;
          setApprovedInvoice({
            sale: result.invoiceSale,
            title:
              result.invoiceSale.status === 'partial'
                ? 'فاتورة تنفيذ طلب تغذية (جزئي)'
                : 'فاتورة تنفيذ طلب تغذية',
            balance: nextBal,
          });
        }
      } else if (result.needsPartialConfirm && result.shortages && result.shortages.length > 0) {
        setPartialConfirm({ req, shortages: result.shortages });
      } else if (result.message) {
        setActionFeedback({ type: 'error', text: result.message });
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'حدث خطأ غير متوقع أثناء تنفيذ التغذية. حاول مرة أخرى.';
      setActionFeedback({ type: 'error', text: msg });
    } finally {
      if (safetyTimer) clearTimeout(safetyTimer);
      setProcessingRequestId((cur) => (cur === req.id ? null : cur));
      setProcessingAction((cur) => (cur === 'approve' ? null : cur));
    }
  };

  // Safe per-request reject handler with guaranteed finally unlock + 22s UI fail-safe
  const handleConfirmReject = async () => {
    if (!rejectTarget || processingRequestId === rejectTarget.id) return;
    const targetReq = rejectTarget;
    setActionFeedback(null);
    setProcessingRequestId(targetReq.id);
    setProcessingAction('reject');
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        rejectTopupRequest(targetReq, rejectReason),
        new Promise<{ ok: false; message: string }>((resolve) => {
          safetyTimer = setTimeout(() => {
            resolve({
              ok: false,
              message: 'انتهت مهلة الاتصال بالسحابة أثناء رفض الطلب. حاول مرة أخرى.',
            });
          }, 22000);
        }),
      ]);
      if (result.ok) {
        setRejectTarget(null);
        setRejectReason('');
        setActionFeedback({
          type: 'success',
          text: result.message || 'تم رفض طلب التغذية بنجاح',
        });
      } else if (result.message) {
        setActionFeedback({ type: 'error', text: result.message });
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر رفض الطلب. تحقق من الاتصال وأعد المحاولة.';
      setActionFeedback({ type: 'error', text: msg });
    } finally {
      if (safetyTimer) clearTimeout(safetyTimer);
      setProcessingRequestId((cur) => (cur === targetReq.id ? null : cur));
      setProcessingAction((cur) => (cur === 'reject' ? null : cur));
    }
  };

  // Auto-open composer pre-filled when navigating via low-stock "اطلب تغذية" shortcut
  useEffect(() => {
    if (!prefillTopupPackageId || !canSubmitRequest) return;
    if (isAgent) setAgentTab('outgoing');
    setReqCart((prev) => ({
      ...prev,
      [prefillTopupPackageId]: Math.max(prev[prefillTopupPackageId] || 0, 10),
    }));
    setShowNewModal(true);
    clearPrefillTopupPackage();
  }, [prefillTopupPackageId, canSubmitRequest, isAgent, clearPrefillTopupPackage]);

  const myRate =
    profile?.discountRate ||
    (profile?.role === 'agent'
      ? appSettings.agentDiscountPercent || 70
      : appSettings.clientDiscountPercent || 80);

  const composedItems = useMemo<TopupLineItem[]>(() => {
    return displayPackages
      .filter((p) => (reqCart[p.id] || 0) > 0)
      .map((p) => ({
        packageId: p.id,
        packageLabel: `باقة ${p.price} ر.ي (${p.dataLabel})`,
        price: p.price,
        unitPrice: Math.round((p.price * myRate) / 100),
        quantity: reqCart[p.id],
      }));
  }, [displayPackages, reqCart, myRate]);

  const composedTotals = useMemo(
    () => ({
      cards: composedItems.reduce((s, i) => s + i.quantity, 0),
      amount: composedItems.reduce((s, i) => s + i.unitPrice * i.quantity, 0),
    }),
    [composedItems]
  );

  const setPackageQty = (pkgId: string, nextQty: number) => {
    const clean = Math.max(0, Math.min(9999, Math.floor(nextQty || 0)));
    setReqCart((prev) => {
      const copy = { ...prev };
      if (clean === 0) delete copy[pkgId];
      else copy[pkgId] = clean;
      return copy;
    });
  };

  const handleSubmitNewTopup = async () => {
    if (composedItems.length === 0 || submittingNew) return;
    setSubmittingNew(true);
    const snapshotItems = [...composedItems];
    const snapshotCards = composedTotals.cards;
    const snapshotAmount = composedTotals.amount;
    const snapshotNotes = reqNotes.trim();
    const wasOffline = !isOnline;
    const targetLabel = resolvedTargetLabel;
    try {
      const ok = await submitTopupRequest({ items: snapshotItems, notes: snapshotNotes });
      if (ok) {
        setLastSubmittedSummary({
          items: snapshotItems,
          totalCards: snapshotCards,
          totalAmount: snapshotAmount,
          notes: snapshotNotes,
          targetLabel,
          wasOffline,
        });
        setReqCart({});
        setReqNotes('');
        setShowNewModal(false);
        if (isAgent) setAgentTab('outgoing');
      }
    } finally {
      setSubmittingNew(false);
    }
  };

  const buildWhatsAppTopupMessage = (summary: NonNullable<typeof lastSubmittedSummary>): string => {
    const lines = [
      '📶 *طلب تغذية كروت — شبكة طيبة نت (TAIBAH NET)*',
      `👤 مقدم الطلب: ${profile?.name || 'مستخدم طيبة نت'} (${getRoleArabicLabel(profile?.role || 'client')})`,
      profile?.phone ? `📞 الهاتف: ${profile.phone}` : '',
      `🎯 موجّه إلى: ${summary.targetLabel}`,
      '────────────────────',
      ...summary.items.map(
        (i) => `🔹 ${i.packageLabel}: ${i.quantity} كرت × ${i.unitPrice} = ${i.quantity * i.unitPrice} ر.ي`
      ),
      '────────────────────',
      `📦 إجمالي الكروت: ${summary.totalCards} كرت`,
      `💰 التكلفة الإجمالية: ${summary.totalAmount.toLocaleString('en-US')} ر.ي`,
      summary.notes ? `📝 ملاحظات: ${summary.notes}` : '',
    ].filter(Boolean);
    return lines.join('\n');
  };

  const renderStatusPill = (req: TopupRequest) => {
    const isOffQueued = isOfflineQueuedTopupId(req.id);
    if (isOffQueued) {
      return (
        <span className="text-[10.5px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200 border border-blue-400/60">
          <CloudOff className="w-3 h-3 shrink-0" />
          بانتظار الإرسال عند توفر الإنترنت
        </span>
      );
    }
    if (isPendingTopupStatus(req.status)) {
      return (
        <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
          <Clock className="w-3 h-3 shrink-0" /> قيد الانتظار
        </span>
      );
    }
    if (isStuckProcessingTopup(req)) {
      return (
        <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-200 border border-orange-400/70">
          <AlertTriangle className="w-3 h-3 shrink-0" /> متوقف أثناء النقل (معلّق)
        </span>
      );
    }
    const stLower = String(req.status || '').toLowerCase();
    if (stLower === 'processing' || stLower === 'transferring') {
      return (
        <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200">
          <Loader2 className="w-3 h-3 shrink-0 animate-spin" /> جاري نقل الكروت...
        </span>
      );
    }
    if (stLower === 'partial') {
      return (
        <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200 border border-amber-400/60">
          <AlertTriangle className="w-3 h-3 shrink-0" /> نقل جزئي ({req.transferredCount || 0}/{req.requestedTotalCards || req.totalCards})
        </span>
      );
    }
    if (stLower === 'approved' || stLower === 'completed') {
      const fulfilledByLabel =
        req.processedByRole === 'agent' && req.processedByName
          ? `تمت التغذية بواسطة الوكيل ${req.processedByName} ✅`
          : req.processedByRole === 'super_admin'
            ? 'تمت التغذية بواسطة الإدارة ✅'
            : 'تمت التغذية ✅';
      return (
        <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
          <CheckCircle2 className="w-3 h-3 shrink-0" /> {fulfilledByLabel}
        </span>
      );
    }
    return (
      <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-lg flex items-center gap-1 bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300">
        <XCircle className="w-3 h-3 shrink-0" /> مرفوض
      </span>
    );
  };

  const renderStuckRecoveryButtons = (req: TopupRequest) => {
    const busy = processingRequestId === req.id;
    return (
      <div className="space-y-1.5 pt-1">
        {req.failureReason && (
          <div className="text-[10.5px] font-bold text-orange-800 dark:text-orange-200 bg-orange-50 dark:bg-orange-950/40 border border-orange-300/70 rounded-lg px-2.5 py-1.5">
            سبب التوقف: {req.failureReason}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setActionFeedback(null);
              setProcessingRequestId(req.id);
              setProcessingAction('approve');
              try {
                const res = await inspectAndRetryStuckTopup(req);
                if (!res.ok && res.message) {
                  setActionFeedback({ type: 'error', text: res.message });
                } else if (res.ok && res.message) {
                  setActionFeedback({ type: 'success', text: res.message });
                }
              } finally {
                setProcessingRequestId(null);
                setProcessingAction(null);
              }
            }}
            className="min-h-[38px] px-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-60"
          >
            {busy && processingAction === 'approve' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>فحص وإعادة النقل</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setActionFeedback(null);
              setProcessingRequestId(req.id);
              setProcessingAction('reject');
              try {
                const res = await resetStuckTopupToPending(req);
                if (!res.ok && res.message) {
                  setActionFeedback({ type: 'error', text: res.message });
                } else if (res.ok && res.message) {
                  setActionFeedback({ type: 'success', text: res.message });
                }
              } finally {
                setProcessingRequestId(null);
                setProcessingAction(null);
              }
            }}
            className="min-h-[38px] px-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-60"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>إعادة للانتظار (فك التعليق)</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setActionFeedback(null);
              setRejectTarget(req);
              setRejectReason('إغلاق طلب متوقف أثناء النقل');
            }}
            className="min-h-[38px] px-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-60"
          >
            <XCircle className="w-3.5 h-3.5 shrink-0" />
            <span>رفض الطلب</span>
          </button>
        </div>
      </div>
    );
  };

  // Reusable clean request card for Client Own Requests & Agent Outgoing Requests
  const renderOutgoingRequestCard = (req: TopupRequest) => {
    const targetDisplay =
      req.targetName && req.targetName !== 'الوكيل المباشر'
        ? req.targetName
        : req.targetRole === 'admin' || req.targetId === 'super_admin'
          ? SUPER_ADMIN_CONFIG.name
          : resolvedTargetLabel;

    return (
      <div
        key={req.id}
        className="royal-tile-3d rounded-2xl bg-white dark:bg-slate-900 border-2 border-[#163269]/80 p-3.5 shadow-md space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-[#1A365D] dark:text-[#FDE68A] truncate">
              موجّه إلى: {targetDisplay}
            </div>
            <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
              {formatDateTimeAr(req.createdAt)}
            </div>
          </div>
          {renderStatusPill(req)}
        </div>

        {req.items && req.items.length > 0 && (
          <div className="space-y-1 bg-slate-50 dark:bg-slate-800/80 rounded-xl p-2.5 text-xs font-bold">
            {req.items.map((i) => (
              <div key={i.packageId} className="flex items-center justify-between gap-2">
                <span>{i.packageLabel}</span>
                <span className="tabular-nums text-[#1A365D] dark:text-[#FDE68A]">
                  {i.quantity} كرت × {i.unitPrice} = {i.quantity * i.unitPrice} ر.ي
                </span>
              </div>
            ))}
          </div>
        )}

        {req.notes && (
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-2.5 py-1.5">
            ملاحظات: {req.notes}
          </div>
        )}

        <div className="flex items-center justify-between text-xs font-extrabold tabular-nums pt-1 border-t border-slate-200 dark:border-slate-800">
          <span>الإجمالي: {formatCount(req.totalCards, hideNumbers)} كرت</span>
          <span className="text-emerald-700 dark:text-emerald-400">
            {formatYER(req.totalAmount, hideNumbers)}
          </span>
        </div>

        {req.rejectionReason && (
          <div className="text-[11px] font-bold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800/60 rounded-xl p-2.5">
            سبب الرفض: {req.rejectionReason}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3 safe-bottom-clear">
      {/* Header Banner */}
      <div className="royal-header-3d rounded-3xl border-2 border-[#163269] p-4 shadow-xl flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-white/15 border border-[#163269] flex items-center justify-center text-[#FDE68A] shrink-0">
            <Send className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-extrabold text-white truncate">طلبات التغذية ثنائية المستوى</h2>
            <p className="text-[11px] font-bold text-[#FDE68A] truncate">
              {isAgent
                ? 'استقبال وتنفيذ طلبات عملائك مباشرة + إرسال طلباتك للإدارة'
                : isClient && clientParentAgentId
                  ? `سيتم إرسال طلباتك تلقائياً إلى وكيلك: ${resolvedTargetLabel}`
                  : `توجيه تلقائي لحظي (العميل ← الوكيل المباشر ← ${SUPER_ADMIN_CONFIG.name})`}
            </p>
          </div>
        </div>
        <div className="w-11 h-11 rounded-full bg-[#061124] p-0.5 border-2 border-[#163269] shrink-0 overflow-hidden shadow">
          <img
            src={TAIBAH_ASSETS.logo}
            alt="شعار طيبة نت"
            className="w-full h-full rounded-full object-contain"
          />
        </div>
      </div>

      {/* Inline Action Feedback Banner (shows exact stock shortage or Firestore error immediately) */}
      {actionFeedback && !selectedGroup && (
        <div
          dir="rtl"
          className={`rounded-2xl border-2 px-3.5 py-2.5 flex items-start justify-between gap-2 shadow-sm text-xs font-extrabold ${
            actionFeedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/45 border-red-500 text-red-800 dark:text-red-200'
              : 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-500 text-emerald-800 dark:text-emerald-200'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            {actionFeedback.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-300" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-300" />
            )}
            <span className="leading-relaxed">{actionFeedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            aria-label="إغلاق التنبيه"
            className="w-6 h-6 rounded-full bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* CLIENT ROUTING TARGET BANNER */}
      {isClient && (
        <div className="rounded-2xl bg-blue-50 dark:bg-blue-950/35 border-2 border-[#1A365D]/40 dark:border-blue-500/40 px-3.5 py-2.5 flex items-center gap-2.5 shadow-xs">
          <div className="w-9 h-9 rounded-xl bg-[#1A365D] text-[#FDE68A] flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0 text-xs font-extrabold text-[#1A365D] dark:text-blue-100 leading-snug">
            {clientParentAgentId ? (
              <>
                سيتم إرسال الطلب إلى وكيلك:{' '}
                <span className="text-emerald-700 dark:text-[#FDE68A]">{resolvedTargetLabel}</span>
              </>
            ) : (
              <>
                سيتم إرسال الطلب إلى الإدارة العامة:{' '}
                <span className="text-emerald-700 dark:text-[#FDE68A]">{SUPER_ADMIN_CONFIG.name}</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* AGENT 2-TAB BAR: «طلبات عملائي» (الواردة) | «طلباتي للإدارة» (الصادرة) */}
      {isAgent && (
        <div className="grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-white dark:bg-slate-900 border-2 border-[#163269]/80 shadow-sm">
          <button
            type="button"
            onClick={() => setAgentTab('incoming')}
            className={`min-h-[44px] rounded-xl px-3 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 transition-all ${
              agentTab === 'incoming'
                ? 'royal-btn-3d text-white shadow-md'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Inbox className="w-4 h-4 shrink-0" />
            <span>طلبات عملائي</span>
            {agentIncomingPendingCount > 0 && (
              <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-red-600 text-white text-[11px] font-black flex items-center justify-center tabular-nums shadow">
                {agentIncomingPendingCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setAgentTab('outgoing')}
            className={`min-h-[44px] rounded-xl px-3 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 transition-all ${
              agentTab === 'outgoing'
                ? 'royal-btn-3d text-white shadow-md'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Send className="w-4 h-4 shrink-0" />
            <span>طلباتي للإدارة</span>
            {agentOutgoingRequests.length > 0 && (
              <span className="min-w-[20px] h-[20px] px-1 rounded-full bg-[#D4AF37]/25 text-current text-[10.5px] font-extrabold flex items-center justify-center tabular-nums">
                {agentOutgoingRequests.length}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Submit New Topup Request Button (Clients always, Agents on Outgoing tab or quick button) */}
      {canSubmitRequest && (!isAgent || agentTab === 'outgoing') && (
        <button
          type="button"
          onClick={() => setShowNewModal(true)}
          className="w-full min-h-[48px] gold-btn-3d text-[#0F172A] font-extrabold text-sm rounded-2xl flex items-center justify-center gap-2 shadow-lg"
        >
          <Plus className="w-5 h-5" />
          <span>
            {isAgent
              ? '+ إرسال طلب تغذية جديد للإدارة'
              : clientParentAgentId
                ? `+ إرسال طلب تغذية إلى وكيلك (${resolvedTargetLabel})`
                : '+ إرسال طلب تغذية جديد'}
          </span>
        </button>
      )}

      {/* Post-Submit Confirmation & Optional WhatsApp Copy Banner */}
      {lastSubmittedSummary && canSubmitRequest && (!isAgent || agentTab === 'outgoing') && (
        <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/35 border-2 border-emerald-500 p-3.5 shadow-md space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {lastSubmittedSummary.wasOffline
                    ? 'تم حفظ طلب التغذية محلياً وسيُرسل تلقائياً فور عودة الإنترنت'
                    : `تم إرسال طلب التغذية إلى ${lastSubmittedSummary.targetLabel} بنجاح ✅`}
                </span>
              </h3>
              <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mt-0.5 tabular-nums">
                الإجمالي: {lastSubmittedSummary.totalCards} كرت —{' '}
                {formatYER(lastSubmittedSummary.totalAmount, hideNumbers)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLastSubmittedSummary(null)}
              aria-label="إغلاق"
              className="w-7 h-7 rounded-full bg-emerald-600/15 text-emerald-800 dark:text-emerald-200 flex items-center justify-center shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() =>
              openWhatsAppShare(
                SUPER_ADMIN_CONFIG.phone,
                buildWhatsAppTopupMessage(lastSubmittedSummary)
              )
            }
            className="w-full min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow"
          >
            <MessageCircle className="w-4 h-4" />
            <span>إرسال نسخة للواتساب — اختياري</span>
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 1: AGENT — TAB 1 «طلبات عملائي» (INCOMING CLIENT REQUESTS)   */}
      {/* ================================================================= */}
      {isAgent && agentTab === 'incoming' && (
        <>
          {agentIncomingRequests.length === 0 ? (
            <div className="rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/55 dark:border-blue-500/40 p-8 text-center">
              <Inbox className="w-10 h-10 mx-auto text-[#1D4ED8] mb-2" />
              <h3 className="text-sm font-extrabold">لا توجد طلبات تغذية واردة من عملائك حالياً (0)</h3>
              <p className="text-xs text-slate-500 mt-1">
                أي طلب تغذية يرسله أحد عملائك سيظهر هنا فوراً لتتمكن من تغذيته مباشرة من مخزونك أو رفضه.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {agentIncomingRequests.map((req) => {
                const firstLetter = req.requesterName.trim().charAt(0) || 'ع';
                const isPending = isPendingTopupStatus(req.status) && !isOfflineQueuedTopupId(req.id);
                const isThisReqProcessing = processingRequestId === req.id;
                const isThisReqApproving = isThisReqProcessing && processingAction === 'approve';
                return (
                  <div
                    key={req.id}
                    dir="rtl"
                    className={`royal-tile-3d flex flex-col gap-3 p-4 rounded-2xl overflow-hidden bg-white dark:bg-slate-900 border-[1.5px] shadow-sm ${
                      isPending
                        ? 'border-[#1D4ED8] dark:border-blue-400/70'
                        : 'border-[#163269]/60 dark:border-blue-500/40'
                    }`}
                  >
                    {/* Row 1: Full-width Status Bar */}
                    <div className="w-full flex items-center justify-between gap-2">
                      {renderStatusPill(req)}
                      <span className="text-[10.5px] font-bold text-slate-500 tabular-nums shrink-0">
                        {formatDateTimeAr(req.createdAt)}
                      </span>
                    </div>

                    {/* Row 2: Client Identity */}
                    <div className="flex items-center gap-3 w-full min-w-0">
                      <div className="w-11 h-11 rounded-2xl bg-[#0F2147] border border-[#2563EB] text-white text-lg font-extrabold flex items-center justify-center shrink-0 shadow-xs">
                        {firstLetter}
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                          {req.requesterName}
                        </h3>
                        {req.requesterPhone && (
                          <div dir="ltr" className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                            <Phone className="w-3 h-3 text-[#1D4ED8] dark:text-blue-400" />
                            <span>{req.requesterPhone}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Requested Packages Breakdown + Agent's Current Available Stock */}
                    {req.items && req.items.length > 0 && (
                      <div className="space-y-1.5 bg-slate-50 dark:bg-slate-800/80 rounded-xl p-2.5 text-xs font-bold">
                        {req.items.map((item) => {
                          const myAvail = personalStockSplit.electronicByPkg[item.packageId] ?? 0;
                          const isShort = isPending && myAvail < item.quantity;
                          return (
                            <div
                              key={item.packageId}
                              className="flex flex-wrap items-center justify-between gap-1.5"
                            >
                              <div className="min-w-0">
                                <span>{item.packageLabel}</span>
                                {isPending && (
                                  <span
                                    className={`mr-1.5 text-[10px] font-extrabold px-1.5 py-0.5 rounded-md tabular-nums ${
                                      isShort
                                        ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                                        : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    }`}
                                  >
                                    مخزونك: {myAvail}
                                  </span>
                                )}
                              </div>
                              <span className="tabular-nums text-[#1A365D] dark:text-[#FDE68A]">
                                {item.quantity} كرت × {item.unitPrice} = {item.quantity * item.unitPrice} ر.ي
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {req.notes && (
                      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-2.5 py-1.5">
                        ملاحظات العميل: {req.notes}
                      </div>
                    )}

                    {/* Totals Strip */}
                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#1A365D]/5 dark:bg-slate-800/90 px-3 py-2 text-xs font-extrabold tabular-nums">
                      <div className="text-slate-700 dark:text-slate-200">
                        إجمالي الكروت:{' '}
                        <span className="text-blue-700 dark:text-blue-400">
                          {formatCount(req.totalCards, hideNumbers)} كرت
                        </span>
                      </div>
                      <div className="text-left text-emerald-700 dark:text-emerald-400">
                        {formatYER(req.totalAmount, hideNumbers)}
                      </div>
                    </div>

                    {req.rejectionReason && (
                      <div className="text-[11px] font-bold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/35 rounded-xl p-2">
                        سبب الرفض: {req.rejectionReason}
                      </div>
                    )}

                    {/* Direct Agent Action Buttons */}
                    {isPending && (
                      <div className="grid grid-cols-2 gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={isThisReqProcessing}
                          onClick={() => {
                            void handleApproveRequest(req);
                          }}
                          className="min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition-all disabled:opacity-60"
                        >
                          {isThisReqApproving ? (
                            <>
                              <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                              <span>جاري التغذية...</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                              <span>موافقة وتغذية العميل</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isThisReqProcessing}
                          onClick={() => {
                            setActionFeedback(null);
                            setRejectTarget(req);
                            setRejectReason('');
                          }}
                          className="min-h-[42px] rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition-all disabled:opacity-60"
                        >
                          <XCircle className="w-4 h-4 shrink-0" />
                          <span>رفض الطلب</span>
                        </button>
                      </div>
                    )}
                    {!isOfflineQueuedTopupId(req.id) &&
                      (isStuckProcessingTopup(req) || String(req.status || '').toLowerCase() === 'partial') &&
                      renderStuckRecoveryButtons(req)}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: AGENT — TAB 2 «طلباتي للإدارة» (AGENT OUTGOING REQUESTS)  */}
      {/* ================================================================= */}
      {isAgent && agentTab === 'outgoing' && (
        <>
          {agentOutgoingRequests.length === 0 ? (
            <div className="rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/55 dark:border-blue-500/40 p-8 text-center">
              <Send className="w-10 h-10 mx-auto text-[#1D4ED8] mb-2" />
              <h3 className="text-sm font-extrabold">لم ترسل أي طلبات تغذية للإدارة بعد (0)</h3>
              <p className="text-xs text-slate-500 mt-1">
                اضغط على «+ إرسال طلب تغذية جديد للإدارة» لطلب كروت جديدة وتغذية مخزونك.
              </p>
            </div>
          ) : (
            <div className="space-y-3">{agentOutgoingRequests.map(renderOutgoingRequestCard)}</div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* VIEW 3: CLIENT — OWN REQUESTS LIST                                */}
      {/* ================================================================= */}
      {isClient && (
        <>
          {clientOwnRequests.length === 0 ? (
            <div className="rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/55 dark:border-blue-500/40 p-8 text-center">
              <Send className="w-10 h-10 mx-auto text-[#1D4ED8] mb-2" />
              <h3 className="text-sm font-extrabold">لا توجد طلبات تغذية مسجلة حالياً (0)</h3>
              <p className="text-xs text-slate-500 mt-1">
                {clientParentAgentId
                  ? `سيتم إرسال طلبات التغذية مباشرة إلى وكيلك (${resolvedTargetLabel}) لتغذية مخزونك فوراً.`
                  : `سيتم إرسال طلبات التغذية مباشرة إلى الإدارة العامة (${SUPER_ADMIN_CONFIG.name}).`}
              </p>
            </div>
          ) : (
            <div className="space-y-3">{clientOwnRequests.map(renderOutgoingRequestCard)}</div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* VIEW 4: SUPER ADMIN — ALL REQUESTS (AGENTS + DIRECT & AGENT CLIENTS) */}
      {/* ================================================================= */}
      {isAdmin && (
        <>
          {/* Top Filter Bar: All / Agents / Clients */}
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-100 dark:bg-slate-800 border-[1.5px] border-[#163269]/60 dark:border-blue-500/40">
            <button
              type="button"
              onClick={() => setAdminFilter('all')}
              className={`min-h-[38px] rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 whitespace-nowrap ${
                adminFilter === 'all'
                  ? 'bg-[#0F2147] text-white border border-[#2563EB] shadow-sm'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              <span>الكل</span>
              <span className="text-[10px] opacity-85 tabular-nums">({adminFilterCounts.allCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminFilter('agents')}
              className={`min-h-[38px] rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 whitespace-nowrap ${
                adminFilter === 'agents'
                  ? 'bg-[#0F2147] text-white border border-[#2563EB] shadow-sm'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              <span>طلبات الوكلاء</span>
              <span className="text-[10px] opacity-85 tabular-nums">({adminFilterCounts.agentsCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminFilter('clients')}
              className={`min-h-[38px] rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 whitespace-nowrap ${
                adminFilter === 'clients'
                  ? 'bg-[#0F2147] text-white border border-[#2563EB] shadow-sm'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              <span>طلبات العملاء</span>
              <span className="text-[10px] opacity-85 tabular-nums">({adminFilterCounts.clientsCount})</span>
            </button>
          </div>

          {groupedAdminCards.length === 0 ? (
            <div className="rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/50 dark:border-blue-500/40 p-8 text-center">
              <Send className="w-10 h-10 mx-auto text-[#1D4ED8] mb-2" />
              <h3 className="text-sm font-extrabold">لا توجد طلبات تغذية في هذا التصنيف حالياً (0)</h3>
              <p className="text-xs text-slate-500 mt-1">
                تظهر هنا جميع طلبات التغذية للوكلاء والعملاء المباشرين وعملاء الوكلاء لحظياً مع منع التنفيذ المزدوج.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {groupedAdminCards.map((group) => {
                const firstLetter = group.requesterName.trim().charAt(0) || 'ط';
                const pendingRequests = group.requests.filter(
                  (r) => isPendingTopupStatus(r.status) && !isOfflineQueuedTopupId(r.id)
                );
                const hasPending = group.pendingCount > 0 || pendingRequests.length > 0;
                const singlePending = pendingRequests.length === 1 ? pendingRequests[0] : null;
                const isCardProcessing = Boolean(singlePending && processingRequestId === singlePending.id);
                const isCardApproving = isCardProcessing && processingAction === 'approve';
                const latestApproved = group.requests.find((r) => r.status === 'approved');
                const groupFulfilledText = latestApproved
                  ? latestApproved.processedByRole === 'agent' && latestApproved.processedByName
                    ? `تمت التغذية بواسطة الوكيل ${latestApproved.processedByName}`
                    : 'تمت التغذية بواسطة الإدارة'
                  : 'تمت التغذية';

                const stuckCount = group.requests.filter(
                  (r) => !isOfflineQueuedTopupId(r.id) && (isStuckProcessingTopup(r) || String(r.status || '').toLowerCase() === 'partial')
                ).length;

                return (
                  <div
                    key={group.requesterId}
                    dir="rtl"
                    className="royal-tile-3d flex flex-col gap-3 p-4 rounded-2xl overflow-hidden bg-white dark:bg-slate-900 border border-[#1E3A8A]/20 dark:border-blue-500/35 shadow-sm"
                  >
                    {/* Row 1: Full-width Top Status Bar (zero collision with name or avatar) */}
                    <div
                      className={`w-full px-3 py-1.5 rounded-xl text-[11px] font-extrabold flex items-center justify-between gap-2 ${
                        group.offlinePendingCount > 0
                          ? 'bg-blue-50 text-blue-800 border border-blue-200 dark:bg-blue-950/60 dark:text-blue-200 dark:border-blue-700/60'
                          : stuckCount > 0
                            ? 'bg-orange-50 text-orange-800 border border-orange-300 dark:bg-orange-950/60 dark:text-orange-200 dark:border-orange-500/60'
                            : hasPending
                              ? 'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700/60'
                              : 'bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700/60'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0 truncate">
                        {group.offlinePendingCount > 0 ? (
                          <CloudOff className="w-3.5 h-3.5 shrink-0" />
                        ) : stuckCount > 0 ? (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        ) : hasPending ? (
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">
                          {group.offlinePendingCount > 0
                            ? `بانتظار المزامنة أوفلاين (${group.offlinePendingCount})`
                            : stuckCount > 0
                              ? `متوقف أثناء النقل — معلّق (${stuckCount} طلب)`
                              : hasPending
                                ? `قيد الانتظار (${group.pendingCount} طلب)`
                                : groupFulfilledText}
                        </span>
                      </span>
                      <span className="text-[10px] opacity-80 shrink-0 whitespace-nowrap">
                        {group.requesterRole === 'agent' ? 'طلب وكيل' : 'طلب عميل'}
                      </span>
                    </div>

                    {/* Row 2: Identity Row (fixed 44x44 avatar + truncated name + single subtitle line) */}
                    <div className="flex items-center gap-3 w-full min-w-0">
                      <div className="w-11 h-11 rounded-2xl bg-[#0F2147] border border-[#2563EB] text-white text-lg font-extrabold flex items-center justify-center shrink-0 shadow-xs">
                        {firstLetter}
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                          {group.requesterName}
                        </h3>
                        <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {getRoleArabicLabel(group.requesterRole)} • نسبة {group.discountRate}%
                        </p>
                      </div>
                    </div>

                    {/* Row 3: Single Parent-Agent / Routing Bar (never duplicated at bottom) */}
                    <div className="w-full flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-700/60 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200">
                      <UserCheck className="w-3.5 h-3.5 shrink-0 text-[#1D4ED8] dark:text-blue-400" />
                      <span className="truncate">
                        {group.parentAgentLabel
                          ? `الوكيل التابع له: ${group.parentAgentLabel}`
                          : `موجّه إلى: ${group.targetName}`}
                      </span>
                    </div>

                    {/* Row 4: 3 Equal Stat Columns (zero clipping) */}
                    <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 p-2.5 text-center tabular-nums">
                      <div className="min-w-0">
                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">الطلبات</div>
                        <div className="text-xs font-extrabold text-slate-900 dark:text-white mt-0.5 truncate">
                          {formatCount(group.requests.length, hideNumbers)}
                        </div>
                      </div>
                      <div className="min-w-0 border-x border-slate-200 dark:border-slate-700 px-1">
                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">إجمالي الكروت</div>
                        <div className="text-xs font-extrabold text-[#1D4ED8] dark:text-blue-400 mt-0.5 truncate">
                          {formatCount(group.totalCards, hideNumbers)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">الإجمالي</div>
                        <div className="text-xs font-extrabold text-emerald-700 dark:text-emerald-400 mt-0.5 truncate">
                          {formatYER(group.totalAmount, hideNumbers)}
                        </div>
                      </div>
                    </div>

                    {/* Row 5: Two Equal Active Action Buttons (1 pending -> direct execute; >1 pending -> open Details Modal) */}
                    {pendingRequests.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={isCardProcessing}
                          onClick={() => {
                            if (singlePending) {
                              void handleApproveRequest(singlePending);
                            } else {
                              setActionFeedback(null);
                              setSelectedGroupId(group.requesterId);
                            }
                          }}
                          className="h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-xs whitespace-nowrap transition-all disabled:opacity-60"
                        >
                          {isCardApproving ? (
                            <>
                              <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                              <span>جاري التغذية...</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                              <span>قبول وتغذية</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isCardProcessing}
                          onClick={() => {
                            if (singlePending) {
                              setActionFeedback(null);
                              setRejectTarget(singlePending);
                              setRejectReason('');
                            } else {
                              setActionFeedback(null);
                              setSelectedGroupId(group.requesterId);
                            }
                          }}
                          className="h-11 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-xs whitespace-nowrap transition-all disabled:opacity-60"
                        >
                          <XCircle className="w-4 h-4 shrink-0" />
                          <span>رفض الطلب</span>
                        </button>
                      </div>
                    )}

                    {/* Row 6: Full-width Single-line Details Button */}
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(group.requesterId)}
                      className="w-full h-11 px-4 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white border border-[#1E3A8A] text-xs font-extrabold flex items-center justify-center gap-2 whitespace-nowrap shadow-xs active:scale-[0.99] transition-transform"
                    >
                      <span>عرض السجل والتفاصيل</span>
                      <ArrowLeft className="w-4 h-4 text-blue-300 shrink-0" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* GROUP DETAIL & EXECUTION MODAL (Super Admin) */}
      {selectedGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 overflow-y-auto">
          <div className="w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#163269] shadow-2xl overflow-hidden my-auto max-h-[90dvh] flex flex-col">
            <div className="royal-header-3d px-4 py-3.5 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-extrabold text-white">
                  طلبات التغذية — {selectedGroup.requesterName}
                </h3>
                <p className="text-[11px] font-bold text-[#FDE68A]">
                  {getRoleArabicLabel(selectedGroup.requesterRole)} · إلى: {selectedGroup.targetName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedGroupId(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {actionFeedback && (
                <div
                  dir="rtl"
                  className={`rounded-2xl border-2 px-3 py-2.5 flex items-start justify-between gap-2 text-xs font-extrabold ${
                    actionFeedback.type === 'error'
                      ? 'bg-red-50 dark:bg-red-950/45 border-red-500 text-red-800 dark:text-red-200'
                      : 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-500 text-emerald-800 dark:text-emerald-200'
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    {actionFeedback.type === 'error' ? (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-300" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-300" />
                    )}
                    <span className="leading-relaxed">{actionFeedback.text}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActionFeedback(null)}
                    aria-label="إغلاق التنبيه"
                    className="w-6 h-6 rounded-full bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {selectedGroup.requests.map((req) => {
                const isOffQueued = isOfflineQueuedTopupId(req.id);
                const canExecute = isPendingTopupStatus(req.status) && !isOffQueued && isAdmin;
                const isThisReqProcessing = processingRequestId === req.id;
                const isThisReqApproving = isThisReqProcessing && processingAction === 'approve';

                return (
                  <div
                    key={req.id}
                    className="rounded-2xl border-2 border-[#163269]/70 dark:border-blue-500/40 p-3.5 space-y-2.5 shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold tabular-nums">
                        {formatDateTimeAr(req.createdAt)}
                      </span>
                      {renderStatusPill(req)}
                    </div>

                    {req.items && req.items.length > 0 && (
                      <div className="space-y-1 bg-slate-50 dark:bg-slate-800/80 rounded-xl p-2.5 text-xs font-bold">
                        {req.items.map((i) => (
                          <div key={i.packageId} className="flex items-center justify-between gap-2">
                            <span>{i.packageLabel}</span>
                            <span className="tabular-nums text-[#1A365D] dark:text-[#FDE68A]">
                              {i.quantity} كرت × {i.unitPrice} = {i.quantity * i.unitPrice} ر.ي
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {req.notes && (
                      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-2.5 py-1.5">
                        ملاحظات: {req.notes}
                      </div>
                    )}

                    <div className="flex items-center justify-between text-xs font-extrabold tabular-nums">
                      <span>
                        الإجمالي:{' '}
                        {req.status === 'approved' && typeof req.transferredCount === 'number'
                          ? `${req.transferredCount} / ${req.requestedTotalCards || req.totalCards}`
                          : req.totalCards}{' '}
                        كرت
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-400">
                        {formatYER(req.actualTotalAmount ?? req.totalAmount, hideNumbers)}
                      </span>
                    </div>

                    {isAdmin && req.status === 'approved' && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        {req.transferBatchId ? (
                          <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 truncate" dir="ltr">
                            Batch: {req.transferBatchId.slice(-10)}
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold text-slate-400">طلب سابق</span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            void handleOpenParityAudit(req);
                          }}
                          className="min-h-[34px] px-3 rounded-xl bg-[#1A365D]/10 hover:bg-[#1A365D]/20 dark:bg-blue-500/20 dark:hover:bg-blue-500/30 border border-[#1A365D]/30 dark:border-blue-400/40 text-[#1A365D] dark:text-[#FDE68A] text-[11px] font-extrabold flex items-center gap-1.5 shrink-0 transition-colors"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>تدقيق التطابق</span>
                        </button>
                      </div>
                    )}

                    {req.rejectionReason && (
                      <div className="text-[11px] font-bold text-red-600 bg-red-50 dark:bg-red-950/30 rounded-lg p-2">
                        سبب الرفض: {req.rejectionReason}
                      </div>
                    )}

                    {!isOffQueued &&
                      (isAdmin || isAgent) &&
                      (isStuckProcessingTopup(req) || String(req.status || '').toLowerCase() === 'partial') &&
                      renderStuckRecoveryButtons(req)}

                    {canExecute && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={isThisReqProcessing}
                          onClick={() => {
                            void handleApproveRequest(req);
                          }}
                          className="h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap shadow-xs transition-all disabled:opacity-60"
                        >
                          {isThisReqApproving ? (
                            <>
                              <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                              <span>جاري التنفيذ...</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                              <span>قبول وتغذية مباشرة</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isThisReqProcessing}
                          onClick={() => {
                            setActionFeedback(null);
                            setRejectTarget(req);
                            setRejectReason('');
                          }}
                          className="h-11 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap shadow-xs transition-all disabled:opacity-60"
                        >
                          <XCircle className="w-4 h-4 shrink-0" />
                          <span>رفض مع السبب</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* NEW TOPUP REQUEST COMPOSER MODAL (Agents & Clients) */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 overflow-y-auto">
          <div className="w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#163269] shadow-2xl overflow-hidden my-auto max-h-[92dvh] flex flex-col">
            <div className="royal-header-3d px-4 py-3.5 flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-white">إرسال طلب تغذية جديد</h3>
                <p className="text-[11px] font-bold text-[#FDE68A] truncate">
                  {isClient && clientParentAgentId
                    ? `سيتم إرسال الطلب إلى وكيلك: ${resolvedTargetLabel}`
                    : `سيتم إرسال الطلب إلى: ${SUPER_ADMIN_CONFIG.name}`}{' '}
                  · تسعيرة حسابك ({myRate}%)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {!isOnline && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-400 px-3 py-2 text-[11px] font-extrabold text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                  <CloudOff className="w-4 h-4 shrink-0" />
                  <span>أنت بدون إنترنت حالياً — سيُحفظ طلبك محلياً ويُرسل تلقائياً فور عودة الاتصال.</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                {displayPackages.map((pkg) => {
                  const theme = getPackageThemeStyle(pkg.price);
                  const qty = reqCart[pkg.id] || 0;
                  const unitPrice = Math.round((pkg.price * myRate) / 100);
                  return (
                    <div
                      key={pkg.id}
                      className={`rounded-2xl border-2 ${theme.border} overflow-hidden bg-slate-50 dark:bg-slate-800 ${
                        qty > 0 ? 'ring-2 ring-[#2563EB]/40' : ''
                      }`}
                    >
                      <div className={`bg-gradient-to-l ${theme.headerBg} px-2.5 py-1.5 text-white`}>
                        <div className="text-xs font-extrabold">
                          {pkg.price} ر.ي ({pkg.dataLabel})
                        </div>
                        <div className="text-[10px] font-bold opacity-95">
                          سعر التغذية: {unitPrice} ر.ي
                        </div>
                      </div>
                      <div className="p-2 space-y-1.5">
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => setPackageQty(pkg.id, qty + 1)}
                            aria-label="زيادة 1"
                            className="w-7 h-7 rounded-lg bg-[#1A365D] text-white flex items-center justify-center shrink-0 active:scale-95"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="tel"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            dir="ltr"
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            data-lpignore="true"
                            data-form-type="other"
                            value={qty === 0 ? '' : String(qty)}
                            placeholder="0"
                            onChange={(e) => {
                              const digits = normalizeDigits(e.target.value).replace(/[^\d]/g, '').slice(0, 5);
                              setPackageQty(pkg.id, digits ? Number.parseInt(digits, 10) : 0);
                            }}
                            aria-label={`عدد كروت باقة ${pkg.price}`}
                            className="w-12 h-7 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-center text-xs font-extrabold tabular-nums focus:border-[#2563EB] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setPackageQty(pkg.id, Math.max(0, qty - 1))}
                            disabled={qty === 0}
                            aria-label="إنقاص 1"
                            className="w-7 h-7 rounded-lg bg-slate-200 dark:bg-slate-700 flex items-center justify-center shrink-0 disabled:opacity-45 active:scale-95"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => setPackageQty(pkg.id, qty + 10)}
                            className="flex-1 py-0.5 rounded-md bg-emerald-600/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/40 text-[10px] font-extrabold"
                          >
                            +10
                          </button>
                          <button
                            type="button"
                            onClick={() => setPackageQty(pkg.id, qty + 25)}
                            className="flex-1 py-0.5 rounded-md bg-blue-600/15 text-blue-800 dark:text-blue-300 border border-blue-500/40 text-[10px] font-extrabold"
                          >
                            +25
                          </button>
                          {qty > 0 && (
                            <button
                              type="button"
                              onClick={() => setPackageQty(pkg.id, 0)}
                              className="px-1.5 py-0.5 rounded-md bg-red-600/15 text-red-700 dark:text-red-300 text-[10px] font-extrabold"
                            >
                              مسح
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <input
                type="text"
                inputMode="text"
                value={reqNotes}
                onChange={(e) => setReqNotes(e.target.value)}
                placeholder="ملاحظات إضافية لطلب التغذية (اختياري)"
                className="w-full min-h-[42px] rounded-xl border-2 border-[#1A365D]/65 dark:border-[#60A5FA]/65 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold shadow-sm focus:border-[#2563EB] focus:outline-none"
              />

              <div className="rounded-xl bg-[#1A365D] text-white p-3 flex items-center justify-between text-xs font-extrabold tabular-nums">
                <span>الإجمالي: {composedTotals.cards} كرت</span>
                <span className="text-[#FDE68A]">{formatYER(composedTotals.amount)}</span>
              </div>

              <button
                type="button"
                disabled={submittingNew || composedItems.length === 0}
                onClick={handleSubmitNewTopup}
                className="w-full min-h-[46px] gold-btn-3d text-[#0F172A] text-sm font-extrabold rounded-xl disabled:opacity-50"
              >
                {submittingNew
                  ? 'جاري إرسال الطلب...'
                  : isOnline
                    ? 'تأكيد وإرسال طلب التغذية فوراً'
                    : 'حفظ الطلب محلياً وإرساله فور عودة الإنترنت'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REJECT REASON MODAL (z-[60] so it always appears cleanly above Details Modal) */}
      {rejectTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border-2 border-red-500 p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-red-600">سبب رفض طلب التغذية</h3>
              <button
                type="button"
                disabled={processingRequestId === rejectTarget.id}
                onClick={() => setRejectTarget(null)}
                className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-800 disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
              صاحب الطلب:{' '}
              <span className="font-extrabold text-slate-900 dark:text-white">
                {rejectTarget.requesterName}
              </span>{' '}
              ({rejectTarget.totalCards} كرت)
            </div>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="اكتب سبب الرفض (اختياري) لإشعار صاحب الطلب..."
              className="w-full rounded-xl border-2 border-red-500/75 dark:border-red-400/70 bg-slate-50 dark:bg-slate-800 p-3 text-xs font-bold shadow-sm focus:border-red-600 focus:outline-none"
            />
            {actionFeedback?.type === 'error' && (
              <div className="rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-400 px-3 py-2 text-[11px] font-extrabold text-red-700 dark:text-red-200 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{actionFeedback.text}</span>
              </div>
            )}
            <button
              type="button"
              disabled={processingRequestId === rejectTarget.id}
              onClick={() => {
                void handleConfirmReject();
              }}
              className="w-full min-h-[42px] rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.98] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all disabled:opacity-60"
            >
              {processingRequestId === rejectTarget.id ? (
                <>
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                  <span>جاري تنفيذ الرفض...</span>
                </>
              ) : (
                <span>تأكيد الرفض وإرسال الإشعار</span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* PARTIAL TRANSFER CONFIRMATION MODAL (Strict 100% Parity Gate) */}
      {partialConfirm && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4">
          <div
            dir="rtl"
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-2 border-amber-500 shadow-2xl overflow-hidden"
          >
            <div className="bg-amber-500 text-slate-950 px-4 py-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3 className="text-sm font-extrabold">المخزون الفعلي غير مطابق للطلب</h3>
              </div>
              <button
                type="button"
                disabled={processingRequestId === partialConfirm.req.id}
                onClick={() => setPartialConfirm(null)}
                className="w-7 h-7 rounded-full bg-black/15 flex items-center justify-center disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-xs font-bold text-slate-700 dark:text-slate-200 leading-relaxed">
                لضمان التطابق المطلق 100% ومنع التسليم الجزئي الصامت، تم إيقاف التحويل قبل نقل أي كرت لأن الفئات التالية ناقصة في السحابة:
              </p>
              <div className="space-y-1.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 p-3">
                {partialConfirm.shortages.map((s) => (
                  <div
                    key={s.packageId}
                    className="flex items-center justify-between gap-2 text-xs font-extrabold"
                  >
                    <span className="truncate">{s.label}</span>
                    <span className="text-red-700 dark:text-red-300 whitespace-nowrap tabular-nums">
                      المطلوب {s.requested} · المتوفر {s.available}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={processingRequestId === partialConfirm.req.id}
                  onClick={() => setPartialConfirm(null)}
                  className="w-full min-h-[42px] rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-xs font-extrabold transition-colors disabled:opacity-50"
                >
                  إلغاء حتى إضافة كروت
                </button>
                <button
                  type="button"
                  disabled={processingRequestId === partialConfirm.req.id}
                  onClick={() => {
                    const target = partialConfirm.req;
                    void handleApproveRequest(target, true);
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                >
                  {processingRequestId === partialConfirm.req.id ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>جاري التغذية بالمتوفر الفعلي...</span>
                    </>
                  ) : (
                    <span>تغذية بالمتوفر الفعلي فقط وتعديل الفاتورة والمبلغ تلقائياً</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ADMIN PARITY AUDIT MODAL («تدقيق التطابق») */}
      {parityState && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4">
          <div
            dir="rtl"
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#1A365D] dark:border-blue-500 shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col"
          >
            <div className="royal-header-3d px-4 py-3 flex items-center justify-between gap-2 text-white">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-5 h-5 text-[#FDE68A] shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-extrabold truncate">تدقيق تطابق طلب التغذية</h3>
                  <p className="text-[11px] font-bold text-[#FDE68A] truncate">
                    {parityState.req.requesterName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={parityState.busy}
                onClick={() => setParityState(null)}
                className="w-7 h-7 rounded-full bg-white/15 flex items-center justify-center disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 overflow-y-auto">
              {parityState.loading ? (
                <div className="py-8 flex flex-col items-center gap-2 text-xs font-extrabold text-slate-600 dark:text-slate-300">
                  <Loader2 className="w-6 h-6 animate-spin text-[#1A365D] dark:text-[#FDE68A]" />
                  <span>جاري فحص الكروت المسلمة فعلياً من السحابة...</span>
                </div>
              ) : parityState.report ? (
                <>
                  {!parityState.report.ok && parityState.report.error && (
                    <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-400 p-3 text-xs font-extrabold text-red-700 dark:text-red-300">
                      {parityState.report.error}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl bg-slate-100 dark:bg-slate-800 p-2">
                      <div className="text-[10px] font-bold text-slate-500">المطلوب</div>
                      <div className="text-sm font-extrabold tabular-nums">
                        {parityState.report.requestedTotal}
                      </div>
                    </div>
                    <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700 p-2">
                      <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">الواصل فعلياً</div>
                      <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums">
                        {parityState.report.deliveredTotal}
                      </div>
                    </div>
                    <div
                      className={`rounded-xl p-2 border ${
                        parityState.report.missingTotal > 0
                          ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-700 text-red-700 dark:text-red-300'
                          : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      <div className="text-[10px] font-bold">الفارق / النقص</div>
                      <div className="text-sm font-extrabold tabular-nums">
                        {parityState.report.missingTotal}
                      </div>
                    </div>
                  </div>

                  {parityState.report.items.length > 0 && (
                    <div className="space-y-1.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 p-3 text-xs font-bold">
                      {parityState.report.items.map((item) => (
                        <div key={item.packageId} className="flex items-center justify-between gap-2">
                          <span className="truncate">{item.label}</span>
                          <span
                            className={`tabular-nums whitespace-nowrap ${
                              item.missing > 0
                                ? 'text-red-600 dark:text-red-400 font-extrabold'
                                : 'text-emerald-700 dark:text-emerald-400 font-extrabold'
                            }`}
                          >
                            {item.delivered} / {item.requested}
                            {item.missing > 0 ? ` (نقص ${item.missing})` : ' ✓'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-2.5 text-xs font-extrabold flex items-center justify-between">
                    <span>المبلغ وفق الواصل فعلياً:</span>
                    <span className="text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatYER(parityState.report.actualAmount, hideNumbers)}
                    </span>
                  </div>

                  {parityState.report.missingTotal > 0 ? (
                    <div className="flex flex-col gap-2 pt-1">
                      <button
                        type="button"
                        disabled={parityState.busy}
                        onClick={async () => {
                          if (!parityState.report) return;
                          setParityState((s) => (s ? { ...s, busy: true } : null));
                          const missingItems = parityState.report.items.filter((i) => i.missing > 0);
                          const fixRes = await completeTopupShortage(parityState.req, missingItems);
                          if (fixRes.ok && fixRes.invoiceSale) {
                            const matchedUser = managedUsers.find((u) => u.uid === parityState.req.requesterId);
                            const nextBal = matchedUser
                              ? Math.round((matchedUser.balance || 0) + (fixRes.invoiceSale.remainingAmount || 0))
                              : null;
                            setApprovedInvoice({
                              sale: fixRes.invoiceSale,
                              title: 'فاتورة إكمال نقص تغذية',
                              balance: nextBal,
                            });
                          }
                          setParityState(null);
                        }}
                        className="w-full min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        {parityState.busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                        <span>إكمال النقص فوراً ({parityState.report.missingTotal} كرت)</span>
                      </button>
                      <button
                        type="button"
                        disabled={parityState.busy}
                        onClick={async () => {
                          if (!parityState.report) return;
                          setParityState((s) => (s ? { ...s, busy: true } : null));
                          await adjustTopupAmountToActual(
                            parityState.req,
                            parityState.report.deliveredTotal,
                            parityState.report.actualAmount
                          );
                          setParityState(null);
                        }}
                        className="w-full min-h-[42px] rounded-xl bg-[#1A365D] hover:bg-[#0F2147] text-[#FDE68A] text-xs font-extrabold flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        <span>تعديل المبلغ المحاسبي للواصل فعلياً</span>
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-400 p-3 text-center text-xs font-extrabold text-emerald-700 dark:text-emerald-300">
                      الطلب مطابق 100% ولا يوجد أي نقص ✓
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* UNIFIED WHOLESALE INVOICE MODAL AFTER TOPUP APPROVAL */}
      <WholesaleInvoiceModal
        sale={approvedInvoice?.sale || null}
        operationTitle={approvedInvoice?.title}
        currentBalance={approvedInvoice?.balance ?? null}
        appSettings={appSettings}
        defaultIncludeCardNumbers={false}
        onClose={() => setApprovedInvoice(null)}
      />
    </div>
  );
};
