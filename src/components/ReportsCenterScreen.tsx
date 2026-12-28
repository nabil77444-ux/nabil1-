import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  FileDown,
  FileText,
  Layers,
  Package,
  RefreshCw,
  Scale,
  Search,
  Send,
  TrendingUp,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { useDebounce } from '../hooks/useDebounce';
import { db, isFirestoreInternalAssertionError, normalizeDigits } from '../lib/firebase';
import { isQuotaExceededActive, trackFirestoreReads } from '../lib/quotaOptimizer';
import { centralRealtimeStore } from '../services/centralRealtimeStore';
import {
  buildUserIdentitySet,
  doesCardBelongToUser,
} from '../services/identityService';
import {
  canonicalPackageId,
  getLocallyLockedCards,
  getPendingSoldCardIds,
  resolveCardKind,
} from '../lib/offlineCards';
import {
  exportAsArabicPDF,
  openWhatsAppShare,
  type ExportShareResult,
  type PrintableDocumentPayload,
} from '../lib/exportUtils';
import { ExportPreviewModal } from './ExportPreviewModal';
import { AgentCardAuditModal } from './AgentCardAuditModal';
import {
  EXCLUSIVE_PACKAGES,
  formatCount,
  formatDateDDMMYYYY,
  formatDateTimeAr,
  formatYER,
  getRoleArabicLabel,
  SUPER_ADMIN_CONFIG,
  type AppRoute,
  type CardDoc,
  type SaleDoc,
  type UserProfile,
} from '../types/taibah';
import { formatNumEn } from '../utils/salesBreakdown';

interface ReportsCenterScreenProps {
  hideNumbers: boolean;
  onNavigate?: (route: AppRoute) => void;
}

type ReportTabId = 'customer_sales' | 'available_stock' | 'topup_history' | 'accounting_debts';
type PeriodFilter = 'today' | 'week' | 'month' | 'all' | 'date';
type StockRoleScope = 'all' | 'agents' | 'clients';
type TopupSourceFilter = 'all' | 'admin' | 'agent';

const PAGE_SIZE = 45;

const EXCLUDED_UNSOLD_STATUSES = new Set([
  'sold',
  'used',
  'consumed',
  'returned',
  'recalled',
  'injected',
  'cancelled',
  'deleted',
]);

interface DenominationSpec {
  packageId: string;
  price: number;
  label: string;
  gridSpanClass: string;
  tileClasses: string;
}

const STOCK_DENOMINATIONS: DenominationSpec[] = [
  {
    packageId: 'pkg_100',
    price: 100,
    label: 'فئة 100',
    gridSpanClass: 'col-span-2',
    tileClasses:
      'border-sky-500 bg-sky-50 text-sky-900 dark:border-sky-400 dark:bg-sky-950/45 dark:text-sky-100',
  },
  {
    packageId: 'pkg_200',
    price: 200,
    label: 'فئة 200',
    gridSpanClass: 'col-span-2',
    tileClasses:
      'border-emerald-500 bg-emerald-50 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-950/45 dark:text-emerald-100',
  },
  {
    packageId: 'pkg_250',
    price: 250,
    label: 'فئة 250',
    gridSpanClass: 'col-span-2',
    tileClasses:
      'border-violet-500 bg-violet-50 text-violet-900 dark:border-violet-400 dark:bg-violet-950/45 dark:text-violet-100',
  },
  {
    packageId: 'pkg_500',
    price: 500,
    label: 'فئة 500',
    gridSpanClass: 'col-span-2',
    tileClasses:
      'border-amber-500 bg-amber-50 text-amber-900 dark:border-amber-400 dark:bg-amber-950/45 dark:text-amber-100',
  },
  {
    packageId: 'pkg_1000',
    price: 1000,
    label: 'فئة 1000',
    gridSpanClass: 'col-span-2',
    tileClasses:
      'border-rose-500 bg-rose-50 text-rose-900 dark:border-rose-400 dark:bg-rose-950/45 dark:text-rose-100',
  },
  {
    packageId: 'pkg_2000',
    price: 2000,
    label: 'فئة 2000',
    gridSpanClass: 'col-span-2',
    tileClasses:
      'border-teal-500 bg-teal-50 text-teal-900 dark:border-teal-400 dark:bg-teal-950/45 dark:text-teal-100',
  },
  {
    packageId: 'pkg_2500',
    price: 2500,
    label: 'فئة 2500',
    gridSpanClass: 'col-start-2 col-span-2',
    tileClasses:
      'border-orange-500 bg-orange-50 text-orange-900 dark:border-orange-400 dark:bg-orange-950/45 dark:text-orange-100',
  },
  {
    packageId: 'pkg_3000',
    price: 3000,
    label: 'فئة 3000',
    gridSpanClass: 'col-start-4 col-span-2',
    tileClasses:
      'border-indigo-500 bg-indigo-50 text-indigo-900 dark:border-indigo-400 dark:bg-indigo-950/45 dark:text-indigo-100',
  },
];

function toLocalIsoDate(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getTsMs(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof (ts as { seconds?: number }).seconds === 'number') {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return 0;
}

function matchesPeriod(tsMs: number, period: PeriodFilter, specificDate: string): boolean {
  if (period === 'all') return true;
  if (tsMs <= 0) return false;
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (period === 'today') return tsMs >= startOfToday;
  if (period === 'week') return tsMs >= startOfToday - 6 * 24 * 60 * 60 * 1000;
  if (period === 'month') {
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    return tsMs >= startOfMonth;
  }
  if (period === 'date' && specificDate) {
    return toLocalIsoDate(new Date(tsMs)) === specificDate;
  }
  return true;
}

function periodArabicLabel(period: PeriodFilter, specificDate: string): string {
  if (period === 'today') return 'اليوم';
  if (period === 'week') return 'آخر أسبوع';
  if (period === 'month') return 'هذا الشهر';
  if (period === 'date') return specificDate ? formatDateDDMMYYYY(new Date(`${specificDate}T12:00:00`)) : 'تاريخ محدد';
  return 'كل الفترات';
}

function resolveCardPkgId(card: Partial<CardDoc>): string {
  const byId = canonicalPackageId(card.packageId || card.denomination || card.price);
  return byId || 'pkg_100';
}

function isCardUnsoldAvailable(
  card: Partial<CardDoc>,
  pendingSoldIds: Set<string>,
  lockedNumbers: Set<string>
): boolean {
  if (!card?.id) return false;
  if (pendingSoldIds.has(card.id)) return false;
  if (card.cardNumber && lockedNumbers.has(card.cardNumber)) return false;
  const statusNorm = String(card.status ?? 'available').trim().toLowerCase();
  if (EXCLUDED_UNSOLD_STATUSES.has(statusNorm)) return false;
  return true;
}

function computeSaleNominalValue(sale: SaleDoc): number {
  if (sale.items && sale.items.length > 0) {
    const face = sale.items.reduce(
      (sum, item) =>
        sum + Number(item.price || 0) * Math.max(0, Number(item.quantity || 0) - Number(item.returned || 0)),
      0
    );
    if (face > 0) return face;
  }
  const rate = Number(sale.discountRate || 100);
  if (rate > 0 && rate < 100 && sale.totalAmount > 0) {
    return Math.round((sale.totalAmount * 100) / rate);
  }
  return Number(sale.totalAmount || 0);
}

interface SellerCustomerSalesRow {
  sellerId: string;
  sellerName: string;
  sellerPhone: string;
  roleLabel: string;
  salesCount: number;
  cardsCount: number;
  totalValue: number;
  byDenom: Array<{ packageId: string; price: number; count: number; subtotal: number }>;
  invoices: SaleDoc[];
}

interface TopupBatchRow {
  id: string;
  sourceKind: 'admin' | 'agent';
  sourceLabel: string;
  recipientId: string;
  recipientName: string;
  recipientPhone: string;
  recipientRoleLabel: string;
  cardKindLabel: string;
  timestampMs: number;
  totalCards: number;
  totalAmount: number;
  items: Array<{ packageId: string; price: number; quantity: number; subtotal: number }>;
  notes?: string;
}

interface AccountingPersonRow {
  uid: string;
  name: string;
  phone: string;
  roleLabel: string;
  role: 'agent' | 'client' | 'super_admin';
  discountRate: number;
  adminRight: number;
  agentRight: number;
  clientRight: number;
  paidAmount: number;
  debtAmount: number;
  returnedAmount: number;
  returnedCards: number;
  totalCards: number;
  profileRef?: UserProfile;
}

// ============================================================================
// MEMOIZED ROW COMPONENTS (smooth scrolling on long lists)
// ============================================================================
const SellerSalesCard = React.memo<{
  row: SellerCustomerSalesRow;
  rank: number;
  expanded: boolean;
  hideNumbers: boolean;
  onToggle: () => void;
  onExportPdf: () => void;
  onExportWa: () => void;
}>(({ row, rank, expanded, hideNumbers, onToggle, onExportPdf, onExportWa }) => (
  <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/65 dark:border-blue-500/40 shadow-sm overflow-hidden">
    <div className="p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div
            className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-extrabold shrink-0 shadow-xs tabular-nums ${
              rank === 1
                ? 'bg-[#0F2147] text-white border-2 border-[#2563EB]'
                : 'bg-blue-50 dark:bg-blue-950/60 text-[#0F2147] dark:text-blue-200 border border-blue-200 dark:border-blue-700'
            }`}
          >
            {rank}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h4 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                {row.sellerName}
              </h4>
              {rank === 1 && (
                <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-extrabold">
                  الأكثر مبيعاً
                </span>
              )}
            </div>
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {row.roleLabel}
              {row.sellerPhone ? ` • ${row.sellerPhone}` : ''} • {formatNumEn(row.salesCount)} عملية
            </p>
          </div>
        </div>

        <div className="text-left shrink-0 tabular-nums">
          <div className="text-sm font-extrabold text-[#0F2147] dark:text-blue-300 whitespace-nowrap">
            {formatCount(row.cardsCount, hideNumbers)} كرت
          </div>
          <div className="text-[11px] font-extrabold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
            {formatYER(row.totalValue, hideNumbers)}
          </div>
        </div>
      </div>

      {/* Western 0-9 Denomination Equations */}
      {row.byDenom.length > 0 && (
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 px-3 py-2 space-y-1">
          {row.byDenom.map((d) => (
            <div
              key={d.packageId}
              className="flex items-center justify-between gap-2 text-[11px] font-extrabold tabular-nums"
            >
              <span className="text-slate-700 dark:text-slate-200 whitespace-nowrap">
                فئة {formatNumEn(d.price)}
              </span>
              <span className="text-[#0F2147] dark:text-blue-200 whitespace-nowrap" dir="rtl">
                {hideNumbers
                  ? '••••'
                  : `${formatNumEn(d.count)} كرت × ${formatNumEn(d.price)} = ${formatNumEn(d.subtotal)} ر.ي`}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Per-seller actions */}
      <div className="grid grid-cols-3 gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={onToggle}
          className="h-9 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap"
        >
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>الفواتير ({formatNumEn(row.invoices.length)})</span>
        </button>
        <button
          type="button"
          onClick={onExportPdf}
          className="h-9 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap"
        >
          <FileDown className="w-3.5 h-3.5" />
          <span>PDF</span>
        </button>
        <button
          type="button"
          onClick={onExportWa}
          className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap"
        >
          <Send className="w-3.5 h-3.5" />
          <span>واتساب</span>
        </button>
      </div>
    </div>

    {expanded && (
      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/60 p-3 space-y-1.5 max-h-64 overflow-y-auto">
        {row.invoices.slice(0, 40).map((inv) => (
          <div
            key={inv.id}
            className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
          >
            <div className="min-w-0 flex-1">
              <div className="font-extrabold text-slate-900 dark:text-white truncate">
                {inv.buyerName || 'زبون مباشر'}
                {inv.buyerPhone ? ` (${inv.buyerPhone})` : ''}
              </div>
              <div className="text-[10px] font-bold text-slate-500 tabular-nums">
                {formatDateTimeAr(inv.createdAt)} • {formatNumEn(inv.totalCards)} كرت
              </div>
            </div>
            <div className="font-extrabold text-emerald-700 dark:text-emerald-400 shrink-0 whitespace-nowrap tabular-nums">
              {formatYER(inv.totalAmount, hideNumbers)}
            </div>
          </div>
        ))}
      </div>
    )}
  </div>
));
SellerSalesCard.displayName = 'SellerSalesCard';

const TopupBatchCard = React.memo<{
  batch: TopupBatchRow;
  hideNumbers: boolean;
}>(({ batch, hideNumbers }) => (
  <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/60 dark:border-blue-500/40 p-3.5 shadow-sm space-y-2.5">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        <h4 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
          {batch.recipientName}
        </h4>
        <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate mt-0.5">
          {batch.recipientRoleLabel}
          {batch.recipientPhone ? ` • ${batch.recipientPhone}` : ''}
        </p>
      </div>
      <span
        className={`shrink-0 px-2.5 py-1 rounded-lg text-[10.5px] font-extrabold whitespace-nowrap ${
          batch.sourceKind === 'admin'
            ? 'bg-blue-50 text-[#0F2147] border border-blue-200 dark:bg-blue-950/60 dark:text-blue-200 dark:border-blue-700'
            : 'bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700'
        }`}
      >
        {batch.sourceLabel}
      </span>
    </div>

    <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-2 text-center">
      <div>
        <div className="text-[10px] font-bold text-slate-500">عدد الكروت</div>
        <div className="text-xs font-extrabold text-[#0F2147] dark:text-blue-300 tabular-nums whitespace-nowrap">
          {formatCount(batch.totalCards, hideNumbers)} كرت
        </div>
      </div>
      <div>
        <div className="text-[10px] font-bold text-slate-500">النوع</div>
        <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 whitespace-nowrap">
          {batch.cardKindLabel}
        </div>
      </div>
      <div>
        <div className="text-[10px] font-bold text-slate-500">الإجمالي</div>
        <div className="text-xs font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
          {formatYER(batch.totalAmount, hideNumbers)}
        </div>
      </div>
    </div>

    {batch.items.length > 0 && (
      <div className="flex flex-wrap gap-1.5">
        {batch.items.map((it) => (
          <span
            key={`${batch.id}_${it.packageId}`}
            className="px-2 py-0.5 rounded-lg bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap"
          >
            فئة {formatNumEn(it.price)}: {formatNumEn(it.quantity)} كرت
          </span>
        ))}
      </div>
    )}

    <div className="flex items-center justify-between gap-2 text-[10.5px] font-bold text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800 tabular-nums">
      <span>{formatDateTimeAr(batch.timestampMs)}</span>
      {batch.notes && <span className="truncate max-w-[55%]">{batch.notes}</span>}
    </div>
  </div>
));
TopupBatchCard.displayName = 'TopupBatchCard';

const AccountingPersonCard = React.memo<{
  row: AccountingPersonRow;
  hideNumbers: boolean;
  onExportPdf: () => void;
  onExportWa: () => void;
  onOpenAudit?: () => void;
}>(({ row, hideNumbers, onExportPdf, onExportWa, onOpenAudit }) => (
  <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/65 dark:border-blue-500/40 p-3.5 shadow-sm space-y-2.5 overflow-hidden">
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0 flex-1">
        <h4 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
          {row.name}
        </h4>
        <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
          {row.roleLabel} • نسبة {formatNumEn(row.discountRate)}%
          {row.phone ? ` • ${row.phone}` : ''}
        </p>
      </div>
      <span className="shrink-0 px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-700 text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap">
        {formatCount(row.totalCards, hideNumbers)} كرت
      </span>
    </div>

    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-center">
      <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/35 border border-blue-200/80 dark:border-blue-800 p-2">
        <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">حق الإدارة</div>
        <div className="text-xs font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap mt-0.5">
          {formatYER(row.adminRight, hideNumbers)}
        </div>
      </div>
      <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/35 border border-indigo-200/80 dark:border-indigo-800 p-2">
        <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">حق الوكيل</div>
        <div className="text-xs font-extrabold text-indigo-800 dark:text-indigo-200 tabular-nums whitespace-nowrap mt-0.5">
          {formatYER(row.agentRight, hideNumbers)}
        </div>
      </div>
      <div className="rounded-xl bg-sky-50/70 dark:bg-sky-950/35 border border-sky-200/80 dark:border-sky-800 p-2">
        <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">حق العميل</div>
        <div className="text-xs font-extrabold text-sky-800 dark:text-sky-200 tabular-nums whitespace-nowrap mt-0.5">
          {formatYER(row.clientRight, hideNumbers)}
        </div>
      </div>
      <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200/80 dark:border-emerald-800 p-2">
        <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">المدفوع</div>
        <div className="text-xs font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap mt-0.5">
          {formatYER(row.paidAmount, hideNumbers)}
        </div>
      </div>
      <div className="rounded-xl bg-red-50/70 dark:bg-red-950/35 border border-red-200/80 dark:border-red-800 p-2">
        <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">المتبقي / الديون</div>
        <div className="text-xs font-extrabold text-red-700 dark:text-red-300 tabular-nums whitespace-nowrap mt-0.5">
          {formatYER(row.debtAmount, hideNumbers)}
        </div>
      </div>
      <div className="rounded-xl bg-slate-100/90 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2">
        <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">المرتجع</div>
        <div className="text-xs font-extrabold text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap mt-0.5">
          {formatYER(row.returnedAmount, hideNumbers)}
        </div>
      </div>
    </div>

    <div className={`grid gap-1.5 pt-0.5 ${onOpenAudit ? 'grid-cols-3' : 'grid-cols-2'}`}>
      <button
        type="button"
        onClick={onExportPdf}
        className="h-9 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap"
      >
        <FileDown className="w-3.5 h-3.5" />
        <span>كشف PDF</span>
      </button>
      <button
        type="button"
        onClick={onExportWa}
        className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap"
      >
        <Send className="w-3.5 h-3.5" />
        <span>واتساب</span>
      </button>
      {onOpenAudit && (
        <button
          type="button"
          onClick={onOpenAudit}
          className="h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-[#1D4ED8]/60 text-[#0F2147] dark:text-blue-200 text-[11px] font-extrabold flex items-center justify-center gap-1 whitespace-nowrap"
        >
          <UserCheck className="w-3.5 h-3.5" />
          <span>جرد الكروت</span>
        </button>
      )}
    </div>
  </div>
));
AccountingPersonCard.displayName = 'AccountingPersonCard';

// ============================================================================
// MAIN REPORTS CENTER SCREEN (4 Completely Independent Tabs, Zero Duplication)
// ============================================================================
export const ReportsCenterScreen: React.FC<ReportsCenterScreenProps> = ({
  hideNumbers,
  onNavigate,
}) => {
  const {
    profile,
    sales,
    topupRequests,
    managedUsers,
    personalStockSplit,
    isOnline,
    isRefreshingInventory,
    refreshMyInventory,
    appSettings,
  } = useFirebase();
  const { notifySuccess, notifyError } = useFeedback();

  const isAdmin = profile?.role === 'super_admin';
  const isAgent = profile?.role === 'agent';
  const isClient = profile?.role === 'client';

  // Active tab state
  const [activeTab, setActiveTab] = useState<ReportTabId>('customer_sales');

  // Shared export / modal state
  const [exportPreview, setExportPreview] = useState<ExportShareResult | null>(null);
  const [auditModalUser, setAuditModalUser] = useState<UserProfile | null>(null);

  // Tab 1: Customer Sales state (defaults to 'today'!)
  const [salesPeriod, setSalesPeriod] = useState<PeriodFilter>('today');
  const [salesSpecificDate, setSalesSpecificDate] = useState<string>(() => toLocalIsoDate(new Date()));
  const [salesSearch, setSalesSearch] = useState('');
  const debouncedSalesSearch = useDebounce(salesSearch, 180);
  const [salesSelectedPerson, setSalesSelectedPerson] = useState<string>('all');
  const [expandedSellerId, setExpandedSellerId] = useState<string | null>(null);
  const [salesVisibleLimit, setSalesVisibleLimit] = useState(PAGE_SIZE);

  // Tab 2: Live Available Stock state
  const [stockRoleScope, setStockRoleScope] = useState<StockRoleScope>('all');
  const [stockSelectedPerson, setStockSelectedPerson] = useState<string>('all');
  const [stockSearch, setStockSearch] = useState('');
  const debouncedStockSearch = useDebounce(stockSearch, 180);
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [liveCards, setLiveCards] = useState<CardDoc[]>([]);
  const [liveCardsReady, setLiveCardsReady] = useState(false);
  const [stockRefreshNonce, setStockRefreshNonce] = useState(0);
  const [soldArchiveLimit, setSoldArchiveLimit] = useState(0);

  // Tab 3: Topup History state
  const [topupPeriod, setTopupPeriod] = useState<PeriodFilter>('all');
  const [topupSpecificDate, setTopupSpecificDate] = useState<string>(() => toLocalIsoDate(new Date()));
  const [topupSourceFilter, setTopupSourceFilter] = useState<TopupSourceFilter>('all');
  const [topupSearch, setTopupSearch] = useState('');
  const debouncedTopupSearch = useDebounce(topupSearch, 180);
  const [topupVisibleLimit, setTopupVisibleLimit] = useState(PAGE_SIZE);

  // Tab 4: Accounting & Debts state
  const [accPeriod, setAccPeriod] = useState<PeriodFilter>('all');
  const [accSpecificDate, setAccSpecificDate] = useState<string>(() => toLocalIsoDate(new Date()));
  const [accSearch, setAccSearch] = useState('');
  const debouncedAccSearch = useDebounce(accSearch, 180);
  const [accVisibleLimit, setAccVisibleLimit] = useState(PAGE_SIZE);
  const [accViewMode, setAccViewMode] = useState<'table' | 'cards'>('table');

  // Reset pagination when filters change
  useEffect(() => {
    setSalesVisibleLimit(PAGE_SIZE);
  }, [salesPeriod, salesSpecificDate, debouncedSalesSearch, salesSelectedPerson]);

  useEffect(() => {
    setTopupVisibleLimit(PAGE_SIZE);
  }, [topupPeriod, topupSpecificDate, topupSourceFilter, debouncedTopupSearch]);

  useEffect(() => {
    setAccVisibleLimit(PAGE_SIZE);
  }, [accPeriod, accSpecificDate, debouncedAccSearch]);

  // Role-scoped directory of visible users
  const scopedUsers = useMemo<UserProfile[]>(() => {
    if (!profile) return [];
    if (isAdmin) return managedUsers;
    if (isAgent) {
      return managedUsers.filter(
        (u) =>
          u.uid === profile.uid ||
          u.parentAgentId === profile.uid ||
          u.agentId === profile.uid
      );
    }
    return [profile];
  }, [isAdmin, isAgent, managedUsers, profile]);

  const usersByUid = useMemo(() => {
    const map = new Map<string, UserProfile>();
    if (profile) map.set(profile.uid, profile);
    for (const u of scopedUsers) {
      map.set(u.uid, u);
      if (u.linkedSourceId) map.set(u.linkedSourceId, u);
    }
    return map;
  }, [profile, scopedUsers]);

  const agentLinkedClientIds = useMemo(() => {
    if (!isAgent || !profile) return new Set<string>();
    const ids = new Set<string>();
    for (const u of scopedUsers) {
      if (u.uid !== profile.uid && (u.parentAgentId === profile.uid || u.agentId === profile.uid)) {
        ids.add(u.uid);
        if (u.linkedSourceId) ids.add(u.linkedSourceId);
      }
    }
    return ids;
  }, [isAgent, profile, scopedUsers]);

  // ===========================================================================
  // LIVE FIRESTORE / CENTRAL STORE SUBSCRIPTION FOR TAB 2 («المخزون المتوفر»)
  // Reuses FirebaseContext's live `personal_cards` stream via centralRealtimeStore
  // to eliminate duplicate `cards` onSnapshot targets and watch-stream churn.
  // ===========================================================================
  useEffect(() => {
    if (activeTab !== 'available_stock' || !profile) return;

    const syncFromCentralStore = () => {
      const merged = centralRealtimeStore.getAllCards();
      setLiveCards(merged);
      setLiveCardsReady(true);
    };

    // Instant <100ms seed & live updates from shared CentralRealtimeStore
    syncFromCentralStore();
    const unsubscribeStore = centralRealtimeStore.subscribeCards(syncFromCentralStore);

    if (!isOnline) {
      setLiveCardsReady(true);
      return () => {
        unsubscribeStore();
      };
    }

    const registeredKeys: string[] = [];
    const extraBuckets = new Map<string, CardDoc[]>();

    const flushExtras = () => {
      const mergedExtras = new Map<string, CardDoc>();
      for (const rows of extraBuckets.values()) {
        for (const row of rows) {
          if (row.id) mergedExtras.set(row.id, row);
        }
      }
      centralRealtimeStore.setCardBucket('reports_live_stock', Array.from(mergedExtras.values()));
    };

    const subscribeQuery = (bucketKey: string, qRef: ReturnType<typeof query>) => {
      const storeKey = `reports_stock_${bucketKey}`;
      registeredKeys.push(storeKey);
      const unsub = onSnapshot(
        qRef,
        (snap) => {
          if (!snap.metadata.fromCache) {
            trackFirestoreReads(snap.docChanges().length, `reports_${bucketKey}`);
          }
          const rows: CardDoc[] = [];
          snap.forEach((docSnap) => {
            rows.push({ ...(docSnap.data() as CardDoc), id: docSnap.id });
          });
          extraBuckets.set(bucketKey, rows);
          flushExtras();
        },
        (err) => {
          if (!isFirestoreInternalAssertionError(err)) {
            setLiveCardsReady(true);
          }
        }
      );
      centralRealtimeStore.register(storeKey, unsub);
    };

    if (!isQuotaExceededActive()) {
      if (isAdmin) {
        // Quota-safe: stream ONLY unsold available cards by default (never full sold archive!)
        subscribeQuery(
          'admin_available',
          query(collection(db, 'cards'), where('status', '==', 'available'), limit(1000))
        );
        if (soldArchiveLimit > 0) {
          subscribeQuery(
            'admin_sold_archive',
            query(collection(db, 'cards'), where('status', '==', 'sold'), limit(soldArchiveLimit))
          );
        }
      } else if (isAgent) {
        // Own cards already stream in FirebaseContext's `personal_cards` bucket;
        // only attach bounded non-overlapping agent network queries here.
        subscribeQuery(
          'agent_prev',
          query(collection(db, 'cards'), where('previousOwnerId', '==', profile.uid), limit(500))
        );
        subscribeQuery(
          'agent_linked',
          query(collection(db, 'cards'), where('agentId', '==', profile.uid), limit(500))
        );
      }
    }
    // Client role reads strictly from FirebaseContext's shared `personal_cards` stream (0 extra listeners!)

    return () => {
      unsubscribeStore();
      for (const k of registeredKeys) {
        centralRealtimeStore.unregister(k);
      }
    };
  }, [activeTab, isAdmin, isAgent, isOnline, profile, stockRefreshNonce, soldArchiveLimit]);

  // ===========================================================================
  // TAB 1 DATA: «مبيعات الزبائن» (Consumer Sales Only — excludes wholesale!)
  // ===========================================================================
  const customerSalesData = useMemo(() => {
    const qNorm = normalizeDigits(debouncedSalesSearch).trim().toLowerCase();

    // Consumer direct sales strictly scoped by role
    const directSales = sales.filter((s) => {
      if (s.saleType !== 'direct') return false;
      if (s.status === 'cancelled' || s.status === 'returned') return false;
      const ts = getTsMs(s.createdAt);
      if (!matchesPeriod(ts, salesPeriod, salesSpecificDate)) return false;

      if (isClient && profile && s.sellerId !== profile.uid) return false;
      if (isAgent && profile) {
        if (s.sellerId !== profile.uid && !agentLinkedClientIds.has(s.sellerId)) {
          return false;
        }
      }
      if (salesSelectedPerson !== 'all' && s.sellerId !== salesSelectedPerson) return false;

      if (qNorm) {
        const sellerUser = usersByUid.get(s.sellerId);
        const hay = `${sellerUser?.name || ''} ${sellerUser?.phone || ''} ${s.buyerName || ''} ${s.buyerPhone || ''} ${s.invoiceNumber || ''}`.toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    });

    const sellerMap = new Map<string, SellerCustomerSalesRow>();

    for (const sale of directSales) {
      const sid = sale.sellerId || 'unknown';
      const sellerUser = usersByUid.get(sid);
      const isSelfAdmin = sid === profile?.uid && isAdmin;
      const sellerName =
        sellerUser?.name ||
        (isSelfAdmin ? SUPER_ADMIN_CONFIG.name : sid === 'super_admin' ? SUPER_ADMIN_CONFIG.name : 'بائع');
      const sellerPhone = sellerUser?.phone || '';
      const roleLabel = sellerUser
        ? getRoleArabicLabel(sellerUser.role)
        : isSelfAdmin
          ? 'المدير العام'
          : 'بائع';

      let row = sellerMap.get(sid);
      if (!row) {
        row = {
          sellerId: sid,
          sellerName,
          sellerPhone,
          roleLabel,
          salesCount: 0,
          cardsCount: 0,
          totalValue: 0,
          byDenom: [],
          invoices: [],
        };
        sellerMap.set(sid, row);
      }

      const returnedCards = Number(sale.returnedCards || 0);
      const netCards = Math.max(0, Number(sale.totalCards || 0) - returnedCards);
      row.salesCount += 1;
      row.cardsCount += netCards;
      row.totalValue += Number(sale.totalAmount || 0);
      row.invoices.push(sale);

      if (sale.items && sale.items.length > 0) {
        for (const item of sale.items) {
          const pkgId = canonicalPackageId(item.packageId || item.price);
          const qty = Math.max(0, Number(item.quantity || 0) - Number(item.returned || 0));
          if (qty <= 0) continue;
          const unitPrice = Number(item.price || item.unitPrice || 0);
          let denom = row.byDenom.find((d) => d.packageId === pkgId);
          if (!denom) {
            denom = { packageId: pkgId, price: unitPrice, count: 0, subtotal: 0 };
            row.byDenom.push(denom);
          }
          denom.count += qty;
          denom.subtotal += qty * unitPrice;
        }
      } else if (netCards > 0) {
        const unit = netCards > 0 ? Math.round(Number(sale.totalAmount || 0) / netCards) : 0;
        const pkgId = canonicalPackageId(unit) || `pkg_${unit}`;
        let denom = row.byDenom.find((d) => d.packageId === pkgId);
        if (!denom) {
          denom = { packageId: pkgId, price: unit, count: 0, subtotal: 0 };
          row.byDenom.push(denom);
        }
        denom.count += netCards;
        denom.subtotal += Number(sale.totalAmount || 0);
      }
    }

    const ranked = Array.from(sellerMap.values())
      .map((r) => ({
        ...r,
        byDenom: r.byDenom.sort((a, b) => a.price - b.price),
        invoices: r.invoices.sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt)),
      }))
      .sort((a, b) => b.cardsCount - a.cardsCount || b.totalValue - a.totalValue);

    const totalCards = ranked.reduce((s, r) => s + r.cardsCount, 0);
    const totalValue = ranked.reduce((s, r) => s + r.totalValue, 0);
    const totalInvoices = ranked.reduce((s, r) => s + r.salesCount, 0);
    const topSeller = ranked.length > 0 ? ranked[0] : null;

    return { ranked, totalCards, totalValue, totalInvoices, topSeller };
  }, [
    agentLinkedClientIds,
    debouncedSalesSearch,
    isAdmin,
    isAgent,
    isClient,
    profile,
    sales,
    salesPeriod,
    salesSelectedPerson,
    salesSpecificDate,
    usersByUid,
  ]);

  // ===========================================================================
  // TAB 2 DATA: «المخزون المتوفر» (Live onSnapshot + 3+3+2 + Reconciliation)
  // ===========================================================================
  const stockPersonOptions = useMemo(() => {
    if (isClient || !profile) return [];
    const q = normalizeDigits(debouncedStockSearch).trim().toLowerCase();
    return scopedUsers.filter((u) => {
      if (isAdmin) {
        if (stockRoleScope === 'agents' && u.role !== 'agent') return false;
        if (stockRoleScope === 'clients' && u.role !== 'client') return false;
      } else if (isAgent) {
        if (u.uid === profile.uid) return false;
        if (u.parentAgentId !== profile.uid && u.agentId !== profile.uid) return false;
      }
      if (q) {
        const hay = `${u.name || ''} ${u.phone || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [debouncedStockSearch, isAdmin, isAgent, isClient, profile, scopedUsers, stockRoleScope]);

  const availableStockData = useMemo(() => {
    const electronicByPkg: Record<string, number> = {};
    const paperByPkg: Record<string, number> = {};
    for (const p of EXCLUSIVE_PACKAGES) {
      electronicByPkg[p.id] = 0;
      paperByPkg[p.id] = 0;
    }

    // Client or offline self-view: direct ultra-accurate fallback from personalStockSplit
    const useSelfPersonalSplit =
      (isClient || (!isOnline && (!isAdmin || stockSelectedPerson === 'all'))) &&
      stockSelectedPerson === 'all' &&
      !isAdmin;

    if (isClient || (useSelfPersonalSplit && liveCards.length === 0)) {
      let totalElectronic = 0;
      let totalPaper = 0;
      for (const p of EXCLUSIVE_PACKAGES) {
        const eCount = Math.max(0, Number(personalStockSplit.electronicByPkg[p.id] ?? 0));
        const pCount = Math.max(0, Number(personalStockSplit.paperByPkg[p.id] ?? 0));
        electronicByPkg[p.id] = eCount;
        paperByPkg[p.id] = pCount;
        totalElectronic += eCount;
        totalPaper += pCount;
      }
      const grandTotal = totalElectronic + totalPaper;
      const mySold = sales
        .filter((s) => s.sellerId === profile?.uid && s.status !== 'cancelled')
        .reduce((acc, s) => acc + Math.max(0, Number(s.totalCards || 0) - Number(s.returnedCards || 0)), 0);
      const myReturned = sales
        .filter((s) => s.sellerId === profile?.uid)
        .reduce((acc, s) => acc + Number(s.returnedCards || 0), 0);
      const totalReceived = grandTotal + mySold + myReturned;
      return {
        electronicByPkg,
        paperByPkg,
        totalElectronic,
        totalPaper,
        grandTotal,
        reconciliation: {
          received: totalReceived,
          sold: mySold,
          remaining: grandTotal,
          recalledOrReturned: myReturned,
          isBalanced: totalReceived === mySold + grandTotal + myReturned,
        },
      };
    }

    const pendingSoldIds = getPendingSoldCardIds();
    const lockedNumbers = getLocallyLockedCards();
    const qNorm = normalizeDigits(debouncedStockSearch).trim().toLowerCase();

    const activeIdentity = profile ? buildUserIdentitySet(profile, profile.uid) : null;
    const selectedPersonProfile =
      stockSelectedPerson !== 'all' &&
      stockSelectedPerson !== 'admin_vault' &&
      stockSelectedPerson !== 'my_stock' &&
      stockSelectedPerson !== 'all_clients'
        ? usersByUid.get(stockSelectedPerson) || null
        : null;
    const selectedPersonIdentity = selectedPersonProfile
      ? buildUserIdentitySet(selectedPersonProfile, selectedPersonProfile.uid)
      : stockSelectedPerson !== 'all'
        ? buildUserIdentitySet({ uid: stockSelectedPerson }, stockSelectedPerson)
        : null;

    const matchesSelectedOwner = (card: CardDoc): boolean => {
      const ownerId = card.ownerId || '';
      const ownerProfile = usersByUid.get(ownerId);

      if (isAdmin) {
        if (stockSelectedPerson !== 'all') {
          if (stockSelectedPerson === 'admin_vault') {
            return activeIdentity
              ? doesCardBelongToUser(card, activeIdentity, { allowAdminCentral: true })
              : ownerId === profile?.uid || ownerId === 'super_admin' || ownerId === 'admin' || !ownerId;
          }
          return selectedPersonIdentity
            ? doesCardBelongToUser(card, selectedPersonIdentity, {
                allowAdminCentral: false,
                allowAgentField: false,
              })
            : ownerId === stockSelectedPerson || ownerProfile?.uid === stockSelectedPerson;
        }
        if (stockRoleScope === 'agents') {
          return ownerProfile?.role === 'agent' || card.ownerRole === 'agent';
        }
        if (stockRoleScope === 'clients') {
          return ownerProfile?.role === 'client' || card.ownerRole === 'client';
        }
        if (qNorm) {
          const hay = `${ownerProfile?.name || card.ownerName || ''} ${ownerProfile?.phone || card.ownerPhone || ''}`.toLowerCase();
          return hay.includes(qNorm);
        }
        return true;
      }

      if (isAgent && profile && activeIdentity) {
        const isMine = doesCardBelongToUser(card, activeIdentity, {
          allowAdminCentral: false,
          allowAgentField: false,
        });
        if (stockSelectedPerson === 'my_stock') {
          return isMine;
        }
        if (stockSelectedPerson === 'all_clients') {
          return !isMine && (
            agentLinkedClientIds.has(ownerId) ||
            card.agentId === profile.uid ||
            card.previousOwnerId === profile.uid
          );
        }
        if (stockSelectedPerson !== 'all') {
          return selectedPersonIdentity
            ? doesCardBelongToUser(card, selectedPersonIdentity, {
                allowAdminCentral: false,
                allowAgentField: false,
              })
            : ownerId === stockSelectedPerson || ownerProfile?.uid === stockSelectedPerson;
        }
        // Default 'all' for agent: own stock + all linked clients' stock
        return (
          isMine ||
          agentLinkedClientIds.has(ownerId) ||
          card.agentId === profile.uid ||
          card.previousOwnerId === profile.uid
        );
      }

      return activeIdentity
        ? doesCardBelongToUser(card, activeIdentity, {
            allowAdminCentral: false,
            allowAgentField: false,
          })
        : ownerId === profile?.uid;
    };

    let totalElectronic = 0;
    let totalPaper = 0;
    let soldCount = 0;
    let recalledCount = 0;

    for (const card of liveCards) {
      if (!matchesSelectedOwner(card)) continue;
      const st = String(card.status || 'available').trim().toLowerCase();
      if (st === 'sold' || pendingSoldIds.has(card.id) || (card.cardNumber && lockedNumbers.has(card.cardNumber))) {
        soldCount += 1;
        continue;
      }
      if (st === 'returned' || st === 'recalled') {
        recalledCount += 1;
        continue;
      }
      if (!isCardUnsoldAvailable(card, pendingSoldIds, lockedNumbers)) continue;

      const pkgId = resolveCardPkgId(card);
      const kind = resolveCardKind(card);
      if (kind === 'paper') {
        paperByPkg[pkgId] = (paperByPkg[pkgId] || 0) + 1;
        totalPaper += 1;
      } else {
        electronicByPkg[pkgId] = (electronicByPkg[pkgId] || 0) + 1;
        totalElectronic += 1;
      }
    }

    const grandTotal = totalElectronic + totalPaper;
    const totalReceived = grandTotal + soldCount + recalledCount;

    return {
      electronicByPkg,
      paperByPkg,
      totalElectronic,
      totalPaper,
      grandTotal,
      reconciliation: {
        received: totalReceived,
        sold: soldCount,
        remaining: grandTotal,
        recalledOrReturned: recalledCount,
        isBalanced: totalReceived === soldCount + grandTotal + recalledCount,
      },
    };
  }, [
    agentLinkedClientIds,
    debouncedStockSearch,
    isAdmin,
    isAgent,
    isClient,
    isOnline,
    liveCards,
    personalStockSplit,
    profile,
    sales,
    stockRoleScope,
    stockSelectedPerson,
    usersByUid,
  ]);

  // ===========================================================================
  // TAB 3 DATA: «سجل التغذيات» (Approved Topups + Wholesale Batches)
  // ===========================================================================
  const topupHistoryData = useMemo(() => {
    const batches: TopupBatchRow[] = [];
    const seenSignatures = new Set<string>();

    // 1. Approved topup requests (authoritative source of feeding batches)
    for (const req of topupRequests) {
      if (req.status !== 'approved') continue;
      if (isClient && profile && req.requesterId !== profile.uid) continue;
      if (isAgent && profile) {
        const belongsToAgent =
          req.requesterId === profile.uid ||
          req.targetId === profile.uid ||
          req.targetAgentId === profile.uid ||
          req.processedBy === profile.uid ||
          agentLinkedClientIds.has(req.requesterId);
        if (!belongsToAgent) continue;
      }

      const tsMs = getTsMs(req.processedAt) || getTsMs(req.updatedAt) || getTsMs(req.createdAt);
      const isFromAgent =
        req.processedByRole === 'agent' ||
        (req.targetRole === 'agent' && req.processedByRole !== 'super_admin');
      const sourceKind: 'admin' | 'agent' = isFromAgent ? 'agent' : 'admin';
      const sourceLabel = isFromAgent
        ? `من الوكيل: ${req.processedByName || req.targetName || 'الوكيل'}`
        : 'من الإدارة العامة';

      const items = (req.items || []).map((it) => ({
        packageId: canonicalPackageId(it.packageId || it.price),
        price: Number(it.price || 0),
        quantity: Number(it.quantity || 0),
        subtotal: Number(it.unitPrice || it.price || 0) * Number(it.quantity || 0),
      }));

      const minuteBucket = Math.floor(tsMs / 60000);
      seenSignatures.add(`${req.requesterId}_${req.totalCards}_${minuteBucket}`);

      batches.push({
        id: `topup_${req.id}`,
        sourceKind,
        sourceLabel,
        recipientId: req.requesterId,
        recipientName: req.requesterName || 'مستفيد',
        recipientPhone: req.requesterPhone || '',
        recipientRoleLabel: getRoleArabicLabel(req.requesterRole),
        cardKindLabel: 'إلكتروني',
        timestampMs: tsMs,
        totalCards: Number(req.transferredCount || req.totalCards || 0),
        totalAmount: Number(req.totalAmount || 0),
        items,
        notes: req.notes,
      });
    }

    // 2. Wholesale electronic & paper invoices (feeding deliveries outside topupRequests)
    for (const sale of sales) {
      if (sale.saleType !== 'electronic_wholesale' && sale.saleType !== 'paper_invoice') continue;
      if (sale.status === 'cancelled') continue;
      if (isClient && profile && sale.buyerId !== profile.uid) continue;
      if (isAgent && profile) {
        const belongsToAgent =
          sale.sellerId === profile.uid ||
          sale.buyerId === profile.uid ||
          (sale.buyerId ? agentLinkedClientIds.has(sale.buyerId) : false);
        if (!belongsToAgent) continue;
      }

      const tsMs = getTsMs(sale.createdAt);
      const minuteBucket = Math.floor(tsMs / 60000);
      const sig = `${sale.buyerId || sale.buyerName}_${sale.totalCards}_${minuteBucket}`;
      if (seenSignatures.has(sig)) continue;

      const sellerUser = usersByUid.get(sale.sellerId);
      const isFromAgent = sellerUser?.role === 'agent';
      const sourceKind: 'admin' | 'agent' = isFromAgent ? 'agent' : 'admin';
      const sourceLabel = isFromAgent
        ? `من الوكيل: ${sellerUser?.name || 'الوكيل'}`
        : 'من الإدارة العامة';

      const items = (sale.items || []).map((it) => ({
        packageId: canonicalPackageId(it.packageId || it.price),
        price: Number(it.price || 0),
        quantity: Number(it.quantity || 0),
        subtotal: Number(it.unitPrice || it.price || 0) * Number(it.quantity || 0),
      }));

      batches.push({
        id: `wholesale_${sale.id}`,
        sourceKind,
        sourceLabel,
        recipientId: sale.buyerId || sale.buyerName,
        recipientName: sale.buyerName || 'مستفيد',
        recipientPhone: sale.buyerPhone || '',
        recipientRoleLabel:
          sale.buyerRole === 'agent'
            ? 'وكيل'
            : sale.buyerRole === 'client'
              ? 'عميل'
              : 'مشتري جملة',
        cardKindLabel: sale.saleType === 'paper_invoice' ? 'ورقي' : 'إلكتروني',
        timestampMs: tsMs,
        totalCards: Number(sale.deliveredCards || sale.totalCards || 0),
        totalAmount: Number(sale.totalAmount || 0),
        items,
        notes: sale.notes,
      });
    }

    const qNorm = normalizeDigits(debouncedTopupSearch).trim().toLowerCase();
    const filtered = batches
      .filter((b) => {
        if (!matchesPeriod(b.timestampMs, topupPeriod, topupSpecificDate)) return false;
        if (topupSourceFilter !== 'all' && b.sourceKind !== topupSourceFilter) return false;
        if (qNorm) {
          const hay = `${b.recipientName} ${b.recipientPhone} ${b.sourceLabel} ${b.notes || ''}`.toLowerCase();
          if (!hay.includes(qNorm)) return false;
        }
        return true;
      })
      .sort((a, b) => b.timestampMs - a.timestampMs);

    const totalCards = filtered.reduce((s, b) => s + b.totalCards, 0);
    const totalAmount = filtered.reduce((s, b) => s + b.totalAmount, 0);

    return {
      batches: filtered,
      totalBatches: filtered.length,
      totalCards,
      totalAmount,
      focusedQuery: qNorm,
    };
  }, [
    agentLinkedClientIds,
    debouncedTopupSearch,
    isAgent,
    isClient,
    profile,
    sales,
    topupPeriod,
    topupRequests,
    topupSourceFilter,
    topupSpecificDate,
    usersByUid,
  ]);

  // ===========================================================================
  // TAB 4 DATA: «المحاسبة والديون» (Non-clipping Financial Rights & Statements)
  // ===========================================================================
  const accountingData = useMemo(() => {
    const adminRateDefault = Number(appSettings.agentDiscountPercent || 70);
    const clientRateDefault = Number(appSettings.clientDiscountPercent || 80);
    const qNorm = normalizeDigits(debouncedAccSearch).trim().toLowerCase();

    const filteredSales = sales.filter((s) => {
      if (s.status === 'cancelled') return false;
      if (!matchesPeriod(getTsMs(s.createdAt), accPeriod, accSpecificDate)) return false;
      if (isClient && profile) {
        return s.sellerId === profile.uid || s.buyerId === profile.uid;
      }
      if (isAgent && profile) {
        return (
          s.sellerId === profile.uid ||
          s.buyerId === profile.uid ||
          agentLinkedClientIds.has(s.sellerId) ||
          (s.buyerId ? agentLinkedClientIds.has(s.buyerId) : false)
        );
      }
      return true;
    });

    const personMap = new Map<string, AccountingPersonRow>();
    const ensurePerson = (uid: string, fallbackName: string, fallbackPhone?: string, fallbackRole?: 'agent' | 'client' | 'super_admin') => {
      let entry = personMap.get(uid);
      if (entry) return entry;
      const u = usersByUid.get(uid);
      const role = (u?.role || fallbackRole || 'client') as 'agent' | 'client' | 'super_admin';
      const discountRate =
        u?.discountRate ??
        (role === 'agent' ? adminRateDefault : role === 'client' ? clientRateDefault : 100);
      entry = {
        uid,
        name: u?.name || fallbackName || 'حساب',
        phone: u?.phone || fallbackPhone || '',
        roleLabel: getRoleArabicLabel(role),
        role,
        discountRate,
        adminRight: 0,
        agentRight: 0,
        clientRight: 0,
        paidAmount: 0,
        debtAmount: 0,
        returnedAmount: 0,
        returnedCards: 0,
        totalCards: 0,
        profileRef: u,
      };
      personMap.set(uid, entry);
      return entry;
    };

    // Seed visible managed accounts so accounts with balance/debts always show
    for (const u of scopedUsers) {
      if (u.role === 'super_admin' && !isAdmin) continue;
      ensurePerson(u.uid, u.name, u.phone, u.role);
    }

    for (const sale of filteredSales) {
      const targetId =
        sale.saleType === 'direct'
          ? sale.sellerId
          : sale.buyerId || sale.sellerId;
      const fallbackRole =
        sale.saleType === 'direct'
          ? usersByUid.get(sale.sellerId)?.role || 'client'
          : sale.buyerRole === 'agent'
            ? 'agent'
            : 'client';
      const person = ensurePerson(targetId, sale.buyerName, sale.buyerPhone, fallbackRole);

      const nominal = computeSaleNominalValue(sale);
      const retCards = Number(sale.returnedCards || 0);
      const netCards = Math.max(0, Number(sale.totalCards || 0) - retCards);
      const retAmount =
        sale.totalCards > 0 && retCards > 0
          ? Math.round((Number(sale.totalAmount || 0) * retCards) / sale.totalCards)
          : 0;

      // Rights breakdown (Administration / Agent / Client)
      const adminShare = Math.round((nominal * adminRateDefault) / 100);
      const clientMargin =
        person.role === 'client'
          ? Math.max(0, Math.round((nominal * (100 - person.discountRate)) / 100))
          : 0;
      const agentShare =
        person.role === 'agent'
          ? Math.max(0, nominal - adminShare)
          : person.role === 'client' && person.profileRef?.parentAgentId
            ? Math.max(0, nominal - adminShare - clientMargin)
            : 0;

      person.adminRight += adminShare;
      person.agentRight += agentShare;
      person.clientRight += clientMargin;
      person.paidAmount += Number(sale.paidAmount || 0);
      person.debtAmount += Number(sale.remainingAmount || 0);
      person.returnedAmount += retAmount;
      person.returnedCards += retCards;
      person.totalCards += netCards;
    }

    const rows = Array.from(personMap.values())
      .filter((r) => {
        if (isClient && profile && r.uid !== profile.uid) return false;
        if (r.totalCards === 0 && r.debtAmount === 0 && r.paidAmount === 0 && (r.profileRef?.balance || 0) === 0) {
          return false;
        }
        if (qNorm) {
          const hay = `${r.name} ${r.phone} ${r.roleLabel}`.toLowerCase();
          if (!hay.includes(qNorm)) return false;
        }
        return true;
      })
      .sort((a, b) => b.debtAmount - a.debtAmount || b.adminRight - a.adminRight);

    const totals = rows.reduce(
      (acc, r) => ({
        adminRight: acc.adminRight + r.adminRight,
        agentRight: acc.agentRight + r.agentRight,
        clientRight: acc.clientRight + r.clientRight,
        paidAmount: acc.paidAmount + r.paidAmount,
        debtAmount: acc.debtAmount + r.debtAmount,
        returnedAmount: acc.returnedAmount + r.returnedAmount,
      }),
      {
        adminRight: 0,
        agentRight: 0,
        clientRight: 0,
        paidAmount: 0,
        debtAmount: 0,
        returnedAmount: 0,
      }
    );

    return { rows, totals };
  }, [
    accPeriod,
    accSpecificDate,
    agentLinkedClientIds,
    appSettings.agentDiscountPercent,
    appSettings.clientDiscountPercent,
    debouncedAccSearch,
    isAdmin,
    isAgent,
    isClient,
    profile,
    sales,
    scopedUsers,
    usersByUid,
  ]);

  // ===========================================================================
  // EXPORT BUILDERS (Per-Tab PDF & WhatsApp — strictly Western 0-9 digits)
  // ===========================================================================
  const runPdfExport = async (payload: PrintableDocumentPayload) => {
    try {
      const res = await exportAsArabicPDF(payload);
      notifySuccess('تم تجهيز ملف PDF بنجاح ✅');
      if (!res.sharedNatively) setExportPreview(res);
    } catch {
      notifyError('تعذر إنشاء ملف PDF');
    }
  };

  const handleExportCustomerSales = (mode: 'pdf' | 'wa', singleRow?: SellerCustomerSalesRow) => {
    const periodText = periodArabicLabel(salesPeriod, salesSpecificDate);
    const list = singleRow ? [singleRow] : customerSalesData.ranked;
    const totalCards = list.reduce((s, r) => s + r.cardsCount, 0);
    const totalValue = list.reduce((s, r) => s + r.totalValue, 0);
    const topName = list[0] ? `${list[0].sellerName} — ${formatNumEn(list[0].cardsCount)} كرت` : '—';

    const waLines = [
      `📊 تقرير مبيعات الزبائن — شبكة طيبة نت`,
      `📅 الفترة: ${periodText}`,
      singleRow ? `👤 البائع: ${singleRow.sellerName}` : `🏆 الأكثر مبيعاً: ${topName}`,
      `📦 إجمالي الكروت المباعة للزبائن: ${formatNumEn(totalCards)} كرت`,
      `💰 إجمالي القيمة: ${formatNumEn(totalValue)} ر.ي`,
      `────────────────────`,
      ...list.slice(0, 25).flatMap((r, idx) => [
        `${idx + 1}. ${r.sellerName} (${r.roleLabel}): ${formatNumEn(r.cardsCount)} كرت = ${formatNumEn(r.totalValue)} ر.ي`,
        ...r.byDenom.map(
          (d) => `   • ${formatNumEn(d.count)} كرت × ${formatNumEn(d.price)} = ${formatNumEn(d.subtotal)} ر.ي`
        ),
      ]),
      `📞 ${SUPER_ADMIN_CONFIG.developerCredit}`,
    ];
    const shareText = waLines.join('\n');

    if (mode === 'wa') {
      openWhatsAppShare(singleRow?.sellerPhone || '', shareText);
      notifySuccess('تم فتح واتساب لمشاركة تقرير مبيعات الزبائن');
      return;
    }

    const tableRows = list.map((r, idx) => [
      formatNumEn(idx + 1),
      r.sellerName,
      r.roleLabel,
      `${formatNumEn(r.cardsCount)} كرت`,
      r.byDenom.map((d) => `${formatNumEn(d.count)}×${formatNumEn(d.price)}`).join(' ، ') || '—',
      `${formatNumEn(r.totalValue)} ر.ي`,
    ]);

    void runPdfExport({
      title: singleRow ? `تقرير مبيعات الزبائن — ${singleRow.sellerName}` : 'تقرير مبيعات الزبائن',
      subtitle: `الفترة: ${periodText}`,
      metaRows: [
        { label: 'الفترة الزمنية', value: periodText },
        { label: 'الأكثر مبيعاً', value: topName },
        { label: 'تاريخ الإصدار', value: formatDateTimeAr(Date.now()) },
      ],
      tableHeaders: ['#', 'البائع', 'الصفة', 'الكروت', 'تفصيل الفئات', 'الإجمالي'],
      tableRows: tableRows.length > 0 ? tableRows : [['—', 'لا توجد مبيعات', '—', '0', '—', '0 ر.ي']],
      summaryRows: [
        { label: 'عدد الكروت المباعة للزبائن', value: `${formatNumEn(totalCards)} كرت` },
        { label: 'إجمالي قيمة المبيعات', value: `${formatNumEn(totalValue)} ر.ي`, highlight: true },
      ],
      fileName: singleRow ? `مبيعات_${singleRow.sellerName}` : `تقرير_مبيعات_الزبائن`,
      sharePhone: singleRow?.sellerPhone || '',
      shareText,
    });
  };

  const handleExportAvailableStock = (mode: 'pdf' | 'wa') => {
    const scopeTitle =
      isClient
        ? `مخزون ${profile?.name || 'حسابي'}`
        : stockSelectedPerson === 'all'
          ? stockRoleScope === 'agents'
            ? 'مخزون الوكلاء'
            : stockRoleScope === 'clients'
              ? 'مخزون العملاء'
              : 'إجمالي المخزون المتوفر'
          : stockSelectedPerson === 'my_stock'
            ? `مخزوني الشخصي (${profile?.name || ''})`
            : stockSelectedPerson === 'all_clients'
              ? 'إجمالي مخزون كل عملائي'
              : stockSelectedPerson === 'admin_vault'
                ? 'خزنة الإدارة العامة'
                : `مخزون ${usersByUid.get(stockSelectedPerson)?.name || ''}`;

    const rows = STOCK_DENOMINATIONS.map((spec) => {
      const eCount = availableStockData.electronicByPkg[spec.packageId] || 0;
      const pCount = availableStockData.paperByPkg[spec.packageId] || 0;
      return [
        spec.label,
        `${formatNumEn(eCount)} كرت`,
        `${formatNumEn(pCount)} كرت`,
        `${formatNumEn(eCount + pCount)} كرت`,
      ];
    });

    const waLines = [
      `📦 تقرير المخزون المتوفر — شبكة طيبة نت`,
      `🏷 النطاق: ${scopeTitle}`,
      `📊 إجمالي المخزون: ${formatNumEn(availableStockData.grandTotal)} كرت`,
      `💳 إلكتروني: ${formatNumEn(availableStockData.totalElectronic)} | 📄 ورقي: ${formatNumEn(availableStockData.totalPaper)}`,
      `────────────────────`,
      ...STOCK_DENOMINATIONS.map((s) => {
        const e = availableStockData.electronicByPkg[s.packageId] || 0;
        const p = availableStockData.paperByPkg[s.packageId] || 0;
        return `• ${s.label}: إلكتروني ${formatNumEn(e)} | ورقي ${formatNumEn(p)} | المجموع ${formatNumEn(e + p)}`;
      }),
      `────────────────────`,
      `⚖️ مطابقة الجرد: المستلم (${formatNumEn(availableStockData.reconciliation.received)}) = المباع (${formatNumEn(availableStockData.reconciliation.sold)}) + المتبقي (${formatNumEn(availableStockData.reconciliation.remaining)}) + المسحوب/المرتجع (${formatNumEn(availableStockData.reconciliation.recalledOrReturned)})`,
      `📞 ${SUPER_ADMIN_CONFIG.developerCredit}`,
    ];
    const shareText = waLines.join('\n');

    if (mode === 'wa') {
      openWhatsAppShare('', shareText);
      notifySuccess('تم فتح واتساب لمشاركة تقرير المخزون المتوفر');
      return;
    }

    void runPdfExport({
      title: 'تقرير المخزون المتوفر (3+3+2)',
      subtitle: scopeTitle,
      metaRows: [
        { label: 'النطاق', value: scopeTitle },
        { label: 'تاريخ الجرد', value: formatDateTimeAr(Date.now()) },
      ],
      tableHeaders: ['الفئة', 'إلكتروني', 'ورقي', 'الإجمالي'],
      tableRows: rows,
      summaryRows: [
        { label: 'إجمالي الكروت الإلكترونية', value: `${formatNumEn(availableStockData.totalElectronic)} كرت` },
        { label: 'إجمالي الكروت الورقية', value: `${formatNumEn(availableStockData.totalPaper)} كرت` },
        { label: 'الإجمالي الكلي المتوفر', value: `${formatNumEn(availableStockData.grandTotal)} كرت`, highlight: true },
      ],
      fileName: 'تقرير_المخزون_المتوفر',
      shareText,
    });
  };

  const handleExportTopupHistory = (mode: 'pdf' | 'wa') => {
    const periodText = periodArabicLabel(topupPeriod, topupSpecificDate);
    const list = topupHistoryData.batches;
    const waLines = [
      `📥 سجل التغذيات — شبكة طيبة نت`,
      `📅 الفترة: ${periodText}`,
      topupHistoryData.focusedQuery ? `🔍 بحث: ${topupSearch.trim()}` : `📌 عدد الدفعات: ${formatNumEn(topupHistoryData.totalBatches)}`,
      `📦 إجمالي الكروت المغذاة: ${formatNumEn(topupHistoryData.totalCards)} كرت`,
      `💰 إجمالي القيمة: ${formatNumEn(topupHistoryData.totalAmount)} ر.ي`,
      `────────────────────`,
      ...list.slice(0, 25).map(
        (b, i) =>
          `${i + 1}. ${b.recipientName} | ${b.sourceLabel} | ${formatNumEn(b.totalCards)} كرت (${b.cardKindLabel}) | ${formatDateTimeAr(b.timestampMs)}`
      ),
      `📞 ${SUPER_ADMIN_CONFIG.developerCredit}`,
    ];
    const shareText = waLines.join('\n');

    if (mode === 'wa') {
      openWhatsAppShare('', shareText);
      notifySuccess('تم فتح واتساب لمشاركة سجل التغذيات');
      return;
    }

    const tableRows = list.slice(0, 60).map((b, i) => [
      formatNumEn(i + 1),
      b.recipientName,
      b.sourceLabel,
      `${formatNumEn(b.totalCards)} (${b.cardKindLabel})`,
      b.items.map((it) => `${formatNumEn(it.quantity)}×${formatNumEn(it.price)}`).join(' ، ') || '—',
      formatDateTimeAr(b.timestampMs),
    ]);

    void runPdfExport({
      title: topupHistoryData.focusedQuery ? `سجل استلام التغذيات — ${topupSearch.trim()}` : 'سجل التغذيات الكامل',
      subtitle: `الفترة: ${periodText}`,
      metaRows: [
        { label: 'الفترة الزمنية', value: periodText },
        { label: 'عدد الدفعات', value: formatNumEn(topupHistoryData.totalBatches) },
        { label: 'تاريخ الإصدار', value: formatDateTimeAr(Date.now()) },
      ],
      tableHeaders: ['#', 'المستفيد', 'المصدر', 'الكروت', 'الباقات', 'التاريخ'],
      tableRows: tableRows.length > 0 ? tableRows : [['—', 'لا توجد دفعات تغذية', '—', '0', '—', '—']],
      summaryRows: [
        { label: 'إجمالي الكروت المغذاة', value: `${formatNumEn(topupHistoryData.totalCards)} كرت` },
        { label: 'إجمالي قيمة التغذيات', value: `${formatNumEn(topupHistoryData.totalAmount)} ر.ي`, highlight: true },
      ],
      fileName: 'سجل_التغذيات',
      shareText,
    });
  };

  const handleExportAccounting = (mode: 'pdf' | 'wa', singleRow?: AccountingPersonRow) => {
    const periodText = periodArabicLabel(accPeriod, accSpecificDate);
    const list = singleRow ? [singleRow] : accountingData.rows;
    const sum = list.reduce(
      (acc, r) => ({
        adminRight: acc.adminRight + r.adminRight,
        agentRight: acc.agentRight + r.agentRight,
        clientRight: acc.clientRight + r.clientRight,
        paidAmount: acc.paidAmount + r.paidAmount,
        debtAmount: acc.debtAmount + r.debtAmount,
        returnedAmount: acc.returnedAmount + r.returnedAmount,
      }),
      { adminRight: 0, agentRight: 0, clientRight: 0, paidAmount: 0, debtAmount: 0, returnedAmount: 0 }
    );

    const waLines = [
      `⚖️ كشف المحاسبة والديون — شبكة طيبة نت`,
      `📅 الفترة: ${periodText}`,
      ...(singleRow ? [`👤 الحساب: ${singleRow.name} (${singleRow.roleLabel})`] : []),
      `🏛 حق الإدارة: ${formatNumEn(sum.adminRight)} ر.ي`,
      `🤝 حق الوكيل: ${formatNumEn(sum.agentRight)} ر.ي`,
      `👤 حق العميل: ${formatNumEn(sum.clientRight)} ر.ي`,
      `✅ المدفوع: ${formatNumEn(sum.paidAmount)} ر.ي`,
      `⏳ المتبقي / الديون: ${formatNumEn(sum.debtAmount)} ر.ي`,
      `↩️ المرتجع: ${formatNumEn(sum.returnedAmount)} ر.ي`,
      `📞 ${SUPER_ADMIN_CONFIG.developerCredit}`,
    ];
    const shareText = waLines.join('\n');

    if (mode === 'wa') {
      openWhatsAppShare(singleRow?.phone || '', shareText);
      notifySuccess('تم فتح واتساب لمشاركة كشف المحاسبة والديون');
      return;
    }

    const tableRows = list.map((r) => [
      r.name,
      r.roleLabel,
      `${formatNumEn(r.adminRight)} ر.ي`,
      `${formatNumEn(r.agentRight)} ر.ي`,
      `${formatNumEn(r.paidAmount)} ر.ي`,
      `${formatNumEn(r.debtAmount)} ر.ي`,
    ]);

    void runPdfExport({
      title: singleRow ? `كشف حساب — ${singleRow.name}` : 'تقرير المحاسبة والديون الشامل',
      subtitle: `الفترة: ${periodText}`,
      metaRows: [
        { label: 'الفترة الزمنية', value: periodText },
        { label: 'عدد الحسابات', value: formatNumEn(list.length) },
        { label: 'تاريخ الإصدار', value: formatDateTimeAr(Date.now()) },
      ],
      tableHeaders: ['الحساب', 'الصفة', 'حق الإدارة', 'حق الوكيل', 'المدفوع', 'المتبقي/الديون'],
      tableRows: tableRows.length > 0 ? tableRows : [['لا توجد بيانات', '—', '0', '0', '0', '0']],
      summaryRows: [
        { label: 'إجمالي حق الإدارة', value: `${formatNumEn(sum.adminRight)} ر.ي` },
        { label: 'إجمالي حق الوكيل', value: `${formatNumEn(sum.agentRight)} ر.ي` },
        { label: 'إجمالي حق العميل', value: `${formatNumEn(sum.clientRight)} ر.ي` },
        { label: 'إجمالي المدفوع', value: `${formatNumEn(sum.paidAmount)} ر.ي` },
        { label: 'إجمالي الديون المتبقية', value: `${formatNumEn(sum.debtAmount)} ر.ي`, highlight: true },
      ],
      fileName: singleRow ? `كشف_حساب_${singleRow.name}` : 'تقرير_المحاسبة_والديون',
      sharePhone: singleRow?.phone || '',
      shareText,
    });
  };

  // Helper to render Stock 3+3+2 Grid
  const renderDenominationGrid = (countsMap: Record<string, number>) => (
    <div dir="rtl" className="grid grid-cols-6 gap-2">
      {STOCK_DENOMINATIONS.map((spec) => {
        const count = Math.max(0, Number(countsMap[spec.packageId] ?? 0));
        return (
          <div
            key={spec.packageId}
            className={`${spec.gridSpanClass} ${spec.tileClasses} rounded-xl border-2 py-2 px-1.5 flex flex-col items-center justify-center text-center shadow-xs`}
          >
            <span className="text-[11px] font-bold leading-snug whitespace-nowrap">{spec.label}</span>
            <div className="mt-0.5 flex items-baseline justify-center gap-1 tabular-nums">
              <span className="text-base sm:text-lg font-extrabold leading-tight">
                {formatCount(count, hideNumbers)}
              </span>
              <span className="text-[10px] font-bold opacity-85">كرت</span>
            </div>
          </div>
        );
      })}
    </div>
  );

  const TABS: Array<{
    id: ReportTabId;
    label: string;
    icon: React.FC<{ className?: string }>;
    inactiveClass: string;
    activeClass: string;
  }> = [
    {
      id: 'customer_sales',
      label: 'مبيعات الزبائن',
      icon: TrendingUp,
      inactiveClass:
        'border-emerald-500 bg-emerald-50/90 text-emerald-800 hover:bg-emerald-100/90 dark:border-emerald-400/80 dark:bg-emerald-950/40 dark:text-emerald-200 dark:hover:bg-emerald-900/50',
      activeClass:
        'border-emerald-400 bg-gradient-to-l from-[#047857] to-[#10B981] text-white shadow-md',
    },
    {
      id: 'available_stock',
      label: 'المخزون المتوفر',
      icon: Package,
      inactiveClass:
        'border-blue-500 bg-blue-50/90 text-blue-800 hover:bg-blue-100/90 dark:border-blue-400/80 dark:bg-blue-950/40 dark:text-blue-200 dark:hover:bg-blue-900/50',
      activeClass:
        'border-blue-400 bg-gradient-to-l from-[#1D4ED8] to-[#3B82F6] text-white shadow-md',
    },
    {
      id: 'topup_history',
      label: 'سجل التغذيات',
      icon: Layers,
      inactiveClass:
        'border-violet-500 bg-violet-50/90 text-violet-800 hover:bg-violet-100/90 dark:border-violet-400/80 dark:bg-violet-950/40 dark:text-violet-200 dark:hover:bg-violet-900/50',
      activeClass:
        'border-violet-400 bg-gradient-to-l from-[#6D28D9] to-[#8B5CF6] text-white shadow-md',
    },
    {
      id: 'accounting_debts',
      label: 'المحاسبة والديون',
      icon: Wallet,
      inactiveClass:
        'border-amber-500 bg-amber-50/90 text-amber-900 hover:bg-amber-100/90 dark:border-amber-400/80 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-900/50',
      activeClass:
        'border-amber-400 bg-gradient-to-l from-[#B45309] to-[#F59E0B] text-white shadow-md',
    },
  ];

  const PERIOD_OPTIONS: Array<{ id: PeriodFilter; label: string }> = [
    { id: 'today', label: 'اليوم' },
    { id: 'week', label: 'أسبوع' },
    { id: 'month', label: 'شهر' },
    { id: 'all', label: 'الكل' },
    { id: 'date', label: 'تاريخ محدد' },
  ];

  return (
    <div dir="rtl" className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
      {/* 4 COMPLETELY INDEPENDENT COLOR-CODED TABS */}
      <div className="shrink-0 grid grid-cols-2 gap-2">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[48px] px-2 sm:px-3 py-1.5 rounded-2xl border text-[11px] sm:text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all leading-tight text-center shadow-sm ${
                active ? tab.activeClass : tab.inactiveClass
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="whitespace-normal break-words leading-snug">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* FIXED PINNED HEADER FOR TAB 4 («المحاسبة والديون»): ALWAYS VISIBLE TOTAL AMOUNTS DUE */}
      {activeTab === 'accounting_debts' && (
        <div className="shrink-0 rounded-2xl bg-gradient-to-l from-[#0F2147] via-[#12367A] to-[#1D4ED8] border-2 border-[#F59E0B]/85 px-3.5 py-2.5 text-white shadow-md space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] sm:text-xs font-extrabold text-amber-200 flex items-center gap-1.5 leading-snug">
                <Wallet className="w-4 h-4 text-[#FDE68A] shrink-0" />
                <span>إجمالي المبالغ المستحقة (الديون)</span>
              </div>
              <div
                className={`mt-0.5 text-xl sm:text-2xl font-black tracking-tight tabular-nums whitespace-nowrap ${
                  accountingData.totals.debtAmount > 0 ? 'text-[#FDE68A]' : 'text-emerald-300'
                }`}
              >
                {formatYER(accountingData.totals.debtAmount, hideNumbers)}
              </div>
            </div>

            <div className="flex flex-col items-end gap-1 shrink-0">
              <span
                className={`px-2.5 py-0.5 rounded-xl text-[10.5px] font-extrabold border tabular-nums whitespace-nowrap ${
                  accountingData.totals.debtAmount > 0
                    ? 'bg-red-600/90 border-red-300/80 text-white'
                    : 'bg-emerald-600/90 border-emerald-300/80 text-white'
                }`}
              >
                {accountingData.totals.debtAmount > 0
                  ? `${formatCount(accountingData.rows.filter((r) => r.debtAmount > 0).length, hideNumbers)} حساب مدين`
                  : 'متوازن بدون ديون'}
              </span>
              <span className="text-[10.5px] font-bold text-blue-100 tabular-nums whitespace-nowrap">
                المدفوع: {formatYER(accountingData.totals.paidAmount, hideNumbers)} •{' '}
                {formatCount(accountingData.rows.length, hideNumbers)} حساب
              </span>
            </div>
          </div>

          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('total_accounts')}
              className="w-full min-h-[36px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm border border-emerald-300/50"
            >
              <Wallet className="w-3.5 h-3.5 text-[#FDE68A] shrink-0" />
              <span>الحساب الإجمالي وتسليم المبالغ والخصم الفوري</span>
            </button>
          )}
        </div>
      )}

      {/* SCROLLABLE ACTIVE TAB BODY */}
      <div className="flex-1 min-h-0 min-w-0 taibah-sub-scroll taibah-scroll space-y-3 pb-24">
        {/* ================================================================= */}
        {/* TAB 1: «مبيعات الزبائن»                                            */}
        {/* ================================================================= */}
        {activeTab === 'customer_sales' && (
          <>
            {/* Period Filter + Export */}
            <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/60 dark:border-blue-500/40 p-3 shadow-sm space-y-2.5">
              <div className="grid grid-cols-5 gap-1">
                {PERIOD_OPTIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSalesPeriod(p.id)}
                    className={`min-h-[34px] rounded-xl text-[10.5px] sm:text-[11px] font-extrabold transition-all whitespace-nowrap px-1 ${
                      salesPeriod === p.id
                        ? 'bg-[#0F2147] text-white border border-[#2563EB]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {salesPeriod === 'date' && (
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <input
                    type="date"
                    value={salesSpecificDate}
                    onChange={(e) => setSalesSpecificDate(e.target.value)}
                    className="flex-1 min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-extrabold"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[160px]">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="text"
                    value={salesSearch}
                    onChange={(e) => setSalesSearch(e.target.value)}
                    placeholder="بحث باسم البائع أو الزبون أو الهاتف..."
                    className="w-full min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 pr-9 pl-3 text-xs font-bold focus:border-[#2563EB] focus:outline-none"
                  />
                </div>

                {!isClient && (
                  <select
                    value={salesSelectedPerson}
                    onChange={(e) => setSalesSelectedPerson(e.target.value)}
                    className="min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-extrabold max-w-[180px]"
                  >
                    <option value="all">كل البائعين</option>
                    {scopedUsers.map((u) => (
                      <option key={u.uid} value={u.uid}>
                        {u.name} ({getRoleArabicLabel(u.role)})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleExportCustomerSales('pdf')}
                  className="h-9 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <FileDown className="w-4 h-4" />
                  <span>تصدير PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportCustomerSales('wa')}
                  className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Send className="w-4 h-4" />
                  <span>مشاركة واتساب</span>
                </button>
              </div>
            </div>

            {/* Customer Sales Dedicated Summary Card */}
            <div className="rounded-2xl bg-gradient-to-l from-[#0F2147] via-[#163269] to-[#1D4ED8] border-[1.5px] border-[#2563EB]/70 p-3.5 text-white shadow-md space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-white/10 border border-white/15 p-2.5 text-center">
                  <div className="text-[10.5px] font-bold text-blue-100">عدد الكروت المباعة للزبائن</div>
                  <div className="text-lg font-extrabold tabular-nums mt-0.5 whitespace-nowrap">
                    {formatCount(customerSalesData.totalCards, hideNumbers)} كرت
                  </div>
                </div>
                <div className="rounded-xl bg-white/10 border border-white/15 p-2.5 text-center">
                  <div className="text-[10.5px] font-bold text-blue-100">إجمالي القيمة</div>
                  <div className="text-lg font-extrabold text-emerald-300 tabular-nums mt-0.5 whitespace-nowrap">
                    {formatYER(customerSalesData.totalValue, hideNumbers)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-white/15 border border-blue-200/35 px-3 py-2 flex items-center gap-2 text-xs font-extrabold">
                <Award className="w-4 h-4 text-emerald-300 shrink-0" />
                <span className="truncate">
                  {customerSalesData.topSeller
                    ? `🏆 الأكثر مبيعاً: ${customerSalesData.topSeller.sellerName} — ${formatCount(customerSalesData.topSeller.cardsCount, hideNumbers)} كرت`
                    : '🏆 الأكثر مبيعاً: لا توجد مبيعات زبائن في هذه الفترة'}
                </span>
              </div>
            </div>

            {/* Ranked Sellers List */}
            {customerSalesData.ranked.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/40 p-8 text-center">
                <TrendingUp className="w-9 h-9 mx-auto text-[#1D4ED8] mb-2" />
                <h3 className="text-sm font-extrabold">لا توجد مبيعات زبائن في هذه الفترة (0)</h3>
                <p className="text-xs text-slate-500 mt-1">
                  يعرض هذا التبويب مبيعات المستهلك المباشرة فقط دون فواتير الجملة والتغذيات.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {customerSalesData.ranked.slice(0, salesVisibleLimit).map((row, idx) => (
                  <SellerSalesCard
                    key={row.sellerId}
                    row={row}
                    rank={idx + 1}
                    expanded={expandedSellerId === row.sellerId}
                    hideNumbers={hideNumbers}
                    onToggle={() =>
                      setExpandedSellerId((prev) => (prev === row.sellerId ? null : row.sellerId))
                    }
                    onExportPdf={() => handleExportCustomerSales('pdf', row)}
                    onExportWa={() => handleExportCustomerSales('wa', row)}
                  />
                ))}

                {customerSalesData.ranked.length > salesVisibleLimit && (
                  <button
                    type="button"
                    onClick={() => setSalesVisibleLimit((n) => n + PAGE_SIZE)}
                    className="w-full h-11 rounded-xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] text-[#0F2147] dark:text-blue-200 text-xs font-extrabold"
                  >
                    عرض المزيد ({formatNumEn(customerSalesData.ranked.length - salesVisibleLimit)} متبقي)
                  </button>
                )}

                {/* Grand Total Row */}
                <div className="rounded-2xl bg-[#0F2147] text-white px-4 py-3 flex items-center justify-between gap-2 text-xs font-extrabold tabular-nums">
                  <span>الإجمالي الكلي ({formatNumEn(customerSalesData.totalInvoices)} عملية)</span>
                  <span className="whitespace-nowrap">
                    {formatCount(customerSalesData.totalCards, hideNumbers)} كرت •{' '}
                    {formatYER(customerSalesData.totalValue, hideNumbers)}
                  </span>
                </div>
              </div>
            )}
          </>
        )}

        {/* ================================================================= */}
        {/* TAB 2: «المخزون المتوفر» (Live onSnapshot + 3+3+2 + Reconciliation) */}
        {/* ================================================================= */}
        {activeTab === 'available_stock' && (
          <>
            {/* Role-Isolated Filter Bar (Hidden completely for Clients) */}
            {!isClient && (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/60 dark:border-blue-500/40 p-3 shadow-sm space-y-2.5">
                {isAdmin && (
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'all', label: 'الكل' },
                        { id: 'agents', label: 'الوكلاء' },
                        { id: 'clients', label: 'العملاء' },
                      ] as Array<{ id: StockRoleScope; label: string }>
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setStockRoleScope(s.id);
                          setStockSelectedPerson('all');
                        }}
                        className={`min-h-[36px] rounded-xl text-xs font-extrabold transition-all ${
                          stockRoleScope === s.id
                            ? 'bg-[#0F2147] text-white border border-[#2563EB]'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[150px]">
                    <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      inputMode="text"
                      value={stockSearch}
                      onChange={(e) => setStockSearch(e.target.value)}
                      placeholder={isAdmin ? 'بحث عن وكيل أو عميل...' : 'بحث في عملائي...'}
                      className="w-full min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 pr-9 pl-3 text-xs font-bold focus:border-[#2563EB] focus:outline-none"
                    />
                  </div>

                  <select
                    value={stockSelectedPerson}
                    onChange={(e) => setStockSelectedPerson(e.target.value)}
                    className="min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-extrabold max-w-[200px]"
                  >
                    {isAdmin ? (
                      <>
                        <option value="all">الكل في النطاق</option>
                        <option value="admin_vault">خزنة الإدارة العامة فقط</option>
                      </>
                    ) : (
                      <>
                        <option value="all">مخزوني + كل عملائي</option>
                        <option value="my_stock">مخزوني الشخصي فقط</option>
                        <option value="all_clients">إجمالي كل عملائي</option>
                      </>
                    )}
                    {stockPersonOptions.map((u) => (
                      <option key={u.uid} value={u.uid}>
                        {u.name} ({getRoleArabicLabel(u.role)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Non-Clipping Dark Navy Header Bar */}
            <div className="rounded-2xl bg-gradient-to-l from-[#0F2147] via-[#163269] to-[#1D4ED8] border-[1.5px] border-[#2563EB]/70 px-3.5 py-3 shadow-md flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-xl bg-white/15 border border-blue-300/50 text-blue-100 flex items-center justify-center shrink-0">
                  <Package className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs sm:text-sm font-extrabold text-white leading-snug break-words">
                    إجمالي المخزون المتوفر:{' '}
                    <span className="tabular-nums whitespace-nowrap">
                      {formatCount(availableStockData.grandTotal, hideNumbers)} كرت
                    </span>
                  </div>
                  <div className="text-[10.5px] font-bold text-blue-100">
                    {!liveCardsReady && isOnline
                      ? 'جاري مزامنة المخزون المباشر...'
                      : isOnline
                        ? 'مرتبط لحظياً بالكروت غير المباعة'
                        : 'عرض فوري من الذاكرة المحلية (أوفلاين)'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setSoldArchiveLimit((prev) => prev + 50)}
                    className="shrink-0 min-h-[36px] px-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-blue-200/60 text-[11px] font-extrabold whitespace-nowrap"
                  >
                    {soldArchiveLimit > 0 ? `أرشيف مباع (+50)` : 'تحميل الأرشيف المباع'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={isRefreshingInventory}
                  onClick={() => {
                    setStockRefreshNonce((n) => n + 1);
                    void refreshMyInventory(true);
                  }}
                  className="shrink-0 min-h-[36px] px-3.5 rounded-xl bg-white text-[#0F2147] border border-blue-200 text-xs font-extrabold flex items-center gap-1.5 shadow-xs whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-[#1D4ED8] ${isRefreshingInventory ? 'animate-spin' : ''}`} />
                  <span>تحديث</span>
                </button>
              </div>
            </div>

            {/* Frame 1: Electronic Cards (3+3+2) */}
            <section className="rounded-2xl border-[1.5px] border-[#163269] dark:border-blue-500/45 bg-white dark:bg-slate-900 p-3 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-lg bg-[#0F2147] text-white flex items-center justify-center shrink-0">
                    <CreditCard className="w-4 h-4" />
                  </span>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                    الكروت الإلكترونية
                  </h3>
                </div>
                <span className="shrink-0 px-2.5 py-1 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-300 dark:border-blue-700 text-xs font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap">
                  الإجمالي: {formatCount(availableStockData.totalElectronic, hideNumbers)} كرت
                </span>
              </div>
              {renderDenominationGrid(availableStockData.electronicByPkg)}
            </section>

            {/* Frame 2: Paper Cards (3+3+2) */}
            <section className="rounded-2xl border-[1.5px] border-[#163269] dark:border-blue-500/45 bg-white dark:bg-slate-900 p-3 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-lg bg-[#1D4ED8] text-white flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4" />
                  </span>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                    الكروت الورقية
                  </h3>
                </div>
                <span className="shrink-0 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-extrabold text-slate-800 dark:text-slate-100 tabular-nums whitespace-nowrap">
                  الإجمالي: {formatCount(availableStockData.totalPaper, hideNumbers)} كرت
                </span>
              </div>
              {renderDenominationGrid(availableStockData.paperByPkg)}
            </section>

            {/* Collapsible Mathematical Reconciliation Card */}
            <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/65 dark:border-blue-500/40 overflow-hidden shadow-sm">
              <button
                type="button"
                onClick={() => setReconciliationOpen((v) => !v)}
                className="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-right"
              >
                <span className="flex items-center gap-2 text-xs font-extrabold text-[#0F2147] dark:text-blue-200">
                  <Scale className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <span>مطابقة الجرد الرياضي (إجمالي المستلم = المباع + المتبقي + المسحوب)</span>
                </span>
                {reconciliationOpen ? (
                  <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                )}
              </button>

              {reconciliationOpen && (
                <div className="px-3.5 pb-3.5 pt-1 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                    <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 p-2">
                      <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">إجمالي المستلم</div>
                      <div className="text-sm font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums">
                        {formatCount(availableStockData.reconciliation.received, hideNumbers)}
                      </div>
                    </div>
                    <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-2">
                      <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">المباع</div>
                      <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums">
                        {formatCount(availableStockData.reconciliation.sold, hideNumbers)}
                      </div>
                    </div>
                    <div className="rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 p-2">
                      <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">المتبقي حالياً</div>
                      <div className="text-sm font-extrabold text-indigo-700 dark:text-indigo-300 tabular-nums">
                        {formatCount(availableStockData.reconciliation.remaining, hideNumbers)}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2">
                      <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">المسحوب / المرتجع</div>
                      <div className="text-sm font-extrabold text-slate-800 dark:text-slate-200 tabular-nums">
                        {formatCount(availableStockData.reconciliation.recalledOrReturned, hideNumbers)}
                      </div>
                    </div>
                  </div>
                  <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700 px-3 py-2 flex items-center justify-center gap-1.5 text-[11px] font-extrabold text-emerald-800 dark:text-emerald-300 tabular-nums">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      مطابق 100%: {formatNumEn(availableStockData.reconciliation.received)} ={' '}
                      {formatNumEn(availableStockData.reconciliation.sold)} +{' '}
                      {formatNumEn(availableStockData.reconciliation.remaining)} +{' '}
                      {formatNumEn(availableStockData.reconciliation.recalledOrReturned)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Export buttons for Tab 2 */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleExportAvailableStock('pdf')}
                className="h-10 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
              >
                <FileDown className="w-4 h-4" />
                <span>تصدير المخزون PDF</span>
              </button>
              <button
                type="button"
                onClick={() => handleExportAvailableStock('wa')}
                className="h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
              >
                <Send className="w-4 h-4" />
                <span>مشاركة المخزون واتساب</span>
              </button>
            </div>
          </>
        )}

        {/* ================================================================= */}
        {/* TAB 3: «سجل التغذيات»                                              */}
        {/* ================================================================= */}
        {activeTab === 'topup_history' && (
          <>
            <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/60 dark:border-blue-500/40 p-3 shadow-sm space-y-2.5">
              <div className="grid grid-cols-5 gap-1">
                {PERIOD_OPTIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setTopupPeriod(p.id)}
                    className={`min-h-[34px] rounded-xl text-[10.5px] sm:text-[11px] font-extrabold transition-all whitespace-nowrap px-1 ${
                      topupPeriod === p.id
                        ? 'bg-[#0F2147] text-white border border-[#2563EB]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {topupPeriod === 'date' && (
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <input
                    type="date"
                    value={topupSpecificDate}
                    onChange={(e) => setTopupSpecificDate(e.target.value)}
                    className="flex-1 min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-extrabold"
                  />
                </div>
              )}

              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'all', label: 'الكل' },
                    { id: 'admin', label: 'من الإدارة' },
                    { id: 'agent', label: 'من الوكيل' },
                  ] as Array<{ id: TopupSourceFilter; label: string }>
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setTopupSourceFilter(s.id)}
                    className={`min-h-[34px] rounded-xl text-xs font-extrabold transition-all ${
                      topupSourceFilter === s.id
                        ? 'bg-[#1D4ED8] text-white shadow-xs'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  inputMode="text"
                  value={topupSearch}
                  onChange={(e) => setTopupSearch(e.target.value)}
                  placeholder="بحث باسم المستلم أو الوكيل لإصدار كشف استلام مخصص..."
                  className="w-full min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 pr-9 pl-8 text-xs font-bold focus:border-[#2563EB] focus:outline-none"
                />
                {topupSearch && (
                  <button
                    type="button"
                    onClick={() => setTopupSearch('')}
                    aria-label="مسح البحث"
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleExportTopupHistory('pdf')}
                  className="h-9 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <FileDown className="w-4 h-4" />
                  <span>تصدير PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportTopupHistory('wa')}
                  className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Send className="w-4 h-4" />
                  <span>مشاركة واتساب</span>
                </button>
              </div>
            </div>

            {/* Dedicated Receipt Summary Strip */}
            <div className="rounded-2xl bg-gradient-to-l from-[#0F2147] via-[#163269] to-[#1D4ED8] border-[1.5px] border-[#2563EB]/70 p-3 text-white shadow-sm grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-[10px] font-bold text-blue-100">عدد الدفعات</div>
                <div className="text-base font-extrabold tabular-nums">
                  {formatCount(topupHistoryData.totalBatches, hideNumbers)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold text-blue-100">إجمالي الكروت</div>
                <div className="text-base font-extrabold tabular-nums whitespace-nowrap">
                  {formatCount(topupHistoryData.totalCards, hideNumbers)} كرت
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold text-blue-100">إجمالي القيمة</div>
                <div className="text-base font-extrabold text-emerald-300 tabular-nums whitespace-nowrap">
                  {formatYER(topupHistoryData.totalAmount, hideNumbers)}
                </div>
              </div>
            </div>

            {topupHistoryData.batches.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/40 p-8 text-center">
                <Layers className="w-9 h-9 mx-auto text-[#1D4ED8] mb-2" />
                <h3 className="text-sm font-extrabold">لا توجد دفعات تغذية مطابقة حالياً (0)</h3>
              </div>
            ) : (
              <div className="space-y-2.5">
                {topupHistoryData.batches.slice(0, topupVisibleLimit).map((batch) => (
                  <TopupBatchCard key={batch.id} batch={batch} hideNumbers={hideNumbers} />
                ))}
                {topupHistoryData.batches.length > topupVisibleLimit && (
                  <button
                    type="button"
                    onClick={() => setTopupVisibleLimit((n) => n + PAGE_SIZE)}
                    className="w-full h-11 rounded-xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] text-[#0F2147] dark:text-blue-200 text-xs font-extrabold"
                  >
                    عرض المزيد ({formatNumEn(topupHistoryData.batches.length - topupVisibleLimit)} متبقي)
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {/* ================================================================= */}
        {/* TAB 4: «المحاسبة والديون» (Zero-Clipping Financial Statements)     */}
        {/* ================================================================= */}
        {activeTab === 'accounting_debts' && (
          <>
            <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/60 dark:border-blue-500/40 p-3 shadow-sm space-y-2.5">
              <div className="grid grid-cols-5 gap-1">
                {PERIOD_OPTIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setAccPeriod(p.id)}
                    className={`min-h-[34px] rounded-xl text-[10.5px] sm:text-[11px] font-extrabold transition-all whitespace-nowrap px-1 ${
                      accPeriod === p.id
                        ? 'bg-[#0F2147] text-white border border-[#2563EB]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {accPeriod === 'date' && (
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <input
                    type="date"
                    value={accSpecificDate}
                    onChange={(e) => setAccSpecificDate(e.target.value)}
                    className="flex-1 min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-extrabold"
                  />
                </div>
              )}

              {!isClient && (
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="text"
                    value={accSearch}
                    onChange={(e) => setAccSearch(e.target.value)}
                    placeholder="بحث باسم الوكيل أو العميل أو رقم الهاتف..."
                    className="w-full min-h-[38px] rounded-xl border border-[#163269]/50 dark:border-blue-500/40 bg-slate-50 dark:bg-slate-800 pr-9 pl-3 text-xs font-bold focus:border-[#2563EB] focus:outline-none"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleExportAccounting('pdf')}
                  className="h-9 rounded-xl bg-[#0F2147] hover:bg-[#163269] text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <FileDown className="w-4 h-4" />
                  <span>تصدير المحاسبة PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportAccounting('wa')}
                  className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Send className="w-4 h-4" />
                  <span>مشاركة واتساب</span>
                </button>
              </div>
            </div>

            {/* 6 Clean Non-Clipping Financial Summary Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 p-3 text-center shadow-xs">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">حق الإدارة</div>
                <div className="text-sm sm:text-base font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap mt-1">
                  {formatYER(accountingData.totals.adminRight, hideNumbers)}
                </div>
              </div>
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 p-3 text-center shadow-xs">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">حق الوكيل</div>
                <div className="text-sm sm:text-base font-extrabold text-indigo-700 dark:text-indigo-300 tabular-nums whitespace-nowrap mt-1">
                  {formatYER(accountingData.totals.agentRight, hideNumbers)}
                </div>
              </div>
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 p-3 text-center shadow-xs">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">حق العميل</div>
                <div className="text-sm sm:text-base font-extrabold text-sky-700 dark:text-sky-300 tabular-nums whitespace-nowrap mt-1">
                  {formatYER(accountingData.totals.clientRight, hideNumbers)}
                </div>
              </div>
              <div className="rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/35 border-[1.5px] border-emerald-500/70 p-3 text-center shadow-xs">
                <div className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300">المدفوع</div>
                <div className="text-sm sm:text-base font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap mt-1">
                  {formatYER(accountingData.totals.paidAmount, hideNumbers)}
                </div>
              </div>
              <div className="rounded-2xl bg-red-50/70 dark:bg-red-950/35 border-[1.5px] border-red-500/70 p-3 text-center shadow-xs">
                <div className="text-[11px] font-bold text-red-800 dark:text-red-300">المتبقي / الديون</div>
                <div className="text-sm sm:text-base font-extrabold text-red-700 dark:text-red-300 tabular-nums whitespace-nowrap mt-1">
                  {formatYER(accountingData.totals.debtAmount, hideNumbers)}
                </div>
              </div>
              <div className="rounded-2xl bg-slate-100/90 dark:bg-slate-800 border-[1.5px] border-slate-300 dark:border-slate-700 p-3 text-center shadow-xs">
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">المرتجع</div>
                <div className="text-sm sm:text-base font-extrabold text-slate-800 dark:text-slate-100 tabular-nums whitespace-nowrap mt-1">
                  {formatYER(accountingData.totals.returnedAmount, hideNumbers)}
                </div>
              </div>
            </div>

            {accountingData.rows.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269]/40 p-8 text-center">
                <Wallet className="w-9 h-9 mx-auto text-[#1D4ED8] mb-2" />
                <h3 className="text-sm font-extrabold">لا توجد حركات محاسبية في هذه الفترة (0)</h3>
              </div>
            ) : (
              <div className="space-y-2.5 min-w-0 max-w-full">
                {/* View Mode Switcher + Horizontal Scroll Hint */}
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[11px] font-extrabold text-slate-600 dark:text-slate-300">
                    {accViewMode === 'table'
                      ? 'اسحب الجدول أفقياً فقط لعرض جميع الأعمدة ↔'
                      : 'عرض البطاقات التفصيلية'}
                  </span>
                  <div className="inline-flex rounded-xl bg-slate-200/80 dark:bg-slate-800 p-0.5 border border-slate-300/80 dark:border-slate-700">
                    <button
                      type="button"
                      onClick={() => setAccViewMode('table')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-colors ${
                        accViewMode === 'table'
                          ? 'bg-[#12367A] text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      جدول أفقي
                    </button>
                    <button
                      type="button"
                      onClick={() => setAccViewMode('cards')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-colors ${
                        accViewMode === 'cards'
                          ? 'bg-[#12367A] text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      بطاقات
                    </button>
                  </div>
                </div>

                {accViewMode === 'table' ? (
                  <div className="w-full max-w-full min-w-0 rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#1E3A8A]/70 dark:border-blue-500/45 shadow-sm overflow-hidden">
                    <div className="taibah-table-scroll-x taibah-scroll">
                      <table className="w-full min-w-[780px] text-right border-collapse">
                        <thead>
                          <tr className="bg-[#0F2147] text-white text-[11px] font-extrabold border-b border-blue-400/30">
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">#</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">الحساب / الاسم</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">الكروت</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">حق الإدارة</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">حق الوكيل</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">حق العميل</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center text-emerald-300">
                              المدفوع
                            </th>
                            <th className="py-2.5 px-3 whitespace-nowrap text-center text-[#FDE68A] bg-red-900/55">
                              المستحق / الدين
                            </th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">المرتجع</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">إجراءات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                          {accountingData.rows.slice(0, accVisibleLimit).map((row, idx) => (
                            <tr
                              key={row.uid}
                              className="hover:bg-blue-50/50 dark:hover:bg-slate-800/60 transition-colors"
                            >
                              <td className="py-2.5 px-2.5 text-center font-extrabold text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                {idx + 1}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <div className="font-extrabold text-slate-900 dark:text-white">
                                  {row.name}
                                </div>
                                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                                  {row.roleLabel} • {formatNumEn(row.discountRate)}%
                                  {row.phone ? ` • ${row.phone}` : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-center font-extrabold text-[#12367A] dark:text-blue-200 tabular-nums whitespace-nowrap">
                                {formatCount(row.totalCards, hideNumbers)}
                              </td>
                              <td className="py-2.5 px-2.5 text-center font-extrabold text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap">
                                {formatYER(row.adminRight, hideNumbers)}
                              </td>
                              <td className="py-2.5 px-2.5 text-center font-bold text-indigo-700 dark:text-indigo-300 tabular-nums whitespace-nowrap">
                                {formatYER(row.agentRight, hideNumbers)}
                              </td>
                              <td className="py-2.5 px-2.5 text-center font-bold text-sky-700 dark:text-sky-300 tabular-nums whitespace-nowrap">
                                {formatYER(row.clientRight, hideNumbers)}
                              </td>
                              <td className="py-2.5 px-2.5 text-center font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap">
                                {formatYER(row.paidAmount, hideNumbers)}
                              </td>
                              <td
                                className={`py-2.5 px-3 text-center font-black tabular-nums whitespace-nowrap ${
                                  row.debtAmount > 0
                                    ? 'bg-red-50/85 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                                    : 'bg-emerald-50/60 dark:bg-emerald-950/25 text-emerald-700 dark:text-emerald-300'
                                }`}
                              >
                                {formatYER(row.debtAmount, hideNumbers)}
                              </td>
                              <td className="py-2.5 px-2.5 text-center font-bold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                                {formatYER(row.returnedAmount, hideNumbers)}
                              </td>
                              <td className="py-2.5 px-2.5 whitespace-nowrap">
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleExportAccounting('pdf', row)}
                                    title="تصدير كشف PDF"
                                    className="h-7 px-2 rounded-lg bg-[#0F2147] hover:bg-[#163269] text-white text-[10.5px] font-extrabold inline-flex items-center gap-1"
                                  >
                                    <FileDown className="w-3 h-3" />
                                    <span>PDF</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleExportAccounting('wa', row)}
                                    title="مشاركة واتساب"
                                    className="h-7 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-extrabold inline-flex items-center gap-1"
                                  >
                                    <Send className="w-3 h-3" />
                                    <span>واتساب</span>
                                  </button>
                                  {!isClient && row.profileRef && (
                                    <button
                                      type="button"
                                      onClick={() => setAuditModalUser(row.profileRef || null)}
                                      title="جرد الكروت"
                                      className="h-7 px-2 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-[#1D4ED8]/60 text-[#0F2147] dark:text-blue-200 text-[10.5px] font-extrabold inline-flex items-center gap-1"
                                    >
                                      <UserCheck className="w-3 h-3" />
                                      <span>جرد</span>
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-100 dark:bg-slate-800/90 border-t-2 border-[#1E3A8A]/60 text-xs font-black">
                            <td className="py-2.5 px-2.5 text-center" colSpan={2}>
                              الإجمالي العام ({formatCount(accountingData.rows.length, hideNumbers)} حساب)
                            </td>
                            <td className="py-2.5 px-2.5 text-center text-[#12367A] dark:text-blue-200 tabular-nums whitespace-nowrap">
                              {formatCount(
                                accountingData.rows.reduce((acc, r) => acc + r.totalCards, 0),
                                hideNumbers
                              )}
                            </td>
                            <td className="py-2.5 px-2.5 text-center text-[#0F2147] dark:text-blue-200 tabular-nums whitespace-nowrap">
                              {formatYER(accountingData.totals.adminRight, hideNumbers)}
                            </td>
                            <td className="py-2.5 px-2.5 text-center text-indigo-700 dark:text-indigo-300 tabular-nums whitespace-nowrap">
                              {formatYER(accountingData.totals.agentRight, hideNumbers)}
                            </td>
                            <td className="py-2.5 px-2.5 text-center text-sky-700 dark:text-sky-300 tabular-nums whitespace-nowrap">
                              {formatYER(accountingData.totals.clientRight, hideNumbers)}
                            </td>
                            <td className="py-2.5 px-2.5 text-center text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap">
                              {formatYER(accountingData.totals.paidAmount, hideNumbers)}
                            </td>
                            <td className="py-2.5 px-3 text-center bg-red-600 text-white tabular-nums whitespace-nowrap">
                              {formatYER(accountingData.totals.debtAmount, hideNumbers)}
                            </td>
                            <td className="py-2.5 px-2.5 text-center text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
                              {formatYER(accountingData.totals.returnedAmount, hideNumbers)}
                            </td>
                            <td className="py-2.5 px-2.5" />
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                ) : (
                  accountingData.rows.slice(0, accVisibleLimit).map((row) => (
                    <AccountingPersonCard
                      key={row.uid}
                      row={row}
                      hideNumbers={hideNumbers}
                      onExportPdf={() => handleExportAccounting('pdf', row)}
                      onExportWa={() => handleExportAccounting('wa', row)}
                      onOpenAudit={
                        !isClient && row.profileRef
                          ? () => setAuditModalUser(row.profileRef || null)
                          : undefined
                      }
                    />
                  ))
                )}

                {accountingData.rows.length > accVisibleLimit && (
                  <button
                    type="button"
                    onClick={() => setAccVisibleLimit((n) => n + PAGE_SIZE)}
                    className="w-full h-11 rounded-xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] text-[#0F2147] dark:text-blue-200 text-xs font-extrabold"
                  >
                    عرض المزيد ({formatNumEn(accountingData.rows.length - accVisibleLimit)} متبقي)
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Export Preview Modal */}
      <ExportPreviewModal result={exportPreview} onClose={() => setExportPreview(null)} />

      {/* Agent/Client Card Audit Modal */}
      {auditModalUser && (
        <AgentCardAuditModal
          targetUser={auditModalUser}
          hideNumbers={hideNumbers}
          onClose={() => setAuditModalUser(null)}
        />
      )}
    </div>
  );
};
