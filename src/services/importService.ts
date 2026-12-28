/**
 * Ultra-Fast Parallel Card Import Service (`src/services/importService.ts`)
 * for TAIBAH NET.
 *
 * Features:
 *  - ZERO 5,000-card cap — supports importing 2,000 to 10,000+ cards per package effortlessly
 *  - In-memory Set deduplication
 *  - Deterministic doc ID (`card_${pkgId}_${cardNumber}`) making duplicate vouchers impossible
 *  - Parallel 400-card `writeBatch` waves (3× parallel) with live progress callback
 */

import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { EXCLUSIVE_PACKAGES, type CardDoc, type PackageDoc, type UserProfile } from '../types/taibah';
import { canonicalPackageId, resolvePackagePriceFromMeta } from './inventoryService';
import { normalizePhone, toAsciiDigits } from './identityService';

export interface ImportCardsResult {
  totalParsed: number;
  importedCount: number;
  duplicateCount: number;
  invalidCount: number;
  elapsedMs?: number;
}

const BATCH_SIZE = 400;
const PARALLEL_WAVES = 3;

export async function importCardsBatchToCloud(params: {
  packageId: string;
  rawCardNumbers: string[];
  owner: UserProfile;
  packages: PackageDoc[];
  existingCardNumbers: Set<string>;
  cardType?: 'electronic' | 'paper';
  onProgress?: (percent: number, done: number, total: number) => void;
}): Promise<{ result: ImportCardsResult; insertedCards: CardDoc[] }> {
  const started = performance.now();
  const { packageId, rawCardNumbers, owner, packages, existingCardNumbers, cardType = 'electronic', onProgress } = params;
  const cid = canonicalPackageId(packageId);
  const pkg = packages.find((p) => p.id === cid) || EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
  const pkgPrice = pkg?.price || resolvePackagePriceFromMeta(cid);
  const pkgName = pkg ? `باقة ${pkg.price} ر.ي` : `باقة ${pkgPrice} ر.ي`;

  const seen = new Set<string>();
  const toInsert: string[] = [];
  let duplicateCount = 0;
  let invalidCount = 0;

  for (const raw of rawCardNumbers) {
    const clean = toAsciiDigits(String(raw || '')).replace(/[^\d]/g, '');
    if (clean.length < 10 || clean.length > 11) {
      invalidCount += 1;
      continue;
    }
    if (seen.has(clean) || existingCardNumbers.has(clean)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(clean);
    toInsert.push(clean);
  }

  if (toInsert.length === 0) {
    return {
      result: {
        totalParsed: rawCardNumbers.length,
        importedCount: 0,
        duplicateCount,
        invalidCount,
        elapsedMs: Math.round(performance.now() - started),
      },
      insertedCards: [],
    };
  }

  const batchId = `imp_${Date.now()}`;
  const chunks: string[][] = [];
  for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
    chunks.push(toInsert.slice(i, i + BATCH_SIZE));
  }

  let doneCount = 0;
  const nowMs = Date.now();
  const insertedCards: CardDoc[] = [];

  for (let w = 0; w < chunks.length; w += PARALLEL_WAVES) {
    const wave = chunks.slice(w, w + PARALLEL_WAVES);
    await Promise.all(
      wave.map(async (chunk) => {
        const batch = writeBatch(db);
        for (const num of chunk) {
          const docId = `card_${cid}_${num}`;
          const cardPayload = {
            packageId: cid,
            packageName: pkgName,
            cardNumber: num,
            code: num,
            status: 'available',
            sold: false,
            ownerId: owner.uid,
            ownerDocId: owner.uid,
            ownerPhone: normalizePhone(owner.phone),
            ownerName: owner.name,
            ownerRole: owner.role,
            cardType,
            price: pkgPrice,
            batchId,
            createdAt: serverTimestamp(),
            createdAtMs: nowMs,
            updatedAt: serverTimestamp(),
          };
          batch.set(doc(db, 'cards', docId), cardPayload, { merge: true });
          insertedCards.push({
            id: docId,
            ...(cardPayload as unknown as Omit<CardDoc, 'id'>),
            createdAtMs: nowMs,
          });
        }
        await batch.commit();
        doneCount += chunk.length;
        const pct = Math.min(100, Math.round((doneCount / toInsert.length) * 100));
        onProgress?.(pct, doneCount, toInsert.length);
      })
    );
  }

  return {
    result: {
      totalParsed: rawCardNumbers.length,
      importedCount: toInsert.length,
      duplicateCount,
      invalidCount,
      elapsedMs: Math.round(performance.now() - started),
    },
    insertedCards,
  };
}
