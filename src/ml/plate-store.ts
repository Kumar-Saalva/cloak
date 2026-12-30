import { inStore } from '../shared/library';
import type { StoredPlate } from '../shared/ml-protocol';

/** Room photos live in the extension's own IndexedDB, where Meet's page cannot read them. */
export const savePlate = (p: StoredPlate): Promise<IDBValidKey> =>
  inStore('plates', 'readwrite', (s) => s.put(p));
export const clearPlates = (): Promise<undefined> => inStore('plates', 'readwrite', (s) => s.clear());
export const loadPlate = async (key: string): Promise<StoredPlate | null> =>
  ((await inStore('plates', 'readonly', (s) => s.get(key))) as StoredPlate | undefined) ?? null;
