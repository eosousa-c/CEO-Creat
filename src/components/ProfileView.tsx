import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Camera,
  CheckCircle2,
  Compass,
  CreditCard,
  ExternalLink,
  HardDrive,
  LogOut,
  MapPin,
  Moon,
  Receipt,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { useStripePayment } from '../hooks/useStripePayment';
import { listOfflinePdfs, removeOfflinePdf } from '../services/offlineCacheService';
import { updateUserProfileFields } from '../services/pocketStoryService';
import { uploadProfileAvatarWithFallback } from '../services/storageCoverService';
import {
  appendStripeLinkParams,
  fetchBillingConfig,
  fetchMyStripeInvoices,
  type BillingConfig,
  type StripeInvoiceSummary,
} from '../services/subscriptionApi';
import type {
  Book,
  ReadProgress,
  SubscriptionEntitlement,
  UserProfile,
  UserRole,
} from '../types';

interface ProfileViewProps {
  profile: UserProfile;
  entitlement: SubscriptionEntitlement | null;
  isAdmin: boolean;
  isRootAdmin: boolean;
  progressMap: Record<string, ReadProgress>;
  catalog: Book[];
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onProfileUpdated: (updates: Partial<UserProfile>) => void;
  onOpenBook: (book: Book) => void;
  onLogout: () => Promise<void>;
}

export function ProfileView({
  profile,
  entitlement,
  isAdmin,
  isRootAdmin,
  progressMap,
  catalog,
  darkMode,
  onToggleDarkMode,
  onProfileUpdated,
  onOpenBook,
  onLogout,
}: ProfileViewProps) {
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [bio, setBio] = useState(profile.bio || '');
  const [originLocation, setOriginLocation] = useState(profile.originLocation || '');
  const [currentLocation, setCurrentLocation] = useState(profile.currentLocation || '');
  const [photoUrl, setPhotoUrl] = useState(profile.photoUrl || '');

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [offlineItems, setOfflineItems] = useState<
    Array<{ key: string; title: string; unitLabel: string; sizeBytes: number }>
  >([]);
  const [billingConfig, setBillingConfig] = useState<BillingConfig | null>(null);
  const [stripeInvoices, setStripeInvoices] = useState<StripeInvoiceSummary[]>([]);
  const [loadingBilling, setLoadingBilling] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const {
    isProcessing: stripeBusy,
    error: stripeError,
    statusMessage: stripeStatusMsg,
    actionUrl: stripeActionUrl,
    startCheckout,
    openCustomerPortal,
  } = useStripePayment();

  useEffect(() => {
    setDisplayName(profile.displayName);
    setBio(profile.bio || '');
    setOriginLocation(profile.originLocation || '');
    setCurrentLocation(profile.currentLocation || '');
    setPhotoUrl(profile.photoUrl || '');
  }, [profile]);

  useEffect(() => {
    listOfflinePdfs().then(setOfflineItems).catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingBilling(true);
    Promise.all([
      fetchBillingConfig().catch(() => null),
      fetchMyStripeInvoices().catch(() => null),
    ])
      .then(([cfg, invData]) => {
        if (!active) return;
        if (cfg) setBillingConfig(cfg);
        if (invData) {
          setStripeInvoices(invData.invoices || []);
          if (!cfg && invData.paymentLinkUrl) {
            setBillingConfig({
              paymentLinkUrl: invData.paymentLinkUrl,
              amountCents: invData.amountCents,
              currency: invData.currency,
              priceLabel: invData.priceLabel,
              stripeConfigured: invData.stripeConfigured,
              updatedAt: new Date().toISOString(),
            });
          }
        }
      })
      .finally(() => {
        if (active) setLoadingBilling(false);
      });
    return () => {
      active = false;
    };
  }, [profile.uid]);

  const rawConfiguredStripeLink =
    billingConfig?.paymentLinkUrl ||
    (import.meta.env.VITE_STRIPE_PAYMENT_LINK_URL?.trim() || '');
  const personalizedStripeLink = appendStripeLinkParams(
    rawConfiguredStripeLink,
    profile.email,
    profile.uid
  );

  const historyItems = Object.values(progressMap);
  const totalOfflineMb = (
    offlineItems.reduce((acc, item) => acc + item.sizeBytes, 0) /
    (1024 * 1024)
  ).toFixed(2);

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingPhoto(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const uploaded = await uploadProfileAvatarWithFallback(file, profile.uid);
      setPhotoUrl(uploaded.url);
      await updateUserProfileFields(profile.uid, { photoUrl: uploaded.url });
      onProfileUpdated({ photoUrl: uploaded.url });
      setSaveMessage('Foto de perfil atualizada com sucesso!');
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Não foi possível enviar a foto do dispositivo.'
      );
    } finally {
      setUploadingPhoto(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setSaveError('Informe seu nome de exibição.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const updates: Partial<UserProfile> = {
        displayName: displayName.trim(),
        bio: bio.trim(),
        originLocation: originLocation.trim(),
        currentLocation: currentLocation.trim(),
        ...(photoUrl.trim() ? { photoUrl: photoUrl.trim() } : {}),
      };
      await updateUserProfileFields(profile.uid, updates);
      onProfileUpdated(updates);
      setSaveMessage('Perfil e localização atualizados e visíveis na comunidade!');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Erro ao salvar alterações do perfil.');
    } finally {
      setSaving(false);
    }
  };

  const handleRoleSwitch = async (nextRole: UserRole) => {
    await updateUserProfileFields(profile.uid, { role: nextRole });
    onProfileUpdated({ role: nextRole });
  };

  const handleNotificationsToggle = async () => {
    const next = !profile.notificationsEnabled;
    await updateUserProfileFields(profile.uid, { notificationsEnabled: next });
    onProfileUpdated({ notificationsEnabled: next });
  };

  const handleRemoveOffline = async (key: string) => {
    await removeOfflinePdf(key);
    setOfflineItems((prev) => prev.filter((item) => item.key !== key));
  };

  return (
    <div className="space-y-8">
      {/* Header Card */}
      <div className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
        <div className="flex items-center gap-4">
          <div className="relative shrink-0">
            {photoUrl ? (
              <img
                src={photoUrl}
                alt={profile.displayName}
                referrerPolicy="no-referrer"
                className="w-20 h-20 rounded-2xl object-cover border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="w-20 h-20 rounded-2xl bg-[#B11C43] text-white font-display text-3xl font-bold flex items-center justify-center">
                {profile.displayName.charAt(0).toUpperCase()}
              </div>
            )}
            <button
              type="button"
              disabled={uploadingPhoto}
              onClick={() => photoInputRef.current?.click()}
              aria-label="Trocar foto de perfil do dispositivo"
              className="absolute -bottom-2 -right-2 w-9 h-9 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-md flex items-center justify-center hover:bg-[#B11C43] hover:text-white transition-colors cursor-pointer"
            >
              <Camera className="w-4 h-4" />
            </button>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleAvatarSelected}
              className="hidden"
            />
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white truncate">
                {profile.displayName}
              </h1>
              {isRootAdmin ? (
                <span className="px-2.5 py-0.5 rounded-lg bg-[#FFF0F3] dark:bg-rose-950/40 text-[#B11C43] dark:text-[#FF5C82] text-[11px] font-bold">
                  Admin Principal
                </span>
              ) : isAdmin ? (
                <span className="px-2.5 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4] text-[11px] font-bold">
                  Publicador Autorizado (Grátis)
                </span>
              ) : null}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {profile.email} · {profile.role === 'autor' ? 'Autor / Criador' : 'Leitor'}
            </p>
            {(originLocation || currentLocation) && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-[#575368] dark:text-slate-300 pt-0.5">
                {originLocation && (
                  <span className="inline-flex items-center gap-1">
                    <Compass className="w-3.5 h-3.5 text-[#0EA5A4]" />
                    De: {originLocation}
                  </span>
                )}
                {currentLocation && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-[#B11C43]" />
                    Em: {currentLocation}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={uploadingPhoto}
            onClick={() => photoInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-2xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2 cursor-pointer"
          >
            <Camera className="w-4 h-4 text-[#B11C43]" />
            <span>{uploadingPhoto ? 'Enviando foto...' : 'Foto do dispositivo'}</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="min-h-[42px] px-4 py-2 rounded-2xl bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-[#B11C43] flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sair da conta</span>
          </button>
        </div>
      </div>

      {/* Free Publishing & Status Card */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-teal-50 dark:bg-teal-950/30 text-[#0EA5A4] flex items-center justify-center shrink-0">
            {isRootAdmin || isAdmin ? <ShieldCheck className="w-5 h-5" /> : <Sparkles className="w-5 h-5" />}
          </div>
          <div className="space-y-1">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              {isRootAdmin
                ? 'Administrador Principal — Controle Total'
                : isAdmin
                  ? 'Publicador Autorizado (Grátis) — Publicação Livre'
                  : 'Leitura e Publicação 100% Gratuitas — Sem Taxas'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
              {isRootAdmin
                ? 'Você possui controle total da plataforma para editar ou apagar obras, moderar publicações, gerenciar gêneros e liberar publicação gratuita para outros usuários.'
                : isAdmin
                  ? 'Sua conta foi autorizada pelo administrador principal para publicar suas obras de graça sem limites. A moderação, edição e exclusão de obras de terceiros são exclusivas do administrador principal.'
                  : 'No KomaFolio você lê e publica Livros, Mangás, Manhwas, Webtoons, HQs e NovelChat totalmente de graça carregando capa e arquivos direto do seu dispositivo, sem pagar nenhuma taxa.'}
            </p>
          </div>
        </div>
        <div className="text-xs font-mono-nums text-[#575368] dark:text-slate-400 shrink-0">
          Armazenamento na nuvem: {entitlement?.storageLimitBytes ? '10 GB livres' : 'Ilimitado'}
        </div>
      </section>

      {/* Stripe Monthly Invoice Card (US$ 2,00/mês) */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#FFF0F3] dark:bg-rose-950/30 text-[#B11C43] dark:text-[#FF5C82] flex items-center justify-center shrink-0">
              <Receipt className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Fatura Mensal Stripe — {billingConfig?.priceLabel || 'US$ 2,00/mês'}
                </h2>
                <span className="px-2.5 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4] text-[11px] font-bold">
                  Cobrança mensal em USD
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                Publicar suas obras no KomaFolio continua 100% gratuito. Caso deseje ativar a fatura mensal recorrente de <strong>US$ 2,00/mês</strong> pelo Stripe com recibos automáticos, use o link de pagamento abaixo.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {personalizedStripeLink ? (
              <a
                href={personalizedStripeLink}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] px-4 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-bold flex items-center gap-2 transition-colors"
              >
                <CreditCard className="w-4 h-4" />
                <span>Pagar Fatura (US$ 2,00/mês)</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : (
              <button
                type="button"
                disabled={stripeBusy}
                onClick={() => startCheckout('leitor_plus')}
                className="min-h-[42px] px-4 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <CreditCard className="w-4 h-4" />
                <span>{stripeBusy ? 'Gerando fatura...' : 'Gerar Fatura (US$ 2,00/mês)'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={stripeBusy}
              onClick={openCustomerPortal}
              className="min-h-[42px] px-4 rounded-2xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Receipt className="w-4 h-4 text-[#0EA5A4]" />
              <span>Gerenciar Fatura / Recibos</span>
            </button>
          </div>
        </div>

        {(stripeStatusMsg || stripeError || stripeActionUrl) && (
          <div
            className={`rounded-2xl px-4 py-3 text-xs space-y-2 ${
              stripeError
                ? 'bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200'
                : 'bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200'
            }`}
          >
            {stripeError && <p>{stripeError}</p>}
            {stripeStatusMsg && <p>{stripeStatusMsg}</p>}
            {stripeActionUrl && (
              <a
                href={stripeActionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#B11C43] text-white font-bold"
              >
                <span>Abrir Fatura Segura no Stripe</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {/* Invoices History */}
        <div className="pt-2 border-t border-[#EAE4F7] dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Histórico de Faturas Mensais (Stripe)
            </span>
            {loadingBilling && <span className="text-slate-400">Consultando...</span>}
          </div>

          {stripeInvoices.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {personalizedStripeLink
                ? 'Nenhuma fatura emitida para este e-mail ainda. Clique em "Pagar Fatura (US$ 2,00/mês)" para gerar sua primeira fatura mensal no Stripe.'
                : 'Nenhuma fatura mensal emitida ainda para esta conta.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {stripeInvoices.map((inv) => {
                const amountUsd = ((inv.amountPaidCents || inv.amountDueCents) / 100).toFixed(2);
                const statusPt =
                  inv.status === 'paid'
                    ? 'Paga'
                    : inv.status === 'open'
                      ? 'Em aberto'
                      : inv.status === 'draft'
                        ? 'Rascunho'
                        : inv.status === 'void'
                          ? 'Cancelada'
                          : inv.status;
                return (
                  <div
                    key={inv.id}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <p className="font-semibold text-slate-800 dark:text-slate-200">
                        Fatura {inv.number || inv.id.slice(0, 12)} · US$ {amountUsd} ({inv.currency.toUpperCase()})
                      </p>
                      <p className="text-slate-500">
                        Emitida em {new Date(inv.createdAt).toLocaleDateString('pt-BR')} · Status:{' '}
                        <strong>{statusPt}</strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {inv.hostedInvoiceUrl && (
                        <a
                          href={inv.hostedInvoiceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1"
                        >
                          <span>Ver Fatura</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {inv.invoicePdf && (
                        <a
                          href={inv.invoicePdf}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 rounded-xl bg-teal-50 dark:bg-teal-950/40 font-semibold text-[#0EA5A4]"
                        >
                          PDF
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Profile Editor (Name, Bio, Origin, Location, Role, Theme) */}
        <form
          onSubmit={handleSaveProfile}
          className="lg:col-span-6 bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4"
        >
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Editar Perfil, Biografia e Localização
          </h2>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Nome de exibição
            </span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={80}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Biografia ({bio.length}/400)
            </span>
            <textarea
              rows={3}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              maxLength={400}
              placeholder="Conte o que você curte ler ou escrever (ex: viciado em shonen, webtoons de romance e NovelChat)..."
              className="w-full p-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm resize-y"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5 text-[#0EA5A4]" />
                <span>De onde você é</span>
              </span>
              <input
                type="text"
                value={originLocation}
                onChange={(e) => setOriginLocation(e.target.value)}
                maxLength={100}
                placeholder="Ex: Recife - PE, Brasil"
                className="w-full min-h-[42px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#B11C43]" />
                <span>Onde você está agora</span>
              </span>
              <input
                type="text"
                value={currentLocation}
                onChange={(e) => setCurrentLocation(e.target.value)}
                maxLength={100}
                placeholder="Ex: São Paulo - SP"
                className="w-full min-h-[42px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Modo de participação
            </span>
            <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[#F3EFFB] dark:bg-[#0B0F17]">
              <button
                type="button"
                onClick={() => handleRoleSwitch('leitor')}
                className={`min-h-[40px] rounded-xl text-xs font-semibold cursor-pointer ${
                  profile.role === 'leitor'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                Leitor
              </button>
              <button
                type="button"
                onClick={() => handleRoleSwitch('autor')}
                className={`min-h-[40px] rounded-xl text-xs font-semibold cursor-pointer ${
                  profile.role === 'autor'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                Autor / Publicador
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={onToggleDarkMode}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{darkMode ? 'Tema Claro' : 'Tema Escuro'}</span>
            </button>

            <button
              type="button"
              onClick={handleNotificationsToggle}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Bell className="w-4 h-4 text-[#0EA5A4]" />
              <span>Notificações: {profile.notificationsEnabled ? 'Ativas' : 'Pausadas'}</span>
            </button>
          </div>

          {saveError && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200">
              {saveError}
            </div>
          )}

          {saveMessage && (
            <div className="rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 px-3.5 py-2.5 text-xs text-teal-800 dark:text-teal-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{saveMessage}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full min-h-[46px] rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold cursor-pointer transition-colors"
          >
            {saving ? 'Salvando perfil...' : 'Salvar Alterações do Perfil'}
          </button>
        </form>

        {/* Offline Storage Manager */}
        <section className="lg:col-span-6 bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <HardDrive className="w-5 h-5 text-[#0EA5A4]" />
              <span>Armazenamento Offline</span>
            </h2>
            <span className="font-mono-nums text-xs font-semibold text-slate-500">
              {totalOfflineMb} MB em uso
            </span>
          </div>

          {offlineItems.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
              Nenhuma edição salva offline. Use o botão “Baixar offline” dentro do leitor para ler sem internet.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {offlineItems.map((item) => (
                <div key={item.key} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{item.title}</p>
                    <p className="text-xs text-slate-500 truncate">
                      {item.unitLabel} · {(item.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveOffline(item.key)}
                    aria-label={`Remover ${item.title} do armazenamento offline`}
                    className="min-h-[36px] min-w-[36px] rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-slate-500 hover:text-[#B11C43] flex items-center justify-center cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Reading History */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
        <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
          Histórico de Leitura
        </h2>
        {historyItems.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Você ainda não iniciou nenhuma leitura. Escolha uma obra na Biblioteca para começar!
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {historyItems.map((item) => {
              const book = catalog.find((b) => b.bookId === item.bookId);
              return (
                <div
                  key={item.bookId}
                  className="py-3 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{item.title}</p>
                    <p className="text-xs text-slate-500 font-mono-nums">
                      {item.unitLabel || 'Leitura'} · Página {item.currentPage}/{item.totalPages} ({item.percent}%)
                    </p>
                  </div>
                  {book && (
                    <button
                      type="button"
                      onClick={() => onOpenBook(book)}
                      className="min-h-[36px] px-4 rounded-xl bg-[#B11C43] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Continuar de onde parou
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
