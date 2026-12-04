import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  Banknote,
  Building2,
  CheckCircle2,
  ClipboardCopy,
  CreditCard,
  FileDown,
  History,
  MessageSquare,
  Phone,
  Receipt,
  Search,
  Send,
  ShieldCheck,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { normalizeDigits } from '../lib/firebase';
import {
  exportAsArabicPDF,
  openSmsShare,
  openWhatsAppShare,
  type ExportShareResult,
  type PrintableDocumentPayload,
} from '../lib/exportUtils';
import { ExportPreviewModal } from './ExportPreviewModal';
import {
  formatDateDDMMYYYY,
  formatDateTimeAr,
  SUPER_ADMIN_CONFIG,
  type PaymentDeliveryMethod,
  type PaymentReceiptDoc,
  type UserProfile,
} from '../types/taibah';
import { buildAccountDedupeKey, normalizeYemeniPhone } from '../utils/deduplication';
import { formatNumEn } from '../utils/salesBreakdown';

interface TotalAccountsScreenProps {
  hideNumbers: boolean;
}

type FilterTab = 'all' | 'agents' | 'clients' | 'debtors';

interface TotalAccountRow {
  id: string;
  targetKind: 'user' | 'customer';
  name: string;
  phone: string;
  role: 'agent' | 'client';
  parentAgentId: string;
  parentAgentName: string;
  linkedCustomerId?: string;
  totalAccount: number;
  totalDelivered: number;
  remainingBalance: number;
  receiptsCount: number;
  receipts: PaymentReceiptDoc[];
  lastReceipt?: PaymentReceiptDoc;
}

const PAYMENT_METHODS: Array<{ id: PaymentDeliveryMethod; label: string }> = [
  { id: 'cash', label: 'نقدي' },
  { id: 'transfer', label: 'حوالة' },
  { id: 'bank', label: 'تحويل بنكي' },
  { id: 'other', label: 'أخرى' },
];

function paymentMethodLabel(method: PaymentDeliveryMethod | string): string {
  switch (method) {
    case 'cash':
      return 'نقدي';
    case 'transfer':
      return 'حوالة';
    case 'bank':
      return 'تحويل بنكي';
    default:
      return 'أخرى';
  }
}

function formatAmountEn(amount: number, hideNumbers = false): string {
  if (hideNumbers) return '•••• ر.ي';
  const rounded = Math.round((Number(amount) || 0) * 100) / 100;
  return `${formatNumEn(rounded)} ر.ي`;
}

function resolveParentAgentId(u: UserProfile): string {
  const raw = u as unknown as Record<string, unknown>;
  const candidates = [u.parentAgentId, raw.agentId, raw.parentId, raw.createdBy];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

function buildReceiptShareText(receipt: PaymentReceiptDoc, appTitle: string): string {
  const statusLine =
    receipt.newRemainingBalance === 0
      ? '✅ الحالة: مسدّد بالكامل (0 ر.ي)'
      : receipt.newRemainingBalance < 0
        ? `💎 رصيد دائن (له): ${formatNumEn(Math.abs(receipt.newRemainingBalance))} ر.ي`
        : `📌 المتبقي بعد الخصم: ${formatNumEn(receipt.newRemainingBalance)} ر.ي`;

  return [
    `🌐 *${appTitle}*`,
    `🧾 *سند قبض وتقرير الرصيد*`,
    `━━━━━━━━━━━━━━━━━━`,
    `🔢 *رقم السند:* ${receipt.receiptNo}`,
    `📅 *التاريخ:* ${formatDateTimeAr(receipt.createdAt)}`,
    `👤 *الحساب:* ${receipt.userName} (${receipt.userRole === 'agent' ? 'وكيل معتمد' : 'عميل'})`,
    receipt.userPhone ? `📱 *الهاتف:* ${receipt.userPhone}` : '',
    `━━━━━━━━━━━━━━━━━━`,
    `📊 *الرصيد قبل التسليم:* ${formatNumEn(receipt.previousBalance)} ر.ي`,
    `💵 *المبلغ المسلّم (الخصم):* ${formatNumEn(receipt.amountPaid)} ر.ي`,
    statusLine,
    `💳 *طريقة التسليم:* ${paymentMethodLabel(receipt.paymentMethod)}`,
    `✍️ *المستلم:* ${receipt.receivedByName}`,
    receipt.note ? `📝 *ملاحظة:* ${receipt.note}` : '',
    `━━━━━━━━━━━━━━━━━━`,
    `📞 *الإدارة:* ${SUPER_ADMIN_CONFIG.name} (${SUPER_ADMIN_CONFIG.phone})`,
  ]
    .filter(Boolean)
    .join('\n');
}

function buildAccountReportShareText(row: TotalAccountRow, appTitle: string): string {
  const statusLine =
    row.remainingBalance === 0
      ? '✅ الحالة: مسدّد بالكامل (0 ر.ي)'
      : row.remainingBalance < 0
        ? `💎 رصيد دائن (له): ${formatNumEn(Math.abs(row.remainingBalance))} ر.ي`
        : `📌 الباقي المستحق الآن: ${formatNumEn(row.remainingBalance)} ر.ي`;

  const recentLines = row.receipts.slice(0, 5).map(
    (r, idx) =>
      `${idx + 1}. سند ${r.receiptNo} | ${formatDateDDMMYYYY(r.createdAt)} | سُلّم ${formatNumEn(r.amountPaid)} ر.ي (${paymentMethodLabel(r.paymentMethod)})`
  );

  return [
    `🌐 *${appTitle}*`,
    `📋 *تقرير الحساب الإجمالي والرصيد*`,
    `━━━━━━━━━━━━━━━━━━`,
    `👤 *الاسم:* ${row.name} (${row.role === 'agent' ? 'وكيل معتمد' : 'عميل'})`,
    row.phone ? `📱 *الهاتف:* ${row.phone}` : '',
    row.parentAgentName ? `🤝 *الوكيل التابع له:* ${row.parentAgentName}` : '',
    `📅 *تاريخ التقرير:* ${formatDateTimeAr(new Date())}`,
    `━━━━━━━━━━━━━━━━━━`,
    `💰 *إجمالي الحساب:* ${formatNumEn(row.totalAccount)} ر.ي`,
    `✅ *إجمالي ما تم تسليمه:* ${formatNumEn(row.totalDelivered)} ر.ي (${formatNumEn(row.receiptsCount)} سند)`,
    statusLine,
    recentLines.length > 0 ? `━━━━━━━━━━━━━━━━━━\n🧾 *آخر التسليمات:*\n${recentLines.join('\n')}` : '',
    `━━━━━━━━━━━━━━━━━━`,
    `📞 *للاستفسار:* ${SUPER_ADMIN_CONFIG.name} (${SUPER_ADMIN_CONFIG.phone})`,
  ]
    .filter(Boolean)
    .join('\n');
}

export const TotalAccountsScreen: React.FC<TotalAccountsScreenProps> = ({ hideNumbers }) => {
  const {
    profile,
    managedUsers,
    customers,
    paymentReceipts,
    appSettings,
    recordPaymentReceipt,
    isOnline,
  } = useFirebase();
  const { notifyError, notifySuccess } = useFeedback();

  const isSuperAdmin = profile?.role === 'super_admin';
  const isAgent = profile?.role === 'agent';
  const isClient = profile?.role === 'client';
  const myUid = profile?.uid || '';

  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Active modals
  const [payTarget, setPayTarget] = useState<TotalAccountRow | null>(null);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentDeliveryMethod>('cash');
  const [payNote, setPayNote] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);

  const [activeReceipt, setActiveReceipt] = useState<PaymentReceiptDoc | null>(null);
  const [historyTarget, setHistoryTarget] = useState<TotalAccountRow | null>(null);
  const [exportPreview, setExportPreview] = useState<ExportShareResult | null>(null);
  const [busyExport, setBusyExport] = useState(false);

  const appBrandTitle = appSettings.pdfHeaderTitle || 'شبكة طيبة نت اللاسلكية – TAIBAH NET';

  // Lookup agent names by UID
  const agentNameByUid = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of managedUsers) {
      if (u.role === 'agent' || u.role === 'super_admin') {
        map.set(u.uid, u.name);
      }
    }
    if (profile?.uid) {
      map.set(profile.uid, profile.name);
    }
    return map;
  }, [managedUsers, profile?.name, profile?.uid]);

  // Receipts grouped by userId and by linkedCustomerId
  const receiptsByAccountKey = useMemo(() => {
    const byUserId = new Map<string, PaymentReceiptDoc[]>();
    const byCustomerId = new Map<string, PaymentReceiptDoc[]>();
    for (const r of paymentReceipts) {
      const uList = byUserId.get(r.userId) || [];
      uList.push(r);
      byUserId.set(r.userId, uList);
      if (r.linkedCustomerId) {
        const cList = byCustomerId.get(r.linkedCustomerId) || [];
        cList.push(r);
        byCustomerId.set(r.linkedCustomerId, cList);
      }
    }
    return { byUserId, byCustomerId };
  }, [paymentReceipts]);

  // Self account card (for Agent viewing their balance vs Admin, or Client viewing own balance)
  const selfAccountRow = useMemo<TotalAccountRow | null>(() => {
    if (!profile || isSuperAdmin) return null;
    const myReceipts = receiptsByAccountKey.byUserId.get(profile.uid) || [];
    const totalDelivered = myReceipts.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
    const remainingBalance = Number(profile.balance) || 0;
    const totalAccount = Math.max(0, remainingBalance + totalDelivered);
    const pId = resolveParentAgentId(profile);
    return {
      id: profile.uid,
      targetKind: 'user',
      name: profile.name,
      phone: profile.phone || '',
      role: profile.role === 'agent' ? 'agent' : 'client',
      parentAgentId: pId,
      parentAgentName: pId ? agentNameByUid.get(pId) || profile.parentAgentName || '' : 'الإدارة العامة',
      totalAccount,
      totalDelivered,
      remainingBalance,
      receiptsCount: myReceipts.length,
      receipts: myReceipts,
      lastReceipt: myReceipts[0],
    };
  }, [agentNameByUid, isSuperAdmin, profile, receiptsByAccountKey.byUserId]);

  // Build deduplicated unified account list according to strict RBAC
  const allAccounts = useMemo<TotalAccountRow[]>(() => {
    if (isClient) return [];

    const dedupeMap = new Map<string, TotalAccountRow>();
    const matchedCustomerIds = new Set<string>();

    // Index customers by normalized phone/name so we can link them to managedUsers without duplicating
    const customerByDedupeKey = new Map<string, (typeof customers)[number]>();
    for (const c of customers) {
      if (isAgent && c.ownerId !== myUid) continue;
      const k = buildAccountDedupeKey({ phone: c.phone, name: c.name });
      if (!customerByDedupeKey.has(k)) {
        customerByDedupeKey.set(k, c);
      }
    }

    // 1. Add Managed Users (Agents & Clients for Super Admin; Own Linked Clients ONLY for Agent)
    for (const u of managedUsers) {
      if (u.role === 'super_admin') continue;
      if (u.status === 'rejected') continue;
      const pId = resolveParentAgentId(u);
      if (isAgent) {
        // Strict RBAC: Agent sees ONLY their own linked clients (never other agents or other agents' clients)
        if (u.role !== 'client' || pId !== myUid) continue;
      }

      const dKey = buildAccountDedupeKey({ phone: u.phone, name: u.name });
      if (dedupeMap.has(dKey)) continue;

      const linkedCust = customerByDedupeKey.get(dKey);
      if (linkedCust) matchedCustomerIds.add(linkedCust.id);

      const uReceiptsMap = new Map<string, PaymentReceiptDoc>();
      for (const r of receiptsByAccountKey.byUserId.get(u.uid) || []) {
        uReceiptsMap.set(r.id, r);
      }
      if (linkedCust) {
        for (const r of receiptsByAccountKey.byCustomerId.get(linkedCust.id) || []) {
          uReceiptsMap.set(r.id, r);
        }
      }
      const combinedReceipts = Array.from(uReceiptsMap.values());
      const totalDelivered = combinedReceipts.reduce(
        (sum, r) => sum + (Number(r.amountPaid) || 0),
        0
      );
      const remainingBalance = Number(u.balance) || 0;
      const totalAccount = Math.max(0, remainingBalance + totalDelivered);

      dedupeMap.set(dKey, {
        id: u.uid,
        targetKind: 'user',
        name: u.name,
        phone: normalizeYemeniPhone(u.phone || '') || u.phone || '',
        role: u.role === 'agent' ? 'agent' : 'client',
        parentAgentId: pId,
        parentAgentName: pId ? agentNameByUid.get(pId) || u.parentAgentName || '' : '',
        linkedCustomerId: linkedCust?.id,
        totalAccount,
        totalDelivered,
        remainingBalance,
        receiptsCount: combinedReceipts.length,
        receipts: combinedReceipts,
        lastReceipt: combinedReceipts[0],
      });
    }

    // 2. Add Standalone Ledger Customers not already linked to a Managed User
    for (const c of customers) {
      if (matchedCustomerIds.has(c.id)) continue;
      if (isAgent && c.ownerId !== myUid) continue;
      const dKey = buildAccountDedupeKey({ phone: c.phone, name: c.name });
      if (dedupeMap.has(dKey)) continue;

      const cReceiptsMap = new Map<string, PaymentReceiptDoc>();
      for (const r of receiptsByAccountKey.byUserId.get(c.id) || []) {
        cReceiptsMap.set(r.id, r);
      }
      for (const r of receiptsByAccountKey.byCustomerId.get(c.id) || []) {
        cReceiptsMap.set(r.id, r);
      }
      const combinedReceipts = Array.from(cReceiptsMap.values());
      const receiptsDelivered = combinedReceipts.reduce(
        (sum, r) => sum + (Number(r.amountPaid) || 0),
        0
      );
      const totalDelivered = Math.max(receiptsDelivered, Number(c.totalCredit) || 0);
      const remainingBalance = Number(c.balance) || 0;
      const totalAccount = Math.max(
        Number(c.totalDebit) || 0,
        Math.max(0, remainingBalance + totalDelivered)
      );

      dedupeMap.set(dKey, {
        id: c.id,
        targetKind: 'customer',
        name: c.name,
        phone: normalizeYemeniPhone(c.phone || '') || c.phone || '',
        role: c.category?.includes('وكيل') ? 'agent' : 'client',
        parentAgentId: isAgent ? myUid : '',
        parentAgentName: isAgent ? profile?.name || '' : '',
        linkedCustomerId: c.id,
        totalAccount,
        totalDelivered,
        remainingBalance,
        receiptsCount: combinedReceipts.length,
        receipts: combinedReceipts,
        lastReceipt: combinedReceipts[0],
      });
    }

    // Sort: highest positive remaining balance first, then alphabetically
    return Array.from(dedupeMap.values()).sort((a, b) => {
      if (b.remainingBalance !== a.remainingBalance) {
        return b.remainingBalance - a.remainingBalance;
      }
      return a.name.localeCompare(b.name, 'ar');
    });
  }, [
    agentNameByUid,
    customers,
    isAgent,
    isClient,
    managedUsers,
    myUid,
    profile?.name,
    receiptsByAccountKey.byCustomerId,
    receiptsByAccountKey.byUserId,
  ]);

  // Top KPI Summary Strip
  const summaryStats = useMemo(() => {
    let agentsDue = 0;
    let agentsCount = 0;
    let clientsDue = 0;
    let clientsCount = 0;
    let totalDelivered = 0;
    let debtorsCount = 0;

    for (const acc of allAccounts) {
      const positiveDue = Math.max(0, acc.remainingBalance);
      if (acc.remainingBalance > 0) debtorsCount += 1;
      if (acc.role === 'agent') {
        agentsCount += 1;
        agentsDue += positiveDue;
      } else {
        clientsCount += 1;
        clientsDue += positiveDue;
      }
      totalDelivered += acc.totalDelivered;
    }

    return {
      agentsDue,
      agentsCount,
      clientsDue,
      clientsCount,
      grandTotalDue: agentsDue + clientsDue,
      totalDelivered,
      debtorsCount,
      totalReceiptsCount: paymentReceipts.length,
    };
  }, [allAccounts, paymentReceipts.length]);

  // Filtered accounts
  const filteredAccounts = useMemo(() => {
    const q = normalizeDigits(searchTerm).trim().toLowerCase();
    const qDigits = q.replace(/[^\d]/g, '');

    return allAccounts.filter((acc) => {
      if (filterTab === 'agents' && acc.role !== 'agent') return false;
      if (filterTab === 'clients' && acc.role !== 'client') return false;
      if (filterTab === 'debtors' && acc.remainingBalance <= 0) return false;
      if (!q) return true;
      const nameMatch = acc.name.toLowerCase().includes(q);
      const phoneMatch = qDigits.length > 0 && acc.phone.includes(qDigits);
      const parentMatch = acc.parentAgentName.toLowerCase().includes(q);
      return nameMatch || phoneMatch || parentMatch;
    });
  }, [allAccounts, filterTab, searchTerm]);

  // Live payment modal calculator
  const parsedPayAmount = useMemo(() => {
    const cleaned = normalizeDigits(payAmountInput).replace(/[^\d.]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }, [payAmountInput]);

  const payRemainingBefore = payTarget ? payTarget.remainingBalance : 0;
  const payRemainingAfter = Math.round((payRemainingBefore - parsedPayAmount) * 100) / 100;
  const isOverpayment = Boolean(
    payTarget && parsedPayAmount > 0 && payRemainingBefore >= 0 && parsedPayAmount > payRemainingBefore
  );

  const openPaymentModal = (acc: TotalAccountRow) => {
    setPayTarget(acc);
    setPayAmountInput('');
    setPayMethod('cash');
    setPayNote('');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget || submittingPayment) return;
    if (parsedPayAmount <= 0) {
      notifyError('يرجى إدخال مبلغ صحيح أكبر من صفر');
      return;
    }

    setSubmittingPayment(true);
    try {
      const res = await recordPaymentReceipt({
        targetKind: payTarget.targetKind,
        userId: payTarget.id,
        userName: payTarget.name,
        userPhone: payTarget.phone,
        userRole: payTarget.role,
        parentAgentId: payTarget.parentAgentId,
        amountPaid: parsedPayAmount,
        currentBalance: payTarget.remainingBalance,
        paymentMethod: payMethod,
        note: payNote,
        linkedCustomerId: payTarget.linkedCustomerId,
      });

      if (res.ok && res.receipt) {
        setPayTarget(null);
        setPayAmountInput('');
        setPayNote('');
        setActiveReceipt(res.receipt);
      }
    } finally {
      setSubmittingPayment(false);
    }
  };

  const handleCopyText = async (text: string, label = 'تم نسخ التقرير بنجاح') => {
    try {
      await navigator.clipboard.writeText(text);
      notifySuccess(label);
    } catch {
      notifyError('تعذر النسخ التلقائي');
    }
  };

  const handleExportReceiptPdf = async (receipt: PaymentReceiptDoc) => {
    if (busyExport) return;
    setBusyExport(true);
    try {
      const shareText = buildReceiptShareText(receipt, appBrandTitle);
      const payload: PrintableDocumentPayload = {
        title: `سند قبض وتقرير الرصيد — #${receipt.receiptNo}`,
        subtitle: `${receipt.userName} (${receipt.userRole === 'agent' ? 'وكيل معتمد' : 'عميل'})`,
        metaRows: [
          { label: 'رقم السند', value: receipt.receiptNo },
          { label: 'التاريخ والوقت', value: formatDateTimeAr(receipt.createdAt) },
          { label: 'اسم الحساب', value: receipt.userName },
          { label: 'رقم الهاتف', value: receipt.userPhone || 'غير مسجل' },
          { label: 'طريقة التسليم', value: paymentMethodLabel(receipt.paymentMethod) },
          { label: 'المستلم', value: receipt.receivedByName },
        ],
        tableHeaders: ['البيان المالي', 'المبلغ (ر.ي)'],
        tableRows: [
          ['المتبقي قبل التسليم', `${formatNumEn(receipt.previousBalance)} ر.ي`],
          ['المبلغ المسلّم (الخصم الفوري)', `- ${formatNumEn(receipt.amountPaid)} ر.ي`],
          [
            receipt.newRemainingBalance === 0
              ? 'الرصيد الجديد (مسدّد بالكامل)'
              : receipt.newRemainingBalance < 0
                ? 'الرصيد الجديد (رصيد دائن له)'
                : 'الباقي المستحق بعد الخصم',
            `${formatNumEn(Math.abs(receipt.newRemainingBalance))} ر.ي`,
          ],
        ],
        summaryRows: [
          { label: 'المبلغ المسلّم', value: `${formatNumEn(receipt.amountPaid)} ر.ي` },
          {
            label:
              receipt.newRemainingBalance < 0
                ? 'رصيد دائن لصالح الحساب'
                : 'المتبقي النهائي المستحق',
            value:
              receipt.newRemainingBalance === 0
                ? 'مسدّد بالكامل 0 ر.ي'
                : `${formatNumEn(Math.abs(receipt.newRemainingBalance))} ر.ي`,
            highlight: true,
          },
        ],
        extraSectionTitle: receipt.note ? 'ملاحظات السند' : undefined,
        extraLines: receipt.note ? [receipt.note] : undefined,
        fileName: `سند_قبض_${receipt.receiptNo}_${receipt.userName.replace(/\s+/g, '_')}.pdf`,
        sharePhone: receipt.userPhone,
        shareText,
      };
      const result = await exportAsArabicPDF(payload);
      if (result && !result.sharedNatively) {
        setExportPreview(result);
      }
    } catch {
      notifyError('تعذر تجهيز ملف PDF للسند');
    } finally {
      setBusyExport(false);
    }
  };

  const handleExportAccountStatementPdf = async (row: TotalAccountRow) => {
    if (busyExport) return;
    setBusyExport(true);
    try {
      const shareText = buildAccountReportShareText(row, appBrandTitle);
      const rows =
        row.receipts.length > 0
          ? row.receipts.map((r) => [
              r.receiptNo,
              formatDateDDMMYYYY(r.createdAt),
              `${formatNumEn(r.amountPaid)} ر.ي`,
              paymentMethodLabel(r.paymentMethod),
              `${formatNumEn(r.newRemainingBalance)} ر.ي`,
              r.receivedByName,
            ])
          : [['—', 'لا توجد تسليمات مسجلة بعد', '0 ر.ي', '—', `${formatNumEn(row.remainingBalance)} ر.ي`, '—']];

      const payload: PrintableDocumentPayload = {
        title: `تقرير الحساب الإجمالي وسجل التسليمات`,
        subtitle: `${row.name} (${row.role === 'agent' ? 'وكيل معتمد' : 'عميل'})`,
        metaRows: [
          { label: 'اسم الحساب', value: row.name },
          { label: 'رقم الهاتف', value: row.phone || 'غير مسجل' },
          { label: 'الصفة', value: row.role === 'agent' ? 'وكيل معتمد' : 'عميل / نقطة بيع' },
          { label: 'تاريخ الكشف', value: formatDateTimeAr(new Date()) },
        ],
        tableHeaders: ['رقم السند', 'التاريخ', 'المبلغ المسلّم', 'الطريقة', 'الباقي بعده', 'المستلم'],
        tableRows: rows,
        summaryRows: [
          { label: 'إجمالي الحساب', value: `${formatNumEn(row.totalAccount)} ر.ي` },
          { label: 'إجمالي ما تم تسليمه', value: `${formatNumEn(row.totalDelivered)} ر.ي` },
          {
            label:
              row.remainingBalance < 0
                ? 'رصيد دائن (له)'
                : 'الباقي المستحق الآن',
            value:
              row.remainingBalance === 0
                ? 'مسدّد بالكامل 0 ر.ي'
                : `${formatNumEn(Math.abs(row.remainingBalance))} ر.ي`,
            highlight: true,
          },
        ],
        fileName: `تقرير_الحساب_الإجمالي_${row.name.replace(/\s+/g, '_')}.pdf`,
        sharePhone: row.phone,
        shareText,
      };
      const result = await exportAsArabicPDF(payload);
      if (result && !result.sharedNatively) {
        setExportPreview(result);
      }
    } catch {
      notifyError('تعذر تجهيز كشف الحساب PDF');
    } finally {
      setBusyExport(false);
    }
  };

  // =========================================================================
  // CLIENT READ-ONLY VIEW (Strictly own account & own receipts)
  // =========================================================================
  if (isClient && selfAccountRow) {
    return (
      <div dir="rtl" className="space-y-3 pb-6">
        <div className="rounded-3xl bg-gradient-to-br from-[#0F172A] via-[#1A365D] to-[#163269] text-white p-4 shadow-lg border border-[#D4AF37]/40">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 rounded-2xl bg-[#D4AF37]/20 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
                <Wallet className="w-5 h-5 text-[#D4AF37]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-extrabold truncate">حسابك الإجمالي</h2>
                <p className="text-[11px] font-bold text-blue-200 truncate">
                  {selfAccountRow.name} • للعرض والمتابعة فقط
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-xl bg-white/10 border border-white/20 text-[10px] font-extrabold text-amber-200 shrink-0">
              للعرض فقط
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl bg-white/10 p-2.5 text-center border border-white/10">
              <p className="text-[10px] font-bold text-blue-200">إجمالي الحساب</p>
              <p className="text-xs sm:text-sm font-black mt-1 dir-ltr">
                {formatAmountEn(selfAccountRow.totalAccount, hideNumbers)}
              </p>
            </div>
            <div className="rounded-2xl bg-emerald-500/20 p-2.5 text-center border border-emerald-400/30">
              <p className="text-[10px] font-bold text-emerald-200">إجمالي ما سلّمته</p>
              <p className="text-xs sm:text-sm font-black text-emerald-200 mt-1 dir-ltr">
                {formatAmountEn(selfAccountRow.totalDelivered, hideNumbers)}
              </p>
            </div>
            <div
              className={`rounded-2xl p-2.5 text-center border ${
                selfAccountRow.remainingBalance > 0
                  ? 'bg-red-500/25 border-red-400/40'
                  : 'bg-emerald-500/25 border-emerald-400/40'
              }`}
            >
              <p className="text-[10px] font-bold text-white/85">
                {selfAccountRow.remainingBalance < 0 ? 'رصيد دائن لك' : 'الباقي المستحق'}
              </p>
              <p className="text-xs sm:text-sm font-black mt-1 dir-ltr">
                {selfAccountRow.remainingBalance === 0
                  ? 'مسدّد 0 ر.ي'
                  : formatAmountEn(Math.abs(selfAccountRow.remainingBalance), hideNumbers)}
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleExportAccountStatementPdf(selfAccountRow)}
              disabled={busyExport}
              className="flex-1 min-h-[38px] rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <FileDown className="w-4 h-4 text-[#D4AF37]" />
              <span>تصدير كشف حساب PDF</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void handleCopyText(buildAccountReportShareText(selfAccountRow, appBrandTitle))
              }
              className="min-h-[38px] px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <ClipboardCopy className="w-4 h-4 text-blue-200" />
              <span>نسخ</span>
            </button>
          </div>
        </div>

        {/* Client's own receipts history */}
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#1A365D] dark:text-amber-400" />
              <h3 className="text-sm font-extrabold text-[#1A365D] dark:text-white">
                سجل التسليمات وسندات القبض ({formatNumEn(selfAccountRow.receipts.length)})
              </h3>
            </div>
          </div>

          {selfAccountRow.receipts.length === 0 ? (
            <div className="text-center py-8 text-slate-400">
              <Receipt className="w-10 h-10 mx-auto mb-2 opacity-40" />
              <p className="text-xs font-bold">لا توجد سندات تسليم مسجّلة حتى الآن.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {selfAccountRow.receipts.map((r) => (
                <div
                  key={r.id}
                  className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-3 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-[#1A365D] dark:text-blue-200">
                      سند #{r.receiptNo}
                    </span>
                    <span className="text-xs font-black text-emerald-600 dark:text-emerald-400 dir-ltr">
                      - {formatAmountEn(r.amountPaid, hideNumbers)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    <span>{formatDateTimeAr(r.createdAt)}</span>
                    <span>
                      {paymentMethodLabel(r.paymentMethod)} • المستلم: {r.receivedByName}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-bold pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                    <span className="text-slate-500">
                      المتبقي بعد الخصم:{' '}
                      <strong className="text-slate-800 dark:text-white dir-ltr">
                        {formatAmountEn(r.newRemainingBalance, hideNumbers)}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveReceipt(r)}
                      className="text-[#1A365D] dark:text-amber-300 font-extrabold underline"
                    >
                      عرض السند
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <ExportPreviewModal result={exportPreview} onClose={() => setExportPreview(null)} />
        {activeReceipt && (
          <ReceiptCardModal
            receipt={activeReceipt}
            appTitle={appBrandTitle}
            hideNumbers={hideNumbers}
            busyExport={busyExport}
            onClose={() => setActiveReceipt(null)}
            onExportPdf={() => void handleExportReceiptPdf(activeReceipt)}
            onCopy={() => void handleCopyText(buildReceiptShareText(activeReceipt, appBrandTitle), 'تم نسخ سند القبض بنجاح')}
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // SUPER ADMIN & AGENT VIEW
  // =========================================================================
  return (
    <div dir="rtl" className="space-y-3 pb-6">
      {/* Agent Self Balance Read-Only Banner (Strict RBAC: cannot deduct own balance) */}
      {isAgent && selfAccountRow && (
        <div className="rounded-3xl bg-gradient-to-br from-[#0F172A] via-[#1A365D] to-[#1E3A8A] text-white p-4 shadow-lg border border-[#D4AF37]/45">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-5 h-5 text-[#D4AF37] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold truncate">حسابك الإجمالي أمام الإدارة</h3>
                <p className="text-[10px] font-bold text-blue-200 truncate">
                  للعرض والمتابعة فقط — التسديد يتم عبر الإدارة العامة
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setHistoryTarget(selfAccountRow)}
              className="px-2.5 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-[11px] font-extrabold text-amber-200 flex items-center gap-1 shrink-0"
            >
              <History className="w-3.5 h-3.5" />
              <span>سجل تسليماتك</span>
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl bg-white/10 p-2 text-center">
              <p className="text-[10px] font-bold text-blue-200">إجمالي حسابك</p>
              <p className="text-xs font-black mt-0.5 dir-ltr">
                {formatAmountEn(selfAccountRow.totalAccount, hideNumbers)}
              </p>
            </div>
            <div className="rounded-2xl bg-emerald-500/20 p-2 text-center">
              <p className="text-[10px] font-bold text-emerald-200">ما سلّمته للإدارة</p>
              <p className="text-xs font-black text-emerald-200 mt-0.5 dir-ltr">
                {formatAmountEn(selfAccountRow.totalDelivered, hideNumbers)}
              </p>
            </div>
            <div
              className={`rounded-2xl p-2 text-center ${
                selfAccountRow.remainingBalance > 0 ? 'bg-red-500/25' : 'bg-emerald-500/25'
              }`}
            >
              <p className="text-[10px] font-bold text-white/85">
                {selfAccountRow.remainingBalance < 0 ? 'رصيد دائن لك' : 'الباقي عليك الآن'}
              </p>
              <p className="text-xs font-black mt-0.5 dir-ltr">
                {selfAccountRow.remainingBalance === 0
                  ? 'مسدّد 0 ر.ي'
                  : formatAmountEn(Math.abs(selfAccountRow.remainingBalance), hideNumbers)}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Top Financial Summary Strip */}
      <div className="grid grid-cols-2 gap-2">
        {isSuperAdmin && (
          <div className="rounded-2xl bg-gradient-to-br from-[#1A365D] to-[#0F172A] text-white p-3 shadow-md border border-[#D4AF37]/30">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-extrabold text-blue-200">كم عند الوكلاء</span>
              <Building2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
            </div>
            <p className="text-sm sm:text-base font-black mt-1 dir-ltr text-right">
              {formatAmountEn(summaryStats.agentsDue, hideNumbers)}
            </p>
            <p className="text-[10px] font-bold text-blue-200/80 mt-0.5">
              عدد الوكلاء: {formatNumEn(summaryStats.agentsCount)}
            </p>
          </div>
        )}

        <div className="rounded-2xl bg-gradient-to-br from-[#0F766E] to-[#065F46] text-white p-3 shadow-md border border-emerald-400/30">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-extrabold text-emerald-100">
              {isSuperAdmin ? 'كم عند العملاء' : 'كم عند عملائك'}
            </span>
            <Users className="w-4 h-4 text-emerald-200 shrink-0" />
          </div>
          <p className="text-sm sm:text-base font-black mt-1 dir-ltr text-right">
            {formatAmountEn(summaryStats.clientsDue, hideNumbers)}
          </p>
          <p className="text-[10px] font-bold text-emerald-100/80 mt-0.5">
            عدد العملاء: {formatNumEn(summaryStats.clientsCount)}
          </p>
        </div>

        <div className="rounded-2xl bg-gradient-to-br from-[#991B1B] to-[#7F1D1D] text-white p-3 shadow-md border border-red-400/30">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-extrabold text-red-100">الإجمالي الكلي المستحق</span>
            <Wallet className="w-4 h-4 text-amber-300 shrink-0" />
          </div>
          <p className="text-sm sm:text-base font-black mt-1 dir-ltr text-right">
            {formatAmountEn(summaryStats.grandTotalDue, hideNumbers)}
          </p>
          <p className="text-[10px] font-bold text-red-100/85 mt-0.5">
            حسابات مدينة: {formatNumEn(summaryStats.debtorsCount)}
          </p>
        </div>

        <div
          className={`rounded-2xl bg-gradient-to-br from-[#B45309] to-[#78350F] text-white p-3 shadow-md border border-amber-300/30 ${
            !isSuperAdmin ? 'col-span-2' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-extrabold text-amber-100">إجمالي ما تم تسليمه</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
          </div>
          <p className="text-sm sm:text-base font-black mt-1 dir-ltr text-right">
            {formatAmountEn(summaryStats.totalDelivered, hideNumbers)}
          </p>
          <p className="text-[10px] font-bold text-amber-100/85 mt-0.5">
            سندات القبض المسجلة: {formatNumEn(summaryStats.totalReceiptsCount)}
          </p>
        </div>
      </div>

      {/* Offline indicator banner when working offline */}
      {!isOnline && (
        <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 px-3 py-2 flex items-center gap-2 text-amber-800 dark:text-amber-200 text-xs font-bold">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
          <span>الوضع بدون إنترنت مفعل — يمكنك تسجيل تسليم المبالغ والخصم الفوري وستتم المزامنة تلقائياً فور عودة الاتصال.</span>
        </div>
      )}

      {/* Filter Tabs + Instant Search */}
      <div className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3 shadow-sm space-y-2.5">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: `الكل (${formatNumEn(allAccounts.length)})`, visible: true },
              { id: 'agents', label: `الوكلاء (${formatNumEn(summaryStats.agentsCount)})`, visible: isSuperAdmin },
              { id: 'clients', label: `العملاء (${formatNumEn(summaryStats.clientsCount)})`, visible: isSuperAdmin },
              { id: 'debtors', label: `المدينون فقط (${formatNumEn(summaryStats.debtorsCount)})`, visible: true },
            ] as Array<{ id: FilterTab; label: string; visible: boolean }>
          )
            .filter((t) => t.visible)
            .map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-colors ${
                  filterTab === tab.id
                    ? 'bg-[#1A365D] text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="بحث فوري بالاسم أو رقم الهاتف..."
            className="w-full pr-9 pl-9 py-2.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:border-[#1A365D] dark:focus:border-[#D4AF37]"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Unified Accounts List (Zero Duplicates Guaranteed) */}
      {filteredAccounts.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-8 text-center">
          <Wallet className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-sm font-extrabold text-slate-600 dark:text-slate-300">
            لا توجد حسابات مطابقة للفلتر أو البحث الحالي
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredAccounts.map((acc) => {
            const isSettled = acc.remainingBalance === 0;
            const isCredit = acc.remainingBalance < 0;

            return (
              <div
                key={`${acc.targetKind}_${acc.id}`}
                className="rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-slate-200 dark:border-slate-700/90 p-3.5 shadow-sm space-y-3"
              >
                {/* Header Row: Name + Role Badge + Phone */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h3 className="text-sm font-black text-[#0F172A] dark:text-white truncate">
                        {acc.name}
                      </h3>
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold shrink-0 ${
                          acc.role === 'agent'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                            : 'bg-blue-100 text-[#1A365D] dark:bg-blue-900/40 dark:text-blue-200'
                        }`}
                      >
                        {acc.role === 'agent' ? 'وكيل معتمد' : 'عميل'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                      {acc.phone && (
                        <span className="inline-flex items-center gap-1 dir-ltr">
                          <Phone className="w-3 h-3 text-slate-400" />
                          {acc.phone}
                        </span>
                      )}
                      {acc.parentAgentName && acc.role === 'client' && (
                        <span className="inline-flex items-center gap-1 text-[#1A365D] dark:text-blue-300">
                          <UserCheck className="w-3 h-3" />
                          الوكيل: {acc.parentAgentName}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Prominent Remaining Badge */}
                  <div
                    className={`px-2.5 py-1.5 rounded-2xl text-center shrink-0 border ${
                      isSettled
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                        : isCredit
                          ? 'bg-sky-50 dark:bg-sky-950/40 border-sky-300 dark:border-sky-700 text-sky-700 dark:text-sky-300'
                          : 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-700 text-[#DC2626] dark:text-red-300'
                    }`}
                  >
                    <p className="text-[9px] font-extrabold opacity-80">
                      {isSettled ? 'الحالة' : isCredit ? 'رصيد دائن (له)' : 'الباقي عنده الآن'}
                    </p>
                    <p className="text-xs sm:text-sm font-black dir-ltr">
                      {isSettled
                        ? 'مسدّد بالكامل 0 ر.ي'
                        : formatAmountEn(Math.abs(acc.remainingBalance), hideNumbers)}
                    </p>
                  </div>
                </div>

                {/* 3-Column Financial Metrics Strip */}
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 p-2">
                    <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">إجمالي الحساب</p>
                    <p className="text-xs font-black text-slate-800 dark:text-white mt-0.5 dir-ltr">
                      {formatAmountEn(acc.totalAccount, hideNumbers)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 p-2">
                    <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">إجمالي ما سلّمه</p>
                    <p className="text-xs font-black text-emerald-700 dark:text-emerald-300 mt-0.5 dir-ltr">
                      {formatAmountEn(acc.totalDelivered, hideNumbers)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 p-2">
                    <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">عدد التسليمات</p>
                    <p className="text-xs font-black text-[#1A365D] dark:text-amber-300 mt-0.5 dir-ltr">
                      {formatNumEn(acc.receiptsCount)} سند
                    </p>
                  </div>
                </div>

                {/* 3 Action Buttons: تسليم مبلغ | سجل التسليمات | إرسال تقرير */}
                <div className="grid grid-cols-3 gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => openPaymentModal(acc)}
                    className="min-h-[38px] rounded-xl bg-gradient-to-r from-[#10B981] to-[#059669] hover:brightness-105 text-white text-[11px] sm:text-xs font-extrabold flex items-center justify-center gap-1 shadow-sm active:scale-[0.98] transition-transform"
                  >
                    <Banknote className="w-3.5 h-3.5 shrink-0" />
                    <span>تسليم مبلغ</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setHistoryTarget(acc)}
                    className="min-h-[38px] rounded-xl bg-[#1A365D] hover:bg-[#163269] text-white text-[11px] sm:text-xs font-extrabold flex items-center justify-center gap-1 shadow-sm active:scale-[0.98] transition-transform"
                  >
                    <History className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    <span>سجل التسليمات</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      openWhatsAppShare(
                        acc.phone,
                        buildAccountReportShareText(acc, appBrandTitle)
                      )
                    }
                    className="min-h-[38px] rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 text-[11px] sm:text-xs font-extrabold flex items-center justify-center gap-1 active:scale-[0.98] transition-transform"
                  >
                    <Send className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>إرسال تقرير</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 1: تسجيل تسليم مبلغ (سند قبض) مع الحاسبة الفورية */}
      {/* =================================================================== */}
      {payTarget && (
        <div
          dir="rtl"
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/65 p-3 safe-top safe-bottom overflow-y-auto"
        >
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#1A365D] dark:border-[#D4AF37]/50 shadow-2xl overflow-hidden my-auto max-h-[92dvh] flex flex-col">
            <div className="royal-header-3d px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white min-w-0">
                <ArrowDownLeft className="w-5 h-5 text-emerald-400 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-extrabold truncate">تسجيل تسليم مبلغ (سند قبض)</h3>
                  <p className="text-[11px] font-bold text-blue-200 truncate">
                    {payTarget.name} • {payTarget.role === 'agent' ? 'وكيل معتمد' : 'عميل'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitPayment} className="p-4 space-y-3 overflow-y-auto">
              {/* Current Balance Box */}
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    الرصيد المتبقي قبل التسليم
                  </p>
                  <p
                    className={`text-base font-black dir-ltr mt-0.5 ${
                      payRemainingBefore > 0
                        ? 'text-[#DC2626] dark:text-red-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {formatAmountEn(payRemainingBefore, hideNumbers)}
                  </p>
                </div>
                {payRemainingBefore > 0 && (
                  <button
                    type="button"
                    onClick={() => setPayAmountInput(String(payRemainingBefore))}
                    className="px-3 py-2 rounded-xl bg-[#1A365D] hover:bg-[#163269] text-white text-[11px] font-extrabold shrink-0 shadow-sm"
                  >
                    تسليم كامل المتبقي
                  </button>
                )}
              </div>

              {/* Numeric Amount Input */}
              <div className="space-y-1">
                <label className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
                  المبلغ المسلّم الآن (ر.ي) *
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={payAmountInput}
                  onChange={(e) => {
                    const normalized = normalizeDigits(e.target.value).replace(/[^\d.]/g, '');
                    setPayAmountInput(normalized);
                  }}
                  placeholder="أدخل المبلغ المسلّم..."
                  className="w-full px-3.5 py-3 rounded-2xl border-2 border-[#1A365D]/30 dark:border-slate-600 bg-white dark:bg-slate-800 text-base font-black text-slate-900 dark:text-white dir-ltr text-right focus:outline-none focus:border-[#10B981]"
                  required
                />
              </div>

              {/* Payment Method Selector */}
              <div className="space-y-1">
                <label className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
                  طريقة التسليم
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {PAYMENT_METHODS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setPayMethod(m.id)}
                      className={`py-2 rounded-xl text-[11px] font-extrabold border transition-colors ${
                        payMethod === m.id
                          ? 'bg-[#1A365D] text-white border-[#1A365D]'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Note / Reference */}
              <div className="space-y-1">
                <label className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
                  ملاحظة / رقم الحوالة (اختياري)
                </label>
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  maxLength={250}
                  placeholder="مثال: حوالة الكريمي رقم ... أو تسليم نقدي"
                  className="w-full px-3 py-2.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:border-[#1A365D]"
                />
              </div>

              {/* Live Calculator Preview */}
              <div className="rounded-2xl bg-gradient-to-br from-slate-900 to-[#1A365D] text-white p-3.5 space-y-2 border border-[#D4AF37]/40">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-blue-200">المتبقي قبل التسليم:</span>
                  <span className="dir-ltr">{formatAmountEn(payRemainingBefore)}</span>
                </div>
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-emerald-300">المبلغ المخصوم الآن:</span>
                  <span className="text-emerald-300 dir-ltr">
                    - {formatAmountEn(parsedPayAmount)}
                  </span>
                </div>
                <div className="border-t border-white/15 pt-2 flex items-center justify-between text-sm font-black">
                  <span className="text-[#D4AF37]">
                    {payRemainingAfter < 0 ? 'الرصيد الجديد (دائن له):' : 'الباقي الجديد بعد الخصم:'}
                  </span>
                  <span className="dir-ltr">
                    {payRemainingAfter === 0
                      ? 'مسدّد بالكامل 0 ر.ي'
                      : formatAmountEn(Math.abs(payRemainingAfter))}
                  </span>
                </div>
              </div>

              {/* Overpayment Warning */}
              {isOverpayment && (
                <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 p-2.5 flex items-start gap-2 text-amber-800 dark:text-amber-200 text-[11px] font-bold">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 mt-0.5" />
                  <span>
                    تنبيه: المبلغ المدخل أكبر من المتبقي المستحق؛ سيتم تسجيل الفارق (
                    {formatAmountEn(Math.abs(payRemainingAfter))}) كرصيد دائن لصالح {payTarget.name}.
                  </span>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  disabled={submittingPayment || parsedPayAmount <= 0}
                  className="flex-1 min-h-[44px] rounded-2xl bg-gradient-to-r from-[#10B981] to-[#059669] disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold flex items-center justify-center gap-1.5 shadow-md"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{submittingPayment ? 'جاري الحفظ والخصم...' : 'تأكيد التسليم وإصدار السند'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPayTarget(null)}
                  className="px-4 min-h-[44px] rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-extrabold"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 2: سجل التسليمات لحساب محدد */}
      {/* =================================================================== */}
      {historyTarget && (
        <div
          dir="rtl"
          className="fixed inset-0 z-[74] flex items-center justify-center bg-black/65 p-3 safe-top safe-bottom overflow-y-auto"
        >
          <div className="w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#1A365D] dark:border-blue-500/40 shadow-2xl overflow-hidden my-auto max-h-[92dvh] flex flex-col">
            <div className="royal-header-3d px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white min-w-0">
                <History className="w-5 h-5 text-[#D4AF37] shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-extrabold truncate">سجل التسليمات — {historyTarget.name}</h3>
                  <p className="text-[11px] font-bold text-blue-200 truncate">
                    إجمالي المسلّم: {formatAmountEn(historyTarget.totalDelivered, hideNumbers)} • المتبقي:{' '}
                    {formatAmountEn(historyTarget.remainingBalance, hideNumbers)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Export / Share Full Statement Toolbar */}
            <div className="px-4 pt-3 pb-2 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() =>
                  openWhatsAppShare(
                    historyTarget.phone,
                    buildAccountReportShareText(historyTarget, appBrandTitle)
                  )
                }
                className="flex-1 min-h-[36px] px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1"
              >
                <Send className="w-3.5 h-3.5" />
                <span>تقرير واتساب</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  openSmsShare(
                    historyTarget.phone,
                    buildAccountReportShareText(historyTarget, appBrandTitle)
                  )
                }
                className="min-h-[36px] px-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>SMS</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportAccountStatementPdf(historyTarget)}
                disabled={busyExport}
                className="flex-1 min-h-[36px] px-2.5 rounded-xl bg-[#1A365D] hover:bg-[#163269] text-white text-[11px] font-extrabold flex items-center justify-center gap-1"
              >
                <FileDown className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>كشف PDF</span>
              </button>
            </div>

            <div className="p-4 space-y-2.5 overflow-y-auto flex-1">
              {historyTarget.receipts.length === 0 ? (
                <div className="py-10 text-center text-slate-400">
                  <Receipt className="w-10 h-10 mx-auto mb-2 opacity-40" />
                  <p className="text-xs font-bold">لا توجد تسليمات مسجّلة لهذا الحساب حتى الآن.</p>
                </div>
              ) : (
                historyTarget.receipts.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/70 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-[#1A365D] dark:text-amber-300">
                        سند #{r.receiptNo}
                      </span>
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-xs font-black dir-ltr">
                        - {formatAmountEn(r.amountPaid, hideNumbers)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                      <span>{formatDateTimeAr(r.createdAt)}</span>
                      <span className="inline-flex items-center gap-1">
                        <CreditCard className="w-3 h-3" />
                        {paymentMethodLabel(r.paymentMethod)} • المستلم: {r.receivedByName}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px] font-bold pt-1">
                      <div className="rounded-lg bg-white dark:bg-slate-900 px-2 py-1 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-slate-400">قبل التسليم: </span>
                        <span className="text-slate-700 dark:text-slate-200 dir-ltr">
                          {formatAmountEn(r.previousBalance, hideNumbers)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white dark:bg-slate-900 px-2 py-1 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-slate-400">بعد الخصم: </span>
                        <span className="text-slate-900 dark:text-white font-black dir-ltr">
                          {formatAmountEn(r.newRemainingBalance, hideNumbers)}
                        </span>
                      </div>
                    </div>
                    {r.note && (
                      <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-white/70 dark:bg-slate-900/60 rounded-lg px-2 py-1">
                        ملاحظة: {r.note}
                      </p>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                      <button
                        type="button"
                        onClick={() => setActiveReceipt(r)}
                        className="px-2.5 py-1 rounded-lg bg-[#1A365D] text-white text-[10px] font-extrabold"
                      >
                        عرض / إرسال السند
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 3: بطاقة «سند قبض وتقرير الرصيد» الفورية */}
      {/* =================================================================== */}
      {activeReceipt && (
        <ReceiptCardModal
          receipt={activeReceipt}
          appTitle={appBrandTitle}
          hideNumbers={hideNumbers}
          busyExport={busyExport}
          onClose={() => setActiveReceipt(null)}
          onExportPdf={() => void handleExportReceiptPdf(activeReceipt)}
          onCopy={() =>
            void handleCopyText(
              buildReceiptShareText(activeReceipt, appBrandTitle),
              'تم نسخ نص سند القبض بنجاح'
            )
          }
        />
      )}

      <ExportPreviewModal result={exportPreview} onClose={() => setExportPreview(null)} />
    </div>
  );
};

// =========================================================================
// REUSABLE INSTANT RECEIPT CARD MODAL
// =========================================================================
interface ReceiptCardModalProps {
  receipt: PaymentReceiptDoc;
  appTitle: string;
  hideNumbers: boolean;
  busyExport: boolean;
  onClose: () => void;
  onExportPdf: () => void;
  onCopy: () => void;
}

const ReceiptCardModal: React.FC<ReceiptCardModalProps> = ({
  receipt,
  appTitle,
  hideNumbers,
  busyExport,
  onClose,
  onExportPdf,
  onCopy,
}) => {
  const shareText = buildReceiptShareText(receipt, appTitle);
  const isSettled = receipt.newRemainingBalance === 0;
  const isCredit = receipt.newRemainingBalance < 0;

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-[78] flex items-center justify-center bg-black/70 p-3 safe-top safe-bottom overflow-y-auto"
    >
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#D4AF37] shadow-2xl overflow-hidden my-auto max-h-[92dvh] flex flex-col">
        {/* Royal Gold/Navy Receipt Header */}
        <div className="bg-gradient-to-br from-[#0F172A] via-[#1A365D] to-[#163269] text-white px-4 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black truncate">سند قبض وتقرير الرصيد</h3>
              <p className="text-[11px] font-bold text-[#D4AF37] truncate">
                رقم السند: {receipt.receiptNo}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-3 space-y-1.5 text-xs font-bold">
            <div className="flex justify-between">
              <span className="text-slate-500">الحساب:</span>
              <span className="text-slate-900 dark:text-white font-extrabold">
                {receipt.userName} ({receipt.userRole === 'agent' ? 'وكيل' : 'عميل'})
              </span>
            </div>
            {receipt.userPhone && (
              <div className="flex justify-between">
                <span className="text-slate-500">الهاتف:</span>
                <span className="text-slate-800 dark:text-slate-200 dir-ltr">{receipt.userPhone}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-500">التاريخ والوقت:</span>
              <span className="text-slate-800 dark:text-slate-200">{formatDateTimeAr(receipt.createdAt)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">طريقة التسليم:</span>
              <span className="text-slate-800 dark:text-slate-200">
                {paymentMethodLabel(receipt.paymentMethod)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">المستلم:</span>
              <span className="text-slate-800 dark:text-slate-200">{receipt.receivedByName}</span>
            </div>
            {receipt.note && (
              <div className="flex justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-700">
                <span className="text-slate-500 shrink-0">ملاحظة:</span>
                <span className="text-slate-800 dark:text-slate-200 text-left">{receipt.note}</span>
              </div>
            )}
          </div>

          {/* Highlighted Financial Breakdown */}
          <div className="rounded-2xl bg-gradient-to-br from-[#0F172A] to-[#1A365D] text-white p-3.5 space-y-2 border border-[#D4AF37]/40">
            <div className="flex justify-between text-xs font-bold">
              <span className="text-blue-200">الرصيد قبل التسليم:</span>
              <span className="dir-ltr">{formatAmountEn(receipt.previousBalance, hideNumbers)}</span>
            </div>
            <div className="flex justify-between text-sm font-black text-emerald-300">
              <span>المبلغ المسلّم (تم خصمه):</span>
              <span className="dir-ltr">- {formatAmountEn(receipt.amountPaid, hideNumbers)}</span>
            </div>
            <div className="border-t border-white/15 pt-2 flex justify-between text-sm font-black">
              <span className="text-[#D4AF37]">
                {isSettled ? 'الحالة النهائية:' : isCredit ? 'رصيد دائن (له):' : 'المتبقي بعد الخصم:'}
              </span>
              <span className="dir-ltr">
                {isSettled
                  ? 'مسدّد بالكامل 0 ر.ي'
                  : formatAmountEn(Math.abs(receipt.newRemainingBalance), hideNumbers)}
              </span>
            </div>
          </div>

          {/* 4 Instant Share / Export Buttons */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => openWhatsAppShare(receipt.userPhone, shareText)}
              className="min-h-[42px] rounded-xl bg-[#25D366] hover:brightness-95 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm"
            >
              <Send className="w-4 h-4" />
              <span>إرسال واتساب</span>
            </button>

            <button
              type="button"
              onClick={() => openSmsShare(receipt.userPhone, shareText)}
              className="min-h-[42px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm"
            >
              <MessageSquare className="w-4 h-4" />
              <span>إرسال SMS</span>
            </button>

            <button
              type="button"
              onClick={onExportPdf}
              disabled={busyExport}
              className="min-h-[42px] rounded-xl bg-[#1A365D] hover:bg-[#163269] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm"
            >
              <FileDown className="w-4 h-4 text-[#D4AF37]" />
              <span>{busyExport ? 'جاري التجهيز...' : 'تصدير PDF'}</span>
            </button>

            <button
              type="button"
              onClick={onCopy}
              className="min-h-[42px] rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <ClipboardCopy className="w-4 h-4" />
              <span>نسخ التقرير</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
