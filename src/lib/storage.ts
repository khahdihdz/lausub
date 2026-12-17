import type { Cue } from './subtitles';

// Draft persistence in IndexedDB. Only subtitle cues + settings are stored —
// never the video file itself (too large for browser storage).

export interface Draft {
  cues: Cue[];
  sourceName: string;
  savedAt: number;
}

const DB_NAME = 'lausub';
const STORE = 'drafts';
const KEY = 'current';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveDraft(draft: Draft): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(draft, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Storage may be unavailable (private mode, quota). Draft saving is
    // best-effort and must never break editing.
  }
}

export async function loadDraft(): Promise<Draft | null> {
  try {
    const db = await openDb();
    const result = await new Promise<Draft | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as Draft | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result && Array.isArray(result.cues) && result.cues.length > 0 ? result : null;
  } catch {
    return null;
  }
}

export async function deleteDraft(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}
