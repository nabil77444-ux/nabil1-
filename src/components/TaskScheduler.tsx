import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  DatabaseBackup,
  FileBarChart2,
  History,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import {
  auth,
  db,
  generateSafeDocId,
  handleFirestoreError,
  normalizeDigits,
  OperationType,
} from '../lib/firebase';
import { runSafeStorageCleanup } from '../services/storageCleanupService';
import {
  formatCount,
  formatDateTimeAr,
  formatYER,
  SUPER_ADMIN_CONFIG,
  type CustomerAccount,
  type PackageDoc,
  type SaleDoc,
  type ScheduledTaskDoc,
  type ScheduledTaskRecurrence,
  type ScheduledTaskType,
} from '../types/taibah';

// Shared module-level mutex prevents duplicate execution if both
// ScheduledTasksAutoRunner (background) and TaskScheduler (UI) are mounted.
const inFlightTaskIds = new Set<string>();

interface TaskTypeMeta {
  type: ScheduledTaskType;
  label: string;
  shortLabel: string;
  description: string;
  defaultTitle: string;
  isDestructive: boolean;
  badgeClass: string;
  iconBg: string;
  icon: React.FC<{ className?: string }>;
}

const TASK_TYPE_META: Record<ScheduledTaskType, TaskTypeMeta> = {
  monthly_report: {
    type: 'monthly_report',
    label: 'إرسال التقارير الشهرية',
    shortLabel: 'تقرير شهري',
    description: 'حساب ملخص المبيعات والديون والمخزون وتوثيقه تلقائياً مع جاهزية الإرسال عبر واتساب.',
    defaultTitle: 'إعداد وإرسال التقرير المالي الشهري',
    isDestructive: false,
    badgeClass:
      'bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/60 dark:text-blue-200 dark:border-blue-700',
    iconBg: 'bg-gradient-to-br from-[#1D4ED8] to-[#0F2147] text-white',
    icon: FileBarChart2,
  },
  data_reset_sales: {
    type: 'data_reset_sales',
    label: 'تصفير المبيعات والتقارير',
    shortLabel: 'تصفير المبيعات',
    description: 'نسخة احتياطية auto_backup أولاً، ثم تصفير الفواتير والمبيعات مع إبقاء المخزون والحسابات.',
    defaultTitle: 'تصفير المبيعات والتقارير المجدول',
    isDestructive: true,
    badgeClass:
      'bg-amber-100 text-amber-950 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-700',
    iconBg: 'bg-gradient-to-br from-amber-500 to-orange-700 text-white',
    icon: RefreshCw,
  },
  data_reset_full: {
    type: 'data_reset_full',
    label: 'تصفير بيانات التطبيق بالكامل',
    shortLabel: 'تصفير شامل',
    description: 'نسخة احتياطية auto_backup أولاً، ثم تصفير الكروت والمبيعات والدفتر مع حفظ الوكلاء والعملاء والباقات.',
    defaultTitle: 'تصفير شامل للبيانات (مع حفظ الحسابات)',
    isDestructive: true,
    badgeClass:
      'bg-red-100 text-red-900 border-red-300 dark:bg-red-950/60 dark:text-red-200 dark:border-red-700',
    iconBg: 'bg-gradient-to-br from-[#DC2626] to-rose-800 text-white',
    icon: AlertTriangle,
  },
  cloud_backup: {
    type: 'cloud_backup',
    label: 'نسخ احتياطي سحابي تلقائي',
    shortLabel: 'نسخ احتياطي',
    description: 'حفظ نسخة احتياطية سحابية فورية لحسابات الوكلاء والعملاء والباقات في Firestore.',
    defaultTitle: 'نسخ احتياطي سحابي مجدول',
    isDestructive: false,
    badgeClass:
      'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-700',
    iconBg: 'bg-gradient-to-br from-emerald-600 to-teal-800 text-white',
    icon: DatabaseBackup,
  },
  cleanup_cache: {
    type: 'cleanup_cache',
    label: 'تنظيف الذاكرة المؤقتة',
    shortLabel: 'تنظيف الكاش',
    description: 'تنظيف آمن لملفات التخزين المؤقت دون المساس بالجلسة أو الكروت المحفوظة أو طابور المزامنة.',
    defaultTitle: 'تنظيف دوري للذاكرة المؤقتة',
    isDestructive: false,
    badgeClass:
      'bg-indigo-100 text-indigo-900 border-indigo-300 dark:bg-indigo-950/60 dark:text-indigo-200 dark:border-indigo-700',
    iconBg: 'bg-gradient-to-br from-indigo-600 to-violet-800 text-white',
    icon: Sparkles,
  },
};

const RECURRENCE_LABELS: Record<ScheduledTaskRecurrence, string> = {
  once: 'مرة واحدة',
  daily: 'يومياً',
  weekly: 'أسبوعياً',
  monthly: 'شهرياً',
};

function computeNextScheduledMs(
  currentMs: number,
  recurrence: ScheduledTaskRecurrence,
  nowMs: number
): number {
  const base = new Date(Math.max(currentMs, nowMs));
  const next = new Date(currentMs);
  if (recurrence === 'once') return currentMs;

  let guard = 0;
  while (next.getTime() <= nowMs && guard < 120) {
    guard++;
    if (recurrence === 'daily') {
      next.setDate(next.getDate() + 1);
    } else if (recurrence === 'weekly') {
      next.setDate(next.getDate() + 7);
    } else if (recurrence === 'monthly') {
      next.setMonth(next.getMonth() + 1);
    }
  }
  if (next.getTime() <= nowMs) {
    if (recurrence === 'daily') base.setDate(base.getDate() + 1);
    else if (recurrence === 'weekly') base.setDate(base.getDate() + 7);
    else base.setMonth(base.getMonth() + 1);
    return base.getTime();
  }
  return next.getTime();
}

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

function formatTimeRemainingAr(targetMs: number, nowMs: number): string {
  const diff = targetMs - nowMs;
  if (diff <= 0) return 'مستحقة التنفيذ الآن';
  const totalMinutes = Math.ceil(diff / 60000);
  if (totalMinutes < 60) {
    return `بعد ${totalMinutes} دقيقة`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const remMin = totalMinutes % 60;
  if (totalHours < 24) {
    return remMin > 0 ? `بعد ${totalHours} س و${remMin} د` : `بعد ${totalHours} ساعة`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `بعد ${days} يوم و${remHours} س` : `بعد ${days} يوم`;
}

function buildWhatsAppUrl(phoneRaw: string | undefined, text: string): string {
  const digits = normalizeDigits(phoneRaw || SUPER_ADMIN_CONFIG.phone).replace(/[^\d]/g, '');
  const intl = digits.startsWith('967')
    ? digits
    : digits.startsWith('00967')
      ? digits.slice(2)
      : digits.length >= 7
        ? `967${digits.replace(/^0+/, '')}`
        : `967${SUPER_ADMIN_CONFIG.phone}`;
  return `https://wa.me/${intl}?text=${encodeURIComponent(text)}`;
}

async function generateMonthlyReportPayload(): Promise<{
  shortSummary: string;
  whatsappText: string;
}> {
  const now = new Date();
  const startOfMonthMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const monthLabel = now.toLocaleDateString('ar-YE', { month: 'long', year: 'numeric' });

  const [salesSnap, customersSnap, pkgsSnap, usersSnap] = await Promise.all([
    getDocs(query(collection(db, 'sales'), limit(500))).catch(() => null),
    getDocs(query(collection(db, 'customers'), limit(500))).catch(() => null),
    getDocs(query(collection(db, 'packages'), where('price', '>', 0))).catch(() => null),
    getDocs(collection(db, 'users')).catch(() => null),
  ]);

  let monthlySalesCount = 0;
  let monthlyTotalRevenue = 0;
  let monthlyPaidTotal = 0;
  let monthlyRemainingTotal = 0;
  let monthlyCardsSold = 0;

  for (const d of salesSnap?.docs || []) {
    const s = d.data() as Partial<SaleDoc>;
    if (s.status === 'cancelled') continue;
    const createdMs =
      s.createdAt && typeof s.createdAt.toMillis === 'function' ? s.createdAt.toMillis() : 0;
    if (createdMs === 0 || createdMs >= startOfMonthMs) {
      monthlySalesCount++;
      monthlyTotalRevenue += Number(s.totalAmount ?? 0);
      monthlyPaidTotal += Number(s.paidAmount ?? 0);
      monthlyRemainingTotal += Math.max(0, Number(s.remainingAmount ?? 0));
      monthlyCardsSold += Number(s.totalCards ?? 0);
    }
  }

  let totalCustomerDebts = 0;
  let debtorsCount = 0;
  for (const d of customersSnap?.docs || []) {
    const c = d.data() as Partial<CustomerAccount>;
    const bal = Number(c.balance ?? 0);
    if (bal > 0) {
      totalCustomerDebts += bal;
      debtorsCount++;
    }
  }

  let availableCards = 0;
  for (const d of pkgsSnap?.docs || []) {
    const p = d.data() as Partial<PackageDoc>;
    availableCards += Math.max(0, Number(p.availableCount ?? 0));
  }

  const totalAccounts = usersSnap?.docs.length ?? 0;

  const shortSummary = `تقرير ${monthLabel}: ${monthlySalesCount} عملية بيع (${monthlyCardsSold} كرت) • الإجمالي ${Math.round(monthlyTotalRevenue)} ر.ي • المحصّل ${Math.round(monthlyPaidTotal)} ر.ي • الديون ${Math.round(totalCustomerDebts + monthlyRemainingTotal)} ر.ي • المتاح ${availableCards} كرت.`.slice(
    0,
    395
  );

  const whatsappText = [
    `📊 *التقرير الشهري التلقائي — شبكة طيبة نت*`,
    `🗓️ الفترة: ${monthLabel}`,
    `⏱️ وقت الإصدار: ${formatDateTimeAr(now)}`,
    `────────────────────`,
    `• عدد عمليات البيع: ${monthlySalesCount}`,
    `• إجمالي الكروت المباعة: ${monthlyCardsSold} كرت`,
    `• إجمالي المبيعات: ${formatYER(monthlyTotalRevenue)}`,
    `• المبالغ المحصّلة: ${formatYER(monthlyPaidTotal)}`,
    `• المتبقي على الفواتير: ${formatYER(monthlyRemainingTotal)}`,
    `• إجمالي ديون الدفتر (${debtorsCount} عميل): ${formatYER(totalCustomerDebts)}`,
    `• إجمالي الكروت المتوفرة بالمخزون: ${availableCards} كرت`,
    `• إجمالي الحسابات النشطة: ${totalAccounts}`,
    `────────────────────`,
    `👑 ${SUPER_ADMIN_CONFIG.developerCredit}`,
  ].join('\n');

  return { shortSummary, whatsappText };
}

async function createScheduledCloudBackupSnapshot(adminUid: string): Promise<string> {
  const [usersSnap, clientsSnap, salesSnap, customersSnap, pkgSnap] = await Promise.all([
    getDocs(collection(db, 'users')),
    getDocs(collection(db, 'clients')).catch(() => null),
    getDocs(query(collection(db, 'sales'), limit(500))).catch(() => null),
    getDocs(query(collection(db, 'customers'), limit(500))).catch(() => null),
    getDocs(query(collection(db, 'packages'), where('price', '>', 0))).catch(() => null),
  ]);

  const packagesSummary = (pkgSnap?.docs || []).slice(0, 20).map((d) => {
    const pd = d.data() as Partial<PackageDoc>;
    return {
      id: d.id,
      code: String(pd.code || d.id),
      price: Number(pd.price || 0),
      availableCount: Number(pd.availableCount || 0),
      soldCount: Number(pd.soldCount || 0),
    };
  });

  const backupId = generateSafeDocId('sched_backup');
  await setDoc(doc(db, 'backups', backupId), {
    backupType: 'auto_backup',
    createdBy: adminUid,
    createdAt: serverTimestamp(),
    scope: 'scheduled_backup',
    usersCount: usersSnap.docs.length,
    clientsCount: clientsSnap?.docs.length ?? 0,
    salesCount: salesSnap?.docs.length ?? 0,
    customersCount: customersSnap?.docs.length ?? 0,
    packages: packagesSummary,
  });

  return `تم حفظ نسخة احتياطية سحابية (${backupId}): ${usersSnap.docs.length} حساب، ${salesSnap?.docs.length ?? 0} عملية بيع، ${customersSnap?.docs.length ?? 0} عميل.`.slice(
    0,
    395
  );
}

interface ExecuteTaskParams {
  task: ScheduledTaskDoc;
  adminUid: string;
  adminName: string;
  resetAppData: (
    scope: 'sales_only' | 'full_reset',
    adminPassword: string,
    onProgress?: (stage: string) => void,
    options?: { scheduledExecution?: boolean }
  ) => Promise<{ ok: boolean; error?: string; deletedCount: number }>;
  onProgress?: (stage: string) => void;
}

async function runScheduledTaskCore({
  task,
  adminUid,
  adminName,
  resetAppData,
  onProgress,
}: ExecuteTaskParams): Promise<{ ok: boolean; summary: string; whatsappText?: string }> {
  if (inFlightTaskIds.has(task.id)) {
    return { ok: false, summary: 'المهمة قيد التنفيذ حالياً بالفعل.' };
  }
  if (!navigator.onLine) {
    return { ok: false, summary: 'يتطلب تنفيذ المهمة اتصالاً نشطاً بالإنترنت.' };
  }

  inFlightTaskIds.add(task.id);
  const nowMs = Date.now();
  let ok = false;
  let summary = '';
  let whatsappText: string | undefined;

  try {
    if (task.taskType === 'data_reset_sales' || task.taskType === 'data_reset_full') {
      const scope = task.taskType === 'data_reset_full' ? 'full_reset' : 'sales_only';
      onProgress?.('جاري أخذ النسخة الاحتياطية التلقائية وتنفيذ التصفير المجدول...');
      const res = await resetAppData(scope, '', onProgress, { scheduledExecution: true });
      ok = res.ok;
      summary = res.ok
        ? `تم تنفيذ ${scope === 'full_reset' ? 'التصفير الشامل' : 'تصفير المبيعات'} بنجاح بعد أخذ نسخة احتياطية تلقائية (حُذف ${res.deletedCount} سجل).`
        : res.error || 'فشل تنفيذ عملية التصفير المجدولة.';
    } else if (task.taskType === 'monthly_report') {
      onProgress?.('جاري تجميع وإصدار التقرير الشهري من Firestore...');
      const report = await generateMonthlyReportPayload();
      ok = true;
      summary = report.shortSummary;
      whatsappText = report.whatsappText;
    } else if (task.taskType === 'cloud_backup') {
      onProgress?.('جاري حفظ النسخة الاحتياطية السحابية في Firestore...');
      summary = await createScheduledCloudBackupSnapshot(adminUid);
      ok = true;
    } else if (task.taskType === 'cleanup_cache') {
      onProgress?.('جاري تنظيف الذاكرة المؤقتة غير الحساسة...');
      const cleaned = await runSafeStorageCleanup(true);
      ok = true;
      const freedKb = Math.max(0, Math.round((cleaned.freedBytesApprox || 0) / 1024));
      summary = `تم تنظيف الذاكرة المؤقتة بأمان (حُذف ${cleaned.removedLocalKeys + cleaned.removedSessionKeys} مفتاح مؤقت و${cleaned.clearedBrowserCaches} كاش • ~${freedKb} كيلوبايت).`.slice(
        0,
        395
      );
    }

    const cleanSummary = summary.slice(0, 395);
    const isRecurring = task.recurrence !== 'once';
    const nextMs = isRecurring
      ? computeNextScheduledMs(task.scheduledForMs, task.recurrence, nowMs)
      : task.scheduledForMs;
    const nextStatus = ok ? (isRecurring ? 'scheduled' : 'completed') : 'failed';

    await updateDoc(doc(db, 'scheduledTasks', task.id), {
      status: nextStatus,
      scheduledForMs: nextMs,
      lastRunAtMs: nowMs,
      lastRunSummary: cleanSummary,
      runCount: Math.min(100000, (task.runCount || 0) + (ok ? 1 : 0)),
      updatedAt: serverTimestamp(),
    });

    // Write immutable Audit Log + Super Admin Notification
    const logId = generateSafeDocId('audit');
    const notifId = generateSafeDocId('notif');
    await Promise.allSettled([
      setDoc(doc(db, 'auditLogs', logId), {
        actorId: adminUid,
        actorName: (adminName || SUPER_ADMIN_CONFIG.name).slice(0, 100),
        action: `مهمة مجدولة: ${TASK_TYPE_META[task.taskType].shortLabel}`.slice(0, 100),
        details: `${task.title} — ${cleanSummary}`.slice(0, 495),
        createdAt: serverTimestamp(),
      }),
      setDoc(doc(db, 'notifications', notifId), {
        recipientId: adminUid,
        senderId: adminUid,
        title: (ok ? `اكتملت المهمة المجدولة: ${task.title}` : `تعذرت المهمة المجدولة: ${task.title}`).slice(
          0,
          145
        ),
        body: cleanSummary.slice(0, 495),
        category: 'system',
        targetRoute: 'task_scheduler',
        isRead: false,
        createdAt: serverTimestamp(),
      }),
    ]);

    return { ok, summary: cleanSummary, whatsappText };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `scheduledTasks/${task.id}`);
    const errMsg = (err instanceof Error ? err.message : 'حدث خطأ أثناء تنفيذ المهمة').slice(0, 395);
    await updateDoc(doc(db, 'scheduledTasks', task.id), {
      status: 'failed',
      lastRunAtMs: nowMs,
      lastRunSummary: errMsg,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
    return { ok: false, summary: errMsg };
  } finally {
    inFlightTaskIds.delete(task.id);
  }
}

/**
 * Lightweight invisible background runner mounted in App.tsx exclusively for
 * authenticated Super Admin sessions. Automatically executes due scheduled tasks
 * stored in Firestore (`scheduledTasks`) on time without manual intervention.
 */
export const ScheduledTasksAutoRunner: React.FC = () => {
  const { profile, isOnline, resetAppData } = useFirebase();
  const { notifySuccess, notifyError } = useFeedback();
  const scheduledTasksRef = useRef<ScheduledTaskDoc[]>([]);

  const isSuperAdmin = profile?.role === 'super_admin';

  useEffect(() => {
    if (!isSuperAdmin || !profile?.uid) {
      scheduledTasksRef.current = [];
      return;
    }

    const q = query(
      collection(db, 'scheduledTasks'),
      where('status', '==', 'scheduled'),
      limit(50)
    );

    const checkAndRunDueTasks = async (tasks: ScheduledTaskDoc[]) => {
      if (!navigator.onLine || !auth.currentUser) return;
      const nowMs = Date.now();
      const due = tasks.filter(
        (t) => t.status === 'scheduled' && t.scheduledForMs <= nowMs && !inFlightTaskIds.has(t.id)
      );
      for (const task of due) {
        const res = await runScheduledTaskCore({
          task,
          adminUid: auth.currentUser.uid,
          adminName: profile.name || SUPER_ADMIN_CONFIG.name,
          resetAppData,
        });
        if (res.ok) {
          notifySuccess(`تم تنفيذ المهمة المجدولة تلقائياً: ${task.title}`);
        } else {
          notifyError('تعذر تنفيذ مهمة مجدولة', res.summary);
        }
      }
    };

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: ScheduledTaskDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ScheduledTaskDoc, 'id'>),
        }));
        scheduledTasksRef.current = list;
        void checkAndRunDueTasks(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'scheduledTasks');
      }
    );

    const intervalId = window.setInterval(() => {
      if (scheduledTasksRef.current.length > 0) {
        void checkAndRunDueTasks(scheduledTasksRef.current);
      }
    }, 20000);

    return () => {
      unsub();
      window.clearInterval(intervalId);
    };
  }, [isSuperAdmin, isOnline, notifyError, notifySuccess, profile?.name, profile?.uid, resetAppData]);

  return null;
};

interface TaskSchedulerProps {
  hideNumbers?: boolean;
}

export const TaskScheduler: React.FC<TaskSchedulerProps> = ({ hideNumbers = false }) => {
  const { profile, isOnline, resetAppData } = useFirebase();
  const { notifySuccess, notifyError, notifyInfo } = useFeedback();

  const isSuperAdmin = profile?.role === 'super_admin';

  const [tasks, setTasks] = useState<ScheduledTaskDoc[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [activeTab, setActiveTab] = useState<'upcoming' | 'history'>('upcoming');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // New Task Form State
  const [showCreateForm, setShowCreateForm] = useState(true);
  const [taskType, setTaskType] = useState<ScheduledTaskType>('monthly_report');
  const [title, setTitle] = useState<string>(TASK_TYPE_META.monthly_report.defaultTitle);
  const [scheduledDatetime, setScheduledDatetime] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return toDatetimeLocalValue(d.getTime());
  });
  const [recurrence, setRecurrence] = useState<ScheduledTaskRecurrence>('monthly');
  const [targetPhone, setTargetPhone] = useState<string>(SUPER_ADMIN_CONFIG.phone);
  const [notes, setNotes] = useState<string>('');
  const [confirmDestructiveSchedule, setConfirmDestructiveSchedule] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Interactive Action States
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [runProgressText, setRunProgressText] = useState<string>('');
  const [confirmRunTask, setConfirmRunTask] = useState<ScheduledTaskDoc | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [latestReportShare, setLatestReportShare] = useState<{
    title: string;
    phone?: string;
    text: string;
  } | null>(null);

  // Live countdown ticker every 30s
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Real-time Firestore listener for Super Admin's scheduledTasks
  useEffect(() => {
    if (!isSuperAdmin) {
      setLoadingTasks(false);
      return;
    }

    const q = query(
      collection(db, 'scheduledTasks'),
      orderBy('scheduledForMs', 'asc'),
      limit(100)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: ScheduledTaskDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ScheduledTaskDoc, 'id'>),
        }));
        setTasks(list);
        setLoadingTasks(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'scheduledTasks');
        setLoadingTasks(false);
      }
    );

    return () => unsub();
  }, [isSuperAdmin]);

  const upcomingTasks = useMemo(
    () =>
      tasks
        .filter((t) => t.status === 'scheduled' || t.status === 'paused')
        .sort((a, b) => a.scheduledForMs - b.scheduledForMs),
    [tasks]
  );

  const historyTasks = useMemo(
    () =>
      tasks
        .filter((t) => t.status === 'completed' || t.status === 'failed')
        .sort((a, b) => (b.lastRunAtMs || b.scheduledForMs) - (a.lastRunAtMs || a.scheduledForMs)),
    [tasks]
  );

  const activeUpcomingCount = useMemo(
    () => tasks.filter((t) => t.status === 'scheduled').length,
    [tasks]
  );
  const pausedCount = useMemo(
    () => tasks.filter((t) => t.status === 'paused').length,
    [tasks]
  );
  const totalRunsCount = useMemo(
    () => tasks.reduce((sum, t) => sum + Math.max(0, Number(t.runCount || 0)), 0),
    [tasks]
  );
  const nearestTask = useMemo(
    () => upcomingTasks.find((t) => t.status === 'scheduled') || null,
    [upcomingTasks]
  );

  const handleSelectTaskType = (nextType: ScheduledTaskType) => {
    setTaskType(nextType);
    setTitle(TASK_TYPE_META[nextType].defaultTitle);
    setConfirmDestructiveSchedule(false);
    if (nextType === 'monthly_report') {
      setRecurrence('monthly');
    } else if (nextType === 'cloud_backup' || nextType === 'cleanup_cache') {
      setRecurrence('weekly');
    } else {
      setRecurrence('once');
    }
  };

  const applyQuickTimePreset = (preset: '1h' | 'tomorrow' | 'month_start' | 'month_end') => {
    const d = new Date();
    if (preset === '1h') {
      d.setHours(d.getHours() + 1);
      d.setSeconds(0, 0);
    } else if (preset === 'tomorrow') {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 5, 0, 0);
    } else if (preset === 'month_start') {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(8, 0, 0, 0);
    } else {
      // Last day of current month at 23:55
      d.setMonth(d.getMonth() + 1, 0);
      d.setHours(23, 55, 0, 0);
    }
    setScheduledDatetime(toDatetimeLocalValue(d.getTime()));
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !auth.currentUser || !profile) {
      notifyError('صلاحية مرفوضة', 'جدولة المهام مخصصة للمدير العام فقط.');
      return;
    }

    const cleanTitle = title.trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 120) {
      notifyError('عنوان غير صالح', 'يرجى إدخال عنوان للمهمة بين حرفين و120 حرفاً.');
      return;
    }

    const parsedMs = new Date(scheduledDatetime).getTime();
    if (!Number.isFinite(parsedMs) || parsedMs < 1700000000000 || parsedMs > 4102444800000) {
      notifyError('توقيت غير صالح', 'يرجى اختيار تاريخ ووقت صحيحين لتنفيذ المهمة.');
      return;
    }

    if (parsedMs < Date.now() - 60000) {
      notifyError('توقيت في الماضي', 'يرجى اختيار وقت مستقبلي لتنفيذ المهمة المجدولة.');
      return;
    }

    const meta = TASK_TYPE_META[taskType];
    if (meta.isDestructive && !confirmDestructiveSchedule) {
      notifyError('تأكيد مطلوب', 'يرجى تفعيل مربع التأكيد لجدولة عملية التصفير التلقائي.');
      return;
    }

    setSubmitting(true);
    try {
      const taskId = generateSafeDocId('task');
      const cleanPhone = normalizeDigits(targetPhone).replace(/[^\d+]/g, '').slice(0, 25);
      const cleanNotes = notes.trim().slice(0, 400);

      const payload: Record<string, unknown> = {
        title: cleanTitle,
        taskType,
        recurrence,
        scheduledForMs: parsedMs,
        status: 'scheduled',
        autoBackupBeforeReset: true,
        runCount: 0,
        createdBy: auth.currentUser.uid,
        createdByName: (profile.name || SUPER_ADMIN_CONFIG.name).slice(0, 100),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (cleanPhone && taskType === 'monthly_report') {
        payload.targetPhone = cleanPhone;
      }
      if (cleanNotes) {
        payload.notes = cleanNotes;
      }

      await setDoc(doc(db, 'scheduledTasks', taskId), payload);

      // Immutable Audit Log
      const logId = generateSafeDocId('audit');
      await setDoc(doc(db, 'auditLogs', logId), {
        actorId: auth.currentUser.uid,
        actorName: (profile.name || SUPER_ADMIN_CONFIG.name).slice(0, 100),
        action: 'جدولة مهمة تلقائية جديدة',
        details: `${cleanTitle} (${meta.shortLabel} • ${RECURRENCE_LABELS[recurrence]} • الموعد: ${formatDateTimeAr(parsedMs)})`.slice(
          0,
          495
        ),
        createdAt: serverTimestamp(),
      }).catch(() => {});

      notifySuccess(`تمت جدولة المهمة بنجاح: ${cleanTitle}`);
      setNotes('');
      setConfirmDestructiveSchedule(false);
      setActiveTab('upcoming');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'scheduledTasks');
      notifyError('تعذر حفظ المهمة المجدولة', 'تأكد من اتصالك بالإنترنت وصلاحية المدير العام.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTogglePause = async (task: ScheduledTaskDoc) => {
    if (!isSuperAdmin) return;
    const nextStatus = task.status === 'paused' ? 'scheduled' : 'paused';
    try {
      await updateDoc(doc(db, 'scheduledTasks', task.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      notifyInfo(
        nextStatus === 'paused' ? 'تم إيقاف المهمة مؤقتاً' : 'تمت إعادة تفعيل المهمة',
        task.title
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `scheduledTasks/${task.id}`);
      notifyError('تعذر تحديث حالة المهمة');
    }
  };

  const handleExecuteNow = useCallback(
    async (task: ScheduledTaskDoc) => {
      if (!isSuperAdmin || !auth.currentUser || !profile) return;
      setConfirmRunTask(null);
      setRunningTaskId(task.id);
      setRunProgressText('جاري بدء التنفيذ...');
      try {
        const res = await runScheduledTaskCore({
          task,
          adminUid: auth.currentUser.uid,
          adminName: profile.name || SUPER_ADMIN_CONFIG.name,
          resetAppData,
          onProgress: (stage) => setRunProgressText(stage),
        });
        if (res.ok) {
          notifySuccess(`تم تنفيذ المهمة بنجاح: ${task.title}`);
          if (res.whatsappText) {
            setLatestReportShare({
              title: task.title,
              phone: task.targetPhone || SUPER_ADMIN_CONFIG.phone,
              text: res.whatsappText,
            });
          }
        } else {
          notifyError('فشل تنفيذ المهمة', res.summary);
        }
      } finally {
        setRunningTaskId(null);
        setRunProgressText('');
      }
    },
    [isSuperAdmin, notifyError, notifySuccess, profile, resetAppData]
  );

  const handleDeleteTask = async (taskId: string) => {
    if (!isSuperAdmin) return;
    try {
      await deleteDoc(doc(db, 'scheduledTasks', taskId));
      setConfirmDeleteId(null);
      notifySuccess('تم حذف المهمة المجدولة.');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `scheduledTasks/${taskId}`);
      notifyError('تعذر حذف المهمة المجدولة');
    }
  };

  const handleRescheduleFromHistory = (task: ScheduledTaskDoc) => {
    setTaskType(task.taskType);
    setTitle(task.title);
    setRecurrence(task.recurrence);
    setTargetPhone(task.targetPhone || SUPER_ADMIN_CONFIG.phone);
    setNotes(task.notes || '');
    const nextDate = new Date();
    nextDate.setDate(nextDate.getDate() + 1);
    nextDate.setHours(9, 0, 0, 0);
    setScheduledDatetime(toDatetimeLocalValue(nextDate.getTime()));
    setShowCreateForm(true);
    notifyInfo('جاهز لإعادة الجدولة', 'راجع التوقيت ثم اضغط «حفظ وجدولة المهمة».');
  };

  if (!isSuperAdmin) {
    return (
      <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-red-400/70 p-6 text-center shadow-sm">
        <ShieldCheck className="w-10 h-10 mx-auto text-red-600 mb-2" />
        <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
          شاشة مخصصة للمدير العام فقط
        </h2>
        <p className="text-xs font-bold text-slate-600 dark:text-slate-300 mt-1">
          لا تملك صلاحية الوصول إلى جدولة المهام التلقائية للنظام.
        </p>
      </div>
    );
  }

  const selectedMeta = TASK_TYPE_META[taskType];

  return (
    <div className="space-y-3.5">
      {/* Top KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/60 dark:border-blue-500/45 p-3 shadow-xs">
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">المهام القادمة</div>
          <div className="text-xl font-black text-[#1D4ED8] dark:text-blue-300 tabular-nums mt-0.5">
            {formatCount(activeUpcomingCount, hideNumbers)}
          </div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-amber-400/80 dark:border-amber-600/50 p-3 shadow-xs">
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">الموقوفة مؤقتاً</div>
          <div className="text-xl font-black text-amber-700 dark:text-amber-300 tabular-nums mt-0.5">
            {formatCount(pausedCount, hideNumbers)}
          </div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-emerald-500/70 dark:border-emerald-600/50 p-3 shadow-xs">
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">إجمالي التنفيذات</div>
          <div className="text-xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums mt-0.5">
            {formatCount(totalRunsCount, hideNumbers)}
          </div>
        </div>
        <div className="rounded-2xl bg-gradient-to-l from-[#0F2147] to-[#1D4ED8] border-[1.5px] border-[#2563EB] p-3 text-white shadow-xs">
          <div className="text-[10.5px] font-bold text-blue-200 flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>أقرب مهمة قادمة</span>
          </div>
          <div className="text-xs font-black truncate mt-1">
            {nearestTask ? nearestTask.title : 'لا توجد مهام نشطة'}
          </div>
          <div className="text-[10.5px] font-bold text-blue-100 mt-0.5 tabular-nums">
            {nearestTask ? formatTimeRemainingAr(nearestTask.scheduledForMs, nowMs) : '—'}
          </div>
        </div>
      </div>

      {/* Generated Monthly Report Ready-to-Share Banner */}
      {latestReportShare && (
        <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border-2 border-emerald-500 p-3.5 shadow-sm space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
              <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <h3 className="text-xs font-black">التقرير الشهري جاهز للإرسال: {latestReportShare.title}</h3>
            </div>
            <button
              type="button"
              onClick={() => setLatestReportShare(null)}
              className="w-7 h-7 rounded-lg bg-emerald-100 dark:bg-emerald-900/60 flex items-center justify-center text-emerald-800 dark:text-emerald-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-[11.5px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 rounded-xl border border-emerald-300 dark:border-emerald-800 p-2.5 leading-relaxed">
            {latestReportShare.text}
          </pre>
          <div className="grid grid-cols-2 gap-2">
            <a
              href={buildWhatsAppUrl(latestReportShare.phone, latestReportShare.text)}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-xs"
            >
              <Send className="w-4 h-4" />
              <span>إرسال عبر واتساب</span>
            </a>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(latestReportShare.text);
                  notifySuccess('تم نسخ نص التقرير الشهري.');
                } catch {
                  notifyError('تعذر النسخ التلقائي');
                }
              }}
              className="min-h-[40px] rounded-xl bg-white dark:bg-slate-800 border-[1.5px] border-emerald-600 text-emerald-800 dark:text-emerald-200 text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <Copy className="w-4 h-4" />
              <span>نسخ التقرير</span>
            </button>
          </div>
        </div>
      )}

      {/* Running Progress Banner */}
      {runningTaskId && (
        <div className="rounded-2xl bg-blue-50 dark:bg-blue-950/50 border-2 border-[#2563EB] p-3 flex items-center gap-2.5 text-xs font-extrabold text-[#0F2147] dark:text-blue-200">
          <Loader2 className="w-4 h-4 animate-spin shrink-0 text-[#2563EB]" />
          <span>{runProgressText || 'جاري تنفيذ المهمة المجدولة...'}</span>
        </div>
      )}

      {/* Create New Scheduled Task Card */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/65 dark:border-blue-500/45 shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="w-full px-4 py-3 bg-gradient-to-l from-[#0F2147] to-[#1D4ED8] text-white flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2 text-sm font-black">
            <Plus className="w-4 h-4 shrink-0" />
            <span>جدولة عملية تلقائية جديدة</span>
          </span>
          <span className="text-[11px] font-bold text-blue-100">
            {showCreateForm ? 'إخفاء النموذج' : 'فتح النموذج'}
          </span>
        </button>

        {showCreateForm && (
          <form onSubmit={handleCreateTask} className="p-3.5 sm:p-4 space-y-3.5">
            {/* Operation Type Grid */}
            <div>
              <label className="block text-xs font-extrabold text-[#0F2147] dark:text-blue-200 mb-2">
                1. اختر نوع العملية المطلوب جدولتها
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(Object.values(TASK_TYPE_META) as TaskTypeMeta[]).map((item) => {
                  const Icon = item.icon;
                  const active = taskType === item.type;
                  return (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => handleSelectTaskType(item.type)}
                      className={`text-right rounded-xl p-2.5 border-[1.5px] transition-all flex items-start gap-2.5 ${
                        active
                          ? 'bg-blue-50/90 dark:bg-blue-950/50 border-[#2563EB] shadow-sm'
                          : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                      }`}
                    >
                      <span
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-xs ${item.iconBg}`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-black text-slate-900 dark:text-white">
                          {item.label}
                        </span>
                        <span className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                          {item.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Title + Recurrence */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-extrabold text-slate-800 dark:text-slate-200 mb-1">
                  2. اسم / عنوان المهمة
                </label>
                <input
                  type="text"
                  inputMode="text"
                  required
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="مثال: إرسال التقرير المالي الشهري..."
                  className="w-full min-h-[42px] rounded-xl border-[1.5px] border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-extrabold text-slate-800 dark:text-slate-200 mb-1">
                  3. التكرار التلقائي
                </label>
                <select
                  value={recurrence}
                  onChange={(e) => setRecurrence(e.target.value as ScheduledTaskRecurrence)}
                  className="w-full min-h-[42px] rounded-xl border-[1.5px] border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-extrabold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
                >
                  <option value="once">مرة واحدة</option>
                  <option value="daily">يومياً</option>
                  <option value="weekly">أسبوعياً</option>
                  <option value="monthly">شهرياً</option>
                </select>
              </div>
            </div>

            {/* Schedule Date & Time + Quick Presets */}
            <div>
              <label className="block text-xs font-extrabold text-slate-800 dark:text-slate-200 mb-1">
                4. موعد التنفيذ التلقائي (التاريخ والوقت)
              </label>
              <input
                type="datetime-local"
                required
                dir="ltr"
                value={scheduledDatetime}
                onChange={(e) => setScheduledDatetime(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border-[1.5px] border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-extrabold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none tabular-nums"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                <button
                  type="button"
                  onClick={() => applyQuickTimePreset('1h')}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 hover:border-[#2563EB]"
                >
                  بعد ساعة
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickTimePreset('tomorrow')}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 hover:border-[#2563EB]"
                >
                  غداً 12:05 ص
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickTimePreset('month_end')}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 hover:border-[#2563EB]"
                >
                  نهاية الشهر 11:55 م
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickTimePreset('month_start')}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 hover:border-[#2563EB]"
                >
                  بداية الشهر القادم 08:00 ص
                </button>
              </div>
            </div>

            {/* Recipient Phone for Monthly Report */}
            {taskType === 'monthly_report' && (
              <div>
                <label className="block text-xs font-extrabold text-slate-800 dark:text-slate-200 mb-1">
                  رقم واتساب استلام التقرير الشهري (اختياري)
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  dir="ltr"
                  maxLength={25}
                  value={targetPhone}
                  onChange={(e) => setTargetPhone(normalizeDigits(e.target.value))}
                  placeholder="772466998"
                  className="w-full min-h-[42px] rounded-xl border-[1.5px] border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-extrabold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none tabular-nums"
                />
              </div>
            )}

            {/* Notes */}
            <div>
              <label className="block text-xs font-extrabold text-slate-800 dark:text-slate-200 mb-1">
                ملاحظات إضافية (اختياري)
              </label>
              <input
                type="text"
                inputMode="text"
                maxLength={400}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="ملاحظات داخلية تظهر في سجل المهمة..."
                className="w-full min-h-[40px] rounded-xl border-[1.5px] border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            {/* Safety Guard for Destructive Reset Tasks */}
            {selectedMeta.isDestructive && (
              <label className="flex items-start gap-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmDestructiveSchedule}
                  onChange={(e) => setConfirmDestructiveSchedule(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-[#DC2626] shrink-0"
                />
                <span className="text-[11.5px] font-bold text-red-900 dark:text-red-200 leading-relaxed">
                  أؤكد جدولة عملية التصفير التلقائي في الموعد المحدد، مع العلم أن النظام سيقوم
                  تلقائياً بأخذ نسخة احتياطية سحابية كاملة (<span className="font-mono">auto_backup</span>)
                  قبل حذف أي سجل، والاحتفاظ الكامل بحساب المدير العام والوكلاء والعملاء والباقات.
                </span>
              </label>
            )}

            <button
              type="submit"
              disabled={submitting || !isOnline || (selectedMeta.isDestructive && !confirmDestructiveSchedule)}
              className="w-full min-h-[44px] rounded-xl bg-gradient-to-l from-[#0F2147] to-[#2563EB] hover:from-[#163269] hover:to-[#1D4ED8] disabled:opacity-50 text-white text-xs font-black flex items-center justify-center gap-2 shadow-md transition-all"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>جاري حفظ الجدولة في Firestore...</span>
                </>
              ) : (
                <>
                  <CalendarClock className="w-4 h-4" />
                  <span>حفظ وجدولة المهمة في السحابة</span>
                </>
              )}
            </button>
          </form>
        )}
      </section>

      {/* Tabs: Upcoming Scheduled Tasks vs Execution History */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('upcoming')}
          className={`min-h-[42px] rounded-xl border-[1.5px] text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all ${
            activeTab === 'upcoming'
              ? 'bg-[#0F2147] text-white border-[#2563EB] shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
          }`}
        >
          <CalendarClock className="w-4 h-4" />
          <span>المهام القادمة ({formatCount(upcomingTasks.length, hideNumbers)})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`min-h-[42px] rounded-xl border-[1.5px] text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all ${
            activeTab === 'history'
              ? 'bg-[#0F2147] text-white border-[#2563EB] shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
          }`}
        >
          <History className="w-4 h-4" />
          <span>السجل والمنفّذة ({formatCount(historyTasks.length, hideNumbers)})</span>
        </button>
      </div>

      {/* Scheduled Tasks List */}
      {loadingTasks ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-slate-200 dark:border-slate-800 p-8 flex flex-col items-center justify-center gap-2 text-[#1D4ED8] dark:text-blue-300">
          <Loader2 className="w-6 h-6 animate-spin" />
          <span className="text-xs font-extrabold">جاري تحميل قائمة المهام المجدولة من Firestore...</span>
        </div>
      ) : (activeTab === 'upcoming' ? upcomingTasks : historyTasks).length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/50 dark:border-blue-500/35 p-8 text-center shadow-xs">
          <CalendarClock className="w-10 h-10 mx-auto text-[#1D4ED8] dark:text-blue-300 mb-2" />
          <p className="text-sm font-extrabold text-slate-900 dark:text-white">
            {activeTab === 'upcoming'
              ? 'لا توجد مهام مجدولة قادمة حالياً'
              : 'لا توجد مهام منفّذة في السجل بعد'}
          </p>
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1">
            {activeTab === 'upcoming'
              ? 'استخدم النموذج أعلاه لجدولة تصفير البيانات أو إرسال التقارير الشهرية تلقائياً.'
              : 'ستظهر هنا نتائج وتفاصيل كل مهمة بعد تنفيذها تلقائياً أو يدوياً.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {(activeTab === 'upcoming' ? upcomingTasks : historyTasks).map((task) => {
            const meta = TASK_TYPE_META[task.taskType] || TASK_TYPE_META.monthly_report;
            const Icon = meta.icon;
            const isPaused = task.status === 'paused';
            const isFailed = task.status === 'failed';
            const isCompleted = task.status === 'completed';
            const isRunningThis = runningTaskId === task.id;

            return (
              <article
                key={task.id}
                className={`rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] p-3.5 shadow-xs space-y-2.5 transition-colors ${
                  isPaused
                    ? 'border-amber-400/80 dark:border-amber-600/50'
                    : isFailed
                      ? 'border-red-400/80 dark:border-red-700/60'
                      : isCompleted
                        ? 'border-emerald-400/80 dark:border-emerald-700/50'
                        : 'border-[#163269]/60 dark:border-blue-500/45'
                }`}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-xs ${meta.iconBg}`}
                    >
                      <Icon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-black text-slate-900 dark:text-white leading-snug">
                        {task.title}
                      </h3>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10.5px] font-extrabold ${meta.badgeClass}`}
                        >
                          {meta.shortLabel}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10.5px] font-bold">
                          <Repeat className="w-3 h-3" />
                          <span>{RECURRENCE_LABELS[task.recurrence]}</span>
                        </span>
                        {isPaused && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200 text-[10.5px] font-extrabold">
                            متوقفة مؤقتاً
                          </span>
                        )}
                        {isCompleted && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200 text-[10.5px] font-extrabold">
                            مكتملة
                          </span>
                        )}
                        {isFailed && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-red-100 text-red-900 dark:bg-red-950/70 dark:text-red-200 text-[10.5px] font-extrabold">
                            فشل آخر تنفيذ
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Countdown / Run Count */}
                  <div className="text-left shrink-0">
                    {task.status === 'scheduled' && (
                      <div className="text-[11px] font-black text-[#1D4ED8] dark:text-blue-300 tabular-nums">
                        {formatTimeRemainingAr(task.scheduledForMs, nowMs)}
                      </div>
                    )}
                    <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      مرات التنفيذ: {formatCount(task.runCount || 0, hideNumbers)}
                    </div>
                  </div>
                </div>

                {/* Timing Details Box */}
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  <span className="flex items-center gap-1.5 tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-[#1D4ED8] dark:text-blue-300 shrink-0" />
                    <span>
                      {task.status === 'completed' ? 'موعد الجدولة:' : 'الموعد القادم:'}{' '}
                      {formatDateTimeAr(task.scheduledForMs)}
                    </span>
                  </span>
                  {task.targetPhone && task.taskType === 'monthly_report' && (
                    <span className="text-[10.5px] text-emerald-700 dark:text-emerald-300 tabular-nums">
                      واتساب المستلم: {task.targetPhone}
                    </span>
                  )}
                </div>

                {task.notes && (
                  <p className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    ملاحظة: {task.notes}
                  </p>
                )}

                {task.lastRunSummary && (
                  <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/70 px-3 py-2 text-[11px] font-bold text-slate-800 dark:text-slate-200 leading-relaxed">
                    <div className="text-[10px] font-extrabold text-[#1D4ED8] dark:text-blue-300 mb-0.5">
                      آخر تنفيذ ({task.lastRunAtMs ? formatDateTimeAr(task.lastRunAtMs) : '—'}):
                    </div>
                    {task.lastRunSummary}
                  </div>
                )}

                {/* Action Row */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {(task.status === 'scheduled' || task.status === 'paused') && (
                    <>
                      <button
                        type="button"
                        disabled={isRunningThis || !isOnline}
                        onClick={() =>
                          meta.isDestructive ? setConfirmRunTask(task) : void handleExecuteNow(task)
                        }
                        className="flex-1 min-w-[105px] min-h-[36px] rounded-xl bg-[#0F2147] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[11.5px] font-extrabold flex items-center justify-center gap-1.5 px-2.5"
                      >
                        {isRunningThis ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        <span>تنفيذ الآن</span>
                      </button>

                      <button
                        type="button"
                        disabled={isRunningThis}
                        onClick={() => void handleTogglePause(task)}
                        className="min-h-[36px] rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-200 text-[11.5px] font-extrabold flex items-center justify-center gap-1 px-3"
                      >
                        {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                        <span>{isPaused ? 'استئناف' : 'إيقاف مؤقت'}</span>
                      </button>
                    </>
                  )}

                  {(task.status === 'completed' || task.status === 'failed') && (
                    <button
                      type="button"
                      onClick={() => handleRescheduleFromHistory(task)}
                      className="flex-1 min-w-[120px] min-h-[36px] rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-400 dark:border-blue-700 text-[#0F2147] dark:text-blue-200 text-[11.5px] font-extrabold flex items-center justify-center gap-1.5 px-3"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>إعادة الجدولة</span>
                    </button>
                  )}

                  {task.taskType === 'monthly_report' && task.lastRunSummary && (
                    <a
                      href={buildWhatsAppUrl(
                        task.targetPhone || SUPER_ADMIN_CONFIG.phone,
                        `📊 *${task.title}*\n${task.lastRunSummary}\n— ${SUPER_ADMIN_CONFIG.developerCredit}`
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[36px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11.5px] font-extrabold flex items-center justify-center gap-1 px-3"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>واتساب</span>
                    </a>
                  )}

                  {confirmDeleteId === task.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDeleteTask(task.id)}
                        className="min-h-[36px] rounded-xl bg-[#DC2626] text-white text-[11px] font-extrabold px-2.5"
                      >
                        تأكيد الحذف
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[36px] rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-[11px] font-extrabold px-2.5"
                      >
                        إلغاء
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label="حذف المهمة"
                      onClick={() => setConfirmDeleteId(task.id)}
                      className="min-h-[36px] rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 text-[11.5px] font-extrabold flex items-center justify-center gap-1 px-2.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>حذف</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Confirmation Modal for Immediate Execution of Destructive Reset Tasks */}
      {confirmRunTask && (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border-2 border-[#DC2626] p-4 shadow-2xl space-y-3">
            <div className="flex items-center justify-between gap-2 text-[#DC2626] dark:text-red-400">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3 className="text-sm font-black">تأكيد التنفيذ الفوري لعملية التصفير</h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmRunTask(null)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200 leading-relaxed">
              هل تريد تنفيذ المهمة <span className="text-[#0F2147] dark:text-blue-200">«{confirmRunTask.title}»</span> الآن؟
              سيقوم النظام أولاً بإنشاء نسخة احتياطية تلقائية (<span className="font-mono">auto_backup</span>) في السحابة والهاتف قبل التصفير، مع الإبقاء الكامل على حساب المدير والوكلاء والعملاء والباقات.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmRunTask(null)}
                className="min-h-[40px] rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-extrabold text-slate-800 dark:text-slate-200"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteNow(confirmRunTask)}
                className="min-h-[40px] rounded-xl bg-[#DC2626] hover:bg-red-700 text-white text-xs font-extrabold"
              >
                تأكيد وتنفيذ الآن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
