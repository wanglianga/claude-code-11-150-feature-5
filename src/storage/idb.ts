/**
 * IndexedDB 工程存储（浏览器端）。
 *
 * 两个 object store：
 * - experiments：命名保存的实验工程，记录为完整实验 JSON 文本 + 列表元数据；
 * - kv：键值区，当前用于 autosave（刷新后恢复活动运行）。
 *
 * factory 可注入（Node 验证时传入 fake-indexeddb）；浏览器使用全局 indexedDB。
 * 所有方法返回 Promise，调用方（React 层）负责错误提示与加载态。
 */

import type { BoundaryMode, Rule } from '../core/types';
import type { Caw1Encoding } from '../core/caw1';

export const DB_NAME = 'cell-workbench-db';
export const DB_VERSION = 2;
export const STORE_EXPERIMENTS = 'experiments';
export const STORE_KV = 'kv';
export const STORE_CAW1 = 'caw1_assets';
export const AUTOSAVE_KEY = 'autosave-active-run-v1';

export interface SavedExperimentMeta {
  id: string;
  name: string;
  savedAt: number;
  width: number;
  height: number;
  boundary: BoundaryMode;
  rule: Rule;
  ruleCode: string;
  generation: number;
  liveCount: number;
  /** 完整实验 JSON 文本（含全部历史快照时可能较大）。 */
  json: string;
}

function openDatabase(factory: IDBFactory, name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_EXPERIMENTS)) {
        const store = db.createObjectStore(STORE_EXPERIMENTS, { keyPath: 'id' });
        store.createIndex('savedAt', 'savedAt');
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
      // v2：独立 CAW1 二进制图样库（与实验 JSON 库分离，资产保存原始 .caw1 字节）。
      if (!db.objectStoreNames.contains(STORE_CAW1)) {
        const cawStore = db.createObjectStore(STORE_CAW1, { keyPath: 'id' });
        cawStore.createIndex('savedAt', 'savedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
    req.onblocked = () => reject(new Error('IndexedDB 被其它标签页阻塞'));
  });
}

function tx<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = run(s);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
    t.onabort = () => reject(t.error ?? new Error('IndexedDB 事务中止'));
  });
}

export class IdbStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory = globalThis.indexedDB) {}

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) this.dbPromise = openDatabase(this.factory, DB_NAME, DB_VERSION);
    return this.dbPromise;
  }

  /** 供验证/测试重置连接。 */
  reset(): void {
    this.dbPromise = null;
  }

  async saveExperiment(record: SavedExperimentMeta): Promise<void> {
    const db = await this.db();
    await tx(db, STORE_EXPERIMENTS, 'readwrite', (s) => s.put(record));
  }

  async listExperiments(): Promise<Omit<SavedExperimentMeta, 'json'>[]> {
    const db = await this.db();
    const all = await tx<SavedExperimentMeta[]>(db, STORE_EXPERIMENTS, 'readonly', (s) => s.getAll() as IDBRequest<SavedExperimentMeta[]>);
    return all
      .map(({ json: _json, ...meta }) => meta)
      .sort((a, b) => b.savedAt - a.savedAt);
  }

  async loadExperiment(id: string): Promise<SavedExperimentMeta | undefined> {
    const db = await this.db();
    return tx<SavedExperimentMeta | undefined>(db, STORE_EXPERIMENTS, 'readonly', (s) => s.get(id) as IDBRequest<SavedExperimentMeta | undefined>);
  }

  async deleteExperiment(id: string): Promise<void> {
    const db = await this.db();
    await tx(db, STORE_EXPERIMENTS, 'readwrite', (s) => s.delete(id));
  }

  async setKv(key: string, value: unknown): Promise<void> {
    const db = await this.db();
    await tx(db, STORE_KV, 'readwrite', (s) => s.put(value, key));
  }

  async getKv<T>(key: string): Promise<T | undefined> {
    const db = await this.db();
    return tx<T | undefined>(db, STORE_KV, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  }

  async deleteKv(key: string): Promise<void> {
    const db = await this.db();
    await tx(db, STORE_KV, 'readwrite', (s) => s.delete(key));
  }

  // ---------------- CAW1 图样资产（v2 store） ----------------

  async saveCaw1Asset(record: Caw1AssetRecord): Promise<void> {
    const db = await this.db();
    await tx(db, STORE_CAW1, 'readwrite', (s) => s.put(record));
  }

  /** 列表只取元数据（结构化克隆后剔除 bytes，避免反复搬运大字节）。 */
  async listCaw1Assets(): Promise<Caw1AssetMeta[]> {
    const db = await this.db();
    const all = await tx<Caw1AssetRecord[]>(db, STORE_CAW1, 'readonly', (s) => s.getAll() as IDBRequest<Caw1AssetRecord[]>);
    return all
      .map(({ bytes: _bytes, ...meta }) => meta)
      .sort((a, b) => b.savedAt - a.savedAt);
  }

  async loadCaw1Asset(id: string): Promise<Caw1AssetRecord | undefined> {
    const db = await this.db();
    return tx<Caw1AssetRecord | undefined>(db, STORE_CAW1, 'readonly', (s) => s.get(id) as IDBRequest<Caw1AssetRecord | undefined>);
  }

  async deleteCaw1Asset(id: string): Promise<void> {
    const db = await this.db();
    await tx(db, STORE_CAW1, 'readwrite', (s) => s.delete(id));
  }
}

/** 浏览器应用使用的单例。 */
export const idbStore = new IdbStore();

/** 构造保存记录元数据（liveCount 取当前显示代）。 */
export function buildSavedMeta(args: {
  id: string;
  name: string;
  savedAt: number;
  width: number;
  height: number;
  boundary: BoundaryMode;
  rule: Rule;
  ruleCode: string;
  generation: number;
  liveCount: number;
  json: string;
}): SavedExperimentMeta {
  return { ...args };
}

/**
 * CAW1 图样资产：原始 .caw1 字节（头+载荷）与列表元数据分开存放于同一记录。
 * bytes 为结构化克隆可持久化的 Uint8Array；staleSignatures 记录收藏时源运行的
 * 笔划/规则签名，源图后续变化即可据此把预览标记为过期（不删除资产本身）。
 */
export interface Caw1AssetRecord {
  id: string;
  name: string;
  savedAt: number;
  width: number;
  height: number;
  boundary: BoundaryMode;
  rule: Rule;
  ruleCode: string;
  marker: Caw1Encoding;
  /** 整文件字节数（18 + 载荷）。 */
  fileBytes: number;
  payloadBytes: number;
  /** 同一幅图两种编码各自的载荷字节（编码证据直接展示，无需隐式整图副本）。 */
  bitPayloadBytes: number;
  segmentPayloadBytes: number;
  liveCount: number;
  segmentCount: number | null;
  /** 收藏时源运行 id 与初态签名（用于过期检测）。 */
  sourceRunId: string | null;
  sourceSignature: number;
  /** 原始 CAW1 字节。 */
  bytes: Uint8Array;
  /** 自适应/固定编码的选择说明。 */
  choiceReason: string;
}

export interface Caw1AssetMeta extends Omit<Caw1AssetRecord, 'bytes'> {
  /** 列表项不含字节；需要时按 id 单独 loadCaw1Asset 拉取。 */
}
