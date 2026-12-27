/**
 * Single Source of Truth Card Matcher (`src/utils/cardMatcher.ts`) for TAIBAH NET.
 *
 * Guarantees 100% mathematical parity across:
 *  - Stock counters (Home, Direct Sale, Packages, Reports)
 *  - Direct & Wholesale Sale confirmation (`executeSaleTransaction`)
 *  - Manual Topup & Topup Request Approval (`approveTopupRequest`)
 *  - Personal Stock Count (`StockCountScreen`)
 *  - Admin Inspection (`AgentCardAuditModal` & `fetchUserCardInventory`)
 */

import { EXCLUSIVE_PACKAGES } from '../types/taibah';

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function toAsciiDigits(input: string): string {
  return input
    .trim()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
}

/**
 * Normalize any Yemeni phone number to pure local ASCII digits (`0-9`),
 * stripping `+967`, `00967`, `967`, spaces, dashes, and Arabic/Persian numerals.
 */
export function normalizePhone(phone: unknown): string {
  if (phone === null || phone === undefined) return '';
  const digits = toAsciiDigits(String(phone)).replace(/[^\d]/g, '');
  if (!digits) return '';
  const stripped = digits.replace(/^00967|^967/, '');
  return stripped.length >= 7 ? stripped : digits;
}

/**
 * Parse a numeric price from any number/string including Arabic-Indic numerals (`٢٥٠`).
 */
export function parseNormalizedPrice(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : 0;
  if (typeof val !== 'string') return 0;
  const cleaned = toAsciiDigits(val).replace(/[^\d.]/g, '');
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Normalize any package identifier, name, code, or denomination
 * (e.g. `250`, `"٢٥٠"`, `"pkg_250"`, `"PKG-250"`, `"باقة 250 ر.ي"`)
 * into its canonical exclusive package ID (`"pkg_250"`).
 */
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
  const candidates = [raw.cardType, raw.type, raw.format, raw.saleType];
  for (const val of candidates) {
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

export interface MatchableOwner {
  uid?: string | null;
  id?: string | null;
  docId?: string | null;
  linkedSourceId?: string | null;
  role?: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface MatchablePackage {
  id?: string;
  code?: string;
  price?: number | string;
}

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

function getCardCode(card: MatchableCard | null | undefined): string {
  if (!card) return '';
  return String(card.cardNumber || card.code || card.username || '').trim();
}

function cleanToken(val: unknown): string {
  if (typeof val !== 'string' && typeof val !== 'number') return '';
  return String(val).trim();
}

function phoneVariants(phone: unknown): string[] {
  if (phone === null || phone === undefined) return [];
  const raw = toAsciiDigits(String(phone)).replace(/[^\d]/g, '');
  const local = normalizePhone(raw);
  const out = new Set<string>();
  if (local.length >= 7) {
    out.add(local);
    out.add(`967${local}`);
    out.add(`+967${local}`);
  }
  if (raw.length >= 7) out.add(raw);
  return Array.from(out);
}

/**
 * Checks whether a card is genuinely available / unsold (electronic unless `allowPaper` is true).
 */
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

/**
 * Type-insensitive package & denomination match (`pkg_250`, `"250"`, `250`, `"٢٥٠"`, `categoryId`, `packageName`).
 */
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
 * Role-aware ownership match with strict isolation between Admin vault, Agents, and Clients.
 */
export function doesCardBelongToOwner(
  card: MatchableCard | null | undefined,
  user: MatchableOwner | null | undefined,
  options?: { allowAdminCentral?: boolean; allowAgentField?: boolean }
): boolean {
  if (!card || !user) return false;
  const roleNorm = cleanToken(user.role).toLowerCase();
  const isAdmin = roleNorm === 'super_admin' || roleNorm === 'admin';
  const allowAdminCentral = options?.allowAdminCentral ?? isAdmin;

  const tokens = new Set<string>();
  const lowerTokens = new Set<string>();
  const uids = new Set<string>();
  const docIds = new Set<string>();
  const phones = new Set<string>();

  const addToken = (v: unknown) => {
    const t = cleanToken(v);
    if (!t) return;
    tokens.add(t);
    lowerTokens.add(t.toLowerCase());
  };

  for (const idVal of [user.uid, user.id]) {
    const t = cleanToken(idVal);
    if (t) {
      uids.add(t);
      addToken(t);
    }
  }
  for (const dVal of [user.docId, user.linkedSourceId]) {
    const t = cleanToken(dVal);
    if (t) {
      docIds.add(t);
      addToken(t);
    }
  }
  if (user.email) addToken(cleanToken(user.email).toLowerCase());
  for (const pv of phoneVariants(user.phone)) {
    phones.add(pv);
    addToken(pv);
  }
  const normUserPhone = normalizePhone(user.phone);
  if (normUserPhone.length >= 7) {
    phones.add(normUserPhone);
    addToken(normUserPhone);
  }

  if (isAdmin) {
    addToken('super_admin');
    addToken('admin');
  }

  if (tokens.size === 0 && !isAdmin) return false;

  const matchesPhone = (rawPhone: unknown): boolean => {
    if (phones.size === 0) return false;
    const norm = normalizePhone(rawPhone);
    if (norm.length >= 7 && phones.has(norm)) return true;
    for (const pv of phoneVariants(rawPhone)) {
      if (phones.has(pv)) return true;
    }
    return false;
  };

  const ownerIdRaw = cleanToken(card.ownerId);
  const ownerIdLower = ownerIdRaw.toLowerCase();
  const ownerDocIdRaw = cleanToken(card.ownerDocId);
  const ownerDocIdLower = ownerDocIdRaw.toLowerCase();
  const ownerRoleLower = cleanToken(card.ownerRole).toLowerCase();
  const clientIdRaw = cleanToken(card.clientId);
  const assignedToRaw = cleanToken(card.assignedTo);
  const agentIdRaw = cleanToken(card.agentId);

  if (isAdmin && allowAdminCentral) {
    if (
      !ownerIdRaw ||
      ownerIdLower === 'admin' ||
      ownerIdLower === 'super_admin' ||
      ownerRoleLower === 'super_admin' ||
      ownerRoleLower === 'admin'
    ) {
      return true;
    }
    if (tokens.has(ownerIdRaw) || lowerTokens.has(ownerIdLower)) return true;
    if (ownerDocIdRaw && (tokens.has(ownerDocIdRaw) || lowerTokens.has(ownerDocIdLower))) return true;
    return false;
  }

  if (
    ownerIdRaw &&
    (tokens.has(ownerIdRaw) ||
      lowerTokens.has(ownerIdLower) ||
      (ownerIdRaw.length >= 7 && matchesPhone(ownerIdRaw)))
  ) {
    return true;
  }

  if (
    ownerDocIdRaw &&
    (docIds.has(ownerDocIdRaw) || uids.has(ownerDocIdRaw) || lowerTokens.has(ownerDocIdLower))
  ) {
    return true;
  }

  const isVaultOwner =
    ownerIdLower === 'super_admin' ||
    ownerIdLower === 'admin' ||
    ownerRoleLower === 'super_admin' ||
    ownerRoleLower === 'admin';
  if (!isVaultOwner) {
    if (
      clientIdRaw &&
      (tokens.has(clientIdRaw) ||
        lowerTokens.has(clientIdRaw.toLowerCase()) ||
        (clientIdRaw.length >= 7 && matchesPhone(clientIdRaw)))
    ) {
      return true;
    }
    if (
      assignedToRaw &&
      (tokens.has(assignedToRaw) ||
        lowerTokens.has(assignedToRaw.toLowerCase()) ||
        (assignedToRaw.length >= 7 && matchesPhone(assignedToRaw)))
    ) {
      return true;
    }
    if (card.ownerPhone && matchesPhone(card.ownerPhone)) return true;
  }

  if (
    agentIdRaw &&
    (!ownerIdRaw || options?.allowAgentField === true) &&
    (uids.has(agentIdRaw) || docIds.has(agentIdRaw))
  ) {
    return true;
  }

  return false;
}

/**
 * Returns deduplicated available cards belonging to `user` matching `pkg`.
 * Exact unified entry point used by counters, Direct Sale, Topup, Stock Count, and Audit.
 */
export function getAvailableCardsForPackage<T extends MatchableCard>(
  allCards: T[],
  user: MatchableOwner | null | undefined,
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

    if (user) {
      if (
        !doesCardBelongToOwner(card, user, {
          allowAdminCentral: isAdmin,
          allowAgentField: false,
        })
      ) {
        continue;
      }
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
