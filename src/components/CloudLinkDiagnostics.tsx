import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudAlert,
  CloudOff,
  Copy,
  DatabaseBackup,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { ACTIVE_FIRESTORE_TRANSPORT } from '../lib/firebase';
import {
  getSessionReadCount,
  QUOTA_EXCEEDED_MESSAGE_AR,
  subscribeSessionReads,
} from '../lib/quotaOptimizer';
import {
  buildDiagnosticsCopyText,
  computeAdminWatchdog,
  getPassiveCloudHealth,
  repairCorruptedFirestoreCacheSafely,
  runCloudDiagnostics,
  type CloudDiagnosticsReport,
} from '../services/trueSyncEngine';
import { formatCount, formatDateTimeAr, getRoleArabicLabel, type AppRoute } from '../types/taibah';

interface CloudLinkStatusIconProps {
  onClick: () => void;
  onDarkHeader?: boolean;
}

/**
 * Interactive Cloud Status Icon for the HomeScreen header/toolbar.
 * Green = healthy & connected | Amber = syncing / pending offline | Red = link/DB error.
 */
export const CloudLinkStatusIcon: React.FC<CloudLinkStatusIconProps> = ({
  onClick,
  onDarkHeader = false,
}) => {
  const { isOnline, firestoreConnected, isSyncing, pendingOfflineSyncCount, lastInventoryError } =
    useFirebase();
  const health = getPassiveCloudHealth({
    isOnline,
    firestoreConnected,
    isSyncing,
    pendingOfflineCount: pendingOfflineSyncCount,
    lastError: lastInventoryError,
  });

  const colorClasses =
    health === 'healthy'
      ? onDarkHeader
        ? 'bg-emerald-500/25 border-emerald-300/80 text-emerald-200 hover:bg-emerald-500/35'
        : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-400 text-emerald-600 dark:text-emerald-300'
      : health === 'warning'
        ? onDarkHeader
          ? 'bg-amber-500/25 border-amber-300/80 text-amber-200 hover:bg-amber-500/35'
          : 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 text-amber-600 dark:text-amber-300'
        : onDarkHeader
          ? 'bg-red-500/30 border-red-300/85 text-red-100 hover:bg-red-500/40'
          : 'bg-red-50 dark:bg-red-950/50 border-red-400 text-red-600 dark:text-red-300';

  return (
    <button
      type="button"
      onClick={onClick}
      title="ربط السحابة وفحص قاعدة البيانات"
      aria-label="ربط السحابة وفحص قاعدة البيانات"
      className={`relative w-9 h-9 sm:w-10 sm:h-10 rounded-full border flex items-center justify-center active:scale-95 transition-all shrink-0 shadow-xs ${colorClasses}`}
    >
      {health === 'healthy' ? (
        <Cloud className="w-4 h-4 sm:w-[18px] sm:h-[18px]" strokeWidth={2.4} />
      ) : health === 'warning' ? (
        <CloudOff className={`w-4 h-4 sm:w-[18px] sm:h-[18px] ${isSyncing ? 'animate-pulse' : ''}`} strokeWidth={2.3} />
      ) : (
        <CloudAlert className="w-4 h-4 sm:w-[18px] sm:h-[18px]" strokeWidth={2.4} />
      )}
      {pendingOfflineSyncCount > 0 ? (
        <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-amber-500 text-white text-[9px] font-black flex items-center justify-center border border-[#12367A] tabular-nums">
          {pendingOfflineSyncCount > 99 ? '99+' : pendingOfflineSyncCount}
        </span>
      ) : (
        <span
          className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 ${
            onDarkHeader ? 'border-[#12367A]' : 'border-white dark:border-slate-900'
          } ${
            health === 'healthy'
              ? 'bg-emerald-400'
              : health === 'warning'
                ? 'bg-amber-400'
                : 'bg-red-500'
          }`}
        />
      )}
    </button>
  );
};

interface CloudLinkDiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
  onNavigate?: (route: AppRoute) => void;
}

export const CloudLinkDiagnosticsModal: React.FC<CloudLinkDiagnosticsModalProps> = ({
  open,
  onClose,
  onNavigate,
}) => {
  const { profile, topupRequests, firestoreConnected, quotaExceeded, syncNow, exportCloudBackup } =
    useFirebase();
  const { notifySuccess, notifyError, notifyInfo } = useFeedback();
  const [report, setReport] = useState<CloudDiagnosticsReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [sessionReads, setSessionReads] = useState<number>(() => getSessionReadCount());

  const isAdmin = profile?.role === 'super_admin';
  const watchdog = isAdmin ? computeAdminWatchdog(topupRequests) : null;

  useEffect(() => {
    if (!open) return;
    return subscribeSessionReads((total) => setSessionReads(total));
  }, [open]);

  const handleRunScan = useCallback(async () => {
    setScanning(true);
    try {
      const next = await runCloudDiagnostics(profile, { liveConnected: firestoreConnected });
      setReport(next);
    } catch {
      notifyError('تعذر إكمال الفحص', 'يرجى المحاولة مرة أخرى.');
    } finally {
      setScanning(false);
    }
  }, [firestoreConnected, notifyError, profile]);

  if (!open) return null;

  const handleActivateAndFlush = async () => {
    setFlushing(true);
    try {
      await syncNow();
      await handleRunScan();
      notifySuccess('تم تنشيط الربط ورفع العمليات المعلّقة');
    } catch {
      notifyError('تعذر تنشيط الربط', 'تحقق من اتصال الإنترنت.');
    } finally {
      setFlushing(false);
    }
  };

  const handleRepairCache = async () => {
    setRepairing(true);
    try {
      const res = await repairCorruptedFirestoreCacheSafely();
      if (res.ok) {
        notifySuccess(res.message);
        await syncNow();
        await handleRunScan();
      } else {
        notifyError('تعذر إصلاح الكاش', res.message);
      }
    } finally {
      setRepairing(false);
    }
  };

  const handleCopyReport = async () => {
    if (!report) return;
    const text = buildDiagnosticsCopyText(report);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        notifySuccess('تم نسخ تقرير التشخيص إلى الحافظة');
      } else {
        notifyInfo('تقرير التشخيص جاهز', 'المتصفح لا يدعم النسخ التلقائي.');
      }
    } catch {
      notifyInfo('تعذر النسخ التلقائي', 'يرجى إعادة المحاولة.');
    }
  };

  const bannerStyles =
    report?.overall === 'healthy'
      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 text-emerald-900 dark:text-emerald-200'
      : report?.overall === 'warning'
        ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 text-amber-900 dark:text-amber-200'
        : 'bg-red-50 dark:bg-red-950/40 border-red-400 text-red-900 dark:text-red-200';

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-[120] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] rounded-3xl bg-white dark:bg-[#0F172A] border-2 border-[#1A365D] dark:border-blue-500/50 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="royal-header-3d px-4 py-3 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/15 border border-blue-200/50 flex items-center justify-center shrink-0">
              <Activity className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-[13.5px] sm:text-base font-extrabold text-white leading-snug">
                مركز فحص ربط السحابة وقاعدة البيانات
              </h2>
              <p className="text-[10.5px] font-semibold text-blue-100 leading-snug">
                فحص لحظي حقيقي للاتصال والصلاحيات والجداول والكاش
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto taibah-scroll p-3.5 space-y-3">
          {/* Quota Exceeded Calm Notice */}
          {quotaExceeded && (
            <div className="rounded-2xl border-[1.5px] border-amber-400 bg-amber-50 dark:bg-amber-950/40 p-2.5 flex items-center gap-2 text-[11px] font-bold text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{QUOTA_EXCEEDED_MESSAGE_AR}</span>
            </div>
          )}

          {/* Session Read Counter (0 reads consumed on modal open!) */}
          <div className="rounded-2xl border border-blue-200/90 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/35 px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-extrabold text-[#1A365D] dark:text-blue-200">
                قراءات الجلسة الحالية
              </div>
              <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">
                الفحص التلقائي موقوف لتوفير الحصة — لن تُحتسب قراءات إلا عند الضغط على «فحص شامل الآن»
              </div>
            </div>
            <span className="shrink-0 px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-blue-300/80 dark:border-blue-700 text-xs font-black text-[#1A365D] dark:text-blue-200 tabular-nums whitespace-nowrap">
              {formatCount(sessionReads)} قراءة
            </span>
          </div>

          {/* Overall Status Banner */}
          <div className={`rounded-2xl border-[1.5px] p-3 flex items-center justify-between gap-2 ${report ? bannerStyles : 'bg-slate-50 dark:bg-slate-800 border-slate-300 dark:border-slate-700'}`}>
            <div className="flex items-center gap-2.5 min-w-0">
              {scanning && !report ? (
                <Loader2 className="w-5 h-5 animate-spin text-[#1D4ED8] shrink-0" />
              ) : report?.overall === 'healthy' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : report?.overall === 'warning' ? (
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
              ) : (
                <CloudAlert className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-black">
                  {scanning && !report
                    ? 'جاري فحص الاتصال وجداول السحابة الآن...'
                    : report?.summaryAr || 'اضغط «فحص شامل الآن» لاختبار الجداول (11 قراءة كحد أقصى)'}
                </div>
                {report && (
                  <div className="text-[10.5px] font-bold opacity-85 mt-0.5 tabular-nums">
                    آخر فحص: {formatDateTimeAr(new Date(report.checkedAtMs))}
                  </div>
                )}
              </div>
            </div>
            {report && (
              <span className="px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-900/70 text-[10.5px] font-black tabular-nums shrink-0">
                {report.pingMs} ms
              </span>
            )}
          </div>

          {/* 1. Server Ping & Transport */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 p-3 space-y-2">
            <h3 className="text-xs font-extrabold text-[#1A365D] dark:text-blue-200 flex items-center gap-1.5">
              <Wifi className="w-3.5 h-3.5 text-[#1D4ED8]" />
              1) فحص الاتصال والربط بالسيرفر
            </h3>
            <div className="grid grid-cols-2 gap-2 text-[11px] font-bold">
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">المشروع المرتبط</div>
                <div className="font-black text-slate-900 dark:text-white truncate mt-0.5" dir="ltr">
                  {report?.projectId || '—'}
                </div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">الإنترنت / السيرفر</div>
                <div
                  className={`font-black mt-0.5 ${
                    report?.online && report.serverReachable
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : report
                        ? 'text-red-700 dark:text-red-400'
                        : ''
                  }`}
                >
                  {report
                    ? report.online
                      ? report.serverReachable
                        ? 'متصل ويستجيب ✓'
                        : 'السيرفر لا يستجيب'
                      : 'منقطع'
                    : firestoreConnected
                      ? 'متصل (فحص...)'
                      : 'جاري الفحص...'}
                </div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">زمن الاستجابة</div>
                <div
                  className={`font-black tabular-nums mt-0.5 ${
                    report?.serverReachable ? 'text-emerald-700 dark:text-emerald-400' : ''
                  }`}
                >
                  {report ? (report.pingMs > 0 ? `${report.pingMs} ms` : report.serverReachable ? 'مباشر' : '—') : '—'}
                </div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">نوع القناة</div>
                <div className="font-black text-[10px] leading-snug break-words mt-0.5" dir="ltr">
                  {report?.transportChannel || ACTIVE_FIRESTORE_TRANSPORT}
                </div>
              </div>
            </div>
          </div>

          {/* 2. Auth & Identity Parity */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 p-3 space-y-2">
            <h3 className="text-xs font-extrabold text-[#1A365D] dark:text-blue-200 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              2) فحص الهوية والمصادقة
            </h3>
            <div className="grid grid-cols-2 gap-2 text-[11px] font-bold">
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">حالة المصادقة / الرتبة</div>
                <div className="font-black mt-0.5">
                  {report?.authState === 'authenticated' ? 'موثّق' : 'غير موثّق'} • {getRoleArabicLabel(profile?.role || 'client')}
                </div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">رقم الهاتف المطبّع</div>
                <div className="font-black tabular-nums mt-0.5" dir="ltr">
                  {report?.ownerPhoneNormalized || profile?.phone || '—'}
                </div>
              </div>
              <div className="col-span-2 rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-slate-500 dark:text-slate-400 text-[10px]">معرّف المطابقة النشط (uid / ownerId)</div>
                <div className="font-mono text-[11px] font-bold text-slate-900 dark:text-blue-200 truncate mt-0.5" dir="ltr">
                  {report?.uid || profile?.uid || '—'}
                </div>
              </div>
            </div>
          </div>

          {/* 3. Live Collections Health Check */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 p-3 space-y-2">
            <h3 className="text-xs font-extrabold text-[#1A365D] dark:text-blue-200">
              3) فحص مباشر لجداول قاعدة البيانات
            </h3>
            <div className="space-y-1.5">
              {(report?.collections || []).map((col) => (
                <div
                  key={col.key}
                  className={`rounded-xl border px-2.5 py-2 flex items-start sm:items-center justify-between gap-3 text-[11px] font-bold ${
                    col.ok
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300/80 dark:border-emerald-700/60'
                      : 'bg-red-50/80 dark:bg-red-950/35 border-red-300 dark:border-red-800'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug">
                      <span className="font-black text-slate-900 dark:text-white">{col.labelAr}</span>
                      <span className="text-[9.5px] font-mono opacity-65 break-all" dir="ltr">
                        ({col.collectionName})
                      </span>
                    </div>
                    {!col.ok && col.errorAr && (
                      <div className="text-[10.5px] text-red-700 dark:text-red-300 font-bold mt-1 flex flex-wrap items-center gap-1">
                        {col.errorCode && (
                          <span
                            dir="ltr"
                            className="px-1.5 py-0.5 rounded bg-red-200/70 dark:bg-red-900/60 font-mono text-[9.5px] font-black shrink-0"
                          >
                            {col.errorCode}
                          </span>
                        )}
                        <span>{col.errorAr}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 self-center">
                    <span
                      dir="ltr"
                      className="text-[10px] opacity-80 tabular-nums whitespace-nowrap min-w-[46px] text-left"
                    >
                      {col.latencyMs}ms
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black whitespace-nowrap shrink-0 ${
                        col.ok
                          ? 'bg-emerald-600 text-white'
                          : 'bg-[#DC2626] text-white'
                      }`}
                    >
                      {col.ok ? 'سليم' : 'خلل'}
                    </span>
                  </div>
                </div>
              ))}
              {!report && scanning && (
                <div className="py-6 text-center text-xs font-bold text-slate-500 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  جاري اختبار قراءة الجداول الحية...
                </div>
              )}
            </div>
          </div>

          {/* 4. Cache & Offline Queue */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 p-3 space-y-2">
            <h3 className="text-xs font-extrabold text-[#1A365D] dark:text-blue-200">
              4) حالة الكاش المحلي وطابور الأوفلاين
            </h3>
            <div className="grid grid-cols-3 gap-2 text-center text-[11px] font-bold">
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-base font-black text-[#1A365D] dark:text-blue-200 tabular-nums">
                  {formatCount(report?.cachedCardsCount ?? 0)}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">كروت محلية</div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-base font-black text-amber-600 dark:text-amber-400 tabular-nums">
                  {formatCount(report?.pendingOfflineCount ?? 0)}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">أوفلاين معلّق</div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-800 p-2 border border-slate-200/80 dark:border-slate-700">
                <div className="text-xs font-black text-emerald-700 dark:text-emerald-300 mt-1">
                  {report?.hasPendingWrites ? 'قيد الرفع' : 'مؤكّد'}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">حالة الكتابة</div>
              </div>
            </div>
            {report?.lastSyncedAt && (
              <p className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300 text-center tabular-nums">
                آخر مزامنة ناجحة: {formatDateTimeAr(new Date(report.lastSyncedAt))}
              </p>
            )}
          </div>

          {/* Admin Watchdog Alert Box */}
          {isAdmin && watchdog && watchdog.hasIssues && (
            <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/35 border-[1.5px] border-amber-400 p-3 space-y-2">
              <div className="text-xs font-black text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                مراقب سلامة المخزون والحسابات (تنبيهات الإدارة)
              </div>
              {watchdog.issues.map((issue) => (
                <div key={issue.kind} className="flex items-center justify-between gap-2 text-[11px] font-bold">
                  <span className="text-amber-950 dark:text-amber-100">
                    {issue.label}: ({issue.count})
                  </span>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate(issue.route);
                        onClose();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-[#1A365D] text-white text-[10px] font-extrabold shrink-0"
                    >
                      معالجة فورية
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 5. One-Tap Repair Actions */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleRunScan()}
              className="min-h-[42px] rounded-xl bg-[#1A365D] hover:bg-[#152c4d] disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 px-2.5"
            >
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              <span>فحص شامل الآن</span>
            </button>

            <button
              type="button"
              disabled={flushing}
              onClick={() => void handleActivateAndFlush()}
              className="min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 px-2.5"
            >
              {flushing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wrench className="w-4 h-4" />}
              <span>تنشيط ورفع المعلّق</span>
            </button>

            <button
              type="button"
              disabled={repairing}
              onClick={() => void handleRepairCache()}
              className="min-h-[42px] rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 px-2.5"
            >
              {repairing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              <span>إصلاح الكاش بأمان</span>
            </button>

            <button
              type="button"
              disabled={!report}
              onClick={() => void handleCopyReport()}
              className="min-h-[42px] rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-900 dark:text-white text-xs font-extrabold flex items-center justify-center gap-1.5 px-2.5"
            >
              <Copy className="w-4 h-4" />
              <span>نسخ تقرير التشخيص</span>
            </button>
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() => void exportCloudBackup()}
              className="w-full min-h-[42px] rounded-xl gold-btn-3d text-[#0F172A] text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <DatabaseBackup className="w-4 h-4" />
              <span>تنزيل نسخة احتياطية سريعة الآن (JSON)</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * Embedded Settings section card for Cloud Link Diagnostics & Quick Backup.
 */
export const CloudLinkSettingsCard: React.FC<{ onNavigate?: (route: AppRoute) => void }> = ({
  onNavigate,
}) => {
  const { profile, isOnline, firestoreConnected, isSyncing, pendingOfflineSyncCount, exportCloudBackup } =
    useFirebase();
  const [openModal, setOpenModal] = useState(false);
  const health = getPassiveCloudHealth({
    isOnline,
    firestoreConnected,
    isSyncing,
    pendingOfflineCount: pendingOfflineSyncCount,
  });

  return (
    <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#1A365D] dark:border-blue-500/50 p-3.5 shadow-md space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-8 h-8 rounded-xl flex items-center justify-center text-white shrink-0 ${
              health === 'healthy'
                ? 'bg-emerald-600'
                : health === 'warning'
                  ? 'bg-amber-500'
                  : 'bg-[#DC2626]'
            }`}
          >
            {health === 'healthy' ? <Cloud className="w-4 h-4" /> : <CloudAlert className="w-4 h-4" />}
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-[#0F2147] dark:text-blue-200 truncate">
              ربط السحابة وقاعدة البيانات
            </h2>
            <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 truncate">
              {health === 'healthy'
                ? 'متصل ومربوط بالسيرفر 100%'
                : health === 'warning'
                  ? `مزامنة جارية / عمليات محفوظة (${pendingOfflineSyncCount})`
                  : 'يتطلب فحص الاتصال أو صلاحيات الجداول'}
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setOpenModal(true)}
          className="min-h-[44px] rounded-xl bg-[#1A365D] hover:bg-[#142a4a] text-white text-xs font-extrabold flex items-center justify-center gap-2 px-3 shadow-xs"
        >
          <Activity className="w-4 h-4 shrink-0" />
          <span>فتح مركز فحص الربط وقاعدة البيانات</span>
        </button>

        {profile?.role === 'super_admin' && (
          <button
            type="button"
            onClick={() => void exportCloudBackup()}
            className="min-h-[44px] rounded-xl gold-btn-3d text-[#0F172A] text-xs font-extrabold flex items-center justify-center gap-2 px-3"
          >
            <DatabaseBackup className="w-4 h-4 shrink-0" />
            <span>نسخة احتياطية سريعة (JSON)</span>
          </button>
        )}
      </div>

      <CloudLinkDiagnosticsModal
        open={openModal}
        onClose={() => setOpenModal(false)}
        onNavigate={onNavigate}
      />
    </div>
  );
};
