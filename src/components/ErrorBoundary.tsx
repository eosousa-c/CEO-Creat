import React from 'react';
import { BrandLogo } from './BrandMark';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Ocorreu um erro inesperado no KomaFolio.',
    };
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          friendly = `Erro de sincronização (${parsed.operationType || 'leitura'}): ${parsed.error}`;
        }
      } catch {
        // Not JSON
      }

      return (
        <div className="min-h-screen flex items-center justify-center bg-[#FAF8FF] dark:bg-[#0B0F17] p-6">
          <div className="max-w-md w-full bg-white dark:bg-[#141A24] rounded-2xl border border-[#EAE4F7] dark:border-slate-800 p-6 shadow-sm space-y-4">
            <BrandLogo size="sm" />
            <h2 className="font-serif-editorial text-xl font-bold text-[#1E2028] dark:text-white">
              Algo interrompeu sua leitura
            </h2>
            <p className="text-sm text-[#575368] dark:text-slate-300 leading-relaxed break-words">
              {friendly}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 w-full py-2.5 px-4 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Recarregar KomaFolio
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
