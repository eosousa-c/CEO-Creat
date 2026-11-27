import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function resolveStorageRoot(): string {
  const custom = process.env.STORAGE_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.resolve(process.cwd(), '.pocket-story-data');
}

export interface StoredFileRecord {
  fileId: string;
  ownerUid: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'pdf' | 'cover';
  sha256: string;
  bookId?: string;
  createdAt: string;
}

export interface PersistentUploadSession {
  uploadId: string;
  uid: string;
  fileName: string;
  mimeType: string;
  kind: 'pdf' | 'cover';
  bookId?: string;
  totalChunks: number;
  chunkSize: number;
  totalSize: number;
  receivedChunks: number[];
  createdAt: string;
  updatedAt: string;
}

export interface BookAccessRecord {
  bookId: string;
  authorId: string;
  earlyAccess: boolean;
  moderationStatus: 'aprovado' | 'pendente' | 'suspenso';
  updatedAt: string;
}

export interface WebhookEntitlementRecord {
  uid?: string;
  email: string;
  planId: 'free' | 'leitor_plus' | 'autor_pro';
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
  subscriptionId?: string;
  customerId?: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  updatedAt: string;
}

export interface QuotaUsageRecord {
  storageUsedBytes: number;
  monthlyUploads: Record<string, number>;
  updatedAt: string;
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

function ensureDirs(root: string): {
  root: string;
  filesDir: string;
  uploadsDir: string;
  dbDir: string;
} {
  const filesDir = path.join(root, 'files');
  const uploadsDir = path.join(root, 'uploads');
  const dbDir = path.join(root, 'db');
  fs.mkdirSync(filesDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(dbDir, { recursive: true });
  return { root, filesDir, uploadsDir, dbDir };
}

// High-concurrency write-through cache keyed by resolved storage root + store name
const memoryStoreCache = new Map<string, unknown>();
const uploadSessionCache = new Map<string, PersistentUploadSession>();
const MAX_UPLOAD_SESSION_CACHE = 20_000;

function cacheKey(storeName: string): string {
  return `${resolveStorageRoot()}::${storeName}`;
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readCachedStore<T>(storeName: string, filePath: string, createFallback: () => T): T {
  const key = cacheKey(storeName);
  if (memoryStoreCache.has(key)) {
    return memoryStoreCache.get(key) as T;
  }
  const loaded = readJsonFile<T>(filePath, createFallback());
  memoryStoreCache.set(key, loaded);
  return loaded;
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function writeCachedStore(storeName: string, filePath: string, value: unknown): void {
  memoryStoreCache.set(cacheKey(storeName), value);
  writeJsonAtomic(filePath, value);
}

export function getStoragePaths() {
  return ensureDirs(resolveStorageRoot());
}

// --- Upload Sessions (Persisted on Disk) ---

function uploadSessionMetaPath(uploadId: string): string {
  const safeId = path.basename(uploadId);
  return path.join(getStoragePaths().uploadsDir, safeId, 'meta.json');
}

export function getUploadChunkPath(uploadId: string, chunkIndex: number): string {
  const safeId = path.basename(uploadId);
  return path.join(getStoragePaths().uploadsDir, safeId, `${chunkIndex}.bin`);
}

function uploadSessionCacheKey(uploadId: string): string {
  return `${resolveStorageRoot()}::upload::${path.basename(uploadId)}`;
}

export function saveUploadSession(session: PersistentUploadSession): void {
  const sessionDir = path.dirname(uploadSessionMetaPath(session.uploadId));
  fs.mkdirSync(sessionDir, { recursive: true });
  if (uploadSessionCache.size >= MAX_UPLOAD_SESSION_CACHE) {
    const oldestKey = uploadSessionCache.keys().next().value;
    if (oldestKey) uploadSessionCache.delete(oldestKey);
  }
  uploadSessionCache.set(uploadSessionCacheKey(session.uploadId), session);
  writeJsonAtomic(uploadSessionMetaPath(session.uploadId), session);
}

export function getUploadSession(uploadId: string): PersistentUploadSession | null {
  const key = uploadSessionCacheKey(uploadId);
  const cached = uploadSessionCache.get(key);
  if (cached) return cached;
  const metaPath = uploadSessionMetaPath(uploadId);
  if (!fs.existsSync(metaPath)) return null;
  const loaded = readJsonFile<PersistentUploadSession | null>(metaPath, null);
  if (loaded) {
    uploadSessionCache.set(key, loaded);
  }
  return loaded;
}

export function writeUploadChunkBinary(
  uploadId: string,
  chunkIndex: number,
  data: Buffer
): PersistentUploadSession | null {
  const session = getUploadSession(uploadId);
  if (!session) return null;
  const chunkPath = getUploadChunkPath(uploadId, chunkIndex);
  const tmpChunk = `${chunkPath}.tmp`;
  fs.writeFileSync(tmpChunk, data);
  fs.renameSync(tmpChunk, chunkPath);

  if (!session.receivedChunks.includes(chunkIndex)) {
    session.receivedChunks.push(chunkIndex);
    session.receivedChunks.sort((a, b) => a - b);
  }
  session.updatedAt = new Date().toISOString();
  saveUploadSession(session);
  return session;
}

export function cleanupUploadSession(uploadId: string): void {
  const safeId = path.basename(uploadId);
  uploadSessionCache.delete(uploadSessionCacheKey(safeId));
  const dir = path.join(getStoragePaths().uploadsDir, safeId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function validateMagicHeader(filePath: string, mimeType: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return false;

    if (mimeType === 'application/pdf') {
      return buf.subarray(0, 5).toString('ascii') === '%PDF-';
    }
    if (mimeType === 'image/png') {
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    if (mimeType === 'image/jpeg') {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mimeType === 'image/webp') {
      return (
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        bytesRead >= 12 &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    }
    if (mimeType === 'image/gif') {
      const sig = buf.subarray(0, 6).toString('ascii');
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    return false;
  } catch {
    return false;
  }
}

export function assembleUploadSessionToFile(
  session: PersistentUploadSession,
  targetFileId: string
): {
  ok: boolean;
  error?: string;
  missingChunk?: number;
  actualSize?: number;
  sha256?: string;
  filePath?: string;
} {
  const { filesDir } = getStoragePaths();
  const safeFileId = path.basename(targetFileId);
  const outPath = path.join(filesDir, safeFileId);
  const tmpOut = `${outPath}.assembling`;
  const hash = crypto.createHash('sha256');
  let actualSize = 0;

  try {
    const outFd = fs.openSync(tmpOut, 'w');
    try {
      for (let i = 0; i < session.totalChunks; i++) {
        const partPath = getUploadChunkPath(session.uploadId, i);
        if (!fs.existsSync(partPath)) {
          return {
            ok: false,
            error: `Parte ${i + 1} de ${session.totalChunks} ausente. Retome o envio.`,
            missingChunk: i,
          };
        }
        const chunkBuf = fs.readFileSync(partPath);
        hash.update(chunkBuf);
        fs.writeSync(outFd, chunkBuf);
        actualSize += chunkBuf.length;
      }
    } finally {
      fs.closeSync(outFd);
    }

    if (actualSize !== session.totalSize) {
      fs.rmSync(tmpOut, { force: true });
      return {
        ok: false,
        error: `Tamanho montado (${actualSize} bytes) diverge do esperado (${session.totalSize} bytes).`,
      };
    }

    if (!validateMagicHeader(tmpOut, session.mimeType)) {
      fs.rmSync(tmpOut, { force: true });
      return {
        ok: false,
        error:
          session.mimeType === 'application/pdf'
            ? 'O arquivo enviado não possui cabeçalho PDF válido.'
            : 'A imagem enviada não corresponde ao formato declarado.',
      };
    }

    fs.renameSync(tmpOut, outPath);
    cleanupUploadSession(session.uploadId);
    return {
      ok: true,
      actualSize,
      sha256: hash.digest('hex'),
      filePath: outPath,
    };
  } catch (err) {
    fs.rmSync(tmpOut, { force: true });
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erro ao montar arquivo persistente.',
    };
  }
}

// --- Files Metadata Registry ---

function filesIndexPath(): string {
  return path.join(getStoragePaths().dbDir, 'files-index.json');
}

export function getAllStoredFiles(): Record<string, StoredFileRecord> {
  return readCachedStore<Record<string, StoredFileRecord>>(
    'files-index',
    filesIndexPath(),
    () => ({})
  );
}

export function saveStoredFileRecord(record: StoredFileRecord): void {
  const all = getAllStoredFiles();
  all[record.fileId] = record;
  writeCachedStore('files-index', filesIndexPath(), all);
}

export function getStoredFileRecord(fileId: string): StoredFileRecord | null {
  const safeId = path.basename(fileId);
  const all = getAllStoredFiles();
  return all[safeId] || null;
}

export function getStoredFileDiskPath(fileId: string): string {
  return path.join(getStoragePaths().filesDir, path.basename(fileId));
}

export function deleteStoredFile(fileId: string): StoredFileRecord | null {
  const safeId = path.basename(fileId);
  const all = getAllStoredFiles();
  const record = all[safeId] || null;
  if (record) {
    delete all[safeId];
    writeCachedStore('files-index', filesIndexPath(), all);
  }
  const diskPath = getStoredFileDiskPath(safeId);
  if (fs.existsSync(diskPath)) {
    fs.rmSync(diskPath, { force: true });
  }
  return record;
}

export function updateStoredFileBookLink(fileId: string, bookId: string): void {
  const safeId = path.basename(fileId);
  const all = getAllStoredFiles();
  if (all[safeId]) {
    all[safeId].bookId = bookId;
    writeCachedStore('files-index', filesIndexPath(), all);
  }
}

// --- Quotas Persistence ---

function quotasDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'quotas.json');
}

export function getAllQuotas(): Record<string, QuotaUsageRecord> {
  return readCachedStore<Record<string, QuotaUsageRecord>>(
    'quotas',
    quotasDbPath(),
    () => ({})
  );
}

export function saveUserQuotaRecord(uid: string, record: QuotaUsageRecord): void {
  const all = getAllQuotas();
  all[uid] = record;
  writeCachedStore('quotas', quotasDbPath(), all);
}

// --- Book Access Registry (authorId, earlyAccess, moderationStatus) ---

function booksAccessDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'books-access.json');
}

function getAllBookAccess(): Record<string, BookAccessRecord> {
  return readCachedStore<Record<string, BookAccessRecord>>(
    'books-access',
    booksAccessDbPath(),
    () => ({})
  );
}

export function getBookAccessRecord(bookId: string): BookAccessRecord | null {
  const all = getAllBookAccess();
  return all[bookId] || null;
}

export function saveBookAccessRecord(record: BookAccessRecord): void {
  const all = getAllBookAccess();
  all[record.bookId] = record;
  writeCachedStore('books-access', booksAccessDbPath(), all);
}

export function deleteBookAccessRecord(bookId: string): void {
  const all = getAllBookAccess();
  if (all[bookId]) {
    delete all[bookId];
    writeCachedStore('books-access', booksAccessDbPath(), all);
  }
}

// --- Stripe Webhook Entitlements Persistence ---

function webhookEntitlementsPath(): string {
  return path.join(getStoragePaths().dbDir, 'webhooks-entitlements.json');
}

export interface WebhookEntitlementsStore {
  byUid: Record<string, WebhookEntitlementRecord>;
  byEmail: Record<string, WebhookEntitlementRecord>;
}

export function getWebhookEntitlementsStore(): WebhookEntitlementsStore {
  return readCachedStore<WebhookEntitlementsStore>(
    'webhooks-entitlements',
    webhookEntitlementsPath(),
    () => ({
      byUid: {},
      byEmail: {},
    })
  );
}

export function saveWebhookEntitlementRecord(record: WebhookEntitlementRecord): void {
  const store = getWebhookEntitlementsStore();
  if (record.uid) {
    store.byUid[record.uid] = record;
  }
  if (record.email) {
    store.byEmail[record.email.toLowerCase()] = record;
  }
  writeCachedStore('webhooks-entitlements', webhookEntitlementsPath(), store);
}

export function findWebhookEntitlement(
  uid?: string,
  email?: string
): WebhookEntitlementRecord | null {
  const store = getWebhookEntitlementsStore();
  if (uid && store.byUid[uid]) {
    return store.byUid[uid];
  }
  if (email && store.byEmail[email.toLowerCase()]) {
    return store.byEmail[email.toLowerCase()];
  }
  return null;
}

// --- Scheduled Publishing Jobs Persistence ---

function schedulesDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'schedules.json');
}

export function getAllSchedules(): Record<string, ServerScheduleJob> {
  return readCachedStore<Record<string, ServerScheduleJob>>(
    'schedules',
    schedulesDbPath(),
    () => ({})
  );
}

export function saveAllSchedules(all: Record<string, ServerScheduleJob>): void {
  writeCachedStore('schedules', schedulesDbPath(), all);
}

// --- Delegated Admins Persistence (Assigned by root admin ofsousa02@gmail.com) ---

export interface DelegatedAdminRecord {
  uid: string;
  email: string;
  displayName: string;
  grantedByEmail: string;
  createdAt: string;
}

function delegatedAdminsDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'delegated-admins.json');
}

export function getAllDelegatedAdmins(): Record<string, DelegatedAdminRecord> {
  return readCachedStore<Record<string, DelegatedAdminRecord>>(
    'delegated-admins',
    delegatedAdminsDbPath(),
    () => ({})
  );
}

export function saveDelegatedAdminRecord(record: DelegatedAdminRecord): void {
  const all = getAllDelegatedAdmins();
  all[record.uid] = record;
  writeCachedStore('delegated-admins', delegatedAdminsDbPath(), all);
}

export function removeDelegatedAdminRecord(uid: string): boolean {
  const all = getAllDelegatedAdmins();
  if (!all[uid]) return false;
  delete all[uid];
  writeCachedStore('delegated-admins', delegatedAdminsDbPath(), all);
  return true;
}

export function isDelegatedAdmin(uid?: string, email?: string): boolean {
  const all = getAllDelegatedAdmins();
  if (uid && all[uid]) return true;
  if (email) {
    const target = email.toLowerCase();
    return Object.values(all).some((a) => a.email.toLowerCase() === target);
  }
  return false;
}

// --- Site Availability / Maintenance Mode (Root Admin Controlled) ---

export interface SiteStatusRecord {
  isClosed: boolean;
  closedMessage: string;
  updatedAt: string;
  updatedByEmail: string;
}

function siteStatusDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'site-status.json');
}

export function getSiteStatusRecord(): SiteStatusRecord {
  return readCachedStore<SiteStatusRecord>('site-status', siteStatusDbPath(), () => ({
    isClosed: false,
    closedMessage:
      'O KomaFolio está temporariamente fechado para manutenção pelo administrador. Voltamos em breve!',
    updatedAt: new Date(0).toISOString(),
    updatedByEmail: '',
  }));
}

export function saveSiteStatusRecord(record: SiteStatusRecord): SiteStatusRecord {
  writeCachedStore('site-status', siteStatusDbPath(), record);
  return record;
}

// --- OAuth Token Revocation Registry (/oauth/revoke) ---

export interface RevokedTokenRecord {
  tokenHash: string;
  uid: string;
  revokedAt: string;
  expiresAtMs: number;
}

function revokedTokensDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'revoked-tokens.json');
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function getRevokedTokensMap(): Record<string, RevokedTokenRecord> {
  return readCachedStore<Record<string, RevokedTokenRecord>>(
    'revoked-tokens',
    revokedTokensDbPath(),
    () => ({})
  );
}

export function revokeBearerToken(rawToken: string, uid: string): void {
  const clean = rawToken.trim();
  if (!clean) return;
  const all = getRevokedTokensMap();
  const now = Date.now();
  // Prune expired entries older than 7 days
  for (const [k, v] of Object.entries(all)) {
    if (v.expiresAtMs < now) {
      delete all[k];
    }
  }
  const tokenHash = hashToken(clean);
  all[tokenHash] = {
    tokenHash,
    uid,
    revokedAt: new Date().toISOString(),
    expiresAtMs: now + 7 * 24 * 60 * 60 * 1000,
  };
  writeCachedStore('revoked-tokens', revokedTokensDbPath(), all);
}

export function isBearerTokenRevoked(rawToken: string): boolean {
  const clean = rawToken.trim();
  if (!clean) return false;
  const all = getRevokedTokensMap();
  const entry = all[hashToken(clean)];
  if (!entry) return false;
  return entry.expiresAtMs >= Date.now();
}

// --- API v1 Scan Chapters Feed (/api/v1/scan/chapters) ---

export interface ScanChapterRecord {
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

function scanChaptersDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'scan-chapters.json');
}

export function getAllScanChapters(): Record<string, ScanChapterRecord> {
  return readCachedStore<Record<string, ScanChapterRecord>>(
    'scan-chapters',
    scanChaptersDbPath(),
    () => ({})
  );
}

export function saveScanChapterRecord(record: ScanChapterRecord): ScanChapterRecord {
  const all = getAllScanChapters();
  all[record.id] = record;
  writeCachedStore('scan-chapters', scanChaptersDbPath(), all);
  return record;
}

// --- API v1 Conn Activity, Lists, Favorites & Chapter Reads ---

export type ConnReadingListStatus = 'lendo' | 'concluido' | 'pausado' | 'planejado';

export interface ConnMangaStatusRecord {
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

export interface ConnChapterReadRecord {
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

export interface UserConnState {
  uid: string;
  statuses: Record<string, ConnMangaStatusRecord>;
  chapterReads: ConnChapterReadRecord[];
  updatedAt: string;
}

function connActivityDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'conn-activity.json');
}

function getAllConnActivity(): Record<string, UserConnState> {
  return readCachedStore<Record<string, UserConnState>>(
    'conn-activity',
    connActivityDbPath(),
    () => ({})
  );
}

export function getUserConnState(uid: string): UserConnState {
  const all = getAllConnActivity();
  return (
    all[uid] || {
      uid,
      statuses: {},
      chapterReads: [],
      updatedAt: new Date().toISOString(),
    }
  );
}

export function saveUserConnState(uid: string, state: UserConnState): UserConnState {
  const all = getAllConnActivity();
  all[uid] = state;
  writeCachedStore('conn-activity', connActivityDbPath(), all);
  return state;
}

// --- OAuth UserInfo Profile Metadata Cache (/oauth/userinfo) ---

export interface OAuthUserInfoProfile {
  uid: string;
  name?: string;
  picture?: string;
  bio?: string;
  originLocation?: string;
  currentLocation?: string;
  role?: 'leitor' | 'autor';
  updatedAt: string;
}

function oauthProfilesDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'oauth-profiles.json');
}

export function getOAuthUserInfoProfile(uid: string): OAuthUserInfoProfile | null {
  const all = readCachedStore<Record<string, OAuthUserInfoProfile>>(
    'oauth-profiles',
    oauthProfilesDbPath(),
    () => ({})
  );
  return all[uid] || null;
}

export function saveOAuthUserInfoProfile(profile: OAuthUserInfoProfile): void {
  const all = readCachedStore<Record<string, OAuthUserInfoProfile>>(
    'oauth-profiles',
    oauthProfilesDbPath(),
    () => ({})
  );
  all[profile.uid] = profile;
  writeCachedStore('oauth-profiles', oauthProfilesDbPath(), all);
}

// --- Persistent Stripe Payment Link / Monthly Invoice Config (US$ 2.00/mês) ---

export interface StripeBillingConfigRecord {
  paymentLinkUrl: string;
  amountCents: number;
  currency: 'usd';
  updatedAt: string;
  updatedByEmail: string;
}

function stripeBillingConfigDbPath(): string {
  return path.join(getStoragePaths().dbDir, 'stripe-billing-config.json');
}

export function getStripeBillingConfigRecord(): StripeBillingConfigRecord {
  const envLink =
    process.env.STRIPE_PAYMENT_LINK_URL?.trim() ||
    process.env.VITE_STRIPE_PAYMENT_LINK_URL?.trim() ||
    '';
  const stored = readCachedStore<StripeBillingConfigRecord>(
    'stripe-billing-config',
    stripeBillingConfigDbPath(),
    () => ({
      paymentLinkUrl: envLink,
      amountCents: 200,
      currency: 'usd',
      updatedAt: new Date(0).toISOString(),
      updatedByEmail: 'system',
    })
  );
  return {
    paymentLinkUrl: stored.paymentLinkUrl?.trim() || envLink,
    amountCents: 200,
    currency: 'usd',
    updatedAt: stored.updatedAt || new Date().toISOString(),
    updatedByEmail: stored.updatedByEmail || 'system',
  };
}

export function saveStripeBillingConfigRecord(
  record: StripeBillingConfigRecord
): StripeBillingConfigRecord {
  const normalized: StripeBillingConfigRecord = {
    paymentLinkUrl: record.paymentLinkUrl.trim(),
    amountCents: 200,
    currency: 'usd',
    updatedAt: record.updatedAt || new Date().toISOString(),
    updatedByEmail: record.updatedByEmail || 'system',
  };
  writeCachedStore('stripe-billing-config', stripeBillingConfigDbPath(), normalized);
  return normalized;
}

