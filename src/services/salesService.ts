/**
 * Sales & Wholesale Service (`src/services/salesService.ts`)
 * for TAIBAH NET.
 *
 * Handles:
 *  - Direct Sale (POS) with atomic anti-double-sale batch commit
 *  - Electronic Wholesale & Paper Invoices
 *  - Partial delivery (`deliverPartialCards`)
 *  - Returns (`processSaleReturn`)
 *  - Update & Delete sale records
 */

import {
  collection,
  deleteDoc,
  doc,
  getDocsFromServer,
  increment,
  limit,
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
  type CardDoc,
  type PackageDoc,
  type SaleDoc,
  type SaleLineItem,
  type UserProfile,
} from '../types/taibah';
import { buildSenderIdentity, executeAtomicCardTransfer, buildTransferLineItems } from './transferEngine';
import {
  canonicalPackageId,
  fetchAdminPackageAvailableCards,
  getAvailableCardsForPackage,
  getCardsOwnedByUser,
  resolvePackagePriceFromMeta,
} from './inventoryService';
import { normalizePhone, resolveCanonicalUserFromList } from './identityService';
import { safeNumber } from '../lib/safeUtils';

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

const BATCH_SIZE = 400;

export async function executeSaleInCloud(params: {
  input: SaleExecutionInput;
  seller: UserProfile;
  packages: PackageDoc[];
  cachedCards: CardDoc[];
  managedUsers: UserProfile[];
}): Promise<{ ok: boolean; sale?: SaleDoc; error?: string }> {
  const { input, seller, packages, cachedCards, managedUsers } = params;
  const activeItems = input.items.filter((it) => safeNumber(it.quantity, 0) > 0);
  if (activeItems.length === 0) {
    return { ok: false, error: 'يرجى تحديد كمية لباقة واحدة على الأقل.' };
  }

  const saleId = generateSafeDocId('sale');
  const invoiceNumber = `INV-${Date.now().toString().slice(-6)}`;
  const isWholesaleTransfer =
    input.saleType === 'electronic_wholesale' &&
    Boolean(input.buyerId) &&
    (input.buyerRole === 'agent' || input.buyerRole === 'client');

  const pkgList = packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[]);

  // Wholesale electronic transfer directly to registered Agent/Client uses Zero-Phantom Transfer Engine!
  if (isWholesaleTransfer) {
    const deliverItems = activeItems
      .map((it) => {
        const deliverQty =
          it.deliverNow !== undefined ? Math.max(0, Math.min(it.quantity, Math.floor(it.deliverNow))) : Math.floor(it.quantity);
        return { packageId: it.packageId, quantity: deliverQty };
      })
      .filter((it) => it.quantity > 0);

    const recipientIdentity = resolveCanonicalUserFromList(
      {
        uid: input.buyerId,
        phone: input.buyerPhone,
        name: input.buyerName,
        role: input.buyerRole,
      },
      managedUsers
    );

    let transferredMap = new Map<string, string[]>();
    if (deliverItems.length > 0) {
      const trItems = buildTransferLineItems(deliverItems, input.discountRate, pkgList);
      const tr = await executeAtomicCardTransfer({
        operationId: saleId,
        sender: buildSenderIdentity(seller),
        recipient: {
          uid: recipientIdentity.canonicalUid || input.buyerId!,
          docId: recipientIdentity.docId || input.buyerId!,
          phone: recipientIdentity.normalizedPhone || input.buyerPhone,
          name: recipientIdentity.name || input.buyerName,
          role: input.buyerRole as 'agent' | 'client',
          discountRate: input.discountRate,
        },
        items: trItems,
        allowPartial: false,
        paymentMethod: input.paymentMethod,
        notes: input.notes || `فاتورة جملة ${invoiceNumber}`,
        writeSaleReport: false,
      });
      if (!tr.ok) {
        return { ok: false, error: tr.error || 'فشل نقل الكروت للمستلم.' };
      }
      for (const dItem of tr.deliveredItems) {
        transferredMap.set(dItem.packageId, dItem.cardNumbers);
      }
    }

    const lineItems: SaleLineItem[] = activeItems.map((it) => {
      const cid = canonicalPackageId(it.packageId);
      const pkg = pkgList.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
      const price = pkg?.price || resolvePackagePriceFromMeta(cid);
      const unitPrice = Math.round((price * Math.max(0, Math.min(100, input.discountRate))) / 100);
      const deliveredNums = transferredMap.get(cid) || [];
      return {
        packageId: cid,
        packageLabel: pkg ? `باقة ${pkg.price} ر.ي` : `باقة ${price} ر.ي`,
        price,
        unitPrice,
        quantity: Math.floor(it.quantity),
        delivered: deliveredNums.length,
        returned: 0,
        cardNumbers: deliveredNums.slice(0, 200),
      };
    });

    const totalCards = lineItems.reduce((s, it) => s + it.quantity, 0);
    const deliveredCards = lineItems.reduce((s, it) => s + it.delivered, 0);
    const totalAmount = lineItems.reduce((s, it) => s + it.quantity * it.unitPrice, 0);
    const paidAmount =
      input.paymentMethod === 'cash'
        ? totalAmount
        : input.paymentMethod === 'credit'
          ? 0
          : Math.max(0, Math.min(totalAmount, Math.round(input.paidAmount)));
    const remainingAmount = Math.max(0, totalAmount - paidAmount);
    const status: SaleDoc['status'] = deliveredCards >= totalCards ? 'completed' : 'partial';

    const saleDocPayload = {
      invoiceNumber,
      sellerId: seller.uid,
      buyerId: recipientIdentity.canonicalUid || input.buyerId || '',
      buyerName: input.buyerName.trim().slice(0, 100),
      buyerPhone: normalizePhone(input.buyerPhone).slice(0, 20),
      buyerRole: input.buyerRole,
      saleType: input.saleType,
      paymentMethod: input.paymentMethod,
      discountRate: input.discountRate,
      totalAmount,
      paidAmount,
      remainingAmount,
      totalCards,
      deliveredCards,
      returnedCards: 0,
      items: lineItems,
      cardNumbers: lineItems.flatMap((l) => l.cardNumbers).slice(0, 200),
      status,
      notes: (input.notes || '').slice(0, 500),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(doc(db, 'sales', saleId), saleDocPayload);

    if (remainingAmount > 0 && input.buyerId) {
      await updateDoc(doc(db, 'users', recipientIdentity.canonicalUid || input.buyerId), {
        balance: increment(remainingAmount),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    return { ok: true, sale: { id: saleId, ...(saleDocPayload as unknown as Omit<SaleDoc, 'id'>) } };
  }

  // Direct POS Sale OR Paper Invoice
  const isPaper = input.saleType === 'paper_invoice';
  const senderIdentity = buildSenderIdentity(seller);
  let poolSource: CardDoc[] = [...cachedCards];

  // Ensure server-fresh cards if local cache is short on any requested package
  const needsFresh = activeItems.some((it) => {
    const qty = it.deliverNow !== undefined ? it.deliverNow : it.quantity;
    if (qty <= 0) return false;
    const avail = getAvailableCardsForPackage(poolSource, senderIdentity, it.packageId, {
      allowPaper: isPaper,
    });
    return avail.length < qty;
  });

  if (needsFresh) {
    if (senderIdentity.isAdmin) {
      const chunks = await Promise.all(
        activeItems.map((it) =>
          fetchAdminPackageAvailableCards(it.packageId, {
            maxPerPackage: Math.min(10000, Math.max(2500, it.quantity + 200)),
            preferServer: true,
          })
        )
      );
      const map = new Map<string, CardDoc>(poolSource.map((c) => [c.id, c]));
      for (const list of chunks) for (const c of list) map.set(c.id, c);
      poolSource = Array.from(map.values());
    } else {
      const freshOwned = await getCardsOwnedByUser(senderIdentity, { preferServer: true });
      const map = new Map<string, CardDoc>(poolSource.map((c) => [c.id, c]));
      for (const c of freshOwned) map.set(c.id, c);
      poolSource = Array.from(map.values());
    }
  }

  const lineItems: SaleLineItem[] = [];
  const cardsToMarkSold: CardDoc[] = [];
  const usedIds = new Set<string>();

  for (const it of activeItems) {
    const cid = canonicalPackageId(it.packageId);
    const pkg = pkgList.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
    const price = pkg?.price || resolvePackagePriceFromMeta(cid);
    const unitPrice = Math.round((price * Math.max(0, Math.min(100, input.discountRate))) / 100);
    const deliverQty =
      it.deliverNow !== undefined
        ? Math.max(0, Math.min(it.quantity, Math.floor(it.deliverNow)))
        : Math.floor(it.quantity);

    let picked: CardDoc[] = [];
    if (!isPaper && deliverQty > 0) {
      const available = getAvailableCardsForPackage(poolSource, senderIdentity, cid, {
        allowPaper: false,
      }).filter((c) => !usedIds.has(c.id));
      if (available.length < deliverQty) {
        return {
          ok: false,
          error: `المخزون غير كافٍ — المتوفر لباقة ${price} ر.ي هو ${available.length} كرت والمطلوب تسليمه ${deliverQty}.`,
        };
      }
      picked = available.slice(0, deliverQty);
      for (const c of picked) {
        usedIds.add(c.id);
        cardsToMarkSold.push(c);
      }
    }

    lineItems.push({
      packageId: cid,
      packageLabel: pkg ? `باقة ${pkg.price} ر.ي` : `باقة ${price} ر.ي`,
      price,
      unitPrice,
      quantity: Math.floor(it.quantity),
      delivered: isPaper ? deliverQty : picked.length,
      returned: 0,
      cardNumbers: picked.slice(0, 200).map((c) => c.cardNumber),
    });
  }

  // Mark cards as sold atomically in batches of 400
  for (let i = 0; i < cardsToMarkSold.length; i += BATCH_SIZE) {
    const slice = cardsToMarkSold.slice(i, i + BATCH_SIZE);
    const batch = writeBatch(db);
    for (const card of slice) {
      batch.update(doc(db, 'cards', card.id), {
        status: 'sold',
        sold: true,
        saleId,
        saleType: input.saleType,
        soldTo: input.buyerId || normalizePhone(input.buyerPhone) || 'consumer',
        soldToName: input.buyerName.trim().slice(0, 100),
        soldToPhone: normalizePhone(input.buyerPhone).slice(0, 20),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  const totalCards = lineItems.reduce((s, l) => s + l.quantity, 0);
  const deliveredCards = lineItems.reduce((s, l) => s + l.delivered, 0);
  const totalAmount = lineItems.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const paidAmount =
    input.paymentMethod === 'cash'
      ? totalAmount
      : input.paymentMethod === 'credit'
        ? 0
        : Math.max(0, Math.min(totalAmount, Math.round(input.paidAmount)));
  const remainingAmount = Math.max(0, totalAmount - paidAmount);
  const status: SaleDoc['status'] = deliveredCards >= totalCards ? 'completed' : 'partial';

  const saleDocPayload = {
    invoiceNumber,
    sellerId: seller.uid,
    buyerId: input.buyerId || '',
    buyerName: input.buyerName.trim().slice(0, 100),
    buyerPhone: normalizePhone(input.buyerPhone).slice(0, 20),
    buyerRole: input.buyerRole,
    saleType: input.saleType,
    paymentMethod: input.paymentMethod,
    discountRate: input.discountRate,
    totalAmount,
    paidAmount,
    remainingAmount,
    totalCards,
    deliveredCards,
    returnedCards: 0,
    items: lineItems,
    cardNumbers: cardsToMarkSold.slice(0, 200).map((c) => c.cardNumber),
    status,
    notes: (input.notes || '').slice(0, 500),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'sales', saleId), saleDocPayload);

  return {
    ok: true,
    sale: { id: saleId, ...(saleDocPayload as unknown as Omit<SaleDoc, 'id'>) },
  };
}

export async function deliverPartialCardsInCloud(params: {
  sale: SaleDoc;
  packageId: string;
  countToDeliver: number;
  seller: UserProfile;
  packages: PackageDoc[];
  managedUsers: UserProfile[];
}): Promise<{ ok: boolean; cardNumbers: string[]; error?: string }> {
  const { sale, packageId, countToDeliver, seller, packages, managedUsers } = params;
  const cid = canonicalPackageId(packageId);
  const qty = Math.max(0, Math.floor(countToDeliver));
  if (qty <= 0) return { ok: false, cardNumbers: [], error: 'الكمية غير صالحة.' };

  const sender = buildSenderIdentity(seller);
  let deliveredNumbers: string[] = [];

  if (sale.saleType === 'electronic_wholesale' && sale.buyerId) {
    const recipient = resolveCanonicalUserFromList(
      { uid: sale.buyerId, phone: sale.buyerPhone, name: sale.buyerName, role: sale.buyerRole || 'client' },
      managedUsers
    );
    const opId = `${sale.id}_part_${Date.now()}`;
    const trItems = buildTransferLineItems(
      [{ packageId: cid, quantity: qty }],
      sale.discountRate || 80,
      packages
    );
    const tr = await executeAtomicCardTransfer({
      operationId: opId,
      sender,
      recipient: {
        uid: recipient.canonicalUid || sale.buyerId,
        docId: recipient.docId || sale.buyerId,
        phone: recipient.normalizedPhone || sale.buyerPhone,
        name: recipient.name || sale.buyerName,
        role: recipient.role === 'agent' ? 'agent' : 'client',
        discountRate: sale.discountRate || 80,
      },
      items: trItems,
      allowPartial: false,
      writeSaleReport: false,
    });
    if (!tr.ok) return { ok: false, cardNumbers: [], error: tr.error };
    deliveredNumbers = tr.transferredNumbers;
  } else {
    const pool = sender.isAdmin
      ? await fetchAdminPackageAvailableCards(cid, { maxPerPackage: Math.max(2000, qty + 100), preferServer: true })
      : await getCardsOwnedByUser(sender, { preferServer: true });
    const avail = getAvailableCardsForPackage(pool, sender, cid);
    if (avail.length < qty) {
      return {
        ok: false,
        cardNumbers: [],
        error: `المخزون غير كافٍ — المتوفر ${avail.length} كرت والمطلوب تسليمه ${qty}.`,
      };
    }
    const picked = avail.slice(0, qty);
    for (let i = 0; i < picked.length; i += BATCH_SIZE) {
      const slice = picked.slice(i, i + BATCH_SIZE);
      const batch = writeBatch(db);
      for (const c of slice) {
        batch.update(doc(db, 'cards', c.id), {
          status: 'sold',
          sold: true,
          saleId: sale.id,
          soldToName: sale.buyerName,
          soldToPhone: normalizePhone(sale.buyerPhone),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
    deliveredNumbers = picked.map((c) => c.cardNumber);
  }

  const nextItems = (sale.items || []).map((it) => {
    if (canonicalPackageId(it.packageId) !== cid) return it;
    return {
      ...it,
      delivered: safeNumber(it.delivered, 0) + deliveredNumbers.length,
      cardNumbers: [...(it.cardNumbers || []), ...deliveredNumbers].slice(0, 200),
    };
  });
  const totalDelivered = nextItems.reduce((s, it) => s + safeNumber(it.delivered, 0), 0);
  const nextStatus: SaleDoc['status'] = totalDelivered >= sale.totalCards ? 'completed' : 'partial';

  await updateDoc(doc(db, 'sales', sale.id), {
    items: nextItems,
    deliveredCards: totalDelivered,
    cardNumbers: [...(sale.cardNumbers || []), ...deliveredNumbers].slice(0, 200),
    status: nextStatus,
    updatedAt: serverTimestamp(),
  });

  return { ok: true, cardNumbers: deliveredNumbers };
}

export async function processSaleReturnInCloud(
  sale: SaleDoc,
  packageId: string,
  returnQty: number,
  seller: UserProfile
): Promise<boolean> {
  const cid = canonicalPackageId(packageId);
  const qty = Math.max(0, Math.floor(returnQty));
  if (qty <= 0) return false;

  const qCards = query(
    collection(db, 'cards'),
    where('saleId', '==', sale.id),
    where('packageId', '==', cid),
    limit(qty)
  );
  const snap = await getDocsFromServer(qCards);
  if (!snap.empty) {
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.update(doc(db, 'cards', d.id), {
        status: 'available',
        sold: false,
        ownerId: seller.uid,
        ownerName: seller.name,
        ownerRole: seller.role,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  const nextItems = (sale.items || []).map((it) => {
    if (canonicalPackageId(it.packageId) !== cid) return it;
    return {
      ...it,
      returned: safeNumber(it.returned, 0) + qty,
    };
  });
  const totalReturned = nextItems.reduce((s, it) => s + safeNumber(it.returned, 0), 0);
  await updateDoc(doc(db, 'sales', sale.id), {
    items: nextItems,
    returnedCards: totalReturned,
    status: totalReturned >= sale.totalCards ? 'returned' : sale.status,
    updatedAt: serverTimestamp(),
  });
  return true;
}

export async function updateSaleRecordInCloud(
  saleId: string,
  updates: Partial<
    Pick<
      SaleDoc,
      'buyerName' | 'buyerPhone' | 'paidAmount' | 'remainingAmount' | 'realizedProfit' | 'paymentMethod' | 'notes' | 'status'
    >
  >
): Promise<void> {
  await updateDoc(doc(db, 'sales', saleId), {
    ...updates,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteSaleRecordInCloud(saleId: string): Promise<void> {
  await deleteDoc(doc(db, 'sales', saleId));
}
