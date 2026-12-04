import React from 'react';
import {
  BarChart3,
  Bell,
  Boxes,
  CalendarClock,
  CreditCard,
  DatabaseBackup,
  FileClock,
  FileText,
  Home,
  Layers,
  LogOut,
  RotateCcw,
  Send,
  Settings,
  Share2,
  ShoppingBag,
  UserCheck,
  Users,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { shareInstalledAppApk } from '../services/appShareService';
import {
  formatYER,
  getRoleArabicLabel,
  SUPER_ADMIN_CONFIG,
  TAIBAH_ASSETS,
  type AppRoute,
} from '../types/taibah';

interface SidebarDrawerProps {
  open: boolean;
  activeRoute: AppRoute;
  hideNumbers: boolean;
  onClose: () => void;
  onNavigate: (route: AppRoute) => void;
}

export const SidebarDrawer: React.FC<SidebarDrawerProps> = ({
  open,
  activeRoute,
  hideNumbers,
  onClose,
  onNavigate,
}) => {
  const { profile, appSettings, unreadNotificationsCount, pendingTopups, signOutUser } = useFirebase();
  const { notifySuccess, notifyInfo } = useFeedback();

  if (!open || !profile) return null;

  const isAdmin = profile.role === 'super_admin';
  const isAgent = profile.role === 'agent';

  const navItems: Array<{
    route: AppRoute;
    label: string;
    icon: React.FC<{ className?: string }>;
    iconBg: string;
    badge?: number;
    visible: boolean;
  }> = [
    {
      route: 'home',
      label: 'الشاشة الرئيسية',
      icon: Home,
      iconBg: 'bg-gradient-to-br from-[#1A365D] to-blue-700 text-[#FDE68A]',
      visible: true,
    },
    {
      route: 'direct_sale',
      label: 'البيع المباشر للمستهلك',
      icon: Zap,
      iconBg: 'bg-gradient-to-br from-emerald-500 to-green-700 text-white',
      visible: true,
    },
    {
      route: 'stock_count',
      label: 'عدد المخزون',
      icon: Boxes,
      iconBg: 'bg-gradient-to-br from-blue-600 to-indigo-800 text-[#FDE68A]',
      visible: !isAdmin,
    },
    {
      route: 'electronic_cards',
      label: 'الكروت الإلكترونية (جملة)',
      icon: CreditCard,
      iconBg: 'bg-gradient-to-br from-blue-600 to-indigo-800 text-white',
      visible: isAdmin || isAgent,
    },
    {
      route: 'invoices',
      label: isAdmin || isAgent ? 'الفواتير والكروت الورقية' : 'الفواتير',
      icon: FileText,
      iconBg: 'bg-gradient-to-br from-indigo-500 to-slate-800 text-[#FDE68A]',
      visible: true,
    },
    {
      route: 'sales_list',
      label: 'المبيعات والتقارير المالية',
      icon: ShoppingBag,
      iconBg: 'bg-gradient-to-br from-amber-500 to-yellow-700 text-white',
      visible: true,
    },
    {
      route: 'customers',
      label: 'العملاء والدفتر المحاسبي',
      icon: Users,
      iconBg: 'bg-gradient-to-br from-teal-500 to-emerald-800 text-white',
      visible: true,
    },
    {
      route: 'total_accounts',
      label: 'الحساب الإجمالي وتسليم المبالغ',
      icon: Wallet,
      iconBg: 'bg-gradient-to-br from-emerald-600 to-[#1A365D] text-[#FDE68A]',
      visible: true,
    },
    {
      route: 'packages',
      label: 'الباقات واستيراد الكروت',
      icon: Layers,
      iconBg: 'bg-gradient-to-br from-purple-600 to-violet-800 text-white',
      visible: isAdmin,
    },
    {
      route: 'topup_requests',
      label: 'طلبات التغذية',
      icon: Send,
      iconBg: 'bg-gradient-to-br from-cyan-600 to-blue-800 text-white',
      badge: (isAdmin || isAgent) && pendingTopups.length > 0 ? pendingTopups.length : undefined,
      visible: true,
    },
    {
      route: 'agents_management',
      label: 'إدارة الوكلاء والعملاء',
      icon: UserCheck,
      iconBg: 'bg-gradient-to-br from-sky-600 to-[#1A365D] text-[#FDE68A]',
      visible: isAdmin || isAgent,
    },
    {
      route: 'recall_cards',
      label: 'سحب الكروت',
      icon: RotateCcw,
      iconBg: 'bg-gradient-to-br from-rose-600 to-red-800 text-white',
      visible: isAdmin || isAgent,
    },
    {
      route: 'reports',
      label: 'التقارير الشاملة (4 تقارير)',
      icon: BarChart3,
      iconBg: 'bg-gradient-to-br from-orange-500 to-amber-700 text-white',
      visible: true,
    },
    {
      route: 'notifications',
      label: 'مركز الإشعارات',
      icon: Bell,
      iconBg: 'bg-gradient-to-br from-rose-500 to-red-700 text-white',
      badge: unreadNotificationsCount > 0 ? unreadNotificationsCount : undefined,
      visible: true,
    },
    {
      route: 'settings',
      label: 'الإعدادات وحول التطبيق',
      icon: Settings,
      iconBg: 'bg-gradient-to-br from-slate-600 to-slate-900 text-[#FDE68A]',
      visible: true,
    },
    {
      route: 'backup',
      label: 'النسخ الاحتياطي السحابي',
      icon: DatabaseBackup,
      iconBg: 'bg-gradient-to-br from-emerald-600 to-teal-800 text-white',
      visible: true,
    },
    {
      route: 'task_scheduler',
      label: 'جدولة المهام التلقائية',
      icon: CalendarClock,
      iconBg: 'bg-gradient-to-br from-[#0F2147] to-[#2563EB] text-white',
      visible: isAdmin,
    },
    {
      route: 'audit_logs',
      label: 'سجل العمليات (Audit Log)',
      icon: FileClock,
      iconBg: 'bg-gradient-to-br from-[#B4860B] to-[#1A365D] text-white',
      visible: isAdmin,
    },
  ];

  return (
    <div dir="rtl" className="fixed inset-0 z-50 flex">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-black/60 transition-opacity"
        aria-hidden="true"
      />

      {/* Drawer Panel (slides from right in RTL) */}
      <aside className="relative z-10 w-[85vw] max-w-[336px] h-[100dvh] bg-slate-50 dark:bg-[#0B1220] border-l-2 border-[#1D4ED8]/70 shadow-2xl flex flex-col overflow-hidden">
        {/* Royal Profile Header with Safe Area Top */}
        <div className="royal-header-3d safe-top px-4 pb-3.5 pt-3 shrink-0 border-b-2 border-[#2563EB]/70">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-12 h-12 rounded-full p-0.5 bg-gradient-to-tr from-[#0F2147] via-[#60A5FA] to-[#1D4ED8] shrink-0 shadow-lg">
                <div className="w-full h-full rounded-full bg-[#061124] flex items-center justify-center overflow-hidden p-1">
                  <img
                    src={TAIBAH_ASSETS.logo}
                    alt="شعار شبكة طيبة نت"
                    referrerPolicy="no-referrer"
                    className="w-full h-full rounded-full object-contain"
                  />
                </div>
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold text-white truncate">{profile.name}</h2>
                <p className="text-[11px] font-bold text-blue-200">
                  {getRoleArabicLabel(profile.role)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق القائمة"
              className="w-9 h-9 rounded-full bg-white/15 border border-blue-300/70 text-white flex items-center justify-center hover:bg-white/25 shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="rounded-xl bg-[#0F2147]/80 border border-blue-400/50 px-3 py-2 flex items-center justify-between text-xs text-white shadow-inner">
            <span className="font-bold text-slate-100 tabular-nums">{profile.phone}</span>
            <span className="font-extrabold text-blue-200 tabular-nums">
              الرصيد: {formatYER(profile.balance || 0, hideNumbers)}
            </span>
          </div>
        </div>

        {/* Scrollable Navigation Links — Crisp High-Contrast Framed Cards */}
        <div className="flex-1 taibah-sub-scroll taibah-scroll p-3 space-y-2">
          {navItems
            .filter((item) => item.visible)
            .map((item) => {
              const Icon = item.icon;
              const active = activeRoute === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => {
                    onNavigate(item.route);
                    onClose();
                  }}
                  className={`w-full min-h-[46px] rounded-2xl px-2.5 py-1.5 flex items-center justify-between text-sm font-extrabold transition-all ${
                    active
                      ? 'bg-gradient-to-l from-[#0F2147] to-[#1D4ED8] text-white border-[1.5px] border-[#2563EB] shadow-md'
                      : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-[1.5px] border-slate-200 dark:border-slate-700/90 hover:border-[#2563EB] shadow-xs'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 shadow-sm border ${
                        active
                          ? 'bg-white text-[#0F2147] border-blue-200'
                          : `${item.iconBg} border-white/25`
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span className="min-w-[22px] h-5 px-1.5 rounded-full bg-[#DC2626] border border-white/60 text-white text-[10px] font-extrabold flex items-center justify-center tabular-nums shadow-sm">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}

          {/* Share Installed APK & Sign Out Framed Cards */}
          <div className="pt-2.5 mt-2.5 border-t-2 border-[#163269]/40 space-y-2">
            <button
              type="button"
              onClick={async () => {
                onClose();
                const res = await shareInstalledAppApk({
                  description: appSettings.appDescription,
                  apkUrl: appSettings.apkDownloadUrl,
                });
                if (res.ok) {
                  notifySuccess(res.message);
                } else if (res.mode === 'cancelled') {
                  notifyInfo(res.message);
                }
              }}
              className="w-full min-h-[46px] rounded-2xl bg-blue-50 dark:bg-blue-950/40 border-2 border-blue-400/80 dark:border-blue-700 text-[#1A365D] dark:text-blue-200 text-xs font-extrabold flex items-center justify-center gap-2 shadow-sm"
            >
              <span className="w-7 h-7 rounded-lg bg-[#1A365D] text-[#FDE68A] flex items-center justify-center shrink-0">
                <Share2 className="w-4 h-4" />
              </span>
              <span>مشاركة التطبيق (ملف APK)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                signOutUser();
              }}
              className="w-full min-h-[46px] rounded-2xl bg-red-50 dark:bg-red-950/50 border-2 border-red-400/80 dark:border-red-700 text-red-800 dark:text-red-300 text-xs font-extrabold flex items-center justify-center gap-2 shadow-sm"
            >
              <span className="w-7 h-7 rounded-lg bg-red-600 text-white flex items-center justify-center shrink-0">
                <LogOut className="w-4 h-4" />
              </span>
              <span>تسجيل الخروج</span>
            </button>
          </div>
        </div>

        {/* Official Developer Footer with Safe Area Bottom */}
        <footer className="shrink-0 bg-[#0F2147] border-t-2 border-[#2563EB]/70 safe-bottom px-4 py-2 text-center">
          <p className="text-xs font-extrabold text-blue-100">
            {SUPER_ADMIN_CONFIG.developerCredit}
          </p>
        </footer>
      </aside>
    </div>
  );
};
