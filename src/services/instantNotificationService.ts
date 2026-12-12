import { Capacitor, registerPlugin } from '@capacitor/core';
import type { AppRoute, UserRole } from '../types/taibah';

interface TaibahOrdersNotifierPlugin {
  requestNotificationPermission(): Promise<{ granted: boolean; notificationsEnabled?: boolean }>;
  checkNotificationPermission(): Promise<{
    granted: boolean;
    runtimeGranted?: boolean;
    notificationsEnabled?: boolean;
    sdkInt?: number;
  }>;
  openNotificationSettings(): Promise<{ opened: boolean; error?: string }>;
  showOrderNotification(options: {
    id: string;
    title: string;
    body: string;
    route: string;
  }): Promise<{ shown: boolean; permissionGranted: boolean }>;
  checkPendingRouteIntent(): Promise<{ route: string }>;
  configureOrdersBackgroundCheck(options: {
    uid: string;
    role: string;
    projectId: string;
    databaseId: string;
    apiKey: string;
    refreshToken: string;
    idToken: string;
    seedEventIds?: string[];
  }): Promise<{ scheduled: boolean; error?: string }>;
  clearOrdersBackgroundCheck(): Promise<{ cleared: boolean }>;
  addListener(
    eventName: 'openNotificationRoute',
    listenerFunc: (data: { route?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const TaibahOrdersNotifier = registerPlugin<TaibahOrdersNotifierPlugin>('TaibahUpdateNotifier');

const NOTIFIED_EVENT_IDS_KEY = 'taibah_notified_event_ids_v1';
const MAX_NOTIFIED_EVENT_IDS = 250;

let cachedNotifiedSet: Set<string> | null = null;

function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

function loadNotifiedSet(): Set<string> {
  if (cachedNotifiedSet) return cachedNotifiedSet;
  const set = new Set<string>();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(NOTIFIED_EVENT_IDS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string' && item.trim()) {
              set.add(item.trim());
            }
          }
        }
      }
    }
  } catch {
    // ignore corrupted storage
  }
  cachedNotifiedSet = set;
  return set;
}

function persistNotifiedSet(set: Set<string>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    let list = Array.from(set);
    if (list.length > MAX_NOTIFIED_EVENT_IDS) {
      list = list.slice(list.length - MAX_NOTIFIED_EVENT_IDS);
      cachedNotifiedSet = new Set(list);
    }
    window.localStorage.setItem(NOTIFIED_EVENT_IDS_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

export function hasEventBeenNotified(eventId: string): boolean {
  if (!eventId) return false;
  return loadNotifiedSet().has(eventId);
}

export function markEventNotified(eventId: string): void {
  if (!eventId) return;
  const set = loadNotifiedSet();
  if (set.has(eventId)) return;
  set.add(eventId);
  persistNotifiedSet(set);
}

export function markEventsNotifiedBatch(eventIds: string[]): void {
  if (!eventIds.length) return;
  const set = loadNotifiedSet();
  let changed = false;
  for (const id of eventIds) {
    if (id && !set.has(id)) {
      set.add(id);
      changed = true;
    }
  }
  if (changed) persistNotifiedSet(set);
}

export function getNotifiedEventIdsList(): string[] {
  return Array.from(loadNotifiedSet()).slice(-120);
}

export type AlertSoundKind =
  | 'topup'
  | 'registration'
  | 'password_reset'
  | 'topup_approved'
  | 'topup_rejected'
  | 'notification';

/**
 * Plays a clear dual-tone synthesized Web Audio alert chime (no external audio URL)
 * and triggers gentle haptic vibration when supported.
 */
export function playAlertChimeAndVibrate(kind: AlertSoundKind = 'notification'): void {
  try {
    if (typeof window !== 'undefined') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const now = ctx.currentTime;
        const notes =
          kind === 'topup_rejected'
            ? [587.33, 440]
            : kind === 'topup_approved'
              ? [659.25, 880, 1046.5]
              : [783.99, 1046.5, 1318.5];

        notes.forEach((freq, idx) => {
          const start = now + idx * 0.11;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.14, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(start);
          osc.stop(start + 0.24);
        });

        window.setTimeout(() => {
          void ctx.close().catch(() => {});
        }, 700);
      }
    }
  } catch {
    // Ignore autoplay restriction before first user gesture
  }

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([180, 90, 180]);
    }
  } catch {
    // Ignore vibration errors
  }
}

export interface NotificationSystemStatus {
  granted: boolean;
  denied: boolean;
  supported: boolean;
  isNativeAndroid: boolean;
  notificationsEnabled: boolean;
}

export async function getNotificationSystemStatus(): Promise<NotificationSystemStatus> {
  const nativeAndroid = isNativeAndroid();
  if (nativeAndroid) {
    try {
      const res = await TaibahOrdersNotifier.checkNotificationPermission();
      const granted = Boolean(res?.granted);
      const enabled = res?.notificationsEnabled !== false;
      return {
        granted: granted && enabled,
        denied: !granted || !enabled,
        supported: true,
        isNativeAndroid: true,
        notificationsEnabled: enabled,
      };
    } catch {
      return {
        granted: false,
        denied: false,
        supported: true,
        isNativeAndroid: true,
        notificationsEnabled: false,
      };
    }
  }

  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      granted: false,
      denied: false,
      supported: false,
      isNativeAndroid: false,
      notificationsEnabled: false,
    };
  }

  const perm = Notification.permission;
  return {
    granted: perm === 'granted',
    denied: perm === 'denied',
    supported: true,
    isNativeAndroid: false,
    notificationsEnabled: perm === 'granted',
  };
}

export async function requestUnifiedNotificationPermission(): Promise<NotificationSystemStatus> {
  const nativeAndroid = isNativeAndroid();
  if (nativeAndroid) {
    try {
      const res = await TaibahOrdersNotifier.requestNotificationPermission();
      const granted = Boolean(res?.granted);
      const status = await getNotificationSystemStatus();
      return {
        ...status,
        granted: granted && status.notificationsEnabled,
        denied: !(granted && status.notificationsEnabled),
      };
    } catch {
      return getNotificationSystemStatus();
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window) {
    try {
      await Notification.requestPermission();
    } catch {
      // ignore
    }
  }
  return getNotificationSystemStatus();
}

export async function openNativeNotificationSettings(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await TaibahOrdersNotifier.openNotificationSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

/**
 * Dispatches a real system notification (Android status bar Heads-Up via native plugin,
 * or Web Notification API on browser) along with sound + vibration.
 * Automatically deduplicates by `id` in localStorage unless `force: true`.
 */
export async function dispatchSystemOrderNotification(params: {
  id: string;
  title: string;
  body: string;
  route: AppRoute;
  kind?: AlertSoundKind;
  force?: boolean;
  playSound?: boolean;
}): Promise<{ shown: boolean; deduplicated: boolean }> {
  const cleanId = params.id.trim();
  if (!params.force && cleanId && hasEventBeenNotified(cleanId)) {
    return { shown: false, deduplicated: true };
  }

  if (cleanId && !params.force) {
    markEventNotified(cleanId);
  }

  if (params.playSound !== false) {
    playAlertChimeAndVibrate(params.kind || 'notification');
  }

  if (isNativeAndroid()) {
    try {
      const res = await TaibahOrdersNotifier.showOrderNotification({
        id: cleanId || `order_${Date.now()}`,
        title: params.title,
        body: params.body,
        route: params.route || 'notifications',
      });
      return { shown: Boolean(res?.shown), deduplicated: false };
    } catch {
      return { shown: false, deduplicated: false };
    }
  }

  // Web Notification API fallback when granted
  try {
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      const n = new Notification(params.title, {
        body: params.body,
        icon: '/pwa-192x192.png',
        tag: cleanId || undefined,
        dir: 'rtl',
        lang: 'ar',
      });
      n.onclick = () => {
        try {
          window.focus();
          window.dispatchEvent(
            new CustomEvent('taibah:open-notification-route', {
              detail: { route: params.route || 'notifications' },
            })
          );
        } catch {
          // ignore
        }
        n.close();
      };
      return { shown: true, deduplicated: false };
    }
  } catch {
    // Non-fatal on restricted web views
  }

  return { shown: false, deduplicated: false };
}

export async function syncBackgroundOrdersMonitor(params: {
  uid: string;
  role: UserRole;
  projectId: string;
  databaseId: string;
  apiKey: string;
  refreshToken: string;
  idToken: string;
  seedEventIds?: string[];
}): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const mergedSeeds = Array.from(
      new Set([...(params.seedEventIds || []), ...getNotifiedEventIdsList()])
    ).slice(-160);
    const res = await TaibahOrdersNotifier.configureOrdersBackgroundCheck({
      uid: params.uid,
      role: params.role,
      projectId: params.projectId,
      databaseId: params.databaseId || '(default)',
      apiKey: params.apiKey,
      refreshToken: params.refreshToken,
      idToken: params.idToken,
      seedEventIds: mergedSeeds,
    });
    return Boolean(res?.scheduled);
  } catch {
    return false;
  }
}

export async function clearBackgroundOrdersMonitor(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await TaibahOrdersNotifier.clearOrdersBackgroundCheck();
  } catch {
    // non-fatal
  }
}

const VALID_NOTIFICATION_ROUTES: ReadonlySet<string> = new Set<AppRoute>([
  'home',
  'direct_sale',
  'stock_count',
  'electronic_cards',
  'invoices',
  'sales_list',
  'customers',
  'packages',
  'topup_requests',
  'agents_management',
  'recall_cards',
  'reports',
  'notifications',
  'settings',
  'task_scheduler',
]);

export function sanitizeNotificationRoute(raw?: string | null): AppRoute | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return VALID_NOTIFICATION_ROUTES.has(trimmed) ? (trimmed as AppRoute) : null;
}

export async function consumePendingNotificationRoute(): Promise<AppRoute | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await TaibahOrdersNotifier.checkPendingRouteIntent();
    return sanitizeNotificationRoute(res?.route);
  } catch {
    return null;
  }
}

export function subscribeNotificationRouteOpen(
  onRoute: (route: AppRoute) => void
): () => void {
  let nativeHandle: { remove: () => Promise<void> } | null = null;
  let disposed = false;

  const onWebEvent = (ev: Event) => {
    const detail = (ev as CustomEvent<{ route?: string }>).detail;
    const valid = sanitizeNotificationRoute(detail?.route);
    if (valid) onRoute(valid);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('taibah:open-notification-route', onWebEvent);
  }

  if (isNativeAndroid()) {
    void TaibahOrdersNotifier.addListener('openNotificationRoute', (payload) => {
      const valid = sanitizeNotificationRoute(payload?.route);
      if (valid) onRoute(valid);
    })
      .then((handle) => {
        if (disposed) {
          void handle.remove().catch(() => {});
        } else {
          nativeHandle = handle;
        }
      })
      .catch(() => {});
  }

  return () => {
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('taibah:open-notification-route', onWebEvent);
    }
    if (nativeHandle) {
      void nativeHandle.remove().catch(() => {});
      nativeHandle = null;
    }
  };
}
