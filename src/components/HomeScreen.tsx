import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Boxes,
  Eye,
  EyeOff,
  Home,
  LogOut,
  Menu,
  Moon,
  Package,
  PlusCircle,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Share2,
  ShoppingBag,
  Sun,
  UserCheck,
  Users,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { shareInstalledAppApk } from '../services/appShareService';
import { HeaderProgressBar } from './HeaderProgressBar';
import { CloudLinkDiagnosticsModal, CloudLinkStatusIcon } from './CloudLinkDiagnostics';
import { GlobalSyncButton } from './GlobalSyncButton';
import { QUOTA_EXCEEDED_MESSAGE_AR } from '../lib/quotaOptimizer';
import {
  DEFAULT_HERO_SLIDES,
  formatCount,
  SUPER_ADMIN_CONFIG,
  TAIBAH_ASSETS,
  type AppRoute,
} from '../types/taibah';

interface HomeScreenProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onOpenSidebar: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
  hideNumbers: boolean;
  onToggleHideNumbers: () => void;
  hasDeferredUpdate?: boolean;
}

const TileIconGlyph: React.FC<{ route: AppRoute }> = React.memo(({ route }) => {
  const cls = 'w-5 h-5 text-white shrink-0';
  switch (route) {
    case 'direct_sale':
      return <Zap className={cls} strokeWidth={2.3} />;
    case 'stock_count':
      return <Boxes className={cls} strokeWidth={2.2} />;
    case 'electronic_cards':
      return <Wifi className={cls} strokeWidth={2.3} />;
    case 'invoices':
      return <ReceiptText className={cls} strokeWidth={2.2} />;
    case 'customers':
      return <Users className={cls} strokeWidth={2.2} />;
    case 'packages':
      return <Package className={cls} strokeWidth={2.2} />;
    case 'topup_requests':
      return <PlusCircle className={cls} strokeWidth={2.3} />;
    case 'agents_management':
      return <UserCheck className={cls} strokeWidth={2.2} />;
    case 'recall_cards':
      return <RotateCcw className={cls} strokeWidth={2.3} />;
    default:
      return <BarChart3 className={cls} strokeWidth={2.3} />;
  }
});
TileIconGlyph.displayName = 'TileIconGlyph';

interface GridTileItem {
  number: number;
  route: AppRoute;
  title: string;
  gradientClass: string;
  badgeCount?: number;
  badgeVariant?: 'red' | 'emerald';
  visible: boolean;
}

export const HomeScreen: React.FC<HomeScreenProps> = React.memo(({
  activeRoute,
  onNavigate,
  onOpenSidebar,
  isDark,
  onToggleTheme,
  hideNumbers,
  onToggleHideNumbers,
  hasDeferredUpdate = false,
}) => {
  const {
    profile,
    packages,
    isOnline,
    firestoreConnected,
    quotaExceeded,
    isSyncing,
    pendingOfflineSyncCount,
    autoSyncStatus,
    totalAvailableCards,
    personalStockSplit,
    unreadNotificationsCount,
    pendingRegistrations,
    pendingTopups,
    pendingPasswordResets,
    appSettings,
    signOutUser,
    openTopupForPackage,
  } = useFirebase();
  const { notifySuccess, notifyInfo } = useFeedback();

  const slides = useMemo(() => {
    const custom = appSettings.sliderSlides;
    return custom && custom.length > 0 ? custom : DEFAULT_HERO_SLIDES;
  }, [appSettings.sliderSlides]);

  const sliderEnabled = appSettings.sliderEnabled !== false && slides.length > 0;
  const sliderIntervalMs = Math.max(2, Math.min(30, Number(appSettings.sliderSpeed ?? 5))) * 1000;
  const tickerEnabled = appSettings.newsTickerEnabled !== false && Boolean(appSettings.newsTicker?.trim());
  const tickerDurationSec = Math.max(6, Math.min(90, Number(appSettings.newsTickerSpeed ?? 22)));

  const [slideIndex, setSlideIndex] = useState(0);
  const [warningDismissed, setWarningDismissed] = useState(false);
  const [cloudModalOpen, setCloudModalOpen] = useState(false);

  useEffect(() => {
    if (!sliderEnabled || slides.length <= 1) return;
    setSlideIndex((prev) => (prev >= slides.length ? 0 : prev));
    const timer = window.setInterval(() => {
      setSlideIndex((prev) => (prev + 1) % slides.length);
    }, sliderIntervalMs);
    return () => window.clearInterval(timer);
  }, [sliderEnabled, slides.length, sliderIntervalMs]);

  const role = profile?.role || 'client';
  const isConnected = isOnline && firestoreConnected;
  const isLowStock = totalAvailableCards <= (appSettings.lowStockThreshold ?? 20);
  const lowestPackage = useMemo(() => {
    if (!packages || packages.length === 0) return null;
    const lowList = packages.filter((p) => Number(p.availableCount ?? 0) < 10);
    if (lowList.length === 0) return null;
    return [...lowList].sort(
      (a, b) => Number(a.availableCount ?? 0) - Number(b.availableCount ?? 0)
    )[0];
  }, [packages]);
  const agentsBadgeTotal =
    pendingRegistrations.length + (role === 'super_admin' ? pendingPasswordResets.length : 0);
  const personalGrandStockTotal =
    personalStockSplit.totalElectronic + personalStockSplit.totalPaper;

  const tiles = useMemo<GridTileItem[]>(() => {
    const isAdminUser = role === 'super_admin';
    const isAgentUser = role === 'agent';
    const canManageWholesale = isAdminUser || isAgentUser;
    const raw: Array<Omit<GridTileItem, 'number'>> = [
      {
        route: 'direct_sale',
        title: 'البيع المباشر',
        gradientClass: 'bg-gradient-to-br from-[#1D4ED8] to-[#0EA5E9]',
        visible: true,
      },
      {
        route: 'stock_count',
        title: 'عدد المخزون',
        gradientClass: 'bg-gradient-to-br from-[#1E40AF] to-[#0284C7]',
        badgeCount: personalGrandStockTotal,
        badgeVariant: personalGrandStockTotal === 0 ? 'red' : 'emerald',
        visible: !isAdminUser,
      },
      {
        route: 'electronic_cards',
        title: 'الكروت الإلكترونية',
        gradientClass: 'bg-gradient-to-br from-[#0F2147] to-[#2563EB]',
        badgeCount: totalAvailableCards,
        badgeVariant: totalAvailableCards === 0 ? 'red' : 'emerald',
        visible: canManageWholesale,
      },
      {
        route: 'invoices',
        title: 'الفواتير',
        gradientClass: 'bg-gradient-to-br from-[#047857] to-[#10B981]',
        visible: true,
      },
      {
        route: 'customers',
        title: 'العملاء',
        gradientClass: 'bg-gradient-to-br from-[#0369A1] to-[#38BDF8]',
        visible: true,
      },
      {
        route: 'packages',
        title: 'الباقات',
        gradientClass: 'bg-gradient-to-br from-[#5B21B6] to-[#8B5CF6]',
        visible: isAdminUser,
      },
      {
        route: 'topup_requests',
        title: 'طلبات التغذية',
        gradientClass: 'bg-gradient-to-br from-[#059669] to-[#34D399]',
        badgeCount: pendingTopups.length > 0 ? pendingTopups.length : undefined,
        badgeVariant: 'red',
        visible: true,
      },
      {
        route: 'agents_management',
        title: 'الوكلاء والعملاء',
        gradientClass: 'bg-gradient-to-br from-[#312E81] to-[#4F46E5]',
        badgeCount: agentsBadgeTotal > 0 ? agentsBadgeTotal : undefined,
        badgeVariant: 'red',
        visible: canManageWholesale,
      },
      {
        route: 'recall_cards',
        title: 'سحب الكروت',
        gradientClass: 'bg-gradient-to-br from-[#9F1239] to-[#E11D48]',
        visible: canManageWholesale,
      },
      {
        route: 'reports',
        title: 'التقارير',
        gradientClass: 'bg-gradient-to-br from-[#0F766E] to-[#14B8A6]',
        visible: true,
      },
    ];
    // Strict sequential numbering (1, 2, 3, 4, 5...) with ZERO gaps for every role
    return raw
      .filter((item) => item.visible)
      .map((item, idx) => ({
        ...item,
        number: idx + 1,
      }));
  }, [agentsBadgeTotal, pendingTopups.length, personalGrandStockTotal, role, totalAvailableCards]);

  const handleShareApp = async () => {
    const res = await shareInstalledAppApk({
      description: appSettings.appDescription,
      apkUrl: appSettings.apkDownloadUrl,
    });
    if (res.ok) {
      notifySuccess(res.message);
    } else if (res.mode === 'cancelled') {
      notifyInfo(res.message);
    }
  };

  const bottomNavItems = useMemo(
    () => [
      { route: 'home' as AppRoute, label: 'الرئيسية', icon: Home, badge: 0 },
      { route: 'direct_sale' as AppRoute, label: 'البيع المباشر', icon: Zap, badge: 0 },
      { route: 'sales_list' as AppRoute, label: 'المبيعات', icon: ShoppingBag, badge: 0 },
      {
        route: 'topup_requests' as AppRoute,
        label: 'التغذية',
        icon: Send,
        badge: pendingTopups.length,
      },
      { route: 'reports' as AppRoute, label: 'التقارير', icon: BarChart3, badge: 0 },
    ],
    [pendingTopups.length]
  );

  return (
    <div
      dir="rtl"
      className="taibah-app-frame flex flex-col bg-slate-100 dark:bg-[#0B1220] text-slate-900 dark:text-slate-100 select-none"
    >
      {/* 1. MODERN BRIGHT ROYAL BLUE HEADER inside the top edge of the 4-sided frame */}
      <header className="royal-header-3d relative shrink-0 px-3 z-20 border-b border-blue-300/35">
        <HeaderProgressBar />
        <div className="py-2 flex items-center justify-between gap-2">
          {/* Right (RTL): Uncropped Circular Official Logo */}
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center shrink-0 focus-visible:outline-none"
            aria-label="الشاشة الرئيسية"
          >
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-full p-0.5 bg-gradient-to-tr from-[#0F2147] via-[#93C5FD] to-[#2563EB] shadow-md shrink-0">
              <div className="w-full h-full rounded-full bg-[#061124] flex items-center justify-center overflow-hidden p-0.5">
                <img
                  src={TAIBAH_ASSETS.logo}
                  alt="شعار شبكة طيبة نت"
                  referrerPolicy="no-referrer"
                  className="w-full h-full rounded-full object-contain"
                />
              </div>
            </div>
          </button>

          {/* Center: Official Brand Title & Subtitle */}
          <div className="flex-1 min-w-0 text-center">
            <h1 className="text-[15px] sm:text-lg font-extrabold text-white truncate leading-tight">
              كروت طيبة نت
            </h1>
            <p className="text-[11px] sm:text-xs font-bold text-blue-100 truncate">
              — شبكة طيبة نت - {SUPER_ADMIN_CONFIG.name} —
            </p>
          </div>

          {/* Left: Interactive Cloud Diagnostics Icon + Circular Settings Button */}
          <div className="flex items-center gap-1.5 shrink-0">
            <CloudLinkStatusIcon onClick={() => setCloudModalOpen(true)} onDarkHeader />
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              aria-label="الإعدادات"
              className="relative w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-white/15 hover:bg-white/25 border border-blue-200/65 text-white flex items-center justify-center active:scale-95 transition-transform shrink-0 shadow-xs"
            >
              <Settings className="w-4 h-4 sm:w-5 sm:h-5" />
              {hasDeferredUpdate && (
                <span
                  aria-label="تحديث متوفر"
                  className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-red-500 border-2 border-[#12367A]"
                />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* 2. CLEAN QUICK UTILITY TOOLBAR */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200/90 dark:border-slate-800 px-2.5 py-1.5 flex items-center justify-between gap-1">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenSidebar}
            aria-label="القائمة الجانبية"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br from-[#12367A] to-[#1D4ED8] text-white flex items-center justify-center shadow-xs active:scale-95 transition-transform"
          >
            <Menu className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('notifications')}
            aria-label="جرس الإشعارات"
            className="relative w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-300/75 dark:border-blue-700/70 text-[#12367A] dark:text-blue-200 flex items-center justify-center active:scale-95 transition-transform"
          >
            <Bell className="w-4 h-4" />
            {unreadNotificationsCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-extrabold flex items-center justify-center shadow-xs tabular-nums">
                {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
              </span>
            )}
          </button>

          {/* Calm Zero-Touch Auto-Sync Status Indicator */}
          {(() => {
            const offlineNow = !isOnline || autoSyncStatus.state === 'offline_saved';
            const savingNow =
              !offlineNow &&
              (isSyncing || autoSyncStatus.state === 'syncing' || pendingOfflineSyncCount > 0);
            const liveSynced = !offlineNow && !savingNow && isConnected;
            return (
              <div
                role="status"
                aria-live="polite"
                className={`h-8 sm:h-9 px-2.5 rounded-xl border text-[11px] font-extrabold flex items-center gap-1.5 transition-colors whitespace-nowrap select-none ${
                  offlineNow
                    ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 text-amber-800 dark:text-amber-200'
                    : savingNow
                      ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-400 text-blue-800 dark:text-blue-200'
                      : liveSynced
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400/80 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-50 dark:bg-slate-800/70 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                {savingNow ? (
                  <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-300" />
                ) : offlineNow ? (
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                ) : (
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                )}
                <span className="tabular-nums">
                  {quotaExceeded
                    ? 'وضع محلي • حفظ الحصة'
                    : offlineNow
                      ? pendingOfflineSyncCount > 0
                        ? `أوفلاين • محفوظ (${pendingOfflineSyncCount})`
                        : 'أوفلاين • محفوظ'
                      : savingNow
                        ? pendingOfflineSyncCount > 0
                          ? `جاري المزامنة (${pendingOfflineSyncCount})...`
                          : 'جاري المزامنة...'
                        : 'متصل'}
                </span>
              </div>
            );
          })()}
          <GlobalSyncButton compact />
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onToggleHideNumbers}
            title={hideNumbers ? 'إظهار الأرقام' : 'إخفاء الأرقام'}
            aria-label={hideNumbers ? 'إظهار الأرقام' : 'إخفاء الأرقام'}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 flex items-center justify-center active:scale-95 transition-transform"
          >
            {hideNumbers ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={isDark ? 'الوضع النهاري' : 'الوضع الليلي'}
            aria-label={isDark ? 'الوضع النهاري' : 'الوضع الليلي'}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-blue-500/50 text-[#12367A] dark:text-blue-200 flex items-center justify-center active:scale-95 transition-transform"
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={handleShareApp}
            title="مشاركة التطبيق"
            aria-label="مشاركة التطبيق"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-700 text-blue-700 dark:text-blue-300 flex items-center justify-center active:scale-95 transition-transform"
          >
            <Share2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={signOutUser}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 flex items-center justify-center active:scale-95 transition-transform"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Calm Daily Quota Notice (keeps all locally cached cards & features running safely) */}
      {quotaExceeded && (
        <div className="shrink-0 px-2.5 py-1 bg-amber-50 dark:bg-amber-950/55 border-b border-amber-300 dark:border-amber-700 flex items-center gap-1.5 text-[10px] sm:text-[10.5px] font-bold text-amber-900 dark:text-amber-200 leading-tight">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="line-clamp-2">{QUOTA_EXCEEDED_MESSAGE_AR}</span>
        </div>
      )}

      {/* MAIN LOCKED DASHBOARD CONTENT BODY inside the 4-sided enclosed frame */}
      <main className="flex-1 min-h-0 w-full flex flex-col taibah-home-body taibah-scroll">
        <div className="flex-1 min-h-0 w-full max-w-5xl mx-auto px-2.5 py-1.5 flex flex-col gap-1.5">
          {/* 3. BALANCED PROMOTIONAL HERO SLIDER (compact clamp 112px–140px so all 9 icons fit cleanly below) */}
          {sliderEnabled && (
            <section
              aria-label="معرض راوتر MikroTik وشبكة طيبة نت"
              className="relative shrink-0 h-[clamp(112px,16.5vh,140px)] rounded-2xl overflow-hidden border-[1.5px] border-[#1E3A8A]/85 dark:border-blue-500/50 shadow-sm bg-[#0F2147]"
            >
              {slides.map((slide, idx) => (
                <div
                  key={slide.id || idx}
                  className={`absolute inset-0 transition-opacity duration-500 ${
                    idx === slideIndex ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                  }`}
                >
                  <img
                    src={slide.image || TAIBAH_ASSETS.slideMikrotik}
                    alt={slide.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  {/* Soft dark bottom-only scrim for crisp text & indicator legibility */}
                  <div className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-[#0B162E]/92 via-[#0B162E]/45 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 flex flex-col justify-end px-3 pb-2 pt-4">
                    <h2 className="text-[13px] sm:text-sm font-extrabold text-white leading-snug drop-shadow-xs line-clamp-1">
                      {slide.title}
                    </h2>
                    <p className="text-[10.5px] sm:text-xs font-semibold text-blue-100 mt-0.5 line-clamp-1 pl-14">
                      {slide.subtitle}
                    </p>
                  </div>
                </div>
              ))}

              {slides.length > 1 && (
                <div className="absolute bottom-2.5 left-3 z-20 flex items-center gap-1.5">
                  {slides.map((s, idx) => (
                    <button
                      key={s.id || idx}
                      type="button"
                      onClick={() => setSlideIndex(idx)}
                      aria-label={`الشريحة ${idx + 1}`}
                      className={`h-1.5 rounded-full transition-all ${
                        idx === slideIndex ? 'w-5 bg-[#60A5FA]' : 'w-1.5 bg-white/55 hover:bg-white/85'
                      }`}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 4. ROYAL-NAVY NEWS TICKER + STOCK STATUS BAR */}
          <section className="shrink-0 flex flex-col gap-1.5">
            {tickerEnabled && (
              <div className="h-[26px] rounded-xl bg-[#0F2147] dark:bg-slate-900 border border-[#1D4ED8]/75 flex items-center overflow-hidden">
                <span className="shrink-0 h-full px-2 bg-gradient-to-b from-[#2563EB] to-[#1D4ED8] text-white text-[10px] font-extrabold flex items-center gap-1">
                  <Bell className="w-3 h-3" />
                  أخبار
                </span>
                <div className="flex-1 overflow-hidden px-2">
                  <div
                    className="animate-marquee-rtl text-[11px] font-bold text-white"
                    style={{ ['--marquee-duration' as string]: `${tickerDurationSec}s` }}
                  >
                    {appSettings.newsTicker}
                  </div>
                </div>
              </div>
            )}

            {!warningDismissed && (
              <div
                className={`min-h-[28px] rounded-xl pr-2.5 pl-1 border flex items-center justify-between gap-1 text-[11px] font-bold transition-colors ${
                  (role === 'super_admin' || role === 'agent') &&
                  (pendingTopups.length > 0 || agentsBadgeTotal > 0)
                    ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 text-amber-900 dark:text-amber-200'
                    : isLowStock || Boolean(lowestPackage)
                      ? 'bg-red-50 dark:bg-red-950/50 border-red-400/80 text-red-700 dark:text-red-300'
                      : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400/75 text-emerald-800 dark:text-emerald-300'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if ((role === 'super_admin' || role === 'agent') && pendingTopups.length > 0) {
                      onNavigate('topup_requests');
                    } else if (
                      (role === 'super_admin' || role === 'agent') &&
                      agentsBadgeTotal > 0
                    ) {
                      onNavigate('agents_management');
                    } else if (role !== 'super_admin' && lowestPackage) {
                      openTopupForPackage(lowestPackage.id);
                    } else {
                      onNavigate(role === 'super_admin' ? 'packages' : 'stock_count');
                    }
                  }}
                  className="flex-1 min-w-0 flex items-center gap-1.5 text-right truncate"
                >
                  {(role === 'super_admin' || role === 'agent') &&
                  (pendingTopups.length > 0 || agentsBadgeTotal > 0) ? (
                    <Bell className="w-3.5 h-3.5 shrink-0 text-red-600 dark:text-amber-300" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate tabular-nums">
                    {role === 'super_admin'
                      ? pendingTopups.length > 0 && agentsBadgeTotal > 0
                        ? `طلبات جديدة: (${pendingTopups.length} تغذية • ${agentsBadgeTotal} انضمام/استعادة) — اضغط للعرض`
                        : pendingTopups.length > 0
                          ? `طلبات تغذية جديدة بانتظار التنفيذ (${pendingTopups.length}) — اضغط للعرض`
                          : agentsBadgeTotal > 0
                            ? `طلبات انضمام / استعادة بانتظار المراجعة (${agentsBadgeTotal}) — اضغط للعرض`
                            : isLowStock
                              ? `تحذير المخزن: المتبقي (${formatCount(totalAvailableCards, hideNumbers)} كرت)`
                              : `حالة المخزن: المتبقي (${formatCount(totalAvailableCards, hideNumbers)} كرت)`
                      : role === 'agent' && pendingTopups.length > 0
                        ? `طلبات كروت واردة من عملائك (${pendingTopups.length}) — اضغط للعرض`
                        : role === 'agent' && agentsBadgeTotal > 0
                          ? `طلبات انضمام عملاء جديدة (${agentsBadgeTotal}) — اضغط للعرض`
                          : lowestPackage
                            ? `تنبيه نقص باقة ${lowestPackage.price} (${formatCount(lowestPackage.availableCount, hideNumbers)} كرت) — اضغط لطلب تغذية`
                            : isLowStock
                              ? `مخزون حسابك منخفض: المتبقي (${formatCount(totalAvailableCards, hideNumbers)} كرت)`
                              : pendingTopups.length > 0
                                ? `رصيدك (${formatCount(totalAvailableCards, hideNumbers)} كرت) • لديك ${pendingTopups.length} طلب تغذية معلق`
                                : `رصيد الكروت المتاحة بحسابك: (${formatCount(totalAvailableCards, hideNumbers)} كرت)`}
                  </span>
                </button>
                {role !== 'super_admin' && lowestPackage && (
                  <button
                    type="button"
                    onClick={() => openTopupForPackage(lowestPackage.id)}
                    className="shrink-0 px-2 py-0.5 rounded-lg bg-[#12367A] text-white text-[10px] font-extrabold whitespace-nowrap"
                  >
                    اطلب تغذية
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setWarningDismissed(true)}
                  aria-label="إغلاق شريط التنبيه"
                  className="w-5 h-5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 flex items-center justify-center shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </section>

          {/* 5. FLEX-BALANCED LUXURY 9-ICON ROYAL GRID (All 3 rows 1..9 fit 100% above bottom nav without clipping) */}
          <section
            aria-label="الأيقونات الرئيسية"
            className={`flex-1 min-h-0 grid ${
              tiles.length >= 7
                ? 'grid-cols-3 grid-rows-3 gap-2'
                : 'grid-cols-2 sm:grid-cols-3 auto-rows-fr gap-2'
            }`}
          >
            {tiles.map((tile) => (
              <button
                key={tile.route}
                type="button"
                onClick={() => onNavigate(tile.route)}
                className="taibah-icon-tile relative w-full h-full min-h-[76px] rounded-2xl bg-white dark:bg-slate-900 border-[1.5px] border-[#1E3A8A]/80 dark:border-blue-500/45 shadow-xs flex flex-col items-center justify-center gap-1 px-1.5 py-1.5 overflow-hidden"
              >
                {/* Top-Right Corner: Elegant Royal Navy Sequential Number Badge (1..9) */}
                <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#0F2147] border border-blue-400/60 text-white text-[10px] font-extrabold flex items-center justify-center tabular-nums">
                  {tile.number}
                </span>

                {/* Top-Left Corner: Aligned Counter Badge */}
                {tile.badgeCount !== undefined && (
                  <span
                    className={`absolute top-1.5 left-1.5 min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-extrabold flex items-center justify-center tabular-nums ${
                      tile.badgeVariant === 'emerald'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[#DC2626] text-white'
                    }`}
                  >
                    {formatCount(tile.badgeCount, hideNumbers)}
                  </span>
                )}

                {/* Luxury Compact Gradient Icon Container (w-9 h-9 to w-10 h-10 rounded-xl, pure white glyph) */}
                <div
                  className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl ${tile.gradientClass} flex items-center justify-center shadow-sm shrink-0`}
                >
                  <TileIconGlyph route={tile.route} />
                </div>

                {/* Aligned Horizontal Arabic Label */}
                <span className="w-full text-[11px] sm:text-[11.5px] font-extrabold leading-tight text-center text-slate-900 dark:text-white flex items-center justify-center px-0.5 line-clamp-2">
                  {tile.title}
                </span>
              </button>
            ))}
          </section>
        </div>
      </main>

      {/* 6. MODERN ELEVATED BOTTOM NAVIGATION BAR (Light: Pure White #FFFFFF | Dark: Royal Navy #162447) */}
      <nav
        aria-label="التنقل السفلي"
        className="shrink-0 h-[62px] bg-white dark:bg-[#162447] border-t-[1.5px] border-[#DBEAFE] dark:border-blue-500/45 shadow-[0_-4px_14px_rgba(15,33,71,0.06)] dark:shadow-[0_-4px_16px_rgba(0,0,0,0.4)] z-20"
      >
        <div className="h-full px-1.5 grid grid-cols-5 items-center gap-1">
          {bottomNavItems.map((navItem) => {
            const Icon = navItem.icon;
            const isActive = activeRoute === navItem.route;
            return (
              <button
                key={navItem.route}
                type="button"
                onClick={() => onNavigate(navItem.route)}
                className={`relative h-full flex flex-col items-center justify-center gap-0.5 transition-colors active:scale-95 ${
                  isActive
                    ? 'text-[#1D4ED8] dark:text-blue-200'
                    : 'text-slate-500 dark:text-blue-200/75 hover:text-[#12367A] dark:hover:text-white'
                }`}
              >
                {/* Small crisp top active indicator */}
                {isActive && (
                  <span className="absolute top-0 left-1/2 -translate-x-1/2 w-7 h-[3px] rounded-b-full bg-[#1D4ED8] dark:bg-blue-400" />
                )}

                {/* Icon Capsule */}
                <span
                  className={`relative w-11 h-7 rounded-full flex items-center justify-center transition-colors ${
                    isActive
                      ? 'bg-[#1D4ED8] text-white shadow-xs dark:bg-blue-500 dark:text-white'
                      : 'bg-transparent'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={isActive ? 2.4 : 2} />
                  {navItem.badge > 0 && (
                    <span className="absolute -top-1 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#DC2626] text-white text-[9.5px] font-extrabold flex items-center justify-center tabular-nums border border-white dark:border-[#162447]">
                      {navItem.badge > 99 ? '99+' : navItem.badge}
                    </span>
                  )}
                </span>

                <span
                  className={`text-[10px] sm:text-[10.5px] whitespace-nowrap leading-none ${
                    isActive ? 'font-extrabold text-[#12367A] dark:text-white' : 'font-bold'
                  }`}
                >
                  {navItem.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      <CloudLinkDiagnosticsModal
        open={cloudModalOpen}
        onClose={() => setCloudModalOpen(false)}
        onNavigate={onNavigate}
      />
    </div>
  );
});
HomeScreen.displayName = 'HomeScreen';
