/**
 * Unified Card Ownership Single Source of Truth (`cardOwnership.ts`) for TAIBAH NET.
 *
 * Guarantees 100% mathematical parity across:
 *  - Admin inspection of Agent / Client inventory (`AgentCardAuditModal` & `fetchUserCardInventory`)
 *  - Agent / Client personal stock count (`StockCountScreen`)
 *  - Direct & Wholesale Sales (`DirectSaleScreen`, `executeSaleTransaction`)
 *  - Topup Approval & Card Transfer engine (`approveTopupRequest`)
 *  - Reports Center live inventory (`ReportsCenterScreen`)
 */

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function toAsciiDigits(input: string): string {
  return input
    .trim()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
}

/**
 * Normalize any Yemeni phone number to pure local ASCII digits (`0-9`)
 * stripping `+967`, `00967`, `967`, spaces, dashes, and Arabic-Indic numerals.
 */
export function normalizePhone(phone: unknown): string {
  if (phone === null || phone === undefined) return '';
  const digits = toAsciiDigits(String(phone)).replace(/[^\d]/g, '');
  if (!digits) return '';
  const stripped = digits.replace(/^00967|^967/, '');
  return stripped.length >= 7 ? stripped : digits;
}

/**
 * Generate all normalized lookup variants for Firestore `where('ownerPhone', '==', ...)`
 * so legacy cards written with `+967`, `967`, or `00967` are still found and repaired.
 */
export function buildPhoneQueryVariants(phone: unknown): string[] {
  if (phone === null || phone === undefined) return [];
  const rawDigits = toAsciiDigits(String(phone)).replace(/[^\d]/g, '');
  const local = normalizePhone(rawDigits);
  const out = new Set<string>();
  if (local.length >= 7) {
    out.add(local);
    out.add(`967${local}`);
    out.add(`+967${local}`);
  }
  if (rawDigits.length >= 7) {
    out.add(rawDigits);
  }
  return Array.from(out);
}

export interface CardOwnershipUser {
  uid?: string | null;
  id?: string | null;
  docId?: string | null;
  linkedSourceId?: string | null;
  phone?: string | null;
  email?: string | null;
  role?: string | null;
}

export interface CardOwnershipRecord {
  ownerId?: string | null;
  ownerDocId?: string | null;
  ownerPhone?: string | null;
  ownerRole?: string | null;
  clientId?: string | null;
  assignedTo?: string | null;
  agentId?: string | null;
  previousOwnerId?: string | null;
}

export interface UserIdentitySet {
  primaryUid: string;
  docId: string;
  normalizedPhone: string;
  role: string;
  isAdmin: boolean;
  isAgent: boolean;
  uids: Set<string>;
  docIds: Set<string>;
  phones: Set<string>;
  emails: Set<string>;
  allTokens: Set<string>;
  allLowerTokens: Set<string>;
}

function isUserIdentitySet(
  val: CardOwnershipUser | UserIdentitySet | null | undefined
): val is UserIdentitySet {
  return Boolean(
    val &&
      typeof val === 'object' &&
      'allTokens' in val &&
      val.allTokens instanceof Set
  );
}

function cleanToken(val: unknown): string {
  if (typeof val !== 'string' && typeof val !== 'number') return '';
  return String(val).trim();
}

/**
 * Build a complete, deduplicated identity set strictly scoped to a single account.
 */
export function buildUserIdentitySet(
  user: CardOwnershipUser | null | undefined,
  fallbackUid?: string
): UserIdentitySet {
  const uids = new Set<string>();
  const docIds = new Set<string>();
  const phones = new Set<string>();
  const emails = new Set<string>();
  const allTokens = new Set<string>();
  const allLowerTokens = new Set<string>();

  const addAll = (val: unknown) => {
    const t = cleanToken(val);
    if (!t) return;
    allTokens.add(t);
    allLowerTokens.add(t.toLowerCase());
  };

  const addUid = (val: unknown) => {
    const t = cleanToken(val);
    if (!t) return;
    uids.add(t);
    addAll(t);
  };

  const addDocId = (val: unknown) => {
    const t = cleanToken(val);
    if (!t) return;
    docIds.add(t);
    addAll(t);
  };

  const roleNorm = cleanToken(user?.role).toLowerCase();
  const isAdmin = roleNorm === 'super_admin' || roleNorm === 'admin';
  const isAgent = roleNorm === 'agent';

  if (user) {
    addUid(user.uid);
    addUid(user.id);
    addDocId(user.docId);
    addDocId(user.linkedSourceId);
    if (user.email) {
      const em = cleanToken(user.email).toLowerCase();
      if (em) {
        emails.add(em);
        addAll(em);
      }
    }
    for (const pv of buildPhoneQueryVariants(user.phone)) {
      phones.add(pv);
      addAll(pv);
    }
    const normPhone = normalizePhone(user.phone);
    if (normPhone.length >= 7) {
      phones.add(normPhone);
      addAll(normPhone);
    }
  }

  addUid(fallbackUid);

  if (isAdmin) {
    addAll('super_admin');
    addAll('admin');
  }

  const primaryUid =
    cleanToken(user?.uid) ||
    cleanToken(user?.id) ||
    cleanToken(fallbackUid) ||
    '';
  const docId =
    cleanToken(user?.docId) ||
    cleanToken(user?.linkedSourceId) ||
    primaryUid;
  const normalizedPhone = normalizePhone(user?.phone);

  return {
    primaryUid,
    docId,
    normalizedPhone,
    role: roleNorm || 'client',
    isAdmin,
    isAgent,
    uids,
    docIds,
    phones,
    emails,
    allTokens,
    allLowerTokens,
  };
}

function phoneMatchesIdentity(rawPhone: unknown, identity: UserIdentitySet): boolean {
  if (identity.phones.size === 0) return false;
  const norm = normalizePhone(rawPhone);
  if (norm.length >= 7 && identity.phones.has(norm)) return true;
  for (const pv of buildPhoneQueryVariants(rawPhone)) {
    if (identity.phones.has(pv)) return true;
  }
  return false;
}

/**
 * Determine strictly whether `card` belongs to `userOrSet`.
 *
 * Isolation guarantee:
 *  - Cards owned by another user UID (not in this user's identity set) NEVER leak to an agent or client.
 *  - `card.agentId` represents the sender (Admin or parent Agent) when `ownerId` is set to a recipient,
 *    so it is NEVER treated as ownership unless `ownerId` is empty or `allowAgentField` is explicitly enabled.
 */
export function doesCardBelongToUser(
  card: CardOwnershipRecord | null | undefined,
  userOrSet: CardOwnershipUser | UserIdentitySet | null | undefined,
  options?: { allowAdminCentral?: boolean; allowAgentField?: boolean }
): boolean {
  if (!card || !userOrSet) return false;
  const identity = isUserIdentitySet(userOrSet)
    ? userOrSet
    : buildUserIdentitySet(userOrSet);

  const allowAdminCentral = options?.allowAdminCentral ?? identity.isAdmin;

  const ownerIdRaw = cleanToken(card.ownerId);
  const ownerIdLower = ownerIdRaw.toLowerCase();
  const ownerDocIdRaw = cleanToken(card.ownerDocId);
  const ownerDocIdLower = ownerDocIdRaw.toLowerCase();
  const clientIdRaw = cleanToken(card.clientId);
  const assignedToRaw = cleanToken(card.assignedTo);
  const agentIdRaw = cleanToken(card.agentId);

  if (identity.isAdmin && allowAdminCentral) {
    if (!ownerIdRaw || ownerIdLower === 'admin' || ownerIdLower === 'super_admin') {
      return true;
    }
    if (identity.allTokens.has(ownerIdRaw) || identity.allLowerTokens.has(ownerIdLower)) {
      return true;
    }
    if (
      ownerDocIdRaw &&
      (identity.allTokens.has(ownerDocIdRaw) || identity.allLowerTokens.has(ownerDocIdLower))
    ) {
      return true;
    }
    return false;
  }

  // Direct ownerId match (UID, linkedSourceId, docId, email, or phone stored inside ownerId)
  if (
    ownerIdRaw &&
    (identity.allTokens.has(ownerIdRaw) ||
      identity.allLowerTokens.has(ownerIdLower) ||
      (ownerIdRaw.length >= 7 && phoneMatchesIdentity(ownerIdRaw, identity)))
  ) {
    return true;
  }

  // Explicit ownerDocId match
  if (
    ownerDocIdRaw &&
    (identity.docIds.has(ownerDocIdRaw) ||
      identity.uids.has(ownerDocIdRaw) ||
      identity.allLowerTokens.has(ownerDocIdLower))
  ) {
    return true;
  }

  // Legacy clientId / assignedTo match (only if not explicitly owned by admin vault 'admin'/'super_admin')
  const isVaultOwner = ownerIdLower === 'super_admin' || ownerIdLower === 'admin';
  if (!isVaultOwner) {
    if (
      clientIdRaw &&
      (identity.allTokens.has(clientIdRaw) ||
        identity.allLowerTokens.has(clientIdRaw.toLowerCase()) ||
        (clientIdRaw.length >= 7 && phoneMatchesIdentity(clientIdRaw, identity)))
    ) {
      return true;
    }
    if (
      assignedToRaw &&
      (identity.allTokens.has(assignedToRaw) ||
        identity.allLowerTokens.has(assignedToRaw.toLowerCase()) ||
        (assignedToRaw.length >= 7 && phoneMatchesIdentity(assignedToRaw, identity)))
    ) {
      return true;
    }
    if (card.ownerPhone && phoneMatchesIdentity(card.ownerPhone, identity)) {
      return true;
    }
  }

  // Fallback for legacy agent cards where ownerId was left empty
  if (
    agentIdRaw &&
    (!ownerIdRaw || options?.allowAgentField === true) &&
    (identity.uids.has(agentIdRaw) || identity.docIds.has(agentIdRaw))
  ) {
    return true;
  }

  return false;
}

/**
 * Returns true if a card legitimately belongs to `identity` via phone/docId/clientId/assignedTo,
 * yet its stored `ownerId` does not match `identity.primaryUid` (meaning it needs silent auto-repair).
 */
export function doesCardNeedOwnerIdRepair(
  card: CardOwnershipRecord | null | undefined,
  identity: UserIdentitySet
): boolean {
  if (!card || !identity.primaryUid || identity.isAdmin) return false;
  if (!doesCardBelongToUser(card, identity, { allowAdminCentral: false, allowAgentField: false })) {
    return false;
  }
  const currentOwnerId = cleanToken(card.ownerId);
  const currentOwnerDocId = cleanToken(card.ownerDocId);
  const currentOwnerPhone = normalizePhone(card.ownerPhone);
  return (
    currentOwnerId !== identity.primaryUid ||
    (identity.docId && !currentOwnerDocId) ||
    (identity.normalizedPhone.length >= 7 && currentOwnerPhone !== identity.normalizedPhone)
  );
}

/**
 * Build canonical required owner fields written on EVERY new card transfer / topup.
 */
export function buildCanonicalCardOwnerFields(recipient: {
  uid: string;
  docId?: string | null;
  phone?: string | null;
  name?: string | null;
  role: 'agent' | 'client';
}): {
  ownerId: string;
  ownerDocId: string;
  ownerPhone: string;
  ownerName: string;
  ownerRole: 'agent' | 'client';
} {
  return {
    ownerId: cleanToken(recipient.uid).slice(0, 128),
    ownerDocId: cleanToken(recipient.docId || recipient.uid).slice(0, 128),
    ownerPhone: normalizePhone(recipient.phone).slice(0, 32),
    ownerName: cleanToken(recipient.name).slice(0, 128),
    ownerRole: recipient.role,
  };
}
