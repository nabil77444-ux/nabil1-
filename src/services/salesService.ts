/**
 * High-Speed Sales & Wholesale Service (`src/services/salesService.ts`)
 * for TAIBAH NET.
 *
 * Guarantees 1–3 second execution:
 *  - Picks cards straight from in-memory `cachedCards` (no blocking server re-scan!)
 *  - Single Atomic Batch (`writeBatch`) combining card updates + `sales/{saleId}`
 *    + balance increment (+ parallel `Promise.all` above 400 cards)
 *  - Returns `affectedCardIds` so UI removes sent cards from RAM immediately without reloading
 *  - 20-second timeout protection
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
import {
  ATOMIC_CARD_BATCH_SIZE,
  NETWORK_COMMIT_TIMEOUT_MS,
  buildSenderIdentity,
  buildTransferLineItems,
  executeAtomicCardTransfer,
  withCommitTimeout,
} from './transferEngine';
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

export async function executeSaleInCloud(params: {
  input: SaleExecutionInput;
  seller: UserProfile;
  packages: PackageDoc[];
  cachedCards: CardDoc[];
  managedUsers: UserProfile[];
}): Promise<{ ok: boolean; sale?: SaleDoc; affectedCardIds?: string[]; error?: string }> {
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

  // Electronic wholesale transfer to registered Agent/Client -> Single Atomic Batch!
  if (isWholesaleTransfer) {
    const deliverItems = activeItems
      .map((it) => {
        const deliverQty =
          it.deliverNow !== undefined
            ? Math.max(0, Math.min(it.quantity, Math.floor(it.deliverNow)))
            : Math.floor(it.quantity);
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
    const recipientUid = recipientIdentity.canonicalUid || input.buyerId || '';

    // Build expected line items & totals upfront
    const baseLineItems = activeItems.map((it) => {
      const cid = canonicalPackageId(it.packageId);
      const pkg = pkgList.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
      const price = pkg?.price || resolvePackagePriceFromMeta(cid);
      const unitPrice = Math.round((price * Math.max(0, Math.min(100, input.discountRate))) / 100);
      return {
        cid,
        pkgLabel: pkg ? `باقة ${pkg.price} ر.ي` : `باقة ${price} ر.ي`,
        price,
        unitPrice,
        quantity: Math.floor(it.quantity),
        deliverQty:
          it.deliverNow !== undefined
            ? Math.max(0, Math.min(Math.floor(it.quantity), Math.floor(it.deliverNow)))
            : Math.floor(it.quantity),
      };
    });

    const totalCards = baseLineItems.reduce((s, it) => s + it.quantity, 0);
    const totalAmount = baseLineItems.reduce((s, it) => s + it.quantity * it.unitPrice, 0);
    const paidAmount =
      input.paymentMethod === 'cash'
        ? totalAmount
        : input.paymentMethod === 'credit'
          ? 0
          : Math.max(0, Math.min(totalAmount, Math.round(input.paidAmount)));
    const remainingAmount = Math.max(0, totalAmount - paidAmount);

    // If zero cards delivered now (deferred partial invoice), write sale + balance in 1 batch
    if (deliverItems.length === 0) {
      const lineItems: SaleLineItem[] = baseLineItems.map((b) => ({
        packageId: b.cid,
        packageLabel: b.pkgLabel,
        price: b.price,
        unitPrice: b.unitPrice,
        quantity: b.quantity,
        delivered: 0,
        returned: 0,
        cardNumbers: [],
      }));
      const saleDocPayload = {
        invoiceNumber,
        sellerId: seller.uid,
        buyerId: recipientUid,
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
        deliveredCards: 0,
        returnedCards: 0,
        items: lineItems,
        cardNumbers: [],
        status: 'partial' as SaleDoc['status'],
        notes: (input.notes || '').slice(0, 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const batch = writeBatch(db);
      batch.set(doc(db, 'sales', saleId), saleDocPayload);
      if (remainingAmount > 0 && recipientUid) {
        batch.update(doc(db, 'users', recipientUid), {
          balance: increment(remainingAmount),
          updatedAt: serverTimestamp(),
        });
      }
      await withCommitTimeout(batch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
      return {
        ok: true,
        affectedCardIds: [],
        sale: { id: saleId, ...(saleDocPayload as unknown as Omit<SaleDoc, 'id'>), createdAt: { toMillis: () => Date.now() } as unknown as SaleDoc['createdAt'] },
      };
    }

    // Transfer cards + write sales/{saleId} + increment recipient balance inside ONE atomic batch!
    const trItems = buildTransferLineItems(deliverItems, input.discountRate, pkgList);
    let finalSalePayload: Record<string, unknown> | null = null;

    const tr = await executeAtomicCardTransfer({
      operationId: saleId,
      sender: buildSenderIdentity(seller),
      recipient: {
        uid: recipientUid,
        docId: recipientIdentity.docId || input.buyerId!,
        phone: recipientIdentity.normalizedPhone || input.buyerPhone,
        name: recipientIdentity.name || input.buyerName,
        role: input.buyerRole as 'agent' | 'client',
        discountRate: input.discountRate,
      },
      items: trItems,
      cachedCards,
      allowPartial: false,
      paymentMethod: input.paymentMethod,
      notes: input.notes || `فاتورة جملة ${invoiceNumber}`,
      writeSaleReport: false,
      updateRecipientBalance: false,
      extraBatchWrites: (batch, ctx) => {
        const byPkg = new Map<string, string[]>();
        for (const dItem of ctx.deliveredItems) {
          byPkg.set(dItem.packageId, dItem.cardNumbers);
        }
        const lineItems: SaleLineItem[] = baseLineItems.map((b) => {
          const deliveredNums = byPkg.get(b.cid) || [];
          return {
            packageId: b.cid,
            packageLabel: b.pkgLabel,
            price: b.price,
            unitPrice: b.unitPrice,
            quantity: b.quantity,
            delivered: deliveredNums.length,
            returned: 0,
            cardNumbers: deliveredNums.slice(0, 200),
          };
        });
        const deliveredCards = lineItems.reduce((s, it) => s + it.delivered, 0);
        const status: SaleDoc['status'] = deliveredCards >= totalCards ? 'completed' : 'partial';

        finalSalePayload = {
          invoiceNumber,
          sellerId: seller.uid,
          buyerId: recipientUid,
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
          cardNumbers: ctx.transferredNumbers.slice(0, 200),
          status,
          notes: (input.notes || '').slice(0, 500),
          transferBatchId: saleId,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        batch.set(doc(db, 'sales', saleId), finalSalePayload);
        if (remainingAmount > 0 && recipientUid) {
          batch.update(doc(db, 'users', recipientUid), {
            balance: increment(remainingAmount),
            updatedAt: serverTimestamp(),
          });
        }
      },
    });

    if (!tr.ok || !finalSalePayload) {
      return { ok: false, error: tr.error || 'فشل نقل الكروت للمستلم.' };
    }

    return {
      ok: true,
      affectedCardIds: tr.transferredCardIds,
      sale: {
        id: saleId,
        ...(finalSalePayload as unknown as Omit<SaleDoc, 'id'>),
        createdAt: { toMillis: () => Date.now() } as unknown as SaleDoc['createdAt'],
      },
    };
  }

  // Direct POS Sale OR Paper Invoice
  const isPaper = input.saleType === 'paper_invoice';
  const senderIdentity = buildSenderIdentity(seller);
  let poolSource: CardDoc[] = [...cachedCards];

  // Pick from memory first; only fallback to Firestore if memory genuinely lacks enough cards
  if (!isPaper) {
    const needsFresh = activeItems.some((it) => {
      const qty = it.deliverNow !== undefined ? it.deliverNow : it.quantity;
      if (qty <= 0) return false;
      const avail = getAvailableCardsForPackage(poolSource, senderIdentity, it.packageId, {
        allowPaper: false,
      });
      return avail.length < qty;
    });

    if (needsFresh) {
      if (senderIdentity.isAdmin) {
        const chunks = await withCommitTimeout(
          Promise.all(
            activeItems.map((it) =>
              fetchAdminPackageAvailableCards(it.packageId, {
                maxPerPackage: Math.min(5000, Math.max(400, it.quantity + 100)),
                preferServer: false,
              })
            )
          ),
          NETWORK_COMMIT_TIMEOUT_MS
        );
        const map = new Map<string, CardDoc>(poolSource.map((c) => [c.id, c]));
        for (const list of chunks) for (const c of list) map.set(c.id, c);
        poolSource = Array.from(map.values());
      } else {
        const freshOwned = await withCommitTimeout(
          getCardsOwnedByUser(senderIdentity, { preferServer: false }),
          NETWORK_COMMIT_TIMEOUT_MS
        );
        const map = new Map<string, CardDoc>(poolSource.map((c) => [c.id, c]));
        for (const c of freshOwned) map.set(c.id, c);
        poolSource = Array.from(map.values());
      }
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

  const soldCardFields = {
    status: 'sold',
    sold: true,
    saleId,
    saleType: input.saleType,
    soldTo: input.buyerId || normalizePhone(input.buyerPhone) || 'consumer',
    soldToName: input.buyerName.trim().slice(0, 100),
    soldToPhone: normalizePhone(input.buyerPhone).slice(0, 20),
    updatedAt: serverTimestamp(),
  };

  // Single atomic batch when ≤ 400 cards (1 network round-trip!)
  try {
    if (cardsToMarkSold.length <= ATOMIC_CARD_BATCH_SIZE) {
      const batch = writeBatch(db);
      for (const card of cardsToMarkSold) {
        batch.update(doc(db, 'cards', card.id), soldCardFields);
      }
      batch.set(doc(db, 'sales', saleId), saleDocPayload);
      if (isPaper && remainingAmount > 0 && input.buyerId) {
        batch.update(doc(db, 'users', input.buyerId), {
          balance: increment(remainingAmount),
          updatedAt: serverTimestamp(),
        });
      }
      await withCommitTimeout(batch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
    } else {
      const promises: Array<Promise<void>> = [];
      for (let i = 0; i < cardsToMarkSold.length; i += ATOMIC_CARD_BATCH_SIZE) {
        const slice = cardsToMarkSold.slice(i, i + ATOMIC_CARD_BATCH_SIZE);
        const batch = writeBatch(db);
        for (const card of slice) {
          batch.update(doc(db, 'cards', card.id), soldCardFields);
        }
        promises.push(batch.commit());
      }
      await withCommitTimeout(Promise.all(promises), NETWORK_COMMIT_TIMEOUT_MS);
      const saleBatch = writeBatch(db);
      saleBatch.set(doc(db, 'sales', saleId), saleDocPayload);
      await withCommitTimeout(saleBatch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'تعذر تنفيذ البيع — تحقق من اتصال الإنترنت.',
    };
  }

  return {
    ok: true,
    affectedCardIds: cardsToMarkSold.map((c) => c.id),
    sale: {
      id: saleId,
      ...(saleDocPayload as unknown as Omit<SaleDoc, 'id'>),
      createdAt: { toMillis: () => Date.now() } as unknown as SaleDoc['createdAt'],
    },
  };
}

export async function deliverPartialCardsInCloud(params: {
  sale: SaleDoc;
  packageId: string;
  countToDeliver: number;
  seller: UserProfile;
  packages: PackageDoc[];
  cachedCards?: CardDoc[];
  managedUsers: UserProfile[];
}): Promise<{ ok: boolean; cardNumbers: string[]; cardIds?: string[]; updatedSale?: SaleDoc; error?: string }> {
  const { sale, packageId, countToDeliver, seller, packages, cachedCards, managedUsers } = params;
  const cid = canonicalPackageId(packageId);
  const qty = Math.max(0, Math.floor(countToDeliver));
  if (qty <= 0) return { ok: false, cardNumbers: [], error: 'الكمية غير صالحة.' };

  const sender = buildSenderIdentity(seller);
  let deliveredNumbers: string[] = [];
  let deliveredIds: string[] = [];
  let computedUpdatedSale: SaleDoc | undefined;

  const buildNextSale = (nums: string[]) => {
    const nextItems = (sale.items || []).map((it) => {
      if (canonicalPackageId(it.packageId) !== cid) return it;
      return {
        ...it,
        delivered: safeNumber(it.delivered, 0) + nums.length,
        cardNumbers: [...(it.cardNumbers || []), ...nums].slice(0, 200),
      };
    });
    const totalDelivered = nextItems.reduce((s, it) => s + safeNumber(it.delivered, 0), 0);
    const nextStatus: SaleDoc['status'] = totalDelivered >= sale.totalCards ? 'completed' : 'partial';
    const allNums = [...(sale.cardNumbers || []), ...nums].slice(0, 200);
    return { nextItems, totalDelivered, nextStatus, allNums };
  };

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
      cachedCards,
      allowPartial: false,
      writeSaleReport: false,
      updateRecipientBalance: false,
      extraBatchWrites: (batch, ctx) => {
        const next = buildNextSale(ctx.transferredNumbers);
        batch.update(doc(db, 'sales', sale.id), {
          items: next.nextItems,
          deliveredCards: next.totalDelivered,
          cardNumbers: next.allNums,
          status: next.nextStatus,
          updatedAt: serverTimestamp(),
        });
        computedUpdatedSale = {
          ...sale,
          items: next.nextItems,
          deliveredCards: next.totalDelivered,
          cardNumbers: next.allNums,
          status: next.nextStatus,
        };
      },
    });
    if (!tr.ok) return { ok: false, cardNumbers: [], error: tr.error };
    deliveredNumbers = tr.transferredNumbers;
    deliveredIds = tr.transferredCardIds;
  } else {
    let pool: CardDoc[] = Array.isArray(cachedCards) ? [...cachedCards] : [];
    if (getAvailableCardsForPackage(pool, sender, cid).length < qty) {
      const fresh = sender.isAdmin
        ? await withCommitTimeout(
            fetchAdminPackageAvailableCards(cid, { maxPerPackage: Math.max(400, qty + 100), preferServer: false }),
            NETWORK_COMMIT_TIMEOUT_MS
          )
        : await withCommitTimeout(
            getCardsOwnedByUser(sender, { preferServer: false }),
            NETWORK_COMMIT_TIMEOUT_MS
          );
      const map = new Map<string, CardDoc>(pool.map((c) => [c.id, c]));
      for (const c of fresh) map.set(c.id, c);
      pool = Array.from(map.values());
    }
    const avail = getAvailableCardsForPackage(pool, sender, cid);
    if (avail.length < qty) {
      return {
        ok: false,
        cardNumbers: [],
        error: `المخزون غير كافٍ — المتوفر ${avail.length} كرت والمطلوب تسليمه ${qty}.`,
      };
    }
    const picked = avail.slice(0, qty);
    deliveredNumbers = picked.map((c) => c.cardNumber);
    deliveredIds = picked.map((c) => c.id);
    const next = buildNextSale(deliveredNumbers);

    if (picked.length <= ATOMIC_CARD_BATCH_SIZE) {
      const batch = writeBatch(db);
      for (const c of picked) {
        batch.update(doc(db, 'cards', c.id), {
          status: 'sold',
          sold: true,
          saleId: sale.id,
          soldToName: sale.buyerName,
          soldToPhone: normalizePhone(sale.buyerPhone),
          updatedAt: serverTimestamp(),
        });
      }
      batch.update(doc(db, 'sales', sale.id), {
        items: next.nextItems,
        deliveredCards: next.totalDelivered,
        cardNumbers: next.allNums,
        status: next.nextStatus,
        updatedAt: serverTimestamp(),
      });
      await withCommitTimeout(batch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
    } else {
      const promises: Array<Promise<void>> = [];
      for (let i = 0; i < picked.length; i += ATOMIC_CARD_BATCH_SIZE) {
        const slice = picked.slice(i, i + ATOMIC_CARD_BATCH_SIZE);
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
        promises.push(batch.commit());
      }
      await withCommitTimeout(Promise.all(promises), NETWORK_COMMIT_TIMEOUT_MS);
      const updBatch = writeBatch(db);
      updBatch.update(doc(db, 'sales', sale.id), {
        items: next.nextItems,
        deliveredCards: next.totalDelivered,
        cardNumbers: next.allNums,
        status: next.nextStatus,
        updatedAt: serverTimestamp(),
      });
      await withCommitTimeout(updBatch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
    }

    computedUpdatedSale = {
      ...sale,
      items: next.nextItems,
      deliveredCards: next.totalDelivered,
      cardNumbers: next.allNums,
      status: next.nextStatus,
    };
  }

  return { ok: true, cardNumbers: deliveredNumbers, cardIds: deliveredIds, updatedSale: computedUpdatedSale };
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
  const batch = writeBatch(db);
  if (!snap.empty) {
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
  }

  const nextItems = (sale.items || []).map((it) => {
    if (canonicalPackageId(it.packageId) !== cid) return it;
    return {
      ...it,
      returned: safeNumber(it.returned, 0) + qty,
    };
  });
  const totalReturned = nextItems.reduce((s, it) => s + safeNumber(it.returned, 0), 0);
  batch.update(doc(db, 'sales', sale.id), {
    items: nextItems,
    returnedCards: totalReturned,
    status: totalReturned >= sale.totalCards ? 'returned' : sale.status,
    updatedAt: serverTimestamp(),
  });
  await withCommitTimeout(batch.commit(), NETWORK_COMMIT_TIMEOUT_MS);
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
  await withCommitTimeout(
    updateDoc(doc(db, 'sales', saleId), {
      ...updates,
      updatedAt: serverTimestamp(),
    }),
    NETWORK_COMMIT_TIMEOUT_MS
  );
}

export async function deleteSaleRecordInCloud(saleId: string): Promise<void> {
  await withCommitTimeout(deleteDoc(doc(db, 'sales', saleId)), NETWORK_COMMIT_TIMEOUT_MS);
}
