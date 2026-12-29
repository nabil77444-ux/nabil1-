import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  MessageSquare,
  Printer,
  Send,
  Share2,
  X,
} from 'lucide-react';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import {
  openSmsShare,
  openWhatsAppShare,
  printRoyalDocument,
  type PrintableDocumentPayload,
} from '../lib/exportUtils';
import { useFeedback } from '../lib/feedback';
import {
  formatDateTimeAr,
  SUPER_ADMIN_CONFIG,
  TAIBAH_ASSETS,
  type AppSettingsDoc,
  type SaleDoc,
} from '../types/taibah';
import {
  buildSingleSaleBreakdown,
  formatDenominationFormula,
  formatNumEn,
  getBuyerPriceTierLabel,
  getBuyerRoleArabicLabel,
  toPrintableBreakdownItems,
} from '../utils/salesBreakdown';

export interface WholesaleInvoiceModalProps {
  sale: SaleDoc | null;
  operationTitle?: string;
  currentBalance?: number | null;
  appSettings?: AppSettingsDoc;
  defaultIncludeCardNumbers?: boolean;
  onClose: () => void;
}

function getPaymentMethodLabel(method?: SaleDoc['paymentMethod']): string {
  if (method === 'credit') return 'آجل (على الحساب)';
  if (method === 'partial') return 'دفع جزئي';
  return 'نقداً';
}

export const WholesaleInvoiceModal: React.FC<WholesaleInvoiceModalProps> = ({
  sale,
  operationTitle,
  currentBalance,
  appSettings,
  defaultIncludeCardNumbers,
  onClose,
}) => {
  const { notifySuccess, notifyError } = useFeedback();
  const hasCardNumbers = Boolean(sale?.cardNumbers && sale.cardNumbers.length > 0);
  const [includeCardNumbers, setIncludeCardNumbers] = useState<boolean>(() => {
    if (defaultIncludeCardNumbers !== undefined) return defaultIncludeCardNumbers;
    if (!sale) return false;
    const count = sale.cardNumbers?.length || 0;
    return count > 0 && count <= 30;
  });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!sale) {
      setCopied(false);
      return;
    }
    if (defaultIncludeCardNumbers !== undefined) {
      setIncludeCardNumbers(defaultIncludeCardNumbers);
    } else {
      const count = sale.cardNumbers?.length || 0;
      setIncludeCardNumbers(count > 0 && count <= 30);
    }
    setCopied(false);
  }, [sale?.id, sale?.cardNumbers?.length, defaultIncludeCardNumbers]);

  const invoiceMeta = useMemo(() => {
    if (!sale) return null;
    const title =
      operationTitle ||
      (sale.saleType === 'paper_invoice'
        ? 'فاتورة كروت ورقية بالجملة'
        : 'فاتورة كروت إلكترونية (جملة)');
    const roleLabel = getBuyerRoleArabicLabel(sale.buyerRole, sale.saleType);
    const tierLabel = getBuyerPriceTierLabel(sale.buyerRole, sale.saleType, sale.discountRate);
    const breakdown = buildSingleSaleBreakdown(sale, appSettings);
    const items = (sale.items || []).filter((it) => (it.quantity || 0) > 0 || (it.delivered || 0) > 0);
    return { title, roleLabel, tierLabel, breakdown, items };
  }, [sale, operationTitle, appSettings]);

  const formattedMessage = useMemo(() => {
    if (!sale || !invoiceMeta) return '';
    const lines = [
      '📶 شبكة طيبة نت اللاسلكية — TAIBAH NET',
      `📄 ${invoiceMeta.title}`,
      `🔢 رقم الفاتورة: ${sale.invoiceNumber || sale.id.slice(-6)}`,
      `📅 التاريخ: ${formatDateTimeAr(sale.createdAt)}`,
      `👤 المستلم: ${sale.buyerName}${sale.buyerPhone ? ` (${sale.buyerPhone})` : ''}`,
      `🏷 نوع الحساب: ${invoiceMeta.roleLabel} — ${invoiceMeta.tierLabel}`,
      '────────────────────',
      '📦 الباقات المرسلة:',
    ];
    for (const it of invoiceMeta.items) {
      const qty = it.delivered > 0 && it.delivered !== it.quantity ? it.delivered : it.quantity;
      const unit = it.unitPrice || Math.round((it.price * (sale.discountRate || 100)) / 100);
      lines.push(
        `• ${it.packageLabel}: ${formatNumEn(qty)} × ${formatNumEn(unit)} = ${formatNumEn(qty * unit)} ر.ي`
      );
    }
    lines.push('────────────────────');
    lines.push(`📊 إجمالي الكروت: ${formatNumEn(sale.deliveredCards ?? sale.totalCards)} كرت`);
    lines.push(`💰 الإجمالي: ${formatNumEn(sale.totalAmount)} ر.ي`);
    lines.push(`💳 طريقة الدفع: ${getPaymentMethodLabel(sale.paymentMethod)}`);
    lines.push(`✅ المدفوع: ${formatNumEn(sale.paidAmount)} ر.ي`);
    lines.push(`⏳ المتبقي: ${formatNumEn(sale.remainingAmount)} ر.ي`);
    if (typeof currentBalance === 'number' && Number.isFinite(currentBalance)) {
      lines.push(`🧾 الرصيد الحالي: ${formatNumEn(Math.round(currentBalance))} ر.ي`);
    }
    if (includeCardNumbers && sale.cardNumbers && sale.cardNumbers.length > 0) {
      lines.push('────────────────────');
      lines.push(`🔑 أرقام الكروت (${formatNumEn(sale.cardNumbers.length)}):`);
      lines.push(sale.cardNumbers.join(' ، '));
    }
    lines.push('────────────────────');
    lines.push(`📞 ${SUPER_ADMIN_CONFIG.developerCredit}`);
    return lines.join('\n');
  }, [sale, invoiceMeta, includeCardNumbers, currentBalance]);

  const smsMessage = useMemo(() => {
    if (!sale || !invoiceMeta) return '';
    const parts = [
      `طيبة نت - ${invoiceMeta.title}`,
      `فاتورة: ${sale.invoiceNumber || sale.id.slice(-6)}`,
      `العميل: ${sale.buyerName}`,
      `العدد: ${formatNumEn(sale.deliveredCards ?? sale.totalCards)} كرت`,
      `الإجمالي: ${formatNumEn(sale.totalAmount)} ر.ي`,
      `المدفوع: ${formatNumEn(sale.paidAmount)} | المتبقي: ${formatNumEn(sale.remainingAmount)} ر.ي`,
    ];
    if (typeof currentBalance === 'number' && Number.isFinite(currentBalance)) {
      parts.push(`الرصيد الحالي: ${formatNumEn(Math.round(currentBalance))} ر.ي`);
    }
    if (includeCardNumbers && sale.cardNumbers && sale.cardNumbers.length > 0) {
      parts.push(`الأرقام: ${sale.cardNumbers.slice(0, 15).join(', ')}`);
    }
    return parts.join('\n');
  }, [sale, invoiceMeta, includeCardNumbers, currentBalance]);

  if (!sale || !invoiceMeta) return null;

  const buildPrintable = (): PrintableDocumentPayload => ({
    title: invoiceMeta.title,
    subtitle: `رقم الفاتورة: ${sale.invoiceNumber || sale.id.slice(-6)}`,
    metaRows: [
      { label: 'اسم المستلم', value: sale.buyerName },
      { label: 'نوع الحساب', value: `${invoiceMeta.roleLabel} — ${invoiceMeta.tierLabel}` },
      { label: 'رقم الهاتف', value: sale.buyerPhone || 'غير مسجل' },
      { label: 'التاريخ والوقت', value: formatDateTimeAr(sale.createdAt) },
      { label: 'طريقة الدفع', value: getPaymentMethodLabel(sale.paymentMethod) },
    ],
    tableHeaders: ['الفئة', 'الكمية', 'سعر الكرت', 'الإجمالي'],
    tableRows: invoiceMeta.items.map((i) => {
      const unit = i.unitPrice || Math.round((i.price * (sale.discountRate || 100)) / 100);
      const qty = i.delivered > 0 ? i.delivered : i.quantity;
      return [
        i.packageLabel,
        formatNumEn(qty),
        `${formatNumEn(unit)} ر.ي`,
        formatDenominationFormula(qty, unit, unit * qty),
      ];
    }),
    breakdownTitle: 'ملخص الفئات المرسلة',
    breakdownItems: toPrintableBreakdownItems(invoiceMeta.breakdown),
    summaryRows: [
      { label: 'إجمالي الكروت', value: `${formatNumEn(sale.deliveredCards ?? sale.totalCards)} كرت` },
      { label: 'المدفوع', value: `${formatNumEn(sale.paidAmount)} ر.ي` },
      { label: 'المتبقي', value: `${formatNumEn(sale.remainingAmount)} ر.ي` },
      ...(typeof currentBalance === 'number' && Number.isFinite(currentBalance)
        ? [{ label: 'الرصيد الحالي', value: `${formatNumEn(Math.round(currentBalance))} ر.ي` }]
        : []),
      { label: 'المبلغ الإجمالي', value: `${formatNumEn(sale.totalAmount)} ر.ي`, highlight: true },
    ],
    extraSectionTitle: includeCardNumbers && hasCardNumbers ? 'أرقام الكروت المرسلة' : undefined,
    extraLines: includeCardNumbers && hasCardNumbers ? sale.cardNumbers || [] : [],
    fileName: `فاتورة_${sale.invoiceNumber || sale.id.slice(-6)}`,
    sharePhone: sale.buyerPhone,
    shareText: formattedMessage,
  });

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formattedMessage);
      setCopied(true);
      notifySuccess('تم النسخ ✓');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      notifyError('تعذر النسخ إلى الحافظة');
    }
  };

  const handleNativeShare = async () => {
    try {
      if (Capacitor.isNativePlatform()) {
        await Share.share({
          title: invoiceMeta.title,
          text: formattedMessage,
          dialogTitle: 'مشاركة الفاتورة',
        });
        return;
      }
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: invoiceMeta.title,
          text: formattedMessage,
        });
        return;
      }
      await handleCopy();
    } catch {
      // User cancelled share sheet
    }
  };

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-3 overflow-y-auto backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#D4AF37] shadow-2xl overflow-hidden my-auto">
        {/* Royal Header */}
        <div className="bg-gradient-to-l from-[#1A365D] via-[#13284A] to-[#0F172A] px-4 py-3.5 border-b-2 border-[#D4AF37] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-full bg-slate-950 p-0.5 border border-[#D4AF37] shrink-0 overflow-hidden">
              <img
                src={TAIBAH_ASSETS.logo}
                alt="طيبة نت"
                className="w-full h-full object-contain rounded-full"
              />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
                <h3 className="text-xs sm:text-sm font-extrabold text-white truncate">
                  شبكة طيبة نت اللاسلكية — TAIBAH NET
                </h3>
              </div>
              <p className="text-[11px] font-bold text-[#FDE68A] truncate">
                {invoiceMeta.title} • {sale.invoiceNumber || sale.id.slice(-6)}
              </p>
              <p className="text-[10px] font-semibold text-slate-300 truncate">
                {formatDateTimeAr(sale.createdAt)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="w-8 h-8 rounded-full bg-white/15 text-white hover:bg-white/25 flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-3.5 space-y-2.5 max-h-[75vh] overflow-y-auto">
          {/* Recipient Info */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-2.5 grid grid-cols-2 gap-2 text-[11px]">
            <div className="min-w-0">
              <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400">
                المستلم
              </span>
              <span className="font-extrabold text-[#0F172A] dark:text-white truncate block">
                {sale.buyerName}
              </span>
            </div>
            <div className="min-w-0">
              <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400">
                رقم الهاتف
              </span>
              <span
                dir="ltr"
                className="font-extrabold text-[#1A365D] dark:text-[#FDE68A] tabular-nums block text-right truncate"
              >
                {sale.buyerPhone || 'غير مسجل'}
              </span>
            </div>
            <div className="col-span-2 flex items-center justify-between pt-1 border-t border-slate-200/80 dark:border-slate-700/80">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                نوع الحساب
              </span>
              <span className="font-extrabold text-[#1A365D] dark:text-amber-300">
                {invoiceMeta.roleLabel} ({invoiceMeta.tierLabel})
              </span>
            </div>
          </div>

          {/* Packages Table */}
          <div className="rounded-2xl border border-[#1A365D]/30 dark:border-slate-700 overflow-hidden">
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-[#1A365D] text-white font-extrabold">
                  <th className="py-2 px-2 text-right">اسم الفئة</th>
                  <th className="py-2 px-2 text-center">الكمية</th>
                  <th className="py-2 px-2 text-center">سعر الكرت</th>
                  <th className="py-2 px-2 text-left">الإجمالي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700 bg-white dark:bg-slate-900">
                {invoiceMeta.items.map((it, idx) => {
                  const qty = it.delivered > 0 ? it.delivered : it.quantity;
                  const unit =
                    it.unitPrice || Math.round((it.price * (sale.discountRate || 100)) / 100);
                  return (
                    <tr key={`${it.packageId}_${idx}`} className="font-bold tabular-nums">
                      <td className="py-2 px-2 text-right text-[#0F172A] dark:text-white">
                        {it.packageLabel}
                      </td>
                      <td className="py-2 px-2 text-center text-[#1A365D] dark:text-blue-300">
                        {formatNumEn(qty)}
                      </td>
                      <td className="py-2 px-2 text-center text-slate-700 dark:text-slate-300">
                        {formatNumEn(unit)}
                      </td>
                      <td className="py-2 px-2 text-left font-extrabold text-[#10B981] dark:text-emerald-400">
                        {formatNumEn(qty * unit)} ر.ي
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Financial Summary */}
          <div className="rounded-2xl bg-amber-50/80 dark:bg-amber-950/25 border border-[#D4AF37]/70 p-2.5 space-y-1.5 text-[11px] font-bold">
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">إجمالي عدد الكروت</span>
              <span className="font-extrabold text-[#0F172A] dark:text-white tabular-nums">
                {formatNumEn(sale.deliveredCards ?? sale.totalCards)} كرت
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">المبلغ الإجمالي</span>
              <span className="font-extrabold text-[#1A365D] dark:text-[#FDE68A] tabular-nums">
                {formatNumEn(sale.totalAmount)} ر.ي
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">طريقة الدفع</span>
              <span className="font-extrabold text-[#0F172A] dark:text-white">
                {getPaymentMethodLabel(sale.paymentMethod)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">المبلغ المدفوع</span>
              <span className="font-extrabold text-[#10B981] dark:text-emerald-400 tabular-nums">
                {formatNumEn(sale.paidAmount)} ر.ي
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">المتبقي</span>
              <span className="font-extrabold text-[#DC2626] dark:text-red-400 tabular-nums">
                {formatNumEn(sale.remainingAmount)} ر.ي
              </span>
            </div>
            {typeof currentBalance === 'number' && Number.isFinite(currentBalance) && (
              <div className="flex items-center justify-between pt-1 border-t border-[#D4AF37]/40">
                <span className="text-[#1A365D] dark:text-[#FDE68A] font-extrabold">
                  الرصيد الحالي
                </span>
                <span className="font-extrabold text-[#1A365D] dark:text-[#FDE68A] tabular-nums">
                  {formatNumEn(Math.round(currentBalance))} ر.ي
                </span>
              </div>
            )}
          </div>

          {/* Optional Checkbox: Include Card Numbers */}
          {hasCardNumbers && (
            <label className="flex items-center gap-2 rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2 cursor-pointer select-none border border-slate-200 dark:border-slate-700">
              <input
                type="checkbox"
                checked={includeCardNumbers}
                onChange={(e) => setIncludeCardNumbers(e.target.checked)}
                className="w-4 h-4 accent-[#1A365D] rounded"
              />
              <span className="text-xs font-extrabold text-[#0F172A] dark:text-white">
                تضمين أرقام الكروت في نص الرسالة ({formatNumEn(sale.cardNumbers!.length)} كرت)
              </span>
            </label>
          )}

          {/* Action Buttons */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => openWhatsAppShare(sale.buyerPhone, formattedMessage)}
              className="min-h-[42px] rounded-xl bg-[#10B981] hover:bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow active:scale-95 transition-transform"
            >
              <Send className="w-4 h-4" />
              إرسال عبر واتساب
            </button>
            <button
              type="button"
              onClick={() => openSmsShare(sale.buyerPhone, smsMessage)}
              className="min-h-[42px] rounded-xl bg-[#1A365D] hover:bg-blue-900 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow active:scale-95 transition-transform"
            >
              <MessageSquare className="w-4 h-4 text-[#FDE68A]" />
              رسالة SMS
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="min-h-[40px] rounded-xl bg-amber-100 dark:bg-amber-950/50 border border-[#D4AF37] text-[#0F172A] dark:text-[#FDE68A] text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-transform"
            >
              {copied ? <Check className="w-4 h-4 text-[#10B981]" /> : <Copy className="w-4 h-4" />}
              {copied ? 'تم النسخ ✓' : 'نسخ الفاتورة'}
            </button>
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="min-h-[40px] rounded-xl bg-slate-800 dark:bg-slate-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-transform"
            >
              <Share2 className="w-4 h-4 text-[#FDE68A]" />
              مشاركة لأي تطبيق
            </button>
            <button
              type="button"
              onClick={() => void printRoyalDocument(buildPrintable())}
              className="min-h-[40px] rounded-xl border-2 border-[#1A365D] text-[#1A365D] dark:text-white dark:border-slate-600 text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-transform"
            >
              <Printer className="w-4 h-4" />
              طباعة
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-extrabold flex items-center justify-center active:scale-95 transition-transform"
            >
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
