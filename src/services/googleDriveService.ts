import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup } from 'firebase/auth';
import { auth, googleDriveProvider } from '../firebase';

// Strictly in-memory token cache (never stored in localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;
let cachedPublicFolderId: string | null = null;

// Automatically clear in-memory Drive token when user signs out
onAuthStateChanged(auth, (user) => {
  if (!user) {
    cachedDriveAccessToken = null;
    cachedPublicFolderId = null;
  }
});

export interface DriveMediaFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export type DrivePdfFile = DriveMediaFile;

export interface UploadedDrivePublicFile {
  driveFileId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  publicUrl: string;
  webViewLink?: string;
}

export function setDriveAccessToken(token: string | null): void {
  cachedDriveAccessToken = token;
  if (!token) {
    cachedPublicFolderId = null;
  }
}

export function hasDriveAccessToken(): boolean {
  return Boolean(cachedDriveAccessToken);
}

export function getPublicDriveAppUrl(fileId: string): string {
  return `/api/drive/public/${encodeURIComponent(fileId)}`;
}

export async function connectGoogleDrive(): Promise<string> {
  try {
    const result = await signInWithPopup(auth, googleDriveProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Não foi possível obter a autorização do Google Drive.');
    }
    cachedDriveAccessToken = credential.accessToken;
    return credential.accessToken;
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === 'auth/popup-closed-by-user') {
      throw new Error('Autorização do Google Drive cancelada pelo usuário.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('Janela bloqueada pelo navegador. Permita pop-ups para conectar ao Google Drive.');
    }
    throw new Error(
      error instanceof Error
        ? error.message
        : 'Falha ao conectar ao Google Drive. Tente novamente.'
    );
  }
}

async function requireDriveToken(): Promise<string> {
  if (cachedDriveAccessToken) return cachedDriveAccessToken;
  return connectGoogleDrive();
}

export async function ensureKomaFolioDriveFolder(): Promise<string> {
  if (cachedPublicFolderId) return cachedPublicFolderId;
  const token = await requireDriveToken();

  const searchQuery = encodeURIComponent(
    "name='KomaFolio - Obras Públicas' and mimeType='application/vnd.google-apps.folder' and trashed=false"
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${searchQuery}&fields=files(id,name)&pageSize=5`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );

  if (searchRes.status === 401) {
    cachedDriveAccessToken = null;
    throw new Error('Sessão do Google Drive expirada. Conecte novamente.');
  }

  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) {
      cachedPublicFolderId = data.files[0].id;
      return cachedPublicFolderId;
    }
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: 'KomaFolio - Obras Públicas',
      mimeType: 'application/vnd.google-apps.folder',
      description: 'Obras, mangás, capas e PDFs publicados publicamente no KomaFolio',
    }),
  });

  if (!createRes.ok) {
    throw new Error('Não foi possível criar a pasta pública no seu Google Drive.');
  }

  const created = (await createRes.json()) as { id: string };
  cachedPublicFolderId = created.id;
  return created.id;
}

export async function makeDriveFilePublic(fileId: string): Promise<boolean> {
  const token = await requireDriveToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    }
  );
  return res.ok;
}

export async function uploadFileToGoogleDrivePublic(
  file: File,
  options?: {
    labelPrefix?: string;
    onProgress?: (percent: number) => void;
  }
): Promise<UploadedDrivePublicFile> {
  const token = await requireDriveToken();
  const folderId = await ensureKomaFolioDriveFolder();
  const mimeType = file.type || 'application/octet-stream';
  const safeName = options?.labelPrefix
    ? `${options.labelPrefix}_${file.name}`
    : file.name;

  options?.onProgress?.(10);

  // Resumable upload works cleanly for both small covers/pages and large PDF volumes
  const initRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify({
        name: safeName,
        parents: [folderId],
        description: 'Publicado no KomaFolio — visível para todos os leitores.',
      }),
    }
  );

  if (initRes.status === 401 || initRes.status === 403) {
    cachedDriveAccessToken = null;
    throw new Error(
      'Permissão do Google Drive expirada ou insuficiente. Clique em "Conectar Google Drive" para autorizar o envio público.'
    );
  }

  if (!initRes.ok) {
    throw new Error(`Falha ao iniciar o envio de "${file.name}" para o Google Drive.`);
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('O Google Drive não retornou a URL de envio do arquivo.');
  }

  options?.onProgress?.(45);

  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
    },
    body: file,
  });

  if (!uploadRes.ok) {
    throw new Error(`Não foi possível enviar "${file.name}" ao seu Google Drive.`);
  }

  const uploadedMeta = (await uploadRes.json()) as {
    id: string;
    name: string;
    mimeType?: string;
    size?: string;
    webViewLink?: string;
  };

  options?.onProgress?.(85);

  const shared = await makeDriveFilePublic(uploadedMeta.id);
  if (!shared) {
    throw new Error(
      'O arquivo foi enviado para o Google Drive, mas não foi possível liberá-lo para leitura pública.'
    );
  }

  options?.onProgress?.(100);

  return {
    driveFileId: uploadedMeta.id,
    fileName: uploadedMeta.name || file.name,
    mimeType: uploadedMeta.mimeType || mimeType,
    fileSizeBytes: Number(uploadedMeta.size) || file.size,
    publicUrl: getPublicDriveAppUrl(uploadedMeta.id),
    webViewLink: uploadedMeta.webViewLink,
  };
}

export async function listGoogleDriveFiles(
  filter: 'all' | 'pdf' | 'image' = 'all'
): Promise<DriveMediaFile[]> {
  if (!cachedDriveAccessToken) {
    throw new Error('Conecte sua conta do Google Drive antes de listar seus arquivos.');
  }

  const mimeClause =
    filter === 'pdf'
      ? "mimeType='application/pdf'"
      : filter === 'image'
        ? "mimeType contains 'image/'"
        : "(mimeType='application/pdf' or mimeType contains 'image/')";

  const query = encodeURIComponent(`${mimeClause} and trashed=false`);
  const fields = encodeURIComponent('files(id,name,mimeType,size,modifiedTime,webViewLink)');
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=${fields}&pageSize=40&orderBy=modifiedTime desc`,
    {
      headers: {
        Authorization: `Bearer ${cachedDriveAccessToken}`,
      },
    }
  );

  if (res.status === 401 || res.status === 403) {
    cachedDriveAccessToken = null;
    throw new Error(
      'A autorização do Google Drive expirou ou foi negada. Clique em "Conectar Google Drive" novamente.'
    );
  }

  if (!res.ok) {
    throw new Error('Não foi possível consultar os arquivos do Google Drive no momento.');
  }

  const data = (await res.json()) as { files?: DriveMediaFile[] };
  return data.files || [];
}

export async function listGoogleDrivePdfs(): Promise<DrivePdfFile[]> {
  return listGoogleDriveFiles('pdf');
}

export async function downloadGoogleDriveFileAsFile(
  driveFile: DriveMediaFile
): Promise<File> {
  if (!cachedDriveAccessToken) {
    throw new Error('Sessão do Google Drive expirada. Reconecte para importar este arquivo.');
  }

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFile.id)}?alt=media`,
    {
      headers: {
        Authorization: `Bearer ${cachedDriveAccessToken}`,
      },
    }
  );

  if (res.status === 401 || res.status === 403) {
    cachedDriveAccessToken = null;
    throw new Error('Permissão expirada ao baixar do Google Drive. Reconecte e tente novamente.');
  }

  if (!res.ok) {
    throw new Error(`Falha ao importar "${driveFile.name}" do Google Drive.`);
  }

  const blob = await res.blob();
  const mime = driveFile.mimeType || blob.type || 'application/octet-stream';
  return new File([blob], driveFile.name, { type: mime });
}

export async function downloadGoogleDrivePdfAsFile(
  driveFile: DrivePdfFile
): Promise<File> {
  const file = await downloadGoogleDriveFileAsFile(driveFile);
  if (file.name.toLowerCase().endsWith('.pdf')) return file;
  return new File([file], `${file.name}.pdf`, { type: 'application/pdf' });
}

export async function publishDriveFilePubliclyForAll(
  driveFile: DriveMediaFile
): Promise<UploadedDrivePublicFile> {
  const madePublic = await makeDriveFilePublic(driveFile.id).catch(() => false);
  if (madePublic) {
    return {
      driveFileId: driveFile.id,
      fileName: driveFile.name,
      mimeType: driveFile.mimeType,
      fileSizeBytes: Number(driveFile.size) || 0,
      publicUrl: getPublicDriveAppUrl(driveFile.id),
      webViewLink: driveFile.webViewLink,
    };
  }

  // Fallback: if the existing file was created outside the app (readonly scope),
  // copy it into the app's public Drive folder so everyone in KomaFolio can view it.
  const downloaded = await downloadGoogleDriveFileAsFile(driveFile);
  return uploadFileToGoogleDrivePublic(downloaded);
}
