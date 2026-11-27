import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowLeftRight,
  Bookmark,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  DownloadCloud,
  Heart,
  Highlighter,
  Layers,
  Maximize2,
  Menu,
  MessageCircle,
  Moon,
  Pause,
  Play,
  Search,
  Sparkles,
  Sun,
  Trash2,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { requestFreshSignedFileUrl } from '../services/chunkedUploadService';
import {
  getOfflinePdf,
  listUnitHighlights,
  removeUnitHighlight,
  savePdfOffline,
  saveUnitHighlight,
} from '../services/offlineCacheService';
import {
  flushBookReadProgress,
  getLocalUnitProgress,
  saveReadProgress,
  subscribeBookComments,
  subscribeSyncStatus,
} from '../services/pocketStoryService';
import type {
  Book,
  BookChapter,
  BookComment,
  BookVolume,
  PageTransition,
  PdfTextHighlight,
  ReadProgress,
  ReadingDirection,
  ReadingMode,
  UserProfile,
} from '../types';
import { BookCommentsPanel } from './BookCommentsPanel';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type PaperTheme = 'claro' | 'sepia' | 'noturno';
type TextFontFamily = 'serif' | 'sans' | 'mono';
type TextWidthMode = 'estreita' | 'media' | 'larga';

interface ReaderModalProps {
  authUser: User;
  profile: UserProfile;
  isRootAdmin?: boolean;
  book: Book;
  initialUnit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume };
  volumes: BookVolume[];
  chapters: BookChapter[];
  progress?: ReadProgress;
  onClose: () => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  zoom,
  fitWidthPx,
}: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  fitWidthPx?: number | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const baseViewport = page.getViewport({ scale: 1 });
      const effectiveScale = fitWidthPx
        ? Math.max(0.5, (fitWidthPx / baseViewport.width) * zoom)
        : 1.35 * zoom;
      const viewport = page.getViewport({ scale: effectiveScale * dpr });
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${Math.round(viewport.width / dpr)}px`;
      canvas.style.height = `${Math.round(viewport.height / dpr)}px`;

      renderTask = page.render({ canvasContext: ctx, viewport, canvas });
      renderTask.promise.catch(() => {
        // Cancelled on zoom/page turn
      });
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, zoom, fitWidthPx]);

  return (
    <canvas
      ref={canvasRef}
      className="mx-auto rounded-lg shadow-sm bg-white block max-w-full"
    />
  );
}

function VirtualPdfPage({
  pdfDoc,
  pageNumber,
  zoom,
  fitWidthPx,
}: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  fitWidthPx?: number | null;
}) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [nearViewport, setNearViewport] = useState(pageNumber <= 2);

  useEffect(() => {
    const el = slotRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearViewport(true);
        } else {
          setNearViewport(false);
        }
      },
      { rootMargin: '650px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={slotRef} className="min-h-[600px] flex items-center justify-center">
      {nearViewport ? (
        <PdfPageCanvas
          pdfDoc={pdfDoc}
          pageNumber={pageNumber}
          zoom={zoom}
          fitWidthPx={fitWidthPx}
        />
      ) : (
        <div className="w-full max-w-xl h-[600px] rounded-xl bg-black/10 dark:bg-white/5 flex items-center justify-center text-xs opacity-50 font-mono-nums">
          Página {pageNumber}
        </div>
      )}
    </div>
  );
}

export function ReaderModal({
  authUser,
  profile,
  isRootAdmin = false,
  book,
  initialUnit,
  volumes,
  chapters,
  progress,
  onClose,
}: ReaderModalProps) {
  const resolveUnitInitialPosition = (
    unit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume }
  ): { page: number; scroll: number } => {
    const targetId =
      unit.type === 'volume'
        ? (unit.item as BookVolume).volumeId
        : (unit.item as BookChapter).chapterId;
    const matchesBookProgress =
      (unit.type === 'volume' && progress?.volumeId === targetId) ||
      (unit.type === 'chapter' && progress?.chapterId === targetId);
    const storedUnit = getLocalUnitProgress(authUser.uid, book.bookId, targetId);
    const maxPages = Math.max(
      1,
      unit.item.chatMessages?.length || unit.item.imageUrls?.length || unit.item.pageCount || 1
    );

    if (storedUnit && storedUnit.updatedAtMs > 0) {
      return {
        page: Math.max(1, Math.min(maxPages, storedUnit.currentPage)),
        scroll: Math.max(0, storedUnit.scrollOffset || 0),
      };
    }
    if (matchesBookProgress && progress) {
      return {
        page: Math.max(1, Math.min(maxPages, progress.currentPage || 1)),
        scroll: Math.max(0, progress.scrollOffset || 0),
      };
    }
    return { page: 1, scroll: 0 };
  };

  const initialPos = resolveUnitInitialPosition(initialUnit);
  const inferDefaultDirection = (
    unit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume }
  ): ReadingDirection => {
    if (unit.item.readingDirection) return unit.item.readingDirection;
    if (book.workType === 'webtoon' || book.workType === 'manhwa') return 'vertical';
    if (book.workType === 'manga') return 'rtl';
    return unit.item.readingMode === 'rolagem' ? 'vertical' : 'ltr';
  };

  const [activeUnit, setActiveUnit] = useState(initialUnit);
  const [readingDirection, setReadingDirection] = useState<ReadingDirection>(() =>
    inferDefaultDirection(initialUnit)
  );
  const [readingMode, setReadingMode] = useState<ReadingMode>(
    initialUnit.item.readingDirection === 'vertical'
      ? 'rolagem'
      : initialUnit.item.readingMode || 'pagina'
  );
  const [doublePage, setDoublePage] = useState<boolean>(false);
  const [transitionStyle, setTransitionStyle] = useState<PageTransition>('slide');
  const [currentPage, setCurrentPage] = useState<number>(initialPos.page);
  const [scrollOffset, setScrollOffset] = useState<number>(initialPos.scroll);
  const [zoom, setZoom] = useState<number>(1);
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const [containerWidth, setContainerWidth] = useState<number>(760);

  // Book & Light Novel Typography Controls
  const [paperTheme, setPaperTheme] = useState<PaperTheme>('noturno');
  const [fontFamily, setFontFamily] = useState<TextFontFamily>('serif');
  const [fontScale, setFontScale] = useState<number>(105);
  const [lineHeight, setLineHeight] = useState<number>(1.85);
  const [textWidth, setTextWidth] = useState<TextWidthMode>('media');

  // NovelChat State
  const [showAllChat, setShowAllChat] = useState<boolean>(false);

  const [brightness, setBrightness] = useState<number>(100);
  const [blueLightFilter, setBlueLightFilter] = useState<number>(10);
  const [hudVisible, setHudVisible] = useState<boolean>(true);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [commentsOpen, setCommentsOpen] = useState<boolean>(false);
  const [bookComments, setBookComments] = useState<BookComment[]>([]);
  const [autoScroll, setAutoScroll] = useState<boolean>(false);
  const [autoSpeed, setAutoSpeed] = useState<number>(2);
  const [favorite, setFavorite] = useState<boolean>(progress?.favorite || false);
  const [bookmarks, setBookmarks] = useState<string[]>(progress?.bookmarks || []);
  const [completedUnitIds, setCompletedUnitIds] = useState<string[]>(
    progress?.completedUnitIds || []
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [pdfAccessError, setPdfAccessError] = useState<string | null>(null);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState<number>(
    initialUnit.item.pageCount || 1
  );
  const [savingOffline, setSavingOffline] = useState<boolean>(false);
  const [isSavedOffline, setIsSavedOffline] = useState<boolean>(false);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );

  // In-PDF Search & Highlights
  const [pdfSearchQuery, setPdfSearchQuery] = useState('');
  const [searchingPdf, setSearchingPdf] = useState(false);
  const [pdfSearchHits, setPdfSearchHits] = useState<
    Array<{ page: number; snippet: string }>
  >([]);
  const [highlights, setHighlights] = useState<PdfTextHighlight[]>([]);
  const [highlightText, setHighlightText] = useState('');
  const [highlightNote, setHighlightNote] = useState('');
  const [highlightColor, setHighlightColor] = useState<'amber' | 'rose' | 'teal'>('amber');

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const lastTapRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const unitId =
    activeUnit.type === 'volume'
      ? (activeUnit.item as BookVolume).volumeId
      : (activeUnit.item as BookChapter).chapterId;
  const unitKey = `${book.bookId}_${unitId}`;

  const chatMessages = activeUnit.item.chatMessages || [];
  const imageUrls = activeUnit.item.imageUrls || [];
  const isNovelChat = chatMessages.length > 0;
  const isImageStrip = !isNovelChat && imageUrls.length > 0;

  const textPages = (activeUnit.item.sampleText || `${book.title}\n\n${book.synopsis}`).split(
    '\n\n---PAGE---\n\n'
  );

  const totalPages = isNovelChat
    ? chatMessages.length
    : isImageStrip
      ? imageUrls.length
      : pdfDoc
        ? pdfPageCount
        : Math.max(textPages.length, activeUnit.item.pageCount || 1);

  const nightMode = paperTheme === 'noturno';
  const stepDelta = doublePage && !isNovelChat && readingMode === 'pagina' ? 2 : 1;

  useEffect(() => {
    const unsubSync = subscribeSyncStatus(authUser.uid, setPendingSyncCount);
    const onNet = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', onNet);
    window.addEventListener('offline', onNet);
    return () => {
      unsubSync();
      window.removeEventListener('online', onNet);
      window.removeEventListener('offline', onNet);
    };
  }, [authUser.uid]);

  useEffect(() => {
    const measure = () => {
      if (scrollContainerRef.current) {
        setContainerWidth(Math.max(280, scrollContainerRef.current.clientWidth - 48));
      }
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    listUnitHighlights(unitKey)
      .then(setHighlights)
      .catch(() => setHighlights([]));
  }, [unitKey]);

  useEffect(() => {
    const unsub = subscribeBookComments(book.bookId, setBookComments);
    return () => unsub();
  }, [book.bookId]);

  // Auto scroll chat view smoothly when advancing NovelChat
  useEffect(() => {
    if (isNovelChat && !showAllChat) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [isNovelChat, showAllChat, currentPage]);

  // Load PDF only when not NovelChat and not Image Strip
  useEffect(() => {
    let active = true;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setPdfDoc(null);
    setPdfAccessError(null);
    setPdfSearchHits([]);

    if (isNovelChat || isImageStrip) {
      return;
    }

    async function loadPdf() {
      const offlineEntry = await getOfflinePdf(unitKey).catch(() => null);
      if (offlineEntry && active) {
        setIsSavedOffline(true);
        const buf = await offlineEntry.blob.arrayBuffer();
        activeTask = pdfjsLib.getDocument({ data: buf });
        const doc = await activeTask.promise;
        if (!active) {
          activeTask.destroy().catch(() => undefined);
          return;
        }
        setPdfDoc(doc);
        setPdfPageCount(doc.numPages);
        setCurrentPage((p) => Math.max(1, Math.min(doc.numPages, p)));
        return;
      }

      setIsSavedOffline(false);
      if (activeUnit.item.pdfUrl) {
        try {
          const freshUrl = await requestFreshSignedFileUrl(
            activeUnit.item.pdfUrl,
            book.bookId
          );
          activeTask = pdfjsLib.getDocument({
            url: freshUrl,
            rangeChunkSize: 65536,
            disableAutoFetch: true,
            disableStream: false,
          });
          const doc = await activeTask.promise;
          if (!active) {
            activeTask.destroy().catch(() => undefined);
            return;
          }
          setPdfDoc(doc);
          setPdfPageCount(doc.numPages);
          setCurrentPage((p) => Math.max(1, Math.min(doc.numPages, p)));
        } catch (err) {
          if (active) {
            setPdfAccessError(
              err instanceof Error
                ? err.message
                : 'Não foi possível carregar as páginas deste PDF agora.'
            );
          }
        }
      } else {
        setPdfPageCount(Math.max(textPages.length, activeUnit.item.pageCount || 1));
      }
    }

    loadPdf();
    return () => {
      active = false;
      activeTask?.destroy().catch(() => undefined);
    };
  }, [
    unitKey,
    book.bookId,
    activeUnit.item.pdfUrl,
    activeUnit.item.pageCount,
    textPages.length,
    isNovelChat,
    isImageStrip,
  ]);

  useEffect(() => {
    if (!pdfDoc || currentPage >= totalPages) return;
    pdfDoc.getPage(currentPage + 1).catch(() => undefined);
  }, [pdfDoc, currentPage, totalPages]);

  const scrollOffsetRef = useRef<number>(scrollOffset);
  scrollOffsetRef.current = scrollOffset;

  useEffect(() => {
    if (readingMode === 'rolagem' && scrollContainerRef.current && scrollOffsetRef.current > 0) {
      scrollContainerRef.current.scrollTop = scrollOffsetRef.current;
    }
  }, [readingMode]);

  useEffect(() => {
    if (!hudVisible || drawerOpen || commentsOpen) return;
    const timer = setTimeout(() => setHudVisible(false), 5000);
    return () => clearTimeout(timer);
  }, [hudVisible, drawerOpen, commentsOpen, currentPage, zoom]);

  useEffect(() => {
    if (!autoScroll || readingMode !== 'rolagem') return;
    const id = setInterval(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop += autoSpeed * 1.4;
      }
    }, 32);
    return () => clearInterval(id);
  }, [autoScroll, autoSpeed, readingMode]);

  useEffect(() => {
    if (currentPage >= totalPages && !completedUnitIds.includes(unitId)) {
      setCompletedUnitIds((prev) =>
        prev.includes(unitId) ? prev : [...prev, unitId]
      );
    }
  }, [currentPage, totalPages, unitId, completedUnitIds]);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestStateRef = useRef({
    activeUnit,
    currentPage,
    totalPages,
    scrollOffset,
    favorite,
    bookmarks,
    completedUnitIds,
  });
  latestStateRef.current = {
    activeUnit,
    currentPage,
    totalPages,
    scrollOffset,
    favorite,
    bookmarks,
    completedUnitIds,
  };

  const persistProgressSnapshot = (immediate = false) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const snap = latestStateRef.current;
    return saveReadProgress(authUser.uid, book, {
      ...(snap.activeUnit.type === 'chapter'
        ? { chapterId: (snap.activeUnit.item as BookChapter).chapterId }
        : { volumeId: (snap.activeUnit.item as BookVolume).volumeId }),
      unitLabel: snap.activeUnit.item.title,
      currentPage: snap.currentPage,
      totalPages: snap.totalPages,
      scrollOffset: snap.scrollOffset,
      favorite: snap.favorite,
      bookmarks: snap.bookmarks,
      completedUnitIds: snap.completedUnitIds,
      immediate,
    }).catch(() => undefined);
  };

  const handleClose = () => {
    persistProgressSnapshot(true);
    flushBookReadProgress(authUser.uid, book.bookId).catch(() => undefined);
    onClose();
  };

  const switchActiveUnit = (
    nextUnit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume }
  ) => {
    persistProgressSnapshot(true);
    const nextPos = resolveUnitInitialPosition(nextUnit);
    const nextDir = inferDefaultDirection(nextUnit);
    setActiveUnit(nextUnit);
    setCurrentPage(nextPos.page);
    setScrollOffset(nextPos.scroll);
    setReadingDirection(nextDir);
    setReadingMode(nextDir === 'vertical' ? 'rolagem' : nextUnit.item.readingMode || 'pagina');
  };

  useEffect(() => {
    saveTimerRef.current = setTimeout(() => {
      persistProgressSnapshot(false);
    }, 220);

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [
    authUser.uid,
    book,
    activeUnit,
    currentPage,
    totalPages,
    scrollOffset,
    favorite,
    bookmarks,
    completedUnitIds,
  ]);

  useEffect(() => {
    const onPageHide = () => {
      persistProgressSnapshot(true);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      persistProgressSnapshot(true);
      flushBookReadProgress(authUser.uid, book.bookId).catch(() => undefined);
    };
  }, [authUser.uid, book.bookId]);

  const goForward = () => setCurrentPage((p) => Math.min(totalPages, p + stepDelta));
  const goBackward = () => setCurrentPage((p) => Math.max(1, p - stepDelta));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (commentsOpen) {
          setCommentsOpen(false);
          return;
        }
        handleClose();
        return;
      }
      if (drawerOpen || commentsOpen) return;
      const target = e.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return;

      const rtl = readingDirection === 'rtl' && !isNovelChat;
      if (e.key === 'ArrowRight') {
        if (rtl) goBackward();
        else goForward();
      } else if (e.key === 'ArrowLeft') {
        if (rtl) goForward();
        else goBackward();
      } else if (e.key === 'PageDown' || (e.key === ' ' && isNovelChat)) {
        e.preventDefault();
        goForward();
      } else if (e.key === 'PageUp') {
        goBackward();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [totalPages, drawerOpen, commentsOpen, readingDirection, isNovelChat, stepDelta]);

  const handleCanvasAreaTap = () => {
    if (isNovelChat && !showAllChat) {
      if (currentPage < totalPages) {
        setCurrentPage((p) => Math.min(totalPages, p + 1));
      } else {
        setHudVisible((v) => !v);
      }
      return;
    }
    const now = Date.now();
    if (now - lastTapRef.current < 280) {
      setZoom((z) => (z === 1 ? 1.8 : 1));
    } else {
      setHudVisible((v) => !v);
    }
    lastTapRef.current = now;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
      };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (readingMode !== 'pagina' || zoom > 1 || !touchStartRef.current || isNovelChat) return;
    const end = e.changedTouches[0];
    if (!end) return;
    const dx = end.clientX - touchStartRef.current.x;
    const dy = end.clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      const rtl = readingDirection === 'rtl';
      if (dx < 0) {
        if (rtl) goBackward();
        else goForward();
      } else {
        if (rtl) goForward();
        else goBackward();
      }
    }
  };

  const handleToggleBookmark = () => {
    const label = `${activeUnit.item.title} · Página ${currentPage}`;
    setBookmarks((prev) =>
      prev.includes(label) ? prev.filter((b) => b !== label) : [label, ...prev].slice(0, 30)
    );
    setStatusNotice(`Marcador salvo na página ${currentPage}.`);
    setTimeout(() => setStatusNotice(null), 2200);
  };

  const handleSaveOffline = async () => {
    if (!activeUnit.item.pdfUrl) {
      setStatusNotice('Este conteúdo já está em cache para leitura local no navegador.');
      setTimeout(() => setStatusNotice(null), 2500);
      return;
    }
    setSavingOffline(true);
    try {
      const freshUrl = await requestFreshSignedFileUrl(
        activeUnit.item.pdfUrl,
        book.bookId
      );
      const res = await fetch(freshUrl);
      const blob = await res.blob();
      await savePdfOffline({
        key: unitKey,
        bookId: book.bookId,
        title: book.title,
        unitLabel: activeUnit.item.title,
        fileName: activeUnit.item.fileName,
        sizeBytes: blob.size,
        savedAt: new Date().toISOString(),
        blob,
      });
      setIsSavedOffline(true);
      setStatusNotice('Salvo para leitura offline.');
    } catch {
      setStatusNotice('Não foi possível salvar offline no momento.');
    } finally {
      setSavingOffline(false);
      setTimeout(() => setStatusNotice(null), 2500);
    }
  };

  const handleSearchInPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    const term = pdfSearchQuery.trim().toLowerCase();
    if (!term) {
      setPdfSearchHits([]);
      return;
    }
    setSearchingPdf(true);
    const hits: Array<{ page: number; snippet: string }> = [];

    try {
      if (pdfDoc) {
        const limitPages = Math.min(pdfDoc.numPages, 80);
        for (let i = 1; i <= limitPages; i++) {
          const page = await pdfDoc.getPage(i);
          const content = await page.getTextContent();
          const fullText = content.items
            .map((it) => ('str' in it ? it.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ');
          const idx = fullText.toLowerCase().indexOf(term);
          if (idx >= 0) {
            const start = Math.max(0, idx - 32);
            const snippet = fullText.slice(start, idx + term.length + 48).trim();
            hits.push({ page: i, snippet: `...${snippet}...` });
            if (hits.length >= 20) break;
          }
        }
      } else if (isNovelChat) {
        chatMessages.forEach((msg, idx) => {
          const haystack = `${msg.sender} ${msg.text}`.toLowerCase();
          if (haystack.includes(term) && hits.length < 20) {
            hits.push({ page: idx + 1, snippet: `${msg.sender}: ${msg.text.slice(0, 72)}` });
          }
        });
      } else {
        textPages.forEach((pText, idx) => {
          const pos = pText.toLowerCase().indexOf(term);
          if (pos >= 0 && hits.length < 20) {
            const snippet = pText.slice(Math.max(0, pos - 24), pos + term.length + 40);
            hits.push({ page: idx + 1, snippet: `...${snippet}...` });
          }
        });
      }
      setPdfSearchHits(hits);
    } finally {
      setSearchingPdf(false);
    }
  };

  const handleAddHighlight = async (e: React.FormEvent) => {
    e.preventDefault();
    const snippet = highlightText.trim();
    if (!snippet) return;
    const item: PdfTextHighlight = {
      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      unitKey,
      pageNumber: currentPage,
      text: snippet.slice(0, 400),
      color: highlightColor,
      ...(highlightNote.trim() ? { note: highlightNote.trim().slice(0, 300) } : {}),
      createdAt: new Date().toISOString(),
    };
    await saveUnitHighlight(item);
    setHighlights((prev) =>
      [...prev, item].sort((a, b) => a.pageNumber - b.pageNumber)
    );
    setHighlightText('');
    setHighlightNote('');
    setStatusNotice(`Destaque salvo na página ${currentPage}.`);
    setTimeout(() => setStatusNotice(null), 2200);
  };

  // Next Volume / Chapter Navigation
  const currentVolNumber =
    activeUnit.type === 'volume' ? (activeUnit.item as BookVolume).volumeNumber : null;
  const currentChNumber =
    activeUnit.type === 'chapter' ? (activeUnit.item as BookChapter).chapterNumber : null;

  const nextVolume =
    currentVolNumber !== null
      ? volumes.find((v) => v.volumeNumber === currentVolNumber + 1)
      : null;
  const nextChapter =
    currentChNumber !== null
      ? chapters.find((c) => c.chapterNumber === currentChNumber + 1)
      : null;

  const handleNextUnit = () => {
    if (nextVolume) {
      switchActiveUnit({ type: 'volume', item: nextVolume });
    } else if (nextChapter) {
      switchActiveUnit({ type: 'chapter', item: nextChapter });
    } else {
      setStatusNotice('Você chegou ao capítulo/volume mais recente publicado!');
      setTimeout(() => setStatusNotice(null), 2800);
    }
  };

  const percent = Math.min(100, Math.round((currentPage / totalPages) * 100));

  const pageTransitionClass =
    transitionStyle === 'fade'
      ? 'transition-opacity duration-200'
      : transitionStyle === 'curl'
        ? 'transition-all duration-300 origin-left'
        : 'transition-transform duration-200';

  const paperSurfaceClass =
    paperTheme === 'noturno'
      ? 'bg-[#090D16] text-slate-100'
      : paperTheme === 'sepia'
        ? 'bg-[#F5EEDB] text-[#423523]'
        : 'bg-[#FAF8FF] text-[#1E2028]';

  const bookCardPaperClass =
    paperTheme === 'noturno'
      ? 'bg-[#141A24] text-slate-200 border border-slate-800'
      : paperTheme === 'sepia'
        ? 'bg-[#FDF8EC] text-[#3B2E1E] border border-[#E6DAC0]'
        : 'bg-white text-slate-800 border border-slate-200';

  const fontClass =
    fontFamily === 'serif'
      ? 'font-serif-editorial'
      : fontFamily === 'mono'
        ? 'font-mono-nums'
        : 'font-sans';

  const widthContainerClass =
    textWidth === 'estreita'
      ? 'max-w-xl'
      : textWidth === 'larga'
        ? 'max-w-5xl'
        : 'max-w-3xl';

  const isRtl = readingDirection === 'rtl' && !isNovelChat;
  const visibleChatMessages = showAllChat
    ? chatMessages
    : chatMessages.slice(0, Math.max(1, currentPage));

  const secondPageNumber = currentPage + 1 <= totalPages ? currentPage + 1 : null;

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col overflow-hidden ${paperSurfaceClass}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Leitor de ${book.title}`}
    >
      {blueLightFilter > 0 && (
        <div
          className="fixed inset-0 pointer-events-none z-40"
          style={{
            backgroundColor: `rgba(245, 158, 11, ${blueLightFilter / 240})`,
          }}
        />
      )}

      {/* Top Immersive Control Bar */}
      <header
        className={`relative z-30 px-3 sm:px-6 py-3 border-b flex items-center justify-between gap-2 transition-all duration-200 ${
          nightMode
            ? 'bg-[#111827]/95 border-slate-800 text-slate-100'
            : paperTheme === 'sepia'
              ? 'bg-[#EFE4CC]/95 border-[#DFCFAF] text-[#3B2E1E]'
              : 'bg-white/95 border-slate-200 text-slate-900'
        } ${hudVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-full pointer-events-none'}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen((o) => !o)}
            aria-label="Abrir menu do leitor, busca e destaques"
            className="min-h-[40px] min-w-[40px] rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <p className="font-display text-sm font-bold truncate">{book.title}</p>
            <p className="text-xs opacity-70 truncate flex items-center gap-1.5">
              <span>
                {activeUnit.item.title} · <span className="font-mono-nums">{percent}%</span>
              </span>
              {(!isOnline || pendingSyncCount > 0) && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[#0EA5A4] font-semibold">
                  <WifiOff className="w-3 h-3" />
                  <span>Salvo localmente</span>
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!isNovelChat && (
            <button
              type="button"
              onClick={() => {
                if (readingMode === 'pagina') {
                  setReadingMode('rolagem');
                } else {
                  setReadingMode('pagina');
                  if (readingDirection === 'vertical') setReadingDirection('ltr');
                }
              }}
              className="min-h-[38px] px-2.5 sm:px-3 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              {readingMode === 'rolagem' ? 'Webtoon / Rolagem' : 'Modo: Página'}
            </button>
          )}

          {isNovelChat && (
            <button
              type="button"
              onClick={() => setShowAllChat((v) => !v)}
              className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                showAllChat ? 'bg-[#0EA5A4] text-white' : 'bg-black/5 dark:bg-white/10'
              }`}
            >
              {showAllChat ? 'Toque por fala' : 'Mostrar tudo'}
            </button>
          )}

          {!isNovelChat && readingMode === 'pagina' && (
            <>
              <button
                type="button"
                onClick={() =>
                  setReadingDirection((d) => (d === 'rtl' ? 'ltr' : 'rtl'))
                }
                title="Alternar direção Mangá (Dir→Esq) ou HQ/Livro (Esq→Dir)"
                className="hidden sm:flex min-h-[38px] px-2.5 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-semibold items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>{readingDirection === 'rtl' ? 'Mangá (←)' : 'HQ/Livro (→)'}</span>
              </button>

              <button
                type="button"
                onClick={() => setDoublePage((d) => !d)}
                title="Alternar página dupla"
                className={`hidden md:flex min-h-[38px] px-2.5 rounded-xl text-xs font-semibold items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  doublePage ? 'bg-[#0EA5A4] text-white' : 'bg-black/5 dark:bg-white/10'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>Dupla</span>
              </button>
            </>
          )}

          {!isNovelChat && (
            <button
              type="button"
              onClick={() => setFitWidth((f) => !f)}
              title="Ajustar à largura da tela"
              className={`hidden lg:flex min-h-[38px] px-2.5 rounded-xl text-xs font-semibold items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                fitWidth ? 'bg-[#0EA5A4] text-white' : 'bg-black/5 dark:bg-white/10'
              }`}
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span>Largura</span>
            </button>
          )}

          {!isNovelChat && (
            <button
              type="button"
              onClick={() => setZoom((z) => (z === 1 ? 1.5 : z === 1.5 ? 2 : z === 2 ? 3 : 1))}
              aria-label="Ajustar zoom"
              className="hidden sm:flex min-h-[38px] px-2.5 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-mono-nums font-semibold items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {zoom > 1 ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
              <span>{zoom}x</span>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              setPaperTheme((t) =>
                t === 'noturno' ? 'claro' : t === 'claro' ? 'sepia' : 'noturno'
              )
            }
            aria-label="Alternar tema de leitura (Noturno, Claro, Sépia)"
            title={`Tema atual: ${paperTheme}`}
            className="min-h-[38px] min-w-[38px] rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            {nightMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setCommentsOpen(true)}
            aria-label="Abrir comentários do capítulo ou volume"
            title="Comentários e respostas"
            className="min-h-[38px] px-2.5 rounded-xl bg-black/5 dark:bg-white/10 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
          >
            <MessageCircle className="w-4 h-4 text-[#0EA5A4]" />
            <span className="hidden md:inline">Comentários</span>
            <span className="font-mono-nums text-[11px] opacity-80">({bookComments.length})</span>
          </button>

          <button
            type="button"
            onClick={handleToggleBookmark}
            aria-label="Salvar marcador de página"
            className="min-h-[38px] min-w-[38px] rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            <Bookmark className="w-4 h-4 text-[#0EA5A4]" />
          </button>

          <button
            type="button"
            onClick={() => setFavorite((f) => !f)}
            aria-label="Favoritar obra"
            className="min-h-[38px] min-w-[38px] rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            <Heart className={`w-4 h-4 ${favorite ? 'fill-[#B11C43] text-[#B11C43]' : ''}`} />
          </button>

          {activeUnit.item.pdfUrl && (
            <button
              type="button"
              onClick={handleSaveOffline}
              disabled={savingOffline}
              title={isSavedOffline ? 'Salvo offline' : 'Salvar para leitura offline'}
              className={`hidden sm:flex min-h-[38px] px-3 rounded-xl text-xs font-semibold items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                isSavedOffline ? 'bg-[#0EA5A4] text-white' : 'bg-black/5 dark:bg-white/10'
              }`}
            >
              <DownloadCloud className="w-4 h-4" />
              <span>{isSavedOffline ? 'Offline' : 'Baixar'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleClose}
            aria-label="Fechar leitor"
            className="min-h-[38px] min-w-[38px] rounded-xl bg-[#B11C43] text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {statusNotice && (
        <div className="relative z-30 bg-[#0EA5A4] text-white text-xs font-semibold py-2 px-4 text-center">
          {statusNotice}
        </div>
      )}

      {pdfAccessError && (
        <div className="relative z-30 bg-[#B11C43] text-white text-xs font-semibold py-2 px-4 text-center">
          {pdfAccessError}
        </div>
      )}

      {/* Main Content Area + Left Sidebar Drawer */}
      <div className="flex-1 flex relative overflow-hidden">
        {drawerOpen && (
          <aside
            className={`w-80 border-r z-30 overflow-y-auto p-5 space-y-6 ${
              nightMode
                ? 'bg-[#111827] border-slate-800 text-slate-100'
                : 'bg-white border-slate-200 text-slate-900'
            }`}
          >
            {/* Search */}
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider opacity-60 flex items-center gap-1.5">
                <Search className="w-3.5 h-3.5" />
                <span>Buscar neste conteúdo</span>
              </p>
              <form onSubmit={handleSearchInPdf} className="flex gap-1.5">
                <input
                  type="search"
                  value={pdfSearchQuery}
                  onChange={(e) => setPdfSearchQuery(e.target.value)}
                  placeholder="Palavra ou trecho..."
                  className="flex-1 min-h-[36px] px-3 rounded-xl bg-black/10 dark:bg-white/10 text-xs"
                />
                <button
                  type="submit"
                  disabled={searchingPdf}
                  className="min-h-[36px] px-3 rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold cursor-pointer"
                >
                  {searchingPdf ? '...' : 'Ir'}
                </button>
              </form>
              {pdfSearchHits.length > 0 && (
                <div className="max-h-36 overflow-y-auto space-y-1 pt-1">
                  {pdfSearchHits.map((hit, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setCurrentPage(hit.page);
                        setDrawerOpen(false);
                      }}
                      className="w-full text-left p-2 rounded-lg bg-black/5 dark:bg-white/5 hover:bg-[#0EA5A4]/20 text-[11px] space-y-0.5 cursor-pointer"
                    >
                      <p className="font-bold text-[#0EA5A4]">Item {hit.page}</p>
                      <p className="opacity-80 line-clamp-2">{hit.snippet}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider opacity-60">
                Ajustes de Leitura
              </p>

              {/* Paper Theme */}
              <div className="space-y-1.5">
                <span className="text-xs">Tema do papel</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'claro', label: 'Claro' },
                      { id: 'sepia', label: 'Sépia' },
                      { id: 'noturno', label: 'Noturno' },
                    ] as Array<{ id: PaperTheme; label: string }>
                  ).map((theme) => (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => setPaperTheme(theme.id)}
                      className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        paperTheme === theme.id
                          ? 'bg-[#B11C43] text-white'
                          : 'bg-black/10 dark:bg-white/10'
                      }`}
                    >
                      {theme.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1 text-xs">
                <span>Brilho ({brightness}%)</span>
                <input
                  type="range"
                  min={50}
                  max={100}
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                  className="w-full accent-[#B11C43]"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span>Filtro de luz azul ({blueLightFilter}%)</span>
                <input
                  type="range"
                  min={0}
                  max={60}
                  value={blueLightFilter}
                  onChange={(e) => setBlueLightFilter(Number(e.target.value))}
                  className="w-full accent-[#0EA5A4]"
                />
              </label>

              {/* Book & Novel Text Typography */}
              {!isImageStrip && !pdfDoc && (
                <>
                  <div className="space-y-1.5">
                    <span className="text-xs">Fonte do livro</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'serif', label: 'Serif' },
                          { id: 'sans', label: 'Sans' },
                          { id: 'mono', label: 'Mono' },
                        ] as Array<{ id: TextFontFamily; label: string }>
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setFontFamily(f.id)}
                          className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                            fontFamily === f.id
                              ? 'bg-[#0EA5A4] text-white'
                              : 'bg-black/10 dark:bg-white/10'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <span>Tamanho da fonte ({fontScale}%)</span>
                    <input
                      type="range"
                      min={85}
                      max={160}
                      step={5}
                      value={fontScale}
                      onChange={(e) => setFontScale(Number(e.target.value))}
                      className="w-full accent-[#0EA5A4]"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <span className="text-xs">Espaçamento entre linhas</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[1.5, 1.85, 2.15].map((lh) => (
                        <button
                          key={lh}
                          type="button"
                          onClick={() => setLineHeight(lh)}
                          className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                            lineHeight === lh
                              ? 'bg-[#B11C43] text-white'
                              : 'bg-black/10 dark:bg-white/10'
                          }`}
                        >
                          {lh}x
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-xs">Margem de leitura</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'estreita', label: 'Estreita' },
                          { id: 'media', label: 'Média' },
                          { id: 'larga', label: 'Larga' },
                        ] as Array<{ id: TextWidthMode; label: string }>
                      ).map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => setTextWidth(w.id)}
                          className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                            textWidth === w.id
                              ? 'bg-[#0EA5A4] text-white'
                              : 'bg-black/10 dark:bg-white/10'
                          }`}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {!isNovelChat && readingMode === 'pagina' && (
                <>
                  <div className="space-y-1.5">
                    <span className="text-xs">Direção Mangá / HQ</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setReadingDirection('rtl')}
                        className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                          readingDirection === 'rtl'
                            ? 'bg-[#B11C43] text-white'
                            : 'bg-black/10 dark:bg-white/10'
                        }`}
                      >
                        Mangá (Dir→Esq)
                      </button>
                      <button
                        type="button"
                        onClick={() => setReadingDirection('ltr')}
                        className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                          readingDirection !== 'rtl'
                            ? 'bg-[#B11C43] text-white'
                            : 'bg-black/10 dark:bg-white/10'
                        }`}
                      >
                        HQ / Livro (Esq→Dir)
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-xs">Transição de página</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['slide', 'fade', 'curl'] as PageTransition[]).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setTransitionStyle(t)}
                          className={`py-1.5 rounded-lg text-xs font-semibold capitalize ${
                            transitionStyle === t
                              ? 'bg-[#B11C43] text-white'
                              : 'bg-black/10 dark:bg-white/10'
                          }`}
                        >
                          {t === 'curl' ? 'Dobra' : t === 'fade' ? 'Suave' : 'Deslize'}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {readingMode === 'rolagem' && !isNovelChat && (
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setAutoScroll((a) => !a)}
                    className="w-full min-h-[38px] rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {autoScroll ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    <span>{autoScroll ? 'Pausar auto-rolagem' : 'Auto-rolagem Webtoon'}</span>
                  </button>
                  <label className="block space-y-1 text-xs">
                    <span>Velocidade ({autoSpeed}x)</span>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      value={autoSpeed}
                      onChange={(e) => setAutoSpeed(Number(e.target.value))}
                      className="w-full accent-[#0EA5A4]"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Text Highlights & Annotations */}
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider opacity-60 flex items-center gap-1.5">
                <Highlighter className="w-3.5 h-3.5" />
                <span>Destaques (Pág. {currentPage})</span>
              </p>
              <form onSubmit={handleAddHighlight} className="space-y-2">
                <input
                  type="text"
                  value={highlightText}
                  onChange={(e) => setHighlightText(e.target.value)}
                  placeholder="Trecho destacado..."
                  className="w-full min-h-[34px] px-2.5 rounded-lg bg-black/10 dark:bg-white/10 text-xs"
                />
                <input
                  type="text"
                  value={highlightNote}
                  onChange={(e) => setHighlightNote(e.target.value)}
                  placeholder="Anotação pessoal (opcional)"
                  className="w-full min-h-[34px] px-2.5 rounded-lg bg-black/10 dark:bg-white/10 text-xs"
                />
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {(['amber', 'rose', 'teal'] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setHighlightColor(c)}
                        aria-label={`Cor ${c}`}
                        className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                          c === 'amber'
                            ? 'bg-amber-400'
                            : c === 'rose'
                              ? 'bg-[#B11C43]'
                              : 'bg-[#0EA5A4]'
                        } ${highlightColor === c ? 'border-white scale-110' : 'border-transparent opacity-60'}`}
                      />
                    ))}
                  </div>
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-[#B11C43] text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Salvar trecho
                  </button>
                </div>
              </form>

              {highlights.length > 0 && (
                <div className="space-y-1.5 pt-1 max-h-40 overflow-y-auto">
                  {highlights.map((hl) => (
                    <div
                      key={hl.id}
                      className="p-2 rounded-lg bg-black/5 dark:bg-white/5 text-[11px] flex items-start justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentPage(hl.pageNumber);
                          setDrawerOpen(false);
                        }}
                        className="text-left min-w-0 flex-1 space-y-0.5 cursor-pointer"
                      >
                        <p className="font-bold text-[#0EA5A4]">Pág. {hl.pageNumber}</p>
                        <p className="line-clamp-2 italic">"{hl.text}"</p>
                        {hl.note && <p className="opacity-70">{hl.note}</p>}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await removeUnitHighlight(hl.id);
                          setHighlights((prev) => prev.filter((item) => item.id !== hl.id));
                        }}
                        aria-label="Remover destaque"
                        className="opacity-60 hover:opacity-100 text-[#B11C43] shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {volumes.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider opacity-60 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5" />
                  <span>Volumes</span>
                </p>
                <div className="space-y-1">
                  {volumes.map((v) => {
                    const done = completedUnitIds.includes(v.volumeId);
                    return (
                      <button
                        key={v.volumeId}
                        type="button"
                        onClick={() => {
                          switchActiveUnit({ type: 'volume', item: v });
                          setDrawerOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 cursor-pointer ${
                          activeUnit.type === 'volume' &&
                          (activeUnit.item as BookVolume).volumeId === v.volumeId
                            ? 'bg-[#B11C43] text-white'
                            : 'hover:bg-black/5 dark:hover:bg-white/10'
                        }`}
                      >
                        <span className="truncate">{v.title}</span>
                        {done && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {chapters.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider opacity-60 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Capítulos</span>
                </p>
                <div className="space-y-1">
                  {chapters.map((c) => {
                    const done = completedUnitIds.includes(c.chapterId);
                    return (
                      <button
                        key={c.chapterId}
                        type="button"
                        onClick={() => {
                          switchActiveUnit({ type: 'chapter', item: c });
                          setDrawerOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 cursor-pointer ${
                          activeUnit.type === 'chapter' &&
                          (activeUnit.item as BookChapter).chapterId === c.chapterId
                            ? 'bg-[#0EA5A4] text-white'
                            : 'hover:bg-black/5 dark:hover:bg-white/10'
                        }`}
                      >
                        <span className="truncate">{c.title}</span>
                        {done && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {bookmarks.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider opacity-60">
                  Marcadores ({bookmarks.length})
                </p>
                <ul className="space-y-1 text-xs opacity-80">
                  {bookmarks.map((bm, i) => (
                    <li key={i} className="truncate py-1 border-b border-black/5 dark:border-white/5">
                      {bm}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        )}

        {/* Viewport Reader Canvas */}
        <div
          ref={scrollContainerRef}
          onClick={handleCanvasAreaTap}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onScroll={(e) => {
            if (readingMode === 'rolagem' && !isNovelChat) {
              const el = e.currentTarget;
              setScrollOffset(el.scrollTop);
              const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
              const approxPage = Math.max(
                1,
                Math.min(totalPages, Math.round((el.scrollTop / maxScroll) * (totalPages - 1)) + 1)
              );
              setCurrentPage(approxPage);
            }
          }}
          style={{ filter: `brightness(${brightness}%)` }}
          className={`flex-1 overflow-y-auto cursor-pointer select-text ${
            isImageStrip && readingMode === 'rolagem' ? 'px-0 sm:px-6 py-0 sm:py-4' : 'px-4 sm:px-8 py-6'
          }`}
        >
          {/* MODE A: NOVELCHAT INTERACTIVE BUBBLES */}
          {isNovelChat ? (
            <div className="max-w-xl mx-auto space-y-3 pb-16">
              <div className="text-center pb-3 border-b border-black/10 dark:border-white/10">
                <p className="text-xs font-bold text-[#0EA5A4] flex items-center justify-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>NovelChat Interativo · {activeUnit.item.title}</span>
                </p>
                <p className="text-[11px] opacity-65 mt-0.5">
                  Toque na tela ou aperte Espaço para revelar a próxima mensagem
                </p>
              </div>

              {visibleChatMessages.map((msg) => {
                if (msg.side === 'narrator') {
                  return (
                    <div
                      key={msg.id}
                      className="mx-auto max-w-md text-center px-4 py-2.5 rounded-2xl bg-black/10 dark:bg-white/10 text-xs italic opacity-90 leading-relaxed"
                    >
                      {msg.text}
                    </div>
                  );
                }

                const isRight = msg.side === 'right';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isRight ? 'items-end' : 'items-start'}`}
                  >
                    <span
                      className="text-[11px] font-bold mb-1 px-1"
                      style={{ color: msg.avatarColor || (isRight ? '#0EA5A4' : '#FF5C82') }}
                    >
                      {msg.sender}
                    </span>
                    <div
                      style={
                        isRight
                          ? { backgroundColor: msg.avatarColor || '#0EA5A4', color: '#FFFFFF' }
                          : undefined
                      }
                      className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-sm ${
                        isRight
                          ? 'rounded-tr-sm'
                          : nightMode
                            ? 'bg-[#1A2232] text-slate-100 rounded-tl-sm border border-slate-700/60'
                            : 'bg-white text-slate-900 rounded-tl-sm border border-slate-200'
                      }`}
                    >
                      {msg.text}
                    </div>
                  </div>
                );
              })}

              <div ref={chatEndRef} />

              {!showAllChat && currentPage < totalPages && (
                <div className="pt-4 flex justify-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCurrentPage((p) => Math.min(totalPages, p + 1));
                    }}
                    className="min-h-[42px] px-6 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold shadow cursor-pointer"
                  >
                    Toque para continuar ({currentPage}/{totalPages})
                  </button>
                </div>
              )}

              {(showAllChat || currentPage >= totalPages) && (nextVolume || nextChapter) && (
                <div className="pt-6 flex justify-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleNextUnit();
                    }}
                    className="min-h-[44px] px-6 rounded-2xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-sm font-semibold shadow-sm cursor-pointer"
                  >
                    {nextVolume
                      ? `Próximo volume: ${nextVolume.title}`
                      : `Próximo episódio: ${nextChapter?.title}`}
                  </button>
                </div>
              )}
            </div>
          ) : isImageStrip ? (
            /* MODE B: MANGÁ / MANHWA / WEBTOON / HQ IMAGE READER */
            readingMode === 'rolagem' ? (
              /* Zero-gap Webtoon Vertical Continuous Strip */
              <div
                style={{ width: zoom > 1 ? `${Math.min(100 * zoom, 220)}%` : undefined }}
                className="mx-auto max-w-2xl flex flex-col items-center space-y-0"
              >
                {imageUrls.map((url, idx) => (
                  <img
                    key={`${url}_${idx}`}
                    src={url}
                    alt={`Página ${idx + 1}`}
                    loading={idx < 3 ? 'eager' : 'lazy'}
                    className="w-full h-auto block select-none"
                  />
                ))}
                {(nextVolume || nextChapter) && (
                  <div className="py-8 flex justify-center">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNextUnit();
                      }}
                      className="min-h-[44px] px-6 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold cursor-pointer"
                    >
                      {nextVolume
                        ? `Próximo volume: ${nextVolume.title}`
                        : `Próximo capítulo: ${nextChapter?.title}`}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* Paged Mangá (RTL) / HQ (LTR) + Optional Double-Page Spread */
              <div className={`max-w-5xl mx-auto ${pageTransitionClass}`}>
                {doublePage && secondPageNumber ? (
                  <div
                    className={`grid grid-cols-1 md:grid-cols-2 gap-2 items-start justify-center ${
                      isRtl ? 'direction-rtl' : ''
                    }`}
                  >
                    {isRtl ? (
                      <>
                        <img
                          src={imageUrls[secondPageNumber - 1]}
                          alt={`Página ${secondPageNumber}`}
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                          className="w-full h-auto rounded-lg shadow-md mx-auto block"
                        />
                        <img
                          src={imageUrls[currentPage - 1]}
                          alt={`Página ${currentPage}`}
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                          className="w-full h-auto rounded-lg shadow-md mx-auto block"
                        />
                      </>
                    ) : (
                      <>
                        <img
                          src={imageUrls[currentPage - 1]}
                          alt={`Página ${currentPage}`}
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                          className="w-full h-auto rounded-lg shadow-md mx-auto block"
                        />
                        <img
                          src={imageUrls[secondPageNumber - 1]}
                          alt={`Página ${secondPageNumber}`}
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                          className="w-full h-auto rounded-lg shadow-md mx-auto block"
                        />
                      </>
                    )}
                  </div>
                ) : (
                  <img
                    src={imageUrls[currentPage - 1]}
                    alt={`Página ${currentPage}`}
                    style={{
                      transform: `scale(${zoom})`,
                      transformOrigin: 'top center',
                    }}
                    className={`${fitWidth ? 'w-full max-w-3xl' : 'max-h-[80vh] w-auto'} h-auto mx-auto rounded-lg shadow-md block`}
                  />
                )}

                {currentPage >= totalPages && (nextVolume || nextChapter) && (
                  <div className="mt-6 flex justify-center">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNextUnit();
                      }}
                      className="min-h-[44px] px-6 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold shadow-sm cursor-pointer"
                    >
                      {nextVolume
                        ? `Próximo volume: ${nextVolume.title}`
                        : `Próximo capítulo: ${nextChapter?.title}`}
                    </button>
                  </div>
                )}
              </div>
            )
          ) : readingMode === 'pagina' ? (
            /* MODE C1: PAGED PDF OR BOOK TEXT */
            <div className={`${widthContainerClass} mx-auto ${pageTransitionClass}`}>
              {pdfDoc ? (
                doublePage && secondPageNumber ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {isRtl ? (
                      <>
                        <PdfPageCanvas
                          pdfDoc={pdfDoc}
                          pageNumber={secondPageNumber}
                          zoom={zoom * 0.8}
                          fitWidthPx={fitWidth ? containerWidth / 2 : null}
                        />
                        <PdfPageCanvas
                          pdfDoc={pdfDoc}
                          pageNumber={currentPage}
                          zoom={zoom * 0.8}
                          fitWidthPx={fitWidth ? containerWidth / 2 : null}
                        />
                      </>
                    ) : (
                      <>
                        <PdfPageCanvas
                          pdfDoc={pdfDoc}
                          pageNumber={currentPage}
                          zoom={zoom * 0.8}
                          fitWidthPx={fitWidth ? containerWidth / 2 : null}
                        />
                        <PdfPageCanvas
                          pdfDoc={pdfDoc}
                          pageNumber={secondPageNumber}
                          zoom={zoom * 0.8}
                          fitWidthPx={fitWidth ? containerWidth / 2 : null}
                        />
                      </>
                    )}
                  </div>
                ) : (
                  <PdfPageCanvas
                    pdfDoc={pdfDoc}
                    pageNumber={currentPage}
                    zoom={zoom}
                    fitWidthPx={fitWidth ? containerWidth : null}
                  />
                )
              ) : (
                <div
                  style={{
                    transform: `scale(${zoom})`,
                    transformOrigin: 'top center',
                    fontSize: `${(17 * fontScale) / 100}px`,
                    lineHeight,
                  }}
                  className={`rounded-2xl p-8 sm:p-12 shadow-lg whitespace-pre-line ${fontClass} ${bookCardPaperClass}`}
                >
                  <div className="text-xs font-mono-nums opacity-50 mb-6 flex justify-between">
                    <span>{activeUnit.item.title}</span>
                    <span>
                      Página {currentPage} de {totalPages}
                    </span>
                  </div>
                  {textPages[(currentPage - 1) % textPages.length]}
                </div>
              )}

              {currentPage >= totalPages && (nextVolume || nextChapter) && (
                <div className="mt-6 flex justify-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleNextUnit();
                    }}
                    className="min-h-[44px] px-6 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold shadow-sm cursor-pointer"
                  >
                    {nextVolume
                      ? `Próximo volume: ${nextVolume.title}`
                      : `Próximo capítulo: ${nextChapter?.title}`}
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* MODE C2: CONTINUOUS SCROLL PDF OR BOOK TEXT */
            <div className={`${widthContainerClass} mx-auto space-y-6`}>
              {pdfDoc
                ? Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                    <VirtualPdfPage
                      key={pageNum}
                      pdfDoc={pdfDoc}
                      pageNumber={pageNum}
                      zoom={zoom}
                      fitWidthPx={fitWidth ? containerWidth : null}
                    />
                  ))
                : Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                    <div
                      key={pageNum}
                      style={{
                        fontSize: `${(17 * fontScale) / 100}px`,
                        lineHeight,
                      }}
                      className={`rounded-2xl p-8 sm:p-12 shadow-sm whitespace-pre-line ${fontClass} ${bookCardPaperClass}`}
                    >
                      <p className="text-[11px] font-mono-nums opacity-50 mb-4">
                        Página {pageNum} de {totalPages}
                      </p>
                      {textPages[(pageNum - 1) % textPages.length]}
                    </div>
                  ))}

              <div className="py-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCommentsOpen(true);
                  }}
                  className="min-h-[44px] px-5 rounded-2xl bg-black/10 dark:bg-white/10 hover:bg-[#0EA5A4] hover:text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Comentar neste capítulo/vol. ({bookComments.length})</span>
                </button>

                {(nextVolume || nextChapter) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleNextUnit();
                    }}
                    className="min-h-[44px] px-6 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold cursor-pointer"
                  >
                    {nextVolume
                      ? `Próximo volume: ${nextVolume.title}`
                      : `Próximo capítulo: ${nextChapter?.title}`}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* In-Reader Chapter/Volume Comments Drawer */}
      {commentsOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex justify-end"
          onClick={() => setCommentsOpen(false)}
        >
          <section
            onClick={(e) => e.stopPropagation()}
            aria-label="Comentários do capítulo ou volume"
            className="w-full max-w-lg h-full bg-white dark:bg-[#141A24] text-[#1E2028] dark:text-slate-100 border-l border-[#EAE4F7] dark:border-slate-800 flex flex-col shadow-2xl"
          >
            <header className="px-5 py-4 border-b border-[#EAE4F7] dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-[#B11C43] dark:text-[#FF5C82] truncate">
                  {book.title}
                </p>
                <h2 className="font-display text-sm font-bold truncate">
                  {activeUnit.item.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setCommentsOpen(false)}
                aria-label="Fechar comentários"
                className="min-h-[38px] min-w-[38px] rounded-xl bg-[#F3EFFB] dark:bg-slate-800 flex items-center justify-center text-[#575368] dark:text-slate-300 hover:text-[#B11C43] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="flex-1 overflow-y-auto p-5">
              <BookCommentsPanel
                compact
                bookId={book.bookId}
                userId={authUser.uid}
                profile={profile}
                isRootAdmin={isRootAdmin}
                activeUnitId={unitId}
                activeUnitTitle={activeUnit.item.title}
                externalComments={bookComments}
              />
            </div>
          </section>
        </div>
      )}

      {/* Bottom Immersive Scrubber */}
      <footer
        className={`relative z-30 px-4 sm:px-6 py-3 border-t flex items-center justify-between gap-4 transition-all duration-200 ${
          nightMode
            ? 'bg-[#111827]/95 border-slate-800 text-slate-100'
            : paperTheme === 'sepia'
              ? 'bg-[#EFE4CC]/95 border-[#DFCFAF] text-[#3B2E1E]'
              : 'bg-white/95 border-slate-200 text-slate-900'
        } ${hudVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-full pointer-events-none'}`}
      >
        <button
          type="button"
          disabled={isRtl ? currentPage >= totalPages : currentPage <= 1}
          onClick={isRtl ? goForward : goBackward}
          className="min-h-[40px] px-3 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-semibold flex items-center gap-1 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
          <span>{isRtl ? 'Próxima' : 'Anterior'}</span>
        </button>

        <div className="flex-1 max-w-md flex items-center gap-3">
          <input
            type="range"
            min={1}
            max={totalPages}
            value={currentPage}
            onChange={(e) => setCurrentPage(Number(e.target.value))}
            aria-label="Progresso de leitura"
            className="flex-1 accent-[#0EA5A4]"
          />
          <span className="font-mono-nums text-xs font-semibold text-[#0EA5A4] whitespace-nowrap">
            {currentPage}/{totalPages} ({percent}%)
          </span>
        </div>

        <button
          type="button"
          disabled={isRtl ? currentPage <= 1 : currentPage >= totalPages}
          onClick={isRtl ? goBackward : goForward}
          className="min-h-[40px] px-3 rounded-xl bg-[#B11C43] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>{isRtl ? 'Anterior' : 'Próxima'}</span>
          <ChevronRight className="w-4 h-4" />
        </button>
      </footer>
    </div>
  );
}
