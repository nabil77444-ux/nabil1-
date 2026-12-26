import React, { useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import {
  getSyncCooldownRemainingMs,
  MANUAL_SYNC_COOLDOWN_MS,
  QUOTA_EXCEEDED_MESSAGE_AR,
} from '../lib/quotaOptimizer';
import { waitForServerWriteAck } from '../services/trueSyncEngine';

interface GlobalSyncButtonProps {
  compact?: boolean;
  onDarkHeader?: boolean;
  className?: string;
  label?: string;
}

/**
 * Unified real Firestore Sync Button (`GlobalSyncButton.tsx`).
 * Mounted across HomeScreen and EVERY sub-screen via SubScreenShell.
 * Guarantees:
 * 1. 15-second cooldown to prevent rapid taps from exhausting daily read quota.
 * 2. Flush offline queue via `syncNow()` -> `waitForPendingWrites(db)`.
 * 3. Hard 10-second safety timeout + `finally` unlock so spinner NEVER gets stuck.
 */
export const GlobalSyncButton: React.FC<GlobalSyncButtonProps> = ({
  compact = false,
  onDarkHeader = false,
  className = '',
  label = 'مزامنة',
}) => {
  const { syncNow, isSyncing, isOnline, quotaExceeded, pendingOfflineSyncCount } = useFirebase();
  const { notifyInfo } = useFeedback();
  const [running, setRunning] = useState(false);
  const inFlightRef = useRef(false);

  const busy = running || isSyncing;

  const handleSyncClick = async () => {
    if (inFlightRef.current) return;
    if (!isOnline) {
      notifyInfo('وضع عدم الاتصال', 'أنت غير متصل بالإنترنت حالياً — العمليات محفوظة محلياً بأمان وسيتم رفعها تلقائياً.');
      return;
    }
    if (quotaExceeded) {
      notifyInfo('وضع الحماية المحلية', QUOTA_EXCEEDED_MESSAGE_AR);
      return;
    }
    const remainingMs = getSyncCooldownRemainingMs('manual_sync', MANUAL_SYNC_COOLDOWN_MS);
    if (remainingMs > 0) {
      const remainingSec = Math.max(1, Math.ceil(remainingMs / 1000));
      notifyInfo(
        'تم التحديث قبل قليل',
        `انتظر ${remainingSec} ثانية قبل المزامنة مجدداً لحماية حصة القراءات.`
      );
      return;
    }

    inFlightRef.current = true;
    setRunning(true);
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        (async () => {
          await syncNow();
          await waitForServerWriteAck(3500);
          try {
            if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
              navigator.vibrate(25);
            }
          } catch {
            // ignore on unsupported devices
          }
        })(),
        new Promise<void>((resolve) => {
          safetyTimer = setTimeout(resolve, 10_000);
        }),
      ]);
    } finally {
      if (safetyTimer) clearTimeout(safetyTimer);
      inFlightRef.current = false;
      setRunning(false);
    }
  };

  if (compact) {
    return (
      <button
        type="button"
        onClick={handleSyncClick}
        disabled={busy}
        title="مزامنة حقيقية مع السيرفر"
        aria-label="مزامنة حقيقية مع السيرفر"
        className={`relative w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center active:scale-95 transition-all shrink-0 disabled:opacity-75 ${
          onDarkHeader
            ? 'bg-white/15 hover:bg-white/25 border border-blue-200/65 text-white'
            : 'bg-blue-50 dark:bg-blue-950/50 border border-blue-300/80 dark:border-blue-700/70 text-[#12367A] dark:text-blue-200'
        } ${className}`}
      >
        <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
        {pendingOfflineSyncCount > 0 && !busy && (
          <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-amber-500 text-white text-[9px] font-black flex items-center justify-center border border-white dark:border-slate-900 tabular-nums">
            {pendingOfflineSyncCount > 99 ? '99+' : pendingOfflineSyncCount}
          </span>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleSyncClick}
      disabled={busy}
      className={`h-8 sm:h-9 px-2.5 rounded-xl border text-[11px] font-extrabold flex items-center gap-1.5 active:scale-95 transition-all whitespace-nowrap shrink-0 disabled:opacity-75 ${
        onDarkHeader
          ? 'bg-white/15 hover:bg-white/25 border-blue-200/65 text-white'
          : 'bg-blue-50 dark:bg-blue-950/50 border-blue-300/80 dark:border-blue-700 text-[#12367A] dark:text-blue-200'
      } ${className}`}
    >
      <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${busy ? 'animate-spin' : ''}`} />
      <span>{busy ? 'جاري التحديث...' : label}</span>
      {pendingOfflineSyncCount > 0 && !busy && (
        <span className="min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[9.5px] font-black flex items-center justify-center tabular-nums">
          {pendingOfflineSyncCount}
        </span>
      )}
    </button>
  );
};
