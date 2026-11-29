/**
 * Keeps the current session in this browser (IndexedDB) so a Safari tab reload or a trip to the Grok app doesn't
 * lose your work. Nothing leaves the device.
 */
import type { Transform } from './align';
import type { Region } from './regions';
import type { AttachMode } from './prompt';

export interface Session {
  photo: Blob;
  photoName: string;
  /** Two-photo mode: the photo to take features from. */
  fromPhoto?: Blob | null;
  regions: Region[];
  overall: string;
  attach: AttachMode;
  reference?: boolean; // unused since two-photo mode; kept so older saved sessions still load
  result?: Blob | null;
  transform?: Transform | null;
  feather?: number;
  savedAt: number;
}

const DB = 'photo-brief', STORE = 'session', KEY = 'current';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function loadSession(): Promise<Session | null> {
  try { return (await run<Session | undefined>('readonly', s => s.get(KEY) as IDBRequest<Session | undefined>)) ?? null; }
  catch { return null; }
}

export async function saveSession(session: Session): Promise<void> {
  try { await run('readwrite', s => s.put(session, KEY)); } catch { /* private mode / quota: work continues unsaved */ }
}

export async function clearSession(): Promise<void> {
  try { await run('readwrite', s => s.delete(KEY)); } catch { /* ignore */ }
}
