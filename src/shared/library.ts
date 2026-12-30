/** The user's own pictures: stickers and backgrounds, in the extension's IndexedDB. */
export interface StoredImage {
  id: string;
  file: Blob;
}

/** One database for the whole extension: room photos and pictures. */
export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('cloak', 2);
    req.onupgradeneeded = () => {
      const { result: db } = req;
      if (!db.objectStoreNames.contains('plates')) db.createObjectStore('plates', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      // Lets a newer version of the extension upgrade while this page is open.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB'));
  });
}

export async function inStore<T>(
  store: 'plates' | 'images',
  mode: IDBTransactionMode,
  op: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = op(tx.objectStore(store));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB'));
    });
  } finally {
    db.close();
  }
}

export async function saveImage(file: Blob, id: string = crypto.randomUUID()): Promise<string> {
  await inStore('images', 'readwrite', (s) => s.put({ id, file } satisfies StoredImage));
  return id;
}
export const loadImage = async (id: string): Promise<Blob | null> =>
  ((await inStore('images', 'readonly', (s) => s.get(id))) as StoredImage | undefined)?.file ?? null;
/** Room photos, pictures, sounds and avatars: all that is not a setting. */
export async function clearLibrary(): Promise<void> {
  await inStore('plates', 'readwrite', (s) => s.clear());
  await inStore('images', 'readwrite', (s) => s.clear());
}
export const deleteImage = (id: string): Promise<undefined> =>
  inStore('images', 'readwrite', (s) => s.delete(id));
