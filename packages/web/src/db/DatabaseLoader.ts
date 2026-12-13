/**
 * Database Loader for Phage Explorer Web
 *
 * Handles loading the SQLite database from network or IndexedDB cache,
 * initializing sql.js, and providing load progress callbacks.
 */

import type { Database, SqlJsStatic } from 'sql.js';
import { setDatabaseCacheVersion } from '../api/cache';
import { isWASMSupported, detectWASM } from '../utils/wasm';
import {
  DbTimingRecorder,
  storeDbTiming,
  logDbTiming,
  type DbLoadTiming,
} from './db-timing';
import {
  isQuotaError,
  safeCacheWrite,
  logCacheStats,
  type CacheWriteResult,
  type SnapshotRevision,
} from './db-cache';

// Cached sql.js instance - use dynamic import because sql.js is CommonJS
let sqlJsPromise: Promise<SqlJsStatic> | null = null;
async function getSqlJs(config?: { locateFile?: (file: string) => string }): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      // Dynamic import for CommonJS compatibility
      const SqlJs = await import('sql.js');
      // Access the init function - handle various module formats
      const mod = SqlJs as any;
      const initFn = mod.default ?? mod;
      if (typeof initFn === 'function') {
        return initFn(config);
      }
      // If mod.default is an object with default (double-wrapped), unwrap it
      if (typeof initFn?.default === 'function') {
        return initFn.default(config);
      }
      throw new Error(`Cannot find sql.js init function`);
    })().catch((error) => {
      // Allow retry on transient failures (network hiccups, CDN flake, etc.).
      sqlJsPromise = null;
      throw error;
    });
  }
  return sqlJsPromise;
}
import { SqlJsRepository } from './SqlJsRepository';
import type {
  PhageRepository,
  DatabaseLoaderConfig,
  DatabaseLoadProgress,
  DatabaseManifest,
} from './types';
import { databaseManifestUrl, isDatabaseManifest } from './types';

const INDEXEDDB_NAME = 'phage-explorer-db';
const INDEXEDDB_STORE = 'database';
const INDEXEDDB_VERSION = 1;

interface CachedDatabase {
  version: 2;
  data: Uint8Array;
  contentVersion: string;
  sha256: string;
}

class DatabaseIntegrityError extends Error {
  constructor() {
    super('Database integrity check failed. The download does not match its manifest; the previous cache has been preserved.');
    this.name = 'DatabaseIntegrityError';
  }
}

/** Decoder code can be unavailable even when the compressed artifact is valid. */
class GzipDecoderUnavailableError extends Error {
  constructor() {
    super('Gzip decoder is unavailable; use the verified raw database transport.');
    this.name = 'GzipDecoderUnavailableError';
  }
}

/** Immutable descriptors stay bound to one publication even if the aliases change mid-download. */
export function databaseDownloadUrls(config: DatabaseLoaderConfig, manifest: DatabaseManifest): { sqlite: string; gzip: string } {
  if (!isDatabaseManifest(manifest)) throw new Error('A valid database manifest is required.');
  const base = typeof window === 'undefined' ? undefined : window.location.href;
  if (manifest.artifacts) {
    const manifestUrl = databaseManifestUrl(config);
    return {
      sqlite: new URL(manifest.artifacts.sqlite.path, manifestUrl).href,
      gzip: new URL(manifest.artifacts.gzip.path, manifestUrl).href,
    };
  }
  // Portable releases and already installed version-2 datasets use the original
  // filenames and version query. They retain the same checksum requirements.
  let sqlite: string;
  try {
    const url = new URL(config.databaseUrl, base);
    url.searchParams.set('v', manifest.contentVersion);
    sqlite = url.href;
  } catch {
    const separator = config.databaseUrl.includes('?') ? '&' : '?';
    sqlite = `${config.databaseUrl}${separator}v=${encodeURIComponent(manifest.contentVersion)}`;
  }
  const queryIndex = sqlite.indexOf('?');
  const path = queryIndex === -1 ? sqlite : sqlite.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : sqlite.slice(queryIndex);
  return { sqlite, gzip: path.endsWith('.gz') ? sqlite : `${path}.gz${query}` };
}

async function sha256(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(data));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function verifyDatabaseBytes(data: Uint8Array, manifest: DatabaseManifest): Promise<void> {
  if (!isDatabaseManifest(manifest)) throw new Error('Unsupported database manifest. Refresh the application.');
  if (data.byteLength !== manifest.size || await sha256(data) !== manifest.sha256) { // ubs:ignore — these public integrity hashes contain no secret.
    throw new DatabaseIntegrityError();
  }
}

/**
 * Convert a Uint8Array view into an ArrayBuffer.
 *
 * Some Web APIs (Blob, WebCrypto) are typed in TS as requiring `ArrayBuffer`
 * (not `SharedArrayBuffer` / `ArrayBufferLike`). We only copy when necessary.
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = bytes;
  if (buffer instanceof ArrayBuffer) {
    if (byteOffset === 0 && byteLength === buffer.byteLength) return buffer;
    return buffer.slice(byteOffset, byteOffset + byteLength);
  }

  // SharedArrayBuffer (or other ArrayBufferLike): copy into a new ArrayBuffer.
  const copy = new Uint8Array(byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Open IndexedDB database
 */
function openIndexedDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(INDEXEDDB_NAME, INDEXEDDB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(INDEXEDDB_STORE)) {
        db.createObjectStore(INDEXEDDB_STORE);
      }
    };
  });
}

/**
 * Get value from IndexedDB
 */
async function getFromIndexedDB<T>(key: string): Promise<T | null> {
  const db = await openIndexedDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(INDEXEDDB_STORE, 'readonly');
    const store = transaction.objectStore(INDEXEDDB_STORE);
    const request = store.get(key);

    request.onerror = () => {
      db.close();
      reject(request.error);
    };
    request.onsuccess = () => resolve(request.result ?? null);

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      db.close();
      reject(new Error('IndexedDB transaction aborted'));
    };
    transaction.oncomplete = () => db.close();
  });
}

/**
 * Set value in IndexedDB
 */
async function setInIndexedDB<T>(key: string, value: T): Promise<void> {
  const db = await openIndexedDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(INDEXEDDB_STORE, 'readwrite');
    const store = transaction.objectStore(INDEXEDDB_STORE);
    const request = store.put(value, key);

    request.onerror = () => {
      db.close();
      reject(request.error);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      db.close();
      reject(new Error('IndexedDB transaction aborted'));
    };
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
  });
}

/**
 * Older builds kept one snapshot per dbName. Only adopt those bytes when a
 * descriptor cached for this address agrees with their logical and byte identity.
 * A single transaction prevents migration from overwriting a concurrent download.
 */
async function accessLegacySnapshot(
  dbName: string, manifestUrl: string, snapshotKey: string, clear = false,
): Promise<CachedDatabase | null> {
  const db = await openIndexedDB();
  try {
    return await new Promise<CachedDatabase | null>((resolve, reject) => {
      const transaction = db.transaction(INDEXEDDB_STORE, 'readwrite');
      const store = transaction.objectStore(INDEXEDDB_STORE);
      const legacyKey = `${dbName}:snapshot`;
      const scoped = store.get(snapshotKey);
      const revision = store.get(snapshotKey + ':revision');
      const absolute = store.get(`manifest:${manifestUrl}`);
      const address = new URL(manifestUrl);
      // A root-relative old key is unambiguous only on this origin. An old
      // document-relative key may have referred to any directory on the site.
      const rooted = typeof location !== 'undefined' && address.origin === location.origin && !address.pathname.startsWith('//')
        ? store.get(`manifest:${address.pathname}${address.search}`) : undefined;
      const last = rooted ?? absolute;
      let result: CachedDatabase | null = null;
      last.onsuccess = () => {
        if (clear) {
          store.delete(snapshotKey);
          store.put({ id: crypto.randomUUID(), contentVersion: null } satisfies SnapshotRevision, snapshotKey + ':revision');
        }
        else if (scoped.result || revision.result) { result = scoped.result ?? null; return; }
        const manifests = [absolute.result?.manifest, rooted?.result?.manifest].filter(isDatabaseManifest);
        if (manifests.length === 0) return;
        const legacy = store.get(legacyKey);
        legacy.onsuccess = () => {
          const entry = legacy.result as CachedDatabase | undefined;
          if (!entry || entry.version !== 2 || !(entry.data instanceof Uint8Array) ||
              !manifests.some(manifest => manifest.contentVersion === entry.contentVersion &&
                manifest.sha256 === entry.sha256 && manifest.size === entry.data.byteLength)) return;
          if (!clear) {
            result = entry;
            store.put(entry, snapshotKey);
            store.put({ id: crypto.randomUUID(), contentVersion: entry.contentVersion } satisfies SnapshotRevision, snapshotKey + ':revision');
          }
          store.delete(legacyKey);
        };
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => {
        // IndexedDB rolls back a failed migration. Keep these source-matched
        // bytes available to the caller's integrity check even under quota.
        if (result && !clear) resolve(result);
        else reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
      };
    });
  } finally { db.close(); }
}

/**
 * Fetch manifest with ETag-based conditional request.
 * Returns cached manifest if server returns 304 Not Modified.
 */
async function fetchManifestWithETag(
  manifestUrl: string
): Promise<{ manifest: DatabaseManifest | null; confirmed: boolean }> {
  let cachedEtag: string | null = null;
  let cachedManifest: DatabaseManifest | null = null;
  const cacheKey = `manifest:${manifestUrl}`;

  // Cache reads are best-effort; IDB may be unavailable (private mode / quota / permissions).
  try {
    const cached = await getFromIndexedDB<{ etag: string | null; manifest: unknown }>(cacheKey);
    if (cached && isDatabaseManifest(cached.manifest)) {
      cachedEtag = cached.etag;
      cachedManifest = cached.manifest;
    }
  } catch {
    cachedEtag = null;
    cachedManifest = null;
  }

  const fetchWith = async (headers?: HeadersInit) =>
    fetch(manifestUrl, { cache: 'no-cache', headers, signal: AbortSignal.timeout(10_000) });

  let response: Response;
  try {
    const headers: HeadersInit = {};
    if (cachedEtag) {
      headers['If-None-Match'] = cachedEtag;
    }
    response = await fetchWith(headers);
  } catch {
    return { manifest: cachedManifest, confirmed: false };
  }

  // 304 Not Modified - use cached manifest, but if the cache is missing fall back to a full fetch.
  if (response.status === 304) {
    if (cachedManifest) {
      return { manifest: cachedManifest, confirmed: true };
    }
    try {
      response = await fetchWith();
    } catch {
      return { manifest: null, confirmed: false };
    }
  }

  if (!response.ok) {
    // Offline or error - try to use cached manifest
    if (cachedManifest) {
      return { manifest: cachedManifest, confirmed: false };
    }
    return { manifest: null, confirmed: false };
  }

  let manifest: DatabaseManifest;
  try {
    const value: unknown = await response.json();
    if (!isDatabaseManifest(value)) throw new Error('Unsupported database manifest');
    manifest = value;
  } catch {
    if (cachedManifest) {
      return { manifest: cachedManifest, confirmed: false };
    }
    return { manifest: null, confirmed: false };
  }

  // Cache writes are best-effort; a quota/IDB failure should not block the app.
  try {
    await setInIndexedDB(cacheKey, { etag: response.headers.get('ETag'), manifest });
  } catch {
    // Ignore caching failures.
  }

  return { manifest, confirmed: true };
}

/**
 * Transport integrity alone cannot prove a SQLite file works with this build.
 * Prepare the actual reader's required statements and exercise its catalog query
 * before accepting a download, including unattended background replacements.
 */
async function openCatalog(db: Database): Promise<SqlJsRepository> {
  try {
    const repository = new SqlJsRepository(db);
    if (!(await repository.listPhages()).length) throw new Error('The catalog has no phages.');
    return repository;
  } catch (cause) {
    db.close();
    throw new Error('The SQLite catalog is empty or incompatible with this version of Phage Explorer.', { cause });
  }
}

/**
 * Database loader class
 */
export class DatabaseLoader {
  private config: Required<DatabaseLoaderConfig>;
  private readonly snapshotKey: string;
  private repository: SqlJsRepository | null = null;
  private sqlPromise: Promise<SqlJsStatic> | null = null;
  /** Current timing recorder (dev-only instrumentation) */
  private timing: DbTimingRecorder | null = null;

  // --- gzip decompression worker (pako fallback) ---
  private gzipWorker: Worker | null = null;
  private gzipWorkerNextId = 1;
  private gzipWorkerRequests = new Map<
    number,
    { resolve: (data: Uint8Array) => void; reject: (error: Error) => void }
  >();
  /** Last completed timing result (for external access) */
  private lastTiming: DbLoadTiming | null = null;
  private updatePromise: Promise<boolean> | null = null;
  private cacheWritePromise: Promise<CacheWriteResult> | null = null;

  constructor(config: DatabaseLoaderConfig) {
    this.config = {
      databaseUrl: config.databaseUrl,
      manifestUrl: databaseManifestUrl(config),
      dbName: config.dbName ?? 'phage-db',
      onProgress: config.onProgress ?? (() => {}),
    };
    this.snapshotKey = JSON.stringify([this.config.dbName, this.config.manifestUrl, 'snapshot']);
  }

  /**
   * Initialize sql.js (lazy, cached)
   */
  private async getSqlJs(): Promise<SqlJsStatic> {
    if (!this.sqlPromise) {
      this.sqlPromise = getSqlJs({
        // Load WASM from CDN
        locateFile: (file: string) =>
          `https://sql.js.org/dist/${file}`,
      }).catch((error) => {
        this.sqlPromise = null;
        throw error;
      });
    }
    return this.sqlPromise;
  }

  /**
   * Report progress
   */
  private progress(
    stage: DatabaseLoadProgress['stage'],
    percent: number,
    message: string,
    cached = false,
    updateStatus?: DatabaseLoadProgress['updateStatus'],
    cacheStatus?: DatabaseLoadProgress['cacheStatus']
  ): void {
    if (this.repository && stage !== 'ready' && stage !== 'error') {
      this.config.onProgress({ stage: 'ready', percent: 100, message: 'Updating the database in the background. Your cached data remains available.', cached: true, updateStatus: 'pending', cacheStatus: 'saved' });
      return;
    }
    this.config.onProgress({ stage, percent, message, cached, updateStatus, cacheStatus: cacheStatus ?? (cached ? 'saved' : undefined) });
  }

  /**
   * Check if cached database is valid
   */
  async checkCache(): Promise<{
    valid: boolean;
    entry?: CachedDatabase;
    stale?: boolean;
  }> {
    this.progress('checking', 0, 'Checking cache...');

    try {
      // Check if we have a cached database
      const entry = await this.readVerifiedCache();
      if (!entry) return { valid: false };

      // Try to fetch manifest with ETag support (much faster for unchanged manifests)
      const { manifest, confirmed } = await fetchManifestWithETag(this.config.manifestUrl);
      return { valid: true, entry, stale: confirmed && !!manifest && manifest.contentVersion !== entry.contentVersion };
    } catch {
      return { valid: false };
    }
  }

  private async readVerifiedCache(): Promise<CachedDatabase | null> {
    const entry = await getFromIndexedDB<CachedDatabase>(this.snapshotKey) ??
      await accessLegacySnapshot(this.config.dbName, this.config.manifestUrl, this.snapshotKey);
    if (!entry || entry.version !== 2 || !(entry.data instanceof Uint8Array) ||
        !this.isValidSqliteData(entry.data) ||
        !/^[a-f0-9]{64}$/.test(entry.contentVersion) || await sha256(entry.data) !== entry.sha256) {
      return null;
    }
    return entry;
  }

  /**
   * Load database from cache
   */
  async loadFromCache(): Promise<Database | null> {
    try {
      const entry = await this.readVerifiedCache();
      if (!entry) return null;

      this.progress('initializing', 90, 'Initializing from cache...', true);
      const SQL = await this.getSqlJs();
      return new SQL.Database(entry.data);
    } catch (error) {
      console.error('Failed to load from cache:', error);
      // A failed WASM initialization or transient read does not invalidate
      // verified bytes. A concurrent tab may also have saved a newer copy.
      return null;
    }
  }

  /**
   * Validate data has SQLite file header
   */
  private isValidSqliteData(data: Uint8Array): boolean {
    if (data.length < 16) return false;
    // SQLite files start with the 16-byte header: "SQLite format 3\0"
    // Compare bytes directly to avoid depending on TextDecoder (browser compatibility).
    return (
      data[0] === 0x53 && // S
      data[1] === 0x51 && // Q
      data[2] === 0x4c && // L
      data[3] === 0x69 && // i
      data[4] === 0x74 && // t
      data[5] === 0x65 && // e
      data[6] === 0x20 && // ' '
      data[7] === 0x66 && // f
      data[8] === 0x6f && // o
      data[9] === 0x72 && // r
      data[10] === 0x6d && // m
      data[11] === 0x61 && // a
      data[12] === 0x74 && // t
      data[13] === 0x20 && // ' '
      data[14] === 0x33 && // 3
      data[15] === 0x00
    );
  }

  private formatAsciiPreview(data: Uint8Array, maxBytes: number): string {
    const limit = Math.min(data.length, maxBytes);
    let out = '';
    for (let i = 0; i < limit; i++) {
      const b = data[i];
      out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
    }
    return out;
  }

  private canUseGzipDecompressionStream(): boolean {
    const ctor = (globalThis as any).DecompressionStream as undefined | (new (format: string) => TransformStream);
    if (!ctor) return false;
    try {
      // Some environments may expose the ctor but not support gzip.
      new ctor('gzip');
      return true;
    } catch {
      return false;
    }
  }

  private async getGzipDecompressor(): Promise<
    | { label: string; decompress: (data: Uint8Array) => Promise<Uint8Array> }
    | null
  > {
    if (this.canUseGzipDecompressionStream()) {
      return { label: 'native', decompress: (data) => this.decompressGzip(data) };
    }

    // Fallback for browsers without `DecompressionStream('gzip')` (e.g., older Safari):
    // dynamically import pako so modern browsers don't pay the cost.
    return { label: 'pako', decompress: (data) => this.decompressGzipWithPako(data) };
  }

  private async decompressGzip(data: Uint8Array): Promise<Uint8Array> {
    const ctor = (globalThis as any).DecompressionStream as undefined | (new (format: string) => TransformStream);
    if (!ctor) {
      throw new GzipDecoderUnavailableError();
    }
    let ds: TransformStream;
    try { ds = new ctor('gzip'); }
    catch { throw new GzipDecoderUnavailableError(); }
    const decompressedStream = new Blob([toArrayBuffer(data)]).stream().pipeThrough(ds);
    const buffer = await new Response(decompressedStream).arrayBuffer();
    return new Uint8Array(buffer);
  }

  private canUseModuleWorker(): boolean {
    return typeof Worker !== 'undefined';
  }

  private ensureGzipWorker(): Worker {
    if (this.gzipWorker) return this.gzipWorker;

    if (!this.canUseModuleWorker()) {
      throw new Error('Worker not available');
    }

    let worker: Worker;
    try {
      // Prefer module workers (fastest path in modern browsers).
      worker = new Worker(new URL('./gzip-decompress.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      // Fallback for older browsers that support Workers but not module workers.
      worker = new Worker(new URL('./gzip-decompress.worker.ts', import.meta.url));
    }

    worker.onmessage = (event: MessageEvent) => {
      const payload = event.data as
        | { id: number; ok: true; buffer: ArrayBuffer }
        | { id: number; ok: false; error: string };

      const pending = this.gzipWorkerRequests.get(payload.id);
      if (!pending) return;
      this.gzipWorkerRequests.delete(payload.id);

      if (!payload.ok) {
        pending.reject(new Error(payload.error));
        return;
      }

      pending.resolve(new Uint8Array(payload.buffer));
    };

    worker.onerror = () => {
      const error = new Error('gzip worker error');
      for (const pending of this.gzipWorkerRequests.values()) {
        pending.reject(error);
      }
      this.gzipWorkerRequests.clear();

      // Reset so future calls can attempt to recreate a fresh worker.
      // Always null the reference unconditionally - the worker is terminated
      // and cannot be reused. If a new worker was created concurrently, this
      // will cause it to be recreated on next use, which is safe.
      worker.terminate();
      this.gzipWorker = null;
    };

    this.gzipWorker = worker;
    return worker;
  }

  private async decompressGzipWithPakoWorker(data: Uint8Array): Promise<Uint8Array> {
    const worker = this.ensureGzipWorker();
    const id = this.gzipWorkerNextId++;

    return new Promise<Uint8Array>((resolve, reject) => {
      this.gzipWorkerRequests.set(id, { resolve, reject });

      try {
        // Do NOT transfer the input buffer so we can safely fall back to the main-thread path on error.
        worker.postMessage({ id, data });
      } catch (error) {
        this.gzipWorkerRequests.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async decompressGzipWithPakoMainThread(data: Uint8Array): Promise<Uint8Array> {
    let mod: any;
    try { mod = await import('pako'); }
    catch { throw new GzipDecoderUnavailableError(); }
    const ungzip: unknown = mod?.ungzip ?? mod?.default?.ungzip;
    if (typeof ungzip !== 'function') {
      throw new GzipDecoderUnavailableError();
    }
    const result = ungzip(data);
    return result instanceof Uint8Array ? result : new Uint8Array(result);
  }

  private async decompressGzipWithPako(data: Uint8Array): Promise<Uint8Array> {
    // Prefer worker decompression to avoid main-thread stalls on Safari-class browsers.
    if (this.canUseModuleWorker()) {
      try {
        return await this.decompressGzipWithPakoWorker(data);
      } catch {
        // Fall back to main-thread pako; still better than failing DB load entirely.
      }
    }

    return this.decompressGzipWithPakoMainThread(data);
  }

  private async fetchBytes(url: string, label: string, cache: RequestCache, maximumBytes?: number): Promise<Uint8Array> {
    let response: Response;
    try {
      response = await fetch(url, { cache, signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      const offlineHint =
        typeof navigator !== 'undefined' && navigator.onLine === false
          ? ' (offline?)'
          : '';
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Network error while downloading database${offlineHint}: ${message}`);
    }
    if (!response.ok) {
      const statusLabel = response.statusText ? `${response.status} ${response.statusText}` : `${response.status}`;
      throw new Error(`Database download failed (${statusLabel}). URL: ${url}`);
    }

    const contentEncoding = response.headers.get('content-encoding');
    // When Content-Encoding is present, browsers transparently decode the body stream, but
    // Content-Length (if set) may refer to the encoded (compressed) byte length. In that case,
    // progress ratios become meaningless and can exceed 100%.
    const canTrustContentLength = !contentEncoding || contentEncoding === 'identity';
    const contentLength = canTrustContentLength ? response.headers.get('content-length') : null;
    const total = contentLength ? parseInt(contentLength, 10) : 0;
    if (maximumBytes !== undefined && total > maximumBytes) {
      await response.body?.cancel().catch(() => {});
      throw new DatabaseIntegrityError();
    }
    let loaded = 0;
    let lastReportedLoaded = 0;

    const reader = response.body?.getReader();
    if (!reader) {
      const buffer = await response.arrayBuffer();
      if (maximumBytes !== undefined && buffer.byteLength > maximumBytes) throw new DatabaseIntegrityError();
      this.progress('downloading', 50, `${label}: ${Math.round(buffer.byteLength / 1024)}KB`);
      return new Uint8Array(buffer);
    }

    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      if (maximumBytes !== undefined && loaded > maximumBytes) {
        await reader.cancel().catch(() => {});
        throw new DatabaseIntegrityError();
      }

      if (total > 0) {
        const percent = Math.min(50, Math.round((loaded / total) * 40) + 10);
        this.progress('downloading', percent, `${label}: ${Math.round(loaded / 1024)}KB`);
      } else {
        // Best-effort progress when total size is unknown/unreliable.
        // We cap this to the "download" phase range (10–50).
        if (loaded - lastReportedLoaded >= 256 * 1024) {
          lastReportedLoaded = loaded;
          const approxPercent = Math.min(
            50,
            10 + Math.round((loaded / (1024 * 1024)) * 6)
          );
          this.progress('downloading', approxPercent, `${label}: ${Math.round(loaded / 1024)}KB`);
        }
      }
    }

    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const combined = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.length;
    }

    return combined;
  }

  /**
   * Save database to cache with quota error handling.
   *
   * @returns Result indicating success or quota error
   */
  async saveToCache(data: Uint8Array, manifest: DatabaseManifest): Promise<CacheWriteResult> {
    return this.persistSnapshot(data, manifest, await this.readRevision());
  }

  /** Read only the compact generation marker; never keep a transaction open during a download. */
  private async readRevision(): Promise<string | null | undefined> {
    try {
      const current = await getFromIndexedDB<SnapshotRevision>(this.snapshotKey + ':revision');
      return current?.id ?? null;
    } catch { return undefined; }
  }

  private async persistSnapshot(data: Uint8Array, manifest: DatabaseManifest, expectedId: string | null | undefined): Promise<CacheWriteResult> {
    try {
      if (expectedId === undefined) return { success: false, quotaExceeded: false, error: 'Offline database storage is unavailable.' };
      await verifyDatabaseBytes(data, manifest);
      const idb = await openIndexedDB();

      try {
        // A single IDB record/transaction binds identity to the exact verified
        // download. Exporting a live sql.js DB can change its byte layout.
        const dataResult = await safeCacheWrite(
          idb,
          INDEXEDDB_STORE,
          this.snapshotKey,
          { version: 2, data, contentVersion: manifest.contentVersion, sha256: manifest.sha256 } satisfies CachedDatabase,
          { key: this.snapshotKey + ':revision', expectedId, next: { id: crypto.randomUUID(), contentVersion: manifest.contentVersion } },
        );

        if (!dataResult.success) {
          if (dataResult.quotaExceeded) {
            console.warn(
              '[DatabaseLoader] Cache quota exceeded, falling back to network-only mode. ' +
                `Tried to cache ${(data.byteLength / 1024 / 1024).toFixed(1)}MB.`
            );
            // Log storage stats for debugging
            if (import.meta.env?.DEV) {
              await logCacheStats();
            }
          } else if (!dataResult.superseded) {
            console.error('[DatabaseLoader] Failed to cache database:', dataResult.error);
          }
          idb.close();
          return dataResult;
        }

        idb.close();
        if (import.meta.env?.DEV) {
          console.log(
            `[DatabaseLoader] Cached ${(data.byteLength / 1024 / 1024).toFixed(1)}MB database (version: ${manifest.contentVersion.slice(0, 8)}...)`
          );
        }

        return {
          success: true,
          quotaExceeded: false,
          bytesWritten: data.byteLength,
        };
      } catch (error) {
        idb.close();
        throw error;
      }
    } catch (error) {
      const quotaExceeded = isQuotaError(error);
      if (quotaExceeded) {
        console.warn('[DatabaseLoader] Cache quota exceeded during save');
      } else {
        console.error('[DatabaseLoader] Failed to save to cache:', error);
      }
      return {
        success: false,
        quotaExceeded,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Clear the cache
   */
  async clearCache(): Promise<void> {
    await accessLegacySnapshot(this.config.dbName, this.config.manifestUrl, this.snapshotKey, true);
  }

  /** Re-fetch the same transport from origin once if cached bytes fail integrity. */
  private async verifiedTransfer(
    manifest: DatabaseManifest,
    forceDownload: boolean,
    read: (mode: RequestCache) => Promise<Uint8Array>
  ): Promise<Uint8Array> {
    const attempt = async (mode: RequestCache) => {
      const bytes = await read(mode);
      await verifyDatabaseBytes(bytes, manifest);
      return bytes;
    };
    if (forceDownload) return attempt('reload');
    try {
      return await attempt('no-store');
    } catch (error) {
      if (!(error instanceof DatabaseIntegrityError)) throw error;
      try {
        return await attempt('reload');
      } catch {
        // A failed repair cannot authorize a fallback to another transport.
        throw error;
      }
    }
  }

  /**
   * Download and initialize the database
   */
  async downloadDatabase(manifest: DatabaseManifest, forceDownload = false): Promise<{ db: Database; data: Uint8Array }> {
    if (!isDatabaseManifest(manifest)) throw new Error('A valid database manifest is required.');
    const urls = databaseDownloadUrls(this.config, manifest);
    // Neither downloading nor verifying the SQLite bytes needs the SQL engine.
    // Start its independent asset fetch now rather than after the full download.
    const timing = this.timing;
    timing?.startStage('sqlJsInit');
    const sqlReady = this.getSqlJs().finally(() => timing?.endStage('sqlJsInit'));
    // Observe early failures while the download is pending. Awaiting sqlReady
    // below still propagates the original error and prevents opening/caching.
    void sqlReady.catch(() => {});
    this.progress('downloading', 10, 'Downloading database...');

    let combined: Uint8Array | null = null;

    // Prefer a pre-compressed asset (`.db.gz`) when supported to cut first-load latency.
    // Fallback to the raw `.db` if decompression isn't available or the `.gz` is missing.
    const gz = await this.getGzipDecompressor();
    if (gz) {
      try {
        this.progress('downloading', 10, 'Downloading database (compressed)...');

        combined = await this.verifiedTransfer(manifest, forceDownload, async (mode) => {
          this.timing?.startStage('fetch');
          const compressed = await this.fetchBytes(urls.gzip, 'Downloading (gzip)', mode,
            manifest.artifacts ? Math.max(manifest.size, manifest.artifacts.gzip.size) : undefined);
          this.timing?.endStage('fetch');
          this.timing?.setBytesTransferred(compressed.length);

          // Some origins return a transparently decoded SQLite file for the gzip URL.
          if (this.isValidSqliteData(compressed)) {
            this.timing?.setSource('db');
            this.timing?.setDecompressionMethod('none');
            return compressed;
          }
          if (manifest.artifacts && (compressed.length !== manifest.artifacts.gzip.size ||
              await sha256(compressed) !== manifest.artifacts.gzip.sha256)) throw new DatabaseIntegrityError();
          this.progress(
            'decompressing',
            55,
            gz.label === 'native' ? 'Decompressing database...' : 'Decompressing database (fallback)...'
          );

          this.timing?.startStage('decompress');
          let decoded: Uint8Array;
          try { decoded = await gz.decompress(compressed); }
          catch (error) {
            if (manifest.artifacts && !(error instanceof GzipDecoderUnavailableError)) throw new DatabaseIntegrityError();
            throw error;
          }
          this.timing?.endStage('decompress');
          this.timing?.setSource('db.gz');
          this.timing?.setDecompressionMethod(gz.label === 'native' ? 'native' : 'pako');
          return decoded;
        });
      } catch (error) {
        // A missing compressed transport may use raw bytes from the SAME
        // generation. An integrity failure must never try a mutable alias.
        if (error instanceof DatabaseIntegrityError) throw error;
        combined = null;
      }
    }

    if (!combined) {
      this.progress('downloading', 10, 'Downloading database...');

      this.timing?.startStage('fetch');
      combined = await this.verifiedTransfer(manifest, forceDownload, mode =>
        this.fetchBytes(urls.sqlite, 'Downloading', mode, manifest.size));
      this.timing?.endStage('fetch');

      this.timing?.setBytesTransferred(combined.length);
      this.timing?.setSource('db');
      this.timing?.setDecompressionMethod('none');
    }

    this.timing?.setBytesDecompressed(combined.length);
    this.progress('decompressing', 60, 'Processing database...');

    // Validate downloaded data is a valid SQLite database
    if (!this.isValidSqliteData(combined)) {
      // Debug: log what we actually received
      const headerBytes = Array.from(combined.slice(0, 32));
      const headerHex = headerBytes.map(b => b.toString(16).padStart(2, '0')).join(' ');
      const headerStr = this.formatAsciiPreview(combined, 64);
      console.error('Invalid SQLite data received:', {
        length: combined.length,
        headerHex,
        headerStr,
      });
      throw new Error(
        `Downloaded data is not a valid SQLite database (received ${combined.length} bytes, header: "${headerStr.slice(0, 32)}"). ` +
          'The file may be corrupted or the server returned an error page.'
      );
    }

    this.progress('initializing', 80, 'Initializing database...');

    const SQL = await sqlReady;

    this.timing?.startStage('dbOpen');
    const db = new SQL.Database(combined);
    this.timing?.endStage('dbOpen');

    return { db, data: combined };
  }

  /**
   * Load the database (from cache or network)
   */
  async load(options: { forceDownload?: boolean } = {}): Promise<PhageRepository> {
    if (this.repository) {
      return this.repository;
    }

    // Initialize timing recorder (dev-only instrumentation)
    this.timing = new DbTimingRecorder();

    // Early check for WASM support - fail fast with clear error
    if (!isWASMSupported()) {
      const wasmStatus = await detectWASM();
      const reason = wasmStatus.supported ? 'unknown' : wasmStatus.reason;
      this.progress('error', 0, `WebAssembly not supported: ${reason}. This browser cannot run Phage Explorer.`);
      throw new Error(`WebAssembly is not supported in this browser: ${reason}. Phage Explorer requires WebAssembly to run the SQLite database engine.`);
    }

    try {
      const expectedId = await this.readRevision();
      // Check cache first
      this.timing.startStage('cacheCheck');
      const cacheStatus: Awaited<ReturnType<DatabaseLoader['checkCache']>> = options.forceDownload
        ? { valid: false }
        : await this.checkCache();
      this.timing.endStage('cacheCheck');

      if (cacheStatus.valid && cacheStatus.entry) {
        const stale = cacheStatus.stale === true;
        this.progress(
          'initializing',
          80,
          stale ? 'Loading cached database (update available)...' : 'Loading from cache...',
          true
        );
        this.timing.setCached(true);
        this.timing.setSource('cache');

        this.timing.startStage('cacheRead');
        const cachedData = cacheStatus.entry.data;
        this.timing.endStage('cacheRead');

        if (cachedData && this.isValidSqliteData(cachedData)) {
          this.timing.setBytesDecompressed(cachedData.length);

          this.timing.startStage('sqlJsInit');
          const SQL = await this.getSqlJs();
          this.timing.endStage('sqlJsInit');

          this.timing.startStage('dbOpen');
          let repository: SqlJsRepository | null = null;
          try {
            repository = await openCatalog(new SQL.Database(cachedData));
          } catch (error) {
            // Older clients could cache incompatible updates. Recover through
            // the verified download path only when a different version exists.
            if (!stale) throw error;
          }
          this.timing.endStage('dbOpen');

          if (repository) {
            this.repository = repository;
            setDatabaseCacheVersion(cacheStatus.entry.contentVersion);
            this.progress(
              'ready',
              100,
              stale ? 'Database ready (cached, update available)' : 'Database ready (cached)',
              true
            );
            this.finalizeTiming();
            if (stale) void this.checkForUpdates();
            return repository;
          }
        }
      }

      // Cold load path
      this.timing.setCached(false);

      const { manifest, confirmed } = await fetchManifestWithETag(this.config.manifestUrl);
      if (!manifest || (options.forceDownload && !confirmed)) throw new Error('Database manifest unavailable or unsupported. Connect to the network and refresh the application.');

      // Download fresh copy (timing is recorded inside downloadDatabase)
      const { db, data } = await this.downloadDatabase(manifest, options.forceDownload);

      // Integrity and SQLite opening have succeeded. Do not hold first use
      // behind IndexedDB persistence, which can be slow on a busy device.
      const repository = await openCatalog(db);
      this.repository = repository;
      this.progress('ready', 100, 'Database ready. Saving the offline copy...', false, undefined, 'saving');
      this.timing.startStage('cacheWrite');
      this.cacheWritePromise = this.persistSnapshot(data, manifest, expectedId).then((saved) => {
        this.timing?.endStage('cacheWrite');
        // Timing still includes persistence; this is not a startup-speed claim.
        this.finalizeTiming();
        if (this.repository === repository) {
          const message = saved.superseded ? 'The saved dataset changed during download. Reload to use the current copy.'
            : saved.success ? 'Database ready' : 'Database ready. Offline storage is unavailable.';
          this.progress('ready', 100, message, false, saved.superseded ? 'ready' : undefined, saved.success ? 'saved' : 'unavailable');
        }
        return saved;
      });
      if (options.forceDownload) {
        // Settings reloads the page on success, so it needs a durable snapshot.
        const saved = await this.cacheWritePromise;
        if (!saved.success) {
          await repository.close();
          this.repository = null;
          if (saved.superseded) throw new Error('The saved dataset changed during refresh. Reload to use the current copy.');
          throw new Error('The verified database could not be saved. The previous cache has been preserved.');
        }
      }
      setDatabaseCacheVersion(manifest.contentVersion);
      return repository;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.progress('error', 0, `Failed to load database: ${message}`);
      throw error;
    }
  }

  /**
   * Finalize timing and log/store results (dev-only)
   */
  private finalizeTiming(): void {
    if (!this.timing) return;

    this.lastTiming = this.timing.finalize();
    logDbTiming(this.lastTiming);
    storeDbTiming(this.lastTiming);
    this.timing = null;
  }

  /**
   * Get the last timing result (for external access/testing)
   */
  getLastTiming(): DbLoadTiming | null {
    return this.lastTiming;
  }

  /**
   * Check for database updates in background
   */
  async checkForUpdates(): Promise<boolean> {
    if (!this.updatePromise) {
      this.updatePromise = this.refreshCache().finally(() => { this.updatePromise = null; });
    }
    return this.updatePromise;
  }

  private async refreshCache(): Promise<boolean> {
    try {
      const expectedId = await this.readRevision();
      // Use ETag-based conditional request for efficient checking
      const { manifest, confirmed } = await fetchManifestWithETag(this.config.manifestUrl);

      if (!confirmed || !manifest) {
        return false;
      }

      const cached = await this.readVerifiedCache();
      if (manifest.contentVersion !== cached?.contentVersion) { // ubs:ignore — compares public dataset versions, not credentials.
        if (import.meta.env?.DEV) {
          console.log('Database update available, downloading in background...');
        }
        // Download new version
        const { db, data } = await this.downloadDatabase(manifest);
        const candidate = await openCatalog(db);
        await candidate.close();
        const saved = await this.persistSnapshot(data, manifest, expectedId);
        if (!saved.success) {
          if (saved.superseded) {
            this.progress('ready', 100, 'The saved dataset changed during update. Reload to use the current copy.', true, 'ready');
            return false;
          }
          this.progress('ready', 100, 'The database update could not be saved. Your verified cached database is still in use.', true, 'failed');
          return false;
        }

        // Note: The old repository is still valid until reload
        if (import.meta.env?.DEV) {
          console.log('Database updated, reload to use new version');
        }
        this.progress('ready', 100, 'Database update downloaded. Reload to use it.', true, 'ready');
        return true;
      }

      return false;
    } catch {
      if (this.repository) {
        this.progress('ready', 100, 'Database update failed. Your verified cached database is still in use.', true, 'failed');
      }
      return false;
    }
  }

  /**
   * Get the repository (must call load() first)
   */
  getRepository(): PhageRepository {
    if (!this.repository) {
      throw new Error('Database not loaded. Call load() first.');
    }
    return this.repository;
  }

  /**
   * Close the database
   */
  async close(): Promise<void> {
    const repository = this.repository;
    this.repository = null;
    await this.cacheWritePromise;
    this.cacheWritePromise = null;
    await repository?.close();

    if (this.gzipWorker) {
      this.gzipWorker.terminate();
      this.gzipWorker = null;
    }
    for (const pending of this.gzipWorkerRequests.values()) {
      pending.reject(new Error('DatabaseLoader closed'));
    }
    this.gzipWorkerRequests.clear();
  }
}

/**
 * Create a database loader with default configuration
 */
export function createDatabaseLoader(
  databaseUrl: string,
  onProgress?: (progress: DatabaseLoadProgress) => void
): DatabaseLoader {
  return new DatabaseLoader({
    databaseUrl,
    onProgress,
  });
}

export default DatabaseLoader;
