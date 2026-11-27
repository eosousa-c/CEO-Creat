export type UserRole = 'leitor' | 'autor';
export type SubscriptionTier = 'free' | 'trial' | 'premium';
export type SubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'canceled'
  | 'incomplete';

export type WorkType =
  | 'livro'
  | 'manga'
  | 'manhwa'
  | 'webtoon'
  | 'hq'
  | 'novel'
  | 'novelchat';

export const WORK_TYPE_LABELS: Record<WorkType, string> = {
  livro: 'Livro',
  manga: 'Mangá',
  manhwa: 'Manhwa',
  webtoon: 'Webtoon',
  hq: 'HQ / Quadrinho',
  novel: 'Light Novel',
  novelchat: 'NovelChat',
};

export type BookStatus = 'completa' | 'em_andamento';
export type ModerationStatus = 'aprovado' | 'pendente' | 'suspenso';
export type ScheduleFrequency =
  | 'manual'
  | 'diaria'
  | 'dia_sim_dia_nao'
  | 'semanal'
  | 'quinzenal';
export type PublishStatus = 'agendado' | 'publicado' | 'falhou' | 'pausado';
export type ReadingMode = 'pagina' | 'rolagem';
export type ReadingDirection = 'ltr' | 'rtl' | 'vertical';
export type PageTransition = 'fade' | 'slide' | 'curl';

export interface NovelChatMessage {
  id: string;
  sender: string;
  side: 'left' | 'right' | 'narrator';
  text: string;
  avatarColor?: string;
}

export const BLUEPRINT_LIMITS = {
  DISPLAY_NAME_MIN: 1,
  DISPLAY_NAME_MAX: 80,
  BIO_MAX: 400,
  LOCATION_MAX: 100,
  TITLE_MIN: 1,
  TITLE_MAX: 140,
  AUTHOR_NAME_MIN: 2,
  AUTHOR_NAME_MAX: 100,
  TRANSLATOR_NAME_MAX: 100,
  SYNOPSIS_MIN: 10,
  SYNOPSIS_MAX: 2000,
  GENRE_MAX_COUNT: 15,
  GENRE_NAME_MAX: 60,
  SUSPENSION_REASON_MAX: 300,
  BOOKMARK_MAX_COUNT: 30,
  BOOKMARK_MAX_LEN: 160,
  COMMENT_MAX: 1000,
  COMMUNITY_MSG_MAX: 600,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
} as const;

export const DEFAULT_GENRES = [
  'Ação',
  'Aventura',
  'Romance',
  'Comédia',
  'Drama',
  'Fantasia',
  'Sobrenatural',
  'Mistério',
  'Suspense',
  'Terror',
  'Ficção Científica',
  'Histórico',
  'Cotidiano',
  'Escolar',
  'Esportes',
  'Artes Marciais',
  'Cultivo / Xianxia',
  'Wuxia',
  'Isekai',
  'Reencarnação',
  'CEO / Bilionário',
  'Vingança',
  'Harem',
  'Harem Inverso',
  'LGBT+',
  "BL (Boys' Love)",
  "GL (Girls' Love)",
  'Yaoi',
  'Yuri',
  'Shounen',
  'Shoujo',
  'Seinen',
  'Josei',
  'Magia',
  'Superpoderes',
  'Vampiros',
  'Zumbis',
  'Mecha',
  'Psicológico',
  'Policial',
  'Tragédia',
  'Música',
  'Culinária',
  'NovelChat',
  'One-Shot',
] as const;

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoUrl?: string;
  bio?: string;
  originLocation?: string;
  currentLocation?: string;
  role: UserRole;
  favoriteGenres?: string[];
  followedBookIds?: string[];
  onboardingCompleted: boolean;
  subscriptionTier: SubscriptionTier;
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt?: string;
  storageUsedBytes: number;
  monthlyUploadsCount: number;
  darkMode: boolean;
  notificationsEnabled: boolean;
  suspended?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PublicProfile {
  uid: string;
  displayName: string;
  photoUrl?: string;
  bio?: string;
  originLocation?: string;
  currentLocation?: string;
  role: UserRole;
  updatedAt?: unknown;
}

export interface AdminGrant {
  uid: string;
  email: string;
  displayName: string;
  grantedByEmail: string;
  createdAt?: unknown;
}

export interface Book {
  bookId: string;
  authorId: string;
  title: string;
  authorName: string;
  translatorName?: string;
  synopsis: string;
  coverUrl?: string;
  workType?: WorkType;
  genres: string[];
  customTags?: string[];
  bookStatus: BookStatus;
  moderationStatus: ModerationStatus;
  suspensionReason?: string;
  isAdminAuthor: boolean;
  scheduleFrequency: ScheduleFrequency;
  schedulePaused: boolean;
  totalChapters: number;
  totalVolumes: number;
  readsCount: number;
  earlyAccess: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BookChapter {
  chapterId: string;
  bookId: string;
  authorId: string;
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
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BookVolume {
  volumeId: string;
  bookId: string;
  authorId: string;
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
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BookComment {
  commentId: string;
  bookId: string;
  userId: string;
  authorName: string;
  authorPhotoUrl?: string;
  authorOrigin?: string;
  authorLocation?: string;
  parentCommentId?: string;
  replyToAuthorName?: string;
  unitId?: string;
  unitTitle?: string;
  text: string;
  likesCount: number;
  likedBy?: string[];
  createdAt?: unknown;
}

export type CommunityChannelId =
  | 'geral'
  | 'recomendacoes'
  | 'mangas_hqs'
  | 'novelchat'
  | 'criadores';

export const COMMUNITY_CHANNELS: Array<{
  id: CommunityChannelId;
  label: string;
  description: string;
}> = [
  {
    id: 'geral',
    label: '#geral',
    description: 'Ponto de encontro aberto para toda a galera do KomaFolio bater papo!',
  },
  {
    id: 'recomendacoes',
    label: '#recomendacoes',
    description: 'Indique mangás, manhwas, livros e Webtoons imperdíveis.',
  },
  {
    id: 'mangas_hqs',
    label: '#mangas-e-hqs',
    description: 'Discussões sobre capítulos, teorias e artes de Mangás, HQs e Webtoons.',
  },
  {
    id: 'novelchat',
    label: '#novelchat',
    description: 'Compartilhe e comente histórias de NovelChat e Light Novels.',
  },
  {
    id: 'criadores',
    label: '#criadores',
    description: 'Dicas de roteiro, desenho, tradução e publicação gratuita para autores.',
  },
];

export interface CommunityMessage {
  messageId: string;
  channel: CommunityChannelId;
  userId: string;
  authorName: string;
  authorPhotoUrl?: string;
  authorRole: UserRole | 'admin';
  authorOrigin?: string;
  authorLocation?: string;
  text: string;
  createdAt?: unknown;
}

export interface ReadProgress {
  userId: string;
  bookId: string;
  title: string;
  chapterId?: string;
  volumeId?: string;
  unitLabel?: string;
  currentPage: number;
  totalPages: number;
  percent: number;
  scrollOffset: number;
  favorite: boolean;
  bookmarks?: string[];
  completedUnitIds?: string[];
  lastReadAt?: unknown;
}

export interface LocalReadProgressEntry extends ReadProgress {
  clientUpdatedAtMs?: number;
  pendingSync?: boolean;
}

export interface UnitReadProgress {
  bookId: string;
  unitId: string;
  unitType: 'chapter' | 'volume';
  unitLabel: string;
  currentPage: number;
  totalPages: number;
  percent: number;
  scrollOffset: number;
  updatedAtMs: number;
}

export interface PdfTextHighlight {
  id: string;
  unitKey: string;
  pageNumber: number;
  text: string;
  color: 'amber' | 'rose' | 'teal';
  note?: string;
  createdAt: string;
}

export interface ScheduleExecutionEntry {
  timestamp: string;
  outcome: 'agendado' | 'sucesso' | 'falha' | 'nova_tentativa' | 'pausado' | 'retomado';
  message: string;
}

export interface ServerScheduleJob {
  scheduleId: string;
  bookId: string;
  unitType: 'chapter' | 'volume';
  unitId: string;
  authorUid: string;
  bookTitle: string;
  unitTitle: string;
  fileId?: string;
  scheduledAt: string;
  status: 'agendado' | 'publicado' | 'falhou' | 'pausado';
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lastError: string | null;
  notifyFollowers: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  history: ScheduleExecutionEntry[];
}

export interface AppNotification {
  id: string;
  userId: string;
  type: 'publicacao' | 'moderacao' | 'assinatura' | 'agendamento';
  title: string;
  message: string;
  read: boolean;
  createdAt?: unknown;
}

export interface ModerationReport {
  reportId: string;
  bookId: string;
  bookTitle: string;
  reporterId: string;
  reason: string;
  status: 'aberta' | 'resolvida';
  createdAt?: unknown;
}

export interface AdminLog {
  logId: string;
  adminId: string;
  adminEmail: string;
  action: string;
  target: string;
  createdAt?: unknown;
}

export interface GenreItem {
  genreId: string;
  name: string;
  active: boolean;
  createdAt?: unknown;
}

export interface SubscriptionEntitlement {
  uid: string;
  email: string;
  isAdmin: boolean;
  isRootAdmin?: boolean;
  exemptFromStripe: boolean;
  tier: SubscriptionTier;
  status: SubscriptionStatus;
  planId: 'free' | 'leitor_plus' | 'autor_pro' | 'admin_unlimited';
  planName: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  storageLimitBytes: number | null;
  maxUploadsPerMonth: number | null;
  earlyAccess: boolean;
  paymentWarning: string | null;
  stripeConfigured: boolean;
  validatedAt: string;
}

export interface SiteStatusInfo {
  isClosed: boolean;
  closedMessage: string;
  updatedAt: string;
  updatedByEmail: string;
}

export interface ScanChapterItem {
  id: string;
  bookId: string;
  bookTitle: string;
  unitId: string;
  unitType: 'chapter' | 'volume';
  unitNumber: number;
  title: string;
  workType?: string;
  authorId: string;
  authorName?: string;
  publishedAt: string;
  updatedAt: string;
}

export type ConnReadingListStatus = 'lendo' | 'concluido' | 'pausado' | 'planejado';

export interface ConnMangaStatusItem {
  bookId: string;
  title: string;
  status: ConnReadingListStatus;
  favorite: boolean;
  percent: number;
  currentPage: number;
  totalPages: number;
  unitId?: string;
  unitLabel?: string;
  completedUnitIds: string[];
  updatedAt: string;
}

export interface ConnChapterReadItem {
  bookId: string;
  title?: string;
  unitId: string;
  unitType: 'chapter' | 'volume';
  unitLabel: string;
  currentPage: number;
  totalPages: number;
  percent: number;
  readAt: string;
}

export interface OAuthUserInfo {
  sub: string;
  uid: string;
  email: string;
  email_verified: boolean;
  name: string;
  picture?: string;
  bio?: string;
  originLocation?: string;
  currentLocation?: string;
  role: UserRole;
  isAdmin: boolean;
  isRootAdmin: boolean;
  updatedAt?: string;
}

