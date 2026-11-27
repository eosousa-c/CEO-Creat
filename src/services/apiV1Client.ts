import { auth } from '../firebase';
import type {
  ConnChapterReadItem,
  ConnMangaStatusItem,
  ConnReadingListStatus,
  OAuthUserInfo,
  ScanChapterItem,
  SiteStatusInfo,
} from '../types';

async function fetchWithAuthRetry(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Autenticação necessária para esta requisição.');
  }

  const execute = async (forceRefresh: boolean) => {
    const token = await user.getIdToken(forceRefresh);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...init, headers });
  };

  let res = await execute(false);
  if (res.status === 401) {
    res = await execute(true);
  }
  return res;
}

// --- Site Availability Control ---

export async function fetchSiteStatus(): Promise<SiteStatusInfo> {
  try {
    const res = await fetch('/api/site/status', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error('Falha ao consultar status do site.');
    }
    return (await res.json()) as SiteStatusInfo;
  } catch {
    return {
      isClosed: false,
      closedMessage:
        'O KomaFolio está temporariamente fechado para manutenção pelo administrador. Voltamos em breve!',
      updatedAt: new Date(0).toISOString(),
      updatedByEmail: '',
    };
  }
}

export async function updateAdminSiteStatus(params: {
  isClosed: boolean;
  closedMessage?: string;
}): Promise<SiteStatusInfo> {
  const res = await fetchWithAuthRetry('/api/admin/site-status', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Não foi possível atualizar o status do site.');
  }
  return (await res.json()) as SiteStatusInfo;
}

// --- OAuth UserInfo & Revoke ---

export async function fetchOAuthUserInfo(): Promise<OAuthUserInfo | null> {
  try {
    const res = await fetchWithAuthRetry('/oauth/userinfo');
    if (!res.ok) return null;
    return (await res.json()) as OAuthUserInfo;
  } catch {
    return null;
  }
}

export async function syncOAuthUserInfoProfile(params: {
  name?: string;
  picture?: string;
  bio?: string;
  originLocation?: string;
  currentLocation?: string;
  role?: 'leitor' | 'autor';
}): Promise<void> {
  try {
    await fetchWithAuthRetry('/oauth/userinfo', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  } catch {
    // Non-fatal metadata sync
  }
}

export async function revokeCurrentSessionToken(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  try {
    const token = await user.getIdToken();
    await fetch('/oauth/revoke', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    });
  } catch {
    // Non-fatal during sign-out
  }
}

// --- API v1 Scan Chapters Feed ---

export async function fetchScanChaptersFeed(params?: {
  since?: string;
  limit?: number;
  cursor?: string;
}): Promise<{
  items: ScanChapterItem[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
}> {
  const search = new URLSearchParams();
  if (params?.since) search.set('since', params.since);
  search.set('limit', String(params?.limit ?? 20));
  if (params?.cursor) search.set('cursor', params.cursor);

  const res = await fetch(`/api/v1/scan/chapters?${search.toString()}`);
  if (!res.ok) {
    return { items: [], nextCursor: null, hasMore: false, total: 0 };
  }
  return (await res.json()) as {
    items: ScanChapterItem[];
    nextCursor: string | null;
    hasMore: boolean;
    total: number;
  };
}

export async function publishScanChapterRecord(params: {
  bookId: string;
  bookTitle: string;
  unitId: string;
  unitType: 'chapter' | 'volume';
  unitNumber: number;
  title: string;
  workType?: string;
  authorName?: string;
}): Promise<void> {
  try {
    await fetchWithAuthRetry('/api/v1/scan/chapters', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  } catch {
    // Non-fatal feed indexing
  }
}

// --- API v1 Conn Activity, Lists, Favorites & Chapter Reads ---

export async function syncConnReadingActivity(params: {
  bookId: string;
  title: string;
  unitId?: string;
  unitType?: 'chapter' | 'volume';
  unitLabel?: string;
  currentPage: number;
  totalPages: number;
  percent: number;
  favorite: boolean;
  status?: ConnReadingListStatus;
  completedUnitIds?: string[];
}): Promise<void> {
  try {
    await fetchWithAuthRetry('/api/v1/conn/sync/activity', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  } catch {
    // Offline/non-fatal sync
  }
}

export async function fetchConnMangaStatus(
  bookId?: string
): Promise<ConnMangaStatusItem[]> {
  try {
    const query = bookId ? `?bookId=${encodeURIComponent(bookId)}` : '';
    const res = await fetchWithAuthRetry(`/api/v1/conn/manga-status${query}`);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      item?: ConnMangaStatusItem | null;
      items?: ConnMangaStatusItem[];
    };
    if (bookId) return data.item ? [data.item] : [];
    return data.items || [];
  } catch {
    return [];
  }
}

export async function fetchConnFavorites(): Promise<ConnMangaStatusItem[]> {
  try {
    const res = await fetchWithAuthRetry('/api/v1/conn/me/favorites');
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: ConnMangaStatusItem[] };
    return data.items || [];
  } catch {
    return [];
  }
}

export async function fetchConnMyList(
  status: ConnReadingListStatus | 'todos' = 'lendo'
): Promise<ConnMangaStatusItem[]> {
  try {
    const res = await fetchWithAuthRetry(
      `/api/v1/conn/me/list?status=${encodeURIComponent(status)}`
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: ConnMangaStatusItem[] };
    return data.items || [];
  } catch {
    return [];
  }
}

export async function fetchConnCompleted(): Promise<ConnMangaStatusItem[]> {
  try {
    const res = await fetchWithAuthRetry('/api/v1/conn/me/completed');
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: ConnMangaStatusItem[] };
    return data.items || [];
  } catch {
    return [];
  }
}

export async function fetchConnChapterReads(
  bookId?: string
): Promise<ConnChapterReadItem[]> {
  try {
    const query = bookId ? `?bookId=${encodeURIComponent(bookId)}` : '';
    const res = await fetchWithAuthRetry(`/api/v1/conn/me/chapter-reads${query}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: ConnChapterReadItem[] };
    return data.items || [];
  } catch {
    return [];
  }
}
