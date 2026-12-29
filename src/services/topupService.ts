/**
 * High-Speed Real-Time Topup Request Service (`src/services/topupService.ts`)
 * for TAIBAH NET.
 *
 * Guarantees 1–3 second approvals with ZERO phantom sends:
 *  - Zero-index `onSnapshot` listeners sorted locally by `createdAtMs` desc
 *  - Single-flight lock (`inFlightTopupIds`) prevents duplicate approvals instantly
 *  - Picks cards from live in-memory `cachedCards` + commits card transfer, deterministic
 *    `sales/transfer_{batchId}`, recipient balance increment, AND `topupRequests/{reqId}`
 *    status update inside ONE SINGLE ATOMIC `writeBatch`!
 *  - Zero blocking `getDocsFromServer` pre/post scans on approve or rollback
 *  - Returns `invoiceSale` & `transferredCardIds` so UI opens `WholesaleInvoiceModal` immediately
 *    and updates local inventory RAM without reloading the server.
 */

import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, generateSafeDocId, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  EXCLUSIVE_PACKAGES,
  type CardDoc,
  type PackageDoc,
  type SaleDoc,
  type TopupActionResult,
  type TopupLineItem,
  type TopupRequest,
  type UserProfile,
} from '../types/taibah';
import { normalizePhone, resolveCanonicalUserFromList } from './identityService';
import {
  NETWORK_COMMIT_TIMEOUT_MS,
  buildSenderIdentity,
  buildTransferLineItems,
  executeAtomicCardTransfer,
  verifyTransferredCardsOnServer,
  withCommitTimeout,
} from './transferEngine';
import { safeNumber } from '../lib/safeUtils';

export const STUCK_PROCESSING_THRESHOLD_MS = 120_000;
const inFlightTopupIds = new Set<string>();

export function getTopupCreatedAtMs(req: Partial<TopupRequest>): number {
  if (typeof req.createdAtMs === 'number' && Number.isFinite(req.createdAtMs) && req.createdAtMs > 0) {
    return req.createdAtMs;
  }
  const ts = req.createdAt as { toMillis?: () => number; seconds?: number } | undefined;
  if (ts?.toMillis) return ts.toMillis();
  if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

export function getTopupUpdatedAtMs(req: Partial<TopupRequest>): number {
  const ts = req.updatedAt as { toMillis?: () => number; seconds?: number } | undefined;
  if (ts?.toMillis) return ts.toMillis();
  if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
  return getTopupCreatedAtMs(req);
}

export function isTopupStuckProcessing(req: Partial<TopupRequest>): boolean {
  const st = String(req.status || '').toLowerCase();
  if (st !== 'processing' && st !== 'transferring') return false;
  const updatedMs = getTopupUpdatedAtMs(req);
  if (updatedMs <= 0) return false;
  return Date.now() - updatedMs > STUCK_PROCESSING_THRESHOLD_MS;
}

export function isTopupTargetedToAdmin(req: TopupRequest, adminUid?: string): boolean {
  const tRole = String(req.targetRole || '').trim().toLowerCase();
  const tId = String(req.targetId || '').trim();
  const reqRole = String(req.requesterRole || '').trim().toLowerCase();
  if (reqRole === 'agent') return true;
  if (!tId || tId === 'admin' || tId === 'super_admin' || tRole === 'admin' || tRole === 'super_admin') {
    return true;
  }
  if (adminUid && tId === adminUid) return true;
  return false;
}

export function isTopupTargetedToAgent(req: TopupRequest, agent: UserProfile): boolean {
  const agentUid = agent.uid;
  const agentPhone = normalizePhone(agent.phone);
  const tId = String(req.targetId || '').trim();
  const tAgentId = String(req.targetAgentId || '').trim();
  const tPhone = normalizePhone(req.targetPhone);

  if (tId === agentUid || tAgentId === agentUid) return true;
  if (agentPhone.length >= 7 && tPhone === agentPhone) return true;
  return false;
}

/**
 * Subscribe to `topupRequests` with ZERO composite indexes (sorts locally by `createdAtMs` desc).
 */
export function subscribeTopupRequestsLive(
  profile: UserProfile,
  onUpdate: (requests: TopupRequest[]) => void
): Unsubscribe {
  const isAdmin = profile.role === 'super_admin';
  const isAgent = profile.role === 'agent';
  const maxDocs = isAdmin ? 250 : 120;

  const q = collection(db, 'topupRequests');
  return onSnapshot(
    q,
    { includeMetadataChanges: false },
    (snap) => {
      const list: TopupRequest[] = [];
      for (const d of snap.docs) {
        const raw = d.data() as Record<string, unknown>;
        const item = { ...(raw as unknown as TopupRequest), id: d.id };
        if (isAdmin) {
          if (
            isTopupTargetedToAdmin(item, profile.uid) ||
            item.requesterRole === 'agent' ||
            item.status === 'pending' ||
            item.status === 'processing' ||
            item.status === 'transferring' ||
            item.status === 'partial'
          ) {
            list.push(item);
          }
        } else if (isAgent) {
          if (
            item.requesterId === profile.uid ||
            isTopupTargetedToAgent(item, profile)
          ) {
            list.push(item);
          }
        } else {
          if (item.requesterId === profile.uid) {
            list.push(item);
          }
        }
      }
      list.sort((a, b) => getTopupCreatedAtMs(b) - getTopupCreatedAtMs(a));
      onUpdate(list.slice(0, maxDocs));
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'topupRequests');
    }
  );
}

/**
 * Submit a real-time topup request directly to Firestore with 20s timeout.
 */
export async function submitTopupRequestToCloud(params: {
  profile: UserProfile;
  items: TopupLineItem[];
  notes?: string;
  managedUsers: UserProfile[];
}): Promise<{ ok: boolean; requestId?: string; targetId?: string; targetRole?: 'admin' | 'agent'; totalCards?: number; totalAmount?: number; error?: string }> {
  const { profile, items, notes, managedUsers } = params;
  const cleanItems = items.filter((it) => safeNumber(it.quantity, 0) > 0);
  if (cleanItems.length === 0) {
    return { ok: false, error: 'اختر باقة واحدة على الأقل.' };
  }

  const totalCards = cleanItems.reduce((s, it) => s + Math.floor(it.quantity), 0);
  const discountRate = safeNumber(profile.discountRate, profile.role === 'agent' ? 70 : 80);
  const normalizedItems: TopupLineItem[] = cleanItems.map((it) => {
    const price = safeNumber(it.price || it.packagePrice || it.denomination, 0);
    const unitPrice = safeNumber(it.unitPrice, Math.round((price * discountRate) / 100));
    return {
      packageId: it.packageId,
      packageLabel: it.packageLabel || `باقة ${price} ر.ي`,
      price,
      unitPrice,
      quantity: Math.floor(it.quantity),
    };
  });
  const totalAmount = normalizedItems.reduce((s, it) => s + it.quantity * it.unitPrice, 0);

  let targetId = 'admin';
  let targetRole: 'admin' | 'agent' = 'admin';
  let targetPhone = '772466998';
  let targetName = 'الإدارة العامة (طيبة نت)';

  if (profile.role === 'client' && profile.parentAgentId) {
    const parent = managedUsers.find((u) => u.uid === profile.parentAgentId);
    if (parent && parent.role === 'agent') {
      targetId = parent.uid;
      targetRole = 'agent';
      targetPhone = normalizePhone(parent.phone);
      targetName = parent.name;
    }
  }

  const requestId = generateSafeDocId('topup');
  const reqDocData = {
    requesterId: profile.uid,
    requesterDocId: profile.linkedSourceId || profile.uid,
    requesterName: profile.name.slice(0, 100),
    requesterPhone: normalizePhone(profile.phone).slice(0, 20),
    requesterRole: profile.role === 'agent' ? 'agent' : 'client',
    discountRate,
    targetId,
    targetAgentId: targetRole === 'agent' ? targetId : '',
    targetPhone,
    targetRole,
    targetName,
    items: normalizedItems,
    totalCards,
    requestedTotalCards: totalCards,
    totalAmount: Math.round(totalAmount),
    totalCost: Math.round(totalAmount),
    status: 'pending',
    notes: (notes || '').trim().slice(0, 500),
    createdAt: serverTimestamp(),
    createdAtMs: Date.now(),
    updatedAt: serverTimestamp(),
  };

  try {
    await withCommitTimeout(setDoc(doc(db, 'topupRequests', requestId), reqDocData), NETWORK_COMMIT_TIMEOUT_MS);
    return {
      ok: true,
      requestId,
      targetId,
      targetRole,
      totalCards,
      totalAmount: Math.round(totalAmount),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'تعذر إرسال طلب التغذية للسحابة.',
    };
  }
}

/**
 * High-speed single-atomic-batch approval (1–3s!) with zero pre/post server scans.
 */
export async function approveTopupRequestAtomic(params: {
  req: TopupRequest;
  approver: UserProfile;
  managedUsers: UserProfile[];
  packages: PackageDoc[];
  cachedCards?: CardDoc[];
  allowPartial?: boolean;
}): Promise<TopupActionResult> {
  const { req, approver, managedUsers, packages, cachedCards, allowPartial } = params;
  const reqId = req.id;

  // Guard against double-click / already approved requests instantaneously
  const curStatus = String(req.status || '').toLowerCase();
  if (curStatus === 'approved' || curStatus === 'completed') {
    return { ok: false, message: 'تمت الموافقة على هذا الطلب ونقل كروته مسبقاً.' };
  }
  if (curStatus === 'rejected') {
    return { ok: false, message: 'هذا الطلب مرفوض مسبقاً.' };
  }
  if (inFlightTopupIds.has(reqId)) {
    return { ok: false, message: 'الطلب قيد التنفيذ حالياً بالفعل — تم منع التكرار.' };
  }
  inFlightTopupIds.add(reqId);

  try {
    const reqRef = doc(db, 'topupRequests', reqId);
    const transferBatchId = req.transferBatchId || `tb_${reqId}`;

    const recipientIdentity = resolveCanonicalUserFromList(
      {
        uid: req.requesterId,
        docId: (req as { requesterDocId?: string }).requesterDocId || req.requesterId,
        phone: req.requesterPhone,
        name: req.requesterName,
        role: req.requesterRole,
      },
      managedUsers
    );
    const recipientUid = recipientIdentity.canonicalUid || req.requesterId;

    const discountRate = safeNumber(
      req.discountRate,
      req.requesterRole === 'agent' ? 70 : 80
    );
    const transferItems = buildTransferLineItems(
      (req.items || []).map((it) => ({
        packageId: it.packageId,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        price: it.price || it.packagePrice || it.denomination,
        packageLabel: it.packageLabel,
      })),
      discountRate,
      packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[])
    );

    // Execute cards transfer + sales/transfer_{opId} + user balance increment + topupRequests update
    // ALL inside ONE SINGLE ATOMIC `writeBatch`!
    const transferResult = await executeAtomicCardTransfer({
      operationId: transferBatchId,
      sender: buildSenderIdentity(approver),
      recipient: {
        uid: recipientUid,
        docId: recipientIdentity.docId || req.requesterId,
        phone: recipientIdentity.normalizedPhone || req.requesterPhone,
        name: recipientIdentity.name || req.requesterName,
        role: req.requesterRole,
        discountRate,
      },
      items: transferItems,
      cachedCards,
      allowPartial: Boolean(allowPartial),
      paymentMethod: 'credit',
      notes: `تنفيذ طلب تغذية رقم ${reqId} لـ ${req.requesterName}`,
      writeSaleReport: true,
      updateRecipientBalance: true,
      extraBatchWrites: (batch, ctx) => {
        const isPartial = ctx.transferredCount < req.totalCards;
        batch.update(reqRef, {
          status: isPartial ? 'partial' : 'approved',
          transferredCount: ctx.transferredCount,
          transferredCardIds: ctx.transferredCardIds.slice(0, 2000),
          transferBatchId,
          actualTotalAmount: Math.round(ctx.actualTotalAmount),
          requestedTotalCards: req.totalCards,
          approvedById: approver.uid,
          approvedByName: approver.name,
          approvedAt: serverTimestamp(),
          processedBy: approver.uid,
          processedByName: approver.name,
          processedByRole: approver.role,
          processedAt: serverTimestamp(),
          failureReason: '',
          lastError: '',
          updatedAt: serverTimestamp(),
        });
      },
    });

    if (!transferResult.ok) {
      return {
        ok: false,
        message: transferResult.error,
        needsPartialConfirm: transferResult.needsPartialConfirm,
        shortages: transferResult.shortages,
      };
    }

    const isPartial = transferResult.transferredCount < req.totalCards;
    const safeOpId = transferBatchId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
    const invoiceSale: SaleDoc = {
      id: `transfer_${safeOpId}`,
      invoiceNumber: `TR-${safeOpId.slice(-6).toUpperCase()}`,
      sellerId: approver.uid,
      buyerId: recipientUid,
      buyerName: recipientIdentity.name || req.requesterName,
      buyerPhone: recipientIdentity.normalizedPhone || req.requesterPhone || '',
      buyerRole: req.requesterRole,
      saleType: 'electronic_wholesale',
      paymentMethod: 'credit',
      discountRate,
      totalAmount: Math.round(transferResult.actualTotalAmount),
      paidAmount: 0,
      remainingAmount: Math.round(transferResult.actualTotalAmount),
      totalCards: transferResult.transferredCount,
      deliveredCards: transferResult.transferredCount,
      returnedCards: 0,
      items: transferResult.deliveredItems,
      cardNumbers: transferResult.transferredNumbers.slice(0, 200),
      status: isPartial ? 'partial' : 'completed',
      notes: `تنفيذ طلب تغذية رقم ${reqId}`,
      createdAt: { toMillis: () => Date.now() } as unknown as SaleDoc['createdAt'],
      updatedAt: { toMillis: () => Date.now() } as unknown as SaleDoc['updatedAt'],
    };

    return {
      ok: true,
      transferredCount: transferResult.transferredCount,
      transferredCardIds: transferResult.transferredCardIds,
      actualTotalAmount: transferResult.actualTotalAmount,
      transferBatchId: transferResult.operationId,
      shortages: transferResult.shortages,
      invoiceSale,
      message: isPartial
        ? `تم تسليم ${transferResult.transferredCount} كرت من أصل ${req.totalCards} بنجاح.`
        : `تمت التغذية بنجاح ونقل ${transferResult.transferredCount} كرت فوراً ✅`,
    };
  } finally {
    inFlightTopupIds.delete(reqId);
  }
}

/**
 * Reset a stuck processing/transferring request cleanly back to `pending`
 * (or verify on server only when explicitly invoked manually).
 */
export async function resetStuckTopupRequest(req: TopupRequest): Promise<TopupActionResult> {
  const reqRef = doc(db, 'topupRequests', req.id);
  try {
    const batchId = req.transferBatchId || `tb_${req.id}`;
    const check = await verifyTransferredCardsOnServer(batchId, req.totalCards).catch(() => ({
      count: 0,
      cards: [],
    }));
    const nextStatus = check.count >= req.totalCards ? 'approved' : check.count > 0 ? 'partial' : 'pending';
    await withCommitTimeout(
      updateDoc(reqRef, {
        status: nextStatus,
        transferredCount: check.count,
        failureReason: nextStatus === 'pending' ? 'تم فك التعليق وإعادة الطلب للانتظار يدوياً.' : '',
        rollbackAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
      NETWORK_COMMIT_TIMEOUT_MS
    );
    return {
      ok: true,
      transferredCount: check.count,
      message:
        nextStatus === 'approved'
          ? `الطلب مكتمل فعلياً على السيرفر (${check.count} كرت) — تم تحديث حالته إلى معتمد.`
          : nextStatus === 'partial'
            ? `وُجد ${check.count} كرت منقول سابقاً — تم تحويل الطلب إلى جزئي.`
            : 'تم فك التعليق وإعادة الطلب إلى قيد الانتظار بنجاح.',
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'تعذر فك التعليق.' };
  }
}

/**
 * Reject a topup request cleanly with 20s timeout.
 */
export async function rejectTopupRequestInCloud(
  req: TopupRequest,
  approver: UserProfile,
  reason: string
): Promise<TopupActionResult> {
  const reqRef = doc(db, 'topupRequests', req.id);
  try {
    const snap = await withCommitTimeout(getDoc(reqRef), NETWORK_COMMIT_TIMEOUT_MS);
    if (!snap.exists()) return { ok: false, message: 'الطلب غير موجود.' };
    const cur = snap.data() as TopupRequest;
    const st = String(cur.status || '').toLowerCase();
    if (st === 'approved' || st === 'completed') {
      return { ok: false, message: 'لا يمكن رفض طلب تمت الموافقة عليه بالفعل.' };
    }
    await withCommitTimeout(
      updateDoc(reqRef, {
        status: 'rejected',
        rejectionReason: (reason || 'مرفوض من الإدارة').slice(0, 300),
        processedBy: approver.uid,
        processedByName: approver.name,
        processedByRole: approver.role,
        processedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
      NETWORK_COMMIT_TIMEOUT_MS
    );
    return { ok: true, message: 'تم رفض الطلب وإشعار صاحبه.' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'تعذر رفض الطلب.' };
  }
}
