import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileDown,
  ImageDown,
  MessageSquare,
  Printer,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  ShoppingCart,
  UserCheck,
  UserPlus,
  X,
  Zap,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { normalizeDigits } from '../lib/firebase';
import { getPendingSoldCardIds, getSellableCardsForPackage } from '../lib/offlineCards';
import {
  syncDirectCustomersFromCloud,
  upsertDirectCustomerCloud,
} from '../services/trueSyncEngine';
import {
  applyMessageTemplate,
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
import { PackageCardTile } from './PackageCardTile';
import { StuckCardsRecoveryPanel } from './StuckCardsRecoveryPanel';
import {
  EXCLUSIVE_PACKAGES,
  formatCount,
  formatDateTimeAr,
  formatPackageBalanceFull,
  formatYER,
  resolveDirectSaleTemplate,
  type PackageDoc,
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

interface DirectSaleScreenProps {
  hideNumbers: boolean;
}

interface RecentDirectSaleRecord {
  phone: string;
  buyerName: string;
  packageIds: string[];
  packageLabels: string[];
  timestamp: number;
}

interface PendingRepeatConfirm {
  kind: 'single' | 'batch';
  pkg?: PackageDoc;
  buyerLabel: string;
  previousPackageLabel: string;
  elapsedLabel: string;
  reasonText: string;
}

interface PendingCustomerPick {
  kind: 'single' | 'batch';
  pkg?: PackageDoc;
}

interface SavedDirectCustomer {
  key: string;
  name: string;
  phone: string;
  count: number;
  lastAt: number;
  sourceLabel?: string;
}

const RECENT_DIRECT_SALES_KEY = 'taibah_recent_direct_sales_v1';
const SAVED_DIRECT_CUSTOMERS_KEY = 'taibah_saved_direct_customers_v1';
const REPEAT_CUSTOMER_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const REPEAT_PACKAGE_WINDOW_MS = 60 * 1000; // 60 seconds

function loadSavedDirectCustomers(): SavedDirectCustomer[] {
  try {
    const raw = localStorage.getItem(SAVED_DIRECT_CUSTOMERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is SavedDirectCustomer =>
        Boolean(c && typeof c.name === 'string' && typeof c.phone === 'string')
    );
  } catch {
    return [];
  }
}

function saveDirectCustomerEntry(nameRaw: string, phoneRaw: string): SavedDirectCustomer[] {
  const cleanName = (nameRaw || '').trim();
  const cleanPhone = normalizeDigits(phoneRaw || '').replace(/[^\d+]/g, '');
  if ((!cleanName || cleanName === 'زبون مباشر') && !cleanPhone) {
    return loadSavedDirectCustomers();
  }
  const key = (cleanPhone.replace(/[^\d]/g, '') || cleanName.toLowerCase()).slice(0, 80);
  const existing = loadSavedDirectCustomers();
  const idx = existing.findIndex((c) => c.key === key);
  const now = Date.now();
  let next: SavedDirectCustomer[];
  if (idx >= 0) {
    next = existing.map((c, i) =>
      i === idx
        ? {
            ...c,
            name: cleanName && cleanName !== 'زبون مباشر' ? cleanName : c.name,
            phone: cleanPhone || c.phone,
            count: (Number(c.count) || 0) + 1,
            lastAt: now,
          }
        : c
    );
  } else {
    next = [
      {
        key,
        name: cleanName || cleanPhone,
        phone: cleanPhone,
        count: 1,
        lastAt: now,
        sourceLabel: 'مشتري سابق',
      },
      ...existing,
    ];
  }
  next.sort((a, b) => (b.count || 0) - (a.count || 0) || (b.lastAt || 0) - (a.lastAt || 0));
  const trimmed = next.slice(0, 80);
  try {
    localStorage.setItem(SAVED_DIRECT_CUSTOMERS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
  return trimmed;
}

function loadRecentDirectSales(): RecentDirectSaleRecord[] {
  try {
    const raw = localStorage.getItem(RECENT_DIRECT_SALES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - 10 * 60 * 1000;
    return parsed.filter(
      (r): r is RecentDirectSaleRecord =>
        Boolean(r && typeof r.timestamp === 'number' && r.timestamp >= cutoff)
    );
  } catch {
    return [];
  }
}

function saveRecentDirectSales(records: RecentDirectSaleRecord[]): void {
  try {
    const cutoff = Date.now() - 10 * 60 * 1000;
    const pruned = records.filter((r) => r.timestamp >= cutoff).slice(-30);
    localStorage.setItem(RECENT_DIRECT_SALES_KEY, JSON.stringify(pruned));
  } catch {
    // ignore storage errors
  }
}

function formatElapsedArabic(ms: number): string {
  const sec = Math.max(1, Math.floor(ms / 1000));
  if (sec < 60) return `قبل ${sec} ثانية`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  return remSec > 0 ? `قبل ${mins} دقيقة و ${remSec} ثانية` : `قبل ${mins} دقيقة`;
}

export const DirectSaleScreen: React.FC<DirectSaleScreenProps> = ({ hideNumbers }) => {
  const {
    profile,
    packages,
    customers,
    managedUsers,
    localOfflineCards,
    isOnline,
    appSettings,
    isRefreshingInventory,
    lastInventoryError,
    refreshMyInventory,
    executeSaleTransaction,
    updateAppSettings,
    updatePackageInfo,
    openTopupForPackage,
  } = useFirebase();
  const { notifySuccess, notifyWarning, notifyError } = useFeedback();

  const isAdmin = profile?.role === 'super_admin';

  // Silent auto-cache into IndexedDB whenever opening Direct Sale online (keeps offline pool 100% fresh without manual tap)
  const didSilentWarmupRef = useRef(false);
  useEffect(() => {
    if (!isOnline || didSilentWarmupRef.current || isRefreshingInventory || localOfflineCards.length > 0) return;
    didSilentWarmupRef.current = true;
    void refreshMyInventory(false);
  }, [isOnline, isRefreshingInventory, localOfflineCards.length, refreshMyInventory]);

  // Unified Single Source of Truth + O(1) indexed Map per package
  const isEffectivelyOffline =
    !isOnline || (typeof navigator !== 'undefined' && !navigator.onLine);

  const sellableCountByPkgMap = useMemo(() => {
    const base = packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[]);
    const pendingIds = getPendingSoldCardIds();
    const map = new Map<string, number>();
    for (const pkg of base) {
      map.set(
        pkg.id,
        getSellableCardsForPackage(localOfflineCards, pkg, profile, pendingIds).length
      );
    }
    return map;
  }, [packages, localOfflineCards, profile]);

  const displayPackages = useMemo<PackageDoc[]>(() => {
    const base = packages.length > 0 ? packages : (EXCLUSIVE_PACKAGES as PackageDoc[]);
    return base.map((pkg) => {
      const localSellable = sellableCountByPkgMap.get(pkg.id) ?? 0;
      return {
        ...pkg,
        availableCount: isEffectivelyOffline
          ? localSellable
          : Math.max(Number(pkg.availableCount) || 0, localSellable),
      };
    });
  }, [packages, sellableCountByPkgMap, isEffectivelyOffline]);

  const directTotalAvailableCards = useMemo(
    () => displayPackages.reduce((sum, p) => sum + (Number(p.availableCount) || 0), 0),
    [displayPackages]
  );

  // Consumer details (optional quick bar) + Quick Customer Picker Modal
  const [buyerName, setBuyerName] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [savedCustomers, setSavedCustomers] = useState<SavedDirectCustomer[]>(loadSavedDirectCustomers);
  const [pendingCustomerPick, setPendingCustomerPick] = useState<PendingCustomerPick | null>(null);
  const [customerPickerSearch, setCustomerPickerSearch] = useState('');

  // Cloud-sync saved direct-sale customers so they survive app resets or switching phones
  useEffect(() => {
    const uid = profile?.uid;
    if (!uid) return;
    let cancelled = false;
    void syncDirectCustomersFromCloud(uid, loadSavedDirectCustomers()).then((merged) => {
      if (cancelled || !Array.isArray(merged) || merged.length === 0) return;
      setSavedCustomers(merged);
      try {
        localStorage.setItem(SAVED_DIRECT_CUSTOMERS_KEY, JSON.stringify(merged.slice(0, 80)));
      } catch {
        // ignore storage quota errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, [profile?.uid]);

  // Anti-double-click lock + Mandatory Repeat Sale Guard
  const saleLockRef = useRef(false);
  const recentSalesRef = useRef<RecentDirectSaleRecord[]>(loadRecentDirectSales());
  const [pendingRepeatConfirm, setPendingRepeatConfirm] = useState<PendingRepeatConfirm | null>(null);

  // Multi-package cart counts
  const [cart, setCart] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);

  // Modals (clean & focused — sales history lives strictly in «المبيعات» and «التقارير»)
  const [completedSale, setCompletedSale] = useState<SaleDoc | null>(null);
  const [exportPreview, setExportPreview] = useState<ExportShareResult | null>(null);
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [templateText, setTemplateText] = useState(
    resolveDirectSaleTemplate(appSettings.directSaleMessageTemplate)
  );
  const [editingPkg, setEditingPkg] = useState<PackageDoc | null>(null);
  const [editPkgData, setEditPkgData] = useState('');
  const [editPkgHours, setEditPkgHours] = useState('');
  const [editPkgValidity, setEditPkgValidity] = useState('');

  const selectedItems = useMemo(() => {
    return displayPackages
      .map((pkg) => ({ pkg, qty: cart[pkg.id] || 0 }))
      .filter((x) => x.qty > 0);
  }, [displayPackages, cart]);

  const selectedPackagesCount = selectedItems.length;
  const selectedTotalCards = useMemo(
    () => selectedItems.reduce((s, x) => s + x.qty, 0),
    [selectedItems]
  );
  const selectedTotalAmount = useMemo(
    () => selectedItems.reduce((s, x) => s + x.pkg.price * x.qty, 0),
    [selectedItems]
  );

  const latestRef = useRef({
    cart,
    buyerName,
    buyerPhone,
  });
  latestRef.current = { cart, buyerName, buyerPhone };

  const adjustQty = useCallback((pkgId: string, delta: number) => {
    setCart((prev) => {
      const next = Math.max(0, (prev[pkgId] || 0) + delta);
      const copy = { ...prev };
      if (next === 0) delete copy[pkgId];
      else copy[pkgId] = next;
      return copy;
    });
  }, []);

  const setQtyDirect = useCallback((pkgId: string, nextQty: number) => {
    const clean = Math.max(0, Math.floor(nextQty || 0));
    setCart((prev) => {
      const copy = { ...prev };
      if (clean === 0) delete copy[pkgId];
      else copy[pkgId] = clean;
      return copy;
    });
  }, []);

  const handleIncrement = useCallback(
    (pkgId: string) => adjustQty(pkgId, 1),
    [adjustQty]
  );

  const handleDecrement = useCallback(
    (pkgId: string) => adjustQty(pkgId, -1),
    [adjustQty]
  );

  const handleClearPkg = useCallback((pkgId: string) => {
    setCart((prev) => {
      if (!prev[pkgId]) return prev;
      const copy = { ...prev };
      delete copy[pkgId];
      return copy;
    });
  }, []);

  const handleOpenEdit = useCallback((pkg: PackageDoc) => {
    setEditingPkg(pkg);
    setEditPkgData(pkg.dataLabel);
    setEditPkgHours(pkg.hoursLabel);
    setEditPkgValidity(pkg.validityLabel);
  }, []);

  const recordCompletedDirectSale = useCallback(
    (phoneRaw: string, nameRaw: string, items: Array<{ id: string; label: string }>) => {
      const cleanPhone = normalizeDigits(phoneRaw || '').replace(/[^\d]/g, '');
      const cleanName = (nameRaw || '').trim();
      const entry: RecentDirectSaleRecord = {
        phone: cleanPhone,
        buyerName: cleanName,
        packageIds: items.map((i) => i.id),
        packageLabels: items.map((i) => i.label),
        timestamp: Date.now(),
      };
      const updated = [...recentSalesRef.current, entry].slice(-30);
      recentSalesRef.current = updated;
      saveRecentDirectSales(updated);
      if ((cleanName && cleanName !== 'زبون مباشر') || cleanPhone) {
        const nextList = saveDirectCustomerEntry(cleanName, cleanPhone);
        setSavedCustomers(nextList);
        if (profile?.uid) {
          const entryKey = (cleanPhone.replace(/[^\d]/g, '') || cleanName.toLowerCase()).slice(0, 80);
          const savedEntry = nextList.find((c) => c.key === entryKey);
          if (savedEntry) {
            void upsertDirectCustomerCloud(profile.uid, savedEntry);
          }
        }
      }
    },
    [profile?.uid]
  );

  // Unified saved customer suggestions (local direct buyers + ledger customers + managed users)
  const customerPickerOptions = useMemo<SavedDirectCustomer[]>(() => {
    const byKey = new Map<string, SavedDirectCustomer>();
    const addCandidate = (name: string, phone: string, count: number, lastAt: number, sourceLabel: string) => {
      const cleanName = (name || '').trim();
      const cleanPhone = normalizeDigits(phone || '').replace(/[^\d+]/g, '');
      if ((!cleanName || cleanName === 'زبون مباشر') && !cleanPhone) return;
      const key = (cleanPhone.replace(/[^\d]/g, '') || cleanName.toLowerCase()).slice(0, 80);
      const prev = byKey.get(key);
      if (prev) {
        byKey.set(key, {
          ...prev,
          name: cleanName && cleanName !== cleanPhone ? cleanName : prev.name,
          phone: cleanPhone || prev.phone,
          count: Math.max(prev.count, count),
          lastAt: Math.max(prev.lastAt, lastAt),
        });
      } else {
        byKey.set(key, {
          key,
          name: cleanName || cleanPhone,
          phone: cleanPhone,
          count,
          lastAt,
          sourceLabel,
        });
      }
    };

    for (const sc of savedCustomers) {
      addCandidate(sc.name, sc.phone, sc.count || 1, sc.lastAt || 0, sc.sourceLabel || 'زبون مباشر سابق');
    }
    for (const c of customers || []) {
      addCandidate(c.name || '', c.phone || '', 1, 0, 'دفتر العملاء');
    }
    for (const u of managedUsers || []) {
      if (u.uid === profile?.uid) continue;
      addCandidate(u.name || '', u.phone || '', 0, 0, u.role === 'agent' ? 'وكيل' : 'عميل مسجل');
    }

    const q = normalizeDigits(customerPickerSearch).trim().toLowerCase();
    return Array.from(byKey.values())
      .filter((item) => {
        if (!q) return true;
        return item.name.toLowerCase().includes(q) || item.phone.toLowerCase().includes(q);
      })
      .sort((a, b) => (b.count || 0) - (a.count || 0) || (b.lastAt || 0) - (a.lastAt || 0))
      .slice(0, 40);
  }, [customerPickerSearch, customers, managedUsers, profile?.uid, savedCustomers]);

  const checkRepeatSaleGuard = useCallback(
    (
      phoneRaw: string,
      nameRaw: string,
      pkgIds: string[]
    ): Omit<PendingRepeatConfirm, 'kind' | 'pkg'> | null => {
      const now = Date.now();
      const cleanPhone = normalizeDigits(phoneRaw || '').replace(/[^\d]/g, '');
      const cleanName = (nameRaw || '').trim();
      const normalizedName =
        cleanName && cleanName !== 'زبون مباشر' ? cleanName.toLowerCase() : '';
      const records = recentSalesRef.current;

      // Search newest to oldest
      for (let i = records.length - 1; i >= 0; i--) {
        const rec = records[i];
        const elapsed = now - rec.timestamp;
        if (elapsed < 0 || elapsed > REPEAT_CUSTOMER_WINDOW_MS) continue;

        const samePhone = cleanPhone.length >= 6 && rec.phone === cleanPhone;
        const sameName =
          Boolean(normalizedName) &&
          Boolean(rec.buyerName) &&
          rec.buyerName !== 'زبون مباشر' &&
          rec.buyerName.trim().toLowerCase() === normalizedName;

        if (samePhone || sameName) {
          return {
            buyerLabel: cleanName || cleanPhone || rec.buyerName || rec.phone || 'نفس الزبون',
            previousPackageLabel: rec.packageLabels.join(' + ') || 'باقة سابقة',
            elapsedLabel: formatElapsedArabic(elapsed),
            reasonText: samePhone
              ? `تم البيع مسبقاً لنفس رقم الهاتف (${cleanPhone}) خلال آخر 5 دقائق.`
              : `تم البيع مسبقاً لنفس الزبون (${cleanName}) خلال آخر 5 دقائق.`,
          };
        }

        if (elapsed <= REPEAT_PACKAGE_WINDOW_MS) {
          const matchingPkg = pkgIds.find((pid) => rec.packageIds.includes(pid));
          if (matchingPkg) {
            return {
              buyerLabel: cleanName || cleanPhone || 'زبون مباشر',
              previousPackageLabel: rec.packageLabels.join(' + ') || 'نفس الباقة',
              elapsedLabel: formatElapsedArabic(elapsed),
              reasonText: 'تم بيع نفس هذه الباقة قبل أقل من دقيقة واحدة.',
            };
          }
        }
      }
      return null;
    },
    []
  );

  const executeSingleSaleNow = useCallback(
    async (pkg: PackageDoc, overrideBuyer?: { name: string; phone: string }) => {
      if (saleLockRef.current) return;
      saleLockRef.current = true;
      setSubmitting(true);
      try {
        const { cart: curCart, buyerName: curName, buyerPhone: curPhone } = latestRef.current;
        const finalName = overrideBuyer ? overrideBuyer.name : curName;
        const finalPhone = overrideBuyer ? overrideBuyer.phone : curPhone;
        const qty = curCart[pkg.id] || 1;
        const sale = await executeSaleTransaction({
          saleType: 'direct',
          buyerName: finalName.trim() || 'زبون مباشر',
          buyerPhone: finalPhone.trim(),
          buyerRole: 'consumer',
          paymentMethod: 'cash',
          discountRate: 100,
          paidAmount: (pkg.price ?? 0) * qty,
          items: [{ packageId: pkg.id, quantity: qty, deliverNow: qty }],
        });
        if (sale) {
          recordCompletedDirectSale(finalPhone, finalName, [
            { id: pkg.id, label: `فئة ${pkg.price} ر.ي (${pkg.dataLabel})` },
          ]);
          setCompletedSale(sale);
          setCart((prev) => {
            if (!prev[pkg.id]) return prev;
            const copy = { ...prev };
            delete copy[pkg.id];
            return copy;
          });
        }
      } finally {
        saleLockRef.current = false;
        setSubmitting(false);
      }
    },
    [executeSaleTransaction, recordCompletedDirectSale]
  );

  const executeMultiBatchNow = useCallback(
    async (overrideBuyer?: { name: string; phone: string }) => {
      if (selectedItems.length === 0 || saleLockRef.current) return;
      saleLockRef.current = true;
      setSubmitting(true);
      try {
        const { buyerName: curName, buyerPhone: curPhone } = latestRef.current;
        const finalName = overrideBuyer ? overrideBuyer.name : curName;
        const finalPhone = overrideBuyer ? overrideBuyer.phone : curPhone;
        const sale = await executeSaleTransaction({
          saleType: 'direct',
          buyerName: finalName.trim() || 'زبون مباشر',
          buyerPhone: finalPhone.trim(),
          buyerRole: 'consumer',
          paymentMethod: 'cash',
          discountRate: 100,
          paidAmount: selectedTotalAmount,
          items: selectedItems.map((x) => ({
            packageId: x.pkg.id,
            quantity: x.qty,
            deliverNow: x.qty,
          })),
        });
        if (sale) {
          recordCompletedDirectSale(
            finalPhone,
            finalName,
            selectedItems.map((x) => ({
              id: x.pkg.id,
              label: `فئة ${x.pkg.price} ر.ي × ${x.qty}`,
            }))
          );
          setCompletedSale(sale);
          setCart({});
        }
      } finally {
        saleLockRef.current = false;
        setSubmitting(false);
      }
    },
    [executeSaleTransaction, recordCompletedDirectSale, selectedItems, selectedTotalAmount]
  );

  const proceedSaleWithBuyer = useCallback(
    async (pick: PendingCustomerPick, chosenName: string, chosenPhone: string) => {
      const cleanName = chosenName.trim();
      const cleanPhone = normalizeDigits(chosenPhone || '').replace(/[^\d+]/g, '');
      setBuyerName(cleanName);
      setBuyerPhone(cleanPhone);
      setPendingCustomerPick(null);
      setCustomerPickerSearch('');

      const pkgIds =
        pick.kind === 'single' && pick.pkg
          ? [pick.pkg.id]
          : selectedItems.map((x) => x.pkg.id);
      const repeatMatch = checkRepeatSaleGuard(cleanPhone, cleanName, pkgIds);
      if (repeatMatch) {
        setPendingRepeatConfirm({
          kind: pick.kind,
          pkg: pick.pkg,
          ...repeatMatch,
        });
        return;
      }
      if (pick.kind === 'single' && pick.pkg) {
        await executeSingleSaleNow(pick.pkg, { name: cleanName, phone: cleanPhone });
      } else {
        await executeMultiBatchNow({ name: cleanName, phone: cleanPhone });
      }
    },
    [checkRepeatSaleGuard, executeMultiBatchNow, executeSingleSaleNow, selectedItems]
  );

  const handleQuickSingleSale = useCallback(
    async (pkg: PackageDoc) => {
      if (saleLockRef.current) return;
      if ((pkg?.availableCount ?? 0) <= 0) {
        notifyWarning(
          'الرصيد غير متوفر لهذه الباقة',
          `لا توجد كروت متاحة حالياً في مخزون باقة ${pkg?.price ?? 0} ريال — اضغط «تحديث مخزوني» أو اطلب تغذية.`
        );
        return;
      }
      const { buyerName: curName, buyerPhone: curPhone } = latestRef.current;
      // If buyer not selected yet, open Quick Customer Picker Modal (1-tap selection / Contacts / Quick Walk-in)
      if (!curName.trim() && !curPhone.trim()) {
        setCustomerPickerSearch('');
        setPendingCustomerPick({ kind: 'single', pkg });
        return;
      }
      const repeatMatch = checkRepeatSaleGuard(curPhone, curName, [pkg.id]);
      if (repeatMatch) {
        setPendingRepeatConfirm({
          kind: 'single',
          pkg,
          ...repeatMatch,
        });
        return;
      }
      await executeSingleSaleNow(pkg);
    },
    [checkRepeatSaleGuard, executeSingleSaleNow, notifyWarning]
  );

  const handleConfirmMultiBatch = useCallback(async () => {
    if (selectedItems.length === 0 || saleLockRef.current) return;
    const { buyerName: curName, buyerPhone: curPhone } = latestRef.current;
    if (!curName.trim() && !curPhone.trim()) {
      setCustomerPickerSearch('');
      setPendingCustomerPick({ kind: 'batch' });
      return;
    }
    const repeatMatch = checkRepeatSaleGuard(
      curPhone,
      curName,
      selectedItems.map((x) => x.pkg.id)
    );
    if (repeatMatch) {
      setPendingRepeatConfirm({
        kind: 'batch',
        ...repeatMatch,
      });
      return;
    }
    await executeMultiBatchNow();
  }, [checkRepeatSaleGuard, executeMultiBatchNow, selectedItems]);

  const buildUnifiedDirectMessage = (
    sale: SaleDoc,
    channel: 'default' | 'sms' | 'whatsapp' = 'default'
  ): string => {
    const items = sale.items || [];
    const formattedDate = formatDateTimeAr(sale.createdAt);
    const invoiceNum = sale.invoiceNumber || sale.id.slice(-6);
    const rawTpl =
      channel === 'sms'
        ? appSettings.smsMessageTemplate || appSettings.directSaleMessageTemplate
        : channel === 'whatsapp'
          ? appSettings.whatsappMessageTemplate || appSettings.directSaleMessageTemplate
          : appSettings.directSaleMessageTemplate || appSettings.whatsappMessageTemplate;
    const tpl = resolveDirectSaleTemplate(rawTpl);

    const resolveItemMeta = (item: (typeof items)[number]) => {
      const pkgMeta =
        displayPackages.find((p) => p.id === item.packageId) ||
        EXCLUSIVE_PACKAGES.find((p) => p.id === item.packageId);
      const dataSize = pkgMeta?.dataLabel || item.packageLabel;
      const unitPrice = item.unitPrice || item.price;
      return {
        packageName: dataSize,
        priceLabel: `${formatNumEn(unitPrice)} ريال`,
        balanceLabel: formatPackageBalanceFull(dataSize),
      };
    };

    if (items.length === 1 && items[0].cardNumbers.length === 1) {
      const meta = resolveItemMeta(items[0]);
      return applyMessageTemplate(tpl, {
        package: meta.packageName,
        price: meta.priceLabel,
        card: items[0].cardNumbers[0],
        balance: meta.balanceLabel,
        buyer: sale.buyerName,
        total: `${formatNumEn(sale.totalAmount)} ريال`,
        invoice: invoiceNum,
        date: formattedDate,
      });
    }

    const blocks: string[] = [];
    for (const item of items) {
      const meta = resolveItemMeta(item);
      if (item.cardNumbers.length === 1) {
        blocks.push(
          applyMessageTemplate(tpl, {
            package: meta.packageName,
            price: meta.priceLabel,
            card: item.cardNumbers[0],
            balance: meta.balanceLabel,
            buyer: sale.buyerName,
            total: `${formatNumEn(sale.totalAmount)} ريال`,
            invoice: invoiceNum,
            date: formattedDate,
          })
        );
      } else if (item.cardNumbers.length > 1) {
        blocks.push(
          [
            '*شبكة طيبة نت اللاسلكية*',
            '-------------------------',
            `الباقة: ${meta.packageName}`,
            `السعر: ${meta.priceLabel} (العدد: ${formatNumEn(item.cardNumbers.length)})`,
            `الرصيد: ${meta.balanceLabel}`,
            'رموز الدخول:',
            ...item.cardNumbers.map((num, idx) => `${idx + 1}. ${num}`),
            '-------------------------',
            'نتمنى لكم تصفحاً ممتعاً!',
          ].join('\n')
        );
      }
    }

    if (blocks.length > 0) {
      return blocks.join('\n\n');
    }

    return [
      '*شبكة طيبة نت اللاسلكية*',
      '-------------------------',
      `الإجمالي: ${formatNumEn(sale.totalAmount)} ريال (${formatNumEn(sale.totalCards)} كرت)`,
      '-------------------------',
      'نتمنى لكم تصفحاً ممتعاً!',
    ].join('\n');
  };

  const buildDirectPrintable = (sale: SaleDoc): PrintableDocumentPayload => {
    const breakdown = buildSingleSaleBreakdown(sale, appSettings);
    return {
      title: 'فاتورة بيع مباشر للمستهلك',
      subtitle: `رقم الفاتورة: ${sale.invoiceNumber || sale.id.slice(-6)}`,
      metaRows: [
        { label: 'اسم الزبون', value: sale.buyerName },
        {
          label: 'نوع المشتري / التسعير',
          value: `${getBuyerRoleArabicLabel(sale.buyerRole, sale.saleType)} — ${getBuyerPriceTierLabel(sale.buyerRole, sale.saleType, sale.discountRate)}`,
        },
        { label: 'رقم الهاتف', value: sale.buyerPhone || 'مباشر' },
        { label: 'التاريخ', value: formatDateTimeAr(sale.createdAt) },
      ],
      tableHeaders: ['الفئة / الباقة', 'العدد', 'سعر الفئة', 'تفصيل الحساب (العدد × السعر = الإجمالي)'],
      tableRows: (sale.items || []).map((i) => {
        const unit = i.unitPrice || i.price;
        return [
          i.packageLabel,
          formatNumEn(i.quantity),
          `${formatNumEn(unit)} ر.ي`,
          formatDenominationFormula(i.quantity, unit, unit * i.quantity),
        ];
      }),
      breakdownTitle: 'تفصيل الفئات المباعة (العدد × سعر الفئة = الإجمالي)',
      breakdownItems: toPrintableBreakdownItems(breakdown),
      summaryRows: [
        { label: 'إجمالي الكروت', value: `${formatNumEn(sale.totalCards)} كرت` },
        { label: 'الإجمالي المدفوع نقداً', value: `${formatNumEn(sale.totalAmount)} ر.ي`, highlight: true },
      ],
      extraSectionTitle: 'أرقام الكروت المسحوبة',
      extraLines: sale.cardNumbers || [],
      fileName: `بيع_مباشر_${sale.invoiceNumber || sale.id.slice(-6)}`,
      sharePhone: sale.buyerPhone,
      shareText: buildUnifiedDirectMessage(sale),
    };
  };

  return (
    <div className="space-y-3 safe-bottom-clear">
      {/* Top Direct Sale Action Bar */}
      <div className="royal-header-3d rounded-3xl border-[1.5px] border-[#1E3A8A] dark:border-blue-500/40 p-3 shadow-lg space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-blue-300/50 flex items-center justify-center text-blue-100 shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-white truncate">
                البيع المباشر للمستهلك (100%)
              </h2>
              <p className="text-[11px] font-bold text-blue-100 tabular-nums">
                الكروت المتاحة: {formatCount(directTotalAvailableCards, hideNumbers)} كرت
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isRefreshingInventory}
            onClick={() => void refreshMyInventory(true)}
            className="min-h-[38px] px-3 rounded-xl bg-white text-[#0F2147] border border-blue-200 text-xs font-extrabold flex items-center justify-center gap-1.5 shrink-0 shadow-xs active:scale-95 transition-transform disabled:opacity-65"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#1D4ED8] ${isRefreshingInventory ? 'animate-spin' : ''}`} />
            <span>{isRefreshingInventory ? 'جاري التحديث...' : 'تحديث مخزوني'}</span>
          </button>
        </div>

        {/* Admin Message Template Editor Button */}
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setTemplateText(resolveDirectSaleTemplate(appSettings.directSaleMessageTemplate));
              setShowTemplateModal(true);
            }}
            className="w-full min-h-[36px] rounded-xl bg-white/15 hover:bg-white/25 border border-blue-300/45 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
          >
            <Settings2 className="w-3.5 h-3.5 text-blue-200" />
            <span>تحرير صيغة رسالة البيع المباشر</span>
          </button>
        )}
      </div>

      {lastInventoryError && (
        <div
          role="alert"
          className="rounded-xl border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs font-extrabold text-red-800 dark:text-red-200 flex items-center justify-between gap-2"
        >
          <span className="min-w-0 leading-snug">{lastInventoryError}</span>
          <button
            type="button"
            disabled={isRefreshingInventory}
            onClick={() => void refreshMyInventory(true)}
            className="shrink-0 px-2.5 py-1 rounded-lg bg-red-600 text-white text-[11px] font-extrabold whitespace-nowrap"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* Optional Buyer Quick Bar with Full Official Phonebook Contact Picker */}
      <div className="royal-card-frame rounded-2xl bg-white dark:bg-slate-900 border border-[#1E3A8A]/20 dark:border-blue-500/35 p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="text"
          inputMode="text"
          autoComplete="off"
          value={buyerName}
          onChange={(e) => setBuyerName(e.target.value)}
          placeholder="اسم الزبون (اختياري — افتراضي: زبون مباشر)"
          className="min-h-[40px] rounded-xl border border-slate-200 dark:border-blue-500/40 bg-[#F8FAFC] dark:bg-slate-800 px-3 text-xs font-extrabold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
        />
        <div className="flex items-center gap-1.5">
          <input
            type="tel"
            inputMode="numeric"
            pattern="[0-9]*"
            dir="ltr"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-lpignore="true"
            data-form-type="other"
            value={buyerPhone}
            onChange={(e) => setBuyerPhone(e.target.value)}
            onBlur={(e) => setBuyerPhone(normalizeDigits(e.currentTarget.value).replace(/[^\d+]/g, ''))}
            placeholder="رقم هاتف الزبون لإرسال الكرت..."
            className="flex-1 min-h-[40px] rounded-xl border border-slate-200 dark:border-blue-500/40 bg-[#F8FAFC] dark:bg-slate-800 px-3 text-xs font-extrabold text-slate-900 dark:text-white tabular-nums text-right focus:border-[#2563EB] focus:outline-none"
          />
          <ContactPickerButton
            title="فتح سجل أسماء الهاتف الرسمي"
            onSelect={(c) => {
              if (c.name) setBuyerName(c.name);
              if (c.phone) setBuyerPhone(normalizeDigits(c.phone));
            }}
          />
        </div>
      </div>

      {/* Unified 8 Color-Coded Exclusive Package Cards */}
      <div className="grid grid-cols-2 gap-2">
        {(displayPackages || []).map((pkg) => {
          const qty = cart[pkg.id] || 0;
          return (
            <PackageCardTile
              key={pkg.id}
              pkg={pkg}
              qty={qty}
              hideNumbers={hideNumbers}
              showStock
              confirmVariant="royal"
              confirmLabel={qty > 1 ? `تأكيد البيع (${qty})` : 'تأكيد البيع'}
              disabledConfirm={submitting}
              canEdit={isAdmin}
              onIncrement={handleIncrement}
              onDecrement={handleDecrement}
              onSetQty={setQtyDirect}
              onConfirm={handleQuickSingleSale}
              onEdit={handleOpenEdit}
              onClearOrDelete={handleClearPkg}
              onRequestTopup={!isAdmin ? openTopupForPackage : undefined}
            />
          );
        })}
      </div>

      {/* NORMAL-FLOW VERTICAL BATCH SUMMARY CARD — Directly below the 8th package (3000 YER) */}
      {selectedPackagesCount > 0 && (
        <div className="w-full !mt-[16px] !mb-[28px]">
          <div className="rounded-2xl royal-header-3d border-[1.5px] border-[#2563EB] p-[14px] shadow-2xl flex flex-col gap-[12px]">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs sm:text-sm font-extrabold text-white tabular-nums leading-snug min-w-0">
                <span className="text-blue-200">
                  {selectedPackagesCount} باقات • {selectedTotalCards} كرت
                </span>
                <span className="mx-1.5 text-blue-300">|</span>
                <span>الإجمالي: {formatYER(selectedTotalAmount, hideNumbers)}</span>
              </div>
              <button
                type="button"
                onClick={() => setCart({})}
                className="w-8 h-8 rounded-xl bg-white/15 hover:bg-red-600/80 border border-blue-300/50 text-white flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                aria-label="مسح التحديد"
                title="مسح التحديد"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleConfirmMultiBatch}
              className="w-full min-h-[44px] px-4 rounded-xl bg-white text-[#0F2147] border border-blue-200 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
            >
              <ShoppingCart className="w-4 h-4 shrink-0 text-[#1D4ED8]" />
              <span>تأكيد وإرسال الدفعة المحددة</span>
            </button>
          </div>
        </div>
      )}

      {/* Compact Stuck Cards Recovery Tool for Super Admin */}
      {isAdmin && (
        <div className="pt-1">
          <StuckCardsRecoveryPanel compact hideNumbers={hideNumbers} />
        </div>
      )}

      {/* QUICK CUSTOMER PICKER MODAL («اختر الزبون لإتمام البيع») */}
      {pendingCustomerPick && (
        <div className="fixed inset-0 z-[65] flex items-center justify-center bg-black/70 p-3 safe-top safe-bottom">
          <div
            dir="rtl"
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-[#1E3A8A]/30 dark:border-blue-500/45 shadow-2xl overflow-hidden max-h-[88dvh] flex flex-col"
          >
            <div className="royal-header-3d px-4 py-3.5 flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-white">اختر الزبون لإتمام البيع</h3>
                <p className="text-[11px] font-bold text-blue-100 truncate">
                  {pendingCustomerPick.kind === 'single' && pendingCustomerPick.pkg
                    ? `باقة ${pendingCustomerPick.pkg.price} ريال × ${cart[pendingCustomerPick.pkg.id] || 1} كرت`
                    : `${selectedPackagesCount} باقات • ${selectedTotalCards} كرت (${formatYER(selectedTotalAmount, hideNumbers)})`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingCustomerPick(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 space-y-2.5 flex-1 min-h-0 flex flex-col">
              {/* Instant Search */}
              <div className="relative shrink-0">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  inputMode="text"
                  value={customerPickerSearch}
                  onChange={(e) => setCustomerPickerSearch(e.target.value)}
                  placeholder="ابحث بالاسم أو رقم الهاتف..."
                  autoFocus
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-800 pr-9 pl-3 text-xs font-extrabold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
                />
              </div>

              {/* 2 Quick Actions: Phone Contacts + Walk-in Fast Sale */}
              <div className="grid grid-cols-2 gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void proceedSaleWithBuyer(pendingCustomerPick, 'زبون مباشر', '')}
                  className="min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 px-2 shadow-xs active:scale-[0.98] transition-transform"
                >
                  <Zap className="w-4 h-4 shrink-0" />
                  <span>زبون مباشر سريع</span>
                </button>

                <div className="flex items-center justify-center gap-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-600/40 px-2 min-h-[42px]">
                  <ContactPickerButton
                    title="اختيار من جهات اتصال الهاتف"
                    onSelect={(c) => {
                      void proceedSaleWithBuyer(
                        pendingCustomerPick,
                        c.name || c.phone || 'زبون مباشر',
                        c.phone || ''
                      );
                    }}
                  />
                  <span className="text-[11px] font-extrabold text-[#12367A] dark:text-blue-200 whitespace-nowrap">
                    من جهات الاتصال
                  </span>
                </div>
              </div>

              {/* Saved Customers List (1-tap selection) */}
              <div className="flex-1 min-h-[120px] max-h-[260px] overflow-y-auto taibah-sub-scroll space-y-1.5 pt-1">
                {customerPickerOptions.length === 0 ? (
                  <div className="rounded-xl bg-[#F8FAFC] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 p-4 text-center space-y-2">
                    <UserPlus className="w-6 h-6 mx-auto text-slate-400" />
                    <p className="text-xs font-bold text-slate-500 dark:text-slate-300">
                      {customerPickerSearch.trim()
                        ? 'لا يوجد زبون مطابق — يمكنك البيع مباشرة بهذا الاسم أو الرقم'
                        : 'لا يوجد زبائن محفوظون بعد — سيتم حفظ كل زبون تلقائياً بعد أول عملية بيع'}
                    </p>
                    {customerPickerSearch.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          const raw = customerPickerSearch.trim();
                          const isPhone = /^[\d+\s٠-٩]{6,}$/.test(raw);
                          void proceedSaleWithBuyer(
                            pendingCustomerPick,
                            isPhone ? raw : raw,
                            isPhone ? raw : ''
                          );
                        }}
                        className="min-h-[38px] px-4 rounded-xl bg-[#1D4ED8] text-white text-xs font-extrabold"
                      >
                        بيع باسم «{customerPickerSearch.trim()}»
                      </button>
                    )}
                  </div>
                ) : (
                  customerPickerOptions.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => void proceedSaleWithBuyer(pendingCustomerPick, c.name, c.phone)}
                      className="w-full rounded-xl bg-[#F8FAFC] hover:bg-blue-50 dark:bg-slate-800 dark:hover:bg-slate-700/80 border border-slate-200/80 dark:border-slate-700 px-3 py-2.5 flex items-center justify-between gap-2 text-right transition-colors active:scale-[0.99]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-8 h-8 rounded-xl bg-[#0F2147] text-white flex items-center justify-center shrink-0">
                          <UserCheck className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                            {c.name}
                          </div>
                          <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 tabular-nums truncate" dir="ltr">
                            {c.phone || c.sourceLabel || 'بدون هاتف'}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold whitespace-nowrap">
                        بيع فوري
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MANDATORY ANTI-DUPLICATE / REPEAT SALE APPROVAL MODAL */}
      {pendingRepeatConfirm && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4">
          <div
            dir="rtl"
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/50 shadow-2xl overflow-hidden"
          >
            <div className="bg-[#0F2147] px-4 py-3.5 flex items-center gap-2.5 border-b-2 border-[#2563EB]">
              <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/60 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-300" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-black text-white">تنبيه: تأكيد بيع متكرر</h3>
                <p className="text-[11px] font-bold text-blue-200">{pendingRepeatConfirm.elapsedLabel}</p>
              </div>
            </div>

            <div className="p-4 space-y-3">
              <p className="text-xs font-extrabold text-slate-800 dark:text-slate-100 leading-relaxed">
                {pendingRepeatConfirm.reasonText}
              </p>

              <div className="rounded-xl bg-blue-50/80 dark:bg-slate-800 border border-blue-200 dark:border-blue-500/35 p-3 space-y-1.5 text-xs font-bold">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">الزبون:</span>
                  <span className="font-extrabold text-[#0F2147] dark:text-white truncate">
                    {pendingRepeatConfirm.buyerLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">الباقة السابقة:</span>
                  <span className="font-extrabold text-[#1D4ED8] dark:text-blue-300 truncate">
                    {pendingRepeatConfirm.previousPackageLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">الوقت المنقضي:</span>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200">
                    {pendingRepeatConfirm.elapsedLabel}
                  </span>
                </div>
              </div>

              <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 leading-relaxed">
                في حال الموافقة، سيتم سحب كرت جديد ومختلف تماماً من المخزون (يُمنع منعاً باتاً تكرار نفس رقم الكرت).
              </p>

              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    const target = pendingRepeatConfirm;
                    setPendingRepeatConfirm(null);
                    if (target.kind === 'single' && target.pkg) {
                      await executeSingleSaleNow(target.pkg);
                    } else if (target.kind === 'batch') {
                      await executeMultiBatchNow();
                    }
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>نعم، أوافق على البيع المتكرر</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPendingRepeatConfirm(null)}
                  className="w-full min-h-[42px] rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-600 text-xs font-extrabold"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* POST-SALE UNIFIED MESSAGE & INVOICE MODAL */}
      {completedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 safe-top safe-bottom overflow-y-auto">
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 shadow-2xl overflow-hidden my-auto">
            <div className="royal-header-3d px-4 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-6 h-6 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-extrabold text-white">تفاصيل الكرت والبيع المباشر</h3>
                  <p className="text-[11px] font-bold text-blue-200">
                    فاتورة {completedSale.invoiceNumber} · {completedSale.totalCards} كرت
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCompletedSale(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/25 border-[1.5px] border-[#1D4ED8]/45 p-2.5 space-y-1">
                <div className="text-[11px] font-extrabold text-[#0F2147] dark:text-blue-200">
                  تفصيل الفئات المباعة (سعر الزبون 100%):
                </div>
                {buildSingleSaleBreakdown(completedSale, appSettings).map((b) => (
                  <div
                    key={b.key}
                    className="flex items-center justify-between gap-2 text-[11px] font-extrabold tabular-nums"
                  >
                    <span className="text-slate-700 dark:text-slate-200">فئة {formatNumEn(b.denomination)} ريال</span>
                    <span className="text-[#1D4ED8] dark:text-blue-300">{b.formulaText}</span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl bg-slate-50 dark:bg-slate-800 border-2 border-slate-300 dark:border-slate-600 p-3 text-xs font-bold whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                {buildUnifiedDirectMessage(completedSale)}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    openWhatsAppShare(
                      completedSale.buyerPhone,
                      buildUnifiedDirectMessage(completedSale, 'whatsapp')
                    );
                    notifySuccess('تم فتح واتساب لإرسال الكروت');
                  }}
                  className="min-h-[42px] rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Send className="w-4 h-4" />
                  إرسال واتساب
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openSmsShare(
                      completedSale.buyerPhone,
                      buildUnifiedDirectMessage(completedSale, 'sms')
                    );
                    notifySuccess('تم فتح SMS لإرسال الكروت');
                  }}
                  className="min-h-[42px] rounded-xl bg-blue-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <MessageSquare className="w-4 h-4" />
                  إرسال SMS
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(buildUnifiedDirectMessage(completedSale));
                    notifySuccess('تم نسخ الرسالة وأرقام الكروت');
                  }}
                  className="min-h-[40px] rounded-xl bg-slate-100 dark:bg-slate-800 border-2 border-slate-300 dark:border-slate-600 text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-4 h-4" />
                  نسخ الرسالة
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await exportAsHDImage(buildDirectPrintable(completedSale));
                      notifySuccess('تم تجهيز الملف بنجاح ✅');
                      if (!res.sharedNatively) setExportPreview(res);
                    } catch {
                      notifyError('تعذر إنشاء الصورة');
                    }
                  }}
                  className="min-h-[40px] rounded-xl gold-btn-3d text-[#0F172A] text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <ImageDown className="w-4 h-4" />
                  صورة HD
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await exportAsArabicPDF(buildDirectPrintable(completedSale));
                      notifySuccess('تم تجهيز الملف بنجاح ✅');
                      if (!res.sharedNatively) setExportPreview(res);
                    } catch {
                      notifyError('تعذر إنشاء PDF');
                    }
                  }}
                  className="min-h-[40px] rounded-xl bg-red-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <FileDown className="w-4 h-4" />
                  PDF عربي
                </button>
                <button
                  type="button"
                  onClick={() => void printRoyalDocument(buildDirectPrintable(completedSale))}
                  className="min-h-[40px] rounded-xl bg-[#1A365D] border border-[#163269] text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <Printer className="w-4 h-4 text-[#FDE68A]" />
                  طباعة
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MESSAGE TEMPLATE EDITOR MODAL */}
      {showTemplateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#163269] p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#1A365D] dark:text-[#FDE68A]">
                تحرير صيغة رسالة البيع المباشر
              </h3>
              <button
                type="button"
                onClick={() => setShowTemplateModal(false)}
                className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] font-bold text-slate-500">
              المتغيرات المتاحة: {'{package}'} للباقة، {'{price}'} للسعر، {'{card}'} لرمز الدخول، و {'{balance}'} للرصيد.
            </p>
            <textarea
              rows={5}
              value={templateText}
              onChange={(e) => setTemplateText(e.target.value)}
              className="w-full rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 p-3 text-xs font-bold focus:border-[#2563EB] focus:outline-none"
            />
            <button
              type="button"
              onClick={async () => {
                if (isAdmin) {
                  await updateAppSettings({ directSaleMessageTemplate: templateText });
                } else {
                  notifySuccess('تم تحديث صيغة الرسالة للجلسة الحالية');
                }
                setShowTemplateModal(false);
              }}
              className="w-full min-h-[44px] royal-btn-3d border-2 border-[#163269] text-white text-sm font-extrabold rounded-xl flex items-center justify-center gap-2"
            >
              <Save className="w-4 h-4 text-[#FDE68A]" />
              حفظ صيغة الرسالة
            </button>
          </div>
        </div>
      )}

      {/* ADMIN QUICK EDIT PACKAGE MODAL */}
      {editingPkg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await updatePackageInfo(editingPkg.id, {
                dataLabel: editPkgData.trim(),
                hoursLabel: editPkgHours.trim(),
                validityLabel: editPkgValidity.trim(),
              });
              setEditingPkg(null);
            }}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border-2 border-[#163269] p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold">تعديل باقة {editingPkg.price} ر.ي</h3>
              <button type="button" onClick={() => setEditingPkg(null)} className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">السعة (مثال: 400 ميجا)</label>
              <input
                type="text"
                inputMode="text"
                required
                value={editPkgData}
                onChange={(e) => setEditPkgData(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">الساعات</label>
              <input
                type="text"
                inputMode="text"
                required
                value={editPkgHours}
                onChange={(e) => setEditPkgHours(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold mb-1">الصلاحية</label>
              <input
                type="text"
                inputMode="text"
                required
                value={editPkgValidity}
                onChange={(e) => setEditPkgValidity(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 px-3 text-xs font-bold"
              />
            </div>
            <button type="submit" className="w-full min-h-[44px] royal-btn-3d border-2 border-[#163269] text-white text-sm font-extrabold rounded-xl">
              حفظ تعديل الباقة
            </button>
          </form>
        </div>
      )}

      <ExportPreviewModal result={exportPreview} onClose={() => setExportPreview(null)} />
    </div>
  );
};
