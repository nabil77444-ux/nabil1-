import { normalizeDigits } from './firebase';
import { hashPasswordWithSaltSync } from './localAuthVault';

/**
 * Taibah Net Official Automated Bot Helpers («روبوت شبكة طيبة نت»):
 * - Cryptographically strong temporary password generator (`TN-XXXXXX`, 30-min validity)
 * - Official Arabic WhatsApp / SMS message templates
 * - Deterministic non-PII reset token doc key derivation (pure-JS SHA-256)
 * - Safe HTTPS-only external webhook dispatcher (SSRF-hardened)
 */

export const BOT_TEMP_PASSWORD_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const BOT_ACTOR_ID = 'taibah_bot';
export const BOT_DISPLAY_NAME = 'روبوت شبكة طيبة نت';

/**
 * Generates an official temporary password as a pure 6-digit number (100000–999999, e.g., 461699).
 * Easy to tap-copy on mobile WhatsApp / SMS without any prefixes or dashes.
 */
export function generateBotTempPassword(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const num = 100000 + (buf[0] % 900000);
    return String(num);
  }
  const num = 100000 + Math.floor(Math.random() * 900000);
  return String(num);
}

/**
 * Normalizes a phone or email identifier and derives a deterministic, non-PII
 * Firestore document ID for `passwordResetTokens/{docId}` (valid `[a-zA-Z0-9_-]{1,128}`).
 */
export function computeResetTokenDocId(rawIdentifier: string): string {
  const cleaned = normalizeDigits(rawIdentifier || '').trim().toLowerCase();
  if (!cleaned) return '';
  let canonical = cleaned;
  if (!cleaned.includes('@')) {
    canonical = cleaned.replace(/[^\d]/g, '').replace(/^00967|^967/, '');
  } else if (cleaned.endsWith('@taibah.net')) {
    const prefix = cleaned.split('@')[0].replace(/[^\d]/g, '').replace(/^00967|^967/, '');
    if (prefix.length >= 7) {
      canonical = prefix;
    }
  }
  if (!canonical) return '';
  const digest = hashPasswordWithSaltSync(canonical, 'taibah_reset_lookup_v1', 2);
  return `rst_${digest.slice(0, 48)}`;
}

/**
 * Official Arabic message for temporary password recovery.
 * Places the pure 6-digit numeric code completely ALONE on its own blank-bordered line
 * so the user can tap-copy the digits directly from WhatsApp or SMS without extra text.
 */
export function buildPasswordResetBotMessage(
  userName: string,
  tempCode: string,
  validityMinutes = 30
): string {
  const cleanName = (userName || 'العميل الكريم').trim();
  const cleanCode = normalizeDigits(tempCode || '').trim();
  return [
    'شبكة طيبة نت اللاسلكية 🌐',
    `مرحباً ${cleanName}، رمز استعادة كلمة المرور المؤقتة لحسابك:`,
    '',
    cleanCode,
    '',
    `صالح لمدة ${validityMinutes} دقيقة فقط.`,
    'انسخ الرقم أعلاه وسجّل الدخول برقم هاتفك، ثم عيّن كلمة مرورك الجديدة فوراً.',
  ].join('\n');
}

/**
 * Official Arabic message for automatic / admin account activation.
 */
export function buildAccountActivatedBotMessage(userName?: string): string {
  const cleanName = (userName || '').trim();
  if (cleanName) {
    return [
      'شبكة طيبة نت اللاسلكية 🌐',
      `مرحباً ${cleanName}، تم تفعيل الحساب بنجاح ✅`,
      'يمكنك الآن فتح التطبيق وتشغيل حسابك.',
    ].join('\n');
  }
  return 'شبكة طيبة نت اللاسلكية 🌐 — تم تفعيل الحساب بنجاح ✅ يمكنك الآن فتح التطبيق وتشغيل حسابك.';
}

/**
 * Validates an optional webhook URL strictly to `https://` and blocks loopback,
 * RFC1918 private networks, link-local metadata IPs, and internal hostnames.
 */
export function isSafeExternalWebhookUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host.length > 253) return false;
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return false;
    }
    // Block IPv4 loopback, private, link-local, metadata ranges
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      const parts = host.split('.').map(Number);
      if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
      const [a, b] = parts;
      if (a === 127 || a === 10 || a === 0) return false;
      if (a === 169 && b === 254) return false;
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface BotWebhookPayload {
  event: 'password_reset' | 'account_activated';
  phone: string;
  name: string;
  message: string;
  tempCode?: string;
  expiresAtMs?: number;
  role?: string;
  timestamp: string;
}

/**
 * Non-blocking webhook dispatcher for optional WhatsApp API / SMS gateway integration.
 * Never throws or blocks core app operations.
 */
export async function dispatchBotWebhook(
  webhookUrl: string | undefined,
  webhookToken: string | undefined,
  payload: BotWebhookPayload
): Promise<boolean> {
  const cleanUrl = (webhookUrl || '').trim();
  if (!cleanUrl || !isSafeExternalWebhookUrl(cleanUrl)) {
    return false;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = window.setTimeout(() => controller?.abort(), 5000);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const cleanToken = (webhookToken || '').trim();
    if (cleanToken) {
      headers.Authorization = `Bearer ${cleanToken}`;
    }
    const resp = await fetch(cleanUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller?.signal,
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Formats a Yemeni phone number for WhatsApp `wa.me` links (adds 967 country code when local).
 */
export function formatPhoneForWhatsApp(rawPhone: string): string {
  const digits = normalizeDigits(rawPhone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('967')) return digits;
  if (digits.startsWith('0') && digits.length >= 9) return `967${digits.slice(1)}`;
  if (digits.length === 9 && digits.startsWith('7')) return `967${digits}`;
  return digits;
}

export function buildWhatsAppSendUrl(rawPhone: string, message: string): string {
  const phone = formatPhoneForWhatsApp(rawPhone);
  const encoded = encodeURIComponent(message);
  return phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function buildSmsSendUrl(rawPhone: string, message: string): string {
  const phone = normalizeDigits(rawPhone || '').replace(/[^\d+]/g, '');
  const encoded = encodeURIComponent(message);
  return phone ? `sms:${phone}?body=${encoded}` : `sms:?body=${encoded}`;
}

export function triggerExternalSendLink(url: string): void {
  try {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch {
    window.location.href = url;
  }
}
