import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  BookOpen,
  CheckCircle2,
  Clock,
  Edit3,
  Flag,
  Heart,
  Layers,
  MessageCircle,
  Play,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { auth } from '../firebase';
import {
  adminDeleteBook,
  adminUpdateBook,
  fetchBookUnits,
  getBookUnitProgressMap,
  saveReadProgress,
  submitReport,
  subscribeBookComments,
} from '../services/pocketStoryService';
import {
  DEFAULT_GENRES,
  WORK_TYPE_LABELS,
  type Book,
  type BookChapter,
  type BookComment,
  type BookStatus,
  type BookVolume,
  type ReadProgress,
  type ScheduleFrequency,
  type UserProfile,
  type WorkType,
} from '../types';
import { BookCommentsPanel } from './BookCommentsPanel';
import { BookCover } from './CoverArtwork';

interface BookDetailModalProps {
  userId: string;
  profile: UserProfile;
  isRootAdmin: boolean;
  availableGenres?: string[];
  book: Book;
  progress?: ReadProgress;
  isFollowing: boolean;
  focusComments?: boolean;
  onToggleFollow: (bookId: string) => Promise<void>;
  onBookUpdated?: (bookId: string, updates: Partial<Book>) => void;
  onBookDeleted?: (bookId: string) => void;
  onOpenReader: (
    book: Book,
    unit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume },
    allVolumes: BookVolume[],
    allChapters: BookChapter[]
  ) => void;
  onClose: () => void;
}

export function BookDetailModal({
  userId,
  profile,
  isRootAdmin,
  availableGenres = [...DEFAULT_GENRES],
  book,
  progress,
  isFollowing,
  focusComments,
  onToggleFollow,
  onBookUpdated,
  onBookDeleted,
  onOpenReader,
  onClose,
}: BookDetailModalProps) {
  const [chapters, setChapters] = useState<BookChapter[]>([]);
  const [volumes, setVolumes] = useState<BookVolume[]>([]);
  const [loading, setLoading] = useState(true);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [reportSent, setReportSent] = useState(false);

  const [isFavorite, setIsFavorite] = useState<boolean>(Boolean(progress?.favorite));
  const [savingFavorite, setSavingFavorite] = useState(false);

  const [comments, setComments] = useState<BookComment[]>([]);
  const commentsSectionRef = useRef<HTMLElement | null>(null);

  // Root Admin Inline Edit & Delete states
  const [editingBook, setEditingBook] = useState(false);
  const [editTitle, setEditTitle] = useState(book.title);
  const [editAuthorName, setEditAuthorName] = useState(book.authorName);
  const [editTranslatorName, setEditTranslatorName] = useState(book.translatorName || '');
  const [editSynopsis, setEditSynopsis] = useState(book.synopsis);
  const [editWorkType, setEditWorkType] = useState<WorkType>(book.workType || 'manga');
  const [editBookStatus, setEditBookStatus] = useState<BookStatus>(book.bookStatus);
  const [editScheduleFreq, setEditScheduleFreq] = useState<ScheduleFrequency>(
    book.scheduleFrequency
  );
  const [editGenres, setEditGenres] = useState<string[]>(
    book.genres?.length ? book.genres : ['Ação']
  );
  const [editGenreSearch, setEditGenreSearch] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingBook, setDeletingBook] = useState(false);

  useEffect(() => {
    setIsFavorite(Boolean(progress?.favorite));
  }, [progress?.favorite, book.bookId]);

  useEffect(() => {
    setEditTitle(book.title);
    setEditAuthorName(book.authorName);
    setEditTranslatorName(book.translatorName || '');
    setEditSynopsis(book.synopsis);
    setEditWorkType(book.workType || 'manga');
    setEditBookStatus(book.bookStatus);
    setEditScheduleFreq(book.scheduleFrequency);
    setEditGenres(book.genres?.length ? book.genres : ['Ação']);
  }, [book]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchBookUnits(book.bookId)
      .then((res) => {
        if (!active) return;
        setChapters(res.chapters);
        setVolumes(res.volumes);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [book.bookId]);

  useEffect(() => {
    const unsub = subscribeBookComments(book.bookId, setComments);
    return () => unsub();
  }, [book.bookId]);

  useEffect(() => {
    if (focusComments && !loading) {
      setTimeout(() => {
        commentsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
  }, [focusComments, loading]);

  const filteredEditGenres = useMemo(() => {
    const term = editGenreSearch.trim().toLowerCase();
    if (!term) return availableGenres;
    return availableGenres.filter((g) => g.toLowerCase().includes(term));
  }, [availableGenres, editGenreSearch]);

  const publishedVolumes = volumes.filter((v) => v.publishStatus === 'publicado');
  const publishedChapters = chapters.filter((c) => c.publishStatus === 'publicado');

  const maxVolumeNum = Math.max(1, ...volumes.map((v) => v.volumeNumber));
  const volumeSlots = Array.from(
    { length: book.bookStatus === 'em_andamento' ? maxVolumeNum + 1 : maxVolumeNum },
    (_, i) => i + 1
  );

  const handleToggleFavorite = async () => {
    if (savingFavorite) return;
    const nextFav = !isFavorite;
    setIsFavorite(nextFav);
    setSavingFavorite(true);
    try {
      await saveReadProgress(userId, book, {
        ...(progress?.chapterId ? { chapterId: progress.chapterId } : {}),
        ...(progress?.volumeId ? { volumeId: progress.volumeId } : {}),
        ...(progress?.unitLabel ? { unitLabel: progress.unitLabel } : {}),
        currentPage: Math.max(1, progress?.currentPage || 1),
        totalPages: Math.max(1, progress?.totalPages || 1),
        scrollOffset: progress?.scrollOffset || 0,
        favorite: nextFav,
        bookmarks: progress?.bookmarks || [],
        completedUnitIds: progress?.completedUnitIds || [],
        immediate: true,
      });
    } catch {
      setIsFavorite(!nextFav);
    } finally {
      setSavingFavorite(false);
    }
  };

  const handleContinueReading = () => {
    if (progress?.volumeId) {
      const matchedVol = publishedVolumes.find((v) => v.volumeId === progress.volumeId);
      if (matchedVol) {
        onOpenReader(book, { type: 'volume', item: matchedVol }, publishedVolumes, publishedChapters);
        return;
      }
    }
    if (progress?.chapterId) {
      const matchedCh = publishedChapters.find((c) => c.chapterId === progress.chapterId);
      if (matchedCh) {
        onOpenReader(book, { type: 'chapter', item: matchedCh }, publishedVolumes, publishedChapters);
        return;
      }
    }
    if (publishedVolumes.length > 0) {
      onOpenReader(
        book,
        { type: 'volume', item: publishedVolumes[0] },
        publishedVolumes,
        publishedChapters
      );
      return;
    }
    if (publishedChapters.length > 0) {
      onOpenReader(
        book,
        { type: 'chapter', item: publishedChapters[0] },
        publishedVolumes,
        publishedChapters
      );
    }
  };

  const handleSendReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reportReason.trim().length < 5) return;
    await submitReport(userId, book, reportReason.trim());
    setReportSent(true);
    setReportReason('');
    setTimeout(() => {
      setReportOpen(false);
      setReportSent(false);
    }, 2000);
  };

  const handleSaveRootAdminEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isRootAdmin || !auth.currentUser) return;
    setEditError(null);
    if (!editTitle.trim()) {
      setEditError('Informe o título da obra.');
      return;
    }
    if (editAuthorName.trim().length < 2) {
      setEditError('Informe o nome do autor.');
      return;
    }
    if (editSynopsis.trim().length < 10) {
      setEditError('A sinopse deve ter pelo menos 10 caracteres.');
      return;
    }
    if (editGenres.length === 0) {
      setEditError('Selecione pelo menos 1 gênero.');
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
      await adminUpdateBook(auth.currentUser, book, updates);
      onBookUpdated?.(book.bookId, updates);
      setEditingBook(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Erro ao salvar alterações da obra.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRootAdminDelete = async () => {
    if (!isRootAdmin || !auth.currentUser || deletingBook) return;
    setDeletingBook(true);
    try {
      await adminDeleteBook(auth.currentUser, book);
      onBookDeleted?.(book.bookId);
      onClose();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Erro ao excluir a obra.');
      setDeletingBook(false);
    }
  };

  const workTypeLabel = book.workType ? WORK_TYPE_LABELS[book.workType] : 'Obra';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1E2028]/75 backdrop-blur-sm flex items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalhes da obra ${book.title}`}
    >
      <div className="w-full h-full sm:max-w-4xl sm:max-h-[90vh] bg-white dark:bg-[#141A24] sm:rounded-3xl border border-[#EAE4F7] dark:border-slate-800 flex flex-col overflow-hidden shadow-2xl">
        <header className="px-6 py-4 border-b border-[#EAE4F7] dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82]">
              {workTypeLabel} · Página da Obra
            </p>
            <h2 className="font-serif-editorial text-lg font-bold text-[#1E2028] dark:text-white truncate">
              {book.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar detalhes"
            className="min-h-[40px] min-w-[40px] rounded-xl bg-[#F3EFFB] dark:bg-slate-800 flex items-center justify-center text-[#575368] dark:text-slate-300 hover:text-[#B11C43] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-6 space-y-8">
          {/* Top Book Summary */}
          <div className="flex flex-col sm:flex-row gap-6 items-start">
            <BookCover
              title={book.title}
              authorName={book.authorName}
              coverUrl={book.coverUrl}
              bookStatus={book.bookStatus}
              showStatusBadge
              className="w-32 h-48 rounded-2xl shadow-sm mx-auto sm:mx-0"
            />

            <div className="flex-1 space-y-3 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="px-2 py-0.5 rounded-lg bg-[#FFF0F3] dark:bg-rose-950/40 text-[#B11C43] dark:text-[#FF5C82] font-bold">
                  {workTypeLabel}
                </span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {book.authorName}
                </span>
                {book.translatorName && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Tradução: {book.translatorName}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{book.bookStatus === 'completa' ? 'Completa' : 'Em andamento'}</span>
                <span aria-hidden="true">·</span>
                <span>{book.genres.join(' / ')}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-nums">{book.readsCount || 0} leituras</span>
              </div>

              {book.customTags && book.customTags.length > 0 && (
                <p className="text-xs text-[#6B667A] dark:text-slate-400">
                  Marcadores: {book.customTags.join(' · ')}
                </p>
              )}

              <p className="text-sm text-[#393646] dark:text-slate-300 leading-relaxed">
                {book.synopsis}
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={publishedVolumes.length === 0 && publishedChapters.length === 0}
                  onClick={handleContinueReading}
                  className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold flex items-center gap-2 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-4 h-4 fill-white" />
                  <span>
                    {progress
                      ? `Continuar de onde parou (${progress.percent}% · Pág ${progress.currentPage})`
                      : 'Começar leitura grátis'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={savingFavorite}
                  onClick={handleToggleFavorite}
                  className={`min-h-[44px] px-4 py-2 rounded-2xl border text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                    isFavorite
                      ? 'border-[#B11C43] bg-[#FFF0F3] dark:bg-rose-950/30 text-[#B11C43] dark:text-[#FF5C82]'
                      : 'border-[#EAE4F7] dark:border-slate-700 text-[#1E2028] dark:text-slate-200'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
                  <span>{isFavorite ? 'Na Minha Estante' : 'Favoritar'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onToggleFollow(book.bookId)}
                  className={`min-h-[44px] px-4 py-2 rounded-2xl border text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                    isFollowing
                      ? 'border-[#0EA5A4] bg-teal-50 dark:bg-teal-950/30 text-[#0EA5A4]'
                      : 'border-[#EAE4F7] dark:border-slate-700 text-[#1E2028] dark:text-slate-200'
                  }`}
                >
                  {isFollowing ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                  <span>{isFollowing ? 'Seguindo notificações' : 'Seguir obra'}</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    commentsSectionRef.current?.scrollIntoView({
                      behavior: 'smooth',
                      block: 'start',
                    })
                  }
                  className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold text-[#1E2028] dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <MessageCircle className="w-4 h-4 text-[#0EA5A4]" />
                  <span>Comentários ({comments.length})</span>
                </button>

                {isRootAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditingBook((v) => !v)}
                      className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold text-[#1E2028] dark:text-slate-200 hover:text-[#0EA5A4] flex items-center gap-1.5 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4 text-[#0EA5A4]" />
                      <span>{editingBook ? 'Cancelar edição' : 'Editar obra'}</span>
                    </button>

                    {confirmDelete ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingBook}
                          onClick={handleRootAdminDelete}
                          className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[#B11C43] text-white text-xs font-semibold cursor-pointer"
                        >
                          {deletingBook ? 'Apagando...' : 'Confirmar exclusão'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(false)}
                          className="min-h-[44px] px-3 py-2 rounded-2xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold cursor-pointer"
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-rose-50 dark:bg-rose-950/30 text-[#B11C43] dark:text-[#FF5C82] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>Apagar obra</span>
                      </button>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setReportOpen((v) => !v)}
                  className="min-h-[44px] px-3 py-2 rounded-2xl text-xs font-medium text-[#6B667A] hover:text-[#B11C43] flex items-center gap-1.5 cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>Denunciar</span>
                </button>
              </div>

              {isRootAdmin && editingBook && (
                <form
                  onSubmit={handleSaveRootAdminEdit}
                  className="mt-3 p-4 rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#0EA5A4]/40 space-y-3"
                >
                  <p className="text-xs font-bold text-[#0EA5A4]">
                    Edição de Administrador Principal
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="Título da obra"
                      className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
                    />
                    <select
                      value={editWorkType}
                      onChange={(e) => setEditWorkType(e.target.value as WorkType)}
                      className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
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
                      className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
                    />
                    <input
                      type="text"
                      value={editTranslatorName}
                      onChange={(e) => setEditTranslatorName(e.target.value)}
                      placeholder="Tradutor (opcional)"
                      className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={editSynopsis}
                    onChange={(e) => setEditSynopsis(e.target.value)}
                    placeholder="Sinopse da obra"
                    className="w-full p-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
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

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <select
                      value={editBookStatus}
                      onChange={(e) => setEditBookStatus(e.target.value as BookStatus)}
                      className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
                    >
                      <option value="em_andamento">Em andamento</option>
                      <option value="completa">Completa</option>
                    </select>
                    <select
                      value={editScheduleFreq}
                      onChange={(e) =>
                        setEditScheduleFreq(e.target.value as ScheduleFrequency)
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
                    >
                      <option value="manual">Manual</option>
                      <option value="diaria">Diária</option>
                      <option value="dia_sim_dia_nao">Dia sim, dia não</option>
                      <option value="semanal">Semanal</option>
                      <option value="quinzenal">Quinzenal</option>
                    </select>
                  </div>

                  {editError && (
                    <p className="text-xs text-[#B11C43] dark:text-[#FF5C82]">{editError}</p>
                  )}

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingBook(false)}
                      className="min-h-[36px] px-4 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="min-h-[36px] px-4 rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold cursor-pointer"
                    >
                      {savingEdit ? 'Salvando...' : 'Salvar alterações'}
                    </button>
                  </div>
                </form>
              )}

              {reportOpen && (
                <form
                  onSubmit={handleSendReport}
                  className="mt-3 p-4 rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 space-y-3"
                >
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Descreva o motivo da denúncia
                  </label>
                  <input
                    type="text"
                    required
                    minLength={5}
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    placeholder="Conteúdo impróprio, arquivo corrompido ou direitos autorais..."
                    className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs"
                  />
                  {reportSent ? (
                    <p className="text-xs text-[#0EA5A4] font-semibold">
                      Denúncia registrada para análise do administrador principal.
                    </p>
                  ) : (
                    <button
                      type="submit"
                      className="min-h-[36px] px-4 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                    >
                      Enviar denúncia
                    </button>
                  )}
                </form>
              )}
            </div>
          </div>

          {loading ? (
            <div className="py-10 text-center text-xs text-slate-400">
              Carregando volumes e capítulos...
            </div>
          ) : (
            <>
              {/* Smart Volume Shelf */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-base font-bold text-[#1E2028] dark:text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-[#B11C43]" />
                    <span>Estante de Volumes (Ordem Numérica)</span>
                  </h3>
                  <span className="font-mono-nums text-xs text-[#6B667A]">
                    {publishedVolumes.length} publicados
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {volumeSlots.map((num) => {
                    const vol = volumes.find((v) => v.volumeNumber === num);
                    const isPublished = vol && vol.publishStatus === 'publicado';

                    if (!vol || !isPublished) {
                      return (
                        <div
                          key={`slot_${num}`}
                          className="rounded-2xl p-4 border border-dashed border-[#DCD4EE] dark:border-slate-800 bg-[#FAF8FF] dark:bg-[#0B0F17] flex flex-col justify-between gap-2"
                        >
                          <p className="font-display text-sm font-bold text-[#6B667A] dark:text-slate-400">
                            Volume {num}
                          </p>
                          <p className="text-xs text-[#847E96]">
                            {vol?.publishStatus === 'agendado'
                              ? `Agendado para ${new Date(vol.scheduledAt || '').toLocaleDateString('pt-BR')}`
                              : 'Volume ainda não publicado'}
                          </p>
                        </div>
                      );
                    }

                    const unitProgressMap = getBookUnitProgressMap(userId, book.bookId);
                    const localVolProg = unitProgressMap[vol.volumeId];
                    const matchesActiveVol = progress?.volumeId === vol.volumeId;
                    const volDone = Boolean(progress?.completedUnitIds?.includes(vol.volumeId));
                    const volPct = volDone
                      ? 100
                      : matchesActiveVol && progress
                        ? progress.percent
                        : localVolProg?.percent || 0;
                    const volCurrentPage =
                      matchesActiveVol && progress
                        ? progress.currentPage
                        : localVolProg?.currentPage || 0;
                    const volTotalPages =
                      (matchesActiveVol && progress ? progress.totalPages : localVolProg?.totalPages) ||
                      vol.pageCount;
                    const hasVolProgress = volDone || Boolean(localVolProg) || matchesActiveVol;

                    return (
                      <div
                        key={vol.volumeId}
                        className="rounded-2xl p-3.5 border border-[#EAE4F7] dark:border-slate-800 bg-[#FAF8FF] dark:bg-[#0B0F17] flex items-center gap-3"
                      >
                        <BookCover
                          title={vol.title}
                          authorName={`Vol. ${vol.volumeNumber}`}
                          coverUrl={vol.coverUrl || book.coverUrl}
                          className="w-12 h-16 rounded-lg"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <p className="text-xs font-bold text-[#1E2028] dark:text-white truncate">
                              {vol.title}
                            </p>
                            {volDone && (
                              <CheckCircle2
                                className="w-3.5 h-3.5 text-[#0EA5A4] shrink-0"
                                aria-label="Concluído"
                              />
                            )}
                          </div>
                          <p className="text-[11px] text-[#6B667A] dark:text-slate-400 truncate">
                            {vol.pageCount} páginas · {vol.includedChapters || 'Edição completa'}
                          </p>
                          {hasVolProgress && volPct > 0 && (
                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="text-[#575368] dark:text-slate-300 font-mono-nums">
                                  Pág. {volCurrentPage || volTotalPages}/{volTotalPages}
                                </span>
                                <span className="font-mono-nums font-bold text-[#0EA5A4]">
                                  {volPct}%
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-[#EAE4F7] dark:bg-slate-800 overflow-hidden">
                                <div
                                  style={{ width: `${volPct}%` }}
                                  className="h-full rounded-full bg-[#0EA5A4]"
                                />
                              </div>
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onOpenReader(
                                book,
                                { type: 'volume', item: vol },
                                publishedVolumes,
                                publishedChapters
                              )
                            }
                            className="min-h-[30px] px-3 rounded-lg bg-[#B11C43] hover:bg-[#941536] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            {hasVolProgress && !volDone
                              ? 'Continuar'
                              : volDone
                                ? 'Reler volume'
                                : 'Ler volume'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Chapters List */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-base font-bold text-[#1E2028] dark:text-white flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#0EA5A4]" />
                    <span>Capítulos e Episódios Publicados</span>
                  </h3>
                  <span className="font-mono-nums text-xs text-[#6B667A]">
                    {publishedChapters.length} capítulos
                  </span>
                </div>

                {chapters.length === 0 ? (
                  <p className="text-xs text-[#6B667A] dark:text-slate-400">
                    Esta obra está organizada por volumes agrupados.
                  </p>
                ) : (
                  <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800 rounded-2xl border border-[#EAE4F7] dark:border-slate-800 overflow-hidden">
                    {chapters.map((ch) => {
                      const available = ch.publishStatus === 'publicado';
                      const chDone = Boolean(progress?.completedUnitIds?.includes(ch.chapterId));
                      const formatLabel = ch.chatMessages?.length
                        ? 'NovelChat'
                        : ch.imageUrls?.length
                          ? ch.readingDirection === 'rtl'
                            ? 'Mangá (dir. → esq.)'
                            : ch.readingDirection === 'vertical'
                              ? 'Webtoon (rolagem)'
                              : 'HQ / Páginas'
                          : ch.readingMode === 'rolagem'
                            ? 'Rolagem contínua'
                            : 'Modo página';

                      return (
                        <div
                          key={ch.chapterId}
                          className="px-4 py-3 bg-white dark:bg-[#141A24] flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="text-sm font-semibold text-[#1E2028] dark:text-white truncate">
                                {ch.title}
                              </p>
                              {chDone && (
                                <CheckCircle2
                                  className="w-4 h-4 text-[#0EA5A4] shrink-0"
                                  aria-label="Concluído"
                                />
                              )}
                            </div>
                            <p className="text-xs text-[#6B667A] dark:text-slate-400">
                              Capítulo {ch.chapterNumber} · {ch.pageCount}{' '}
                              {ch.chatMessages?.length ? 'mensagens' : 'páginas'} · {formatLabel}
                            </p>
                          </div>

                          {available ? (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenReader(
                                  book,
                                  { type: 'chapter', item: ch },
                                  publishedVolumes,
                                  publishedChapters
                                )
                              }
                              className="min-h-[36px] px-4 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 hover:bg-[#B11C43] hover:text-white text-xs font-semibold text-[#1E2028] dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              Ler
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-slate-400 whitespace-nowrap shrink-0">
                              <Clock className="w-3.5 h-3.5" />
                              {ch.publishStatus === 'agendado' ? 'Agendado' : ch.publishStatus}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Public Comments, Replies & Likes (Firestore) */}
              <section
                ref={commentsSectionRef}
                className="pt-4 border-t border-[#EAE4F7] dark:border-slate-800"
              >
                <BookCommentsPanel
                  bookId={book.bookId}
                  userId={userId}
                  profile={profile}
                  isRootAdmin={isRootAdmin}
                  externalComments={comments}
                />
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
