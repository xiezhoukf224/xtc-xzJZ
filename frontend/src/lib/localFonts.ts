export type LocalFontMeta = {
  id: string;
  name: string;
  size: number;
  ext: string;
  createdAt: number;
};

export type FontChoice =
  | { type: 'system' }
  | { type: 'server' }
  | { type: 'local'; id: string };

type StoredFont = LocalFontMeta & { blob: Blob };

const DB_NAME = 'jz_local_fonts';
const DB_VERSION = 1;
const STORE_NAME = 'fonts';
const MAX_FONT_SIZE = 12 * 1024 * 1024;
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持本地字体存储'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('本地字体存储打开失败'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('本地字体存储操作失败'));
  });
}

export function fontChoiceStorageKey(ownerId?: string) {
  const owner = String(ownerId || '').trim();
  return owner ? `jz_font_choice:${owner}` : 'jz_font_choice';
}

export function readFontChoice(ownerId?: string): FontChoice | null {
  try {
    const raw = localStorage.getItem(fontChoiceStorageKey(ownerId));
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    if (value.type === 'system' || value.type === 'server') return { type: value.type };
    if (value.type === 'local' && value.id) return { type: 'local', id: String(value.id) };
  } catch {}
  return null;
}

export function saveFontChoice(ownerId: string | undefined, choice: FontChoice) {
  try {
    localStorage.setItem(fontChoiceStorageKey(ownerId), JSON.stringify(choice));
  } catch {}
}

export async function listLocalFonts(): Promise<LocalFontMeta[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const records = await requestResult(tx.objectStore(STORE_NAME).getAll() as IDBRequest<StoredFont[]>);
  return records
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
    .map(({ blob: _blob, ...meta }) => meta);
}

export async function getLocalFontBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const record = await requestResult(tx.objectStore(STORE_NAME).get(id) as IDBRequest<StoredFont | undefined>);
  return record?.blob || null;
}

export async function saveLocalFont(file: File): Promise<LocalFontMeta> {
  if (!file) throw new Error('没有选择字体文件');
  const ext = (file.name.match(/\.(ttf|otf|woff2?)$/i)?.[0] || '').toLowerCase();
  if (!ext) throw new Error('字体请选择 TTF / OTF / WOFF / WOFF2 文件');
  if (file.size > MAX_FONT_SIZE) throw new Error('单个字体文件不能超过 12 MB');
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const signature = String.fromCharCode(...head);
  const valid = ext === '.ttf'
    ? (head[0] === 0 && head[1] === 1 && head[2] === 0 && head[3] === 0) || signature === 'true' || signature === 'typ1'
    : ext === '.otf' ? signature === 'OTTO'
      : ext === '.woff' ? signature === 'wOFF' : signature === 'wOF2';
  if (!valid) throw new Error(`文件内容不是有效的 ${ext.slice(1).toUpperCase()} 字体`);
  const id = 'lf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 60) || '本地字体';
  const meta: LocalFontMeta = { id, name, size: file.size, ext, createdAt: Date.now() };
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).put({ ...meta, blob: file } satisfies StoredFont);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('字体保存失败'));
    tx.onabort = () => reject(tx.error || new Error('字体保存已取消'));
  });
  return meta;
}

export async function deleteLocalFont(id: string) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).delete(id);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('字体删除失败'));
    tx.onabort = () => reject(tx.error || new Error('字体删除已取消'));
  });
}
