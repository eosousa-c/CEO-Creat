import { auth } from '../firebase';

export interface UploadProgressState {
  percent: number;
  speedMbps: number;
  statusText: string;
  uploadedBytes: number;
  totalBytes: number;
}

export interface ChunkUploadResult {
  fileId: string;
  signedUrl: string;
  fileSizeBytes: number;
  fileName: string;
  kind: 'pdf' | 'cover';
}

const RESUME_KEY_PREFIX = 'pocket_story_resume_upload_v2_';

function getResumeStorageKey(uid: string, file: File, kind: 'pdf' | 'cover'): string {
  return `${RESUME_KEY_PREFIX}${uid}:${kind}:${file.name}:${file.size}:${file.lastModified}`;
}

async function sendBinaryChunkWithRetry(
  token: string,
  uploadId: string,
  chunkIndex: number,
  slice: Blob,
  maxRetries = 4
): Promise<number[]> {
  let attempt = 0;
  while (attempt < maxRetries) {
    try {
      const res = await fetch(
        `/api/uploads/${encodeURIComponent(uploadId)}/chunk?index=${chunkIndex}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
            'X-Chunk-Index': String(chunkIndex),
          },
          body: slice,
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Falha ao enviar parte binária do arquivo.');
      }
      const data = (await res.json()) as { receivedChunks?: number[] };
      return data.receivedChunks || [chunkIndex];
    } catch (error) {
      attempt += 1;
      if (attempt >= maxRetries) throw error;
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }
  return [];
}

export async function uploadFileResumable(
  file: File,
  options?: {
    kind?: 'pdf' | 'cover';
    bookId?: string;
    onProgress?: (state: UploadProgressState) => void;
  }
): Promise<ChunkUploadResult> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Autenticação obrigatória para enviar arquivos.');
  }
  const token = await user.getIdToken();
  const kind: 'pdf' | 'cover' =
    options?.kind ||
    (file.type.startsWith('image/') ? 'cover' : 'pdf');
  const mimeType =
    file.type || (kind === 'cover' ? 'image/jpeg' : 'application/pdf');
  const resumeKey = getResumeStorageKey(user.uid, file, kind);

  options?.onProgress?.({
    percent: 0,
    speedMbps: 0,
    statusText: 'Verificando sessão de envio...',
    uploadedBytes: 0,
    totalBytes: file.size,
  });

  let uploadId: string | null = null;
  let chunkSize = 1024 * 1024;
  let totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
  let receivedChunks = new Set<number>();

  // Try resuming previous interrupted upload for the exact same file
  try {
    const savedId = localStorage.getItem(resumeKey);
    if (savedId) {
      const statusRes = await fetch(`/api/uploads/${encodeURIComponent(savedId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (statusRes.ok) {
        const session = (await statusRes.json()) as {
          uploadId: string;
          chunkSize: number;
          totalChunks: number;
          receivedChunks: number[];
        };
        uploadId = session.uploadId;
        chunkSize = session.chunkSize;
        totalChunks = session.totalChunks;
        receivedChunks = new Set(session.receivedChunks);
      } else {
        localStorage.removeItem(resumeKey);
      }
    }
  } catch {
    // Proceed cleanly with a fresh session
  }

  if (!uploadId) {
    const initRes = await fetch('/api/uploads/init', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: file.name,
        mimeType,
        kind,
        bookId: options?.bookId,
        totalSize: file.size,
      }),
    });

    if (!initRes.ok) {
      const err = await initRes.json().catch(() => ({}));
      throw new Error(err.error || 'Não foi possível iniciar o envio.');
    }

    const initData = (await initRes.json()) as {
      uploadId: string;
      chunkSize: number;
      totalChunks: number;
      receivedChunks: number[];
    };
    uploadId = initData.uploadId;
    chunkSize = initData.chunkSize;
    totalChunks = initData.totalChunks;
    receivedChunks = new Set(initData.receivedChunks);

    try {
      localStorage.setItem(resumeKey, uploadId);
    } catch {
      // Ignore storage quota errors
    }
  }

  const startedAt = performance.now();
  let bytesSentThisRun = 0;

  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(file.size, start + chunkSize);

    if (receivedChunks.has(i)) {
      const pct = Math.min(99, Math.round((receivedChunks.size / totalChunks) * 100));
      options?.onProgress?.({
        percent: pct,
        speedMbps: 0,
        statusText: `Retomando parte ${i + 1} de ${totalChunks} já salva...`,
        uploadedBytes: Math.min(file.size, receivedChunks.size * chunkSize),
        totalBytes: file.size,
      });
      continue;
    }

    const slice = file.slice(start, end);
    const updatedList = await sendBinaryChunkWithRetry(token, uploadId, i, slice, 4);
    updatedList.forEach((idx) => receivedChunks.add(idx));
    bytesSentThisRun += slice.size;

    const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
    const speedMbps = Number(((bytesSentThisRun / (1024 * 1024)) / elapsedSec).toFixed(2));
    const percent = Math.min(99, Math.round((receivedChunks.size / totalChunks) * 100));

    options?.onProgress?.({
      percent,
      speedMbps,
      statusText: `Enviando parte binária ${i + 1} de ${totalChunks}...`,
      uploadedBytes: Math.min(file.size, receivedChunks.size * chunkSize),
      totalBytes: file.size,
    });
  }

  const completeRes = await fetch('/api/uploads/complete', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ uploadId, bookId: options?.bookId }),
  });

  if (!completeRes.ok) {
    const err = await completeRes.json().catch(() => ({}));
    throw new Error(err.error || 'Erro ao finalizar montagem do arquivo.');
  }

  try {
    localStorage.removeItem(resumeKey);
  } catch {
    // Ignore
  }

  const result = (await completeRes.json()) as ChunkUploadResult;
  options?.onProgress?.({
    percent: 100,
    speedMbps: 0,
    statusText: 'Envio concluído no armazenamento persistente.',
    uploadedBytes: file.size,
    totalBytes: file.size,
  });
  return result;
}

export async function uploadFileInChunks(
  file: File,
  onProgress?: (state: UploadProgressState) => void
): Promise<ChunkUploadResult> {
  return uploadFileResumable(file, { kind: 'pdf', onProgress });
}

export async function uploadCoverImage(file: File): Promise<ChunkUploadResult> {
  return uploadFileResumable(file, { kind: 'cover' });
}

export function extractFileIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/\/api\/files\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export async function requestFreshSignedFileUrl(
  fileUrl: string,
  bookId: string
): Promise<string> {
  const fileId = extractFileIdFromUrl(fileUrl);
  if (!fileId) return fileUrl;
  const user = auth.currentUser;
  if (!user) return fileUrl;

  const token = await user.getIdToken();
  const res = await fetch(`/api/files/${encodeURIComponent(fileId)}/sign`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ bookId }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Sem autorização para abrir este livro em PDF.');
  }

  const data = (await res.json()) as { signedUrl: string };
  return data.signedUrl;
}

export async function deleteStoredFileByUrl(url?: string): Promise<void> {
  const fileId = extractFileIdFromUrl(url);
  if (!fileId) return;
  const user = auth.currentUser;
  if (!user) return;
  const token = await user.getIdToken();
  await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => undefined);
}
