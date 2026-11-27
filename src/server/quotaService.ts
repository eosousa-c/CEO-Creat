import {
  getAllQuotas,
  getAllStoredFiles,
  getBookAccessRecord,
  saveBookAccessRecord,
  saveUserQuotaRecord,
  type BookAccessRecord,
  type QuotaUsageRecord,
} from './storageService.ts';
import {
  isAdminCaller,
  isRootAdminCaller,
  validateUserSubscription,
  type SubscriptionEntitlement,
  type VerifiedAuthCaller,
} from './stripeSubscriptionService.ts';

function currentMonthKey(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function getUserQuotaUsage(uid: string): {
  storageUsedBytes: number;
  monthlyUploadsCount: number;
  monthKey: string;
} {
  const monthKey = currentMonthKey();
  const quotas = getAllQuotas();
  const existing = quotas[uid];
  if (existing) {
    return {
      storageUsedBytes: existing.storageUsedBytes || 0,
      monthlyUploadsCount: existing.monthlyUploads?.[monthKey] || 0,
      monthKey,
    };
  }

  // Recompute from persisted file index if quotas.json has not recorded user yet
  const files = Object.values(getAllStoredFiles()).filter((f) => f.ownerUid === uid);
  const storageUsedBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
  const monthlyUploadsCount = files.filter(
    (f) => f.kind === 'pdf' && f.createdAt.startsWith(monthKey)
  ).length;

  return {
    storageUsedBytes,
    monthlyUploadsCount,
    monthKey,
  };
}

export function recordUserFileUploadUsage(
  uid: string,
  kind: 'pdf' | 'cover',
  sizeBytes: number
): QuotaUsageRecord {
  const monthKey = currentMonthKey();
  const quotas = getAllQuotas();
  const prev = quotas[uid] || {
    storageUsedBytes: 0,
    monthlyUploads: {},
    updatedAt: new Date().toISOString(),
  };

  const next: QuotaUsageRecord = {
    storageUsedBytes: Math.max(0, (prev.storageUsedBytes || 0) + sizeBytes),
    monthlyUploads: {
      ...(prev.monthlyUploads || {}),
      [monthKey]:
        (prev.monthlyUploads?.[monthKey] || 0) + (kind === 'pdf' ? 1 : 0),
    },
    updatedAt: new Date().toISOString(),
  };
  saveUserQuotaRecord(uid, next);
  return next;
}

export function releaseUserFileStorageUsage(uid: string, sizeBytes: number): void {
  const quotas = getAllQuotas();
  const prev = quotas[uid];
  if (!prev) return;
  saveUserQuotaRecord(uid, {
    ...prev,
    storageUsedBytes: Math.max(0, (prev.storageUsedBytes || 0) - sizeBytes),
    updatedAt: new Date().toISOString(),
  });
}

export async function validateUploadQuota(params: {
  caller: VerifiedAuthCaller;
  kind: 'pdf' | 'cover';
  incomingBytes: number;
}): Promise<{
  allowed: boolean;
  statusCode?: number;
  error?: string;
  entitlement: SubscriptionEntitlement;
  usage: { storageUsedBytes: number; monthlyUploadsCount: number; monthKey: string };
}> {
  const { caller, kind, incomingBytes } = params;

  const entitlement = await validateUserSubscription(caller);
  const usage = getUserQuotaUsage(caller.uid);

  if (entitlement.isAdmin) {
    return { allowed: true, entitlement, usage };
  }

  if (
    kind === 'pdf' &&
    entitlement.maxUploadsPerMonth !== null &&
    usage.monthlyUploadsCount >= entitlement.maxUploadsPerMonth
  ) {
    return {
      allowed: false,
      statusCode: 403,
      error: `Limite mensal de ${entitlement.maxUploadsPerMonth} envios atingido no seu plano (${entitlement.planName}).`,
      entitlement,
      usage,
    };
  }

  if (
    entitlement.storageLimitBytes !== null &&
    usage.storageUsedBytes + incomingBytes > entitlement.storageLimitBytes
  ) {
    const limitMb = Math.round(entitlement.storageLimitBytes / (1024 * 1024));
    return {
      allowed: false,
      statusCode: 413,
      error: `Espaço insuficiente no plano ${entitlement.planName} (limite de ${limitMb} MB na nuvem).`,
      entitlement,
      usage,
    };
  }

  return { allowed: true, entitlement, usage };
}

export async function authorizeBookRegistration(params: {
  caller: VerifiedAuthCaller;
  bookId: string;
  earlyAccess: boolean;
  moderationStatus?: 'aprovado' | 'pendente' | 'suspenso';
}): Promise<{ ok: boolean; statusCode?: number; error?: string; record?: BookAccessRecord }> {
  const { caller, bookId, earlyAccess, moderationStatus } = params;

  const existing = getBookAccessRecord(bookId);
  const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
  const hasFreePublisherGrant = isAdminCaller(
    caller.email,
    caller.emailVerified,
    caller.uid
  );

  if (existing && existing.authorId !== caller.uid && !isRoot) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Apenas o autor da obra ou o administrador principal pode alterar permissões deste livro.',
    };
  }

  if (earlyAccess && !hasFreePublisherGrant) {
    const entitlement = await validateUserSubscription(caller);
    if (!entitlement.earlyAccess) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Leitura antecipada só pode ser ativada por assinantes ativos ou administrador.',
      };
    }
  }

  const resolvedModeration: BookAccessRecord['moderationStatus'] = isRoot
    ? moderationStatus || existing?.moderationStatus || 'aprovado'
    : existing?.moderationStatus === 'suspenso'
      ? 'suspenso'
      : moderationStatus === 'pendente'
        ? 'pendente'
        : existing?.moderationStatus || 'aprovado';

  const record: BookAccessRecord = {
    bookId,
    authorId: existing?.authorId || caller.uid,
    earlyAccess: Boolean(earlyAccess),
    moderationStatus: resolvedModeration,
    updatedAt: new Date().toISOString(),
  };

  saveBookAccessRecord(record);
  return { ok: true, record };
}

export async function authorizeFileAccess(params: {
  caller: VerifiedAuthCaller;
  fileOwnerUid: string;
  bookId?: string;
}): Promise<{ allowed: boolean; statusCode?: number; error?: string }> {
  const { caller, fileOwnerUid, bookId } = params;

  const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
  if (isRoot || caller.uid === fileOwnerUid) {
    return { allowed: true };
  }

  if (bookId) {
    const bookAccess = getBookAccessRecord(bookId);
    if (bookAccess) {
      if (bookAccess.moderationStatus === 'suspenso') {
        return {
          allowed: false,
          statusCode: 403,
          error: 'Esta publicação está suspensa pela moderação.',
        };
      }
      if (bookAccess.moderationStatus === 'pendente' && bookAccess.authorId !== caller.uid) {
        return {
          allowed: false,
          statusCode: 403,
          error: 'Esta publicação ainda está aguardando aprovação da moderação.',
        };
      }
      if (bookAccess.earlyAccess) {
        const entitlement = await validateUserSubscription(caller);
        if (!entitlement.earlyAccess) {
          return {
            allowed: false,
            statusCode: 403,
            error: 'Leitura antecipada disponível apenas para assinantes ou período de teste ativo.',
          };
        }
      }
    }
  }

  return { allowed: true };
}
