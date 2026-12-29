import React, { useMemo, useState } from 'react';
import {
  Calendar,
  Edit3,
  Eye,
  FileDown,
  ImageDown,
  MessageSquare,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Send,
  ShoppingCart,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { normalizeDigits } from '../lib/firebase';
import { useDebounce } from '../hooks/useDebounce';
import { useFeedback } from '../lib/feedback';
import {
  exportAsArabicPDF,
  exportAsHDImage,
  openSmsShare,
  openWhatsAppShare,
  printRoyalDocument,
  type ExportShareResult,
  type PrintableDocumentPayload,
} from '../lib/exportUtils';
import { ContactPickerButton } from './ContactPickerButton';
import { ExportPreviewModal } from './ExportPreviewModal';
import { WholesaleInvoiceModal } from './WholesaleInvoiceModal';
import {
  formatCount,
  formatDateTimeAr,
  formatYER,
  getPackageThemeStyle,
  SUPER_ADMIN_CONFIG,
  TAIBAH_ASSETS,
  type AppRoute,
  type AppSettingsDoc,
  type SaleDoc,
} from '../types/taibah';
import {
  buildSalesListDenominationBreakdown,
  buildSingleSaleBreakdown,
  formatDenominationFormula,
  formatNumEn,
  getBuyerPriceTierLabel,
  getBuyerRoleArabicLabel,
  toPrintableBreakdownItems,
} from '../utils/salesBreakdown';

interface SalesListScreenProps {
  hideNumbers: boolean;
  onNavigate: (route: AppRoute) => void;
}

type DateFilter = 'all' | 'today' | 'yesterday' | 'range';
type TypeFilter = 'all' | 'direct' | 'wholesale';

function buildSaleShareText(sale: SaleDoc, appSettings?: Partial<AppSettingsDoc>): string {
  const typeLabel =
    sale.saleType === 'direct'
      ? 'فاتورة بيع مباشر'
      : sale.saleType === 'electronic_wholesale'
        ? 'فاتورة بيع جملة إلكترونية'
        : 'فاتورة كروت ورقية';
  const breakdown = buildSingleSaleBreakdown(sale, appSettings);
  const buyerRoleText = getBuyerRoleArabicLabel(sale.buyerRole, sale.saleType);
  const tierText = getBuyerPriceTierLabel(sale.buyerRole, sale.saleType, sale.discountRate);
  const lines = [
    `📶 شبكة طيبة نت اللاسلكية (TAIBAH NET)`,
    `📄 ${typeLabel} — رقم: ${sale.invoiceNumber || sale.id.slice(-6)}`,
    `👤 المستلم: ${sale.buyerName}${sale.buyerPhone ? ` (${sale.buyerPhone})` : ''}`,
    `🏷 نوع المشتري: ${buyerRoleText} — ${tierText}`,
    `🗓 التاريخ: ${formatDateTimeAr(sale.createdAt)}`,
    `────────────────────`,
    `📊 تفصيل الفئات المباعة (العدد × سعر الفئة = الإجمالي):`,
  ];
  if (breakdown.length > 0) {
    for (const b of breakdown) {
      lines.push(`• ${b.fullLineText}`);
    }
  }
  if (sale.items && sale.items.length > 0) {
    for (const item of sale.items) {
      if (item.cardNumbers && item.cardNumbers.length > 0) {
        lines.push(`🔑 أرقام ${item.packageLabel} (المُسلّم ${item.delivered}/${item.quantity}): ${item.cardNumbers.join(' ، ')}`);
      }
    }
  } else if (sale.cardNumbers && sale.cardNumbers.length > 0) {
    lines.push(`🔑 أرقام الكروت:\n${sale.cardNumbers.join('\n')}`);
  }
  lines.push(`────────────────────`);
  lines.push(`📦 إجمالي الكروت: ${formatNumEn(sale.totalCards)} | المُسلّم: ${formatNumEn(sale.deliveredCards)}`);
  lines.push(`💰 الإجمالي: ${formatNumEn(sale.totalAmount)} ر.ي`);
  lines.push(`✅ المدفوع: ${formatNumEn(sale.paidAmount)} ر.ي | ⏳ المتبقي: ${formatNumEn(sale.remainingAmount)} ر.ي`);
  lines.push(`📞 ${SUPER_ADMIN_CONFIG.developerCredit}`);
  return lines.join('\n');
}

function buildSalePrintablePayload(
  sale: SaleDoc,
  appSettings?: Partial<AppSettingsDoc>
): PrintableDocumentPayload {
  const typeLabel =
    sale.saleType === 'direct'
      ? 'فاتورة بيع مباشر'
      : sale.saleType === 'electronic_wholesale'
        ? 'فاتورة بيع جملة (إلكترونية)'
        : 'فاتورة كروت ورقية';
  const breakdown = buildSingleSaleBreakdown(sale, appSettings);
  const buyerRoleText = getBuyerRoleArabicLabel(sale.buyerRole, sale.saleType);
  const tierText = getBuyerPriceTierLabel(sale.buyerRole, sale.saleType, sale.discountRate);

  const rows =
    sale.items && sale.items.length > 0
      ? sale.items.map((item) => {
          const unit =
            item.unitPrice ||
            (sale.saleType === 'direct'
              ? item.price
              : Math.round((item.price * (sale.discountRate || 100)) / 100));
          return [
            item.packageLabel,
            formatNumEn(item.quantity),
            formatNumEn(item.delivered),
            formatNumEn(item.returned || 0),
            formatDenominationFormula(item.quantity, unit, unit * item.quantity),
          ];
        })
      : [
          [
            typeLabel,
            formatNumEn(sale.totalCards),
            formatNumEn(sale.deliveredCards),
            formatNumEn(sale.returnedCards || 0),
            `${formatNumEn(sale.totalAmount)} ر.ي`,
          ],
        ];

  return {
    title: typeLabel,
    subtitle: `رقم الفاتورة: ${sale.invoiceNumber || sale.id.slice(-6)}`,
    metaRows: [
      { label: 'اسم المستلم / العميل', value: sale.buyerName },
      { label: 'نوع الحساب / التسعير', value: `${buyerRoleText} — ${tierText}` },
      { label: 'رقم الهاتف', value: sale.buyerPhone || 'غير مسجل' },
      { label: 'التاريخ والوقت', value: formatDateTimeAr(sale.createdAt) },
      {
        label: 'طريقة الدفع',
        value:
          sale.paymentMethod === 'cash'
            ? 'نقداً (مدفوع بالكامل)'
            : sale.paymentMethod === 'credit'
              ? 'آجل (على الحساب)'
              : 'دفع جزئي',
      },
    ],
    tableHeaders: ['الفئة / الباقة', 'العدد', 'المُسلّم', 'المرتجع', 'تفصيل الحساب (العدد × السعر = الإجمالي)'],
    tableRows: rows,
    breakdownTitle: `تفصيل الفئات المباعة — ${buyerRoleText} (العدد × سعر الفئة = الإجمالي)`,
    breakdownItems: toPrintableBreakdownItems(breakdown),
    summaryRows: [
      { label: 'إجمالي الكروت', value: `${formatNumEn(sale.totalCards)} كرت` },
      { label: 'الكروت المُسلّمة', value: `${formatNumEn(sale.deliveredCards)} كرت` },
      { label: 'المبلغ المدفوع', value: `${formatNumEn(sale.paidAmount)} ر.ي` },
      { label: 'المبلغ المتبقي', value: `${formatNumEn(sale.remainingAmount)} ر.ي` },
      { label: 'الإجمالي النهائي', value: `${formatNumEn(sale.totalAmount)} ر.ي`, highlight: true },
    ],
    extraSectionTitle: 'أرقام الكروت الإلكترونية المسحوبة',
    extraLines: sale.cardNumbers || [],
    fileName: `فاتورة_${sale.invoiceNumber || sale.id.slice(-6)}`,
    sharePhone: sale.buyerPhone,
    shareText: buildSaleShareText(sale, appSettings),
  };
}

export const SalesListScreen: React.FC<SalesListScreenProps> = ({ hideNumbers, onNavigate }) => {
  const {
    profile,
    sales,
    appSettings,
    hasMoreSales,
    loadMoreSales,
    updateSaleRecord,
    deleteSaleRecord,
    deliverPartialCards,
    processSaleReturn,
  } = useFirebase();
  const { notifySuccess, notifyError } = useFeedback();

  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebounce(searchTerm, 180);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Modals
  const [selectedSale, setSelectedSale] = useState<SaleDoc | null>(null);
  const [invoiceModalSale, setInvoiceModalSale] = useState<SaleDoc | null>(null);
  const [exportPreview, setExportPreview] = useState<ExportShareResult | null>(null);
  const [editingSale, setEditingSale] = useState<SaleDoc | null>(null);
  const [editBuyerName, setEditBuyerName] = useState('');
  const [editBuyerPhone, setEditBuyerPhone] = useState('');
  const [editPaidAmount, setEditPaidAmount] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SaleDoc | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(45);

  const filteredSales = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;

    return sales.filter((s) => {
      if (typeFilter === 'direct' && s.saleType !== 'direct') return false;
      if (typeFilter === 'wholesale' && s.saleType === 'direct') return false;

      const ts = s.createdAt?.toMillis?.() ?? Date.now();
      if (dateFilter === 'today' && ts < startOfToday) return false;
      if (dateFilter === 'yesterday' && (ts < startOfYesterday || ts >= startOfToday)) return false;
      if (dateFilter === 'range') {
        if (fromDate) {
          const fromMs = new Date(`${fromDate}T00:00:00`).getTime();
          if (ts < fromMs) return false;
        }
        if (toDate) {
          const toMs = new Date(`${toDate}T23:59:59.999`).getTime();
          if (ts > toMs) return false;
        }
      }

      if (debouncedSearchTerm.trim()) {
        const q = debouncedSearchTerm.trim().toLowerCase();
        const match =
          s.buyerName.toLowerCase().includes(q) ||
          (s.buyerPhone || '').includes(q) ||
          (s.invoiceNumber || '').toLowerCase().includes(q) ||
          (s.notes || '').toLowerCase().includes(q);
        if (!match) return false;
      }

      return true;
    });
  }, [sales, typeFilter, dateFilter, fromDate, toDate, debouncedSearchTerm]);

  const totalSoldCards = useMemo(
    () => filteredSales.reduce((acc, s) => acc + (Number(s.totalCards) || 0), 0),
    [filteredSales]
  );
  const totalRevenue = useMemo(
    () => filteredSales.reduce((acc, s) => acc + (Number(s.totalAmount) || 0), 0),
    [filteredSales]
  );
  const filteredBreakdown = useMemo(
    () => buildSalesListDenominationBreakdown(filteredSales, appSettings),
    [filteredSales, appSettings]
  );

  const openEditModal = (sale: SaleDoc) => {
    setEditingSale(sale);
    setEditBuyerName(sale.buyerName);
    setEditBuyerPhone(sale.buyerPhone || '');
    setEditPaidAmount(String(sale.paidAmount));
    setEditNotes(sale.notes || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSale) return;
    setBusyAction(true);
    try {
      const paid = Math.max(0, Math.min(editingSale.totalAmount, Number(editPaidAmount) || 0));
      const remaining = Math.max(0, editingSale.totalAmount - paid);
      const expectedProfit = Number(editingSale.expectedProfit) || 0;
      const realizedProfit =
        editingSale.totalAmount > 0
          ? Math.round((expectedProfit * paid) / editingSale.totalAmount)
          : 0;
      await updateSaleRecord(editingSale.id, {
        buyerName: editBuyerName.trim() || editingSale.buyerName,
        buyerPhone: editBuyerPhone.trim(),
        paidAmount: paid,
        remainingAmount: remaining,
        realizedProfit,
        paymentMethod: remaining === 0 ? 'cash' : paid === 0 ? 'credit' : 'partial',
        status: remaining === 0 && editingSale.deliveredCards >= editingSale.totalCards ? 'completed' : 'partial',
        notes: editNotes.trim(),
      });
      setEditingSale(null);
    } finally {
      setBusyAction(false);
    }
  };

  const getTopStripeColor = (sale: SaleDoc) => {
    if (sale.saleType === 'direct') return 'bg-gradient-to-l from-emerald-500 to-green-600';
    if (sale.saleType === 'electronic_wholesale') return 'bg-gradient-to-l from-orange-500 to-amber-500';
    return 'bg-gradient-to-l from-blue-600 to-[#1A365D]';
  };

  const getTypeBadge = (sale: SaleDoc) => {
    if (sale.saleType === 'direct') {
      return { label: 'بيع مباشر', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300' };
    }
    if (sale.saleType === 'electronic_wholesale') {
      return { label: 'جملة إلكترونية', cls: 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-300' };
    }
    return { label: 'فاتورة ورقية', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-300' };
  };

  return (
    <div className="space-y-3 safe-bottom-clear">
      {/* Royal Hero Card (Cart right, Title + Total Cards center, Official Logo left) */}
      <div className="royal-header-3d rounded-3xl border-[1.5px] border-[#2563EB]/70 p-4 shadow-xl flex items-center justify-between gap-3">
        <div className="w-12 h-12 rounded-2xl bg-white/15 border border-blue-300/60 flex items-center justify-center text-blue-100 shrink-0 shadow">
          <ShoppingCart className="w-6 h-6" />
        </div>

        <div className="flex-1 min-w-0 text-center">
          <h2 className="text-base sm:text-lg font-extrabold text-white truncate">
            المبيعات والتقارير المالية
          </h2>
          <div className="mt-1 flex items-center justify-center gap-3 text-xs font-extrabold text-blue-100 tabular-nums">
            <span>إجمالي الكروت: {formatCount(totalSoldCards, hideNumbers)}</span>
            <span>•</span>
            <span>الإجمالي: {formatYER(totalRevenue, hideNumbers)}</span>
          </div>
        </div>

        <div className="w-12 h-12 rounded-full p-0.5 bg-gradient-to-tr from-[#0F2147] via-[#60A5FA] to-[#1D4ED8] shrink-0 shadow-lg">
          <div className="w-full h-full rounded-full bg-[#061124] p-0.5 flex items-center justify-center overflow-hidden">
            <img
              src={TAIBAH_ASSETS.logo}
              alt="شعار شبكة طيبة نت"
              className="w-full h-full rounded-full object-contain"
            />
          </div>
        </div>
      </div>

      {/* Wide Wholesale Button with Partial Delivery Support (Super Admin & Agent Only) */}
      {(profile?.role === 'super_admin' || profile?.role === 'agent') && (
        <button
          type="button"
          onClick={() => onNavigate('electronic_cards')}
          className="w-full min-h-[48px] rounded-2xl bg-gradient-to-b from-[#1D4ED8] via-[#163269] to-[#0F2147] hover:from-[#2563EB] hover:to-[#0F2147] border-[1.5px] border-[#2563EB] text-white font-extrabold text-sm shadow-lg active:scale-[0.99] transition-all flex items-center justify-center gap-2 px-4"
        >
          <Plus className="w-5 h-5" />
          <span>+ بيع الجملة (مع دعم التسليم على دفعات)</span>
        </button>
      )}

      {/* Date Filter Bar */}
      <div className="grid grid-cols-4 gap-1.5 bg-white dark:bg-slate-900 p-1.5 rounded-2xl border-[1.5px] border-[#163269]/60 dark:border-blue-500/40 shadow-sm">
        {(
          [
            { id: 'all', label: 'كل المبيعات' },
            { id: 'today', label: 'اليوم' },
            { id: 'yesterday', label: 'أمس' },
            { id: 'range', label: 'فترة / بحث' },
          ] as Array<{ id: DateFilter; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              setDateFilter(tab.id);
              setVisibleLimit(45);
            }}
            className={`min-h-[38px] rounded-xl text-xs font-extrabold transition-all ${
              dateFilter === tab.id
                ? 'bg-[#0F2147] text-white border border-[#2563EB] shadow'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Type Filter Bar */}
      <div className="grid grid-cols-3 gap-1.5">
        {(
          [
            { id: 'all', label: 'الكل' },
            { id: 'direct', label: 'البيع المباشر' },
            { id: 'wholesale', label: 'بيع الجملة' },
          ] as Array<{ id: TypeFilter; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTypeFilter(t.id);
              setVisibleLimit(45);
            }}
            className={`min-h-[38px] rounded-xl border text-xs font-extrabold transition-all ${
              typeFilter === t.id
                ? 'bg-[#1D4ED8] text-white border-[#1D4ED8] shadow'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Search & Custom Date Range (visible when range selected or always searchable) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2.5">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            dir="auto"
            enterKeyHint="search"
            data-lpignore="true"
            data-form-type="other"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="بحث باسم العميل، رقم الهاتف، أو رقم الفاتورة..."
            className="w-full min-h-[42px] rounded-xl border-[1.5px] border-[#163269]/65 dark:border-blue-500/50 bg-slate-50 dark:bg-slate-800 pr-9 pl-3 text-base sm:text-sm font-extrabold shadow-xs focus:border-[#2563EB] focus:outline-none"
          />
        </div>
        {dateFilter === 'range' && (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 mb-1 flex items-center gap-1">
                <Calendar className="w-3 h-3" /> من تاريخ
              </label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border-[1.5px] border-[#163269]/55 dark:border-blue-500/45 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-extrabold shadow-xs focus:border-[#2563EB] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 mb-1 flex items-center gap-1">
                <Calendar className="w-3 h-3" /> إلى تاريخ
              </label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border-[1.5px] border-[#163269]/55 dark:border-blue-500/45 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-extrabold shadow-xs focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {/* Aggregated Per-Denomination Breakdown Strip across Filtered Sales */}
      {filteredBreakdown.length > 0 && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/65 dark:border-blue-500/40 p-3 shadow-sm space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold text-[#0F2147] dark:text-blue-200">
              تفصيل الفئات المباعة (العدد × سعر الفئة = الإجمالي)
            </span>
            <span className="text-[10px] font-extrabold text-slate-500 tabular-nums">
              {filteredBreakdown.length} فئة
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredBreakdown.map((b) => (
              <div
                key={b.key}
                className="py-1.5 flex items-center justify-between gap-2 text-[11px] font-extrabold tabular-nums"
              >
                <span className="text-slate-700 dark:text-slate-200 truncate">
                  فئة {formatNumEn(b.denomination)} ريال ({b.buyerRoleLabel})
                </span>
                <span className="text-[#0F2147] dark:text-blue-200 shrink-0 whitespace-nowrap">
                  {hideNumbers ? '••••' : b.formulaText}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multi-Colored Top-Striped White Sale Cards */}
      {filteredSales.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/55 dark:border-blue-500/40 p-8 text-center shadow-sm">
          <ShoppingCart className="w-10 h-10 mx-auto text-[#1D4ED8] mb-2" />
          <h3 className="text-sm font-extrabold">لا توجد عمليات بيع مسجلة حالياً (0)</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            ابدأ من شاشة البيع المباشر أو بيع الجملة لتظهر العمليات هنا لحظياً من السحابة.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredSales.slice(0, visibleLimit).map((sale) => {
            const badge = getTypeBadge(sale);
            const isDirect = sale.saleType === 'direct';
            const primaryItem = sale.items?.[0];
            const denomPrice = primaryItem?.price || sale.totalAmount || 100;
            const pkgTheme = getPackageThemeStyle(denomPrice);
            const primaryCard =
              sale.cardNumbers?.[0] || primaryItem?.cardNumbers?.[0] || sale.invoiceNumber || '—';
            const extraCardsCount = Math.max(0, (sale.cardNumbers?.length || 1) - 1);
            const directStatusText =
              sale.status === 'returned'
                ? 'مرتجع'
                : sale.status === 'cancelled'
                  ? 'ملغي'
                  : 'مباع / مفعل';

            if (isDirect) {
              return (
                <div
                  key={sale.id}
                  className={`royal-card-frame rounded-2xl bg-white dark:bg-slate-900 border-2 ${pkgTheme.border} overflow-hidden`}
                >
                  {/* Color-coded Denomination Header Bar with Large Card Number + Status */}
                  <div
                    className={`bg-gradient-to-l ${pkgTheme.headerBg} px-3.5 py-2.5 flex items-center justify-between gap-2`}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span
                        dir="ltr"
                        className="font-mono text-sm sm:text-base font-extrabold text-white tracking-wider drop-shadow truncate"
                      >
                        {hideNumbers ? '••••••••' : primaryCard}
                      </span>
                      {extraCardsCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-md bg-black/25 border border-white/30 text-[10px] font-extrabold text-[#FDE68A] shrink-0 tabular-nums">
                          +{extraCardsCount}
                        </span>
                      )}
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full bg-white/95 text-[#0F172A] text-[10px] font-extrabold shrink-0 shadow-xs">
                      {directStatusText}
                    </span>
                  </div>

                  {/* Direct Sale Card Body */}
                  <div className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                            {sale.buyerName}
                          </span>
                          <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </div>
                        <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          {sale.buyerPhone || 'بدون هاتف'} · {formatDateTimeAr(sale.createdAt)}
                        </div>
                      </div>
                      <div className="text-left shrink-0">
                        <div className={`text-sm font-extrabold tabular-nums ${pkgTheme.textAccent}`}>
                          {formatYER(sale.totalAmount, hideNumbers)}
                        </div>
                        <div className="text-[10px] font-bold text-slate-500 tabular-nums">
                          {primaryItem?.packageLabel || `فئة ${denomPrice} ريال`} ({formatCount(sale.totalCards, hideNumbers)} كرت)
                        </div>
                      </div>
                    </div>

                    {/* Crisp Bottom Action Boxes */}
                    <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => setSelectedSale(sale)}
                        className="min-h-[38px] rounded-xl bg-[#0F2147] hover:bg-[#163269] border border-[#2563EB] text-white text-xs font-extrabold flex items-center justify-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5 text-blue-200" />
                        <span>التفاصيل</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(sale)}
                        className="min-h-[38px] rounded-xl bg-blue-50 dark:bg-blue-950/40 border-[1.5px] border-[#1D4ED8]/70 text-[#0F2147] dark:text-blue-200 text-xs font-extrabold flex items-center justify-center gap-1"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>تعديل</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(sale)}
                        className="min-h-[38px] rounded-xl bg-red-50 dark:bg-red-950/40 border-[1.5px] border-red-400 dark:border-red-700 text-red-700 dark:text-red-400 text-xs font-extrabold flex items-center justify-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={sale.id}
                className="royal-card-frame rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 overflow-hidden"
              >
                {/* Colored top stripe */}
                <div className={`h-2 w-full ${getTopStripeColor(sale)}`} />

                <div className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                          {sale.buyerName}
                        </span>
                        <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        {sale.invoiceNumber || sale.id.slice(-6)} · {sale.buyerPhone || 'بدون هاتف'} ·{' '}
                        {formatDateTimeAr(sale.createdAt)}
                      </div>
                    </div>

                    <div className="text-left shrink-0">
                      <div className="text-sm font-extrabold text-[#1A365D] dark:text-[#FDE68A] tabular-nums">
                        {formatYER(sale.totalAmount, hideNumbers)}
                      </div>
                      <div className="text-[10px] font-bold text-slate-500 tabular-nums">
                        {formatCount(sale.totalCards, hideNumbers)} كرت (مُسلّم {formatCount(sale.deliveredCards, hideNumbers)})
                      </div>
                    </div>
                  </div>

                  {/* Per-Denomination Breakdown inside Sale Card */}
                  {sale.items && sale.items.length > 0 && (
                    <div className="rounded-xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200 dark:border-blue-800 px-2.5 py-1.5 space-y-1">
                      {buildSingleSaleBreakdown(sale, appSettings).map((b) => (
                        <div
                          key={b.key}
                          className="flex items-center justify-between gap-2 text-[11px] font-extrabold tabular-nums"
                        >
                          <span className="text-slate-700 dark:text-slate-200 truncate">
                            فئة {formatNumEn(b.denomination)} ريال ({b.buyerRoleLabel})
                          </span>
                          <span className="text-[#0F2147] dark:text-blue-200 shrink-0 whitespace-nowrap">
                            {hideNumbers ? '••••' : b.formulaText}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Financial mini-bar */}
                  <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 p-2 text-center text-[11px] font-extrabold tabular-nums">
                    <div className="text-emerald-700 dark:text-emerald-400">
                      المدفوع: {formatYER(sale.paidAmount, hideNumbers)}
                    </div>
                    <div className={sale.remainingAmount > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-500'}>
                      المتبقي: {formatYER(sale.remainingAmount, hideNumbers)}
                    </div>
                    <div className="text-[#0F2147] dark:text-blue-200">
                      {sale.deliveredCards < sale.totalCards ? 'تسليم جزئي' : 'مكتملة ✅'}
                    </div>
                  </div>

                  {/* Action Buttons: Details & Share / Edit / Delete */}
                  <div className="grid grid-cols-3 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setSelectedSale(sale)}
                      className="min-h-[38px] rounded-xl bg-[#0F2147] hover:bg-[#163269] border border-[#2563EB] text-white text-xs font-extrabold flex items-center justify-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5 text-blue-200" />
                      <span>التفاصيل والمشاركة</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(sale)}
                      className="min-h-[38px] rounded-xl bg-blue-50 dark:bg-blue-950/40 border-[1.5px] border-[#1D4ED8]/70 text-[#0F2147] dark:text-blue-200 text-xs font-extrabold flex items-center justify-center gap-1"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>تعديل</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(sale)}
                      className="min-h-[38px] rounded-xl bg-red-50 dark:bg-red-950/40 border-[1.5px] border-red-400 dark:border-red-700 text-red-700 dark:text-red-400 text-xs font-extrabold flex items-center justify-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>حذف</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {filteredSales.length > visibleLimit && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 45)}
              className="w-full min-h-[44px] rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] text-[#0F2147] dark:text-blue-200 text-xs font-extrabold shadow-sm hover:bg-blue-50 dark:hover:bg-slate-800 transition-colors"
            >
              عرض المزيد ({formatNumEn(filteredSales.length - visibleLimit)} فاتورة إضافية)
            </button>
          )}

          {hasMoreSales && filteredSales.length <= visibleLimit && (
            <button
              type="button"
              onClick={loadMoreSales}
              className="w-full min-h-[44px] rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] text-[#0F2147] dark:text-blue-200 text-xs font-extrabold shadow-sm hover:bg-blue-50 dark:hover:bg-slate-800 transition-colors"
            >
              تحميل المزيد من المبيعات...
            </button>
          )}
        </div>
      )}

      {/* DETAILS, PARTIAL DELIVERY, RETURNS & FULL SHARE/EXPORT MODAL */}
      {selectedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 overflow-y-auto">
          <div className="w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 shadow-2xl overflow-hidden my-auto max-h-[92dvh] flex flex-col">
            <div className="royal-header-3d px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-[#061124] p-0.5 border border-blue-300/70 shrink-0 overflow-hidden">
                  <img
                    src={TAIBAH_ASSETS.logo}
                    alt="شعار طيبة نت"
                    className="w-full h-full rounded-full object-contain"
                  />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-white">
                    تفاصيل الفاتورة {selectedSale.invoiceNumber || selectedSale.id.slice(-6)}
                  </h3>
                  <p className="text-[11px] font-bold text-[#FDE68A]">{selectedSale.buyerName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSale(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {/* Items & Partial Delivery / Return controls */}
              {selectedSale.items && selectedSale.items.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-extrabold text-[#1A365D] dark:text-[#FDE68A]">
                    تفاصيل الباقات والتسليم على دفعات
                  </h4>
                  {selectedSale.items.map((item) => {
                    const remainingToDeliver = Math.max(0, item.quantity - item.delivered - (item.returned || 0));
                    return (
                      <div
                        key={item.packageId}
                        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between text-xs font-extrabold">
                          <span>{item.packageLabel}</span>
                          <span className="tabular-nums text-[#1A365D] dark:text-[#FDE68A]">
                            العدد: {item.quantity} | مُسلّم: {item.delivered} | مرتجع: {item.returned || 0}
                          </span>
                        </div>
                        <div className="text-[11px] font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatDenominationFormula(
                            item.quantity,
                            item.unitPrice ||
                              (selectedSale.saleType === 'direct'
                                ? item.price
                                : Math.round((item.price * (selectedSale.discountRate || 100)) / 100))
                          )}{' '}
                          ({getBuyerRoleArabicLabel(selectedSale.buyerRole, selectedSale.saleType)})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {selectedSale.saleType !== 'paper_invoice' && remainingToDeliver > 0 && (
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={async () => {
                                setBusyAction(true);
                                try {
                                  const deliveredNums = await deliverPartialCards(
                                    selectedSale,
                                    item.packageId,
                                    remainingToDeliver
                                  );
                                  if (deliveredNums.length > 0) {
                                    const updatedItems = (selectedSale.items || []).map((it) =>
                                      it.packageId === item.packageId
                                        ? {
                                            ...it,
                                            delivered: (it.delivered || 0) + deliveredNums.length,
                                            cardNumbers: deliveredNums.slice(0, 200),
                                          }
                                        : it
                                    );
                                    setInvoiceModalSale({
                                      ...selectedSale,
                                      items: updatedItems,
                                      deliveredCards: (selectedSale.deliveredCards || 0) + deliveredNums.length,
                                      cardNumbers: deliveredNums.slice(0, 200),
                                    });
                                    setSelectedSale(null);
                                  }
                                } finally {
                                  setBusyAction(false);
                                }
                              }}
                              className="min-h-[34px] px-3 rounded-lg bg-emerald-600 text-white text-[11px] font-extrabold flex items-center gap-1"
                            >
                              <Truck className="w-3.5 h-3.5" />
                              تسليم الدفعة المتبقية ({remainingToDeliver})
                            </button>
                          )}
                          {item.quantity - (item.returned || 0) > 0 && (
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={async () => {
                                setBusyAction(true);
                                try {
                                  const ok = await processSaleReturn(selectedSale, item.packageId, 1);
                                  if (ok) setSelectedSale(null);
                                } finally {
                                  setBusyAction(false);
                                }
                              }}
                              className="min-h-[34px] px-3 rounded-lg bg-amber-600 text-white text-[11px] font-extrabold flex items-center gap-1"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              إرجاع 1 كرت للمخزون
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Pulled Card Numbers */}
              {selectedSale.cardNumbers && selectedSale.cardNumbers.length > 0 && (
                <div className="rounded-xl border border-dashed border-[#163269] bg-amber-50/50 dark:bg-amber-950/20 p-3">
                  <div className="text-xs font-extrabold text-[#1A365D] dark:text-[#FDE68A] mb-2">
                    أرقام الكروت ({selectedSale.cardNumbers.length})
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-40 overflow-y-auto">
                    {selectedSale.cardNumbers.map((num, i) => (
                      <div
                        key={`${num}_${i}`}
                        dir="ltr"
                        className="rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 text-center font-mono text-xs font-extrabold"
                      >
                        {num}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Share & Export Suite: WhatsApp, SMS, PDF, HD Image, Print */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    openWhatsAppShare(selectedSale.buyerPhone, buildSaleShareText(selectedSale, appSettings));
                    notifySuccess('تم فتح واتساب لإرسال الفاتورة');
                  }}
                  className="min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Send className="w-4 h-4" />
                  واتساب
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openSmsShare(selectedSale.buyerPhone, buildSaleShareText(selectedSale, appSettings));
                    notifySuccess('تم فتح الرسائل النصية SMS');
                  }}
                  className="min-h-[42px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <MessageSquare className="w-4 h-4" />
                  رسالة SMS
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await exportAsArabicPDF(buildSalePrintablePayload(selectedSale, appSettings));
                      notifySuccess('تم تجهيز الملف بنجاح ✅');
                      if (!res.sharedNatively) setExportPreview(res);
                    } catch {
                      notifyError('تعذر إنشاء ملف PDF');
                    }
                  }}
                  className="min-h-[42px] rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <FileDown className="w-4 h-4" />
                  ملف PDF
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await exportAsHDImage(buildSalePrintablePayload(selectedSale, appSettings));
                      notifySuccess('تم تجهيز الملف بنجاح ✅');
                      if (!res.sharedNatively) setExportPreview(res);
                    } catch {
                      notifyError('تعذر إنشاء الصورة');
                    }
                  }}
                  className="min-h-[42px] rounded-xl gold-btn-3d text-[#0F172A] text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <ImageDown className="w-4 h-4" />
                  صورة HD
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void printRoyalDocument(buildSalePrintablePayload(selectedSale, appSettings));
                    notifySuccess('تم تجهيز المستند للطباعة');
                  }}
                  className="col-span-2 sm:col-span-2 min-h-[42px] rounded-xl bg-[#1A365D] text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Printer className="w-4 h-4 text-[#FDE68A]" />
                  طباعة رسمية بالشعار
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EDIT SALE MODAL */}
      {editingSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#163269] p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#1A365D] dark:text-[#FDE68A]">
                تعديل الفاتورة {editingSale.invoiceNumber}
              </h3>
              <button
                type="button"
                onClick={() => setEditingSale(null)}
                className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">اسم المشتري / المستلم</label>
              <input
                type="text"
                inputMode="text"
                required
                value={editBuyerName}
                onChange={(e) => setEditBuyerName(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">رقم الهاتف</label>
              <div className="flex items-center gap-1.5">
                <input
                  type="tel"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  dir="ltr"
                  value={editBuyerPhone}
                  onChange={(e) => setEditBuyerPhone(normalizeDigits(e.target.value))}
                  onBlur={() => setEditBuyerPhone((v) => normalizeDigits(v))}
                  className="flex-1 min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold tabular-nums text-right"
                />
                <ContactPickerButton
                  onSelect={(c) => {
                    if (c.name) setEditBuyerName(c.name);
                    if (c.phone) setEditBuyerPhone(normalizeDigits(c.phone));
                  }}
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">
                المبلغ المدفوع (من أصل {editingSale.totalAmount} ر.ي)
              </label>
              <input
                type="tel"
                inputMode="numeric"
                pattern="[0-9]*"
                dir="ltr"
                value={editPaidAmount === '0' ? '' : editPaidAmount}
                placeholder="0"
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setEditPaidAmount(normalizeDigits(e.target.value).replace(/[^\d]/g, ''))}
                className="w-full min-h-[42px] rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold tabular-nums text-right focus:border-[#2563EB] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">ملاحظات</label>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-2.5 text-xs font-bold"
              />
            </div>
            <button
              type="submit"
              disabled={busyAction}
              className="w-full min-h-[44px] royal-btn-3d text-white text-sm font-extrabold rounded-xl"
            >
              {busyAction ? 'جاري الحفظ...' : 'حفظ التعديلات'}
            </button>
          </form>
        </div>
      )}

      {/* DELETE CONFIRM MODAL */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border-2 border-red-500 p-5 shadow-2xl text-center space-y-3">
            <h3 className="text-base font-extrabold text-red-600">تأكيد حذف عملية البيع</h3>
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
              هل أنت متأكد من حذف فاتورة <strong>{deleteTarget.buyerName}</strong> بقيمة{' '}
              <strong>{formatYER(deleteTarget.totalAmount)}</strong>؟
            </p>
            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[42px] rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={async () => {
                  await deleteSaleRecord(deleteTarget.id);
                  setDeleteTarget(null);
                }}
                className="min-h-[42px] rounded-xl bg-red-600 text-white text-xs font-extrabold"
              >
                نعم، حذف نهائي
              </button>
            </div>
          </div>
        </div>
      )}

      <WholesaleInvoiceModal
        sale={invoiceModalSale}
        operationTitle="فاتورة تسليم متبقي (جملة)"
        appSettings={appSettings}
        onClose={() => setInvoiceModalSale(null)}
      />

      <ExportPreviewModal result={exportPreview} onClose={() => setExportPreview(null)} />
    </div>
  );
};
