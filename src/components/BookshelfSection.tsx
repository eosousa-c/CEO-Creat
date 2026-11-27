import React, { useEffect, useState } from 'react';
import { BookOpen, ChevronUp, Heart, Layers } from 'lucide-react';
import {
  fetchBookUnits,
  getBookUnitProgressMap,
} from '../services/pocketStoryService';
import { WORK_TYPE_LABELS, type Book, type BookChapter, type BookVolume, type ReadProgress } from '../types';
import { BookCover } from './CoverArtwork';

interface CachedUnits {
  volumes: BookVolume[];
  chapters: BookChapter[];
}

interface BookshelfSectionProps {
  userId?: string;
  books: Book[];
  progressMap: Record<string, ReadProgress>;
  onOpenDetails: (book: Book) => void;
  onQuickRead: (book: Book) => void;
}

export function BookshelfSection({
  userId,
  books,
  progressMap,
  onOpenDetails,
  onQuickRead,
}: BookshelfSectionProps) {
  const [unitsByBook, setUnitsByBook] = useState<Record<string, CachedUnits>>({});
  const [expandedBookId, setExpandedBookId] = useState<string | null>(null);

  // Preload first visible shelf volumes so hover reveals real volume metadata immediately
  useEffect(() => {
    let active = true;
    const toLoad = books.slice(0, 10).filter((b) => !unitsByBook[b.bookId]);
    if (toLoad.length === 0) return;

    Promise.all(
      toLoad.map(async (b) => {
        try {
          const res = await fetchBookUnits(b.bookId);
          return {
            bookId: b.bookId,
            volumes: res.volumes.filter((v) => v.publishStatus === 'publicado'),
            chapters: res.chapters.filter((c) => c.publishStatus === 'publicado'),
          };
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (!active) return;
      const next: Record<string, CachedUnits> = {};
      results.forEach((item) => {
        if (item) {
          next[item.bookId] = {
            volumes: item.volumes,
            chapters: item.chapters,
          };
        }
      });
      if (Object.keys(next).length > 0) {
        setUnitsByBook((prev) => ({ ...prev, ...next }));
      }
    });

    return () => {
      active = false;
    };
  }, [books]);

  const ensureUnitsLoaded = (bookId: string) => {
    if (unitsByBook[bookId]) return;
    fetchBookUnits(bookId)
      .then((res) => {
        setUnitsByBook((prev) => ({
          ...prev,
          [bookId]: {
            volumes: res.volumes.filter((v) => v.publishStatus === 'publicado'),
            chapters: res.chapters.filter((c) => c.publishStatus === 'publicado'),
          },
        }));
      })
      .catch(() => undefined);
  };

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-x-5 gap-y-8">
      {books.map((book) => {
        const units = unitsByBook[book.bookId];
        const prog = progressMap[book.bookId];
        const unitProgressMap = userId ? getBookUnitProgressMap(userId, book.bookId) : {};

        const primaryVolume =
          units?.volumes.find((v) => v.volumeId === prog?.volumeId) ||
          units?.volumes.find((v) => Boolean(unitProgressMap[v.volumeId])) ||
          units?.volumes[0];
        const primaryChapter =
          units?.chapters.find((c) => c.chapterId === prog?.chapterId) ||
          units?.chapters.find((c) => Boolean(unitProgressMap[c.chapterId])) ||
          units?.chapters[0];

        const activeUnitId = primaryVolume?.volumeId || primaryChapter?.chapterId;
        const activeUnitStored = activeUnitId ? unitProgressMap[activeUnitId] : undefined;

        const hasReadingProgress = Boolean(prog || activeUnitStored);
        const pct = Math.max(
          0,
          Math.min(100, prog?.percent ?? activeUnitStored?.percent ?? 0)
        );
        const currentPage = prog?.currentPage ?? activeUnitStored?.currentPage ?? 0;
        const totalPages =
          prog?.totalPages ??
          activeUnitStored?.totalPages ??
          primaryVolume?.pageCount ??
          primaryChapter?.pageCount ??
          0;
        const isCompleted = pct >= 100;

        const activeCoverUrl = primaryVolume?.coverUrl || book.coverUrl;
        const isMobileExpanded = expandedBookId === book.bookId;

        const activeVolumeShort = primaryVolume
          ? `Vol. ${primaryVolume.volumeNumber}`
          : primaryChapter
            ? `Cap. ${primaryChapter.chapterNumber}`
            : prog?.unitLabel || 'Em leitura';

        const volumeHeadline = primaryVolume
          ? `Vol. ${primaryVolume.volumeNumber} — ${primaryVolume.title}`
          : primaryChapter
            ? `Cap. ${primaryChapter.chapterNumber} — ${primaryChapter.title}`
            : prog?.unitLabel || `${book.totalVolumes} vol · ${book.totalChapters} cap`;

        const volumeMeta = primaryVolume
          ? [
              primaryVolume.includedChapters || null,
              primaryVolume.pageCount ? `${primaryVolume.pageCount} pág.` : null,
              primaryVolume.readingMode === 'rolagem' ? 'Rolagem' : 'Página',
            ]
              .filter(Boolean)
              .join(' · ')
          : primaryChapter
            ? [
                primaryChapter.pageCount ? `${primaryChapter.pageCount} pág.` : null,
                primaryChapter.readingMode === 'rolagem' ? 'Rolagem' : 'Página',
              ]
                .filter(Boolean)
                .join(' · ')
            : `${book.bookStatus === 'completa' ? 'Completa' : 'Em andamento'} · ${book.genres.slice(0, 2).join(', ')}`;

        return (
          <article
            key={book.bookId}
            onMouseEnter={() => ensureUnitsLoaded(book.bookId)}
            onFocus={() => ensureUnitsLoaded(book.bookId)}
            className="group relative flex flex-col"
          >
            {/* Shelf Book Cover + Hover Expansion */}
            <div className="relative pb-3 border-b-[6px] border-[#E4DCF3] dark:border-slate-800 rounded-b-sm">
              <div
                className={`relative aspect-[2/3] w-full rounded-2xl overflow-hidden bg-[#1C1929] shadow-[0_12px_26px_-10px_rgba(30,32,40,0.38)] transition-all duration-300 ease-out group-hover:-translate-y-2 group-hover:scale-[1.04] group-hover:shadow-[0_24px_44px_-12px_rgba(30,32,40,0.55)] group-focus-within:-translate-y-2 group-focus-within:scale-[1.04] ${
                  isMobileExpanded ? '-translate-y-2 scale-[1.04] shadow-2xl' : ''
                }`}
              >
                <BookCover
                  title={book.title}
                  authorName={book.authorName}
                  coverUrl={activeCoverUrl}
                  bookStatus={book.bookStatus}
                  className="w-full h-full"
                  imageClassName="transition-transform duration-500 ease-out group-hover:scale-105"
                />

                {/* Top cover reading progress hairline */}
                {hasReadingProgress && pct > 0 && (
                  <div className="absolute top-0 left-0 right-0 h-1 bg-black/35">
                    <div
                      style={{ width: `${pct}%` }}
                      className={`h-full transition-all duration-300 ${
                        isCompleted ? 'bg-emerald-400' : 'bg-[#0EA5A4]'
                      }`}
                    />
                  </div>
                )}

                {prog?.favorite && (
                  <span
                    title="Favoritado na Minha Estante"
                    aria-label="Favoritado"
                    className="absolute top-2 left-2 w-7 h-7 rounded-xl bg-[#B11C43]/90 text-white shadow-sm flex items-center justify-center backdrop-blur-sm pointer-events-none"
                  >
                    <Heart className="w-3.5 h-3.5 fill-current" />
                  </span>
                )}

                {/* Hover / Focus / Tap Expanded Volume Details Overlay */}
                <div
                  className={`absolute inset-x-0 bottom-0 flex flex-col justify-end bg-gradient-to-t from-slate-950 via-slate-950/92 to-slate-950/35 text-white p-3.5 transition-all duration-300 ease-out overflow-hidden ${
                    isMobileExpanded
                      ? 'h-full opacity-100'
                      : 'max-h-0 opacity-0 group-hover:max-h-full group-hover:h-full group-hover:opacity-100 group-focus-within:max-h-full group-focus-within:h-full group-focus-within:opacity-100'
                  }`}
                >
                  <div className="space-y-2 transform translate-y-2 group-hover:translate-y-0 group-focus-within:translate-y-0 transition-transform duration-300">
                    <div className="space-y-0.5">
                      <p className="text-[10px] font-semibold text-[#FFF0F3]">
                        {hasReadingProgress
                          ? isCompleted
                            ? `${activeVolumeShort} concluído`
                            : `Lendo ${activeVolumeShort}`
                          : book.bookStatus === 'completa'
                            ? 'Obra completa'
                            : 'Em andamento'}
                      </p>
                      <h4 className="font-serif-editorial text-xs font-bold leading-snug text-white line-clamp-2">
                        {volumeHeadline}
                      </h4>
                      <p className="text-[11px] text-slate-300 line-clamp-1">
                        {volumeMeta}
                      </p>
                    </div>

                    {hasReadingProgress ? (
                      <div className="space-y-1 pt-0.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-200 font-mono-nums">
                            {totalPages > 0
                              ? `Pág. ${currentPage} de ${totalPages}`
                              : activeVolumeShort}
                          </span>
                          <span className="font-mono-nums font-bold text-[#2DD4BF]">
                            {pct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/20 overflow-hidden">
                          <div
                            style={{ width: `${pct}%` }}
                            className={`h-full rounded-full transition-all duration-300 ${
                              isCompleted ? 'bg-emerald-400' : 'bg-[#0EA5A4]'
                            }`}
                          />
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-300/90 leading-relaxed line-clamp-2">
                        {book.synopsis}
                      </p>
                    )}

                    <div className="pt-1 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onQuickRead(book)}
                        className="flex-1 min-h-[34px] px-2.5 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <BookOpen className="w-3.5 h-3.5 shrink-0" />
                        <span>{hasReadingProgress ? 'Continuar' : 'Ler'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenDetails(book)}
                        className="min-h-[34px] px-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                        aria-label={`Ver volumes de ${book.title}`}
                      >
                        <Layers className="w-3.5 h-3.5 shrink-0" />
                        <span>Volumes</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Touch-device toggle trigger (subtle corner affordance) */}
                <button
                  type="button"
                  onClick={() => {
                    ensureUnitsLoaded(book.bookId);
                    setExpandedBookId((prev) =>
                      prev === book.bookId ? null : book.bookId
                    );
                  }}
                  aria-label={`Expandir detalhes do volume de ${book.title}`}
                  className="sm:hidden absolute top-2 right-2 w-8 h-8 rounded-xl bg-slate-950/70 text-white flex items-center justify-center backdrop-blur-sm"
                >
                  <ChevronUp
                    className={`w-4 h-4 transition-transform ${
                      isMobileExpanded ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Clean Book Title, Shelf Metadata & Active Reading Progress Bar */}
            <button
              type="button"
              onClick={() => onOpenDetails(book)}
              className="mt-2.5 text-left space-y-0.5 cursor-pointer group/title w-full"
            >
              <h3 className="font-serif-editorial text-sm font-bold text-[#1E2028] dark:text-white truncate group-hover/title:text-[#B11C43] dark:group-hover/title:text-[#FF5C82] transition-colors">
                {book.title}
              </h3>
              <p className="text-[11px] text-[#575368] dark:text-slate-400 truncate">
                {book.workType ? `${WORK_TYPE_LABELS[book.workType]} · ` : ''}
                {book.authorName} · {book.totalVolumes} vol
              </p>

              {hasReadingProgress && (
                <div className="pt-1.5 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#575368] dark:text-slate-300 font-medium truncate">
                      {activeVolumeShort}
                      {totalPages > 0 ? (
                        <span className="font-mono-nums opacity-80">
                          {' '}
                          · {currentPage}/{totalPages}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={`font-mono-nums font-bold shrink-0 ${
                        isCompleted
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-[#0EA5A4]'
                      }`}
                    >
                      {pct}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Progresso de leitura de ${book.title}: ${pct}%`}
                    className="h-1.5 w-full rounded-full bg-[#EAE4F7] dark:bg-slate-800 overflow-hidden"
                  >
                    <div
                      style={{ width: `${pct}%` }}
                      className={`h-full rounded-full transition-all duration-300 ${
                        isCompleted ? 'bg-emerald-500' : 'bg-[#0EA5A4]'
                      }`}
                    />
                  </div>
                </div>
              )}
            </button>
          </article>
        );
      })}
    </div>
  );
}

