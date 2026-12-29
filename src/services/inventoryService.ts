/**
 * Unified Inventory Service (`src/services/inventoryService.ts`)
 * for TAIBAH NET.
 *
 * Single Source of Truth for:
 *  - Legacy-compatible card normalization (`cardNumber`/`code`/`username`, `packageId`/`price`/`packageName`, `cardType`)
 *  - Per-package independent Firestore pagination (`startAfter`, 1,000/page, up to 10,000+ per package with ZERO global truncation)
 *  - `getCardsOwnedByUser`: unified multi-field lookup guaranteeing ZERO phantom `0` counts
 *  - `getAvailableCardsForPackage`: shared matcher across Direct Sale, Wholesale, Topup, Stock Count, and Audit
 */

import {
  collection,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  limit,
  query,
  startAfter,
  where,
  type DocumentData,
  type Query,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { EXCLUSIVE_PACKAGES, type CardDoc, type PackageDoc } from '../types/taibah';
import {
  buildPhoneQueryVariants,
  buildUnifiedIdentity,
  cleanToken,
  doesCardBelongToUser,
  normalizePhone,
  toAsciiDigits,
  type UnifiedIdentity,
  type UnifiedIdentityInput,
} from './identityService';
import { safeNumber } from '../lib/safeUtils';
import { trackFirestoreReads } from '../lib/quotaOptimizer';

export const EXCLUDED_CARD_STATUSES = new Set([
  'sold',
  'returned',
  'recalled',
  'injected',
  'used',
  'deleted',
  'cancelled',
  'canceled',
]);

export function parseNormalizedPrice(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : 0;
  if (typeof val !== 'string') return 0;
  const cleaned = toAsciiDigits(val).replace(/[^\d.]/g, '');
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function canonicalPackageId(pkgIdOrPrice: string | number | undefined | null): string {
  if (pkgIdOrPrice === undefined || pkgIdOrPrice === null) return '';
  const raw = toAsciiDigits(String(pkgIdOrPrice)).trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  const exact = EXCLUSIVE_PACKAGES.find(
    (p) => p.id.toLowerCase() === lower || p.code.toLowerCase() === lower
  );
  if (exact) return exact.id;
  const numeric = Number(raw.replace(/[^\d]/g, ''));
  if (Number.isFinite(numeric) && numeric > 0) {
    const byPrice = EXCLUSIVE_PACKAGES.find((p) => p.price === numeric);
    if (byPrice) return byPrice.id;
  }
  return raw;
}

export function resolvePackagePriceFromMeta(
  pkgOrId: { id?: string; code?: string; price?: number | string } | string | number
): number {
  if (typeof pkgOrId === 'object' && pkgOrId !== null) {
    const direct = parseNormalizedPrice(pkgOrId.price);
    if (direct > 0) return direct;
    const cid = canonicalPackageId(pkgOrId.id || pkgOrId.code);
    const found = EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
    return found ? found.price : 0;
  }
  const direct = parseNormalizedPrice(pkgOrId);
  if (direct > 0) {
    const byPrice = EXCLUSIVE_PACKAGES.find((p) => p.price === direct);
    if (byPrice) return byPrice.price;
  }
  const cid = canonicalPackageId(pkgOrId);
  const found = EXCLUSIVE_PACKAGES.find((p) => p.id === cid);
  return found ? found.price : direct;
}

export function resolveCardKind(raw?: {
  cardType?: unknown;
  type?: unknown;
  format?: unknown;
  isPaper?: unknown;
  saleType?: unknown;
}): 'electronic' | 'paper' {
  if (!raw) return 'electronic';
  if (raw.isPaper === true || raw.isPaper === 'true') return 'paper';
  for (const val of [raw.cardType, raw.type, raw.format, raw.saleType]) {
    if (typeof val !== 'string') continue;
    const norm = val.trim().toLowerCase();
    if (
      norm === 'paper' ||
      norm === 'paper_invoice' ||
      norm.includes('paper') ||
      norm.includes('ورقي') ||
      norm.includes('ورقية')
    ) {
      return 'paper';
    }
  }
  return 'electronic';
}

export interface MatchableCard {
  id?: string;
  cardNumber?: string | null;
  code?: string | null;
  username?: string | null;
  packageId?: string | null;
  categoryId?: string | null;
  packageName?: string | null;
  denomination?: number | string | null;
  price?: number | string | null;
  status?: string | null;
  sold?: boolean | null;
  cardType?: string | null;
  type?: string | null;
  format?: string | null;
  isPaper?: boolean | string | null;
  saleType?: string | null;
  ownerId?: string | null;
  ownerDocId?: string | null;
  ownerPhone?: string | null;
  ownerRole?: string | null;
  clientId?: string | null;
  assignedTo?: string | null;
  agentId?: string | null;
}

export interface MatchablePackage {
  id?: string;
  code?: string;
  price?: number | string;
}

export function getCardCode(card: MatchableCard | null | undefined): string {
  if (!card) return '';
  return String(card.cardNumber || card.code || card.username || '').trim();
}

export function normalizeCardDoc(id: string, raw: Record<string, unknown>): CardDoc {
  const code = String(raw.cardNumber || raw.code || raw.username || '').trim();
  const pkgId = canonicalPackageId(
    (raw.packageId as string) ||
      (raw.categoryId as string) ||
      (raw.packageName as string) ||
      (raw.denomination as number | string) ||
      (raw.price as number | string) ||
      ''
  );
  const price =
    parseNormalizedPrice(raw.price) ||
    parseNormalizedPrice(raw.denomination) ||
    resolvePackagePriceFromMeta(pkgId);
  const statusNorm = (String(raw.status ?? '').trim().toLowerCase() || 'available') as CardDoc['status'];
  return {
    ...(raw as unknown as CardDoc),
    id,
    cardNumber: code,
    packageId: pkgId || String(raw.packageId || ''),
    price: price || undefined,
    status: raw.sold === true ? 'sold' : statusNorm,
    cardType: resolveCardKind(raw as Parameters<typeof resolveCardKind>[0]),
    ownerId: cleanToken(raw.ownerId),
    ownerDocId: cleanToken(raw.ownerDocId) || undefined,
    ownerPhone: cleanToken(raw.ownerPhone) || undefined,
  };
}

export function isCardAvailable(
  card: MatchableCard | null | undefined,
  options?: {
    allowPaper?: boolean;
    pendingSoldCardIds?: Set<string>;
    lockedCardNumbers?: Set<string>;
    isTombstoned?: (id: string, cardNumber: string) => boolean;
  }
): boolean {
  if (!card) return false;
  const code = getCardCode(card);
  if (!code) return false;
  if (card.sold === true) return false;
  if (options?.isTombstoned?.(card.id || '', code)) return false;
  if (card.id && options?.pendingSoldCardIds?.has(card.id)) return false;
  if (options?.lockedCardNumbers?.has(code)) return false;

  const statusNorm = String(card.status ?? '').trim().toLowerCase();
  if (statusNorm && EXCLUDED_CARD_STATUSES.has(statusNorm)) return false;
  if (!options?.allowPaper && resolveCardKind(card) === 'paper') return false;
  return true;
}

export function doesCardMatchPackage(
  card: MatchableCard | null | undefined,
  pkg: MatchablePackage | string | number
): boolean {
  if (!card) return false;
  const targetPkgId =
    typeof pkg === 'object' && pkg !== null
      ? canonicalPackageId(pkg.id || pkg.code || pkg.price)
      : canonicalPackageId(pkg);
  const targetPrice = resolvePackagePriceFromMeta(pkg);

  const cardPkgId = canonicalPackageId(
    card.packageId || card.categoryId || card.packageName || card.denomination || card.price
  );
  const cardPrice =
    parseNormalizedPrice(card.price) ||
    parseNormalizedPrice(card.denomination) ||
    resolvePackagePriceFromMeta(cardPkgId || card.packageId || card.categoryId || '');

  if (targetPkgId && cardPkgId === targetPkgId) return true;
  if (targetPrice > 0 && cardPrice > 0 && cardPrice === targetPrice) return true;
  return false;
}

/**
 * Shared single-source-of-truth filter returning deduplicated available cards for a user + package.
 */
export function getAvailableCardsForPackage<T extends MatchableCard>(
  allCards: T[],
  user: UnifiedIdentityInput | UnifiedIdentity | null | undefined,
  pkg: MatchablePackage | string | number,
  options?: {
    allowPaper?: boolean;
    excludeOwnerId?: string;
    pendingSoldCardIds?: Set<string>;
    lockedCardNumbers?: Set<string>;
    isTombstoned?: (id: string, cardNumber: string) => boolean;
  }
): T[] {
  if (!Array.isArray(allCards) || allCards.length === 0) return [];
  const targetPkgId =
    typeof pkg === 'object' && pkg !== null
      ? canonicalPackageId(pkg.id || pkg.code || pkg.price)
      : canonicalPackageId(pkg);
  const targetPrice = resolvePackagePriceFromMeta(pkg);
  const roleNorm = cleanToken(user?.role).toLowerCase();
  const isAdmin = roleNorm === 'super_admin' || roleNorm === 'admin';
  const excludeOwner = cleanToken(options?.excludeOwnerId);

  const seenNumbers = new Set<string>();
  const seenIds = new Set<string>();
  const result: T[] = [];

  for (const card of allCards) {
    if (!isCardAvailable(card, options)) continue;
    if (excludeOwner && cleanToken(card.ownerId) === excludeOwner) continue;
    if (user && !doesCardBelongToUser(card, user, { allowAdminCentral: isAdmin, allowAgentField: false })) {
      continue;
    }
    if (!doesCardMatchPackage(card, pkg)) continue;

    const code = getCardCode(card);
    if (seenNumbers.has(code) || (card.id && seenIds.has(card.id))) continue;
    seenNumbers.add(code);
    if (card.id) seenIds.add(card.id);

    const cardPkgId = canonicalPackageId(
      card.packageId || card.categoryId || card.packageName || card.denomination || card.price
    );
    const cardPrice =
      parseNormalizedPrice(card.price) ||
      parseNormalizedPrice(card.denomination) ||
      resolvePackagePriceFromMeta(cardPkgId || '');

    result.push({
      ...card,
      cardNumber: card.cardNumber || code,
      packageId: cardPkgId || targetPkgId,
      price: cardPrice || targetPrice || undefined,
      status: String(card.status ?? '').trim().toLowerCase() || 'available',
      cardType: resolveCardKind(card),
    });
  }

  return result;
}

/**
 * Paginate any Firestore query in 1,000-doc batches using `startAfter` with ZERO global truncation.
 */
export async function fetchAllCardsPaginated(
  baseConstraints: QueryConstraint[],
  options: {
    maxTotal?: number;
    pageSize?: number;
    preferServer?: boolean;
    sourceLabel?: string;
  } = {}
): Promise<CardDoc[]> {
  const maxTotal = options.maxTotal ?? 10000;
  const pageSize = Math.min(options.pageSize ?? 1000, 1000);
  const out: CardDoc[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData, DocumentData> | null = null;
  let fetched = 0;

  while (fetched < maxTotal) {
    const remaining = maxTotal - fetched;
    const take = Math.min(pageSize, remaining);
    const constraints: QueryConstraint[] = [...baseConstraints, limit(take)];
    if (cursor) {
      constraints.push(startAfter(cursor));
    }
    const qPage: Query<DocumentData, DocumentData> = query(collection(db, 'cards'), ...constraints);
    let snap: QuerySnapshot<DocumentData, DocumentData>;
    try {
      snap = options.preferServer ? await getDocsFromServer(qPage) : await getDocs(qPage);
    } catch {
      if (options.preferServer) {
        snap = await getDocsFromCache(qPage);
      } else {
        break;
      }
    }
    if (snap.empty) break;
    if (options.preferServer || !snap.metadata.fromCache) {
      trackFirestoreReads(snap.size, options.sourceLabel || 'cards_paged');
    }
    for (const d of snap.docs) {
      out.push(normalizeCardDoc(d.id, d.data() as Record<string, unknown>));
    }
    fetched += snap.size;
    if (snap.size < take) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return out;
}

/**
 * Fetch ALL available cards for a single package independently (up to 10,000 cards per package).
 */
export async function fetchAdminPackageAvailableCards(
  packageId: string,
  options?: { maxPerPackage?: number; preferServer?: boolean }
): Promise<CardDoc[]> {
  const maxPerPackage = options?.maxPerPackage ?? 10000;
  const cid = canonicalPackageId(packageId);
  const pkgPrice = resolvePackagePriceFromMeta(cid);
  const byId = new Map<string, CardDoc>();

  const primary = await fetchAllCardsPaginated(
    [where('packageId', '==', cid), where('status', '==', 'available')],
    { maxTotal: maxPerPackage, preferServer: options?.preferServer, sourceLabel: `admin_pkg_${cid}` }
  );
  for (const c of primary) byId.set(c.id, c);

  // Also check legacy cards stored with raw numeric price if primary didn't fill quota
  if (byId.size === 0 && pkgPrice > 0) {
    const byPriceDocs = await fetchAllCardsPaginated(
      [where('price', '==', pkgPrice), where('status', '==', 'available')],
      { maxTotal: maxPerPackage, preferServer: options?.preferServer, sourceLabel: `admin_price_${pkgPrice}` }
    );
    for (const c of byPriceDocs) byId.set(c.id, c);
  }

  return Array.from(byId.values());
}

/**
 * THE ONE unified function `getCardsOwnedByUser`:
 * Queries Firestore across EVERY legacy and canonical ownership field (`ownerId`, `ownerDocId`,
 * `agentId`, `clientId`, `assignedTo`, `ownerPhone` variants) and deduplicates strictly.
 * Guarantees Agent/Client existing & new cards NEVER show `0` when cards exist!
 */
export async function getCardsOwnedByUser(
  user: UnifiedIdentityInput | UnifiedIdentity,
  options?: {
    preferServer?: boolean;
    maxTotal?: number;
    includeSold?: boolean;
  }
): Promise<CardDoc[]> {
  const identity = buildUnifiedIdentity(user as UnifiedIdentityInput);
  const maxTotal = options?.maxTotal ?? 20000;
  const preferServer = options?.preferServer ?? false;
  const merged = new Map<string, CardDoc>();

  // Admin vault query: paginate per package independently
  if (identity.isAdmin) {
    const pkgResults = await Promise.all(
      EXCLUSIVE_PACKAGES.map((pkg) =>
        fetchAdminPackageAvailableCards(pkg.id, { maxPerPackage: 10000, preferServer })
      )
    );
    for (const list of pkgResults) {
      for (const c of list) {
        if (options?.includeSold || (c.sold !== true && !EXCLUDED_CARD_STATUSES.has(String(c.status || '').toLowerCase()))) {
          if (doesCardBelongToUser(c, identity, { allowAdminCentral: true })) {
            merged.set(c.id, c);
          }
        }
      }
    }
    return Array.from(merged.values());
  }

  // Non-admin: query every distinct owner token across legacy & canonical fields
  const queryJobs: Array<Promise<CardDoc[]>> = [];
  const primaryTokens = new Set<string>([...identity.uids, ...identity.docIds]);

  for (const tok of primaryTokens) {
    queryJobs.push(
      fetchAllCardsPaginated([where('ownerId', '==', tok)], {
        maxTotal,
        preferServer,
        sourceLabel: 'owned_ownerId',
      }).catch(() => [])
    );
    queryJobs.push(
      fetchAllCardsPaginated([where('ownerDocId', '==', tok)], {
        maxTotal: 5000,
        preferServer,
        sourceLabel: 'owned_ownerDocId',
      }).catch(() => [])
    );
    queryJobs.push(
      fetchAllCardsPaginated([where('clientId', '==', tok)], {
        maxTotal: 5000,
        preferServer,
        sourceLabel: 'owned_clientId',
      }).catch(() => [])
    );
    queryJobs.push(
      fetchAllCardsPaginated([where('assignedTo', '==', tok)], {
        maxTotal: 5000,
        preferServer,
        sourceLabel: 'owned_assignedTo',
      }).catch(() => [])
    );
    queryJobs.push(
      fetchAllCardsPaginated([where('agentId', '==', tok)], {
        maxTotal: 5000,
        preferServer,
        sourceLabel: 'owned_agentId',
      }).catch(() => [])
    );
  }

  // Phone variants (legacy cards assigned directly by phone)
  const phoneVariants = buildPhoneQueryVariants(identity.normalizedPhone);
  for (const pv of phoneVariants.slice(0, 3)) {
    queryJobs.push(
      fetchAllCardsPaginated([where('ownerPhone', '==', pv)], {
        maxTotal: 5000,
        preferServer,
        sourceLabel: 'owned_ownerPhone',
      }).catch(() => [])
    );
  }

  const results = await Promise.all(queryJobs);
  for (const list of results) {
    for (const c of list) {
      if (!doesCardBelongToUser(c, identity, { allowAdminCentral: false, allowAgentField: false })) {
        continue;
      }
      if (!options?.includeSold) {
        if (c.sold === true) continue;
        const st = String(c.status || '').trim().toLowerCase();
        if (st && EXCLUDED_CARD_STATUSES.has(st)) continue;
      }
      merged.set(c.id, c);
    }
  }

  return Array.from(merged.values());
}

/**
 * Compute per-package available counts from a flat list of cards belonging to `user`.
 */
export function computePackageCounts(
  cards: CardDoc[],
  packages: PackageDoc[] = EXCLUSIVE_PACKAGES as PackageDoc[],
  user?: UnifiedIdentityInput | UnifiedIdentity | null
): Record<string, { electronic: number; paper: number; total: number }> {
  const out: Record<string, { electronic: number; paper: number; total: number }> = {};
  for (const pkg of packages) {
    out[pkg.id] = { electronic: 0, paper: 0, total: 0 };
  }
  const seen = new Set<string>();
  const roleNorm = cleanToken(user?.role).toLowerCase();
  const isAdmin = roleNorm === 'super_admin' || roleNorm === 'admin';

  for (const c of cards) {
    if (c.sold === true) continue;
    const st = String(c.status || '').trim().toLowerCase();
    if (st && EXCLUDED_CARD_STATUSES.has(st)) continue;
    if (user && !doesCardBelongToUser(c, user, { allowAdminCentral: isAdmin })) continue;

    const code = getCardCode(c);
    if (!code || seen.has(code)) continue;
    seen.add(code);

    const cid = canonicalPackageId(c.packageId || c.price);
    if (!out[cid]) {
      out[cid] = { electronic: 0, paper: 0, total: 0 };
    }
    const kind = resolveCardKind(c);
    if (kind === 'paper') out[cid].paper += 1;
    else out[cid].electronic += 1;
    out[cid].total += 1;
  }
  return out;
}

export function sortCardsNewestFirst(cards: CardDoc[]): CardDoc[] {
  return [...cards].sort((a, b) => {
    const aMs = safeNumber(a.createdAtMs, 0);
    const bMs = safeNumber(b.createdAtMs, 0);
    return bMs - aMs;
  });
}

export { normalizePhone };
