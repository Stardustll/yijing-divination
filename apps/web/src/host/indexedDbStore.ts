/** IndexedDB 存储库集合名称。 */
export type WebStoreName =
  | 'readings'
  | 'verifications'
  | 'interpretations'
  | 'strategies'
  | 'aiConfigs'
  | 'optimizations'
  | 'meta';

const ALL_STORES: readonly WebStoreName[] = [
  'readings',
  'verifications',
  'interpretations',
  'strategies',
  'aiConfigs',
  'optimizations',
  'meta'
];

/** 面向浏览器离线持久化的轻量级 IndexedDB 键值集合抽象（在无 IndexedDB 环境自动回退至内存集合）。 */
export interface WebLocalDatabase {
  get<T>(store: WebStoreName, key: string): Promise<T | null>;
  getAll<T>(store: WebStoreName): Promise<T[]>;
  put<T>(store: WebStoreName, key: string, value: T): Promise<void>;
  delete(store: WebStoreName, key: string): Promise<void>;
  clear(store: WebStoreName): Promise<void>;
}

function createMemoryFallbackDb(): WebLocalDatabase {
  const buckets = new Map<WebStoreName, Map<string, unknown>>(
    ALL_STORES.map((name) => [name, new Map<string, unknown>()])
  );
  return {
    async get<T>(store: WebStoreName, key: string): Promise<T | null> {
      const val = buckets.get(store)?.get(key);
      return val !== undefined ? (structuredClone(val) as T) : null;
    },
    async getAll<T>(store: WebStoreName): Promise<T[]> {
      return [...(buckets.get(store)?.values() ?? [])].map((v) => structuredClone(v) as T);
    },
    async put<T>(store: WebStoreName, key: string, value: T): Promise<void> {
      buckets.get(store)?.set(key, structuredClone(value));
    },
    async delete(store: WebStoreName, key: string): Promise<void> {
      buckets.get(store)?.delete(key);
    },
    async clear(store: WebStoreName): Promise<void> {
      buckets.get(store)?.clear();
    }
  };
}

/**
 * 打开或创建浏览器端 IndexedDB 本地数据库（`yijing-v2-local`）。
 * 若当前运行环境未提供 `indexedDB`（如部分无头测试环境），则透明回退至内存数据库。
 *
 * @param dbName IndexedDB 数据库名称
 * @returns 统一的异步存储操作对象
 */
export function createWebLocalDatabase(dbName = 'yijing-v2-local'): WebLocalDatabase {
  if (typeof indexedDB === 'undefined') {
    return createMemoryFallbackDb();
  }

  let dbPromise: Promise<IDBDatabase> | null = null;
  const openDb = (): Promise<IDBDatabase> => {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const storeName of ALL_STORES) {
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName);
            }
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('无法打开 IndexedDB'));
      });
    }
    return dbPromise;
  };

  const withStore = async <T>(
    store: WebStoreName,
    mode: IDBTransactionMode,
    runner: (objectStore: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> => {
    const db = await openDb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const objectStore = tx.objectStore(store);
      const req = runner(objectStore);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error(`IndexedDB ${store} 操作失败`));
    });
  };

  return {
    async get<T>(store: WebStoreName, key: string): Promise<T | null> {
      const result = await withStore<T | undefined>(store, 'readonly', (os) => os.get(key));
      return result !== undefined ? result : null;
    },
    async getAll<T>(store: WebStoreName): Promise<T[]> {
      return withStore<T[]>(store, 'readonly', (os) => os.getAll());
    },
    async put<T>(store: WebStoreName, key: string, value: T): Promise<void> {
      await withStore(store, 'readwrite', (os) => os.put(value, key));
    },
    async delete(store: WebStoreName, key: string): Promise<void> {
      await withStore(store, 'readwrite', (os) => os.delete(key));
    },
    async clear(store: WebStoreName): Promise<void> {
      await withStore(store, 'readwrite', (os) => os.clear());
    }
  };
}
