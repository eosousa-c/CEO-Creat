import React from 'react';

export const APP_LOGO_SRC = '/assets/aistudio/image_65b78ab0.png';

interface BrandLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  showText?: boolean;
  subtitle?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, string> = {
  xs: 'w-7 h-7 rounded-lg',
  sm: 'w-9 h-9 rounded-xl',
  md: 'w-11 h-11 rounded-2xl',
  lg: 'w-16 h-16 rounded-2xl',
  xl: 'w-32 h-32 sm:w-36 sm:h-36 rounded-[2rem]',
};

export function BrandLogo({
  size = 'sm',
  showText = true,
  subtitle,
  className = '',
}: BrandLogoProps) {
  return (
    <div className={`inline-flex items-center gap-2.5 shrink-0 ${className}`}>
      <img
        src={APP_LOGO_SRC}
        alt="Logotipo KomaFolio"
        className={`${SIZE_CLASSES[size]} object-cover shrink-0 shadow-sm ring-1 ring-[#1E2028]/10 dark:ring-white/10`}
      />
      {showText && (
        <div className="min-w-0 leading-tight">
          <span className="block font-display text-xl font-bold tracking-tight text-[#1E2028] dark:text-white whitespace-nowrap">
            Koma<span className="text-[#B11C43] dark:text-[#FF5C82]">Folio</span>
          </span>
          {subtitle && (
            <span className="block text-[11px] font-medium text-[#6B667A] dark:text-slate-400 truncate">
              {subtitle}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
