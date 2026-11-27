import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Eye,
  EyeOff,
  Lock,
  LockKeyhole,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { SiteStatusInfo } from '../types';
import { BrandLogo } from './BrandMark';
import { SupportActionIcons } from './SupportActionIcons';

interface LoginScreenProps {
  onGoogleLogin: () => Promise<void>;
  onEmailSignIn: (email: string, password: string) => Promise<void>;
  onEmailSignUp: (name: string, email: string, password: string) => Promise<void>;
  onPasswordReset: (email: string) => Promise<void>;
  rememberedEmail?: string;
  keepSignedIn: boolean;
  onToggleKeepSignedIn: (next: boolean) => void;
  onClearAuthFeedback?: () => void;
  isLoading: boolean;
  errorMessage: string | null;
  infoMessage: string | null;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  siteStatus?: SiteStatusInfo;
  onRefreshSiteStatus?: () => Promise<void> | void;
}

type AuthMode = 'entrar' | 'cadastro' | 'redefinir';

export function LoginScreen({
  onGoogleLogin,
  onEmailSignIn,
  onEmailSignUp,
  onPasswordReset,
  rememberedEmail = '',
  keepSignedIn,
  onToggleKeepSignedIn,
  onClearAuthFeedback,
  isLoading,
  errorMessage,
  infoMessage,
  darkMode,
  onToggleDarkMode,
  siteStatus,
  onRefreshSiteStatus,
}: LoginScreenProps) {
  const [mode, setMode] = useState<AuthMode>('entrar');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(rememberedEmail);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [adminUnlockLogin, setAdminUnlockLogin] = useState(false);
  const [readerImgFailed, setReaderImgFailed] = useState(false);

  useEffect(() => {
    if (rememberedEmail && !email) {
      setEmail(rememberedEmail);
    }
  }, [rememberedEmail]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'entrar') {
      await onEmailSignIn(email.trim(), password);
    } else if (mode === 'cadastro') {
      await onEmailSignUp(name.trim(), email.trim(), password);
    } else {
      await onPasswordReset(email.trim());
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8FF] dark:bg-[#0B0F17] text-[#1E2028] dark:text-slate-100 flex flex-col">
      <header className="w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between gap-8 border-b border-[#EAE4F7]/70 dark:border-slate-800/80">
        <BrandLogo size="md" />

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#575368] dark:text-slate-300">
          <a href="#recursos" className="hover:text-[#B11C43] dark:hover:text-white whitespace-nowrap shrink-0 transition-colors">
            Estante
          </a>
          <a href="#leitura" className="hover:text-[#B11C43] dark:hover:text-white whitespace-nowrap shrink-0 transition-colors">
            Mangás & Novels
          </a>
          <a href="#publicacao" className="hover:text-[#B11C43] dark:hover:text-white whitespace-nowrap shrink-0 transition-colors">
            Volumes
          </a>
          <a href="#acesso" className="hover:text-[#B11C43] dark:hover:text-white whitespace-nowrap shrink-0 transition-colors">
            Publicação
          </a>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <SupportActionIcons compact />
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Ativar tema claro' : 'Ativar tema escuro'}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-[#575368] dark:text-slate-300 hover:text-[#B11C43] transition-colors cursor-pointer shrink-0"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
        {/* Editorial Left Column */}
        <section className="lg:col-span-6 space-y-8" id="recursos">
          <div className="space-y-4">
            <p className="text-xs font-semibold tracking-wide text-[#B11C43] dark:text-[#FF5C82]">
              Livros, Mangás, Manhwas, Webtoons, HQs &amp; NovelChat · 100% Grátis
            </p>
            <h1 className="font-serif-editorial text-4xl sm:text-5xl font-bold tracking-tight text-[#1E2028] dark:text-white leading-[1.12]">
              Sua estante favorita para devorar histórias e publicar sem pagar nada.
            </h1>
            <p className="text-base text-[#575368] dark:text-slate-300 max-w-xl leading-relaxed">
              Continue exatamente de onde parou, leia em modo Webtoon, Mangá ou Livro com conforto total, comente nas obras e encontre toda a comunidade no nosso Servidor!
            </p>
          </div>

          {/* KomaFolio Editorial Showcase Card with Full Borderless Hero Art */}
          <div
            className="rounded-3xl bg-[#F59E0B]/15 dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 p-6 sm:p-7 shadow-sm flex flex-col sm:flex-row sm:items-center gap-5"
            id="leitura"
          >
            <div className="space-y-2.5 flex-1 min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82]">
                <BookOpen className="w-4 h-4 shrink-0" />
                <span>Leitura Completa &amp; Publicação Gratuita</span>
              </div>
              <h2 className="font-serif-editorial text-2xl sm:text-3xl font-bold leading-tight text-[#1E2028] dark:text-white">
                Bora mergulhar no KomaFolio!
              </h2>
              <p className="text-sm text-[#575368] dark:text-slate-300 leading-relaxed">
                Alterne entre rolagem vertical estilo Webtoon, páginas duplas de Mangá/HQ, livros com tema sépia/noturno e episódios interativos de NovelChat.
              </p>
            </div>
            <div className="w-40 sm:w-44 shrink-0">
              {readerImgFailed ? (
                <div className="w-full py-6 flex flex-col items-center justify-center text-center text-[#B11C43]">
                  <BookOpen className="w-6 h-6 mb-1" />
                  <span className="text-[11px] font-semibold">Leitura KomaFolio</span>
                </div>
              ) : (
                <img
                  src="/assets/aistudio/image_d448b2b5.png"
                  alt="Personagens em destaque no KomaFolio"
                  onError={() => setReaderImgFailed(true)}
                  className="w-full h-auto object-contain block"
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-[#575368] dark:text-slate-300" id="publicacao">
            <div className="bg-white dark:bg-[#141A24] rounded-2xl p-5 border border-[#EAE4F7] dark:border-slate-800 space-y-1.5">
              <p className="font-display text-sm font-bold text-[#1E2028] dark:text-white">
                Publique do Seu Dispositivo Sem Taxas
              </p>
              <p className="leading-relaxed">
                Envie capas, PDFs, sequências de páginas em imagem ou crie histórias de NovelChat grátis direto do celular ou computador.
              </p>
            </div>
            <div className="bg-white dark:bg-[#141A24] rounded-2xl p-5 border border-[#EAE4F7] dark:border-slate-800 space-y-1.5">
              <p className="font-display text-sm font-bold text-[#1E2028] dark:text-white">
                Servidor Aberto &amp; Comentários
              </p>
              <p className="leading-relaxed">
                Converse com outros leitores no Servidor da comunidade e deixe suas teorias nos comentários de cada obra.
              </p>
            </div>
          </div>
        </section>

        {/* Right Column: Mandatory Auth Card */}
        <section className="lg:col-span-6" id="acesso">
          <div className="bg-white dark:bg-[#141A24] rounded-3xl p-6 sm:p-8 shadow-[0_12px_36px_rgba(30,32,40,0.06)] border border-[#EAE4F7] dark:border-slate-800 space-y-6">
            {siteStatus?.isClosed && !adminUnlockLogin ? (
              <div className="space-y-5">
                <div className="w-12 h-12 rounded-2xl bg-[#FFF0F3] dark:bg-rose-950/40 text-[#B11C43] flex items-center justify-center">
                  <LockKeyhole className="w-6 h-6" />
                </div>
                <div className="space-y-2">
                  <h2 className="font-serif-editorial text-2xl font-bold text-[#1E2028] dark:text-white">
                    Site temporariamente fechado
                  </h2>
                  <p className="text-sm text-[#575368] dark:text-slate-300 leading-relaxed">
                    {siteStatus.closedMessage}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <SupportActionIcons />
                  {onRefreshSiteStatus && (
                    <button
                      type="button"
                      onClick={() => onRefreshSiteStatus()}
                      className="min-h-[42px] px-4 rounded-2xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>Verificar novamente</span>
                    </button>
                  )}
                </div>

                <div className="pt-3 border-t border-[#EAE4F7] dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setAdminUnlockLogin(true)}
                    className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] hover:underline cursor-pointer"
                  >
                    Entrar como administrador para reabrir o site
                  </button>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onGoogleLogin}
                  disabled={isLoading}
                  className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-[#FAF8FF] dark:bg-[#1B2332] hover:bg-[#F3EFFB] dark:hover:bg-[#222C3F] border border-[#EAE4F7] dark:border-slate-700 text-[#1E2028] dark:text-white font-semibold text-sm flex items-center justify-center gap-3 shadow-sm transition-all cursor-pointer"
                >
                  <svg className="w-5 h-5 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                  </svg>
                  <span>Continuar com Google</span>
                </button>

                <div className="relative flex items-center py-0.5">
                  <div className="flex-1 border-t border-[#EAE4F7] dark:border-slate-800" />
                  <span className="px-3 text-xs text-[#847E96]">ou com e-mail</span>
                  <div className="flex-1 border-t border-[#EAE4F7] dark:border-slate-800" />
                </div>

                <div className="flex items-center justify-between gap-4 border-b border-[#EAE4F7] dark:border-slate-800 pb-3">
                  <div className="flex items-center gap-5">
                    {(
                      [
                        { id: 'entrar', label: 'Entrar' },
                        { id: 'cadastro', label: 'Criar conta' },
                        { id: 'redefinir', label: 'Redefinir senha' },
                      ] as Array<{ id: AuthMode; label: string }>
                    ).map((tab) => {
                      const active = mode === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            setMode(tab.id);
                            onClearAuthFeedback?.();
                          }}
                          className={`min-h-[38px] text-sm font-semibold relative transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'text-[#1E2028] dark:text-white'
                              : 'text-[#847E96] hover:text-[#1E2028] dark:hover:text-slate-200'
                          }`}
                        >
                          {tab.label}
                          {active && (
                            <span className="absolute left-0 right-0 -bottom-3 h-0.5 bg-[#B11C43] rounded-full" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  {mode === 'cadastro' && (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-[#1E2028] dark:text-slate-300">
                        Nome completo
                      </span>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Como deseja ser identificado"
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-sm text-[#1E2028] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#B11C43]/30"
                      />
                    </label>
                  )}

                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-[#1E2028] dark:text-slate-300">
                      E-mail
                    </span>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="voce@exemplo.com"
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-sm text-[#1E2028] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#B11C43]/30"
                    />
                  </label>

                  {mode !== 'redefinir' && (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-[#1E2028] dark:text-slate-300">
                        Senha
                      </span>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Mínimo 6 caracteres"
                          className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-sm text-[#1E2028] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#B11C43]/30"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-[#6B667A] hover:text-[#1E2028] dark:hover:text-white flex items-center justify-center cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </label>
                  )}

                  {mode !== 'redefinir' && (
                    <label className="flex items-center gap-2.5 cursor-pointer select-none pt-0.5">
                      <input
                        type="checkbox"
                        checked={keepSignedIn}
                        onChange={(e) => onToggleKeepSignedIn(e.target.checked)}
                        className="w-4 h-4 rounded border-[#D4CCE8] accent-[#B11C43]"
                      />
                      <span className="text-xs font-medium text-[#575368] dark:text-slate-300">
                        Manter minha conta salva neste dispositivo
                      </span>
                    </label>
                  )}

                  {errorMessage && (
                    <div
                      role="alert"
                      className="rounded-xl bg-[#FFF0F3] dark:bg-rose-950/40 border border-[#F5B8C6] dark:border-rose-800 px-4 py-3 text-xs text-[#B11C43] dark:text-rose-200 leading-relaxed"
                    >
                      {errorMessage}
                    </div>
                  )}

                  {infoMessage && (
                    <div className="rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 px-4 py-3 text-xs text-teal-800 dark:text-teal-200 leading-relaxed">
                      {infoMessage}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full min-h-[48px] rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    <Lock className="w-4 h-4" />
                    <span>
                      {isLoading
                        ? 'Entrando...'
                        : mode === 'entrar'
                          ? 'Entrar com e-mail'
                          : mode === 'cadastro'
                            ? 'Criar conta e entrar agora'
                            : 'Enviar link de redefinição'}
                    </span>
                  </button>
                </form>

                <div className="flex items-center justify-between gap-3 text-xs text-[#6B667A] dark:text-slate-400 pt-1">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#0EA5A4] shrink-0" />
                    <span>
                      Login salvo automaticamente no dispositivo até você escolher sair.
                    </span>
                  </div>
                  {siteStatus?.isClosed && adminUnlockLogin && (
                    <button
                      type="button"
                      onClick={() => setAdminUnlockLogin(false)}
                      className="text-xs font-semibold text-[#B11C43] hover:underline shrink-0 cursor-pointer"
                    >
                      Voltar
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </section>
      </main>

      <footer className="w-full max-w-6xl mx-auto px-6 py-5 border-t border-[#EAE4F7]/70 dark:border-slate-800/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#6B667A] dark:text-slate-400">
        <span>KomaFolio · Mangás, Webtoons, Manhwas, HQs, Livros &amp; NovelChat</span>
        <div className="flex items-center gap-3">
          <span>Suporte e Comunidade:</span>
          <SupportActionIcons compact />
        </div>
      </footer>
    </div>
  );
}
