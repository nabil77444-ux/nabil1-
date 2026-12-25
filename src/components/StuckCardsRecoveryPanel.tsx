import React, { useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  useFirebase,
  type StuckCardsRecoveryResult,
  type StuckCardsScanReport,
} from '../contexts/FirebaseContext';
import { EXCLUSIVE_PACKAGES, formatCount } from '../types/taibah';

interface StuckCardsRecoveryPanelProps {
  compact?: boolean;
  hideNumbers?: boolean;
}

export const StuckCardsRecoveryPanel: React.FC<StuckCardsRecoveryPanelProps> = ({
  compact = false,
  hideNumbers = false,
}) => {
  const { profile, scanStuckCards, recoverStuckCards } = useFirebase();
  const [scanning, setScanning] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [report, setReport] = useState<StuckCardsScanReport | null>(null);
  const [lastResult, setLastResult] = useState<StuckCardsRecoveryResult | null>(null);
  const [expanded, setExpanded] = useState(!compact);

  if (profile?.role !== 'super_admin') return null;

  const handleScan = async () => {
    if (scanning || recovering) return;
    setScanning(true);
    setLastResult(null);
    setExpanded(true);
    try {
      const res = await scanStuckCards();
      setReport(res);
    } finally {
      setScanning(false);
    }
  };

  const handleRecover = async () => {
    if (recovering || scanning || !report || report.totalStuck === 0) return;
    setRecovering(true);
    try {
      const res = await recoverStuckCards(report);
      setLastResult(res);
      if (res.ok) {
        setReport((prev) =>
          prev
            ? {
                ...prev,
                stuckCards: [],
                totalStuck: 0,
                staleReservationCount: 0,
                countsByPkg: EXCLUSIVE_PACKAGES.reduce<Record<string, number>>((acc, p) => {
                  acc[p.id] = 0;
                  return acc;
                }, {}),
              }
            : null
        );
      }
    } finally {
      setRecovering(false);
    }
  };

  return (
    <section
      dir="rtl"
      className="rounded-2xl bg-white dark:bg-slate-900 border border-[#1E3A8A]/20 dark:border-blue-500/35 p-3.5 shadow-sm space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-8 h-8 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300/80 dark:border-amber-600/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
            <SearchCheck className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white leading-snug">
              فحص واسترجاع الكروت المعلّقة
            </h3>
            <p className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
              يسترجع الكروت غير المباعة فقط دون المساس بأي كرت مباع أو مُغذّى
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={scanning || recovering}
          onClick={() => void handleScan()}
          className="min-h-[36px] px-3 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-xs font-extrabold flex items-center gap-1.5 shadow-xs active:scale-95 transition-transform disabled:opacity-60 whitespace-nowrap"
        >
          {scanning ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>جاري الفحص...</span>
            </>
          ) : (
            <>
              <SearchCheck className="w-3.5 h-3.5 shrink-0" />
              <span>فحص الآن</span>
            </>
          )}
        </button>
      </div>

      {lastResult && (
        <div
          className={`rounded-xl px-3 py-2 text-xs font-bold flex items-start justify-between gap-2 border ${
            lastResult.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-700/60 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-700/60 text-red-800 dark:text-red-200'
          }`}
        >
          <div className="flex items-start gap-1.5 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{lastResult.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setLastResult(null)}
            aria-label="إغلاق النتيجة"
            className="p-0.5 opacity-70 hover:opacity-100 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {expanded && report && (
        <div className="space-y-2.5 pt-1 border-t border-slate-100 dark:border-slate-800">
          <div className="grid grid-cols-2 gap-2 text-center tabular-nums">
            <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-700/40 px-2.5 py-2">
              <div className="text-[10px] font-bold text-amber-800 dark:text-amber-300">
                كروت معلّقة قابلة للاسترجاع
              </div>
              <div className="text-base font-extrabold text-amber-900 dark:text-amber-200">
                {formatCount(report.totalStuck, hideNumbers)}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-700/40 px-2.5 py-2">
              <div className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300 flex items-center justify-center gap-1">
                <ShieldCheck className="w-3 h-3" />
                <span>كروت مباعة محمية</span>
              </div>
              <div className="text-base font-extrabold text-emerald-900 dark:text-emerald-200">
                {formatCount(report.protectedSoldCount, hideNumbers)}
              </div>
            </div>
          </div>

          {report.totalStuck > 0 ? (
            <>
              <div className="grid grid-cols-4 gap-1.5 text-center tabular-nums">
                {EXCLUSIVE_PACKAGES.map((pkg) => {
                  const cnt = Number(report.countsByPkg?.[pkg.id] ?? 0);
                  return (
                    <div
                      key={pkg.id}
                      className={`rounded-lg px-1 py-1.5 border text-[10px] font-extrabold ${
                        cnt > 0
                          ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 text-amber-900 dark:text-amber-200'
                          : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200/80 dark:border-slate-700 text-slate-400'
                      }`}
                    >
                      <div>{pkg.price}</div>
                      <div className="text-xs font-black">{formatCount(cnt, hideNumbers)}</div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={recovering}
                onClick={() => void handleRecover()}
                className="w-full min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-2 shadow-sm active:scale-[0.99] transition-transform"
              >
                {recovering ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>جاري استرجاع الكروت للمخزون...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="w-4 h-4 shrink-0" />
                    <span>
                      استرجاع الكروت المعلّقة للمخزون الآن ({formatCount(report.totalStuck, hideNumbers)})
                    </span>
                  </>
                )}
              </button>
            </>
          ) : (
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/50 px-3 py-2 text-center text-[11px] font-extrabold text-emerald-800 dark:text-emerald-300">
              المخزون سليم 100% — لا توجد أي كروت معلّقة حالياً
            </div>
          )}
        </div>
      )}
    </section>
  );
};
