import type { Book, BookStatus, WorkType } from '../types';

const DEFAULT_SUPABASE_URL = 'https://edausrscolqqcvypcolt.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_jScWcvIQSqnjsylWSiOwOA_trJ2qI83';

function getSupabaseConfig(): { url: string; key: string } {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL
      ? String(import.meta.env.VITE_SUPABASE_URL).trim()
      : '';
  const envKey =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY
      ? String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY).trim()
      : '';

  return {
    url: (envUrl || DEFAULT_SUPABASE_URL).replace(/\/+$/, ''),
    key: envKey || DEFAULT_SUPABASE_KEY,
  };
}

interface SupabaseBookRow {
  book_id?: string;
  id?: string | number;
  author_id?: string;
  title?: string;
  titulo?: string;
  author_name?: string;
  autor?: string;
  translator_name?: string;
  synopsis?: string;
  sinopse?: string;
  cover_url?: string;
  capa_url?: string;
  work_type?: string;
  genres?: string[] | string;
  generos?: string[] | string;
  custom_tags?: string[];
  book_status?: string;
  status?: string;
  total_chapters?: number;
  total_volumes?: number;
  reads_count?: number;
  created_at?: string;
  updated_at?: string;
}

const VALID_WORK_TYPES = new Set<WorkType>([
  'livro',
  'manga',
  'manhwa',
  'webtoon',
  'hq',
  'novel',
  'novelchat',
]);

function normalizeWorkType(raw?: string): WorkType {
  const lower = (raw || '').toLowerCase().trim() as WorkType;
  return VALID_WORK_TYPES.has(lower) ? lower : 'livro';
}

function normalizeBookStatus(raw?: string): BookStatus {
  return raw === 'completa' ? 'completa' : 'em_andamento';
}

function normalizeGenres(raw?: string[] | string): string[] {
  if (Array.isArray(raw) && raw.length > 0) {
    return raw.filter((g) => typeof g === 'string' && g.trim().length > 0).slice(0, 15);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 15);
  }
  return ['Ação'];
}

function mapSupabaseRowToBook(row: SupabaseBookRow): Book | null {
  const title = (row.title || row.titulo || '').trim();
  if (!title) return null;
  const rawId = row.book_id ?? row.id;
  if (rawId === undefined || rawId === null) return null;
  const bookId = `sb_${String(rawId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  return {
    bookId,
    authorId: row.author_id || 'supabase_catalog',
    title,
    authorName: (row.author_name || row.autor || 'Autor KomaFolio').trim(),
    ...(row.translator_name ? { translatorName: row.translator_name.trim() } : {}),
    synopsis: (row.synopsis || row.sinopse || 'Obra sincronizada da biblioteca de livros.').trim(),
    ...(row.cover_url || row.capa_url
      ? { coverUrl: (row.cover_url || row.capa_url || '').trim() }
      : {}),
    workType: normalizeWorkType(row.work_type),
    genres: normalizeGenres(row.genres ?? row.generos),
    ...(Array.isArray(row.custom_tags) ? { customTags: row.custom_tags } : {}),
    bookStatus: normalizeBookStatus(row.book_status || row.status),
    moderationStatus: 'aprovado',
    isAdminAuthor: false,
    scheduleFrequency: 'manual',
    schedulePaused: false,
    totalChapters: Math.max(0, Number(row.total_chapters) || 0),
    totalVolumes: Math.max(0, Number(row.total_volumes) || 0),
    readsCount: Math.max(0, Number(row.reads_count) || 0),
    createdAt: row.created_at ? Date.parse(row.created_at) || Date.now() : Date.now(),
    updatedAt: row.updated_at ? Date.parse(row.updated_at) || Date.now() : Date.now(),
    earlyAccess: false,
  };
}

function buildSupabaseHeaders(key: string): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

let cachedSupabaseBooks: { items: Book[]; expiresAt: number } | null = null;
let supabaseFetchInFlight: Promise<Book[]> | null = null;

export function invalidateSupabaseBooksCache(): void {
  cachedSupabaseBooks = null;
}

async function querySupabaseTable(tableName: 'books' | 'livros'): Promise<Book[]> {
  const { url, key } = getSupabaseConfig();
  const res = await fetch(`${url}/rest/v1/${tableName}?select=*&limit=50`, {
    method: 'GET',
    headers: buildSupabaseHeaders(key),
  });

  if (!res.ok) {
    // Gracefully ignore missing table (PGRST205) or RLS restriction without failing app catalog
    return [];
  }

  const data = (await res.json()) as unknown;
  if (!Array.isArray(data)) return [];
  return data
    .map((row) => mapSupabaseRowToBook(row as SupabaseBookRow))
    .filter((b): b is Book => Boolean(b));
}

export async function fetchSupabaseBooks(): Promise<Book[]> {
  if (cachedSupabaseBooks && cachedSupabaseBooks.expiresAt > Date.now()) {
    return cachedSupabaseBooks.items;
  }
  if (supabaseFetchInFlight) {
    return supabaseFetchInFlight;
  }

  supabaseFetchInFlight = (async () => {
    try {
      const fromBooks = await querySupabaseTable('books');
      const items = fromBooks.length > 0 ? fromBooks : await querySupabaseTable('livros');
      cachedSupabaseBooks = { items, expiresAt: Date.now() + 60_000 };
      return items;
    } catch {
      return [];
    } finally {
      supabaseFetchInFlight = null;
    }
  })();

  return supabaseFetchInFlight;
}

export async function syncBookToSupabase(book: Book): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const { url, key } = getSupabaseConfig();
  const payload = {
    book_id: book.bookId,
    author_id: book.authorId,
    title: book.title,
    author_name: book.authorName,
    ...(book.translatorName ? { translator_name: book.translatorName } : {}),
    synopsis: book.synopsis,
    ...(book.coverUrl && !book.coverUrl.startsWith('data:') ? { cover_url: book.coverUrl } : {}),
    work_type: book.workType || 'livro',
    genres: book.genres,
    book_status: book.bookStatus,
    total_chapters: book.totalChapters,
    total_volumes: book.totalVolumes,
    reads_count: book.readsCount,
  };

  try {
    const res = await fetch(`${url}/rest/v1/books`, {
      method: 'POST',
      headers: {
        ...buildSupabaseHeaders(key),
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      invalidateSupabaseBooksCache();
    }
  } catch {
    // Non-fatal if Supabase table or RLS is not yet provisioned
  }
}
