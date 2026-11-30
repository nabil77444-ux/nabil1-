import React, { useRef, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Lock, LogOut, ShieldCheck } from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import { useFeedback } from '../lib/feedback';
import { SUPER_ADMIN_CONFIG, TAIBAH_ASSETS } from '../types/taibah';

export const MandatoryPasswordChangeModal: React.FC = () => {
  const { profile, completeMandatoryPasswordChange, signOutUser } = useFirebase();
  const { notifyWarning } = useFeedback();

  const newPassRef = useRef<HTMLInputElement | null>(null);
  const confirmPassRef = useRef<HTMLInputElement | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const pwd = (newPassRef.current?.value || '').trim();
    const confirm = (confirmPassRef.current?.value || '').trim();

    if (pwd.length < 6) {
      notifyWarning('كلمة المرور قصيرة', 'يجب أن تكون كلمة المرور الجديدة 6 أحرف أو أرقام على الأقل.');
      return;
    }
    if (pwd.toUpperCase().startsWith('TN-')) {
      notifyWarning('اختر كلمة مرور شخصية', 'يرجى اختيار كلمة مرور جديدة خاصة بك غير الرمز المؤقت.');
      return;
    }
    if (pwd !== confirm) {
      notifyWarning('عدم تطابق', 'كلمتا المرور غير متطابقتين — يرجى التأكد وإعادة المحاولة.');
      return;
    }

    setSubmitting(true);
    try {
      await completeMandatoryPasswordChange(pwd);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="taibah-app-frame min-h-[100dvh] w-full overflow-y-auto flex flex-col items-center justify-center bg-gradient-to-b from-[#0F172A] via-[#1A365D] to-[#0F172A] p-4 safe-top safe-bottom"
    >
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border-[1.5px] border-[#163269] dark:border-blue-500/45 shadow-2xl overflow-hidden">
        {/* Royal Brand Header */}
        <div className="bg-[#0F2147] px-5 pt-5 pb-4 text-center border-b-2 border-[#2563EB]/70">
          <div className="w-16 h-16 rounded-full mx-auto p-0.5 bg-gradient-to-tr from-[#0F2147] via-[#60A5FA] to-[#1D4ED8] shadow">
            <div className="w-full h-full rounded-full bg-[#061124] flex items-center justify-center overflow-hidden p-1">
              <img
                src={TAIBAH_ASSETS.logo}
                alt="شعار شبكة طيبة نت"
                referrerPolicy="no-referrer"
                className="w-full h-full rounded-full object-contain"
              />
            </div>
          </div>
          <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1D4ED8]/35 border border-blue-400/60 text-blue-100 text-[11px] font-extrabold">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>إجراء أمني إجباري — روبوت طيبة نت</span>
          </div>
          <h2 className="mt-2 text-lg font-extrabold text-white">
            تعيين كلمة المرور الجديدة
          </h2>
          <p className="mt-1 text-xs font-semibold text-blue-100 leading-relaxed">
            مرحباً {profile?.name || 'بك'}، تم التحقق من كلمة المرور المؤقتة بنجاح. يرجى تعيين كلمة مرور جديدة دائمة لحسابك الآن للدخول إلى التطبيق.
          </p>
        </div>

        {/* Form Body — Uncontrolled inputs with explicit full keyboard (`inputMode="text"`) */}
        <form onSubmit={handleSubmit} className="p-5 space-y-3.5" autoComplete="off">
          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold text-[#1A365D] dark:text-[#FDE68A]">
              كلمة المرور الجديدة
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={newPassRef}
                type={showNew ? 'text' : 'password'}
                inputMode="text"
                required
                minLength={6}
                defaultValue=""
                placeholder="أدخل كلمة مرور جديدة (6 أحرف/أرقام على الأقل)"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                dir="auto"
                enterKeyHint="next"
                data-lpignore="true"
                data-form-type="other"
                className="w-full min-h-[46px] rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 pr-9 pl-10 text-base font-bold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                aria-label={showNew ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 dark:text-slate-300"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold text-[#1A365D] dark:text-[#FDE68A]">
              تأكيد كلمة المرور الجديدة
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={confirmPassRef}
                type={showConfirm ? 'text' : 'password'}
                inputMode="text"
                required
                minLength={6}
                defaultValue=""
                placeholder="أعد كتابة كلمة المرور الجديدة"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                dir="auto"
                enterKeyHint="done"
                data-lpignore="true"
                data-form-type="other"
                className="w-full min-h-[46px] rounded-xl border-2 border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 pr-9 pl-10 text-base font-bold text-slate-900 dark:text-white focus:border-[#2563EB] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                aria-label={showConfirm ? 'إخفاء التأكيد' : 'إظهار التأكيد'}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 dark:text-slate-300"
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[46px] rounded-xl bg-gradient-to-b from-[#1D4ED8] via-[#163269] to-[#0F2147] border-[1.5px] border-[#2563EB] text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-md disabled:opacity-60"
          >
            <CheckCircle2 className="w-4 h-4 text-blue-200" />
            <span>{submitting ? 'جاري حفظ كلمة المرور...' : 'حفظ كلمة المرور والدخول للتطبيق'}</span>
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={signOutUser}
            className="w-full min-h-[40px] rounded-xl text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-red-600 flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-4 h-4" />
            <span>إلغاء وتسجيل الخروج</span>
          </button>

          <p className="text-center text-[11px] font-bold text-slate-500 dark:text-slate-400 pt-1">
            {SUPER_ADMIN_CONFIG.developerCredit}
          </p>
        </form>
      </div>
    </div>
  );
};
