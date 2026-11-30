import React from 'react';
import { SUPER_ADMIN_CONFIG, TAIBAH_ASSETS } from '../types/taibah';

export const SplashScreen: React.FC = () => {
  return (
    <div
      dir="rtl"
      className="taibah-app-frame relative flex flex-col items-center justify-center bg-gradient-to-b from-[#0F2147] via-[#12367A] to-[#0F2147] text-white px-6 select-none"
    >
      <div className="relative flex flex-col items-center">
        <div className="w-28 h-28 rounded-full p-1 bg-gradient-to-tr from-[#0F2147] via-[#93C5FD] to-[#2563EB] shadow-lg">
          <div className="w-full h-full rounded-full bg-[#061124] flex items-center justify-center overflow-hidden p-1.5">
            <img
              src={TAIBAH_ASSETS.logo}
              alt="شعار كروت طيبة نت"
              referrerPolicy="no-referrer"
              className="w-full h-full rounded-full object-contain"
            />
          </div>
        </div>
        <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-white">
          كروت طيبة نت
        </h1>
        <p className="mt-1 text-sm font-semibold text-blue-200">
          شبكة طيبة نت اللاسلكية — TAIBAH NET
        </p>

        <div className="mt-8 w-44 h-1.5 rounded-full bg-white/15 overflow-hidden">
          <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[#2563EB] via-[#93C5FD] to-[#2563EB]" />
        </div>
        <p className="mt-3 text-xs text-blue-100/90">جاري الاتصال السحابي الآمن...</p>
      </div>

      <p className="absolute bottom-5 text-xs text-blue-100/85 font-semibold">
        {SUPER_ADMIN_CONFIG.developerCredit}
      </p>
    </div>
  );
};
