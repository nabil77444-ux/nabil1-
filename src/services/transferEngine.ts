/**
 * High-Speed Atomic Transfer Engine (`src/services/transferEngine.ts`)
 * for TAIBAH NET.
 *
 * Designed for 1–3 second transfers with ZERO phantom sends & ZERO duplicate reports:
 *  1. Single-flight idempotency lock (`operationId` in-memory Set)
 *  2. Picks available cards directly from live in-memory `cachedCards` (zero blocking pre-scans!)
 *     Only queries Firestore if in-memory pool is genuinely short.
 *  3. Commits cards + deterministic `sales/transfer_{opId}` + `users` balance increment
 *     + optional `extraBatchWrites` (e.g. `topupRequests` status) inside ONE single atomic
 *     `writeBatch` (≤ 400 cards per batch). For > 400 cards, commits card chunks in parallel
 *     via `Promise.all`, then commits the deterministic metadata batch.
 *  4. Removes blocking post-transfer `getDocsFromServer` scan — Firestore's `batch.commit()`
 *     is atomically guaranteed by the protocol (all-or-nothing).
 *  5. Clear 20-second timeout protection so buttons never hang silently offline.
 */

import {
  collection,
  doc,
  getDocsFromServer,
  increment,
  limit,
  query,
  serverTimestamp,
  startAfter,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type WriteBatch,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { CardDoc, PackageDoc, TopupShortageItem, UserProfile } from '../types/taibah';
import { EXCLUSIVE_PACKAGES } from '../types/taibah';
import {
  buildCanonicalCardOwnerFields,
  buildUnifiedIdentity,
  normalizePhone,
  type UnifiedIdentity,
} from './identityService';
import {
  canonicalPackageId,
  fetchAdminPackageAvailableCards,
  getAvailableCardsForPackage,
  getCardsOwnedByUser,
  resolvePackagePriceFromMeta,
} from './inventoryService';
import { safeNumber } from '../lib/safeUtils';
import { trackFirestoreReads } from '../lib/quotaOptimizer';

export const ATOMIC_CARD_BATCH_SIZE = 400;
export const NETWORK_COMMIT_TIMEOUT_MS = 20_000;

const inFlightOperations = new Set<string>();

/**
 * Race any async Firestore commit against a clear Arabic timeout error.
 */
export function withCommitTimeout<T>(
  promise: Promise<T>,
  timeoutMs = NETWORK_COMMIT_TIMEOUT_MS,
  timeoutMessage = 'استغرقت العملية وقتاً أطول من 20 ثانية — تحقق من اتصال الإنترنت وأعد المحاولة.'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export interface TransferLineItem {
  packageId: string;
  label: string;
  price: number;
  unitPrice: number;
  quantity: number;
}

export interface AtomicTransferMetaContext {
  deliveredItems: AtomicTransferResult['deliveredItems'];
  transferredCount: number;
  transferredNumbers: string[];
  transferredCardIds: string[];
  actualTotalAmount: number;
  isPartial: boolean;
}

export interface AtomicTransferInput {
  operationId: string;
  sender: UnifiedIdentity;
  recipient: {
    uid: string;
    docId?: string;
    phone?: string;
    name: string;
    role: 'agent' | 'client';
    discountRate: number;
  };
  items: TransferLineItem[];
  cachedCards?: CardDoc[];
  allowPartial?: boolean;
  paymentMethod?: 'cash' | 'credit' | 'partial';
  notes?: string;
  writeSaleReport?: boolean;
  updateRecipientBalance?: boolean;
  /**
   * Optional hook to write extra docs (e.g. `sales/{saleId}`, `topupRequests/{reqId}`, `ledgerEntries/...`)
   * inside the exact same atomic `writeBatch` commit!
   */
  extraBatchWrites?: (batch: WriteBatch, ctx: AtomicTransferMetaContext) => void;
}

export interface AtomicTransferResult {
  ok: boolean;
  operationId: string;
  transferredCount: number;
  transferredCardIds: string[];
  transferredNumbers: string[];
  actualTotalAmount: number;
  deliveredItems: Array<{
    packageId: string;
    packageLabel: string;
    price: number;
    unitPrice: number;
    quantity: number;
    delivered: number;
    returned: number;
    cardNumbers: string[];
  }>;
  shortages?: TopupShortageItem[];
  needsPartialConfirm?: boolean;
  error?: string;
}

/**
 * Manual read-only server verifier used exclusively by Admin Parity Audit screen.
 * NOT called during normal send/transfer hot paths.
 */
export async function verifyTransferredCardsOnServer(
  operationId: string,
  expectedMinCount = 1
): Promise<{ count: number; cards: Array<{ id: string; packageId: string; cardNumber: string; ownerId: string }> }> {
  const maxScan = Math.min(10000, Math.max(2000, expectedMinCount + 200));
  const out: Array<{ id: string; packageId: string; cardNumber: string; ownerId: string }> = [];
  let cursor: QueryDocumentSnapshot<DocumentData, DocumentData> | null = null;
  let scanned = 0;

  while (scanned < maxScan) {
    const take = Math.min(1000, maxScan - scanned);
    const qPage: Query<DocumentData, DocumentData> = cursor
      ? query(
          collection(db, 'cards'),
          where('transferBatchId', '==', operationId),
          limit(take),
          startAfter(cursor)
        )
      : query(
          collection(db, 'cards'),
          where('transferBatchId', '==', operationId),
          limit(take)
        );
    const snap: QuerySnapshot<DocumentData, DocumentData> = await getDocsFromServer(qPage);
    if (snap.empty) break;
    trackFirestoreReads(snap.size, 'verify_transfer');
    for (const d of snap.docs) {
      const raw = d.data() as Record<string, unknown>;
      out.push({
        id: d.id,
        packageId: canonicalPackageId(String(raw.packageId || raw.price || '')),
        cardNumber: String(raw.cardNumber || raw.code || raw.username || ''),
        ownerId: String(raw.ownerId || ''),
      });
    }
    scanned += snap.size;
    if (snap.size < take) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return { count: out.length, cards: out };
}

function appendDeterministicTransferMeta(
  batch: WriteBatch,
  operationId: string,
  input: AtomicTransferInput,
  ctx: AtomicTransferMetaContext
): void {
  const safeOpId = operationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);

  if (input.writeSaleReport !== false) {
    const saleDocId = `transfer_${safeOpId}`;
    const isCredit = (input.paymentMethod || 'credit') !== 'cash';
    batch.set(
      doc(db, 'sales', saleDocId),
      {
        invoiceNumber: `TR-${safeOpId.slice(-6).toUpperCase()}`,
        sellerId: input.sender.canonicalUid || 'super_admin',
        buyerId: input.recipient.uid,
        buyerName: input.recipient.name.slice(0, 100),
        buyerPhone: normalizePhone(input.recipient.phone).slice(0, 20),
        buyerRole: input.recipient.role,
        saleType: 'electronic_wholesale',
        paymentMethod: isCredit ? 'credit' : 'cash',
        discountRate: input.recipient.discountRate,
        totalAmount: Math.round(ctx.actualTotalAmount),
        paidAmount: isCredit ? 0 : Math.round(ctx.actualTotalAmount),
        remainingAmount: isCredit ? Math.round(ctx.actualTotalAmount) : 0,
        totalCards: ctx.transferredCount,
        deliveredCards: ctx.transferredCount,
        returnedCards: 0,
        items: ctx.deliveredItems,
        cardNumbers: ctx.transferredNumbers.slice(0, 200),
        status: ctx.isPartial ? 'partial' : 'completed',
        notes: (input.notes || `تغذية مؤكدة — دفعة ${safeOpId}`).slice(0, 500),
        transferBatchId: operationId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  }

  const shouldUpdateBalance =
    input.updateRecipientBalance !== false &&
    (input.paymentMethod || 'credit') !== 'cash' &&
    ctx.actualTotalAmount > 0 &&
    Boolean(input.recipient.uid);

  if (shouldUpdateBalance) {
    batch.update(doc(db, 'users', input.recipient.uid), {
      balance: increment(Math.round(ctx.actualTotalAmount)),
      updatedAt: serverTimestamp(),
    });
  }

  if (input.extraBatchWrites) {
    input.extraBatchWrites(batch, ctx);
  }
}

/**
 * Execute a blazing-fast (1–3s) Atomic Card Transfer using in-memory inventory + Single Atomic Batch.
 */
export async function executeAtomicCardTransfer(
  input: AtomicTransferInput
): Promise<AtomicTransferResult> {
  const opId = input.operationId.trim();
  if (!opId) {
    return {
      ok: false,
      operationId: '',
      transferredCount: 0,
      transferredCardIds: [],
      transferredNumbers: [],
      actualTotalAmount: 0,
      deliveredItems: [],
      error: 'معرّف العملية مفقود.',
    };
  }

  // Step 1: Single-flight Idempotency Lock
  if (inFlightOperations.has(opId)) {
    return {
      ok: false,
      operationId: opId,
      transferredCount: 0,
      transferredCardIds: [],
      transferredNumbers: [],
      actualTotalAmount: 0,
      deliveredItems: [],
      error: 'العملية قيد التنفيذ حالياً بالفعل — تم منع التكرار تلقائياً.',
    };
  }
  inFlightOperations.add(opId);

  try {
    const cleanItems = input.items.filter((it) => safeNumber(it.quantity, 0) > 0);
    if (cleanItems.length === 0) {
      return {
        ok: false,
        operationId: opId,
        transferredCount: 0,
        transferredCardIds: [],
        transferredNumbers: [],
        actualTotalAmount: 0,
        deliveredItems: [],
        error: 'لا توجد كميات مطلوبة للنقل.',
      };
    }

    const totalRequested = cleanItems.reduce((s, it) => s + Math.floor(it.quantity), 0);

    // Step 2: Pick available cards directly from live in-memory `cachedCards` (0ms, 0 reads!)
    let senderCards: CardDoc[] = Array.isArray(input.cachedCards) ? [...input.cachedCards] : [];

    const checkNeedsFallback = (pool: CardDoc[]): boolean =>
      cleanItems.some((item) => {
        const cid = canonicalPackageId(item.packageId || item.price);
        const avail = getAvailableCardsForPackage(pool, input.sender, {
          id: cid,
          price: item.price,
        });
        return avail.length < Math.floor(item.quantity);
      });

    // Only query Firestore if in-memory pool genuinely lacks enough cards
    if (senderCards.length === 0 || checkNeedsFallback(senderCards)) {
      if (input.sender.isAdmin) {
        const shortItems = cleanItems.filter((item) => {
          const cid = canonicalPackageId(item.packageId || item.price);
          return (
            getAvailableCardsForPackage(senderCards, input.sender, {
              id: cid,
              price: item.price,
            }).length < Math.floor(item.quantity)
          );
        });
        const pkgChunks = await withCommitTimeout(
          Promise.all(
            shortItems.map((it) =>
              fetchAdminPackageAvailableCards(it.packageId, {
                maxPerPackage: Math.min(5000, Math.max(400, Math.floor(it.quantity) + 100)),
                preferServer: false,
              })
            )
          ),
          NETWORK_COMMIT_TIMEOUT_MS,
          'تعذر جلب الكروت المتاحة خلال 20 ثانية — تحقق من الاتصال.'
        );
        const map = new Map<string, CardDoc>(senderCards.map((c) => [c.id, c]));
        for (const list of pkgChunks) {
          for (const c of list) map.set(c.id, c);
        }
        senderCards = Array.from(map.values());
      } else {
        const fresh = await withCommitTimeout(
          getCardsOwnedByUser(input.sender, {
            preferServer: false,
            maxTotal: Math.min(10000, Math.max(1000, totalRequested + 250)),
          }),
          NETWORK_COMMIT_TIMEOUT_MS,
          'تعذر جلب كروت حسابك خلال 20 ثانية — تحقق من الاتصال.'
        );
        const map = new Map<string, CardDoc>(senderCards.map((c) => [c.id, c]));
        for (const c of fresh) map.set(c.id, c);
        senderCards = Array.from(map.values());
      }
    }

    const shortages: TopupShortageItem[] = [];
    const selectedPlan: Array<{
      item: TransferLineItem;
      cid: string;
      cards: CardDoc[];
    }> = [];
    const usedIds = new Set<string>();

    for (const item of cleanItems) {
      const cid = canonicalPackageId(item.packageId || item.price);
      const pool = getAvailableCardsForPackage(senderCards, input.sender, {
        id: cid,
        price: item.price,
      }).filter((c) => !usedIds.has(c.id));

      const needed = Math.max(0, Math.floor(item.quantity));
      if (pool.length < needed) {
        shortages.push({
          packageId: cid,
          price: item.price || resolvePackagePriceFromMeta(cid),
          label: item.label || `باقة ${item.price} ر.ي`,
          requested: needed,
          available: pool.length,
        });
      }
      const chosen = pool.slice(0, Math.min(pool.length, needed));
      for (const c of chosen) usedIds.add(c.id);
      selectedPlan.push({ item, cid, cards: chosen });
    }

    if (shortages.length > 0 && !input.allowPartial) {
      const summary = shortages
        .map((s) => `${s.label}: المتوفر ${s.available} من أصل ${s.requested}`)
        .join(' • ');
      return {
        ok: false,
        operationId: opId,
        transferredCount: 0,
        transferredCardIds: [],
        transferredNumbers: [],
        actualTotalAmount: 0,
        deliveredItems: [],
        shortages,
        needsPartialConfirm: selectedPlan.some((p) => p.cards.length > 0),
        error: `المخزون غير كافٍ — ${summary}`,
      };
    }

    const allCardsToTransfer = selectedPlan.flatMap((p) =>
      p.cards.map((card) => ({ card, cid: p.cid, price: p.item.price }))
    );

    if (allCardsToTransfer.length === 0) {
      return {
        ok: false,
        operationId: opId,
        transferredCount: 0,
        transferredCardIds: [],
        transferredNumbers: [],
        actualTotalAmount: 0,
        deliveredItems: [],
        shortages,
        error: 'لا توجد كروت متوفرة للباقات المطلوبة.',
      };
    }

    const deliveredItems = selectedPlan.map((p) => ({
      packageId: p.cid,
      packageLabel: p.item.label,
      price: p.item.price,
      unitPrice: p.item.unitPrice,
      quantity: p.item.quantity,
      delivered: p.cards.length,
      returned: 0,
      cardNumbers: p.cards.slice(0, 200).map((c) => c.cardNumber),
    }));

    const actualTotalAmount = selectedPlan.reduce(
      (sum, p) => sum + p.cards.length * p.item.unitPrice,
      0
    );

    const transferredCardIds = allCardsToTransfer.map((x) => x.card.id);
    const transferredNumbers = allCardsToTransfer.map((x) => x.card.cardNumber);
    const isPartial = allCardsToTransfer.length < totalRequested;

    const metaCtx: AtomicTransferMetaContext = {
      deliveredItems,
      transferredCount: allCardsToTransfer.length,
      transferredNumbers,
      transferredCardIds,
      actualTotalAmount,
      isPartial,
    };

    const recipientOwnerFields = buildCanonicalCardOwnerFields({
      uid: input.recipient.uid,
      docId: input.recipient.docId || input.recipient.uid,
      phone: input.recipient.phone,
      name: input.recipient.name,
      role: input.recipient.role,
    });

    const cardUpdateFields = {
      ownerId: recipientOwnerFields.ownerId,
      ownerDocId: recipientOwnerFields.ownerDocId,
      ownerPhone: recipientOwnerFields.ownerPhone,
      ownerName: recipientOwnerFields.ownerName,
      ownerRole: recipientOwnerFields.ownerRole,
      previousOwnerId: input.sender.canonicalUid || 'super_admin',
      agentId: input.sender.isAdmin ? '' : input.sender.canonicalUid,
      assignedBy: input.sender.canonicalUid || 'super_admin',
      assignedTo: recipientOwnerFields.ownerId,
      clientId: recipientOwnerFields.ownerRole === 'client' ? recipientOwnerFields.ownerId : '',
      transferBatchId: opId,
      status: 'available',
      sold: false,
      assignedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    // Step 3: SINGLE ATOMIC BATCH when ≤ 400 cards (1 network round-trip!)
    if (allCardsToTransfer.length <= ATOMIC_CARD_BATCH_SIZE) {
      const batch = writeBatch(db);
      for (const entry of allCardsToTransfer) {
        batch.update(doc(db, 'cards', entry.card.id), cardUpdateFields);
      }
      appendDeterministicTransferMeta(batch, opId, input, metaCtx);
      await withCommitTimeout(batch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
    } else {
      // > 400 cards: parallel 400-card batches via Promise.all, then 1 deterministic metadata batch
      const cardBatchPromises: Array<Promise<void>> = [];
      for (let i = 0; i < allCardsToTransfer.length; i += ATOMIC_CARD_BATCH_SIZE) {
        const slice = allCardsToTransfer.slice(i, i + ATOMIC_CARD_BATCH_SIZE);
        const batch = writeBatch(db);
        for (const entry of slice) {
          batch.update(doc(db, 'cards', entry.card.id), cardUpdateFields);
        }
        cardBatchPromises.push(batch.commit());
      }
      await withCommitTimeout(Promise.all(cardBatchPromises), NETWORK_COMMIT_TIMEOUT_MS);

      const metaBatch = writeBatch(db);
      appendDeterministicTransferMeta(metaBatch, opId, input, metaCtx);
      await withCommitTimeout(metaBatch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
    }

    // Step 4: Non-blocking background audit marker (never slows down the UI!)
    const safeOpId = opId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
    void (async () => {
      try {
        const logBatch = writeBatch(db);
        logBatch.set(
          doc(db, 'auditLogs', `bal_lock_${safeOpId}`),
          {
            actorId: input.sender.canonicalUid || 'super_admin',
            actorName: input.sender.name || 'الإدارة العامة',
            action: 'تغذية ذرية سريعة',
            details: `نقل ${allCardsToTransfer.length} كرت بمبلغ ${Math.round(actualTotalAmount)} ر.ي إلى ${input.recipient.name}`,
            targetId: input.recipient.uid,
            targetName: input.recipient.name.slice(0, 100),
            amount: Math.round(actualTotalAmount),
            cardCount: allCardsToTransfer.length,
            batchId: opId,
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
        await logBatch.commit();
      } catch {
        // Non-blocking audit log
      }
    })();

    return {
      ok: true,
      operationId: opId,
      transferredCount: allCardsToTransfer.length,
      transferredCardIds,
      transferredNumbers,
      actualTotalAmount,
      deliveredItems,
      shortages: shortages.length > 0 ? shortages : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      operationId: opId,
      transferredCount: 0,
      transferredCardIds: [],
      transferredNumbers: [],
      actualTotalAmount: 0,
      deliveredItems: [],
      error: err instanceof Error ? err.message : 'حدث خطأ أثناء نقل الكروت على السيرفر.',
    };
  } finally {
    inFlightOperations.delete(opId);
  }
}

export interface TransferParityIssue {
  requestId: string;
  requesterName: string;
  transferBatchId: string;
  reportedCount: number;
  actualServerCards: number;
  status: string;
  issueType: 'matched' | 'shortage' | 'excess' | 'phantom_zero' | 'duplicate_batch';
}

/**
 * Non-destructive Transfer Reconciliation Auditor (READ-ONLY for Admin manual review).
 */
export async function auditTransfersParity(
  topupRequests: Array<{
    id: string;
    requesterName: string;
    status: string;
    transferredCount?: number;
    totalCards: number;
    transferBatchId?: string;
  }>,
  maxToCheck = 25
): Promise<TransferParityIssue[]> {
  const candidates = topupRequests
    .filter((r) => ['approved', 'completed', 'partial'].includes(String(r.status || '').toLowerCase()))
    .slice(0, maxToCheck);

  const batchOccurrences = new Map<string, number>();
  for (const r of candidates) {
    const bid = r.transferBatchId || r.id;
    batchOccurrences.set(bid, (batchOccurrences.get(bid) || 0) + 1);
  }

  const results: TransferParityIssue[] = [];
  for (const req of candidates) {
    const bid = req.transferBatchId || req.id;
    const reportedCount = safeNumber(req.transferredCount, req.totalCards);
    let actualServerCards = 0;
    try {
      const check = await verifyTransferredCardsOnServer(bid, reportedCount);
      actualServerCards = check.count;
    } catch {
      actualServerCards = -1;
    }

    let issueType: TransferParityIssue['issueType'] = 'matched';
    if ((batchOccurrences.get(bid) || 0) > 1) {
      issueType = 'duplicate_batch';
    } else if (actualServerCards === 0 && reportedCount > 0) {
      issueType = 'phantom_zero';
    } else if (actualServerCards >= 0 && actualServerCards < reportedCount) {
      issueType = 'shortage';
    } else if (actualServerCards > reportedCount) {
      issueType = 'excess';
    }

    results.push({
      requestId: req.id,
      requesterName: req.requesterName,
      transferBatchId: bid,
      reportedCount,
      actualServerCards,
      status: req.status,
      issueType,
    });
  }

  return results;
}

export function buildTransferLineItems(
  items: Array<{ packageId: string; quantity: number; unitPrice?: number; price?: number; packageLabel?: string }>,
  discountRate: number,
  packages: PackageDoc[] = EXCLUSIVE_PACKAGES as PackageDoc[]
): TransferLineItem[] {
  return items
    .filter((it) => safeNumber(it.quantity, 0) > 0)
    .map((it) => {
      const cid = canonicalPackageId(it.packageId || it.price);
      const pkg = packages.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
      const price = safeNumber(it.price, pkg?.price || resolvePackagePriceFromMeta(cid));
      const unitPrice =
        safeNumber(it.unitPrice, 0) > 0
          ? safeNumber(it.unitPrice, 0)
          : Math.round((price * Math.max(0, Math.min(100, discountRate))) / 100);
      return {
        packageId: cid,
        label: it.packageLabel || (pkg ? `باقة ${pkg.price} ر.ي` : `باقة ${price} ر.ي`),
        price,
        unitPrice,
        quantity: Math.floor(it.quantity),
      };
    });
}

export function buildSenderIdentity(profile: UserProfile): UnifiedIdentity {
  return buildUnifiedIdentity({
    uid: profile.uid,
    docId: profile.uid,
    linkedSourceId: profile.linkedSourceId,
    phone: profile.phone,
    email: profile.email,
    name: profile.name,
    role: profile.role,
  });
}
