import type { PdfTextHighlight } from '../types';

const DB_NAME = 'pocket_story_offline_db';
const STORE_NAME = 'offline_pdfs';
const HIGHLIGHTS_STORE = 'pdf_highlights';

export interface OfflineBookEntry {
  key: string;
  bookId: string;
  title: string;
  unitLabel: string;
  fileName: string;
  sizeBytes: number;
  savedAt: string;
  blob: Blob;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(HIGHLIGHTS_STORE)) {
        const hlStore = db.createObjectStore(HIGHLIGHTS_STORE, { keyPath: 'id' });
        hlStore.createIndex('unitKey', 'unitKey', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePdfOffline(entry: OfflineBookEntry): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getOfflinePdf(key: string): Promise<OfflineBookEntry | null> {
  const db = await openOfflineDb();
  const result = await new Promise<OfflineBookEntry | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve((req.result as OfflineBookEntry) || null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return result;
}

export async function listOfflinePdfs(): Promise<Array<Omit<OfflineBookEntry, 'blob'>>> {
  const db = await openOfflineDb();
  const items = await new Promise<Array<Omit<OfflineBookEntry, 'blob'>>>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const raw = (req.result as OfflineBookEntry[]) || [];
      resolve(raw.map(({ blob: _blob, ...rest }) => rest));
    };
    req.onerror = () => reject(req.error);
  });
  db.close();
  return items;
}

export async function removeOfflinePdf(key: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function listUnitHighlights(unitKey: string): Promise<PdfTextHighlight[]> {
  const db = await openOfflineDb();
  const items = await new Promise<PdfTextHighlight[]>((resolve, reject) => {
    const tx = db.transaction(HIGHLIGHTS_STORE, 'readonly');
    const index = tx.objectStore(HIGHLIGHTS_STORE).index('unitKey');
    const req = index.getAll(unitKey);
    req.onsuccess = () => resolve(((req.result as PdfTextHighlight[]) || []).sort((a, b) => a.pageNumber - b.pageNumber));
    req.onerror = () => reject(req.error);
  });
  db.close();
  return items;
}

export async function saveUnitHighlight(highlight: PdfTextHighlight): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HIGHLIGHTS_STORE, 'readwrite');
    tx.objectStore(HIGHLIGHTS_STORE).put(highlight);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function removeUnitHighlight(id: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HIGHLIGHTS_STORE, 'readwrite');
    tx.objectStore(HIGHLIGHTS_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
