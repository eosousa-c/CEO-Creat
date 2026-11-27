import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { SEED_BOOKS } from '../data/seedBooks';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  deleteStoredFileByUrl,
  extractFileIdFromUrl,
} from './chunkedUploadService';
import {
  publishScanChapterRecord,
  syncConnReadingActivity,
} from './apiV1Client';
import {
  fetchSupabaseBooks,
  syncBookToSupabase,
} from './supabaseBooksService';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_GENRES,
  type AdminGrant,
  type AdminLog,
  type AppNotification,
  type Book,
  type BookChapter,
  type BookComment,
  type BookStatus,
  type BookVolume,
  type CommunityChannelId,
  type CommunityMessage,
  type GenreItem,
  type LocalReadProgressEntry,
  type ModerationReport,
  type ModerationStatus,
  type NovelChatMessage,
  type PublicProfile,
  type PublishStatus,
  type ReadProgress,
  type ReadingDirection,
  type ReadingMode,
  type ScheduleFrequency,
  type ServerScheduleJob,
  type UnitReadProgress,
  type UserProfile,
  type UserRole,
  type WorkType,
} from '../types';

export const ADMIN_EMAIL = 'ofsousa02@gmail.com';
export const CATALOG_PAGE_SIZE = 12;

export function isRootAdminEmail(email?: string | null): boolean {
  return Boolean(email && email.toLowerCase() === ADMIN_EMAIL);
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'id';
}

function clampString(value: string, max: number): string {
  return value.trim().slice(0, max);
}

async function getApiAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Autenticação obrigatória para esta ação.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

// Local offline progress buffer so abrupt closures or dropped connections never lose position
const LOCAL_PROGRESS_PREFIX = 'pocket_story_progress_v1_';
const LOCAL_UNIT_PROGRESS_PREFIX = 'komafolio_unit_progress_v1_';
const SYNC_STATUS_EVENT = 'pocket-story-sync-status';
const PROGRESS_UPDATED_EVENT = 'komafolio-progress-updated';

function emitSyncStatus(userId: string): void {
  if (typeof window === 'undefined') return;
  const count = getPendingSyncCount(userId);
  window.dispatchEvent(
    new CustomEvent(SYNC_STATUS_EVENT, { detail: { userId, pendingCount: count } })
  );
}

function emitProgressUpdated(userId: string, progress: LocalReadProgressEntry): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(PROGRESS_UPDATED_EVENT, { detail: { userId, progress } })
  );
}

export function readLocalProgressBuffer(
  userId: string
): Record<string, LocalReadProgressEntry> {
  try {
    const raw = localStorage.getItem(`${LOCAL_PROGRESS_PREFIX}${userId}`);
    return raw ? (JSON.parse(raw) as Record<string, LocalReadProgressEntry>) : {};
  } catch {
    return {};
  }
}

export function writeLocalProgressBuffer(
  userId: string,
  progress: LocalReadProgressEntry
): void {
  try {
    const current = readLocalProgressBuffer(userId);
    current[progress.bookId] = progress;
    localStorage.setItem(`${LOCAL_PROGRESS_PREFIX}${userId}`, JSON.stringify(current));
    emitSyncStatus(userId);
    emitProgressUpdated(userId, progress);
  } catch {
    // Ignore storage quota errors
  }
}

function readAllUnitProgress(userId: string): Record<string, UnitReadProgress> {
  try {
    const raw = localStorage.getItem(`${LOCAL_UNIT_PROGRESS_PREFIX}${userId}`);
    return raw ? (JSON.parse(raw) as Record<string, UnitReadProgress>) : {};
  } catch {
    return {};
  }
}

export function getLocalUnitProgress(
  userId: string,
  bookId: string,
  unitId: string
): UnitReadProgress | null {
  const all = readAllUnitProgress(userId);
  return all[`${bookId}::${unitId}`] || null;
}

export function getBookUnitProgressMap(
  userId: string,
  bookId: string
): Record<string, UnitReadProgress> {
  const all = readAllUnitProgress(userId);
  const prefix = `${bookId}::`;
  const result: Record<string, UnitReadProgress> = {};
  Object.entries(all).forEach(([key, value]) => {
    if (key.startsWith(prefix)) {
      result[value.unitId] = value;
    }
  });
  return result;
}

function writeLocalUnitProgress(userId: string, entry: UnitReadProgress): void {
  try {
    const current = readAllUnitProgress(userId);
    current[`${entry.bookId}::${entry.unitId}`] = entry;
    localStorage.setItem(`${LOCAL_UNIT_PROGRESS_PREFIX}${userId}`, JSON.stringify(current));
  } catch {
    // Ignore storage quota errors
  }
}

export function subscribeLocalProgress(
  userId: string,
  onUpdate: (items: Record<string, LocalReadProgressEntry>) => void
): () => void {
  onUpdate(readLocalProgressBuffer(userId));
  if (typeof window === 'undefined') return () => undefined;
  const onProgress = (ev: Event) => {
    const detail = (ev as CustomEvent<{ userId?: string }>).detail;
    if (!detail || detail.userId === userId) {
      onUpdate(readLocalProgressBuffer(userId));
    }
  };
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === `${LOCAL_PROGRESS_PREFIX}${userId}`) {
      onUpdate(readLocalProgressBuffer(userId));
    }
  };
  window.addEventListener(PROGRESS_UPDATED_EVENT, onProgress);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PROGRESS_UPDATED_EVENT, onProgress);
    window.removeEventListener('storage', onStorage);
  };
}

export function getPendingSyncCount(userId: string): number {
  const current = readLocalProgressBuffer(userId);
  return Object.values(current).filter((entry) => Boolean(entry.pendingSync)).length;
}

export function subscribeSyncStatus(
  userId: string,
  onCount: (pendingCount: number) => void
): () => void {
  onCount(getPendingSyncCount(userId));
  if (typeof window === 'undefined') return () => undefined;
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ userId?: string; pendingCount?: number }>).detail;
    if (!detail || detail.userId === userId) {
      onCount(getPendingSyncCount(userId));
    }
  };
  window.addEventListener(SYNC_STATUS_EVENT, handler);
  return () => window.removeEventListener(SYNC_STATUS_EVENT, handler);
}

const REQUIRED_USER_KEYS = [
  'uid',
  'displayName',
  'email',
  'role',
  'onboardingCompleted',
  'subscriptionTier',
  'subscriptionStatus',
  'storageUsedBytes',
  'monthlyUploadsCount',
  'darkMode',
  'notificationsEnabled',
  'createdAt',
  'updatedAt',
] as const;

const ALLOWED_USER_KEYS = new Set<string>([
  ...REQUIRED_USER_KEYS,
  'photoUrl',
  'bio',
  'originLocation',
  'currentLocation',
  'favoriteGenres',
  'followedBookIds',
  'trialEndsAt',
  'suspended',
]);

function isUserDocSchemaCompliant(raw: Record<string, unknown>, uid: string): boolean {
  if (raw.uid !== uid) return false;
  for (const k of REQUIRED_USER_KEYS) {
    if (!(k in raw) || raw[k] === undefined || raw[k] === null) return false;
  }
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_USER_KEYS.has(k)) return false;
  }
  if (raw.role !== 'leitor' && raw.role !== 'autor') return false;
  if (
    raw.subscriptionTier !== 'free' &&
    raw.subscriptionTier !== 'trial' &&
    raw.subscriptionTier !== 'premium'
  ) {
    return false;
  }
  if (
    raw.subscriptionStatus !== 'active' &&
    raw.subscriptionStatus !== 'trialing' &&
    raw.subscriptionStatus !== 'past_due' &&
    raw.subscriptionStatus !== 'canceled' &&
    raw.subscriptionStatus !== 'incomplete'
  ) {
    return false;
  }
  return true;
}

export async function ensureUserProfile(
  authUser: User,
  preferredRole: UserRole = 'leitor'
): Promise<UserProfile> {
  const userRef = doc(db, 'users', authUser.uid);
  const publicRef = doc(db, 'publicProfiles', authUser.uid);

  let existingSnap: DocumentSnapshot;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${authUser.uid}`);
  }

  const fallbackDisplayName = clampString(
    authUser.displayName || authUser.email?.split('@')[0] || 'Leitor',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX
  );
  const email = authUser.email || '';
  const fallbackPhotoUrl = authUser.photoURL
    ? clampString(authUser.photoURL, 1000)
    : undefined;
  const isAdmin = isRootAdminEmail(email) && authUser.emailVerified;

  if (existingSnap.exists()) {
    const raw = existingSnap.data() as Record<string, unknown>;
    if (isUserDocSchemaCompliant(raw, authUser.uid)) {
      return raw as unknown as UserProfile;
    }

    // Migrate/normalize legacy or incomplete user document to strict blueprint schema
    const legacyRole = raw.role;
    const resolvedRole: UserRole =
      legacyRole === 'autor' || legacyRole === 'publicador' ? 'autor' : preferredRole;

    const resolvedDisplayName =
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? clampString(raw.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX)
        : fallbackDisplayName;

    const resolvedPhotoUrl =
      typeof raw.photoUrl === 'string' && raw.photoUrl.trim()
        ? clampString(raw.photoUrl, 1000)
        : fallbackPhotoUrl;

    const resolvedBio =
      typeof raw.bio === 'string' && raw.bio.trim()
        ? clampString(raw.bio, BLUEPRINT_LIMITS.BIO_MAX)
        : undefined;

    const resolvedOrigin =
      typeof raw.originLocation === 'string' && raw.originLocation.trim()
        ? clampString(raw.originLocation, BLUEPRINT_LIMITS.LOCATION_MAX)
        : undefined;

    const resolvedLocation =
      typeof raw.currentLocation === 'string' && raw.currentLocation.trim()
        ? clampString(raw.currentLocation, BLUEPRINT_LIMITS.LOCATION_MAX)
        : undefined;

    const resolvedFavGenres = Array.isArray(raw.favoriteGenres)
      ? raw.favoriteGenres
          .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
          .slice(0, 15)
          .map((g) => clampString(g, 60))
      : [];

    const resolvedFollowedBooks = Array.isArray(raw.followedBookIds)
      ? raw.followedBookIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(0, 200)
          .map((id) => clampString(id, 128))
      : [];

    const resolvedTier = isAdmin
      ? 'premium'
      : raw.subscriptionTier === 'trial' || raw.subscriptionTier === 'premium'
        ? raw.subscriptionTier
        : 'free';

    const resolvedStatus =
      raw.subscriptionStatus === 'trialing' ||
      raw.subscriptionStatus === 'past_due' ||
      raw.subscriptionStatus === 'canceled' ||
      raw.subscriptionStatus === 'incomplete'
        ? raw.subscriptionStatus
        : 'active';

    const normalizedProfile: UserProfile = {
      uid: authUser.uid,
      displayName: resolvedDisplayName,
      email: typeof raw.email === 'string' && raw.email.includes('@') ? raw.email : email,
      ...(resolvedPhotoUrl ? { photoUrl: resolvedPhotoUrl } : {}),
      ...(resolvedBio ? { bio: resolvedBio } : {}),
      ...(resolvedOrigin ? { originLocation: resolvedOrigin } : {}),
      ...(resolvedLocation ? { currentLocation: resolvedLocation } : {}),
      role: resolvedRole,
      favoriteGenres: resolvedFavGenres,
      followedBookIds: resolvedFollowedBooks,
      onboardingCompleted: Boolean(raw.onboardingCompleted),
      subscriptionTier: resolvedTier,
      subscriptionStatus: resolvedStatus,
      ...(typeof raw.trialEndsAt === 'string' && raw.trialEndsAt
        ? { trialEndsAt: raw.trialEndsAt.slice(0, 64) }
        : {}),
      storageUsedBytes:
        typeof raw.storageUsedBytes === 'number' && raw.storageUsedBytes >= 0
          ? raw.storageUsedBytes
          : 0,
      monthlyUploadsCount:
        typeof raw.monthlyUploadsCount === 'number' && raw.monthlyUploadsCount >= 0
          ? raw.monthlyUploadsCount
          : 0,
      darkMode: Boolean(raw.darkMode),
      notificationsEnabled: raw.notificationsEnabled !== false,
      ...(raw.suspended === true ? { suspended: true } : { suspended: false }),
      createdAt: raw.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const normalizedPublic: PublicProfile = {
      uid: authUser.uid,
      displayName: resolvedDisplayName,
      ...(resolvedPhotoUrl ? { photoUrl: resolvedPhotoUrl } : {}),
      ...(resolvedBio ? { bio: resolvedBio } : {}),
      ...(resolvedOrigin ? { originLocation: resolvedOrigin } : {}),
      ...(resolvedLocation ? { currentLocation: resolvedLocation } : {}),
      role: resolvedRole,
      updatedAt: serverTimestamp(),
    };

    try {
      const batch = writeBatch(db);
      batch.set(userRef, normalizedProfile);
      batch.set(publicRef, normalizedPublic);
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${authUser.uid}`);
    }

    return normalizedProfile;
  }

  const newProfile: UserProfile = {
    uid: authUser.uid,
    displayName: fallbackDisplayName,
    email,
    ...(fallbackPhotoUrl ? { photoUrl: fallbackPhotoUrl } : {}),
    role: preferredRole,
    favoriteGenres: [],
    followedBookIds: [],
    onboardingCompleted: false,
    subscriptionTier: isAdmin ? 'premium' : 'free',
    subscriptionStatus: 'active',
    storageUsedBytes: 0,
    monthlyUploadsCount: 0,
    darkMode: false,
    notificationsEnabled: true,
    suspended: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const publicProfile = {
    uid: authUser.uid,
    displayName: fallbackDisplayName,
    ...(fallbackPhotoUrl ? { photoUrl: fallbackPhotoUrl } : {}),
    role: preferredRole,
    updatedAt: serverTimestamp(),
  };

  const notifRef = doc(
    db,
    'users',
    authUser.uid,
    'notifications',
    `notif_boas_vindas_${Date.now()}`
  );

  try {
    const batch = writeBatch(db);
    batch.set(userRef, newProfile);
    batch.set(publicRef, publicProfile);
    batch.set(notifRef, {
      userId: authUser.uid,
      type: 'publicacao',
      title: 'Bem-vindo ao KomaFolio',
      message:
        'Sua estante de Mangás, Webtoons e Novels organizados por volumes e o salvamento automático estão ativos.',
      read: false,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${authUser.uid}`);
  }

  return newProfile;
}

export async function updateUserProfileFields(
  uid: string,
  updates: Partial<
    Pick<
      UserProfile,
      | 'displayName'
      | 'photoUrl'
      | 'bio'
      | 'originLocation'
      | 'currentLocation'
      | 'role'
      | 'favoriteGenres'
      | 'followedBookIds'
      | 'onboardingCompleted'
      | 'subscriptionTier'
      | 'subscriptionStatus'
      | 'trialEndsAt'
      | 'storageUsedBytes'
      | 'monthlyUploadsCount'
      | 'darkMode'
      | 'notificationsEnabled'
      | 'suspended'
    >
  >
): Promise<void> {
  const userRef = doc(db, 'users', uid);
  const payload: Record<string, unknown> = {
    ...updates,
    updatedAt: serverTimestamp(),
  };

  if (typeof payload.displayName === 'string') {
    payload.displayName = clampString(payload.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);
  }
  if (typeof payload.photoUrl === 'string') {
    payload.photoUrl = clampString(payload.photoUrl, 1000);
  }
  if (typeof payload.bio === 'string') {
    payload.bio = clampString(payload.bio, BLUEPRINT_LIMITS.BIO_MAX);
  }
  if (typeof payload.originLocation === 'string') {
    payload.originLocation = clampString(payload.originLocation, BLUEPRINT_LIMITS.LOCATION_MAX);
  }
  if (typeof payload.currentLocation === 'string') {
    payload.currentLocation = clampString(payload.currentLocation, BLUEPRINT_LIMITS.LOCATION_MAX);
  }

  const shouldSyncPublic =
    updates.displayName !== undefined ||
    updates.role !== undefined ||
    updates.photoUrl !== undefined ||
    updates.bio !== undefined ||
    updates.originLocation !== undefined ||
    updates.currentLocation !== undefined;

  try {
    await updateDoc(userRef, payload);
    if (shouldSyncPublic) {
      const publicRef = doc(db, 'publicProfiles', uid);
      const publicSnap = await getDoc(publicRef);
      const publicUpdates: Record<string, unknown> = {
        ...(updates.displayName !== undefined ? { displayName: payload.displayName } : {}),
        ...(updates.photoUrl !== undefined ? { photoUrl: payload.photoUrl } : {}),
        ...(updates.bio !== undefined ? { bio: payload.bio } : {}),
        ...(updates.originLocation !== undefined
          ? { originLocation: payload.originLocation }
          : {}),
        ...(updates.currentLocation !== undefined
          ? { currentLocation: payload.currentLocation }
          : {}),
        ...(updates.role !== undefined ? { role: updates.role } : {}),
        updatedAt: serverTimestamp(),
      };
      if (publicSnap.exists()) {
        await updateDoc(publicRef, publicUpdates);
      } else {
        const userSnap = await getDoc(userRef);
        const userData = userSnap.data() as Partial<UserProfile> | undefined;
        await setDoc(publicRef, {
          uid,
          displayName:
            (payload.displayName as string) || userData?.displayName || 'Leitor',
          ...(typeof payload.photoUrl === 'string' && payload.photoUrl
            ? { photoUrl: payload.photoUrl }
            : userData?.photoUrl
              ? { photoUrl: userData.photoUrl }
              : {}),
          ...(typeof payload.bio === 'string'
            ? { bio: payload.bio }
            : userData?.bio
              ? { bio: userData.bio }
              : {}),
          ...(typeof payload.originLocation === 'string'
            ? { originLocation: payload.originLocation }
            : userData?.originLocation
              ? { originLocation: userData.originLocation }
              : {}),
          ...(typeof payload.currentLocation === 'string'
            ? { currentLocation: payload.currentLocation }
            : userData?.currentLocation
              ? { currentLocation: userData.currentLocation }
              : {}),
          role: updates.role || userData?.role || 'leitor',
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

const SEED_CHECKED_SESSION_KEY = 'komafolio_seed_checked_v1';
let seedCheckInFlight: Promise<void> | null = null;

export async function seedInitialLibraryIfEmpty(authUser: User): Promise<void> {
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(SEED_CHECKED_SESSION_KEY) === '1') {
      return;
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
  if (seedCheckInFlight) return seedCheckInFlight;

  seedCheckInFlight = (async () => {
    const booksCol = collection(db, 'books');
    try {
      const probe = await getDocs(
        query(booksCol, where('moderationStatus', '==', 'aprovado'), limit(1))
      );
      try {
        sessionStorage?.setItem(SEED_CHECKED_SESSION_KEY, '1');
      } catch {
        // Ignore
      }
      if (!probe.empty) return;

      const booksBatch = writeBatch(db);
      for (const bundle of SEED_BOOKS) {
        const bookRef = doc(db, 'books', bundle.book.bookId);
        booksBatch.set(bookRef, {
          ...bundle.book,
          authorId: authUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      for (const genreName of DEFAULT_GENRES) {
        const genreId = sanitizeId(`gen_${genreName.toLowerCase()}`);
        booksBatch.set(doc(db, 'genres', genreId), {
          genreId,
          name: genreName,
          active: true,
          createdAt: serverTimestamp(),
        });
      }

      await booksBatch.commit();

      const unitsBatch = writeBatch(db);
      for (const bundle of SEED_BOOKS) {
        for (const ch of bundle.chapters) {
          const chRef = doc(db, 'books', bundle.book.bookId, 'chapters', ch.chapterId);
          unitsBatch.set(chRef, {
            ...ch,
            authorId: authUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        for (const vol of bundle.volumes) {
          const volRef = doc(db, 'books', bundle.book.bookId, 'volumes', vol.volumeId);
          unitsBatch.set(volRef, {
            ...vol,
            authorId: authUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      await unitsBatch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'books');
    } finally {
      seedCheckInFlight = null;
    }
  })();

  return seedCheckInFlight;
}

export interface BooksPageResult {
  items: Book[];
  lastCursor: DocumentSnapshot | null;
  hasMore: boolean;
}

export async function fetchBooksPage(
  cursor: DocumentSnapshot | null = null,
  includeAllForAdmin = false
): Promise<BooksPageResult> {
  const booksCol = collection(db, 'books');
  const q = includeAllForAdmin
    ? cursor
      ? query(booksCol, startAfter(cursor), limit(CATALOG_PAGE_SIZE))
      : query(booksCol, limit(CATALOG_PAGE_SIZE))
    : cursor
      ? query(
          booksCol,
          where('moderationStatus', '==', 'aprovado'),
          startAfter(cursor),
          limit(CATALOG_PAGE_SIZE)
        )
      : query(
          booksCol,
          where('moderationStatus', '==', 'aprovado'),
          limit(CATALOG_PAGE_SIZE)
        );

  try {
    const [snapshot, supabaseItems] = await Promise.all([
      getDocs(q),
      !cursor ? fetchSupabaseBooks().catch(() => [] as Book[]) : Promise.resolve([] as Book[]),
    ]);
    const firestoreItems = snapshot.docs.map((d) => d.data() as Book);
    const seen = new Set(firestoreItems.map((b) => b.bookId));
    const mergedItems = [...firestoreItems];
    supabaseItems.forEach((sbBook) => {
      if (!seen.has(sbBook.bookId)) {
        seen.add(sbBook.bookId);
        mergedItems.push(sbBook);
      }
    });
    const lastCursor =
      snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
    return {
      items: mergedItems,
      lastCursor,
      hasMore: snapshot.docs.length === CATALOG_PAGE_SIZE,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'books');
  }
}

export async function fetchAuthorBooks(uid: string): Promise<Book[]> {
  try {
    const q = query(collection(db, 'books'), where('authorId', '==', uid), limit(40));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Book);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'books');
  }
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function scoreBookSearchMatch(book: Book, normalizedQuery: string): number {
  if (!normalizedQuery) return 0;
  const title = normalizeSearchText(book.title);
  const author = normalizeSearchText(book.authorName);
  const translator = normalizeSearchText(book.translatorName || '');
  const genres = book.genres.map(normalizeSearchText).join(' ');
  const tags = (book.customTags || []).map(normalizeSearchText).join(' ');

  if (title === normalizedQuery) return 120;
  if (title.startsWith(normalizedQuery)) return 100;
  if (author === normalizedQuery) return 90;
  if (author.startsWith(normalizedQuery)) return 80;
  if (title.includes(normalizedQuery)) return 70;
  if (author.includes(normalizedQuery)) return 60;
  if (translator.includes(normalizedQuery)) return 40;
  if (genres.includes(normalizedQuery) || tags.includes(normalizedQuery)) return 25;
  return 0;
}

interface SearchCatalogCacheEntry {
  items: Book[];
  expiresAt: number;
}
const searchCatalogCache = new Map<string, SearchCatalogCacheEntry>();
const searchCatalogInFlight = new Map<string, Promise<Book[]>>();

export function invalidateBookSearchCache(): void {
  searchCatalogCache.clear();
}

export async function fetchSearchableCatalogSnapshot(
  includeAllForAdmin = false
): Promise<Book[]> {
  const cacheKey = includeAllForAdmin ? 'admin' : 'public';
  const now = Date.now();
  const cached = searchCatalogCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.items;
  }

  const inFlight = searchCatalogInFlight.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const req = (async () => {
    const booksCol = collection(db, 'books');
    const q = includeAllForAdmin
      ? query(booksCol, limit(100))
      : query(booksCol, where('moderationStatus', '==', 'aprovado'), limit(100));
    try {
      const [snap, supabaseItems] = await Promise.all([
        getDocs(q),
        fetchSupabaseBooks().catch(() => [] as Book[]),
      ]);
      const items = snap.docs.map((d) => d.data() as Book);
      const seen = new Set(items.map((b) => b.bookId));
      supabaseItems.forEach((sb) => {
        if (!seen.has(sb.bookId)) {
          seen.add(sb.bookId);
          items.push(sb);
        }
      });
      searchCatalogCache.set(cacheKey, {
        items,
        expiresAt: Date.now() + 60_000,
      });
      return items;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'books');
    } finally {
      searchCatalogInFlight.delete(cacheKey);
    }
  })();

  searchCatalogInFlight.set(cacheKey, req);
  return req;
}

export async function searchBooksInCatalog(
  rawQuery: string,
  includeAllForAdmin = false
): Promise<Book[]> {
  const normalized = normalizeSearchText(rawQuery);
  if (!normalized) return [];
  const snapshot = await fetchSearchableCatalogSnapshot(includeAllForAdmin);
  return snapshot
    .map((book) => ({ book, score: scoreBookSearchMatch(book, normalized) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.book);
}

interface CachedUnitsEntry {
  data: { chapters: BookChapter[]; volumes: BookVolume[] };
  expiresAt: number;
}
const bookUnitsCache = new Map<string, CachedUnitsEntry>();
const bookUnitsInFlight = new Map<string, Promise<{ chapters: BookChapter[]; volumes: BookVolume[] }>>();

export function invalidateBookUnitsCache(bookId: string): void {
  bookUnitsCache.delete(bookId);
}

export async function fetchBookUnits(bookId: string): Promise<{
  chapters: BookChapter[];
  volumes: BookVolume[];
}> {
  const now = Date.now();
  const cached = bookUnitsCache.get(bookId);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const existingPromise = bookUnitsInFlight.get(bookId);
  if (existingPromise) {
    return existingPromise;
  }

  const reqPromise = (async () => {
    try {
      const [chSnap, volSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, 'books', bookId, 'chapters'),
            where('bookId', '==', bookId),
            limit(100)
          )
        ),
        getDocs(
          query(
            collection(db, 'books', bookId, 'volumes'),
            where('bookId', '==', bookId),
            limit(100)
          )
        ),
      ]);

      let chapters = chSnap.docs
        .map((d) => d.data() as BookChapter)
        .sort((a, b) => a.chapterNumber - b.chapterNumber);
      let volumes = volSnap.docs
        .map((d) => d.data() as BookVolume)
        .sort((a, b) => a.volumeNumber - b.volumeNumber);

      if (chapters.length === 0 && volumes.length === 0) {
        const seed = SEED_BOOKS.find((b) => b.book.bookId === bookId);
        if (seed) {
          chapters = seed.chapters.map((c) => ({ ...c, authorId: 'seed_system' }));
          volumes = seed.volumes.map((v) => ({ ...v, authorId: 'seed_system' }));
        }
      }

      const data = { chapters, volumes };
      if (bookUnitsCache.size > 300) {
        const oldest = bookUnitsCache.keys().next().value;
        if (oldest) bookUnitsCache.delete(oldest);
      }
      bookUnitsCache.set(bookId, { data, expiresAt: Date.now() + 60_000 });
      return data;
    } catch (error) {
      const seed = SEED_BOOKS.find((b) => b.book.bookId === bookId);
      if (seed) {
        return {
          chapters: seed.chapters.map((c) => ({ ...c, authorId: 'seed_system' })),
          volumes: seed.volumes.map((v) => ({ ...v, authorId: 'seed_system' })),
        };
      }
      handleFirestoreError(error, OperationType.LIST, `books/${bookId}`);
    } finally {
      bookUnitsInFlight.delete(bookId);
    }
  })();

  bookUnitsInFlight.set(bookId, reqPromise);
  return reqPromise;
}

export async function registerBookOnServer(params: {
  bookId: string;
  earlyAccess: boolean;
  moderationStatus?: ModerationStatus;
  linkedFileIds?: string[];
}): Promise<void> {
  const headers = await getApiAuthHeaders();
  const res = await fetch('/api/books/register', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Falha ao validar registro da obra no servidor.');
  }
}

export async function createBook(
  authUser: User,
  input: {
    title: string;
    authorName: string;
    translatorName?: string;
    synopsis: string;
    coverUrl?: string;
    workType?: WorkType;
    genres: string[];
    customTags?: string[];
    bookStatus: BookStatus;
    scheduleFrequency: ScheduleFrequency;
    earlyAccess: boolean;
    isAdminAuthor?: boolean;
  }
): Promise<Book> {
  const bookId = sanitizeId(`livro_${authUser.uid.slice(0, 6)}_${Date.now()}`);
  let isAdminAuthor = Boolean(input.isAdminAuthor);
  if (input.isAdminAuthor === undefined && authUser.emailVerified) {
    if (isRootAdminEmail(authUser.email)) {
      isAdminAuthor = true;
    } else {
      const adminSnap = await getDoc(doc(db, 'admins', authUser.uid)).catch(() => null);
      isAdminAuthor = Boolean(adminSnap?.exists());
    }
  }

  // Free publishing: verified authors publish directly into the library
  const moderationStatus: ModerationStatus = 'aprovado';
  const coverFileId = extractFileIdFromUrl(input.coverUrl);

  // Server-side validation of auth, plan permission, and book access registry
  await registerBookOnServer({
    bookId,
    earlyAccess: input.earlyAccess,
    moderationStatus,
    ...(coverFileId ? { linkedFileIds: [coverFileId] } : {}),
  });

  const cleanTranslator = input.translatorName
    ? clampString(input.translatorName, BLUEPRINT_LIMITS.TRANSLATOR_NAME_MAX)
    : '';

  const bookData: Book = {
    bookId,
    authorId: authUser.uid,
    title: clampString(input.title, BLUEPRINT_LIMITS.TITLE_MAX),
    authorName: clampString(input.authorName, BLUEPRINT_LIMITS.AUTHOR_NAME_MAX),
    ...(cleanTranslator ? { translatorName: cleanTranslator } : {}),
    synopsis: clampString(input.synopsis, BLUEPRINT_LIMITS.SYNOPSIS_MAX),
    ...(input.coverUrl ? { coverUrl: input.coverUrl.slice(0, 400000) } : {}),
    ...(input.workType ? { workType: input.workType } : {}),
    genres: input.genres
      .slice(0, BLUEPRINT_LIMITS.GENRE_MAX_COUNT)
      .map((g) => clampString(g, BLUEPRINT_LIMITS.GENRE_NAME_MAX)),
    ...(input.customTags && input.customTags.length > 0
      ? {
          customTags: input.customTags
            .slice(0, BLUEPRINT_LIMITS.GENRE_MAX_COUNT)
            .map((t) => clampString(t, BLUEPRINT_LIMITS.GENRE_NAME_MAX)),
        }
      : {}),
    bookStatus: input.bookStatus,
    moderationStatus,
    isAdminAuthor,
    scheduleFrequency: input.scheduleFrequency,
    schedulePaused: false,
    totalChapters: 0,
    totalVolumes: 0,
    readsCount: 0,
    earlyAccess: input.earlyAccess,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'books', bookId), bookData);
    invalidateBookSearchCache();
    syncBookToSupabase(bookData).catch(() => undefined);
    return bookData;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `books/${bookId}`);
  }
}

export async function updateBookMetadata(
  bookId: string,
  updates: Partial<
    Pick<
      Book,
      | 'title'
      | 'authorName'
      | 'translatorName'
      | 'synopsis'
      | 'workType'
      | 'bookStatus'
      | 'genres'
      | 'customTags'
      | 'scheduleFrequency'
      | 'schedulePaused'
      | 'earlyAccess'
      | 'coverUrl'
    >
  >
): Promise<void> {
  if (typeof updates.earlyAccess === 'boolean') {
    const coverFileId = extractFileIdFromUrl(updates.coverUrl);
    await registerBookOnServer({
      bookId,
      earlyAccess: updates.earlyAccess,
      ...(coverFileId ? { linkedFileIds: [coverFileId] } : {}),
    });
  }

  const sanitized: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof updates.title === 'string') {
    sanitized.title = clampString(updates.title, BLUEPRINT_LIMITS.TITLE_MAX);
  }
  if (typeof updates.authorName === 'string') {
    sanitized.authorName = clampString(updates.authorName, BLUEPRINT_LIMITS.AUTHOR_NAME_MAX);
  }
  if (typeof updates.translatorName === 'string') {
    sanitized.translatorName = clampString(
      updates.translatorName,
      BLUEPRINT_LIMITS.TRANSLATOR_NAME_MAX
    );
  }
  if (typeof updates.synopsis === 'string') {
    sanitized.synopsis = clampString(updates.synopsis, BLUEPRINT_LIMITS.SYNOPSIS_MAX);
  }
  if (updates.workType) sanitized.workType = updates.workType;
  if (updates.bookStatus) sanitized.bookStatus = updates.bookStatus;
  if (Array.isArray(updates.genres) && updates.genres.length > 0) {
    sanitized.genres = updates.genres
      .slice(0, BLUEPRINT_LIMITS.GENRE_MAX_COUNT)
      .map((g) => clampString(g, BLUEPRINT_LIMITS.GENRE_NAME_MAX));
  }
  if (Array.isArray(updates.customTags)) {
    sanitized.customTags = updates.customTags
      .slice(0, BLUEPRINT_LIMITS.GENRE_MAX_COUNT)
      .map((t) => clampString(t, BLUEPRINT_LIMITS.GENRE_NAME_MAX));
  }
  if (updates.scheduleFrequency) sanitized.scheduleFrequency = updates.scheduleFrequency;
  if (typeof updates.schedulePaused === 'boolean') {
    sanitized.schedulePaused = updates.schedulePaused;
  }
  if (typeof updates.earlyAccess === 'boolean') {
    sanitized.earlyAccess = updates.earlyAccess;
  }
  if (typeof updates.coverUrl === 'string' && updates.coverUrl.trim()) {
    sanitized.coverUrl = updates.coverUrl.slice(0, 400000);
  }

  try {
    await updateDoc(doc(db, 'books', bookId), sanitized);
    invalidateBookSearchCache();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `books/${bookId}`);
  }
}

export async function deleteChapterFromBook(
  book: Book,
  chapter: BookChapter
): Promise<void> {
  await deleteStoredFileByUrl(chapter.pdfUrl);
  if (chapter.imageUrls) {
    for (const imgUrl of chapter.imageUrls) {
      await deleteStoredFileByUrl(imgUrl);
    }
  }
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'books', book.bookId, 'chapters', chapter.chapterId));
    batch.update(doc(db, 'books', book.bookId), {
      totalChapters: Math.max(0, (book.totalChapters || 1) - 1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    invalidateBookUnitsCache(book.bookId);
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `books/${book.bookId}/chapters/${chapter.chapterId}`
    );
  }
}

export async function deleteVolumeFromBook(
  book: Book,
  volume: BookVolume
): Promise<void> {
  await deleteStoredFileByUrl(volume.pdfUrl);
  await deleteStoredFileByUrl(volume.coverUrl);
  if (volume.imageUrls) {
    for (const imgUrl of volume.imageUrls) {
      await deleteStoredFileByUrl(imgUrl);
    }
  }
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'books', book.bookId, 'volumes', volume.volumeId));
    batch.update(doc(db, 'books', book.bookId), {
      totalVolumes: Math.max(0, (book.totalVolumes || 1) - 1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    invalidateBookUnitsCache(book.bookId);
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `books/${book.bookId}/volumes/${volume.volumeId}`
    );
  }
}

export async function deleteBookWithUnits(book: Book): Promise<void> {
  const units = await fetchBookUnits(book.bookId).catch(() => ({
    chapters: [] as BookChapter[],
    volumes: [] as BookVolume[],
  }));

  await deleteStoredFileByUrl(book.coverUrl);
  for (const ch of units.chapters) {
    await deleteStoredFileByUrl(ch.pdfUrl);
    if (ch.imageUrls) {
      for (const imgUrl of ch.imageUrls) {
        await deleteStoredFileByUrl(imgUrl);
      }
    }
  }
  for (const vol of units.volumes) {
    await deleteStoredFileByUrl(vol.pdfUrl);
    await deleteStoredFileByUrl(vol.coverUrl);
    if (vol.imageUrls) {
      for (const imgUrl of vol.imageUrls) {
        await deleteStoredFileByUrl(imgUrl);
      }
    }
  }

  try {
    const batch = writeBatch(db);
    for (const ch of units.chapters) {
      batch.delete(doc(db, 'books', book.bookId, 'chapters', ch.chapterId));
    }
    for (const vol of units.volumes) {
      batch.delete(doc(db, 'books', book.bookId, 'volumes', vol.volumeId));
    }
    batch.delete(doc(db, 'books', book.bookId));
    await batch.commit();
    invalidateBookSearchCache();
    invalidateBookUnitsCache(book.bookId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `books/${book.bookId}`);
  }
}

export async function incrementBookReads(bookId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'books', bookId), {
      readsCount: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal: reading tracking shouldn't block reader opening
  }
}

function sanitizeChatMessages(messages?: NovelChatMessage[]): NovelChatMessage[] | undefined {
  if (!messages || messages.length === 0) return undefined;
  return messages.slice(0, 250).map((msg, idx) => ({
    id: sanitizeId(msg.id || `msg_${idx + 1}`),
    sender: clampString(msg.sender || 'Personagem', 60),
    side: msg.side === 'right' || msg.side === 'narrator' ? msg.side : 'left',
    text: clampString(msg.text || '', 600),
    ...(msg.avatarColor ? { avatarColor: clampString(msg.avatarColor, 30) } : {}),
  }));
}

function sanitizeImageUrls(urls?: string[]): string[] | undefined {
  if (!urls || urls.length === 0) return undefined;
  return urls
    .filter((u) => typeof u === 'string' && u.trim().length > 0)
    .slice(0, 150)
    .map((u) => u.trim().slice(0, 1000));
}

export async function addChapterToBook(
  authUser: User,
  book: Book,
  input: {
    chapterNumber: number;
    title: string;
    pdfUrl?: string;
    imageUrls?: string[];
    fileName: string;
    fileSizeBytes: number;
    pageCount: number;
    readingMode: ReadingMode;
    readingDirection?: ReadingDirection;
    publishStatus: PublishStatus;
    scheduledAt?: string;
    notifyFollowers: boolean;
    sampleText?: string;
    chatMessages?: NovelChatMessage[];
  }
): Promise<BookChapter> {
  const chapterId = sanitizeId(`cap_${input.chapterNumber}_${Date.now()}`);
  const cleanImages = sanitizeImageUrls(input.imageUrls);
  const cleanChat = sanitizeChatMessages(input.chatMessages);

  const chapterData: BookChapter = {
    chapterId,
    bookId: book.bookId,
    authorId: authUser.uid,
    chapterNumber: Math.max(1, Math.round(input.chapterNumber)),
    title: clampString(input.title, BLUEPRINT_LIMITS.TITLE_MAX),
    ...(input.pdfUrl ? { pdfUrl: input.pdfUrl.slice(0, 1000) } : {}),
    ...(cleanImages && cleanImages.length > 0 ? { imageUrls: cleanImages } : {}),
    fileName: clampString(input.fileName, 180),
    fileSizeBytes: Math.max(0, Math.round(input.fileSizeBytes)),
    pageCount: Math.max(1, Math.min(5000, Math.round(input.pageCount))),
    readingMode: input.readingMode,
    ...(input.readingDirection ? { readingDirection: input.readingDirection } : {}),
    publishStatus: input.publishStatus,
    ...(input.scheduledAt ? { scheduledAt: input.scheduledAt.slice(0, 64) } : {}),
    notifyFollowers: input.notifyFollowers,
    ...(input.sampleText ? { sampleText: input.sampleText.slice(0, 120000) } : {}),
    ...(cleanChat && cleanChat.length > 0 ? { chatMessages: cleanChat } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'books', book.bookId, 'chapters', chapterId), chapterData);
    batch.update(doc(db, 'books', book.bookId), {
      totalChapters: (book.totalChapters || 0) + 1,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    invalidateBookUnitsCache(book.bookId);
    if (input.publishStatus === 'publicado') {
      publishScanChapterRecord({
        bookId: book.bookId,
        bookTitle: book.title,
        unitId: chapterId,
        unitType: 'chapter',
        unitNumber: chapterData.chapterNumber,
        title: chapterData.title,
        workType: book.workType,
        authorName: book.authorName,
      }).catch(() => undefined);
    }
    return chapterData;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `books/${book.bookId}/chapters/${chapterId}`
    );
  }
}

export async function addVolumeToBook(
  authUser: User,
  book: Book,
  input: {
    volumeNumber: number;
    title: string;
    coverUrl?: string;
    pdfUrl?: string;
    imageUrls?: string[];
    fileName: string;
    fileSizeBytes: number;
    pageCount: number;
    includedChapters?: string;
    readingMode: ReadingMode;
    readingDirection?: ReadingDirection;
    publishStatus: PublishStatus;
    scheduledAt?: string;
    notifyFollowers: boolean;
    sampleText?: string;
    chatMessages?: NovelChatMessage[];
  }
): Promise<BookVolume> {
  const volumeId = sanitizeId(`vol_${input.volumeNumber}_${Date.now()}`);
  const cleanImages = sanitizeImageUrls(input.imageUrls);
  const cleanChat = sanitizeChatMessages(input.chatMessages);

  const volumeData: BookVolume = {
    volumeId,
    bookId: book.bookId,
    authorId: authUser.uid,
    volumeNumber: Math.max(1, Math.round(input.volumeNumber)),
    title: clampString(input.title, BLUEPRINT_LIMITS.TITLE_MAX),
    ...(input.coverUrl ? { coverUrl: input.coverUrl.slice(0, 400000) } : {}),
    ...(input.pdfUrl ? { pdfUrl: input.pdfUrl.slice(0, 1000) } : {}),
    ...(cleanImages && cleanImages.length > 0 ? { imageUrls: cleanImages } : {}),
    fileName: clampString(input.fileName, 180),
    fileSizeBytes: Math.max(0, Math.round(input.fileSizeBytes)),
    pageCount: Math.max(1, Math.min(5000, Math.round(input.pageCount))),
    ...(input.includedChapters
      ? { includedChapters: clampString(input.includedChapters, 120) }
      : {}),
    readingMode: input.readingMode,
    ...(input.readingDirection ? { readingDirection: input.readingDirection } : {}),
    publishStatus: input.publishStatus,
    ...(input.scheduledAt ? { scheduledAt: input.scheduledAt.slice(0, 64) } : {}),
    notifyFollowers: input.notifyFollowers,
    ...(input.sampleText ? { sampleText: input.sampleText.slice(0, 120000) } : {}),
    ...(cleanChat && cleanChat.length > 0 ? { chatMessages: cleanChat } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'books', book.bookId, 'volumes', volumeId), volumeData);
    batch.update(doc(db, 'books', book.bookId), {
      totalVolumes: (book.totalVolumes || 0) + 1,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    invalidateBookUnitsCache(book.bookId);
    if (input.publishStatus === 'publicado') {
      publishScanChapterRecord({
        bookId: book.bookId,
        bookTitle: book.title,
        unitId: volumeId,
        unitType: 'volume',
        unitNumber: volumeData.volumeNumber,
        title: volumeData.title,
        workType: book.workType,
        authorName: book.authorName,
      }).catch(() => undefined);
    }
    return volumeData;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `books/${book.bookId}/volumes/${volumeId}`
    );
  }
}

export async function updateUnitScheduleStatus(params: {
  bookId: string;
  unitType: 'chapter' | 'volume';
  unitId: string;
  publishStatus: PublishStatus;
  scheduledAt?: string;
}): Promise<void> {
  const colName = params.unitType === 'chapter' ? 'chapters' : 'volumes';
  const ref = doc(db, 'books', params.bookId, colName, params.unitId);
  try {
    await updateDoc(ref, {
      publishStatus: params.publishStatus,
      ...(params.scheduledAt ? { scheduledAt: params.scheduledAt.slice(0, 64) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `books/${params.bookId}/${colName}/${params.unitId}`
    );
  }
}

export function computeSuggestedScheduleDate(frequency: ScheduleFrequency): string {
  const daysOffset =
    frequency === 'diaria'
      ? 1
      : frequency === 'dia_sim_dia_nao'
        ? 2
        : frequency === 'semanal'
          ? 7
          : frequency === 'quinzenal'
            ? 15
            : 1;
  const target = new Date(Date.now() + daysOffset * 24 * 60 * 60 * 1000);
  target.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:00`;
}

export async function fetchServerSchedules(): Promise<ServerScheduleJob[]> {
  const headers = await getApiAuthHeaders();
  const res = await fetch('/api/schedules', { headers });
  if (!res.ok) {
    throw new Error('Falha ao carregar fila de agendamentos do servidor.');
  }
  const data = (await res.json()) as { jobs: ServerScheduleJob[] };
  return data.jobs || [];
}

export async function registerServerSchedule(params: {
  bookId: string;
  unitType: 'chapter' | 'volume';
  unitId: string;
  bookTitle: string;
  unitTitle: string;
  fileId?: string;
  scheduledAt: string;
  notifyFollowers: boolean;
}): Promise<ServerScheduleJob> {
  const headers = await getApiAuthHeaders();
  const res = await fetch('/api/schedules', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Erro ao registrar agendamento no servidor.');
  }
  const data = (await res.json()) as { job: ServerScheduleJob };
  return data.job;
}

export async function retryServerSchedule(scheduleId: string): Promise<ServerScheduleJob> {
  const headers = await getApiAuthHeaders();
  const res = await fetch(`/api/schedules/${encodeURIComponent(scheduleId)}/retry`, {
    method: 'POST',
    headers,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Erro ao tentar republicar o agendamento.');
  }
  const data = (await res.json()) as { job: ServerScheduleJob };
  return data.job;
}

export async function markServerSchedulePublished(params: {
  bookId: string;
  unitType: 'chapter' | 'volume';
  unitId: string;
}): Promise<void> {
  const headers = await getApiAuthHeaders();
  await fetch('/api/schedules/mark-published', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  }).catch(() => undefined);
}

export async function pauseServerBookSchedules(
  bookId: string,
  paused: boolean
): Promise<void> {
  const headers = await getApiAuthHeaders();
  await fetch(`/api/schedules/book/${encodeURIComponent(bookId)}/pause`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paused }),
  }).catch(() => undefined);
}

export async function processDueSchedules(
  authUser: User,
  authorBooks: Book[]
): Promise<number> {
  if (authorBooks.length === 0) return 0;

  let jobs: ServerScheduleJob[] = [];
  try {
    jobs = await fetchServerSchedules();
  } catch {
    return 0;
  }

  let syncedPublished = 0;
  const jobsByUnitKey = new Map<string, ServerScheduleJob>();
  jobs.forEach((j) => {
    jobsByUnitKey.set(`${j.bookId}:${j.unitType}:${j.unitId}`, j);
  });

  for (const book of authorBooks) {
    try {
      const units = await fetchBookUnits(book.bookId);

      for (const ch of units.chapters) {
        const key = `${book.bookId}:chapter:${ch.chapterId}`;
        const job = jobsByUnitKey.get(key);
        if (!job && ch.publishStatus === 'agendado' && ch.scheduledAt) {
          await registerServerSchedule({
            bookId: book.bookId,
            unitType: 'chapter',
            unitId: ch.chapterId,
            bookTitle: book.title,
            unitTitle: ch.title,
            fileId: extractFileIdFromUrl(ch.pdfUrl) || undefined,
            scheduledAt: ch.scheduledAt,
            notifyFollowers: ch.notifyFollowers,
          }).catch(() => undefined);
          continue;
        }
        if (job && job.status === 'publicado' && ch.publishStatus !== 'publicado') {
          await updateUnitScheduleStatus({
            bookId: book.bookId,
            unitType: 'chapter',
            unitId: ch.chapterId,
            publishStatus: 'publicado',
          });
          syncedPublished += 1;
          if (ch.notifyFollowers) {
            await createUserNotification(
              authUser.uid,
              'publicacao',
              `Capítulo publicado: ${book.title}`,
              `"${ch.title}" foi publicado automaticamente conforme o agendamento.`
            ).catch(() => undefined);
          }
        } else if (job && job.status === 'falhou' && ch.publishStatus !== 'falhou') {
          await updateUnitScheduleStatus({
            bookId: book.bookId,
            unitType: 'chapter',
            unitId: ch.chapterId,
            publishStatus: 'falhou',
          });
        }
      }

      for (const vol of units.volumes) {
        const key = `${book.bookId}:volume:${vol.volumeId}`;
        const job = jobsByUnitKey.get(key);
        if (!job && vol.publishStatus === 'agendado' && vol.scheduledAt) {
          await registerServerSchedule({
            bookId: book.bookId,
            unitType: 'volume',
            unitId: vol.volumeId,
            bookTitle: book.title,
            unitTitle: vol.title,
            fileId: extractFileIdFromUrl(vol.pdfUrl) || undefined,
            scheduledAt: vol.scheduledAt,
            notifyFollowers: vol.notifyFollowers,
          }).catch(() => undefined);
          continue;
        }
        if (job && job.status === 'publicado' && vol.publishStatus !== 'publicado') {
          await updateUnitScheduleStatus({
            bookId: book.bookId,
            unitType: 'volume',
            unitId: vol.volumeId,
            publishStatus: 'publicado',
          });
          syncedPublished += 1;
          if (vol.notifyFollowers) {
            await createUserNotification(
              authUser.uid,
              'publicacao',
              `Volume publicado: ${book.title}`,
              `"${vol.title}" foi publicado automaticamente conforme o agendamento.`
            ).catch(() => undefined);
          }
        } else if (job && job.status === 'falhou' && vol.publishStatus !== 'falhou') {
          await updateUnitScheduleStatus({
            bookId: book.bookId,
            unitType: 'volume',
            unitId: vol.volumeId,
            publishStatus: 'falhou',
          });
        }
      }
    } catch {
      // Non-fatal: next worker/sync tick reconciles remaining books
    }
  }

  return syncedPublished;
}

function buildCleanReadProgressDoc(entry: ReadProgress): ReadProgress {
  const safeTotal = Math.max(1, Math.min(5000, Math.round(entry.totalPages)));
  const safePage = Math.max(1, Math.min(safeTotal, Math.round(entry.currentPage)));
  const completedUnitIds = Array.isArray(entry.completedUnitIds)
    ? Array.from(new Set(entry.completedUnitIds.filter(Boolean))).slice(0, 200)
    : undefined;

  return {
    userId: entry.userId,
    bookId: entry.bookId,
    title: clampString(entry.title, BLUEPRINT_LIMITS.TITLE_MAX),
    ...(entry.chapterId ? { chapterId: entry.chapterId.slice(0, 128) } : {}),
    ...(entry.volumeId ? { volumeId: entry.volumeId.slice(0, 128) } : {}),
    ...(entry.unitLabel ? { unitLabel: clampString(entry.unitLabel, 120) } : {}),
    currentPage: safePage,
    totalPages: safeTotal,
    percent: Math.min(100, Math.round((safePage / safeTotal) * 100)),
    scrollOffset: Math.max(0, Math.round(entry.scrollOffset)),
    favorite: Boolean(entry.favorite),
    bookmarks: (entry.bookmarks || [])
      .slice(0, BLUEPRINT_LIMITS.BOOKMARK_MAX_COUNT)
      .map((b) => clampString(b, BLUEPRINT_LIMITS.BOOKMARK_MAX_LEN)),
    ...(completedUnitIds && completedUnitIds.length > 0 ? { completedUnitIds } : {}),
    lastReadAt: serverTimestamp(),
  };
}

export function subscribeReadProgress(
  userId: string,
  onData: (items: Record<string, ReadProgress>) => void
): Unsubscribe {
  onData(readLocalProgressBuffer(userId));
  const q = query(
    collection(db, 'users', userId, 'readProgress'),
    where('userId', '==', userId),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const local = readLocalProgressBuffer(userId);
      const map: Record<string, ReadProgress> = { ...local };
      snap.docs.forEach((d) => {
        const remote = d.data() as ReadProgress;
        const localEntry = local[remote.bookId];
        // Never overwrite newer unsynced offline progress with stale Firestore data
        if (localEntry?.pendingSync) {
          map[remote.bookId] = localEntry;
        } else {
          map[remote.bookId] = remote;
        }
      });
      onData(map);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, `users/${userId}/readProgress`);
    }
  );
}

const remoteProgressTimers = new Map<string, ReturnType<typeof setTimeout>>();

export async function saveReadProgress(
  userId: string,
  book: Book,
  params: {
    chapterId?: string;
    volumeId?: string;
    unitLabel?: string;
    currentPage: number;
    totalPages: number;
    scrollOffset: number;
    favorite: boolean;
    bookmarks: string[];
    completedUnitIds?: string[];
    immediate?: boolean;
  }
): Promise<void> {
  const safeTotal = Math.max(1, Math.min(5000, Math.round(params.totalPages)));
  const safePage = Math.max(1, Math.min(safeTotal, Math.round(params.currentPage)));
  const percent = Math.min(100, Math.round((safePage / safeTotal) * 100));

  const existingLocal = readLocalProgressBuffer(userId)[book.bookId];
  const mergedCompleted = new Set<string>(existingLocal?.completedUnitIds || []);
  (params.completedUnitIds || []).forEach((id) => mergedCompleted.add(id));
  const activeUnitId = params.volumeId || params.chapterId;
  if (activeUnitId && safePage >= safeTotal) {
    mergedCompleted.add(activeUnitId);
  }
  const completedUnitIds = Array.from(mergedCompleted).slice(0, 200);

  if (activeUnitId) {
    writeLocalUnitProgress(userId, {
      bookId: book.bookId,
      unitId: activeUnitId,
      unitType: params.volumeId ? 'volume' : 'chapter',
      unitLabel: clampString(params.unitLabel || '', 120),
      currentPage: safePage,
      totalPages: safeTotal,
      percent,
      scrollOffset: Math.max(0, Math.round(params.scrollOffset)),
      updatedAtMs: Date.now(),
    });
  }

  const baseEntry: ReadProgress = {
    userId,
    bookId: book.bookId,
    title: clampString(book.title, BLUEPRINT_LIMITS.TITLE_MAX),
    ...(params.chapterId ? { chapterId: params.chapterId.slice(0, 128) } : {}),
    ...(params.volumeId ? { volumeId: params.volumeId.slice(0, 128) } : {}),
    ...(params.unitLabel ? { unitLabel: clampString(params.unitLabel, 120) } : {}),
    currentPage: safePage,
    totalPages: safeTotal,
    percent,
    scrollOffset: Math.max(0, Math.round(params.scrollOffset)),
    favorite: params.favorite,
    bookmarks: params.bookmarks
      .slice(0, BLUEPRINT_LIMITS.BOOKMARK_MAX_COUNT)
      .map((b) => clampString(b, BLUEPRINT_LIMITS.BOOKMARK_MAX_LEN)),
    ...(completedUnitIds.length > 0 ? { completedUnitIds } : {}),
    lastReadAt: Date.now(),
  };

  // Always mark pending locally first so progress survives abrupt close or offline loss
  writeLocalProgressBuffer(userId, {
    ...baseEntry,
    clientUpdatedAtMs: Date.now(),
    pendingSync: true,
  });

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }

  const shouldFlushImmediately =
    Boolean(params.immediate) ||
    safePage >= safeTotal ||
    Boolean(existingLocal && existingLocal.favorite !== params.favorite) ||
    Boolean(existingLocal && (existingLocal.bookmarks?.length || 0) !== params.bookmarks.length);

  const timerKey = `${userId}:${book.bookId}`;
  const prevTimer = remoteProgressTimers.get(timerKey);
  if (prevTimer) {
    clearTimeout(prevTimer);
    remoteProgressTimers.delete(timerKey);
  }

  const pushToFirestore = async () => {
    try {
      await setDoc(
        doc(db, 'users', userId, 'readProgress', book.bookId),
        buildCleanReadProgressDoc(baseEntry)
      );
      syncConnReadingActivity({
        bookId: book.bookId,
        title: baseEntry.title,
        unitId: activeUnitId,
        unitType: params.volumeId ? 'volume' : 'chapter',
        unitLabel: baseEntry.unitLabel,
        currentPage: safePage,
        totalPages: safeTotal,
        percent,
        favorite: params.favorite,
        completedUnitIds,
      }).catch(() => undefined);
      writeLocalProgressBuffer(userId, {
        ...baseEntry,
        clientUpdatedAtMs: Date.now(),
        pendingSync: false,
      });
    } catch {
      // Keep pendingSync: true so flushPendingReadProgress retries cleanly when network recovers
    }
  };

  if (shouldFlushImmediately) {
    await pushToFirestore();
  } else {
    const timer = setTimeout(() => {
      remoteProgressTimers.delete(timerKey);
      pushToFirestore().catch(() => undefined);
    }, 1500);
    remoteProgressTimers.set(timerKey, timer);
  }
}

export async function flushBookReadProgress(
  userId: string,
  bookId: string
): Promise<void> {
  const timerKey = `${userId}:${bookId}`;
  const prevTimer = remoteProgressTimers.get(timerKey);
  if (prevTimer) {
    clearTimeout(prevTimer);
    remoteProgressTimers.delete(timerKey);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }
  const local = readLocalProgressBuffer(userId);
  const entry = local[bookId];
  if (!entry || !entry.pendingSync) return;

  try {
    await setDoc(
      doc(db, 'users', userId, 'readProgress', bookId),
      buildCleanReadProgressDoc(entry)
    );
    writeLocalProgressBuffer(userId, {
      ...entry,
      pendingSync: false,
    });
  } catch {
    // Retain pendingSync: true for next online retry
  }
}

export async function flushPendingReadProgress(userId: string): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 0;
  }
  const local = readLocalProgressBuffer(userId);
  const pending = Object.values(local).filter((entry) => entry.pendingSync);
  if (pending.length === 0) return 0;

  let synced = 0;
  for (const entry of pending) {
    const timerKey = `${userId}:${entry.bookId}`;
    const prevTimer = remoteProgressTimers.get(timerKey);
    if (prevTimer) {
      clearTimeout(prevTimer);
      remoteProgressTimers.delete(timerKey);
    }
    try {
      await setDoc(
        doc(db, 'users', userId, 'readProgress', entry.bookId),
        buildCleanReadProgressDoc(entry)
      );
      writeLocalProgressBuffer(userId, {
        ...entry,
        pendingSync: false,
      });
      synced += 1;
    } catch {
      // Retain pendingSync: true for next online retry
    }
  }
  return synced;
}

export function subscribeNotifications(
  userId: string,
  onData: (items: AppNotification[]) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users', userId, 'notifications'),
    where('userId', '==', userId),
    limit(30)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<AppNotification, 'id'>),
      }));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, `users/${userId}/notifications`);
    }
  );
}

export async function markNotificationRead(
  userId: string,
  notificationId: string
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', userId, 'notifications', notificationId), {
      read: true,
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `users/${userId}/notifications/${notificationId}`
    );
  }
}

export async function createUserNotification(
  userId: string,
  type: AppNotification['type'],
  title: string,
  message: string
): Promise<void> {
  const id = sanitizeId(`notif_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`);
  try {
    await setDoc(doc(db, 'users', userId, 'notifications', id), {
      userId,
      type,
      title: clampString(title, 120),
      message: clampString(message, 400),
      read: false,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `users/${userId}/notifications/${id}`);
  }
}

export async function submitReport(
  reporterId: string,
  book: Book,
  reason: string
): Promise<void> {
  const reportId = sanitizeId(`rep_${Date.now()}_${reporterId.slice(0, 5)}`);
  try {
    await setDoc(doc(db, 'reports', reportId), {
      reportId,
      bookId: book.bookId,
      bookTitle: clampString(book.title, BLUEPRINT_LIMITS.TITLE_MAX),
      reporterId,
      reason: clampString(reason, 400),
      status: 'aberta',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `reports/${reportId}`);
  }
}

export async function fetchAdminDashboardData(): Promise<{
  users: UserProfile[];
  reports: ModerationReport[];
  logs: AdminLog[];
  genres: GenreItem[];
  adminGrants: AdminGrant[];
}> {
  try {
    const [usersSnap, reportsSnap, logsSnap, genresSnap, adminsSnap] = await Promise.all([
      getDocs(query(collection(db, 'users'), limit(100))),
      getDocs(query(collection(db, 'reports'), limit(50))),
      getDocs(query(collection(db, 'adminLogs'), limit(50))),
      getDocs(query(collection(db, 'genres'), where('active', '==', true), limit(100))),
      getDocs(query(collection(db, 'admins'), limit(100))).catch(() => null),
    ]);

    return {
      users: usersSnap.docs.map((d) => d.data() as UserProfile),
      reports: reportsSnap.docs.map((d) => d.data() as ModerationReport),
      logs: logsSnap.docs.map((d) => d.data() as AdminLog),
      genres: genresSnap.docs.map((d) => d.data() as GenreItem),
      adminGrants: adminsSnap ? adminsSnap.docs.map((d) => d.data() as AdminGrant) : [],
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'admin_dashboard');
  }
}

export async function adminModerateBook(
  adminUser: User,
  book: Book,
  moderationStatus: ModerationStatus,
  reason?: string
): Promise<void> {
  const logId = sanitizeId(`log_${Date.now()}`);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'books', book.bookId), {
      moderationStatus,
      ...(moderationStatus === 'suspenso'
        ? { suspensionReason: clampString(reason || 'Suspenso pela moderação.', 300) }
        : { suspensionReason: '' }),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'adminLogs', logId), {
      logId,
      adminId: adminUser.uid,
      adminEmail: adminUser.email || ADMIN_EMAIL,
      action: `Alterou status da obra para ${moderationStatus}`,
      target: book.title.slice(0, 140),
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    await createUserNotification(
      book.authorId,
      'moderacao',
      `Atualização sobre "${book.title}"`,
      moderationStatus === 'suspenso'
        ? reason || 'Sua obra foi suspensa pela moderação.'
        : 'Sua obra está aprovada e visível na biblioteca.'
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `books/${book.bookId}`);
  }
}

export async function adminUpdateBook(
  adminUser: User,
  book: Book,
  updates: Partial<
    Pick<
      Book,
      | 'title'
      | 'authorName'
      | 'translatorName'
      | 'synopsis'
      | 'workType'
      | 'bookStatus'
      | 'genres'
      | 'customTags'
      | 'scheduleFrequency'
      | 'schedulePaused'
      | 'earlyAccess'
      | 'coverUrl'
    >
  >
): Promise<void> {
  if (!isRootAdminEmail(adminUser.email) || !adminUser.emailVerified) {
    throw new Error('Somente o administrador principal pode editar obras de outros autores.');
  }
  await updateBookMetadata(book.bookId, updates);
  const logId = sanitizeId(`log_edit_${Date.now()}`);
  try {
    await setDoc(doc(db, 'adminLogs', logId), {
      logId,
      adminId: adminUser.uid,
      adminEmail: adminUser.email || ADMIN_EMAIL,
      action: 'Editou dados da publicação',
      target: (updates.title || book.title).slice(0, 140),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal if audit log fails after book metadata succeeded
  }
}

export async function adminDeleteBook(adminUser: User, book: Book): Promise<void> {
  const logId = sanitizeId(`log_del_${Date.now()}`);
  try {
    await deleteBookWithUnits(book);
    await setDoc(doc(db, 'adminLogs', logId), {
      logId,
      adminId: adminUser.uid,
      adminEmail: adminUser.email || ADMIN_EMAIL,
      action: 'Removeu publicação do catálogo',
      target: book.title.slice(0, 140),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `books/${book.bookId}`);
  }
}

export async function adminResolveReport(
  adminUser: User,
  report: ModerationReport
): Promise<void> {
  const logId = sanitizeId(`log_rep_${Date.now()}`);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'reports', report.reportId), { status: 'resolvida' });
    batch.set(doc(db, 'adminLogs', logId), {
      logId,
      adminId: adminUser.uid,
      adminEmail: adminUser.email || ADMIN_EMAIL,
      action: 'Resolveu denúncia de leitura',
      target: report.bookTitle.slice(0, 140),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `reports/${report.reportId}`);
  }
}

export async function adminToggleUserSuspension(
  adminUser: User,
  targetUser: UserProfile
): Promise<boolean> {
  const next = !targetUser.suspended;
  const logId = sanitizeId(`log_usr_${Date.now()}`);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', targetUser.uid), {
      suspended: next,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'adminLogs', logId), {
      logId,
      adminId: adminUser.uid,
      adminEmail: adminUser.email || ADMIN_EMAIL,
      action: next ? 'Suspendeu conta de usuário' : 'Reativou conta de usuário',
      target: targetUser.email.slice(0, 140),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    return next;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

let genresCache: { names: string[]; expiresAt: number } | null = null;
let genresInFlight: Promise<string[]> | null = null;

export async function fetchActiveGenres(): Promise<string[]> {
  if (genresCache && genresCache.expiresAt > Date.now()) {
    return genresCache.names;
  }
  if (genresInFlight) return genresInFlight;

  genresInFlight = (async () => {
    try {
      const snap = await getDocs(
        query(collection(db, 'genres'), where('active', '==', true), limit(100))
      );
      const remoteNames = snap.docs.map((d) => (d.data() as GenreItem).name);
      const merged = Array.from(new Set([...DEFAULT_GENRES, ...remoteNames]));
      genresCache = { names: merged, expiresAt: Date.now() + 5 * 60_000 };
      return merged;
    } catch {
      return [...DEFAULT_GENRES];
    } finally {
      genresInFlight = null;
    }
  })();

  return genresInFlight;
}

export async function adminAddGenre(adminUser: User, name: string): Promise<GenreItem> {
  const cleanName = clampString(name, 60);
  const genreId = sanitizeId(`gen_${cleanName.toLowerCase()}_${Date.now()}`);
  const genreItem: GenreItem = {
    genreId,
    name: cleanName,
    active: true,
    createdAt: serverTimestamp(),
  };
  const logId = sanitizeId(`log_gen_${Date.now()}`);
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'genres', genreId), genreItem);
    batch.set(doc(db, 'adminLogs', logId), {
      logId,
      adminId: adminUser.uid,
      adminEmail: adminUser.email || ADMIN_EMAIL,
      action: 'Adicionou gênero ao catálogo',
      target: cleanName,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    genresCache = null;
    return genreItem;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `genres/${genreId}`);
  }
}

export function subscribeAdminStatus(
  authUser: User,
  onChange: (status: { isAdmin: boolean; isRootAdmin: boolean }) => void
): Unsubscribe {
  if (isRootAdminEmail(authUser.email) && authUser.emailVerified) {
    onChange({ isAdmin: true, isRootAdmin: true });
    return () => undefined;
  }
  if (!authUser.emailVerified) {
    onChange({ isAdmin: false, isRootAdmin: false });
    return () => undefined;
  }

  return onSnapshot(
    doc(db, 'admins', authUser.uid),
    (snap) => {
      onChange({
        isAdmin: snap.exists() && Boolean(authUser.emailVerified),
        isRootAdmin: false,
      });
    },
    () => {
      onChange({ isAdmin: false, isRootAdmin: false });
    }
  );
}

export async function grantAdminRole(
  rootUser: User,
  targetUser: UserProfile
): Promise<AdminGrant> {
  if (!isRootAdminEmail(rootUser.email) || !rootUser.emailVerified) {
    throw new Error('Somente o administrador principal (ofsousa02@gmail.com) pode promover administradores.');
  }

  const grant: AdminGrant = {
    uid: targetUser.uid,
    email: targetUser.email,
    displayName: clampString(targetUser.displayName || targetUser.email, 80),
    grantedByEmail: ADMIN_EMAIL,
    createdAt: serverTimestamp(),
  };
  const logId = sanitizeId(`log_grant_${Date.now()}`);

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'admins', targetUser.uid), grant);
    batch.set(doc(db, 'adminLogs', logId), {
      logId,
      adminId: rootUser.uid,
      adminEmail: ADMIN_EMAIL,
      action: 'Promoveu usuário a administrador',
      target: targetUser.email.slice(0, 140),
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    const headers = await getApiAuthHeaders();
    await fetch('/api/admin/delegates', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        uid: targetUser.uid,
        email: targetUser.email,
        displayName: targetUser.displayName,
      }),
    }).catch(() => undefined);

    return grant;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${targetUser.uid}`);
  }
}

export async function revokeAdminRole(
  rootUser: User,
  targetUid: string,
  targetEmail: string
): Promise<void> {
  if (!isRootAdminEmail(rootUser.email) || !rootUser.emailVerified) {
    throw new Error('Somente o administrador principal (ofsousa02@gmail.com) pode remover administradores.');
  }
  const logId = sanitizeId(`log_revoke_${Date.now()}`);
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'admins', targetUid));
    batch.set(doc(db, 'adminLogs', logId), {
      logId,
      adminId: rootUser.uid,
      adminEmail: ADMIN_EMAIL,
      action: 'Removeu permissão de administrador',
      target: targetEmail.slice(0, 140),
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    const headers = await getApiAuthHeaders();
    await fetch(`/api/admin/delegates/${encodeURIComponent(targetUid)}`, {
      method: 'DELETE',
      headers,
    }).catch(() => undefined);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `admins/${targetUid}`);
  }
}

export function subscribeBookComments(
  bookId: string,
  onData: (comments: BookComment[]) => void
): Unsubscribe {
  const q = query(
    collection(db, 'books', bookId, 'comments'),
    where('bookId', '==', bookId),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as BookComment)
        .sort((a, b) => {
          const aSec = (a.createdAt as { seconds?: number } | undefined)?.seconds || 0;
          const bSec = (b.createdAt as { seconds?: number } | undefined)?.seconds || 0;
          return bSec - aSec;
        });
      onData(list);
    },
    () => {
      onData([]);
    }
  );
}

export async function addBookComment(
  bookId: string,
  profile: UserProfile,
  text: string,
  options?: {
    parentCommentId?: string;
    replyToAuthorName?: string;
    unitId?: string;
    unitTitle?: string;
  }
): Promise<BookComment> {
  const cleanText = clampString(text, BLUEPRINT_LIMITS.COMMENT_MAX);
  if (!cleanText) {
    throw new Error('Escreva um comentário antes de enviar.');
  }
  const commentId = sanitizeId(`cmt_${profile.uid.slice(0, 6)}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`);
  const cleanParentId = options?.parentCommentId
    ? sanitizeId(options.parentCommentId)
    : undefined;
  const cleanReplyAuthor = options?.replyToAuthorName
    ? clampString(options.replyToAuthorName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX)
    : undefined;
  const cleanUnitId = options?.unitId ? sanitizeId(options.unitId) : undefined;
  const cleanUnitTitle = options?.unitTitle
    ? clampString(options.unitTitle, BLUEPRINT_LIMITS.TITLE_MAX)
    : undefined;

  const comment: BookComment = {
    commentId,
    bookId,
    userId: profile.uid,
    authorName: clampString(profile.displayName || 'Leitor', BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
    ...(profile.photoUrl ? { authorPhotoUrl: clampString(profile.photoUrl, 1000) } : {}),
    ...(profile.originLocation
      ? { authorOrigin: clampString(profile.originLocation, BLUEPRINT_LIMITS.LOCATION_MAX) }
      : {}),
    ...(profile.currentLocation
      ? { authorLocation: clampString(profile.currentLocation, BLUEPRINT_LIMITS.LOCATION_MAX) }
      : {}),
    ...(cleanParentId ? { parentCommentId: cleanParentId } : {}),
    ...(cleanReplyAuthor ? { replyToAuthorName: cleanReplyAuthor } : {}),
    ...(cleanUnitId ? { unitId: cleanUnitId } : {}),
    ...(cleanUnitTitle ? { unitTitle: cleanUnitTitle } : {}),
    text: cleanText,
    likesCount: 0,
    likedBy: [],
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'books', bookId, 'comments', commentId), comment);
    return comment;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `books/${bookId}/comments/${commentId}`);
  }
}

export async function toggleBookCommentLike(
  bookId: string,
  comment: BookComment,
  userId: string
): Promise<void> {
  const likedBy = new Set<string>(comment.likedBy || []);
  if (likedBy.has(userId)) {
    likedBy.delete(userId);
  } else {
    likedBy.add(userId);
  }
  const nextArr = Array.from(likedBy).slice(0, 200);
  try {
    await updateDoc(doc(db, 'books', bookId, 'comments', comment.commentId), {
      likedBy: nextArr,
      likesCount: nextArr.length,
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `books/${bookId}/comments/${comment.commentId}`
    );
  }
}

export async function deleteBookComment(bookId: string, commentId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'books', bookId, 'comments', commentId));
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `books/${bookId}/comments/${commentId}`
    );
  }
}

export function subscribeCommunityMessages(
  channel: CommunityChannelId,
  onData: (messages: CommunityMessage[]) => void
): Unsubscribe {
  const q = query(
    collection(db, 'communityMessages'),
    where('channel', '==', channel),
    limit(120)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as CommunityMessage)
        .sort((a, b) => {
          const aSec = (a.createdAt as { seconds?: number } | undefined)?.seconds || 0;
          const bSec = (b.createdAt as { seconds?: number } | undefined)?.seconds || 0;
          return aSec - bSec;
        });
      onData(list);
    },
    () => {
      onData([]);
    }
  );
}

export async function postCommunityMessage(
  channel: CommunityChannelId,
  profile: UserProfile,
  isAdmin: boolean,
  text: string
): Promise<CommunityMessage> {
  const cleanText = clampString(text, BLUEPRINT_LIMITS.COMMUNITY_MSG_MAX);
  if (!cleanText) {
    throw new Error('Digite uma mensagem antes de enviar para o servidor.');
  }
  const messageId = sanitizeId(`srv_${profile.uid.slice(0, 6)}_${Date.now()}`);
  const msg: CommunityMessage = {
    messageId,
    channel,
    userId: profile.uid,
    authorName: clampString(profile.displayName || 'Leitor', BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
    ...(profile.photoUrl ? { authorPhotoUrl: clampString(profile.photoUrl, 1000) } : {}),
    authorRole: isAdmin ? 'admin' : profile.role,
    ...(profile.originLocation
      ? { authorOrigin: clampString(profile.originLocation, BLUEPRINT_LIMITS.LOCATION_MAX) }
      : {}),
    ...(profile.currentLocation
      ? { authorLocation: clampString(profile.currentLocation, BLUEPRINT_LIMITS.LOCATION_MAX) }
      : {}),
    text: cleanText,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'communityMessages', messageId), msg);
    return msg;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `communityMessages/${messageId}`);
  }
}

export async function deleteCommunityMessage(messageId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'communityMessages', messageId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `communityMessages/${messageId}`);
  }
}

export async function fetchPublicProfile(uid: string): Promise<PublicProfile | null> {
  try {
    const snap = await getDoc(doc(db, 'publicProfiles', uid));
    return snap.exists() ? (snap.data() as PublicProfile) : null;
  } catch {
    return null;
  }
}
