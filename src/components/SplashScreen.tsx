import React, { useLayoutEffect } from 'react';
import { APP_LOGO_SRC } from './BrandMark';

interface SplashScreenProps {
  isExiting: boolean;
  hasSavedSession?: boolean;
}

export function SplashScreen({ isExiting, hasSavedSession = false }: SplashScreenProps) {
  useLayoutEffect(() => {
    const bootSplash = document.getElementById('pocket-boot-splash');
    if (bootSplash) {
      bootSplash.remove();
    }
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Carregando KomaFolio"
      style={{
        paddingTop: 'max(24px, env(safe-area-inset-top))',
        paddingBottom: 'max(32px, env(safe-area-inset-bottom))',
      }}
      className={`fixed inset-0 z-[9999] min-h-[100dvh] w-full flex flex-col items-center justify-between px-6 transition-opacity duration-300 motion-reduce:transition-none ${
        isExiting ? 'opacity-0 pointer-events-none' : 'opacity-100'
      } bg-[#FAF8FF] dark:bg-[#0B0F17]`}
    >
      <div className="h-11" aria-hidden="true" />

      <div className="flex items-center justify-center">
        <img
          src={APP_LOGO_SRC}
          alt="KomaFolio"
          className="w-[clamp(92px,24vw,132px)] h-[clamp(92px,24vw,132px)] rounded-[26%] object-cover shadow-[0_18px_42px_rgba(30,32,40,0.12)] dark:shadow-[0_18px_42px_rgba(0,0,0,0.45)] select-none"
        />
      </div>

      <div className="flex flex-col items-center text-center gap-1">
        <span className="text-[11px] font-medium text-[#7C758D] dark:text-slate-500 tracking-wide">
          {hasSavedSession ? 'Entrando na sua estante' : 'Mangás, Webtoons & Novels'}
        </span>
        <span className="font-display text-lg font-bold tracking-tight text-[#1E2028] dark:text-white">
          Koma<span className="text-[#B11C43] dark:text-[#FF5C82]">Folio</span>
        </span>
      </div>
    </div>
  );
}
