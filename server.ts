import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  authorizeBookRegistration,
  authorizeFileAccess,
  getUserQuotaUsage,
  recordUserFileUploadUsage,
  releaseUserFileStorageUsage,
  validateUploadQuota,
} from './src/server/quotaService.ts';
import {
  listSchedulesForCaller,
  markSchedulePublishedManually,
  processDueServerSchedules,
  registerServerScheduleJob,
  retryScheduleJobNow,
  setBookSchedulesPaused,
  startSchedulerWorker,
} from './src/server/schedulerService.ts';
import {
  assembleUploadSessionToFile,
  deleteStoredFile,
  getAllDelegatedAdmins,
  getAllScanChapters,
  getOAuthUserInfoProfile,
  getSiteStatusRecord,
  getStoragePaths,
  getStoredFileDiskPath,
  getStoredFileRecord,
  getUploadSession,
  getUserConnState,
  isBearerTokenRevoked,
  removeDelegatedAdminRecord,
  revokeBearerToken,
  saveDelegatedAdminRecord,
  saveOAuthUserInfoProfile,
  saveScanChapterRecord,
  saveSiteStatusRecord,
  saveStoredFileRecord,
  saveStripeBillingConfigRecord,
  saveUploadSession,
  saveUserConnState,
  updateStoredFileBookLink,
  writeUploadChunkBinary,
  type ConnChapterReadRecord,
  type ConnMangaStatusRecord,
  type ConnReadingListStatus,
  type PersistentUploadSession,
  type ScanChapterRecord,
} from './src/server/storageService.ts';
import {
  ADMIN_EMAIL,
  createStripeCheckoutSession,
  createStripePortalSession,
  fetchUserStripeInvoices,
  getBillingPublicConfig,
  getPlanCatalog,
  isDelegatedAdminCaller,
  isRootAdminCaller,
  MONTHLY_INVOICE_AMOUNT_CENTS,
  MONTHLY_INVOICE_CURRENCY,
  parseStripeWebhookEvent,
  sanitizeStripePaymentLinkUrl,
  startTrialPeriod,
  validateUserSubscription,
  verifyStripeCheckoutSession,
  type VerifiedAuthCaller,
} from './src/server/stripeSubscriptionService.ts';

dotenv.config();

function resolvePortAndHost(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let port = Number(process.env.PORT || 3000) || 3000;
  let host = process.env.HOST?.trim() || '0.0.0.0';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
        port = parsed;
      }
    } else if (args[i]?.startsWith('--port=')) {
      const parsed = Number(args[i].split('=')[1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
        port = parsed;
      }
    } else if (args[i] === '--host' && args[i + 1]) {
      host = args[i + 1].trim() || host;
    } else if (args[i]?.startsWith('--host=')) {
      host = args[i].split('=')[1]?.trim() || host;
    }
  }
  return { port, host };
}

const { port: PORT, host: HOST } = resolvePortAndHost();
const CHUNK_SIZE_BYTES = 1024 * 1024; // 1 MB binary chunks

type AsyncRouteHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<void> | void;

function asyncHandler(fn: AsyncRouteHandler) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
};

// Initialize Admin SDK strictly with projectId (verifyIdToken requires no IAM role)
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });

export interface AuthenticatedRequest extends Request {
  authUser?: VerifiedAuthCaller;
}

export type VerifyTokenFn = (idToken: string) => Promise<VerifiedAuthCaller>;

async function defaultVerifyFirebaseToken(idToken: string): Promise<VerifiedAuthCaller> {
  const decoded = await getAuth(adminApp).verifyIdToken(idToken);
  return {
    uid: decoded.uid,
    email: decoded.email || '',
    emailVerified: Boolean(decoded.email_verified),
    name: typeof decoded.name === 'string' ? decoded.name : undefined,
  };
}

function getSigningSecret(): string {
  return process.env.SIGNED_URL_SECRET?.trim() || 'komafolio-dev-signing-key';
}

export function signFileUrl(fileId: string, expiresAtMs: number): string {
  const payload = `${fileId}:${expiresAtMs}`;
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('hex');
  return `/api/files/${encodeURIComponent(fileId)}?exp=${expiresAtMs}&sig=${sig}`;
}

export function verifyFileSignature(fileId: string, exp: string, sig: string): boolean {
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Date.now()) return false;
  const expected = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`${fileId}:${expNum}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function createApiApp(options?: {
  verifyTokenFn?: VerifyTokenFn;
  driveFetchFn?: typeof fetch;
}): express.Express {
  getStoragePaths(); // Ensure persistent storage directories exist
  const verifyToken = options?.verifyTokenFn || defaultVerifyFirebaseToken;
  const driveFetch = options?.driveFetchFn || fetch;
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Lightweight gzip compression for JSON & text payloads under high concurrency (20k+ users)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (
      !acceptEncoding.includes('gzip') ||
      req.path.startsWith('/api/files/') ||
      req.path.startsWith('/api/drive/public/')
    ) {
      next();
      return;
    }

    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const serialized = JSON.stringify(body);
      if (serialized.length < 1024) {
        return origJson(body);
      }
      const compressed = zlib.gzipSync(serialized);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      return res.send(compressed);
    }) as Response['json'];

    next();
  });

  // Bounded sliding-window rate limiter on /api (supports 20k+ concurrent users behind shared NATs)
  const MAX_RATE_BUCKETS = 50_000;
  const requestBuckets = new Map<string, { count: number; resetAt: number }>();
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of requestBuckets) {
      if (entry.resetAt <= now) {
        requestBuckets.delete(k);
      }
    }
  }, 60_000);
  sweepTimer.unref();

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/webhooks/stripe' || req.path === '/health') {
      next();
      return;
    }

    const authHeader = req.headers.authorization;
    const clientIdentity =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? crypto
            .createHash('sha256')
            .update(authHeader.slice(7, 64))
            .digest('hex')
            .slice(0, 16)
        : req.ip || 'local';
    const key = `${clientIdentity}:${req.ip || 'local'}`;
    const now = Date.now();

    const bucket = requestBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (requestBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = requestBuckets.keys().next().value;
        if (oldestKey) requestBuckets.delete(oldestKey);
      }
      requestBuckets.set(key, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > 1200) {
      res.status(429).json({
        error: 'Muitas requisições em sequência. Aguarde alguns segundos e tente novamente.',
      });
      return;
    }
    next();
  });

  async function requireFirebaseAuth(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Token de autenticação ausente.' });
      return;
    }

    const idToken = header.slice('Bearer '.length).trim();
    if (!idToken || isBearerTokenRevoked(idToken)) {
      res.status(401).json({ error: 'Sessão revogada ou expirada. Faça login novamente.' });
      return;
    }

    try {
      req.authUser = await verifyToken(idToken);
      next();
    } catch {
      res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
    }
  }

  // Stripe Webhook must receive raw body before express.json()
  app.post(
    '/api/webhooks/stripe',
    express.raw({ type: 'application/json' }),
    (req: Request, res: Response) => {
      const signature = req.headers['stripe-signature'];
      if (typeof signature !== 'string') {
        res.status(400).json({ error: 'Cabeçalho stripe-signature ausente.' });
        return;
      }
      const result = parseStripeWebhookEvent(req.body as Buffer, signature);
      if (!result.handled) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json({
        received: true,
        eventType: result.eventType,
        summary: result.summary,
      });
    }
  );

  // Raw binary chunk upload route MUST be mounted BEFORE express.json()
  app.put(
    '/api/uploads/:uploadId/chunk',
    requireFirebaseAuth,
    express.raw({ type: 'application/octet-stream', limit: '4mb' }),
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const uploadId = path.basename(String(req.params.uploadId || ''));
      const session = getUploadSession(uploadId);

      if (!session || session.uid !== caller.uid) {
        res.status(404).json({ error: 'Sessão de envio não encontrada.' });
        return;
      }

      const rawIdx = req.query.index ?? req.headers['x-chunk-index'];
      const idx = Number(rawIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= session.totalChunks) {
        res.status(400).json({ error: 'Índice de parte inválido.' });
        return;
      }

      const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (chunkBuf.length === 0) {
        res.status(400).json({ error: 'Bloco binário vazio ou cabeçalho Content-Type inválido.' });
        return;
      }
      if (chunkBuf.length > session.chunkSize + 1024) {
        res.status(413).json({ error: 'Tamanho do bloco excede o limite permitido.' });
        return;
      }

      const updated = writeUploadChunkBinary(uploadId, idx, chunkBuf);
      if (!updated) {
        res.status(404).json({ error: 'Sessão de envio não encontrada.' });
        return;
      }

      res.json({
        uploadId: updated.uploadId,
        chunkIndex: idx,
        receivedCount: updated.receivedChunks.length,
        totalChunks: updated.totalChunks,
        receivedChunks: updated.receivedChunks,
      });
    }
  );

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      app: 'KomaFolio',
      persistentStorage: true,
      maxConcurrentConnections: 25000,
      writeThroughCache: true,
    });
  });

  // Site Availability / Maintenance Status (Root Admin Controlled)
  app.get('/api/site/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getSiteStatusRecord());
  });

  app.post(
    '/api/admin/site-status',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      if (!isRootAdminCaller(caller.email, caller.emailVerified)) {
        res.status(403).json({
          error: 'Apenas o administrador principal pode fechar ou reabrir o site.',
        });
        return;
      }

      const isClosed = Boolean(req.body?.isClosed);
      const rawMessage =
        typeof req.body?.closedMessage === 'string' ? req.body.closedMessage.trim() : '';
      const current = getSiteStatusRecord();
      const updated = saveSiteStatusRecord({
        isClosed,
        closedMessage:
          rawMessage.slice(0, 400) ||
          current.closedMessage ||
          'O KomaFolio está temporariamente fechado para manutenção pelo administrador. Voltamos em breve!',
        updatedAt: new Date().toISOString(),
        updatedByEmail: caller.email || ADMIN_EMAIL,
      });

      res.json(updated);
    }
  );

  // OAuth UserInfo & Revoke Endpoints (/oauth/userinfo & /oauth/revoke)
  app.get(
    '/oauth/userinfo',
    requireFirebaseAuth,
    asyncHandler(async (req: Request, res: Response) => {
      const authReq = req as AuthenticatedRequest;
      const caller = authReq.authUser!;
      const cachedProfile = getOAuthUserInfoProfile(caller.uid);
      const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
      const isAdmin = isRoot || isDelegatedAdminCaller(caller.uid, caller.email, caller.emailVerified);

      res.json({
        sub: caller.uid,
        uid: caller.uid,
        email: caller.email,
        email_verified: caller.emailVerified,
        name: cachedProfile?.name || caller.name || caller.email.split('@')[0] || 'Leitor',
        ...(cachedProfile?.picture ? { picture: cachedProfile.picture } : {}),
        ...(cachedProfile?.bio ? { bio: cachedProfile.bio } : {}),
        ...(cachedProfile?.originLocation ? { originLocation: cachedProfile.originLocation } : {}),
        ...(cachedProfile?.currentLocation ? { currentLocation: cachedProfile.currentLocation } : {}),
        role: cachedProfile?.role || 'leitor',
        isAdmin,
        isRootAdmin: isRoot,
        updatedAt: cachedProfile?.updatedAt || new Date().toISOString(),
      });
    })
  );

  app.post(
    '/oauth/userinfo',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const existing = getOAuthUserInfoProfile(caller.uid);
      const nextProfile = {
        uid: caller.uid,
        name:
          typeof req.body?.name === 'string' && req.body.name.trim()
            ? req.body.name.trim().slice(0, 80)
            : existing?.name || caller.name || caller.email.split('@')[0] || 'Leitor',
        picture:
          typeof req.body?.picture === 'string'
            ? req.body.picture.trim().slice(0, 1000)
            : existing?.picture,
        bio:
          typeof req.body?.bio === 'string'
            ? req.body.bio.trim().slice(0, 400)
            : existing?.bio,
        originLocation:
          typeof req.body?.originLocation === 'string'
            ? req.body.originLocation.trim().slice(0, 100)
            : existing?.originLocation,
        currentLocation:
          typeof req.body?.currentLocation === 'string'
            ? req.body.currentLocation.trim().slice(0, 100)
            : existing?.currentLocation,
        role: (req.body?.role === 'autor' ? 'autor' : existing?.role || 'leitor') as 'leitor' | 'autor',
        updatedAt: new Date().toISOString(),
      };
      saveOAuthUserInfoProfile(nextProfile);
      res.json(nextProfile);
    }
  );

  app.post(
    '/oauth/revoke',
    asyncHandler(async (req: Request, res: Response) => {
      const header = req.headers.authorization;
      const bearerToken =
        typeof header === 'string' && header.startsWith('Bearer ')
          ? header.slice('Bearer '.length).trim()
          : '';
      const bodyToken =
        typeof req.body?.token === 'string'
          ? req.body.token.trim()
          : typeof req.query?.token === 'string'
            ? req.query.token.trim()
            : '';
      const targetToken = bodyToken || bearerToken;

      if (!targetToken) {
        res.status(400).json({ error: 'Token não informado para revogação.' });
        return;
      }

      let uid = 'anonymous';
      try {
        const verified = await verifyToken(targetToken);
        uid = verified.uid;
      } catch {
        // Revoke opaque/expired token hash even if already expired
      }
      revokeBearerToken(targetToken, uid);
      res.json({
        revoked: true,
        revokedAt: new Date().toISOString(),
      });
    })
  );

  // API v1 Scan Chapters Feed (/api/v1/scan/chapters?since=<ISO>&limit=20&cursor=<id>)
  app.get('/api/v1/scan/chapters', (req: Request, res: Response) => {
    const rawLimit = Number(req.query.limit ?? 20);
    const limitNum = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.round(rawLimit)))
      : 20;
    const sinceRaw = typeof req.query.since === 'string' ? req.query.since.trim() : '';
    const sinceMs = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? Date.parse(sinceRaw) : null;
    const cursorId = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';

    let all = Object.values(getAllScanChapters()).sort((a, b) => {
      const timeDiff = Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
      if (timeDiff !== 0) return timeDiff;
      return b.id.localeCompare(a.id);
    });

    if (sinceMs !== null) {
      all = all.filter((item) => Date.parse(item.publishedAt) >= sinceMs);
    }

    const total = all.length;
    let startIndex = 0;
    if (cursorId) {
      const idx = all.findIndex((item) => item.id === cursorId);
      if (idx >= 0) {
        startIndex = idx + 1;
      }
    }

    const items = all.slice(startIndex, startIndex + limitNum);
    const hasMore = startIndex + items.length < all.length;
    const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].id : null;

    res.json({
      items,
      nextCursor,
      hasMore,
      total,
      limit: limitNum,
      ...(sinceRaw ? { since: sinceRaw } : {}),
    });
  });

  app.post(
    '/api/v1/scan/chapters',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const body = req.body || {};
      const bookId = typeof body.bookId === 'string' ? body.bookId.trim() : '';
      const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : '';
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const bookTitle = typeof body.bookTitle === 'string' ? body.bookTitle.trim() : 'Obra';
      if (!bookId || !unitId || !title) {
        res.status(400).json({ error: 'bookId, unitId e title são obrigatórios.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const id =
        typeof body.id === 'string' && body.id.trim()
          ? body.id.trim().slice(0, 128)
          : `${bookId}_${unitId}`;
      const record: ScanChapterRecord = {
        id,
        bookId: bookId.slice(0, 128),
        bookTitle: bookTitle.slice(0, 140),
        unitId: unitId.slice(0, 128),
        unitType: body.unitType === 'volume' ? 'volume' : 'chapter',
        unitNumber: Math.max(1, Math.round(Number(body.unitNumber) || 1)),
        title: title.slice(0, 140),
        ...(typeof body.workType === 'string' ? { workType: body.workType.slice(0, 40) } : {}),
        authorId: caller.uid,
        ...(typeof body.authorName === 'string'
          ? { authorName: body.authorName.trim().slice(0, 100) }
          : {}),
        publishedAt:
          typeof body.publishedAt === 'string' && !Number.isNaN(Date.parse(body.publishedAt))
            ? new Date(body.publishedAt).toISOString()
            : nowIso,
        updatedAt: nowIso,
      };
      saveScanChapterRecord(record);
      res.status(201).json({ item: record });
    }
  );

  // API v1 Reader Sync & Personal Library Endpoints (/api/v1/conn/*)
  function normalizeConnStatus(
    rawStatus: unknown,
    percent: number
  ): ConnReadingListStatus {
    if (
      rawStatus === 'lendo' ||
      rawStatus === 'concluido' ||
      rawStatus === 'pausado' ||
      rawStatus === 'planejado'
    ) {
      return rawStatus;
    }
    return percent >= 100 ? 'concluido' : 'lendo';
  }

  app.get(
    '/api/v1/conn/sync/activity',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const state = getUserConnState(caller.uid);
      res.json({
        uid: state.uid,
        statusesCount: Object.keys(state.statuses).length,
        chapterReadsCount: state.chapterReads.length,
        updatedAt: state.updatedAt,
      });
    }
  );

  app.post(
    '/api/v1/conn/sync/activity',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const body = req.body || {};
      const bookId = typeof body.bookId === 'string' ? body.bookId.trim() : '';
      if (!bookId) {
        res.status(400).json({ error: 'bookId é obrigatório para sincronizar atividade.' });
        return;
      }

      const state = getUserConnState(caller.uid);
      const existing = state.statuses[bookId];
      const nowIso = new Date().toISOString();
      const totalPages = Math.max(
        1,
        Math.round(Number(body.totalPages ?? existing?.totalPages ?? 1))
      );
      const currentPage = Math.max(
        1,
        Math.min(totalPages, Math.round(Number(body.currentPage ?? existing?.currentPage ?? 1)))
      );
      const percent =
        typeof body.percent === 'number' && Number.isFinite(body.percent)
          ? Math.max(0, Math.min(100, Math.round(body.percent)))
          : Math.min(100, Math.round((currentPage / totalPages) * 100));

      const completedSet = new Set<string>(existing?.completedUnitIds || []);
      if (Array.isArray(body.completedUnitIds)) {
        for (const u of body.completedUnitIds) {
          if (typeof u === 'string' && u.trim()) completedSet.add(u.trim());
        }
      }
      const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : existing?.unitId;
      if (unitId && (percent >= 100 || body.completed === true)) {
        completedSet.add(unitId);
      }

      const nextStatus: ConnMangaStatusRecord = {
        bookId,
        title:
          typeof body.title === 'string' && body.title.trim()
            ? body.title.trim().slice(0, 140)
            : existing?.title || 'Obra',
        status: normalizeConnStatus(body.status ?? existing?.status, percent),
        favorite:
          typeof body.favorite === 'boolean' ? body.favorite : Boolean(existing?.favorite),
        percent,
        currentPage,
        totalPages,
        ...(unitId ? { unitId } : {}),
        ...(typeof body.unitLabel === 'string' && body.unitLabel.trim()
          ? { unitLabel: body.unitLabel.trim().slice(0, 120) }
          : existing?.unitLabel
            ? { unitLabel: existing.unitLabel }
            : {}),
        completedUnitIds: Array.from(completedSet).slice(0, 300),
        updatedAt: nowIso,
      };
      state.statuses[bookId] = nextStatus;

      let latestRead: ConnChapterReadRecord | null = null;
      if (unitId) {
        latestRead = {
          bookId,
          title: nextStatus.title,
          unitId,
          unitType: body.unitType === 'volume' ? 'volume' : 'chapter',
          unitLabel:
            typeof body.unitLabel === 'string' && body.unitLabel.trim()
              ? body.unitLabel.trim().slice(0, 120)
              : existing?.unitLabel || unitId,
          currentPage,
          totalPages,
          percent,
          readAt: nowIso,
        };
        const filtered = state.chapterReads.filter(
          (r) => !(r.bookId === bookId && r.unitId === unitId)
        );
        state.chapterReads = [latestRead, ...filtered].slice(0, 250);
      }

      state.updatedAt = nowIso;
      saveUserConnState(caller.uid, state);

      res.json({
        synced: true,
        mangaStatus: nextStatus,
        ...(latestRead ? { chapterRead: latestRead } : {}),
        updatedAt: nowIso,
      });
    }
  );

  app.get(
    '/api/v1/conn/manga-status',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const state = getUserConnState(caller.uid);
      const bookId = typeof req.query.bookId === 'string' ? req.query.bookId.trim() : '';
      if (bookId) {
        const item = state.statuses[bookId] || null;
        res.json({ bookId, item });
        return;
      }
      const items = Object.values(state.statuses).sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      );
      res.json({ items, total: items.length });
    }
  );

  app.post(
    '/api/v1/conn/manga-status',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const body = req.body || {};
      const bookId = typeof body.bookId === 'string' ? body.bookId.trim() : '';
      if (!bookId) {
        res.status(400).json({ error: 'bookId é obrigatório.' });
        return;
      }
      const state = getUserConnState(caller.uid);
      const existing = state.statuses[bookId];
      const nowIso = new Date().toISOString();
      const percent =
        typeof body.percent === 'number' && Number.isFinite(body.percent)
          ? Math.max(0, Math.min(100, Math.round(body.percent)))
          : existing?.percent || 0;

      const updated: ConnMangaStatusRecord = {
        bookId,
        title:
          typeof body.title === 'string' && body.title.trim()
            ? body.title.trim().slice(0, 140)
            : existing?.title || 'Obra',
        status: normalizeConnStatus(body.status ?? existing?.status, percent),
        favorite:
          typeof body.favorite === 'boolean' ? body.favorite : Boolean(existing?.favorite),
        percent,
        currentPage: existing?.currentPage || 1,
        totalPages: existing?.totalPages || 1,
        ...(existing?.unitId ? { unitId: existing.unitId } : {}),
        ...(existing?.unitLabel ? { unitLabel: existing.unitLabel } : {}),
        completedUnitIds: existing?.completedUnitIds || [],
        updatedAt: nowIso,
      };
      state.statuses[bookId] = updated;
      state.updatedAt = nowIso;
      saveUserConnState(caller.uid, state);
      res.json({ item: updated });
    }
  );

  app.get(
    '/api/v1/conn/me/favorites',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const state = getUserConnState(caller.uid);
      const items = Object.values(state.statuses)
        .filter((item) => item.favorite)
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      res.json({ items, total: items.length });
    }
  );

  app.get(
    '/api/v1/conn/me/list',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const state = getUserConnState(caller.uid);
      const statusParam =
        typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
      let items = Object.values(state.statuses);
      if (
        statusParam === 'lendo' ||
        statusParam === 'concluido' ||
        statusParam === 'pausado' ||
        statusParam === 'planejado'
      ) {
        items = items.filter((item) => item.status === statusParam);
      }
      items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      res.json({
        status: statusParam || 'todos',
        items,
        total: items.length,
      });
    }
  );

  app.get(
    '/api/v1/conn/me/completed',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const state = getUserConnState(caller.uid);
      const items = Object.values(state.statuses)
        .filter(
          (item) =>
            item.status === 'concluido' ||
            item.percent >= 100 ||
            item.completedUnitIds.length > 0
        )
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      res.json({ items, total: items.length });
    }
  );

  app.get(
    '/api/v1/conn/me/chapter-reads',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const state = getUserConnState(caller.uid);
      const bookId = typeof req.query.bookId === 'string' ? req.query.bookId.trim() : '';
      const rawLimit = Number(req.query.limit ?? 50);
      const limitNum = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(200, Math.round(rawLimit)))
        : 50;
      const items = (
        bookId
          ? state.chapterReads.filter((r) => r.bookId === bookId)
          : state.chapterReads
      ).slice(0, limitNum);
      res.json({ items, total: items.length });
    }
  );

  // Subscription, Quota & Trial API
  app.get('/api/subscriptions/plans', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.json({ plans: getPlanCatalog() });
  });

  app.get(
    '/api/subscriptions/status',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const fallbackTier =
        typeof req.query.tier === 'string' ? req.query.tier : undefined;
      const fallbackTrialEndsAt =
        typeof req.query.trialEndsAt === 'string' ? req.query.trialEndsAt : null;

      const entitlement = await validateUserSubscription(caller, {
        tier: fallbackTier,
        trialEndsAt: fallbackTrialEndsAt,
      });
      res.json({ entitlement });
    })
  );

  app.get(
    '/api/subscriptions/quota',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const entitlement = await validateUserSubscription(caller);
      const usage = getUserQuotaUsage(caller.uid);
      res.json({ entitlement, usage });
    })
  );

  app.post(
    '/api/subscriptions/trial',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const result = startTrialPeriod(caller);
      res.json(result);
    }
  );

  app.post(
    '/api/subscriptions/checkout',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const planId =
        req.body?.planId === 'autor_pro' ? 'autor_pro' : 'leitor_plus';
      const origin =
        process.env.APP_URL?.trim() ||
        `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

      const result = await createStripeCheckoutSession({
        caller,
        planId,
        origin,
      });
      res.json(result);
    })
  );

  app.post(
    '/api/subscriptions/verify-session',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
      const entitlement = await verifyStripeCheckoutSession({ caller, sessionId });
      res.json({ entitlement });
    })
  );

  app.post(
    '/api/subscriptions/portal',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const origin =
        process.env.APP_URL?.trim() ||
        `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

      const result = await createStripePortalSession({ caller, origin });
      res.json(result);
    })
  );

  // Stripe Monthly Invoice & Payment Link API (US$ 2.00/mês)
  app.get('/api/billing/config', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getBillingPublicConfig());
  });

  app.post(
    '/api/admin/billing/stripe-link',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      if (!isRootAdminCaller(caller.email, caller.emailVerified)) {
        res.status(403).json({
          error: 'Apenas o administrador principal pode configurar o link de fatura do Stripe.',
        });
        return;
      }

      const rawUrl =
        typeof req.body?.paymentLinkUrl === 'string' ? req.body.paymentLinkUrl.trim() : '';
      const sanitized = sanitizeStripePaymentLinkUrl(rawUrl);
      if (sanitized === null) {
        res.status(400).json({
          error:
            'Link do Stripe inválido. Informe uma URL HTTPS válida (ex: https://buy.stripe.com/...).',
        });
        return;
      }

      saveStripeBillingConfigRecord({
        paymentLinkUrl: sanitized,
        amountCents: MONTHLY_INVOICE_AMOUNT_CENTS,
        currency: MONTHLY_INVOICE_CURRENCY,
        updatedAt: new Date().toISOString(),
        updatedByEmail: caller.email || ADMIN_EMAIL,
      });

      res.json(getBillingPublicConfig());
    }
  );

  app.get(
    '/api/billing/invoices',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const [entitlement, invoiceData] = await Promise.all([
        validateUserSubscription(caller),
        fetchUserStripeInvoices(caller),
      ]);
      res.json({
        entitlement,
        ...invoiceData,
      });
    })
  );

  // Server Book Access Registry (authorId, earlyAccess, moderationStatus)
  app.post(
    '/api/books/register',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const { bookId, earlyAccess, moderationStatus, linkedFileIds } = req.body || {};

      if (typeof bookId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(bookId)) {
        res.status(400).json({ error: 'Identificador de livro inválido.' });
        return;
      }

      const authRes = await authorizeBookRegistration({
        caller,
        bookId,
        earlyAccess: Boolean(earlyAccess),
        moderationStatus:
          moderationStatus === 'aprovado' ||
          moderationStatus === 'pendente' ||
          moderationStatus === 'suspenso'
            ? moderationStatus
            : undefined,
      });

      if (!authRes.ok) {
        res.status(authRes.statusCode || 403).json({ error: authRes.error });
        return;
      }

      if (Array.isArray(linkedFileIds)) {
        for (const fid of linkedFileIds) {
          if (typeof fid === 'string' && fid.trim()) {
            const rec = getStoredFileRecord(fid);
            if (
              rec &&
              (rec.ownerUid === caller.uid ||
                isRootAdminCaller(caller.email, caller.emailVerified))
            ) {
              updateStoredFileBookLink(fid, bookId);
            }
          }
        }
      }

      res.json({ record: authRes.record });
    })
  );

  // Persistent Binary Resumable Upload API
  app.post(
    '/api/uploads/init',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const { fileName, mimeType, totalSize, kind, bookId } = req.body || {};

      if (typeof fileName !== 'string' || !fileName.trim()) {
        res.status(400).json({ error: 'Nome do arquivo inválido.' });
        return;
      }

      const allowedMime = [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/gif',
      ];
      const normalizedMime = String(mimeType || '');
      if (!allowedMime.includes(normalizedMime)) {
        res.status(400).json({
          error: 'Formato não suportado. Envie arquivos PDF ou imagens JPG, PNG, WebP ou GIF.',
        });
        return;
      }

      const resolvedKind: 'pdf' | 'cover' =
        kind === 'cover' || normalizedMime.startsWith('image/') ? 'cover' : 'pdf';

      const sizeNum = Number(totalSize);
      if (!Number.isFinite(sizeNum) || sizeNum <= 0 || sizeNum > 500 * 1024 * 1024) {
        res.status(400).json({ error: 'Tamanho de arquivo inválido (máximo 500 MB).' });
        return;
      }

      if (resolvedKind === 'cover' && sizeNum > 15 * 1024 * 1024) {
        res.status(413).json({ error: 'Imagem excede o limite de 15 MB.' });
        return;
      }

      const quotaCheck = await validateUploadQuota({
        caller,
        kind: resolvedKind,
        incomingBytes: sizeNum,
      });

      if (!quotaCheck.allowed) {
        res.status(quotaCheck.statusCode || 403).json({
          error: quotaCheck.error,
          usage: quotaCheck.usage,
          entitlement: quotaCheck.entitlement,
        });
        return;
      }

      const chunkSize = CHUNK_SIZE_BYTES;
      const totalChunks = Math.max(1, Math.ceil(sizeNum / chunkSize));
      const uploadId = `upl_${caller.uid.slice(0, 6)}_${Date.now()}_${crypto
        .randomBytes(4)
        .toString('hex')}`;
      const nowIso = new Date().toISOString();

      const session: PersistentUploadSession = {
        uploadId,
        uid: caller.uid,
        fileName: fileName.trim().slice(0, 180),
        mimeType: normalizedMime,
        kind: resolvedKind,
        ...(typeof bookId === 'string' && bookId.trim() ? { bookId: bookId.trim() } : {}),
        totalChunks,
        chunkSize,
        totalSize: Math.round(sizeNum),
        receivedChunks: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      saveUploadSession(session);

      res.json({
        uploadId,
        chunkSize,
        totalChunks,
        receivedChunks: [],
      });
    })
  );

  app.get(
    '/api/uploads/:uploadId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const uploadId = path.basename(String(req.params.uploadId || ''));
      const session = getUploadSession(uploadId);

      if (!session || session.uid !== caller.uid) {
        res.status(404).json({ error: 'Sessão de envio não encontrada ou expirada.' });
        return;
      }

      res.json({
        uploadId: session.uploadId,
        fileName: session.fileName,
        totalSize: session.totalSize,
        chunkSize: session.chunkSize,
        totalChunks: session.totalChunks,
        receivedChunks: session.receivedChunks,
      });
    }
  );

  app.post(
    '/api/uploads/complete',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const { uploadId, bookId } = req.body || {};
      const session = getUploadSession(String(uploadId || ''));

      if (!session || session.uid !== caller.uid) {
        res.status(404).json({ error: 'Sessão de envio não encontrada.' });
        return;
      }

      const quotaCheck = await validateUploadQuota({
        caller,
        kind: session.kind,
        incomingBytes: session.totalSize,
      });
      if (!quotaCheck.allowed) {
        res.status(quotaCheck.statusCode || 403).json({ error: quotaCheck.error });
        return;
      }

      const safeExt =
        session.mimeType === 'application/pdf'
          ? '.pdf'
          : session.mimeType === 'image/png'
            ? '.png'
            : session.mimeType === 'image/webp'
              ? '.webp'
              : session.mimeType === 'image/gif'
                ? '.gif'
                : '.jpg';

      const fileId = `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}${safeExt}`;
      const assembled = assembleUploadSessionToFile(session, fileId);

      if (!assembled.ok) {
        res.status(400).json({
          error: assembled.error || 'Erro ao montar arquivo enviado.',
          receivedChunks: session.receivedChunks,
        });
        return;
      }

      const resolvedBookId =
        typeof bookId === 'string' && bookId.trim()
          ? bookId.trim()
          : session.bookId;

      saveStoredFileRecord({
        fileId,
        ownerUid: caller.uid,
        fileName: session.fileName,
        mimeType: session.mimeType,
        sizeBytes: session.totalSize,
        kind: session.kind,
        ...(resolvedBookId ? { bookId: resolvedBookId } : {}),
        sha256: assembled.sha256 || '',
        createdAt: new Date().toISOString(),
      });

      const updatedQuota = recordUserFileUploadUsage(
        caller.uid,
        session.kind,
        session.totalSize
      );

      // Cover images are referenced persistently with long TTL; PDFs use short renewable signed URLs
      const ttlMs =
        session.kind === 'cover'
          ? 365 * 24 * 60 * 60 * 1000
          : 4 * 60 * 60 * 1000;
      const signedUrl = signFileUrl(fileId, Date.now() + ttlMs);

      res.json({
        fileId,
        signedUrl,
        fileSizeBytes: session.totalSize,
        fileName: session.fileName,
        kind: session.kind,
        usage: updatedQuota,
      });
    })
  );

  // Authenticated short-lived URL signer with server-side permission & earlyAccess enforcement
  app.post(
    '/api/files/:fileId/sign',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const fileId = path.basename(String(req.params.fileId || ''));
      const record = getStoredFileRecord(fileId);

      if (!record || !fs.existsSync(getStoredFileDiskPath(fileId))) {
        res.status(404).json({ error: 'Arquivo não encontrado no armazenamento.' });
        return;
      }

      const requestedBookId =
        typeof req.body?.bookId === 'string' ? req.body.bookId : record.bookId;
      const perm = await authorizeFileAccess({
        caller,
        fileOwnerUid: record.ownerUid,
        bookId: requestedBookId,
      });

      if (!perm.allowed) {
        res.status(perm.statusCode || 403).json({ error: perm.error });
        return;
      }

      const signedUrl = signFileUrl(fileId, Date.now() + 2 * 60 * 60 * 1000);
      res.json({ fileId, signedUrl });
    })
  );

  app.delete(
    '/api/files/:fileId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const fileId = path.basename(String(req.params.fileId || ''));
      const record = getStoredFileRecord(fileId);

      if (!record) {
        res.status(404).json({ error: 'Arquivo não encontrado.' });
        return;
      }

      const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
      if (record.ownerUid !== caller.uid && !isRoot) {
        res.status(403).json({ error: 'Sem permissão para remover este arquivo.' });
        return;
      }

      const deleted = deleteStoredFile(fileId);
      if (deleted) {
        releaseUserFileStorageUsage(deleted.ownerUid, deleted.sizeBytes);
      }
      res.json({ deleted: true, fileId });
    }
  );

  // Signed Streaming Endpoint with full HTTP Byte-Range support (for on-demand PDF page loading)
  const handleFileServe = (req: Request, res: Response, headOnly: boolean) => {
    const fileId = path.basename(String(req.params.fileId || ''));
    const exp = String(req.query.exp || '');
    const sig = String(req.query.sig || '');

    if (!verifyFileSignature(fileId, exp, sig)) {
      res.status(403).json({ error: 'URL assinada inválida ou expirada.' });
      return;
    }

    const filePath = getStoredFileDiskPath(fileId);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Arquivo não encontrado no armazenamento.' });
      return;
    }

    const meta = getStoredFileRecord(fileId);
    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    const mime =
      meta?.mimeType ||
      (fileId.endsWith('.pdf')
        ? 'application/pdf'
        : fileId.endsWith('.png')
          ? 'image/png'
          : fileId.endsWith('.webp')
            ? 'image/webp'
            : fileId.endsWith('.gif')
              ? 'image/gif'
              : 'image/jpeg');

    const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, max-age=3600, stale-while-revalidate=86400');

    const rangeHeader = req.headers.range;
    if (!rangeHeader && req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const [rawStart, rawEnd] = rangeHeader.slice('bytes='.length).split('-');
      let start = rawStart ? Number(rawStart) : 0;
      let end = rawEnd ? Number(rawEnd) : totalSize - 1;

      if (!rawStart && rawEnd) {
        // Suffix byte range: bytes=-500
        const suffixLen = Number(rawEnd);
        start = Math.max(0, totalSize - suffixLen);
        end = totalSize - 1;
      }

      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end >= totalSize ||
        start > end
      ) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      const chunkLength = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(chunkLength));

      if (headOnly) {
        res.end();
        return;
      }

      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    if (headOnly) {
      res.end();
      return;
    }

    fs.createReadStream(filePath).pipe(res);
  };

  app.head('/api/files/:fileId', (req: Request, res: Response) =>
    handleFileServe(req, res, true)
  );
  app.get('/api/files/:fileId', (req: Request, res: Response) =>
    handleFileServe(req, res, false)
  );

  // Public Google Drive Streaming Proxy (serves Drive files marked "anyone reader" to all readers without CORS)
  const handleDrivePublicServe = async (req: Request, res: Response, headOnly: boolean) => {
    const fileId = String(req.params.fileId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(fileId)) {
      res.status(400).json({ error: 'ID do arquivo do Google Drive inválido.' });
      return;
    }

    const upstreamHeaders: Record<string, string> = {};
    if (typeof req.headers.range === 'string' && req.headers.range.startsWith('bytes=')) {
      upstreamHeaders.Range = req.headers.range;
    }

    const primaryUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
    const fallbackUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;

    let upstream = await driveFetch(primaryUrl, {
      method: headOnly ? 'HEAD' : 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
    });

    const primaryType = upstream.headers.get('content-type') || '';
    if ((!upstream.ok || primaryType.includes('text/html')) && upstream.status !== 206) {
      upstream = await driveFetch(fallbackUrl, {
        method: headOnly ? 'HEAD' : 'GET',
        headers: upstreamHeaders,
        redirect: 'follow',
      });
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    if ((!upstream.ok && upstream.status !== 206) || contentType.includes('text/html')) {
      res.status(404).json({
        error:
          'Arquivo do Google Drive indisponível ou privado. Verifique se o compartilhamento público está ativo.',
      });
      return;
    }

    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (headOnly || !upstream.body) {
      res.end();
      return;
    }

    const bodyStream = (await import('node:stream')).Readable.fromWeb(
      upstream.body as unknown as import('node:stream/web').ReadableStream
    );
    bodyStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    bodyStream.pipe(res);
  };

  app.head(
    '/api/drive/public/:fileId',
    asyncHandler((req: Request, res: Response) => handleDrivePublicServe(req, res, true))
  );
  app.get(
    '/api/drive/public/:fileId',
    asyncHandler((req: Request, res: Response) => handleDrivePublicServe(req, res, false))
  );

  // Server-side Scheduler Endpoints (success, failure, retry logs)
  app.get(
    '/api/schedules',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      processDueServerSchedules();
      const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
      const jobs = listSchedulesForCaller(caller.uid, isRoot);
      res.json({ jobs });
    }
  );

  app.post(
    '/api/schedules',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;

      const {
        bookId,
        unitType,
        unitId,
        bookTitle,
        unitTitle,
        fileId,
        scheduledAt,
        notifyFollowers,
      } = req.body || {};

      if (
        typeof bookId !== 'string' ||
        (unitType !== 'chapter' && unitType !== 'volume') ||
        typeof unitId !== 'string' ||
        typeof scheduledAt !== 'string' ||
        Number.isNaN(Date.parse(scheduledAt))
      ) {
        res.status(400).json({ error: 'Dados do agendamento inválidos.' });
        return;
      }

      const job = registerServerScheduleJob({
        bookId,
        unitType,
        unitId,
        authorUid: caller.uid,
        bookTitle: String(bookTitle || 'Obra'),
        unitTitle: String(unitTitle || 'Publicação'),
        ...(typeof fileId === 'string' && fileId.trim() ? { fileId: fileId.trim() } : {}),
        scheduledAt,
        notifyFollowers: Boolean(notifyFollowers),
      });

      res.json({ job });
    }
  );

  app.post(
    '/api/schedules/:scheduleId/retry',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const scheduleId = String(req.params.scheduleId || '');
      const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
      const result = retryScheduleJobNow(scheduleId, caller.uid, isRoot);

      if (!result.ok) {
        res.status(403).json({ error: result.error });
        return;
      }
      res.json({ job: result.job });
    }
  );

  app.post(
    '/api/schedules/mark-published',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const { bookId, unitType, unitId } = req.body || {};
      const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
      const job = markSchedulePublishedManually(
        String(bookId || ''),
        unitType === 'volume' ? 'volume' : 'chapter',
        String(unitId || ''),
        caller.uid,
        isRoot
      );
      res.json({ job });
    }
  );

  app.post(
    '/api/schedules/book/:bookId/pause',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      const bookId = String(req.params.bookId || '');
      const paused = Boolean(req.body?.paused);
      const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
      const jobs = setBookSchedulesPaused(bookId, caller.uid, isRoot, paused);
      res.json({ jobs });
    }
  );

  // Delegated Admins Registry (only ofsousa02@gmail.com can list, grant or revoke)
  app.get(
    '/api/admin/delegates',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      if (!isRootAdminCaller(caller.email, caller.emailVerified)) {
        res.status(403).json({ error: 'Acesso restrito ao administrador principal.' });
        return;
      }
      res.json({
        rootAdminEmail: ADMIN_EMAIL,
        delegates: Object.values(getAllDelegatedAdmins()),
      });
    }
  );

  app.post(
    '/api/admin/delegates',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      if (!isRootAdminCaller(caller.email, caller.emailVerified)) {
        res.status(403).json({
          error: 'Apenas o administrador principal (ofsousa02@gmail.com) pode adicionar administradores.',
        });
        return;
      }
      const { uid, email, displayName } = req.body || {};
      if (
        typeof uid !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(uid) ||
        typeof email !== 'string' ||
        !email.includes('@')
      ) {
        res.status(400).json({ error: 'Dados inválidos para promover administrador.' });
        return;
      }
      const record = {
        uid,
        email: email.trim().slice(0, 160),
        displayName: String(displayName || email.split('@')[0] || 'Administrador').slice(0, 80),
        grantedByEmail: ADMIN_EMAIL,
        createdAt: new Date().toISOString(),
      };
      saveDelegatedAdminRecord(record);
      res.json({ delegate: record });
    }
  );

  app.delete(
    '/api/admin/delegates/:uid',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const caller = req.authUser!;
      if (!isRootAdminCaller(caller.email, caller.emailVerified)) {
        res.status(403).json({
          error: 'Apenas o administrador principal (ofsousa02@gmail.com) pode remover administradores.',
        });
        return;
      }
      const targetUid = path.basename(String(req.params.uid || ''));
      const removed = removeDelegatedAdminRecord(targetUid);
      res.json({ removed, uid: targetUid });
    }
  );

  // Global Express Error Middleware (captures async errors & prevents silent failures)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    console.error(
      `[KomaFolio API Error] ${req.method} ${req.originalUrl}:`,
      err instanceof Error ? err.stack || err.message : err
    );
    if (res.headersSent) return;
    res.status(500).json({
      error: 'Erro interno no servidor. Tente novamente em instantes.',
    });
  });

  return app;
}

export async function startServer() {
  process.on('unhandledRejection', (reason) => {
    console.error('[KomaFolio unhandledRejection]', reason);
  });
  process.on('uncaughtExceptionMonitor', (err) => {
    console.error('[KomaFolio uncaughtException]', err);
  });

  const app = createApiApp();
  startSchedulerWorker(30_000);

  // Vite Dev Middleware or Static Production Build
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        maxAge: '1h',
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`Server started on port ${PORT}`);
    console.log(`KomaFolio server listening on http://${HOST}:${PORT}`);
  });
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.maxConnections = 25_000;
}

if (process.env.POCKET_STORY_NO_AUTOSTART !== '1') {
  startServer().catch((err) => {
    console.error('[KomaFolio Fatal Startup Error]', err);
    process.exit(1);
  });
}
