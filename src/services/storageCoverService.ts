import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { storage } from '../firebase';
import { uploadCoverImage } from './chunkedUploadService';

const resolvedCoverCache = new Map<string, string>();
const inFlightResolutions = new Map<string, Promise<string | undefined>>();

export function isFirebaseStorageReference(value?: string): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('gs://')) return true;
  if (
    trimmed.startsWith('https://firebasestorage.googleapis.com/') ||
    trimmed.includes('.firebasestorage.app/')
  ) {
    return true;
  }
  // Relative Firebase Storage object path (e.g. "covers/livro_1.jpg")
  return (
    !trimmed.startsWith('http://') &&
    !trimmed.startsWith('https://') &&
    !trimmed.startsWith('/') &&
    !trimmed.startsWith('data:') &&
    !trimmed.startsWith('blob:')
  );
}

export function isRelativeOrGsStoragePath(value?: string): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('gs://')) return true;
  return (
    !trimmed.startsWith('http://') &&
    !trimmed.startsWith('https://') &&
    !trimmed.startsWith('/') &&
    !trimmed.startsWith('data:') &&
    !trimmed.startsWith('blob:')
  );
}

/**
 * Resolves a cover URL or Firebase Storage path/gs:// URI into a displayable HTTPS URL.
 * Caches resolved URLs in memory for instant bookshelf rendering.
 */
export async function resolveCoverDownloadUrl(
  coverUrl?: string
): Promise<string | undefined> {
  if (!coverUrl) return undefined;
  const key = coverUrl.trim();
  if (!key) return undefined;

  if (!isRelativeOrGsStoragePath(key)) {
    return key;
  }

  const cached = resolvedCoverCache.get(key);
  if (cached) return cached;

  const existingPromise = inFlightResolutions.get(key);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    try {
      const storageRef = ref(storage, key);
      const url = await getDownloadURL(storageRef);
      resolvedCoverCache.set(key, url);
      return url;
    } catch {
      return undefined;
    } finally {
      inFlightResolutions.delete(key);
    }
  })();

  inFlightResolutions.set(key, task);
  return task;
}

/**
 * Uploads a book or volume cover directly to Firebase Storage (`covers/...`),
 * automatically falling back to the persistent local server storage if Storage rules are restricted.
 */
export async function uploadCoverWithStorageFallback(
  file: File,
  bookId?: string
): Promise<{ url: string; source: 'firebase-storage' | 'server-storage' }> {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'capa.jpg';
  const objectPath = `covers/${bookId || 'obras'}/${Date.now()}_${safeName}`;

  try {
    const storageRef = ref(storage, objectPath);
    await uploadBytes(storageRef, file, {
      contentType: file.type || 'image/jpeg',
      cacheControl: 'public, max-age=86400',
    });
    const downloadUrl = await getDownloadURL(storageRef);
    resolvedCoverCache.set(objectPath, downloadUrl);
    return { url: downloadUrl, source: 'firebase-storage' };
  } catch {
    const uploaded = await uploadCoverImage(file);
    return { url: uploaded.signedUrl, source: 'server-storage' };
  }
}

export async function uploadProfileAvatarWithFallback(
  file: File,
  uid: string
): Promise<{ url: string; source: 'firebase-storage' | 'server-storage' }> {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'avatar.jpg';
  const objectPath = `avatars/${uid}/${Date.now()}_${safeName}`;

  try {
    const storageRef = ref(storage, objectPath);
    await uploadBytes(storageRef, file, {
      contentType: file.type || 'image/jpeg',
      cacheControl: 'public, max-age=86400',
    });
    const downloadUrl = await getDownloadURL(storageRef);
    resolvedCoverCache.set(objectPath, downloadUrl);
    return { url: downloadUrl, source: 'firebase-storage' };
  } catch {
    const uploaded = await uploadCoverImage(file);
    return { url: uploaded.signedUrl, source: 'server-storage' };
  }
}

export async function uploadMultipleImagesWithFallback(
  files: File[],
  bookId: string,
  onProgress?: (completed: number, total: number) => void
): Promise<string[]> {
  const urls: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const res = await uploadCoverWithStorageFallback(files[i], `${bookId}_pages`);
    urls.push(res.url);
    onProgress?.(i + 1, files.length);
  }
  return urls;
}

