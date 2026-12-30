import type { Portrait } from './portrait';

/** Prepared pictures, in a small database of their own. */
interface Entry {
  id: string;
  portrait: Portrait;
}
const NAME = 'cloak-remix';
const STORE = 'prepared';
/** Part of the key, so that pictures are prepared again after a change of how that is done. */
const VERSION = 2;
const keyOf = (id: string): string => `${VERSION}:${id}`;

const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB'));
  });

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB'));
    });
  } finally {
    db.close();
  }
}

export const loadPrepared = async (id: string): Promise<Portrait | null> =>
  ((await run('readonly', (s) => s.get(keyOf(id)))) as Entry | undefined)?.portrait ?? null;
export const savePrepared = (id: string, portrait: Portrait): Promise<IDBValidKey> =>
  run('readwrite', (s) => s.put({ id: keyOf(id), portrait } satisfies Entry));
export const clearPrepared = (): Promise<undefined> => run('readwrite', (s) => s.clear());
export const forgetPrepared = (id: string): Promise<undefined> =>
  run('readwrite', (s) => s.delete(keyOf(id)));
