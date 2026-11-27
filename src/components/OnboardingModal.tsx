import React, { useState } from 'react';
import { BookOpen, Feather } from 'lucide-react';
import { DEFAULT_GENRES, type UserRole } from '../types';
import { BrandLogo } from './BrandMark';

interface OnboardingModalProps {
  initialRole: UserRole;
  displayName: string;
  onComplete: (role: UserRole, favoriteGenres: string[]) => Promise<void>;
}

export function OnboardingModal({
  initialRole,
  displayName,
  onComplete,
}: OnboardingModalProps) {
  const [role, setRole] = useState<UserRole>(initialRole);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(['Ação', 'Fantasia']);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) =>
      prev.includes(genre)
        ? prev.filter((g) => g !== genre)
        : prev.length < 5
          ? [...prev, genre]
          : prev
    );
  };

  const handleFinish = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      await onComplete(role, selectedGenres);
    } catch {
      setErrorMsg('Não foi possível salvar suas preferências agora. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1E2028]/70 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Configuração inicial da conta"
    >
      <div className="max-w-lg w-full bg-white dark:bg-[#141A24] rounded-3xl p-6 sm:p-8 border border-[#EAE4F7] dark:border-slate-800 shadow-2xl space-y-6">
        <div className="space-y-3">
          <BrandLogo size="md" />
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82]">
              Boas-vindas ao KomaFolio
            </p>
            <h2 className="font-serif-editorial text-2xl font-bold text-[#1E2028] dark:text-white">
              Olá, {displayName.split(' ')[0]}! Vamos preparar sua estante.
            </h2>
            <p className="text-sm text-[#575368] dark:text-slate-400">
              Escolha como deseja usar a plataforma e seus gêneros favoritos (publicação 100% gratuita!).
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[#1E2028] dark:text-slate-300">
            Seu perfil principal
          </span>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setRole('leitor')}
              className={`min-h-[56px] p-3 rounded-2xl border text-left flex items-center gap-3 transition-colors cursor-pointer ${
                role === 'leitor'
                  ? 'border-[#B11C43] bg-[#FFF0F3] dark:bg-rose-950/20'
                  : 'border-[#EAE4F7] dark:border-slate-800'
              }`}
            >
              <BookOpen className="w-5 h-5 text-[#B11C43] shrink-0" />
              <div>
                <p className="text-sm font-bold text-[#1E2028] dark:text-white">Leitor</p>
                <p className="text-[11px] text-[#575368] dark:text-slate-400">
                  Ler mangás, livros &amp; NovelChat
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setRole('autor')}
              className={`min-h-[56px] p-3 rounded-2xl border text-left flex items-center gap-3 transition-colors cursor-pointer ${
                role === 'autor'
                  ? 'border-[#0EA5A4] bg-teal-50/60 dark:bg-teal-950/20'
                  : 'border-[#EAE4F7] dark:border-slate-800'
              }`}
            >
              <Feather className="w-5 h-5 text-[#0EA5A4] shrink-0" />
              <div>
                <p className="text-sm font-bold text-[#1E2028] dark:text-white">Autor</p>
                <p className="text-[11px] text-[#575368] dark:text-slate-400">
                  Publicar grátis sem taxas
                </p>
              </div>
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[#1E2028] dark:text-slate-300">
            Gêneros favoritos (escolha até 5)
          </span>
          <div className="flex flex-wrap gap-2 max-h-48 overflow-y-auto pr-1">
            {DEFAULT_GENRES.map((genre) => {
              const selected = selectedGenres.includes(genre);
              return (
                <button
                  key={genre}
                  type="button"
                  onClick={() => toggleGenre(genre)}
                  className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[#B11C43] text-white'
                      : 'bg-[#F3EFFB] dark:bg-slate-800 text-[#4B465C] dark:text-slate-300'
                  }`}
                >
                  {genre}
                </button>
              );
            })}
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl bg-[#FFF0F3] dark:bg-rose-950/40 border border-[#F5B8C6] dark:border-rose-800 px-4 py-3 text-xs text-[#B11C43] dark:text-rose-200">
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          disabled={saving}
          onClick={handleFinish}
          className="w-full min-h-[48px] rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          {saving ? 'Salvando preferências...' : 'Entrar no KomaFolio'}
        </button>
      </div>
    </div>
  );
}
