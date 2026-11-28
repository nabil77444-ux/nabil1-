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
 * Generates an official temporary password in the format `TN-XXXXXX` (6 random digits).
 */
export function generateBotTempPassword(): string {
  const digits: number[] = [];
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(6);
    crypto.getRandomValues(buf);
    for (let i = 0; i < 6; i++) {
      digits.push(buf[i] % 10);
    }
  } else {
    for (let i = 0; i < 6; i++) {
      digits.push(Math.floor(Math.random() * 10));
    }
  }
  return `TN-${digits.join('')}`;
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
 */
export function buildPasswordResetBotMessage(
  userName: string,
  tempCode: string,
  validityMinutes = 30
): string {
  const cleanName = (userName || 'العميل الكريم').trim();
  return [
    'شبكة طيبة نت اللاسلكية 🌐',
    `مرحباً ${cleanName}، تم تجهيز رمز استعادة كلمة المرور لحسابك بنجاح:`,
    `كلمة المرور المؤقتة: ${tempCode}`,
    `صالحة لمدة ${validityMinutes} دقيقة فقط.`,
    'سجّل الدخول الآن برقم هاتفك وهذا الرمز، وسيطلب منك التطبيق تعيين كلمة مرور جديدة فوراً.',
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
