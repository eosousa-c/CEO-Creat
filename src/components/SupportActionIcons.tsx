import React from 'react';
import { Mail } from 'lucide-react';

export const DISCORD_INVITE_URL = 'https://discord.gg/E2WNeWzPX';
const SUPPORT_MAILTO_HREF = 'mailto:' + 'ofsousa02' + '@' + 'gmail.com?subject=Suporte%20KomaFolio';

interface SupportActionIconsProps {
  compact?: boolean;
  className?: string;
}

/**
 * Ícones diretos de Suporte por E-mail (sem exibir o endereço na tela)
 * e Grupo Oficial do Discord.
 */
export function SupportActionIcons({
  compact = false,
  className = '',
}: SupportActionIconsProps) {
  const sizeClasses = compact ? 'min-h-[38px] min-w-[38px] rounded-xl' : 'min-h-[42px] min-w-[42px] rounded-2xl';

  return (
    <div className={`inline-flex items-center gap-2 shrink-0 ${className}`}>
      <a
        href={SUPPORT_MAILTO_HREF}
        aria-label="Suporte por e-mail"
        title="Suporte por e-mail"
        className={`${sizeClasses} bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-[#B11C43] dark:text-[#FF5C82] hover:bg-[#FFF0F3] dark:hover:bg-rose-950/30 flex items-center justify-center transition-colors cursor-pointer`}
      >
        <Mail className="w-4 h-4" />
      </a>

      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Entrar no grupo do Discord"
        title="Grupo do Discord"
        className={`${sizeClasses} bg-[#5865F2] hover:bg-[#4752C4] text-white flex items-center justify-center shadow-sm transition-colors cursor-pointer`}
      >
        <svg
          viewBox="0 0 24 24"
          className="w-4 h-4 fill-current"
          aria-hidden="true"
        >
          <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
        </svg>
      </a>
    </div>
  );
}
