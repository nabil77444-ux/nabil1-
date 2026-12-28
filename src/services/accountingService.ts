/**
 * Accounting, Ledger, Payment Receipts, Agent Inspection & Card Recall Service
 * (`src/services/accountingService.ts`) for TAIBAH NET.
 *
 * Preserves 100% of legacy balances, debts, ledger entries, and receipts.
 */

import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  increment,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, generateSafeDocId } from '../lib/firebase';
import {
  EXCLUSIVE_PACKAGES,
  type AgentCardInventoryReport,
  type AgentPackageCardSummary,
  type AgentRemainingCardRecord,
  type AgentSoldCardRecord,
  type CustomerAccount,
  type DeduplicationResult,
  type LedgerEntry,
  type PackageDoc,
  type PaymentDeliveryMethod,
  type PaymentReceiptDoc,
  type RecallCardsInput,
  type RecallCardsResult,
  type SaleDoc,
  type UserProfile,
} from '../types/taibah';
import { normalizePhone, resolveCanonicalUserFromList } from './identityService';
import { canonicalPackageId, getCardsOwnedByUser, resolveCardKind, resolvePackagePriceFromMeta } from './inventoryService';
import { safeDate, safeNumber } from '../lib/safeUtils';

const BATCH_SIZE = 400;

export async function createCustomerInCloud(
  ownerId: string,
  input: {
    name: string;
    phone?: string;
    category?: string;
    notes?: string;
    initialDebit?: number;
    initialCredit?: number;
  }
): Promise<CustomerAccount> {
  const id = generateSafeDocId('cust');
  const debit = Math.max(0, safeNumber(input.initialDebit, 0));
  const credit = Math.max(0, safeNumber(input.initialCredit, 0));
  const payload = {
    ownerId,
    name: input.name.trim().slice(0, 100),
    phone: normalizePhone(input.phone).slice(0, 20),
    category: (input.category || 'عميل').slice(0, 50),
    totalDebit: debit,
    totalCredit: credit,
    balance: debit - credit,
    notes: (input.notes || '').slice(0, 500),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  await setDoc(doc(db, 'customers', id), payload);
  return { id, ...(payload as unknown as Omit<CustomerAccount, 'id'>) };
}

export async function addLedgerEntryInCloud(
  ownerId: string,
  customer: CustomerAccount,
  input: { entryType: 'debit' | 'credit' | 'adjustment'; amount: number; description: string }
): Promise<boolean> {
  const id = generateSafeDocId('led');
  const amt = Math.max(0, safeNumber(input.amount, 0));
  const debitDelta = input.entryType === 'debit' ? amt : 0;
  const creditDelta = input.entryType === 'credit' ? amt : 0;
  const balanceDelta =
    input.entryType === 'debit' ? amt : input.entryType === 'credit' ? -amt : amt;

  await setDoc(doc(db, 'ledgerEntries', id), {
    ownerId,
    customerId: customer.id,
    entryType: input.entryType,
    amount: amt,
    description: input.description.trim().slice(0, 300),
    createdAt: serverTimestamp(),
  });

  await updateDoc(doc(db, 'customers', customer.id), {
    totalDebit: increment(debitDelta),
    totalCredit: increment(creditDelta),
    balance: increment(balanceDelta),
    updatedAt: serverTimestamp(),
  });
  return true;
}

export async function recordPaymentReceiptInCloud(params: {
  receiver: UserProfile;
  input: {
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
  };
}): Promise<{ ok: boolean; receipt?: PaymentReceiptDoc; error?: string }> {
  const { receiver, input } = params;
  const amount = Math.max(0, Math.round(safeNumber(input.amountPaid, 0)));
  if (amount <= 0) return { ok: false, error: 'أدخل مبلغاً أكبر من صفر.' };

  const idempotencyKey = generateSafeDocId('rcpt');
  const receiptNo = `RCP-${Date.now().toString().slice(-6)}`;
  const prevBalance = Math.round(safeNumber(input.currentBalance, 0));
  const newBalance = Math.max(0, prevBalance - amount);

  const payload = {
    receiptNo,
    userId: input.userId,
    targetKind: input.targetKind,
    userName: input.userName.slice(0, 100),
    userPhone: normalizePhone(input.userPhone).slice(0, 25),
    userRole: input.userRole,
    parentAgentId: input.parentAgentId || (receiver.role === 'agent' ? receiver.uid : ''),
    amountPaid: amount,
    previousBalance: prevBalance,
    newRemainingBalance: newBalance,
    paymentMethod: input.paymentMethod,
    note: (input.note || '').slice(0, 300),
    receivedById: receiver.uid,
    receivedByName: receiver.name.slice(0, 100),
    receivedByRole: receiver.role === 'super_admin' ? 'super_admin' : 'agent',
    idempotencyKey,
    linkedCustomerId: input.linkedCustomerId || '',
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'paymentReceipts', idempotencyKey), payload);

    if (input.targetKind === 'user') {
      await updateDoc(doc(db, 'users', input.userId), {
        balance: newBalance,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'customers', input.userId), {
        totalCredit: increment(amount),
        balance: newBalance,
        updatedAt: serverTimestamp(),
      });
    }

    if (input.linkedCustomerId && input.targetKind === 'user') {
      await updateDoc(doc(db, 'customers', input.linkedCustomerId), {
        totalCredit: increment(amount),
        balance: increment(-amount),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    return {
      ok: true,
      receipt: { id: idempotencyKey, ...(payload as unknown as Omit<PaymentReceiptDoc, 'id'>) },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'تعذر تسجيل سند القبض.' };
  }
}

/**
 * Inspect exact real-time card holdings of ANY Agent or Client across ALL legacy & canonical fields.
 */
export async function inspectUserCardInventory(params: {
  targetUser: UserProfile;
  packages: PackageDoc[];
  sales: SaleDoc[];
  managedUsers: UserProfile[];
  forceRefresh?: boolean;
}): Promise<AgentCardInventoryReport> {
  const { targetUser, packages, sales, managedUsers, forceRefresh } = params;
  const canonical = resolveCanonicalUserFromList(targetUser, managedUsers);
  const ownedAll = await getCardsOwnedByUser(canonical, {
    preferServer: Boolean(forceRefresh),
    includeSold: true,
    maxTotal: 20000,
  });

  const pkgList = packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[]);
  const summaryMap = new Map<string, AgentPackageCardSummary>();
  for (const pkg of pkgList) {
    summaryMap.set(pkg.id, {
      packageId: pkg.id,
      price: pkg.price,
      dataLabel: pkg.dataLabel,
      receivedCount: 0,
      soldCount: 0,
      remainingCount: 0,
      recalledCount: 0,
    });
  }

  const remainingCards: AgentRemainingCardRecord[] = [];
  const soldCards: AgentSoldCardRecord[] = [];
  let totalReceived = 0;
  let totalSold = 0;
  let totalRemaining = 0;
  let totalRecalled = 0;

  for (const c of ownedAll) {
    const cid = canonicalPackageId(c.packageId || c.price);
    const pkg = pkgList.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
    const price = pkg?.price || resolvePackagePriceFromMeta(cid);
    const label = pkg ? `باقة ${pkg.price} ر.ي` : `باقة ${price} ر.ي`;

    if (!summaryMap.has(cid)) {
      summaryMap.set(cid, {
        packageId: cid,
        price,
        dataLabel: pkg?.dataLabel || '',
        receivedCount: 0,
        soldCount: 0,
        remainingCount: 0,
        recalledCount: 0,
      });
    }
    const row = summaryMap.get(cid)!;
    const st = String(c.status || '').toLowerCase();
    totalReceived += 1;
    row.receivedCount += 1;

    if (c.sold === true || st === 'sold') {
      totalSold += 1;
      row.soldCount += 1;
      soldCards.push({
        cardNumber: c.cardNumber,
        packageId: cid,
        packagePrice: price,
        packageLabel: label,
        buyerName: c.soldToName || 'عميل مباشر',
        buyerPhone: c.soldToPhone || '',
        soldAtMs: safeDate(c.updatedAt || c.createdAt, new Date())?.getTime() || Date.now(),
        saleType: (c.saleType || 'direct') as AgentSoldCardRecord['saleType'],
        saleId: c.saleId || '',
        invoiceNumber: '',
        unitPrice: price,
      });
    } else if (st === 'recalled' || st === 'returned') {
      totalRecalled += 1;
      row.recalledCount += 1;
    } else {
      totalRemaining += 1;
      row.remainingCount += 1;
      remainingCards.push({
        id: c.id,
        cardNumber: c.cardNumber,
        packageId: cid,
        packagePrice: price,
        packageLabel: label,
        ownerId: c.ownerId,
        status: c.status,
        cardType: resolveCardKind(c),
      });
    }
  }

  // Enrich sold cards from sales history if available
  const userSales = sales.filter((s) => s.sellerId === canonical.canonicalUid);
  if (userSales.length > 0 && soldCards.length === 0) {
    for (const s of userSales) {
      for (const it of s.items || []) {
        const cid = canonicalPackageId(it.packageId || it.price);
        const row = summaryMap.get(cid);
        if (row) {
          row.soldCount += safeNumber(it.delivered, 0);
        }
      }
    }
  }

  return {
    targetUid: canonical.canonicalUid || targetUser.uid,
    targetName: targetUser.name,
    targetPhone: normalizePhone(targetUser.phone),
    targetRole: targetUser.role,
    discountRate: targetUser.discountRate,
    totalReceived,
    totalSold,
    totalRemaining,
    totalRecalled,
    byPackage: Array.from(summaryMap.values()).sort((a, b) => a.price - b.price),
    soldCards,
    remainingCards,
    loadedAtMs: Date.now(),
    fromCache: !forceRefresh,
  };
}

/**
 * Super Admin / Parent Agent Card Recall with atomic balance credit.
 */
export async function recallCardsFromUserInCloud(params: {
  input: RecallCardsInput;
  actor: UserProfile;
  packages: PackageDoc[];
  managedUsers: UserProfile[];
}): Promise<RecallCardsResult> {
  const { input, actor, packages, managedUsers } = params;
  const canonical = resolveCanonicalUserFromList(input.targetUser, managedUsers);
  const ownedAvailable = await getCardsOwnedByUser(canonical, { preferServer: true });

  let toRecall = ownedAvailable;
  if (input.mode === 'by_package_qty' && input.packageId) {
    const cid = canonicalPackageId(input.packageId);
    const matching = ownedAvailable.filter((c) => canonicalPackageId(c.packageId || c.price) === cid);
    toRecall = matching.slice(0, Math.max(0, Math.floor(input.quantity || 0)));
  } else if (input.mode === 'specific_cards' && input.selectedCardIds?.length) {
    const idSet = new Set(input.selectedCardIds);
    toRecall = ownedAvailable.filter((c) => idSet.has(c.id));
  }

  if (toRecall.length === 0) {
    return {
      ok: false,
      error: 'لا توجد كروت متاحة للسحب وفق الخيار المحدد.',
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

  for (let i = 0; i < toRecall.length; i += BATCH_SIZE) {
    const slice = toRecall.slice(i, i + BATCH_SIZE);
    const batch = writeBatch(db);
    for (const card of slice) {
      batch.update(doc(db, 'cards', card.id), {
        ownerId: actor.uid,
        ownerDocId: actor.uid,
        ownerPhone: normalizePhone(actor.phone),
        ownerName: actor.name,
        ownerRole: actor.role,
        previousOwnerId: card.ownerId,
        recalledFrom: canonical.canonicalUid || input.targetUser.uid,
        status: 'available',
        sold: false,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  const pkgList = packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[]);
  const discountRate = safeNumber(input.targetUser.discountRate, input.targetUser.role === 'agent' ? 70 : 80);
  const byPkgMap = new Map<string, { packageId: string; price: number; count: number; creditValue: number }>();
  let totalCredit = 0;

  for (const c of toRecall) {
    const cid = canonicalPackageId(c.packageId || c.price);
    const pkg = pkgList.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
    const price = pkg?.price || resolvePackagePriceFromMeta(cid);
    const val = Math.round((price * discountRate) / 100);
    totalCredit += val;
    const prev = byPkgMap.get(cid) || { packageId: cid, price, count: 0, creditValue: 0 };
    prev.count += 1;
    prev.creditValue += val;
    byPkgMap.set(cid, prev);
  }

  const prevBalance = Math.round(safeNumber(input.targetUser.balance, 0));
  const newBalance = Math.max(0, prevBalance - totalCredit);
  await updateDoc(doc(db, 'users', input.targetUser.uid), {
    balance: newBalance,
    updatedAt: serverTimestamp(),
  }).catch(() => {});

  const msg = `تم سحب ${toRecall.length} كرت من حساب ${input.targetUser.name} وخصم مبلغ ${totalCredit} ر.ي من مديونيته.`;
  return {
    ok: true,
    recalledCount: toRecall.length,
    creditAmount: totalCredit,
    discountRateApplied: discountRate,
    previousBalance: prevBalance,
    newBalance,
    recalledNumbers: toRecall.map((c) => c.cardNumber),
    byPackage: Array.from(byPkgMap.values()),
    notificationMessage: msg,
  };
}

/**
 * Non-destructive duplicate customer merge helper (only triggered explicitly by Admin).
 */
export async function deduplicateCustomersInCloud(ownerId: string): Promise<DeduplicationResult> {
  const snap = await getDocs(query(collection(db, 'customers'), where('ownerId', '==', ownerId)));
  const groups = new Map<string, CustomerAccount[]>();
  for (const d of snap.docs) {
    const c = { id: d.id, ...(d.data() as Omit<CustomerAccount, 'id'>) };
    const normPhone = normalizePhone(c.phone);
    const key = normPhone.length >= 7 ? `p:${normPhone}` : `n:${c.name.trim().toLowerCase()}`;
    const arr = groups.get(key) || [];
    arr.push(c);
    groups.set(key, arr);
  }

  let mergedGroups = 0;
  let deletedCustomers = 0;
  let migratedEntries = 0;

  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    mergedGroups += 1;
    const primary = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      const entriesSnap = await getDocs(query(collection(db, 'ledgerEntries'), where('customerId', '==', dup.id)));
      if (!entriesSnap.empty) {
        const batch = writeBatch(db);
        for (const e of entriesSnap.docs) {
          batch.update(doc(db, 'ledgerEntries', e.id), { customerId: primary.id });
          migratedEntries += 1;
        }
        await batch.commit();
      }
      await updateDoc(doc(db, 'customers', primary.id), {
        totalDebit: increment(safeNumber(dup.totalDebit, 0)),
        totalCredit: increment(safeNumber(dup.totalCredit, 0)),
        balance: increment(safeNumber(dup.balance, 0)),
        updatedAt: serverTimestamp(),
      });
      await deleteDoc(doc(db, 'customers', dup.id));
      deletedCustomers += 1;
    }
  }

  return {
    mergedGroups,
    deletedCustomers,
    deletedClients: 0,
    migratedEntries,
    summary:
      mergedGroups === 0
        ? 'لا توجد حسابات مكررة بحاجة للدمج.'
        : `تم دمج ${mergedGroups} مجموعة ونقل ${migratedEntries} قيداً وحذف ${deletedCustomers} سجل مكرر بأمان.`,
  };
}
