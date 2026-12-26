/**
 * Universal null/undefined/Timestamp safety utilities for TAIBAH NET.
 * Eliminates "Objects are not valid as a React child" and
 * "Cannot read properties of undefined" crashes across all screens,
 * reports, invoices, cards, and offline caches.
 */

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function normalizeDigitsLite(input: string): string {
  return input
    .trim()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
}

export function safeTimestampMs(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const asNum = Number(normalizeDigitsLite(trimmed));
    if (Number.isFinite(asNum) && asNum > 1_000_000_000) return asNum;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  if (typeof value === 'object') {
    const obj = value as {
      toMillis?: () => number;
      toDate?: () => Date;
      seconds?: number;
      _seconds?: number;
      nanoseconds?: number;
      _nanoseconds?: number;
    };
    try {
      if (typeof obj.toMillis === 'function') {
        const ms = obj.toMillis();
        return Number.isFinite(ms) ? ms : fallback;
      }
      if (typeof obj.toDate === 'function') {
        const d = obj.toDate();
        if (d instanceof Date) {
          const ms = d.getTime();
          return Number.isFinite(ms) ? ms : fallback;
        }
      }
    } catch {
      // Fall through to plain object seconds extraction
    }
    const secs =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : NaN;
    if (Number.isFinite(secs)) {
      const nanos =
        typeof obj.nanoseconds === 'number'
          ? obj.nanoseconds
          : typeof obj._nanoseconds === 'number'
            ? obj._nanoseconds
            : 0;
      return Math.round(secs * 1000 + nanos / 1_000_000);
    }
  }
  return fallback;
}

export function safeDate(value: unknown, fallback: Date | null = null): Date | null {
  const ms = safeTimestampMs(value, NaN);
  if (!Number.isFinite(ms)) return fallback;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? fallback : d;
}

export function safeText(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  // Never pass a raw Firestore Timestamp or plain object directly into React JSX
  const d = safeDate(value, null);
  if (d) {
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }
  return fallback;
}

export function safeNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const cleaned = normalizeDigitsLite(value).replace(/[^\d.-]/g, '');
    if (!cleaned) return fallback;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

export function safeArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}
