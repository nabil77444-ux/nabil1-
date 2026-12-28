/**
 * Unified Identity Resolution Service (`src/services/identityService.ts`)
 * for TAIBAH NET.
 *
 * Single Source of Truth for matching legacy and modern accounts across:
 *  - `users` (primary Auth profiles)
 *  - `clients` (legacy directory)
 *  - `customers` (ledger accounts)
 *
 * Guarantees ZERO data loss: reads legacy `uid`, `id`, `docId`, `linkedSourceId`,
 * `phone` variants (`77xxxxxxx`, `96777xxxxxxx`, `+96777xxxxxxx`, Arabic numerals),
 * and writes canonical unified owner fields on all new transfers.
 */

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function toAsciiDigits(input: string): string {
  return input
    .trim()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
}

export function cleanToken(val: unknown): string {
  if (typeof val !== 'string' && typeof val !== 'number') return '';
  return String(val).trim();
}

/**
 * Normalize any Yemeni phone number to pure local ASCII digits (`9` digits when Yemeni),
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
 * Generate all normalized lookup variants for Firestore `where('ownerPhone', '==', ...)`
 * so legacy cards written with `+967`, `967`, or `00967` are always matched.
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

export interface UnifiedIdentityInput {
  uid?: string | null;
  id?: string | null;
  docId?: string | null;
  linkedSourceId?: string | null;
  phone?: string | null;
  email?: string | null;
  name?: string | null;
  role?: string | null;
}

export interface UnifiedIdentity {
  canonicalUid: string;
  primaryUid: string; // Alias for backward compatibility
  docId: string;
  linkedSourceId: string;
  normalizedPhone: string;
  name: string;
  role: 'super_admin' | 'agent' | 'client';
  isAdmin: boolean;
  isAgent: boolean;
  uids: Set<string>;
  docIds: Set<string>;
  phones: Set<string>;
  emails: Set<string>;
  allTokens: Set<string>;
  allLowerTokens: Set<string>;
}

export type CardOwnershipUser = UnifiedIdentityInput;
export type UserIdentitySet = UnifiedIdentity;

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

export function isUnifiedIdentity(
  val: UnifiedIdentityInput | UnifiedIdentity | null | undefined
): val is UnifiedIdentity {
  return Boolean(
    val &&
      typeof val === 'object' &&
      'allTokens' in val &&
      val.allTokens instanceof Set
  );
}

export function buildUnifiedIdentity(
  user: UnifiedIdentityInput | null | undefined,
  fallbackUid?: string
): UnifiedIdentity {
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
  const role: 'super_admin' | 'agent' | 'client' = isAdmin
    ? 'super_admin'
    : isAgent
      ? 'agent'
      : 'client';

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

  const canonicalUid =
    cleanToken(user?.uid) ||
    cleanToken(user?.id) ||
    cleanToken(fallbackUid) ||
    '';
  const docId =
    cleanToken(user?.docId) ||
    cleanToken(user?.linkedSourceId) ||
    canonicalUid;
  const linkedSourceId = cleanToken(user?.linkedSourceId);
  const normalizedPhone = normalizePhone(user?.phone);
  const name = cleanToken(user?.name);

  return {
    canonicalUid,
    primaryUid: canonicalUid,
    docId,
    linkedSourceId,
    normalizedPhone,
    name,
    role,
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

export const buildUserIdentitySet = buildUnifiedIdentity;

export function phoneMatchesIdentity(rawPhone: unknown, identity: UnifiedIdentity): boolean {
  if (identity.phones.size === 0) return false;
  const norm = normalizePhone(rawPhone);
  if (norm.length >= 7 && identity.phones.has(norm)) return true;
  for (const pv of buildPhoneQueryVariants(rawPhone)) {
    if (identity.phones.has(pv)) return true;
  }
  return false;
}

/**
 * Determine whether `card` belongs to `userOrSet` across all legacy & unified fields.
 * Strictly isolates Admin vault vs Agent vs Client so zero cards leak or disappear.
 */
export function doesCardBelongToUser(
  card: CardOwnershipRecord | null | undefined,
  userOrSet: UnifiedIdentityInput | UnifiedIdentity | null | undefined,
  options?: { allowAdminCentral?: boolean; allowAgentField?: boolean }
): boolean {
  if (!card || !userOrSet) return false;
  const identity = isUnifiedIdentity(userOrSet)
    ? userOrSet
    : buildUnifiedIdentity(userOrSet);

  const allowAdminCentral = options?.allowAdminCentral ?? identity.isAdmin;

  const ownerIdRaw = cleanToken(card.ownerId);
  const ownerIdLower = ownerIdRaw.toLowerCase();
  const ownerDocIdRaw = cleanToken(card.ownerDocId);
  const ownerDocIdLower = ownerDocIdRaw.toLowerCase();
  const ownerRoleLower = cleanToken(card.ownerRole).toLowerCase();
  const clientIdRaw = cleanToken(card.clientId);
  const assignedToRaw = cleanToken(card.assignedTo);
  const agentIdRaw = cleanToken(card.agentId);

  if (identity.isAdmin && allowAdminCentral) {
    if (
      !ownerIdRaw ||
      ownerIdLower === 'admin' ||
      ownerIdLower === 'super_admin' ||
      ownerRoleLower === 'super_admin' ||
      ownerRoleLower === 'admin'
    ) {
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

  // Direct ownerId match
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

  // Legacy clientId / assignedTo / ownerPhone match (excluding Admin vault)
  const isVaultOwner =
    ownerIdLower === 'super_admin' ||
    ownerIdLower === 'admin' ||
    ownerRoleLower === 'super_admin' ||
    ownerRoleLower === 'admin';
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

  // Legacy agentId field (only if ownerId is empty OR caller explicitly permits)
  if (
    agentIdRaw &&
    (!ownerIdRaw || options?.allowAgentField === true) &&
    (identity.uids.has(agentIdRaw) || identity.docIds.has(agentIdRaw))
  ) {
    return true;
  }

  return false;
}

export function doesCardNeedOwnerIdRepair(
  card: CardOwnershipRecord | null | undefined,
  identity: UnifiedIdentity
): boolean {
  if (!card || !identity.canonicalUid || identity.isAdmin) return false;
  if (!doesCardBelongToUser(card, identity, { allowAdminCentral: false, allowAgentField: false })) {
    return false;
  }
  const currentOwnerId = cleanToken(card.ownerId);
  const currentOwnerDocId = cleanToken(card.ownerDocId);
  const currentOwnerPhone = normalizePhone(card.ownerPhone);
  return (
    currentOwnerId !== identity.canonicalUid ||
    (identity.docId && !currentOwnerDocId) ||
    (identity.normalizedPhone.length >= 7 && currentOwnerPhone !== identity.normalizedPhone)
  );
}

/**
 * Canonical unified owner fields written on EVERY new card transfer / topup.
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

/**
 * Resolve a recipient's full canonical identity by cross-matching `users`, `clients`, and `customers`.
 */
export function resolveCanonicalUserFromList<T extends UnifiedIdentityInput>(
  target: UnifiedIdentityInput,
  managedUsers: T[]
): UnifiedIdentity {
  const targetPhone = normalizePhone(target.phone);
  const targetUid = cleanToken(target.uid || target.id);
  const targetDocId = cleanToken(target.docId || target.linkedSourceId);

  const match = managedUsers.find((u) => {
    const uUid = cleanToken(u.uid || u.id);
    const uDoc = cleanToken(u.docId || u.linkedSourceId);
    const uPhone = normalizePhone(u.phone);
    if (targetUid && (uUid === targetUid || uDoc === targetUid)) return true;
    if (targetDocId && (uUid === targetDocId || uDoc === targetDocId)) return true;
    if (targetPhone.length >= 7 && uPhone === targetPhone) return true;
    return false;
  });

  if (match) {
    return buildUnifiedIdentity({
      uid: cleanToken(match.uid || match.id || targetUid),
      docId: cleanToken(targetDocId || match.docId || match.uid || match.id),
      linkedSourceId: cleanToken(match.linkedSourceId || target.linkedSourceId),
      phone: normalizePhone(match.phone || target.phone),
      email: cleanToken(match.email || target.email),
      name: cleanToken(match.name || target.name),
      role: cleanToken(match.role || target.role || 'client'),
    });
  }

  return buildUnifiedIdentity(target);
}
