// IndexedDB store for recorded chunks. A chunk stays on the iPad until the recording is finished on the server:
// first it waits to be uploaded (sent: false); after upload it is kept so the iPad can play the recording back
// while you look for a point to replace. Works with no internet.
export type QChunk = { key: string; id: string; take: number; seq: number; blob: Blob; sent?: boolean; mime?: string; rt?: number; ro?: number; q?: string };
const DB = "grabadora", STORE = "chunks";

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: "key" }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode); const req = f(t.objectStore(STORE));
    req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
    t.oncomplete = () => db.close();
  });
}
export const keyOf = (id: string, take: number, seq: number) => `${id}:${String(take).padStart(4, "0")}:${String(seq).padStart(6, "0")}`;
export const putChunk = (c: QChunk) => tx("readwrite", (s) => s.put(c));
export const delChunk = (key: string) => tx("readwrite", (s) => s.delete(key));
export async function allChunks(): Promise<QChunk[]> {
  const v = (await tx("readonly", (s) => s.getAll())) as QChunk[];
  return v.sort((a, b) => a.key.localeCompare(b.key));
}
export const unsentChunks = async () => (await allChunks()).filter((c) => !c.sent);
export const chunksOf = async (id: string) => (await allChunks()).filter((c) => c.id === id);
export async function dropRecording(id: string) { for (const c of await chunksOf(id)) await delChunk(c.key); }
