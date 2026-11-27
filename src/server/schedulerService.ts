import fs from 'node:fs';
import {
  getAllSchedules,
  getStoredFileDiskPath,
  getStoredFileRecord,
  saveAllSchedules,
  type ServerScheduleJob,
} from './storageService.ts';

const RETRY_BACKOFF_MS = [30_000, 120_000, 300_000];
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let processingLock = false;

export function registerServerScheduleJob(params: {
  bookId: string;
  unitType: 'chapter' | 'volume';
  unitId: string;
  authorUid: string;
  bookTitle: string;
  unitTitle: string;
  fileId?: string;
  scheduledAt: string;
  notifyFollowers: boolean;
}): ServerScheduleJob {
  const all = getAllSchedules();
  const scheduleId = `sch_${params.bookId}_${params.unitType}_${params.unitId}`;
  const nowIso = new Date().toISOString();

  const existing = all[scheduleId];
  const job: ServerScheduleJob = {
    scheduleId,
    bookId: params.bookId,
    unitType: params.unitType,
    unitId: params.unitId,
    authorUid: params.authorUid,
    bookTitle: params.bookTitle,
    unitTitle: params.unitTitle,
    fileId: params.fileId || existing?.fileId,
    scheduledAt: params.scheduledAt,
    status: 'agendado',
    attempts: existing?.attempts || 0,
    maxAttempts: 3,
    nextRetryAt: null,
    lastError: null,
    notifyFollowers: params.notifyFollowers,
    publishedAt: null,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
    history: [
      ...(existing?.history || []),
      {
        timestamp: nowIso,
        outcome: 'agendado' as const,
        message: `Agendado para ${new Date(params.scheduledAt).toLocaleString('pt-BR')}.`,
      },
    ].slice(-20),
  };

  all[scheduleId] = job;
  saveAllSchedules(all);
  return job;
}

export function listSchedulesForCaller(
  callerUid: string,
  isAdmin: boolean
): ServerScheduleJob[] {
  const all = Object.values(getAllSchedules());
  const filtered = isAdmin ? all : all.filter((j) => j.authorUid === callerUid);
  return filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function setBookSchedulesPaused(
  bookId: string,
  authorUid: string,
  isAdmin: boolean,
  paused: boolean
): ServerScheduleJob[] {
  const all = getAllSchedules();
  const nowIso = new Date().toISOString();
  const updated: ServerScheduleJob[] = [];

  for (const job of Object.values(all)) {
    if (job.bookId !== bookId) continue;
    if (!isAdmin && job.authorUid !== authorUid) continue;
    if (job.status === 'publicado') continue;

    job.status = paused ? 'pausado' : 'agendado';
    job.updatedAt = nowIso;
    job.history = [
      ...job.history,
      {
        timestamp: nowIso,
        outcome: paused ? ('pausado' as const) : ('retomado' as const),
        message: paused
          ? 'Cronograma pausado pelo autor.'
          : 'Cronograma retomado pelo autor.',
      },
    ].slice(-20);
    all[job.scheduleId] = job;
    updated.push(job);
  }

  saveAllSchedules(all);
  return updated;
}

export function markSchedulePublishedManually(
  bookId: string,
  unitType: 'chapter' | 'volume',
  unitId: string,
  authorUid: string,
  isAdmin: boolean
): ServerScheduleJob | null {
  const all = getAllSchedules();
  const scheduleId = `sch_${bookId}_${unitType}_${unitId}`;
  const job = all[scheduleId];
  if (!job) return null;
  if (!isAdmin && job.authorUid !== authorUid) return null;

  const nowIso = new Date().toISOString();
  job.status = 'publicado';
  job.publishedAt = nowIso;
  job.nextRetryAt = null;
  job.lastError = null;
  job.updatedAt = nowIso;
  job.history = [
    ...job.history,
    {
      timestamp: nowIso,
      outcome: 'sucesso' as const,
      message: 'Publicado manualmente antes da janela agendada.',
    },
  ].slice(-20);
  all[scheduleId] = job;
  saveAllSchedules(all);
  return job;
}

export function retryScheduleJobNow(
  scheduleId: string,
  callerUid: string,
  isAdmin: boolean
): { ok: boolean; error?: string; job?: ServerScheduleJob } {
  const all = getAllSchedules();
  const job = all[scheduleId];
  if (!job) {
    return { ok: false, error: 'Agendamento não encontrado.' };
  }
  if (!isAdmin && job.authorUid !== callerUid) {
    return { ok: false, error: 'Sem permissão para reprocessar este agendamento.' };
  }

  const nowIso = new Date().toISOString();
  job.status = 'agendado';
  job.nextRetryAt = nowIso;
  job.lastError = null;
  job.updatedAt = nowIso;
  job.history = [
    ...job.history,
    {
      timestamp: nowIso,
      outcome: 'nova_tentativa' as const,
      message: 'Nova tentativa solicitada manualmente.',
    },
  ].slice(-20);
  all[scheduleId] = job;
  saveAllSchedules(all);

  // Execute immediately
  processDueServerSchedules(Date.now());
  const refreshed = getAllSchedules()[scheduleId];
  return { ok: true, job: refreshed };
}

function executeJobAttempt(job: ServerScheduleJob, nowMs: number): ServerScheduleJob {
  const nowIso = new Date(nowMs).toISOString();
  const nextAttempts = job.attempts + 1;

  // Validate persistent artifact integrity before flipping to publicado
  if (job.fileId) {
    const fileRec = getStoredFileRecord(job.fileId);
    const diskPath = getStoredFileDiskPath(job.fileId);
    if (!fileRec || !fs.existsSync(diskPath)) {
      const reason = `Arquivo PDF (${job.fileId}) indisponível no armazenamento persistente.`;
      const exhausted = nextAttempts >= job.maxAttempts;
      const delay = RETRY_BACKOFF_MS[Math.min(nextAttempts - 1, RETRY_BACKOFF_MS.length - 1)];
      const nextRetryAt = exhausted ? null : new Date(nowMs + delay).toISOString();

      return {
        ...job,
        attempts: nextAttempts,
        status: exhausted ? 'falhou' : 'agendado',
        lastError: reason,
        nextRetryAt,
        updatedAt: nowIso,
        history: [
          ...job.history,
          {
            timestamp: nowIso,
            outcome: 'falha' as const,
            message: exhausted
              ? `Tentativa ${nextAttempts}/${job.maxAttempts} falhou: ${reason}`
              : `Tentativa ${nextAttempts}/${job.maxAttempts} falhou (${reason}). Nova tentativa agendada.`,
          },
        ].slice(-20),
      };
    }
  }

  return {
    ...job,
    attempts: nextAttempts,
    status: 'publicado',
    lastError: null,
    nextRetryAt: null,
    publishedAt: nowIso,
    updatedAt: nowIso,
    history: [
      ...job.history,
      {
        timestamp: nowIso,
        outcome: 'sucesso' as const,
        message: `Publicado automaticamente no servidor (tentativa ${nextAttempts}).`,
      },
    ].slice(-20),
  };
}

export function processDueServerSchedules(nowMs = Date.now()): {
  processed: number;
  publishedIds: string[];
  failedIds: string[];
} {
  if (processingLock) {
    return { processed: 0, publishedIds: [], failedIds: [] };
  }
  processingLock = true;
  const publishedIds: string[] = [];
  const failedIds: string[] = [];

  try {
    const all = getAllSchedules();
    let changed = false;

    for (const job of Object.values(all)) {
      if (job.status !== 'agendado') continue;

      const scheduledMs = Date.parse(job.scheduledAt);
      if (Number.isNaN(scheduledMs) || scheduledMs > nowMs) continue;

      if (job.nextRetryAt) {
        const retryMs = Date.parse(job.nextRetryAt);
        if (!Number.isNaN(retryMs) && retryMs > nowMs) continue;
      }

      const updatedJob = executeJobAttempt(job, nowMs);
      all[job.scheduleId] = updatedJob;
      changed = true;

      if (updatedJob.status === 'publicado') {
        publishedIds.push(updatedJob.scheduleId);
      } else if (updatedJob.status === 'falhou' || updatedJob.lastError) {
        failedIds.push(updatedJob.scheduleId);
      }
    }

    if (changed) {
      saveAllSchedules(all);
    }

    return {
      processed: publishedIds.length + failedIds.length,
      publishedIds,
      failedIds,
    };
  } finally {
    processingLock = false;
  }
}

export function startSchedulerWorker(intervalMs = 30_000): void {
  if (schedulerTimer) return;
  processDueServerSchedules();
  schedulerTimer = setInterval(() => {
    processDueServerSchedules();
  }, intervalMs);
  schedulerTimer.unref?.();
}

export function stopSchedulerWorker(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
