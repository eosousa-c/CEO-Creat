import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  Crown,
  Edit3,
  ExternalLink,
  Plus,
  Power,
  PowerOff,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldMinus,
  ShieldPlus,
  Tag,
  Trash2,
  UserX,
} from 'lucide-react';
import { updateAdminSiteStatus } from '../services/apiV1Client';
import {
  fetchBillingConfig,
  updateAdminStripeLink,
  type BillingConfig,
} from '../services/subscriptionApi';
import {
  ADMIN_EMAIL,
  adminAddGenre,
  adminDeleteBook,
  adminModerateBook,
  adminResolveReport,
  adminToggleUserSuspension,
  adminUpdateBook,
  fetchAdminDashboardData,
  fetchServerSchedules,
  grantAdminRole,
  retryServerSchedule,
  revokeAdminRole,
} from '../services/pocketStoryService';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  DEFAULT_GENRES,
  WORK_TYPE_LABELS,
  type AdminGrant,
  type AdminLog,
  type Book,
  type BookStatus,
  type GenreItem,
  type ModerationReport,
  type ScheduleFrequency,
  type ServerScheduleJob,
  type SiteStatusInfo,
  type UserProfile,
  type WorkType,
} from '../types';

interface AdminViewProps {
  authUser: User;
  isRootAdmin: boolean;
  availableGenres?: string[];
  catalog: Book[];
  siteStatus?: SiteStatusInfo;
  onSiteStatusChange?: (next: SiteStatusInfo) => void;
  onCatalogUpdated: (bookId: string, updates: Partial<Book>) => void;
  onCatalogRemoved: (bookId: string) => void;
  onGenreAdded: (name: string) => void;
}

export function AdminView({
  authUser,
  isRootAdmin,
  availableGenres = [...DEFAULT_GENRES],
  catalog,
  siteStatus,
  onSiteStatusChange,
  onCatalogUpdated,
  onCatalogRemoved,
  onGenreAdded,
}: AdminViewProps) {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [adminGrants, setAdminGrants] = useState<AdminGrant[]>([]);
  const [reports, setReports] = useState<ModerationReport[]>([]);
  const [logs, setLogs] = useState<AdminLog[]>([]);
  const [genres, setGenres] = useState<GenreItem[]>([]);
  const [serverJobs, setServerJobs] = useState<ServerScheduleJob[]>([]);
  const [newGenreName, setNewGenreName] = useState('');
  const [reasonMap, setReasonMap] = useState<Record<string, string>>({});
  const [adminActionMsg, setAdminActionMsg] = useState<string | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Inline Edit & Delete Confirmation state for any book
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthorName, setEditAuthorName] = useState('');
  const [editTranslatorName, setEditTranslatorName] = useState('');
  const [editSynopsis, setEditSynopsis] = useState('');
  const [editWorkType, setEditWorkType] = useState<WorkType>('manga');
  const [editBookStatus, setEditBookStatus] = useState<BookStatus>('em_andamento');
  const [editScheduleFreq, setEditScheduleFreq] = useState<ScheduleFrequency>('semanal');
  const [editGenres, setEditGenres] = useState<string[]>(['Ação']);
  const [editGenreSearch, setEditGenreSearch] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [siteMsgDraft, setSiteMsgDraft] = useState(
    siteStatus?.closedMessage ||
      'O KomaFolio está temporariamente fechado para manutenção pelo administrador. Voltamos em breve!'
  );
  const [togglingSite, setTogglingSite] = useState(false);
  const [billingConfig, setBillingConfig] = useState<BillingConfig | null>(null);
  const [stripeLinkDraft, setStripeLinkDraft] = useState('');
  const [savingStripeLink, setSavingStripeLink] = useState(false);

  const loadAdminData = () => {
    setLoading(true);
    Promise.all([
      fetchAdminDashboardData(),
      fetchServerSchedules().catch(() => [] as ServerScheduleJob[]),
      fetchBillingConfig().catch(() => null),
    ])
      .then(([res, jobs, billing]) => {
        setUsers(res.users);
        setAdminGrants(res.adminGrants);
        setReports(res.reports);
        setLogs(res.logs);
        setGenres(res.genres);
        setServerJobs(jobs);
        if (billing) {
          setBillingConfig(billing);
          setStripeLinkDraft(billing.paymentLinkUrl || '');
        }
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!isRootAdmin) return;
    loadAdminData();
  }, [isRootAdmin]);

  const delegatedAdminUids = useMemo(
    () => new Set(adminGrants.map((g) => g.uid)),
    [adminGrants]
  );

  const pendingBooks = useMemo(
    () => catalog.filter((b) => b.moderationStatus === 'pendente'),
    [catalog]
  );

  const totalReads = useMemo(
    () => catalog.reduce((acc, b) => acc + (b.readsCount || 0), 0),
    [catalog]
  );

  const authorsCount = useMemo(
    () => users.filter((u) => u.role === 'autor').length,
    [users]
  );

  const topReadChartData = useMemo(
    () =>
      [...catalog]
        .sort((a, b) => (b.readsCount || 0) - (a.readsCount || 0))
        .slice(0, 6)
        .map((b) => ({
          name: b.title.length > 16 ? `${b.title.slice(0, 15)}…` : b.title,
          leituras: b.readsCount || 0,
        })),
    [catalog]
  );

  const mergedGenresList = useMemo(() => {
    const names = new Set(availableGenres);
    genres.forEach((g) => names.add(g.name));
    return Array.from(names);
  }, [availableGenres, genres]);

  const filteredEditGenres = useMemo(() => {
    const q = editGenreSearch.trim().toLowerCase();
    if (!q) return mergedGenresList;
    return mergedGenresList.filter((g) => g.toLowerCase().includes(q));
  }, [mergedGenresList, editGenreSearch]);

  if (!isRootAdmin) {
    return (
      <div className="max-w-md mx-auto my-8 bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-2 text-center">
        <p className="font-display text-lg font-bold text-[#B11C43]">Acesso restrito</p>
        <p className="text-xs text-[#6B667A] dark:text-slate-400">
          O painel administrativo é exclusivo do administrador principal ({ADMIN_EMAIL}). Outros administradores autorizados têm permissão apenas para publicar gratuitamente.
        </p>
      </div>
    );
  }

  const handleToggleAdminDelegate = async (targetUser: UserProfile) => {
    if (!isRootAdmin) return;
    setBusyUid(targetUser.uid);
    setAdminActionMsg(null);
    try {
      const alreadyAdmin = delegatedAdminUids.has(targetUser.uid);
      if (alreadyAdmin) {
        await revokeAdminRole(authUser, targetUser.uid, targetUser.email);
        setAdminGrants((prev) => prev.filter((g) => g.uid !== targetUser.uid));
        setAdminActionMsg(`Permissão gratuita de ${targetUser.displayName} revogada.`);
      } else {
        const grant = await grantAdminRole(authUser, targetUser);
        setAdminGrants((prev) => [...prev, grant]);
        setAdminActionMsg(
          `${targetUser.displayName} agora tem permissão gratuita para publicar de borla!`
        );
      }
    } catch (err) {
      setAdminActionMsg(
        err instanceof Error ? err.message : 'Erro ao atualizar permissão do usuário.'
      );
    } finally {
      setBusyUid(null);
    }
  };

  const handleStartEditBook = (book: Book) => {
    setEditingBookId(book.bookId);
    setEditTitle(book.title);
    setEditAuthorName(book.authorName);
    setEditTranslatorName(book.translatorName || '');
    setEditSynopsis(book.synopsis);
    setEditWorkType(book.workType || 'manga');
    setEditBookStatus(book.bookStatus);
    setEditScheduleFreq(book.scheduleFrequency);
    setEditGenres(book.genres?.length ? book.genres : ['Ação']);
    setEditGenreSearch('');
    setEditErr(null);
  };

  const handleSaveBookEdit = async (book: Book) => {
    setEditErr(null);
    if (!editTitle.trim()) {
      setEditErr('Informe o título da obra.');
      return;
    }
    if (editAuthorName.trim().length < 2) {
      setEditErr('Informe o nome do autor.');
      return;
    }
    if (editSynopsis.trim().length < 10) {
      setEditErr('A sinopse precisa ter pelo menos 10 caracteres.');
      return;
    }
    if (editGenres.length === 0) {
      setEditErr('Selecione pelo menos 1 gênero.');
      return;
    }

    setSavingEdit(true);
    try {
      const updates: Partial<Book> = {
        title: editTitle.trim(),
        authorName: editAuthorName.trim(),
        translatorName: editTranslatorName.trim(),
        synopsis: editSynopsis.trim(),
        workType: editWorkType,
        bookStatus: editBookStatus,
        scheduleFrequency: editScheduleFreq,
        genres: editGenres,
      };
      await adminUpdateBook(authUser, book, updates);
      onCatalogUpdated(book.bookId, updates);
      setEditingBookId(null);
      setAdminActionMsg(`Obra "${updates.title}" atualizada com sucesso.`);
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : 'Erro ao editar obra.');
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-serif-editorial text-2xl sm:text-3xl font-bold text-[#1E2028] dark:text-white">
              Painel do Administrador — KomaFolio
            </h1>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#FFF0F3] dark:bg-rose-950/40 text-[#B11C43] dark:text-[#FF5C82] text-xs font-bold">
              <Crown className="w-3.5 h-3.5" />
              Admin Principal ({ADMIN_EMAIL})
            </span>
          </div>
          <p className="text-sm text-[#6B667A] dark:text-slate-400 mt-1">
            Controle exclusivo para editar ou apagar qualquer obra, moderar envios, gerenciar gêneros e liberar contas para publicar de graça.
          </p>
        </div>

        <button
          type="button"
          onClick={loadAdminData}
          className="min-h-[40px] px-4 rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-xs font-semibold flex items-center gap-2 self-start sm:self-auto cursor-pointer"
        >
          <RefreshCw className="w-4 h-4 text-[#0EA5A4]" />
          <span>Atualizar painel</span>
        </button>
      </div>

      {/* Site Close / Reopen Control */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-bold text-[#1E2028] dark:text-white">
                Controle de Abertura do Site
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${
                  siteStatus?.isClosed
                    ? 'bg-rose-50 dark:bg-rose-950/40 text-[#B11C43] dark:text-[#FF5C82]'
                    : 'bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4]'
                }`}
              >
                {siteStatus?.isClosed ? 'Site Fechado' : 'Site Aberto'}
              </span>
            </div>
            <p className="text-xs text-[#575368] dark:text-slate-400">
              Você pode fechar o KomaFolio a qualquer momento para os leitores. Somente você ({ADMIN_EMAIL}) continua com acesso para reabrir quando quiser.
            </p>
          </div>

          <button
            type="button"
            disabled={togglingSite}
            onClick={async () => {
              setTogglingSite(true);
              setAdminActionMsg(null);
              try {
                const updated = await updateAdminSiteStatus({
                  isClosed: !siteStatus?.isClosed,
                  closedMessage: siteMsgDraft.trim(),
                });
                onSiteStatusChange?.(updated);
                setAdminActionMsg(
                  updated.isClosed
                    ? 'Site fechado com sucesso para todos os visitantes.'
                    : 'Site reaberto! Todos os leitores já podem acessar normalmente.'
                );
              } catch (err) {
                setAdminActionMsg(
                  err instanceof Error ? err.message : 'Erro ao alterar estado do site.'
                );
              } finally {
                setTogglingSite(false);
              }
            }}
            className={`min-h-[42px] px-4 rounded-2xl text-xs font-bold text-white flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-50 ${
              siteStatus?.isClosed
                ? 'bg-[#0EA5A4] hover:bg-[#0D9488]'
                : 'bg-[#B11C43] hover:bg-[#941536]'
            }`}
          >
            {siteStatus?.isClosed ? (
              <>
                <Power className="w-4 h-4" />
                <span>{togglingSite ? 'Reabrindo...' : 'Reabrir Site Agora'}</span>
              </>
            ) : (
              <>
                <PowerOff className="w-4 h-4" />
                <span>{togglingSite ? 'Fechando...' : 'Fechar Site Agora'}</span>
              </>
            )}
          </button>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-semibold text-[#575368] dark:text-slate-300">
            Aviso exibido quando o site estiver fechado
          </span>
          <input
            type="text"
            maxLength={400}
            value={siteMsgDraft}
            onChange={(e) => setSiteMsgDraft(e.target.value)}
            className="w-full min-h-[42px] px-3.5 rounded-xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-xs"
          />
        </label>
      </section>

      {/* Stripe Payment Link Config — Fatura Mensal US$ 2,00/mês */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-bold text-[#1E2028] dark:text-white flex items-center gap-2">
                <Receipt className="w-4 h-4 text-[#0EA5A4]" />
                <span>Link de Pagamento Stripe — Fatura Mensal</span>
              </h2>
              <span className="px-2.5 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4] text-[11px] font-bold">
                {billingConfig?.priceLabel || 'US$ 2,00/mês'}
              </span>
            </div>
            <p className="text-xs text-[#575368] dark:text-slate-400">
              Cole aqui seu Payment Link do Stripe (ex: <code className="font-mono">https://buy.stripe.com/...</code>) configurado como assinatura mensal de US$ 2,00 para emissão automática da fatura mensal dos usuários.
            </p>
          </div>

          {billingConfig?.paymentLinkUrl && (
            <a
              href={billingConfig.paymentLinkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[38px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold text-[#1E2028] dark:text-slate-200 flex items-center gap-1.5 shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5 text-[#0EA5A4]" />
              <span>Testar Link Stripe</span>
            </a>
          )}
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSavingStripeLink(true);
            setAdminActionMsg(null);
            try {
              const updated = await updateAdminStripeLink(stripeLinkDraft.trim());
              setBillingConfig(updated);
              setStripeLinkDraft(updated.paymentLinkUrl);
              setAdminActionMsg(
                updated.paymentLinkUrl
                  ? 'Link da fatura mensal Stripe (US$ 2,00/mês) salvo e ativado no perfil dos usuários!'
                  : 'Link de pagamento Stripe removido.'
              );
            } catch (err) {
              setAdminActionMsg(
                err instanceof Error
                  ? err.message
                  : 'Não foi possível salvar o link de pagamento Stripe.'
              );
            } finally {
              setSavingStripeLink(false);
            }
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <CreditCard className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="url"
              value={stripeLinkDraft}
              onChange={(e) => setStripeLinkDraft(e.target.value)}
              placeholder="https://buy.stripe.com/..."
              className="w-full min-h-[42px] pl-10 pr-3.5 rounded-xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-xs"
            />
          </div>
          <button
            type="submit"
            disabled={savingStripeLink}
            className="min-h-[42px] px-4 rounded-xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50"
          >
            {savingStripeLink ? 'Salvando...' : 'Salvar Link US$ 2/mês'}
          </button>
          {billingConfig?.paymentLinkUrl && (
            <button
              type="button"
              disabled={savingStripeLink}
              onClick={async () => {
                setSavingStripeLink(true);
                setAdminActionMsg(null);
                try {
                  const updated = await updateAdminStripeLink('');
                  setBillingConfig(updated);
                  setStripeLinkDraft('');
                  setAdminActionMsg('Link de pagamento Stripe removido.');
                } catch (err) {
                  setAdminActionMsg(
                    err instanceof Error ? err.message : 'Erro ao limpar link Stripe.'
                  );
                } finally {
                  setSavingStripeLink(false);
                }
              }}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              Limpar
            </button>
          )}
        </form>
      </section>

      {/* Statistics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#141A24] rounded-2xl p-5 border border-[#EAE4F7] dark:border-slate-800">
          <p className="text-xs text-[#6B667A]">Usuários registrados</p>
          <p className="font-mono-nums text-2xl font-bold mt-1">{users.length}</p>
        </div>
        <div className="bg-white dark:bg-[#141A24] rounded-2xl p-5 border border-[#EAE4F7] dark:border-slate-800">
          <p className="text-xs text-[#6B667A]">Leituras totais</p>
          <p className="font-mono-nums text-2xl font-bold text-[#0EA5A4] mt-1">{totalReads}</p>
        </div>
        <div className="bg-white dark:bg-[#141A24] rounded-2xl p-5 border border-[#EAE4F7] dark:border-slate-800">
          <p className="text-xs text-[#6B667A]">Autores / Criadores</p>
          <p className="font-mono-nums text-2xl font-bold text-[#B11C43] dark:text-[#FF5C82] mt-1">
            {authorsCount}
          </p>
        </div>
        <div className="bg-white dark:bg-[#141A24] rounded-2xl p-5 border border-[#EAE4F7] dark:border-slate-800">
          <p className="text-xs text-[#6B667A]">Denúncias abertas</p>
          <p className="font-mono-nums text-2xl font-bold mt-1">
            {reports.filter((r) => r.status === 'aberta').length}
          </p>
        </div>
      </div>

      {topReadChartData.length > 0 && (
        <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-base font-bold text-[#1E2028] dark:text-white">
              Obras mais lidas no catálogo
            </h2>
            <span className="font-mono-nums text-xs text-[#6B667A]">
              {catalog.length} obras catalogadas
            </span>
          </div>
          <div className="w-full h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topReadChartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(132,126,150,0.2)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#6B667A' }} />
                <YAxis tick={{ fontSize: 11, fill: '#6B667A' }} />
                <Tooltip
                  contentStyle={{
                    borderRadius: 12,
                    borderColor: '#EAE4F7',
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="leituras" name="Leituras" fill="#B11C43" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {loading && (
        <p className="text-xs text-[#847E96]">Carregando dados administrativos...</p>
      )}

      {/* Pending Moderation Queue */}
      {pendingBooks.length > 0 && (
        <section className="bg-amber-50/70 dark:bg-amber-950/20 rounded-3xl border border-amber-200 dark:border-amber-900 overflow-hidden">
          <div className="px-6 py-4 border-b border-amber-200/70 dark:border-amber-900 flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span>Fila de Moderação Pendente ({pendingBooks.length})</span>
            </h2>
          </div>
          <div className="divide-y divide-amber-200/60 dark:divide-amber-900/60">
            {pendingBooks.map((book) => (
              <div
                key={book.bookId}
                className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <p className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                    {book.title}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Autor: {book.authorName} · {book.genres.join(', ')}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <input
                    type="text"
                    value={reasonMap[book.bookId] || ''}
                    onChange={(e) =>
                      setReasonMap((prev) => ({ ...prev, [book.bookId]: e.target.value }))
                    }
                    placeholder="Motivo se recusar..."
                    className="min-h-[36px] px-3 rounded-xl bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await adminModerateBook(authUser, book, 'aprovado');
                      onCatalogUpdated(book.bookId, {
                        moderationStatus: 'aprovado',
                        suspensionReason: '',
                      });
                    }}
                    className="min-h-[36px] px-3.5 rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold cursor-pointer"
                  >
                    Aprovar
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const reason =
                        reasonMap[book.bookId]?.trim() ||
                        'Não aprovado pela moderação.';
                      await adminModerateBook(authUser, book, 'suspenso', reason);
                      onCatalogUpdated(book.bookId, {
                        moderationStatus: 'suspenso',
                        suspensionReason: reason,
                      });
                    }}
                    className="min-h-[36px] px-3.5 rounded-xl bg-[#B11C43] text-white text-xs font-semibold cursor-pointer"
                  >
                    Suspender
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Books Edit, Delete & Moderation */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl border border-[#EAE4F7] dark:border-slate-800 overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EAE4F7] dark:border-slate-800 flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold">
            Editar, Apagar e Moderar Obras ({catalog.length})
          </h2>
        </div>
        <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800">
          {catalog.map((book) => {
            const isEditing = editingBookId === book.bookId;
            const isConfirmingDelete = confirmDeleteId === book.bookId;
            return (
              <div key={book.bookId} className="p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      {book.moderationStatus === 'aprovado' ? (
                        <ShieldCheck className="w-4 h-4 text-[#0EA5A4] shrink-0" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-[#B11C43] shrink-0" />
                      )}
                      <p className="font-display text-sm font-bold truncate">{book.title}</p>
                    </div>
                    <p className="text-xs text-slate-500">
                      {book.workType ? `${WORK_TYPE_LABELS[book.workType]} · ` : ''}
                      {book.authorName} · {book.genres.join(', ')} · Moderação:{' '}
                      {book.moderationStatus}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {book.moderationStatus === 'aprovado' && (
                      <input
                        type="text"
                        value={reasonMap[book.bookId] || ''}
                        onChange={(e) =>
                          setReasonMap((prev) => ({ ...prev, [book.bookId]: e.target.value }))
                        }
                        placeholder="Motivo da suspensão..."
                        className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs"
                      />
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        isEditing ? setEditingBookId(null) : handleStartEditBook(book)
                      }
                      className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[#0EA5A4]" />
                      <span>{isEditing ? 'Cancelar' : 'Editar'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        const next =
                          book.moderationStatus === 'aprovado' ? 'suspenso' : 'aprovado';
                        const reason = reasonMap[book.bookId]?.trim();
                        await adminModerateBook(authUser, book, next, reason);
                        onCatalogUpdated(book.bookId, {
                          moderationStatus: next,
                          suspensionReason: reason,
                        });
                      }}
                      className={`min-h-[36px] px-3.5 rounded-xl text-xs font-semibold text-white cursor-pointer ${
                        book.moderationStatus === 'aprovado' ? 'bg-[#B11C43]' : 'bg-[#0EA5A4]'
                      }`}
                    >
                      {book.moderationStatus === 'aprovado' ? 'Suspender' : 'Aprovar'}
                    </button>

                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await adminDeleteBook(authUser, book);
                            setConfirmDeleteId(null);
                            onCatalogRemoved(book.bookId);
                          }}
                          className="min-h-[36px] px-3 rounded-xl bg-[#B11C43] text-white text-xs font-semibold cursor-pointer"
                        >
                          Confirmar
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[36px] px-2.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold cursor-pointer"
                        >
                          Não
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(book.bookId)}
                        aria-label={`Apagar ${book.title}`}
                        className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-slate-500 hover:text-[#B11C43] flex items-center gap-1 text-xs font-semibold cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Apagar</span>
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div className="p-4 rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#0EA5A4]/40 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <input
                        type="text"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        placeholder="Título"
                        className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                      />
                      <select
                        value={editWorkType}
                        onChange={(e) => setEditWorkType(e.target.value as WorkType)}
                        className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                      >
                        {(Object.keys(WORK_TYPE_LABELS) as WorkType[]).map((key) => (
                          <option key={key} value={key}>
                            {WORK_TYPE_LABELS[key]}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={editAuthorName}
                        onChange={(e) => setEditAuthorName(e.target.value)}
                        placeholder="Autor"
                        className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                      />
                      <input
                        type="text"
                        value={editTranslatorName}
                        onChange={(e) => setEditTranslatorName(e.target.value)}
                        placeholder="Tradutor (opcional)"
                        className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                      />
                    </div>

                    <textarea
                      rows={2}
                      value={editSynopsis}
                      onChange={(e) => setEditSynopsis(e.target.value)}
                      placeholder="Sinopse"
                      className="w-full p-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                    />

                    <div className="p-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5">
                          <Tag className="w-3.5 h-3.5 text-[#B11C43]" />
                          <span>Gêneros ({editGenres.length}/15)</span>
                        </span>
                        <input
                          type="text"
                          value={editGenreSearch}
                          onChange={(e) => setEditGenreSearch(e.target.value)}
                          placeholder="Filtrar gênero..."
                          className="w-40 min-h-[30px] px-2.5 rounded-lg bg-[#FAF8FF] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-[11px]"
                        />
                      </div>
                      <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1.5">
                        {filteredEditGenres.map((g) => {
                          const active = editGenres.includes(g);
                          return (
                            <button
                              key={g}
                              type="button"
                              onClick={() =>
                                setEditGenres((prev) =>
                                  prev.includes(g)
                                    ? prev.length > 1
                                      ? prev.filter((item) => item !== g)
                                      : prev
                                    : prev.length < 15
                                      ? [...prev, g]
                                      : prev
                                )
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                                active
                                  ? 'bg-[#B11C43] text-white'
                                  : 'bg-[#F3EFFB] dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {g}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {editErr && (
                      <p className="text-xs text-[#B11C43] dark:text-[#FF5C82]">{editErr}</p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <select
                          value={editBookStatus}
                          onChange={(e) => setEditBookStatus(e.target.value as BookStatus)}
                          className="min-h-[36px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                        >
                          <option value="em_andamento">Em andamento</option>
                          <option value="completa">Completa</option>
                        </select>
                        <select
                          value={editScheduleFreq}
                          onChange={(e) =>
                            setEditScheduleFreq(e.target.value as ScheduleFrequency)
                          }
                          className="min-h-[36px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                        >
                          <option value="manual">Manual</option>
                          <option value="diaria">Diária</option>
                          <option value="dia_sim_dia_nao">Dia sim, dia não</option>
                          <option value="semanal">Semanal</option>
                          <option value="quinzenal">Quinzenal</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => handleSaveBookEdit(book)}
                        className="min-h-[36px] px-4 rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold cursor-pointer"
                      >
                        {savingEdit ? 'Salvando...' : 'Salvar alterações'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Users Management + Delegated Free Publishers */}
        <section className="lg:col-span-6 bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold">
              Gestão de Usuários e Publicadores Autorizados
            </h2>
            <span className="text-[11px] text-slate-500">
              {adminGrants.length} autorizado(s)
            </span>
          </div>

          <p className="text-xs text-[#575368] dark:text-slate-400 leading-relaxed">
            Os usuários que você adicionar aqui recebem permissão apenas para publicar gratuitamente (&quot;de borla&quot;), sem acesso para editar, apagar ou moderar obras de outras pessoas.
          </p>

          {adminActionMsg && (
            <div className="rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 px-3.5 py-2.5 text-xs text-teal-800 dark:text-teal-200">
              {adminActionMsg}
            </div>
          )}

          <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800">
            {users.map((u) => {
              const isUserRoot = u.email?.toLowerCase() === ADMIN_EMAIL;
              const isUserDelegatedAdmin = delegatedAdminUids.has(u.uid);

              return (
                <div key={u.uid} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold truncate">{u.displayName}</p>
                      {isUserRoot ? (
                        <span className="px-2 py-0.5 rounded-md bg-[#FFF0F3] dark:bg-rose-950/40 text-[#B11C43] dark:text-[#FF5C82] text-[10px] font-bold">
                          Admin Principal
                        </span>
                      ) : isUserDelegatedAdmin ? (
                        <span className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4] text-[10px] font-bold">
                          Publicador Grátis
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-slate-500 truncate">
                      {u.email} · {u.role === 'autor' ? 'Autor' : 'Leitor'}
                      {u.currentLocation ? ` · ${u.currentLocation}` : ''}
                    </p>
                  </div>

                  {!isUserRoot && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyUid === u.uid}
                        onClick={() => handleToggleAdminDelegate(u)}
                        className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                          isUserDelegatedAdmin
                            ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                            : 'bg-teal-50 dark:bg-teal-950/30 text-[#0EA5A4] border border-teal-200 dark:border-teal-800'
                        }`}
                      >
                        {isUserDelegatedAdmin ? (
                          <>
                            <ShieldMinus className="w-3.5 h-3.5" />
                            <span>Revogar Grátis</span>
                          </>
                        ) : (
                          <>
                            <ShieldPlus className="w-3.5 h-3.5" />
                            <span>Liberar Grátis</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const suspended = await adminToggleUserSuspension(authUser, u);
                          setUsers((prev) =>
                            prev.map((item) =>
                              item.uid === u.uid ? { ...item, suspended } : item
                            )
                          );
                        }}
                        className="min-h-[34px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <UserX className="w-3.5 h-3.5 text-[#B11C43]" />
                        <span>{u.suspended ? 'Reativar' : 'Suspender'}</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Reports & Genres */}
        <div className="lg:col-span-6 space-y-6">
          <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
            <h2 className="font-display text-base font-bold">Relatórios de Denúncias</h2>
            {reports.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhuma denúncia registrada.</p>
            ) : (
              <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800">
                {reports.map((rep) => (
                  <div key={rep.reportId} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-bold truncate">{rep.bookTitle}</p>
                      <p className="text-xs text-slate-500">{rep.reason}</p>
                    </div>
                    {rep.status === 'aberta' ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await adminResolveReport(authUser, rep);
                          setReports((prev) =>
                            prev.map((r) =>
                              r.reportId === rep.reportId ? { ...r, status: 'resolvida' } : r
                            )
                          );
                        }}
                        className="min-h-[32px] px-3 rounded-lg bg-[#0EA5A4] text-white text-xs font-semibold shrink-0 cursor-pointer"
                      >
                        Resolver
                      </button>
                    ) : (
                      <span className="text-xs text-[#0EA5A4] flex items-center gap-1 shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Resolvida
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
            <h2 className="font-display text-base font-bold">Gestão de Gêneros</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (newGenreName.trim().length < 2) return;
                const added = await adminAddGenre(authUser, newGenreName.trim());
                setGenres((prev) => [...prev, added]);
                onGenreAdded(added.name);
                setNewGenreName('');
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={newGenreName}
                onChange={(e) => setNewGenreName(e.target.value)}
                placeholder="Novo gênero literário..."
                className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs"
              />
              <button
                type="submit"
                className="min-h-[40px] px-3.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar</span>
              </button>
            </form>
            <p className="text-xs text-slate-500 leading-relaxed">
              Personalizados no banco: {genres.length > 0 ? genres.map((g) => g.name).join(' · ') : 'Todos os gêneros MangaToon ativos.'}
            </p>
          </section>
        </div>
      </div>

      {/* Server Scheduler Queue & Execution Records */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-[#0EA5A4]" />
            <span>Agendamentos do Servidor</span>
          </h2>
          <button
            type="button"
            onClick={loadAdminData}
            className="min-h-[34px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#0EA5A4]" />
            <span>Atualizar</span>
          </button>
        </div>

        {serverJobs.length === 0 ? (
          <p className="text-xs text-slate-500">
            Nenhum agendamento registrado no servidor até o momento.
          </p>
        ) : (
          <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800">
            {serverJobs.slice(0, 15).map((job) => {
              const lastEntry = job.history[job.history.length - 1];
              return (
                <div
                  key={job.scheduleId}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                      {job.bookTitle} · {job.unitTitle}
                    </p>
                    <p className="text-slate-500">
                      Status: <strong>{job.status}</strong> · Tentativas: {job.attempts}/
                      {job.maxAttempts}
                      {lastEntry ? ` · ${lastEntry.message}` : ''}
                    </p>
                  </div>
                  {job.status === 'falhou' && (
                    <button
                      type="button"
                      onClick={async () => {
                        const updated = await retryServerSchedule(job.scheduleId);
                        setServerJobs((prev) =>
                          prev.map((item) =>
                            item.scheduleId === updated.scheduleId ? updated : item
                          )
                        );
                      }}
                      className="min-h-[32px] px-3 rounded-lg bg-[#B11C43] text-white text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      Tentar novamente
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Activity Logs */}
      <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-3">
        <h2 className="font-display text-base font-bold">Logs de Atividade do Administrador</h2>
        {logs.length === 0 ? (
          <p className="text-xs text-slate-500">Nenhuma ação administrativa registrada ainda.</p>
        ) : (
          <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800">
            {logs.slice(0, 12).map((log) => (
              <div key={log.logId} className="py-2.5 flex items-center justify-between text-xs gap-4">
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {log.action}: <strong>{log.target}</strong>
                </span>
                <span className="text-slate-400 shrink-0">{log.adminEmail}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
