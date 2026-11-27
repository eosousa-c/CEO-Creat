import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import type { DocumentSnapshot } from 'firebase/firestore';
import {
  Bell,
  BookOpen,
  Feather,
  Heart,
  Home,
  LayoutGrid,
  Library,
  List,
  LockKeyhole,
  MessageSquare,
  Moon,
  Power,
  RefreshCw,
  Search,
  Shield,
  Sun,
  User as UserIcon,
  WifiOff,
  X,
} from 'lucide-react';
import { SEED_BOOKS } from '../data/seedBooks';
import { trackAnalyticsEvent } from '../firebase';
import { updateAdminSiteStatus } from '../services/apiV1Client';
import {
  fetchActiveGenres,
  fetchAuthorBooks,
  fetchBooksPage,
  fetchBookUnits,
  flushPendingReadProgress,
  incrementBookReads,
  markNotificationRead,
  normalizeSearchText,
  processDueSchedules,
  readLocalProgressBuffer,
  scoreBookSearchMatch,
  searchBooksInCatalog,
  seedInitialLibraryIfEmpty,
  subscribeAdminStatus,
  subscribeLocalProgress,
  subscribeNotifications,
  subscribeReadProgress,
  subscribeSyncStatus,
  updateUserProfileFields,
} from '../services/pocketStoryService';
import {
  DEFAULT_GENRES,
  WORK_TYPE_LABELS,
  type AppNotification,
  type Book,
  type BookChapter,
  type BookVolume,
  type ReadProgress,
  type SiteStatusInfo,
  type SubscriptionEntitlement,
  type UserProfile,
  type WorkType,
} from '../types';
import { AdminView } from './AdminView';
import { BookDetailModal } from './BookDetailModal';
import { BookshelfSection } from './BookshelfSection';
import { BrandLogo } from './BrandMark';
import { CommunityServerView } from './CommunityServerView';
import { BookCover } from './CoverArtwork';
import { ProfileView } from './ProfileView';
import { PublisherView } from './PublisherView';
import { ReaderModal } from './ReaderModal';
import { SupportActionIcons } from './SupportActionIcons';

type NavTab = 'inicio' | 'biblioteca' | 'publicar' | 'servidor' | 'perfil' | 'admin';
type LibraryFilter = 'todos' | 'completa' | 'em_andamento' | 'favoritos';
type LibrarySort = 'recentes' | 'mais_lidos' | 'alfabetica';
type LibraryViewMode = 'estante' | 'lista';

function toEpochMs(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const rec = value as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === 'function') return rec.toMillis();
    if (typeof rec.seconds === 'number') return rec.seconds * 1000;
  }
  return 0;
}

interface DashboardProps {
  authUser: User;
  profile: UserProfile;
  entitlement: SubscriptionEntitlement | null;
  darkMode: boolean;
  siteStatus: SiteStatusInfo;
  onSiteStatusChange: (next: SiteStatusInfo) => void;
  onRefreshSiteStatus: () => Promise<void> | void;
  onToggleDarkMode: () => void;
  onProfileUpdated: (updates: Partial<UserProfile>) => void;
  onEntitlementUpdated: (next: SubscriptionEntitlement) => void;
  onLogout: () => Promise<void>;
}

export function Dashboard({
  authUser,
  profile,
  entitlement,
  darkMode,
  siteStatus,
  onSiteStatusChange,
  onRefreshSiteStatus,
  onToggleDarkMode,
  onProfileUpdated,
  onLogout,
}: DashboardProps) {
  const [adminState, setAdminState] = useState<{ isAdmin: boolean; isRootAdmin: boolean }>({
    isAdmin: Boolean(entitlement?.isAdmin),
    isRootAdmin: Boolean(entitlement?.isRootAdmin),
  });

  useEffect(() => {
    const unsub = subscribeAdminStatus(authUser, setAdminState);
    return () => unsub();
  }, [authUser]);

  const isAdmin = adminState.isAdmin;
  const isRootAdmin = adminState.isRootAdmin;
  const [reopeningSite, setReopeningSite] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('inicio');
  const [myShelfFilter, setMyShelfFilter] = useState<'todas' | 'em_leitura' | 'favoritos'>('todas');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('todos');
  const [selectedWorkType, setSelectedWorkType] = useState<WorkType | 'todos'>('todos');
  const [librarySort, setLibrarySort] = useState<LibrarySort>('recentes');
  const [libraryViewMode, setLibraryViewMode] = useState<LibraryViewMode>('estante');
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [availableGenres, setAvailableGenres] = useState<string[]>([...DEFAULT_GENRES]);
  const [searchQuery, setSearchQuery] = useState('');
  const [remoteSearchBooks, setRemoteSearchBooks] = useState<Book[]>([]);
  const [searchingCatalog, setSearchingCatalog] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);

  const [catalog, setCatalog] = useState<Book[]>([]);
  const [myBooks, setMyBooks] = useState<Book[]>([]);
  const myBooksRef = React.useRef<Book[]>([]);
  myBooksRef.current = myBooks;
  const [lastCursor, setLastCursor] = useState<DocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [progressMap, setProgressMap] = useState<Record<string, ReadProgress>>(() =>
    readLocalProgressBuffer(authUser.uid)
  );
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);

  const [detailBook, setDetailBook] = useState<Book | null>(null);
  const [detailFocusComments, setDetailFocusComments] = useState(false);
  const [readerState, setReaderState] = useState<{
    book: Book;
    unit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume };
    volumes: BookVolume[];
    chapters: BookChapter[];
  } | null>(null);

  useEffect(() => {
    let active = true;

    async function load() {
      setLoadingCatalog(true);
      try {
        await seedInitialLibraryIfEmpty(authUser).catch(() => undefined);
        const [page, mine, genres] = await Promise.all([
          fetchBooksPage(null, isRootAdmin),
          fetchAuthorBooks(authUser.uid),
          fetchActiveGenres(),
        ]);
        if (!active) return;
        setCatalog(page.items);
        setLastCursor(page.lastCursor);
        setHasMore(page.hasMore);
        setMyBooks(mine);
        setAvailableGenres(genres);

        const publishedNow = await processDueSchedules(authUser, mine).catch(() => 0);
        if (publishedNow > 0 && active) {
          const refreshed = await fetchBooksPage(null, isRootAdmin);
          if (active) setCatalog(refreshed.items);
        }
      } catch {
        if (!active) return;
        setCatalog((prev) =>
          prev.length > 0
            ? prev
            : SEED_BOOKS.map((b) => ({
                ...b.book,
                authorId: authUser.uid,
              }))
        );
      } finally {
        if (active) setLoadingCatalog(false);
      }
    }

    load();
    flushPendingReadProgress(authUser.uid).catch(() => 0);

    const handleReconnectSync = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const synced = await flushPendingReadProgress(authUser.uid).catch(() => 0);
      if (synced > 0 && active) {
        setSyncNotice(`${synced} leitura${synced > 1 ? 's' : ''} sincronizada${synced > 1 ? 's' : ''}`);
        setTimeout(() => {
          if (active) setSyncNotice(null);
        }, 3500);
      }
      const refreshed = await fetchBooksPage(null, isRootAdmin).catch(() => null);
      if (refreshed && active) {
        setCatalog(refreshed.items);
        setLastCursor(refreshed.lastCursor);
        setHasMore(refreshed.hasMore);
      }
      const publishedNow = await processDueSchedules(authUser, myBooksRef.current).catch(() => 0);
      if (publishedNow > 0 && active) {
        const refreshedAfterSchedule = await fetchBooksPage(null, isRootAdmin).catch(() => null);
        if (refreshedAfterSchedule && active) setCatalog(refreshedAfterSchedule.items);
      }
    };

    window.addEventListener('online', handleReconnectSync);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleReconnectSync();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    setProgressMap(readLocalProgressBuffer(authUser.uid));
    const unsubLocalProgress = subscribeLocalProgress(authUser.uid, (localMap) => {
      setProgressMap((prev) => ({ ...prev, ...localMap }));
    });
    const unsubProgress = subscribeReadProgress(authUser.uid, (mergedMap) => {
      setProgressMap(mergedMap);
    });
    const unsubSync = subscribeSyncStatus(authUser.uid, setPendingSyncCount);
    const unsubNotifs = subscribeNotifications(authUser.uid, setNotifications);
    const scheduleTimer = setInterval(() => {
      processDueSchedules(authUser, myBooksRef.current).catch(() => undefined);
    }, 60_000);

    return () => {
      active = false;
      clearInterval(scheduleTimer);
      window.removeEventListener('online', handleReconnectSync);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubLocalProgress();
      unsubProgress();
      unsubSync();
      unsubNotifs();
    };
  }, [authUser, isRootAdmin]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      setMobileSearchOpen(true);
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const normalized = normalizeSearchText(searchQuery);
    if (!normalized) {
      setRemoteSearchBooks([]);
      setSearchingCatalog(false);
      return;
    }

    let active = true;
    setSearchingCatalog(true);
    const timer = setTimeout(() => {
      searchBooksInCatalog(searchQuery, isRootAdmin)
        .then((matches) => {
          if (active) setRemoteSearchBooks(matches);
        })
        .catch(() => {
          if (active) setRemoteSearchBooks([]);
        })
        .finally(() => {
          if (active) setSearchingCatalog(false);
        });
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, isRootAdmin]);

  const handleLoadMore = async () => {
    if (!hasMore || loadingMore || !lastCursor) return;
    setLoadingMore(true);
    try {
      const next = await fetchBooksPage(lastCursor, isRootAdmin);
      setCatalog((prev) => {
        const seen = new Set(prev.map((b) => b.bookId));
        const merged = [...prev];
        next.items.forEach((b) => {
          if (!seen.has(b.bookId)) merged.push(b);
        });
        return merged;
      });
      setLastCursor(next.lastCursor);
      setHasMore(next.hasMore);
    } finally {
      setLoadingMore(false);
    }
  };

  const openBookDetails = (book: Book, focusComments = false) => {
    setDetailFocusComments(focusComments);
    setDetailBook(book);
  };

  const openReaderWithReadTracking = (
    book: Book,
    unit: { type: 'chapter' | 'volume'; item: BookChapter | BookVolume },
    volumes: BookVolume[],
    chapters: BookChapter[]
  ) => {
    setReaderState({ book, unit, volumes, chapters });
    incrementBookReads(book.bookId);
    trackAnalyticsEvent('select_content', {
      content_type: unit.type,
      item_id: book.bookId,
    });
    setCatalog((prev) =>
      prev.map((b) =>
        b.bookId === book.bookId ? { ...b, readsCount: (b.readsCount || 0) + 1 } : b
      )
    );
  };

  const handleContinueBookDirectly = async (book: Book) => {
    const units = await fetchBookUnits(book.bookId);
    const publishedVols = units.volumes.filter((v) => v.publishStatus === 'publicado');
    const publishedChs = units.chapters.filter((c) => c.publishStatus === 'publicado');
    const prog = progressMap[book.bookId];

    if (prog?.volumeId) {
      const v = publishedVols.find((item) => item.volumeId === prog.volumeId);
      if (v) {
        openReaderWithReadTracking(book, { type: 'volume', item: v }, publishedVols, publishedChs);
        return;
      }
    }

    if (prog?.chapterId) {
      const c = publishedChs.find((item) => item.chapterId === prog.chapterId);
      if (c) {
        openReaderWithReadTracking(book, { type: 'chapter', item: c }, publishedVols, publishedChs);
        return;
      }
    }

    if (publishedVols.length > 0) {
      openReaderWithReadTracking(
        book,
        { type: 'volume', item: publishedVols[0] },
        publishedVols,
        publishedChs
      );
    } else if (publishedChs.length > 0) {
      openReaderWithReadTracking(
        book,
        { type: 'chapter', item: publishedChs[0] },
        publishedVols,
        publishedChs
      );
    } else {
      openBookDetails(book, false);
    }
  };

  const handleToggleGenreFilter = (genre: string) => {
    setSelectedGenres((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]
    );
  };

  const handleToggleFollowBook = async (bookId: string) => {
    const current = profile.followedBookIds || [];
    const next = current.includes(bookId)
      ? current.filter((id) => id !== bookId)
      : [...current, bookId];
    await updateUserProfileFields(profile.uid, { followedBookIds: next });
    onProfileUpdated({ followedBookIds: next });
  };

  const searchableBookPool = useMemo(() => {
    const byId = new Map<string, Book>();
    catalog.forEach((b) => byId.set(b.bookId, b));
    myBooks.forEach((b) => {
      if ((b.moderationStatus === 'aprovado' || isRootAdmin || b.authorId === authUser.uid) && !byId.has(b.bookId)) {
        byId.set(b.bookId, b);
      }
    });
    remoteSearchBooks.forEach((b) => {
      if (!byId.has(b.bookId)) byId.set(b.bookId, b);
    });
    return Array.from(byId.values());
  }, [catalog, myBooks, remoteSearchBooks, isRootAdmin, authUser.uid]);

  const normalizedSearchQuery = normalizeSearchText(searchQuery);

  const dashboardSearchResults = useMemo(() => {
    if (!normalizedSearchQuery) return [];
    return searchableBookPool
      .map((book) => ({
        book,
        score: scoreBookSearchMatch(book, normalizedSearchQuery),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return (b.book.readsCount || 0) - (a.book.readsCount || 0);
      })
      .map((entry) => entry.book);
  }, [searchableBookPool, normalizedSearchQuery]);

  const filteredBooks = useMemo(() => {
    const sourcePool = normalizedSearchQuery ? searchableBookPool : catalog;
    const list = sourcePool.filter((book) => {
      if (libraryFilter === 'completa' && book.bookStatus !== 'completa') return false;
      if (libraryFilter === 'em_andamento' && book.bookStatus !== 'em_andamento')
        return false;
      if (libraryFilter === 'favoritos' && !progressMap[book.bookId]?.favorite)
        return false;

      if (selectedWorkType !== 'todos') {
        const resolvedType = book.workType || 'manga';
        if (resolvedType !== selectedWorkType) return false;
      }

      if (selectedGenres.length > 0) {
        const hasAll = selectedGenres.every((g) => book.genres.includes(g));
        if (!hasAll) return false;
      }

      if (normalizedSearchQuery) {
        return scoreBookSearchMatch(book, normalizedSearchQuery) > 0;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (normalizedSearchQuery) {
        const scoreDiff =
          scoreBookSearchMatch(b, normalizedSearchQuery) -
          scoreBookSearchMatch(a, normalizedSearchQuery);
        if (scoreDiff !== 0) return scoreDiff;
      }
      if (librarySort === 'mais_lidos') {
        return (b.readsCount || 0) - (a.readsCount || 0);
      }
      if (librarySort === 'alfabetica') {
        return a.title.localeCompare(b.title, 'pt-BR');
      }
      return toEpochMs(b.updatedAt || b.createdAt) - toEpochMs(a.updatedAt || a.createdAt);
    });
  }, [
    catalog,
    searchableBookPool,
    libraryFilter,
    selectedWorkType,
    librarySort,
    selectedGenres,
    normalizedSearchQuery,
    progressMap,
  ]);

  const continueReadingBooks = useMemo(() => {
    const started = catalog
      .filter((b) => Boolean(progressMap[b.bookId]))
      .sort(
        (a, b) =>
          toEpochMs(progressMap[b.bookId]?.lastReadAt) -
          toEpochMs(progressMap[a.bookId]?.lastReadAt)
      );
    return started.length > 0 ? started : catalog.slice(0, 3);
  }, [catalog, progressMap]);

  const myShelfAllBooks = useMemo(() => {
    const byId = new Map<string, Book>();
    [...catalog, ...myBooks].forEach((b) => {
      if (!byId.has(b.bookId)) byId.set(b.bookId, b);
    });
    return Array.from(byId.values())
      .filter((b) => {
        const prog = progressMap[b.bookId];
        return Boolean(prog && (prog.favorite || prog.percent > 0 || prog.currentPage >= 1));
      })
      .sort((a, b) => {
        const favDiff =
          Number(Boolean(progressMap[b.bookId]?.favorite)) -
          Number(Boolean(progressMap[a.bookId]?.favorite));
        if (favDiff !== 0) return favDiff;
        return (
          toEpochMs(progressMap[b.bookId]?.lastReadAt) -
          toEpochMs(progressMap[a.bookId]?.lastReadAt)
        );
      });
  }, [catalog, myBooks, progressMap]);

  const myShelfBooks = useMemo(() => {
    if (myShelfFilter === 'favoritos') {
      return myShelfAllBooks.filter((b) => Boolean(progressMap[b.bookId]?.favorite));
    }
    if (myShelfFilter === 'em_leitura') {
      return myShelfAllBooks.filter((b) => {
        const p = progressMap[b.bookId];
        return Boolean(p && (p.percent > 0 || p.volumeId || p.chapterId));
      });
    }
    return myShelfAllBooks;
  }, [myShelfAllBooks, myShelfFilter, progressMap]);

  const recommendedBooks = useMemo(() => {
    const favs = profile.favoriteGenres || [];
    if (favs.length === 0) return catalog;
    return [...catalog].sort((a, b) => {
      const scoreA = a.genres.filter((g) => favs.includes(g)).length;
      const scoreB = b.genres.filter((g) => favs.includes(g)).length;
      return scoreB - scoreA;
    });
  }, [catalog, profile.favoriteGenres]);

  const unreadNotifsCount = notifications.filter((n) => !n.read).length;
  const firstName = profile.displayName.split(' ')[0] || 'Leitor';

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'inicio', label: 'Início', icon: <Home className="w-5 h-5" /> },
    { id: 'biblioteca', label: 'Biblioteca', icon: <Library className="w-5 h-5" /> },
    { id: 'publicar', label: 'Publicar', icon: <Feather className="w-5 h-5" /> },
    { id: 'servidor', label: 'Servidor', icon: <MessageSquare className="w-5 h-5" /> },
    { id: 'perfil', label: 'Perfil', icon: <UserIcon className="w-5 h-5" /> },
    ...(isRootAdmin
      ? [{ id: 'admin' as NavTab, label: 'Admin', icon: <Shield className="w-5 h-5" /> }]
      : []),
  ];

  const handleReopenSite = async () => {
    setReopeningSite(true);
    try {
      const updated = await updateAdminSiteStatus({ isClosed: false });
      onSiteStatusChange(updated);
    } finally {
      setReopeningSite(false);
    }
  };

  if (siteStatus.isClosed && !isRootAdmin) {
    return (
      <div className="min-h-screen bg-[#FAF8FF] dark:bg-[#0B0F17] text-[#1E2028] dark:text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white dark:bg-[#141A24] rounded-3xl p-8 border border-[#EAE4F7] dark:border-slate-800 shadow-sm text-center space-y-5">
          <div className="flex justify-center">
            <BrandLogo size="sm" />
          </div>
          <div className="w-14 h-14 rounded-2xl bg-[#FFF0F3] dark:bg-[#B11C43]/20 text-[#B11C43] dark:text-[#FF5C82] flex items-center justify-center mx-auto">
            <LockKeyhole className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h1 className="font-serif-editorial text-2xl font-bold text-[#1E2028] dark:text-white">
              Site fechado pelo administrador
            </h1>
            <p className="text-sm text-[#575368] dark:text-slate-300 leading-relaxed">
              {siteStatus.closedMessage ||
                'O KomaFolio está temporariamente em manutenção. Voltamos em breve.'}
            </p>
          </div>
          <div className="flex justify-center">
            <SupportActionIcons />
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => onRefreshSiteStatus()}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Verificar novamente</span>
            </button>
            <button
              type="button"
              onClick={() => onLogout()}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold cursor-pointer"
            >
              Sair da conta
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF8FF] dark:bg-[#0B0F17] text-[#1E2028] dark:text-slate-100 flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white dark:bg-[#141A24] border-r border-[#EAE4F7] dark:border-slate-800/80 px-5 py-6 justify-between z-30">
        <div className="space-y-8">
          <div className="px-2">
            <BrandLogo size="sm" />
          </div>

          <nav className="space-y-1" aria-label="Menu principal">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl text-sm font-semibold flex items-center gap-3 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#B11C43] text-white shadow-sm'
                      : 'text-[#575368] dark:text-slate-300 hover:bg-[#F3EFFB] dark:hover:bg-slate-800/70'
                  }`}
                >
                  {item.icon}
                  <span>{item.id === 'admin' ? 'Administrador' : item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-3 pt-4 border-t border-[#EAE4F7] dark:border-slate-800">
          <SupportActionIcons className="justify-between px-1" />

          <button
            type="button"
            onClick={onToggleDarkMode}
            className="w-full min-h-[40px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800/80 text-xs font-semibold flex items-center justify-between cursor-pointer whitespace-nowrap"
          >
            <span>{darkMode ? 'Tema Claro' : 'Tema Escuro'}</span>
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('perfil')}
            className="w-full p-2 rounded-2xl hover:bg-[#F3EFFB] dark:hover:bg-slate-800/60 flex items-center gap-3 text-left cursor-pointer"
          >
            <div className="w-9 h-9 rounded-xl overflow-hidden bg-[#0EA5A4] text-white font-display font-bold text-sm flex items-center justify-center shrink-0">
              {profile.photoUrl ? (
                <img
                  src={profile.photoUrl}
                  alt={profile.displayName}
                  className="w-full h-full object-cover"
                />
              ) : (
                firstName.charAt(0).toUpperCase()
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold truncate">{profile.displayName}</p>
              <p className="text-[11px] text-[#6B667A] dark:text-slate-400 truncate">
                {isRootAdmin
                  ? 'Admin Principal'
                  : isAdmin
                    ? 'Publicador Grátis'
                    : 'Acesso 100% Grátis'}
              </p>
            </div>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 pb-24 lg:pb-12">
        <header className="sticky top-0 z-20 bg-[#FAF8FF]/92 dark:bg-[#0B0F17]/92 backdrop-blur-md px-5 sm:px-8 py-3.5 border-b border-[#EAE4F7]/60 dark:border-slate-800/50">
          <div className="max-w-5xl mx-auto flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <BrandLogo size="sm" showText={false} className="lg:hidden" />
                <h1 className="font-serif-editorial text-xl sm:text-2xl font-bold text-[#1E2028] dark:text-white truncate">
                  Olá, {firstName}!
                </h1>
              </div>

              {/* Desktop Inline Dashboard Search */}
              <div className="hidden md:block flex-1 max-w-md relative">
                <Search className="w-4 h-4 text-[#847E96] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  inputMode="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && searchQuery) {
                      e.preventDefault();
                      setSearchQuery('');
                    }
                  }}
                  placeholder="Buscar livros, mangás, webtoons ou autores..."
                  aria-label="Buscar obras por título ou autor"
                  className="w-full min-h-[42px] pl-10 pr-16 rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-sm text-[#1E2028] dark:text-slate-100 placeholder:text-[#847E96] focus:outline-none focus:ring-2 focus:ring-[#B11C43]/25 focus:border-[#B11C43]/40 transition-colors"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Limpar busca"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-xl text-[#6B667A] hover:text-[#B11C43] hover:bg-[#F3EFFB] dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : (
                  <kbd className="hidden xl:inline-flex items-center justify-center absolute right-3 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-mono-nums font-semibold text-[#847E96] border border-[#EAE4F7] dark:border-slate-700 rounded-md pointer-events-none">
                    /
                  </kbd>
                )}

                {normalizedSearchQuery.length > 0 &&
                  activeTab !== 'inicio' &&
                  activeTab !== 'biblioteca' && (
                    <div className="absolute left-0 right-0 top-12 bg-white dark:bg-[#141A24] rounded-2xl border border-[#EAE4F7] dark:border-slate-800 shadow-xl p-2 space-y-1 z-40">
                      {dashboardSearchResults.length === 0 ? (
                        <p className="text-xs text-[#6B667A] dark:text-slate-400 px-3 py-3 text-center">
                          {searchingCatalog
                            ? 'Buscando no catálogo...'
                            : `Nenhuma obra encontrada para "${searchQuery.trim()}".`}
                        </p>
                      ) : (
                        <>
                          <div className="max-h-72 overflow-y-auto divide-y divide-[#EAE4F7]/60 dark:divide-slate-800">
                            {dashboardSearchResults.slice(0, 6).map((book) => {
                              const prog = progressMap[book.bookId];
                              return (
                                <button
                                  key={book.bookId}
                                  type="button"
                                  onClick={() => openBookDetails(book, false)}
                                  className="w-full p-2 rounded-xl hover:bg-[#FAF8FF] dark:hover:bg-slate-800/60 flex items-center gap-3 text-left cursor-pointer"
                                >
                                  <BookCover
                                    title={book.title}
                                    authorName={book.authorName}
                                    coverUrl={book.coverUrl}
                                    className="w-9 h-12 rounded-lg shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="font-serif-editorial text-xs font-bold text-[#1E2028] dark:text-white truncate">
                                      {book.title}
                                    </p>
                                    <p className="text-[11px] text-[#6B667A] dark:text-slate-400 truncate">
                                      {book.authorName}
                                      {prog ? ` · ${prog.percent}% lido` : ''}
                                    </p>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveTab('inicio')}
                            className="w-full py-2 text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] hover:underline cursor-pointer"
                          >
                            Ver todos os {dashboardSearchResults.length} resultados
                          </button>
                        </>
                      )}
                    </div>
                  )}
              </div>

              <div className="flex items-center gap-2 shrink-0 relative">
                {pendingSyncCount > 0 && (
                  <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/30">
                    <WifiOff className="w-3.5 h-3.5" />
                    <span>{pendingSyncCount} pendente{pendingSyncCount > 1 ? 's' : ''}</span>
                  </span>
                )}
                {syncNotice && pendingSyncCount === 0 && (
                  <span className="hidden sm:inline-flex items-center text-xs font-semibold text-[#0EA5A4] px-2.5 py-1 rounded-xl bg-teal-50 dark:bg-teal-950/30">
                    {syncNotice}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMobileSearchOpen((prev) => !prev);
                    setTimeout(() => searchInputRef.current?.focus(), 40);
                  }}
                  aria-label="Buscar obras por título ou autor"
                  className={`md:hidden min-h-[44px] min-w-[44px] rounded-2xl border flex items-center justify-center cursor-pointer ${
                    mobileSearchOpen || normalizedSearchQuery
                      ? 'bg-[#B11C43] border-[#B11C43] text-white'
                      : 'bg-white dark:bg-[#141A24] border-[#EAE4F7] dark:border-slate-800 hover:text-[#B11C43]'
                  }`}
                >
                  <Search className="w-5 h-5" />
                </button>

                <SupportActionIcons compact />

                <button
                  type="button"
                  onClick={() => setNotifOpen((o) => !o)}
                  aria-label="Abrir notificações"
                  className="relative min-h-[44px] min-w-[44px] rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 flex items-center justify-center hover:text-[#B11C43] cursor-pointer"
                >
                  <Bell className="w-5 h-5" />
                  {unreadNotifsCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#B11C43] text-white text-[10px] font-mono-nums font-bold flex items-center justify-center">
                      {unreadNotifsCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 top-14 w-80 bg-white dark:bg-[#141A24] rounded-2xl border border-[#EAE4F7] dark:border-slate-800 shadow-xl p-4 space-y-3 z-40">
                    <div className="flex items-center justify-between">
                      <p className="font-display text-sm font-bold">Notificações</p>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-xs text-[#6B667A] hover:text-[#1E2028] dark:hover:text-white cursor-pointer"
                      >
                        Fechar
                      </button>
                    </div>
                    {notifications.length === 0 ? (
                      <p className="text-xs text-[#6B667A] py-4 text-center">
                        Nenhuma notificação nova.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#EAE4F7] dark:divide-slate-800 max-h-72 overflow-y-auto">
                        {notifications.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => markNotificationRead(authUser.uid, n.id)}
                            className={`w-full text-left py-2.5 space-y-0.5 ${
                              n.read ? 'opacity-60' : ''
                            }`}
                          >
                            <p className="text-xs font-semibold">{n.title}</p>
                            <p className="text-[11px] text-[#6B667A] dark:text-slate-400 leading-relaxed">
                              {n.message}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {(mobileSearchOpen ||
              activeTab === 'inicio' ||
              activeTab === 'biblioteca' ||
              normalizedSearchQuery.length > 0) && (
              <div className="md:hidden relative">
                <Search className="w-4 h-4 text-[#847E96] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  inputMode="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && searchQuery) {
                      e.preventDefault();
                      setSearchQuery('');
                    }
                  }}
                  placeholder="Buscar livros, mangás, webtoons ou autores..."
                  aria-label="Buscar obras por título ou autor"
                  className="w-full min-h-[42px] pl-10 pr-10 rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-sm text-[#1E2028] dark:text-slate-100 placeholder:text-[#847E96] focus:outline-none focus:ring-2 focus:ring-[#B11C43]/25"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Limpar busca"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-xl text-[#6B667A] hover:text-[#B11C43] flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="max-w-5xl mx-auto px-5 sm:px-8 pt-4 space-y-8">
          {siteStatus.isClosed && isRootAdmin && (
            <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 text-amber-900 dark:text-amber-200">
                <LockKeyhole className="w-5 h-5 shrink-0" />
                <div>
                  <p className="text-xs font-bold">
                    Site fechado para os visitantes
                  </p>
                  <p className="text-[11px] opacity-90">
                    Apenas você (Admin Principal) está visualizando agora.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={reopeningSite}
                onClick={handleReopenSite}
                className="min-h-[36px] px-4 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-auto"
              >
                <Power className="w-3.5 h-3.5" />
                <span>{reopeningSite ? 'Reabrindo...' : 'Reabrir site agora'}</span>
              </button>
            </div>
          )}

          {/* INÍCIO VIEW */}
          {activeTab === 'inicio' && (
            <div className="space-y-8">
              {normalizedSearchQuery.length > 0 && (
                <section aria-label="Resultados da busca no Dashboard" className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg font-bold flex items-center gap-2">
                        <span>Resultados para "{searchQuery.trim()}"</span>
                        <span className="font-mono-nums text-xs font-semibold text-[#0EA5A4]">
                          ({dashboardSearchResults.length})
                        </span>
                      </h2>
                      <p className="text-xs text-[#6B667A] dark:text-slate-400">
                        {searchingCatalog
                          ? 'Verificando catálogo completo...'
                          : 'Obras encontradas por título ou autor'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setActiveTab('biblioteca')}
                        className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Filtrar no catálogo
                      </button>
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="min-h-[34px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-xs font-semibold text-[#575368] dark:text-slate-300 hover:text-[#B11C43] cursor-pointer whitespace-nowrap"
                      >
                        Limpar busca
                      </button>
                    </div>
                  </div>

                  {dashboardSearchResults.length === 0 ? (
                    <div className="bg-white dark:bg-[#141A24] rounded-3xl p-8 text-center border border-[#EAE4F7] dark:border-slate-800 space-y-3">
                      <Search className="w-7 h-7 text-[#B5AEC8] mx-auto" />
                      <div className="space-y-1">
                        <p className="text-sm font-semibold">
                          Nenhuma obra encontrada para "{searchQuery.trim()}".
                        </p>
                        <p className="text-xs text-[#6B667A] dark:text-slate-400">
                          Tente buscar por outro título ou pelo nome do autor.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="min-h-[38px] px-4 rounded-xl bg-[#B11C43] text-white text-xs font-semibold cursor-pointer"
                      >
                        Mostrar todo o Dashboard
                      </button>
                    </div>
                  ) : (
                    <BookshelfSection
                      userId={authUser.uid}
                      books={dashboardSearchResults}
                      progressMap={progressMap}
                      onOpenDetails={(book) => openBookDetails(book, false)}
                      onQuickRead={(book) => handleContinueBookDirectly(book)}
                    />
                  )}
                </section>
              )}

              {/* Fun, Relaxed, Interactive Hero with Full Uncropped Borderless Image */}
              <section className="rounded-3xl bg-[#B11C43] text-white p-6 sm:p-8 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-6">
                <div className="space-y-3 min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#FFF0F3]">
                    KomaFolio · Mangás, Webtoons, Manhwas, HQs, Livros & NovelChat
                  </p>
                  <h2 className="font-serif-editorial text-2xl sm:text-3xl font-bold leading-tight">
                    Bora maratonar sua próxima história favorita?
                  </h2>
                  <p className="text-sm text-[#FFF0F3]/95 leading-relaxed max-w-xl">
                    Puxe sua cadeira e continue de onde parou! Leia mangás página por página, role webtoons coloridos sem parar, mergulhe em livros e NovelChats interativos, comente nos capítulos, publique suas próprias obras de graça direto do aparelho e encontre a galera no nosso Servidor!
                  </p>
                  <div className="pt-2 flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveTab('biblioteca')}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-white text-[#B11C43] text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      Explorar catálogo
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('publicar')}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Publicar grátis
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('servidor')}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Entrar no Servidor
                    </button>
                  </div>
                </div>

                {/* Full, uncropped, borderless user illustration */}
                <div className="w-44 sm:w-56 shrink-0 self-center">
                  <img
                    src="/assets/aistudio/image_d448b2b5.png"
                    alt="Personagens do KomaFolio"
                    className="w-full h-auto object-contain block"
                  />
                </div>
              </section>

              {/* Minha Estante (Favoritadas e Em Leitura) */}
              <section aria-label="Minha Estante" className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold flex items-center gap-2">
                      <Heart className="w-4 h-4 text-[#B11C43] fill-[#B11C43]" />
                      <span>Minha Estante</span>
                      <span className="font-mono-nums text-xs font-semibold text-[#0EA5A4]">
                        ({myShelfAllBooks.length})
                      </span>
                    </h2>
                    <p className="text-xs text-[#6B667A] dark:text-slate-400">
                      Suas obras favoritadas e leituras em andamento organizadas em cards visuais
                    </p>
                  </div>

                  <div className="inline-flex items-center p-1 rounded-xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 self-start sm:self-auto">
                    {(
                      [
                        { id: 'todas', label: `Todas (${myShelfAllBooks.length})` },
                        { id: 'em_leitura', label: 'Em leitura' },
                        { id: 'favoritos', label: 'Favoritas' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setMyShelfFilter(tab.id)}
                        className={`min-h-[30px] px-3 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                          myShelfFilter === tab.id
                            ? 'bg-[#B11C43] text-white'
                            : 'text-[#575368] dark:text-slate-300 hover:text-[#1E2028] dark:hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {myShelfBooks.length === 0 ? (
                  <div className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-dashed border-[#DCD4EE] dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[#1E2028] dark:text-white">
                        {myShelfAllBooks.length === 0
                          ? 'Sua estante pessoal ainda está vazia.'
                          : 'Nenhuma obra nesta categoria da sua estante.'}
                      </p>
                      <p className="text-xs text-[#6B667A] dark:text-slate-400">
                        {myShelfAllBooks.length === 0
                          ? 'Comece a ler uma história ou toque no coração "Favoritar" na página da obra para guardá-la aqui.'
                          : 'Experimente alternar o filtro acima ou favorite novas obras no catálogo.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('biblioteca')}
                      className="min-h-[38px] px-4 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold cursor-pointer shrink-0 self-start sm:self-auto"
                    >
                      Explorar biblioteca
                    </button>
                  </div>
                ) : (
                  <BookshelfSection
                    userId={authUser.uid}
                    books={myShelfBooks}
                    progressMap={progressMap}
                    onOpenDetails={(book) => openBookDetails(book, false)}
                    onQuickRead={(book) => handleContinueBookDirectly(book)}
                  />
                )}
              </section>

              {/* Continuar lendo */}
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-bold">Continuar lendo</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('biblioteca')}
                    className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Ver biblioteca completa
                  </button>
                </div>

                {loadingCatalog ? (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {[1, 2, 3].map((n) => (
                      <div
                        key={n}
                        className="h-32 rounded-2xl bg-white dark:bg-[#141A24] animate-pulse"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {continueReadingBooks.slice(0, 3).map((book) => {
                      const prog = progressMap[book.bookId];
                      const pct = prog?.percent || 0;
                      return (
                        <article
                          key={book.bookId}
                          className="bg-white dark:bg-[#141A24] rounded-2xl p-4 shadow-[0_2px_12px_rgba(30,32,40,0.04)] border border-[#EAE4F7] dark:border-slate-800 flex items-center gap-4"
                        >
                          <BookCover
                            title={book.title}
                            authorName={book.authorName}
                            coverUrl={book.coverUrl}
                            bookStatus={book.bookStatus}
                            showStatusBadge
                            className="w-20 h-28 rounded-xl"
                          />
                          <div className="min-w-0 flex-1 flex flex-col justify-between h-28">
                            <div>
                              <h3 className="font-serif-editorial text-sm font-bold truncate">
                                {book.title}
                              </h3>
                              <p className="text-xs text-[#6B667A] dark:text-slate-400 truncate mt-0.5">
                                {prog?.unitLabel || book.genres.slice(0, 2).join(' · ')}
                              </p>
                            </div>
                            <div className="space-y-2">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 h-1.5 rounded-full bg-[#F3EFFB] dark:bg-slate-800 overflow-hidden">
                                  <div
                                    style={{ width: `${pct}%` }}
                                    className="h-full rounded-full bg-[#0EA5A4]"
                                  />
                                </div>
                                <span className="font-mono-nums text-[11px] font-semibold text-[#0EA5A4]">
                                  {pct}%
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleContinueBookDirectly(book)}
                                  className="min-h-[34px] px-3 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                                >
                                  {prog ? 'Continuar' : 'Ler obra'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openBookDetails(book, false)}
                                  className="min-h-[34px] px-2.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap"
                                >
                                  Detalhes
                                </button>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Estante de Obras */}
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-lg font-bold">
                      Estante de livros e quadrinhos
                    </h2>
                    <p className="text-xs text-[#6B667A] dark:text-slate-400">
                      Passe o cursor sobre uma capa para expandir os detalhes do volume
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setLibraryViewMode('estante');
                      setActiveTab('biblioteca');
                    }}
                    className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Ver estante completa
                  </button>
                </div>

                {loadingCatalog ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <div
                        key={n}
                        className="aspect-[2/3] rounded-2xl bg-white dark:bg-[#141A24] animate-pulse"
                      />
                    ))}
                  </div>
                ) : (
                  <BookshelfSection
                    userId={authUser.uid}
                    books={recommendedBooks.slice(0, 10)}
                    progressMap={progressMap}
                    onOpenDetails={(book) => openBookDetails(book, false)}
                    onQuickRead={(book) => handleContinueBookDirectly(book)}
                  />
                )}
              </section>
            </div>
          )}

          {/* BIBLIOTECA VIEW */}
          {activeTab === 'biblioteca' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="font-serif-editorial text-2xl sm:text-3xl font-bold">
                  Catálogo de Livros, Mangás, Webtoons e NovelChat
                </h2>
                <div className="flex items-center gap-2 self-start sm:self-auto">
                  <div
                    className="inline-flex items-center p-1 rounded-xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800"
                    role="group"
                    aria-label="Modo de visualização da biblioteca"
                  >
                    <button
                      type="button"
                      onClick={() => setLibraryViewMode('estante')}
                      className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                        libraryViewMode === 'estante'
                          ? 'bg-[#B11C43] text-white'
                          : 'text-[#575368] dark:text-slate-300 hover:text-[#1E2028] dark:hover:text-white'
                      }`}
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      <span>Estante</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setLibraryViewMode('lista')}
                      className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                        libraryViewMode === 'lista'
                          ? 'bg-[#B11C43] text-white'
                          : 'text-[#575368] dark:text-slate-300 hover:text-[#1E2028] dark:hover:text-white'
                      }`}
                    >
                      <List className="w-3.5 h-3.5" />
                      <span>Lista</span>
                    </button>
                  </div>

                  <select
                    value={librarySort}
                    onChange={(e) => setLibrarySort(e.target.value as LibrarySort)}
                    aria-label="Ordenar biblioteca"
                    className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-xs font-semibold"
                  >
                    <option value="recentes">Mais recentes</option>
                    <option value="mais_lidos">Mais lidos</option>
                    <option value="alfabetica">Ordem alfabética (A–Z)</option>
                  </select>
                </div>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-[#847E96] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  inputMode="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar obra por título, autor, gênero ou tag..."
                  className="w-full min-h-[48px] pl-11 pr-10 rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-[#B11C43]/25"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Limpar busca"
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 rounded-xl text-[#6B667A] hover:text-[#B11C43] flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Format Filter Chips */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setSelectedWorkType('todos')}
                  className={`min-h-[34px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedWorkType === 'todos'
                      ? 'bg-[#0EA5A4] text-white'
                      : 'bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-[#575368] dark:text-slate-300'
                  }`}
                >
                  Todos os formatos
                </button>
                {(Object.keys(WORK_TYPE_LABELS) as WorkType[]).map((wt) => (
                  <button
                    key={wt}
                    type="button"
                    onClick={() => setSelectedWorkType(wt)}
                    className={`min-h-[34px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                      selectedWorkType === wt
                        ? 'bg-[#0EA5A4] text-white'
                        : 'bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-[#575368] dark:text-slate-300'
                    }`}
                  >
                    {WORK_TYPE_LABELS[wt]}
                  </button>
                ))}
              </div>

              {/* Status Tabs */}
              <div className="flex items-center gap-5 border-b border-[#EAE4F7] dark:border-slate-800 pb-3 overflow-x-auto no-scrollbar">
                {(
                  [
                    { id: 'todos', label: 'Todos' },
                    { id: 'completa', label: 'Completas' },
                    { id: 'em_andamento', label: 'Em andamento' },
                    { id: 'favoritos', label: 'Favoritos' },
                  ] as Array<{ id: LibraryFilter; label: string }>
                ).map((tab) => {
                  const active = libraryFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setLibraryFilter(tab.id)}
                      className={`min-h-[38px] pb-1 text-sm font-semibold relative whitespace-nowrap shrink-0 cursor-pointer ${
                        active ? 'text-[#1E2028] dark:text-white' : 'text-[#847E96]'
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

              {/* Multi-Genre Combination Filter (MangaToon catalog) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#575368] dark:text-slate-300">
                    Filtrar por gêneros ({availableGenres.length} disponíveis)
                  </span>
                  {selectedGenres.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedGenres([])}
                      className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] cursor-pointer"
                    >
                      Limpar seleção
                    </button>
                  )}
                </div>
                <div className="max-h-36 overflow-y-auto flex flex-wrap gap-1.5 p-2 rounded-2xl bg-white/70 dark:bg-[#141A24]/60 border border-[#EAE4F7] dark:border-slate-800">
                  {availableGenres.map((genre) => {
                    const active = selectedGenres.includes(genre);
                    return (
                      <button
                        key={genre}
                        type="button"
                        onClick={() => handleToggleGenreFilter(genre)}
                        className={`min-h-[32px] px-3 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-[#B11C43] text-white'
                            : 'bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-[#575368] dark:text-slate-300 hover:border-[#B11C43]/40'
                        }`}
                      >
                        {genre}
                      </button>
                    );
                  })}
                </div>
              </div>

              {filteredBooks.length === 0 ? (
                <div className="bg-white dark:bg-[#141A24] rounded-3xl p-10 text-center border border-[#EAE4F7] dark:border-slate-800 space-y-2">
                  <BookOpen className="w-8 h-8 text-[#B5AEC8] mx-auto" />
                  <p className="text-sm font-semibold">
                    Nenhuma obra encontrada para esta combinação de filtros.
                  </p>
                </div>
              ) : libraryViewMode === 'estante' ? (
                <BookshelfSection
                  userId={authUser.uid}
                  books={filteredBooks}
                  progressMap={progressMap}
                  onOpenDetails={(book) => openBookDetails(book, false)}
                  onQuickRead={(book) => handleContinueBookDirectly(book)}
                />
              ) : (
                <div className="space-y-3">
                  {filteredBooks.map((book) => {
                    const prog = progressMap[book.bookId];
                    const pct = prog?.percent || 0;
                    const fav = prog?.favorite || false;
                    return (
                      <article
                        key={book.bookId}
                        className="bg-white dark:bg-[#141A24] rounded-2xl p-4 shadow-[0_2px_12px_rgba(30,32,40,0.04)] border border-[#EAE4F7] dark:border-slate-800 flex items-center gap-4"
                      >
                        <BookCover
                          title={book.title}
                          authorName={book.authorName}
                          coverUrl={book.coverUrl}
                          bookStatus={book.bookStatus}
                          showStatusBadge
                          className="w-16 h-24 sm:w-20 sm:h-28 rounded-xl"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-serif-editorial text-base font-bold truncate">
                              {book.title}
                            </h3>
                            <span className="font-mono-nums text-xs font-semibold text-[#0EA5A4]">
                              {pct}%
                            </span>
                          </div>
                          <p className="text-xs text-[#6B667A] dark:text-slate-400 truncate">
                            {book.workType ? `${WORK_TYPE_LABELS[book.workType]} · ` : ''}
                            {book.authorName}
                            {book.translatorName ? ` · Trad.: ${book.translatorName}` : ''} ·{' '}
                            {book.genres.slice(0, 3).join(' · ')}
                          </p>
                          <p className="text-xs text-[#575368] dark:text-slate-300 line-clamp-1">
                            {book.synopsis}
                          </p>
                          <div className="pt-1 flex items-center gap-3">
                            <div className="flex-1 h-1.5 rounded-full bg-[#F3EFFB] dark:bg-slate-800 overflow-hidden">
                              <div
                                style={{ width: `${pct}%` }}
                                className="h-full rounded-full bg-[#0EA5A4]"
                              />
                            </div>
                            {fav && <Heart className="w-4 h-4 fill-[#B11C43] text-[#B11C43]" />}
                            <button
                              type="button"
                              onClick={() => openBookDetails(book, false)}
                              className="min-h-[36px] px-4 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              Abrir obra
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {hasMore && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    className="min-h-[44px] px-6 rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 text-xs font-semibold cursor-pointer"
                  >
                    {loadingMore ? 'Carregando...' : 'Carregar mais obras'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* PUBLICAR VIEW */}
          {activeTab === 'publicar' && (
            <PublisherView
              authUser={authUser}
              profile={profile}
              entitlement={entitlement}
              isAdmin={isAdmin}
              isRootAdmin={isRootAdmin}
              availableGenres={availableGenres}
              myBooks={myBooks}
              onBookCreated={(book) => {
                if (book.moderationStatus === 'aprovado' || isRootAdmin) {
                  setCatalog((prev) => [book, ...prev]);
                }
                setMyBooks((prev) => [book, ...prev]);
              }}
              onBookUpdated={(bookId, updates) => {
                setCatalog((prev) =>
                  prev.map((b) => (b.bookId === bookId ? { ...b, ...updates } : b))
                );
                setMyBooks((prev) =>
                  prev.map((b) => (b.bookId === bookId ? { ...b, ...updates } : b))
                );
              }}
              onBookDeleted={(bookId) => {
                setCatalog((prev) => prev.filter((b) => b.bookId !== bookId));
                setMyBooks((prev) => prev.filter((b) => b.bookId !== bookId));
              }}
              onQuotaUpdated={(usage) => onProfileUpdated(usage)}
            />
          )}

          {/* SERVIDOR DA COMUNIDADE VIEW */}
          {activeTab === 'servidor' && (
            <CommunityServerView
              profile={profile}
              isAdmin={isRootAdmin}
              isRootAdmin={isRootAdmin}
              onOpenProfileTab={() => setActiveTab('perfil')}
            />
          )}

          {/* PERFIL VIEW */}
          {activeTab === 'perfil' && (
            <ProfileView
              profile={profile}
              entitlement={entitlement}
              isAdmin={isAdmin}
              isRootAdmin={isRootAdmin}
              progressMap={progressMap}
              catalog={catalog}
              darkMode={darkMode}
              onToggleDarkMode={onToggleDarkMode}
              onProfileUpdated={onProfileUpdated}
              onOpenBook={(book) => handleContinueBookDirectly(book)}
              onLogout={onLogout}
            />
          )}

          {/* ADMIN VIEW (exclusivo do Admin Principal) */}
          {activeTab === 'admin' && isRootAdmin && (
            <AdminView
              authUser={authUser}
              isRootAdmin={isRootAdmin}
              availableGenres={availableGenres}
              catalog={catalog}
              siteStatus={siteStatus}
              onSiteStatusChange={onSiteStatusChange}
              onCatalogUpdated={(bookId, updates) =>
                setCatalog((prev) =>
                  prev.map((b) => (b.bookId === bookId ? { ...b, ...updates } : b))
                )
              }
              onCatalogRemoved={(bookId) =>
                setCatalog((prev) => prev.filter((b) => b.bookId !== bookId))
              }
              onGenreAdded={(name) =>
                setAvailableGenres((prev) =>
                  prev.includes(name) ? prev : [...prev, name]
                )
              }
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-[#141A24]/95 backdrop-blur-md border-t border-[#EAE4F7] dark:border-slate-800 px-1 h-16 flex items-center justify-around"
        aria-label="Navegação inferior"
      >
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`min-h-[44px] px-1.5 flex flex-col items-center justify-center gap-0.5 ${
                active ? 'text-[#B11C43] dark:text-[#FF5C82]' : 'text-[#847E96]'
              }`}
            >
              {item.icon}
              <span className="text-[10px] font-semibold whitespace-nowrap">
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Book Detail, Volumes & Comments Modal */}
      {detailBook && (
        <BookDetailModal
          userId={authUser.uid}
          profile={profile}
          isRootAdmin={isRootAdmin}
          availableGenres={availableGenres}
          book={detailBook}
          progress={progressMap[detailBook.bookId]}
          isFollowing={(profile.followedBookIds || []).includes(detailBook.bookId)}
          focusComments={detailFocusComments}
          onToggleFollow={handleToggleFollowBook}
          onBookUpdated={(bookId, updates) => {
            setCatalog((prev) =>
              prev.map((b) => (b.bookId === bookId ? { ...b, ...updates } : b))
            );
            setMyBooks((prev) =>
              prev.map((b) => (b.bookId === bookId ? { ...b, ...updates } : b))
            );
            setDetailBook((prev) =>
              prev && prev.bookId === bookId ? { ...prev, ...updates } : prev
            );
          }}
          onBookDeleted={(bookId) => {
            setCatalog((prev) => prev.filter((b) => b.bookId !== bookId));
            setMyBooks((prev) => prev.filter((b) => b.bookId !== bookId));
            setDetailBook(null);
          }}
          onOpenReader={(book, unit, volumes, chapters) => {
            setDetailBook(null);
            openReaderWithReadTracking(book, unit, volumes, chapters);
          }}
          onClose={() => {
            setDetailFocusComments(false);
            setDetailBook(null);
          }}
        />
      )}

      {/* Immersive Multi-Format Reader */}
      {readerState && (
        <ReaderModal
          authUser={authUser}
          profile={profile}
          isRootAdmin={isRootAdmin}
          book={readerState.book}
          initialUnit={readerState.unit}
          volumes={readerState.volumes}
          chapters={readerState.chapters}
          progress={progressMap[readerState.book.bookId]}
          onClose={() => setReaderState(null)}
        />
      )}
    </div>
  );
}
