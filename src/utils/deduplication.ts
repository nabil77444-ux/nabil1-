import { normalizeDigits } from '../lib/firebase';
import type { CustomerAccount, UserProfile } from '../types/taibah';

/**
 * Normalize Yemeni & regional phone numbers to a canonical ASCII digit string:
 * - Converts Arabic/Persian digits (٠-٩ / ۰-۹) to 0-9
 * - Strips spaces, dashes, pluses, and punctuation
 * - Strips leading `00967` / `967` country prefix
 * - Strips leading `0` on 10-digit Yemeni mobile numbers (077xxxxxxx -> 77xxxxxxx)
 */
export function normalizeYemeniPhone(raw?: string | null): string {
  if (!raw) return '';
  let digits = normalizeDigits(String(raw)).replace(/[^\d]/g, '');
  if (digits.startsWith('00967')) {
    digits = digits.slice(5);
  } else if (digits.startsWith('967') && digits.length >= 10) {
    digits = digits.slice(3);
  }
  if (digits.length === 10 && digits.startsWith('07')) {
    digits = digits.slice(1);
  }
  return digits;
}

/**
 * Normalize Arabic & Latin display names strictly for duplicate detection:
 * - Trims and collapses whitespace
 * - Removes Arabic diacritics (tashkeel) and tatweel
 * - Unifies Alef variants (أ/إ/آ -> ا), Ta Marbuta (ة -> ه), Alif Maksura (ى -> ي)
 * - Lowercases
 */
export function normalizeArabicName(raw?: string | null): string {
  if (!raw) return '';
  return normalizeDigits(String(raw))
    .trim()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Stable 32-bit FNV-1a hex hash for generating deterministic ASCII Firestore IDs
 * from normalized Arabic names when a customer has no phone number.
 */
function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compute strict deduplication key for a customer/ledger record:
 * 1) Normalized phone (when >= 7 digits) — catches e.g. `772827039`, `+967 772 827 039`, `٧٧٢٨٢٧٠٣٩`
 * 2) Normalized full Arabic name (when phone is missing)
 */
export function buildAccountDedupeKey(
  record: { phone?: string | null; name?: string | null; id?: string },
  ownerScope?: string
): string {
  const prefix = ownerScope ? `${ownerScope}::` : '';
  const phone = normalizeYemeniPhone(record.phone);
  if (phone.length >= 7) {
    return `${prefix}phone:${phone}`;
  }
  const name = normalizeArabicName(record.name);
  if (name.length >= 2) {
    return `${prefix}name:${name}`;
  }
  return `${prefix}id:${record.id || Math.random().toString(36).slice(2)}`;
}

/**
 * Deterministic Firestore document ID for a customer ledger account.
 * Strictly matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars) so repeated writes/syncs
 * ALWAYS target the exact same document and NEVER create duplicates.
 */
export function buildDeterministicLedgerDocId(params: {
  ownerUid: string;
  isSuperAdmin?: boolean;
  phone?: string | null;
  name?: string | null;
  linkedUserId?: string | null;
}): string {
  const cleanOwner = params.ownerUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 14);
  const ownerPart = params.isSuperAdmin ? '' : `${cleanOwner}_`;
  const phone = normalizeYemeniPhone(params.phone);
  if (phone.length >= 7) {
    return `ledger_${ownerPart}${phone}`.slice(0, 120);
  }
  if (params.linkedUserId) {
    const cleanUid = params.linkedUserId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (cleanUid) return `ledger_${ownerPart}u_${cleanUid}`.slice(0, 120);
  }
  const normName = normalizeArabicName(params.name || 'customer');
  return `ledger_${ownerPart}n_${fnv1aHex(normName)}_${normName.length}`.slice(0, 120);
}

function getCreatedMs(ts: unknown): number {
  if (!ts) return Number.MAX_SAFE_INTEGER;
  if (typeof ts === 'number') return ts;
  if (typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof (ts as { seconds?: number }).seconds === 'number') {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Rank candidate duplicate customer records to pick ONE canonical survivor:
 * Priority:
 * 1) Linked to an active `users` profile (matching uid or normalized phone)
 * 2) Highest number of linked `ledgerEntries`
 * 3) Deterministic `ledger_` doc ID
 * 4) Non-zero balance / transaction activity
 * 5) Earliest `createdAt`
 */
export function pickCanonicalCustomer(
  group: CustomerAccount[],
  entryCountsByCustomerId: Map<string, number>,
  activeUserPhones: Set<string>,
  activeUserIds: Set<string>
): CustomerAccount {
  const sorted = [...group].sort((a, b) => {
    const aLinked =
      activeUserIds.has(a.id) ||
      activeUserIds.has(a.id.replace(/^(acct_|ledger_)/, '')) ||
      (normalizeYemeniPhone(a.phone).length >= 7 && activeUserPhones.has(normalizeYemeniPhone(a.phone)))
        ? 1
        : 0;
    const bLinked =
      activeUserIds.has(b.id) ||
      activeUserIds.has(b.id.replace(/^(acct_|ledger_)/, '')) ||
      (normalizeYemeniPhone(b.phone).length >= 7 && activeUserPhones.has(normalizeYemeniPhone(b.phone)))
        ? 1
        : 0;
    if (bLinked !== aLinked) return bLinked - aLinked;

    const aEntries = entryCountsByCustomerId.get(a.id) || 0;
    const bEntries = entryCountsByCustomerId.get(b.id) || 0;
    if (bEntries !== aEntries) return bEntries - aEntries;

    const aDet = a.id.startsWith('ledger_') ? 1 : 0;
    const bDet = b.id.startsWith('ledger_') ? 1 : 0;
    if (bDet !== aDet) return bDet - aDet;

    const aActivity = Math.abs(Number(a.totalDebit) || 0) + Math.abs(Number(a.totalCredit) || 0);
    const bActivity = Math.abs(Number(b.totalDebit) || 0) + Math.abs(Number(b.totalCredit) || 0);
    if (bActivity !== aActivity) return bActivity - aActivity;

    return getCreatedMs(a.createdAt) - getCreatedMs(b.createdAt);
  });
  return sorted[0];
}

/**
 * UI-Layer Zero-Duplicate Guard (`Map` keyed by normalized phone / name).
 * Guarantees that duplicate customer names NEVER render on screen even before
 * cloud cleanup finishes or while offline.
 */
export function deduplicateCustomersForDisplay(
  customers: CustomerAccount[],
  options?: { scopeByOwner?: boolean }
): {
  unique: CustomerAccount[];
  duplicateCount: number;
  aliasToCanonicalId: Map<string, string>;
} {
  const map = new Map<string, CustomerAccount[]>();
  for (const c of customers) {
    if (!c?.id) continue;
    const key = buildAccountDedupeKey(c, options?.scopeByOwner ? c.ownerId : undefined);
    const arr = map.get(key);
    if (arr) arr.push(c);
    else map.set(key, [c]);
  }

  const unique: CustomerAccount[] = [];
  const aliasToCanonicalId = new Map<string, string>();
  let duplicateCount = 0;
  const emptyCounts = new Map<string, number>();
  const emptySet = new Set<string>();

  for (const group of map.values()) {
    if (group.length === 1) {
      const only = group[0];
      unique.push(only);
      aliasToCanonicalId.set(only.id, only.id);
      continue;
    }
    duplicateCount += group.length - 1;
    const canonical = pickCanonicalCustomer(group, emptyCounts, emptySet, emptySet);
    // Keep highest recorded debit/credit safely without double-counting identical mirrored balances
    let bestDebit = Number(canonical.totalDebit) || 0;
    let bestCredit = Number(canonical.totalCredit) || 0;
    let bestPhone = canonical.phone || '';
    let bestNotes = canonical.notes || '';
    for (const item of group) {
      aliasToCanonicalId.set(item.id, canonical.id);
      if (item.id === canonical.id) continue;
      if (!bestPhone && item.phone) bestPhone = item.phone;
      if (!bestNotes && item.notes) bestNotes = item.notes;
      const d = Number(item.totalDebit) || 0;
      const cr = Number(item.totalCredit) || 0;
      // Sum distinct non-zero balances only if canonical had 0
      if (bestDebit === 0 && bestCredit === 0 && (d > 0 || cr > 0)) {
        bestDebit = d;
        bestCredit = cr;
      }
    }
    unique.push({
      ...canonical,
      phone: bestPhone || canonical.phone,
      notes: bestNotes || canonical.notes,
      totalDebit: bestDebit,
      totalCredit: bestCredit,
      balance: bestDebit - bestCredit,
    });
  }

  return { unique, duplicateCount, aliasToCanonicalId };
}

/**
 * UI-Layer Zero-Duplicate Guard for managed UserProfile lists (Agents & Clients).
 * Prefers active accounts & real Firebase Auth UIDs over orphaned manual duplicates.
 */
export function deduplicateUsersForDisplay(users: UserProfile[]): UserProfile[] {
  const byKey = new Map<string, UserProfile>();
  const scoreUser = (u: UserProfile): number => {
    let score = 0;
    if (u.role === 'super_admin') score += 1000;
    if (u.status === 'active') score += 100;
    if (u.uid && !u.uid.startsWith('usr_')) score += 50; // real Auth UID
    if (Math.abs(Number(u.balance) || 0) > 0) score += 20;
    if (u.parentAgentId) score += 5;
    return score;
  };

  for (const u of users) {
    if (!u?.uid) continue;
    const phone = normalizeYemeniPhone(u.phone);
    const key =
      u.role === 'super_admin'
        ? `admin:${u.uid}`
        : phone.length >= 7
          ? `phone:${phone}`
          : `uid:${u.uid}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, u);
    } else if (scoreUser(u) > scoreUser(existing)) {
      byKey.set(key, {
        ...u,
        balance: (Number(u.balance) || 0) !== 0 ? u.balance : existing.balance,
      });
    }
  }
  return Array.from(byKey.values());
}

/**
 * Find an existing duplicate customer by normalized phone (primary) or
 * normalized Arabic name (when phone is missing).
 */
export function findDuplicateCustomer(
  list: CustomerAccount[],
  candidate: { name: string; phone?: string },
  excludeId?: string
): CustomerAccount | null {
  const candPhone = normalizeYemeniPhone(candidate.phone);
  const candName = normalizeArabicName(candidate.name);

  for (const item of list) {
    if (!item?.id || item.id === excludeId) continue;
    const itemPhone = normalizeYemeniPhone(item.phone);
    if (candPhone.length >= 7 && itemPhone.length >= 7 && itemPhone === candPhone) {
      return item;
    }
    if (candPhone.length < 7 && candName.length >= 2 && normalizeArabicName(item.name) === candName) {
      return item;
    }
  }
  return null;
}

/**
 * Find an existing duplicate UserProfile (agent/client) by normalized phone
 * (primary) or normalized Arabic name (when phone is missing).
 */
export function findDuplicateUser(
  list: UserProfile[],
  candidate: { name: string; phone?: string },
  excludeUid?: string
): UserProfile | null {
  const candPhone = normalizeYemeniPhone(candidate.phone);
  const candName = normalizeArabicName(candidate.name);

  for (const u of list) {
    if (!u?.uid || u.uid === excludeUid) continue;
    const uPhone = normalizeYemeniPhone(u.phone);
    if (candPhone.length >= 7 && uPhone.length >= 7 && uPhone === candPhone) {
      return u;
    }
    if (candPhone.length < 7 && candName.length >= 2 && normalizeArabicName(u.name) === candName) {
      return u;
    }
  }
  return null;
}
