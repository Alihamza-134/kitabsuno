import { Capacitor, registerPlugin } from "@capacitor/core";
import type {
  Book,
  BookHighlight,
  BookNote,
  BookPage,
  BookSourceType,
  DeleteBookMode,
  DeleteFailureDetail,
  LanguageCode,
  LibraryFolderBackend,
  LibraryFolderConfig,
  PageBookmark,
  PendingDeleteBatch,
  ReaderSettings,
  ReadingProgress,
} from "../types/book";
import { loadAdaptiveProfile, saveAdaptiveProfile, type LearnedWordRule } from "./adaptiveLearning";
import { parseDocumentText } from "./textProcessor";

export const LIBRARY_SCHEMA_VERSION = 2;
export const LIBRARY_APP_VERSION = "2.2.0";
export const FOLDER_CONFIG_KEY = "kitabsuno_folder_config_v1";
export const PENDING_DELETES_KEY = "kitabsuno_pending_deletes_v1";
const VIRTUAL_VFS_DB = "KitabSunoVirtualFolderDB";
const VIRTUAL_VFS_STORE = "files";

export class LowStorageError extends Error {
  public readonly code = "LOW_STORAGE";
  constructor(message = "Not enough free storage space.") {
    super(message);
    this.name = "LowStorageError";
  }
}

export interface FolderEntryInfo {
  name: string;
  isDir: boolean;
  size: number;
  lastModified: number;
}

export interface FolderHealthResult {
  valid: boolean;
  reason: "ok" | "permission_lost" | "not_found" | "not_configured";
  displayName?: string;
  hasLibraryJson?: boolean;
  hasBooksDir?: boolean;
  availableBytes?: number;
}

export interface FolderDriver {
  backend: LibraryFolderBackend;
  displayName: string;
  persistentPath?: string;
  cachePath?: string;
  checkStatus: () => Promise<FolderHealthResult>;
  getStorageInfo: () => Promise<{
    availableBytes: number;
    usedBytes: number;
    cacheBytes?: number;
    persistentPath?: string;
    cachePath?: string;
  }>;
  readText: (
    relPath: string
  ) => Promise<{ exists: boolean; content: string; recoveredFromBackup?: boolean }>;
  writeTextAtomic: (
    relPath: string,
    content: string
  ) => Promise<{ ok: boolean; bytes: number }>;
  appendTextLines?: (
    relPath: string,
    content: string
  ) => Promise<{ ok: boolean; bytes: number }>;
  readBinary: (relPath: string) => Promise<Uint8Array | null>;
  writeBinaryAtomic: (
    relPath: string,
    bytes: Uint8Array,
    mimeType?: string
  ) => Promise<{ ok: boolean; bytes: number }>;
  writeBinaryFromFileChunked: (
    relPath: string,
    file: Blob,
    mimeType?: string,
    onProgress?: (written: number, total: number) => void
  ) => Promise<{ ok: boolean; bytes: number }>;
  readBinarySlice: (
    relPath: string,
    offset: number,
    length: number
  ) => Promise<Uint8Array>;
  getFileInfo: (relPath: string) => Promise<{
    exists: boolean;
    size: number;
    lastModified?: number;
    mimeType?: string;
  }>;
  listDir: (relPath: string) => Promise<FolderEntryInfo[]>;
  deletePath: (relPath: string) => Promise<{ deleted: boolean; existed: boolean }>;
}

export interface NativePickedBookFile {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  lastModified: number;
  persisted: boolean;
}

export interface ExternalUriStatusResult {
  readable: boolean;
  exists: boolean;
  persisted: boolean;
  name?: string;
  size?: number;
  mimeType?: string;
  lastModified?: number;
}

interface LibraryFolderNativePlugin {
  openPersistentRoot: () => Promise<{
    ok: boolean;
    persistentPath: string;
    cachePath: string;
    displayName: string;
    hasLibraryJson: boolean;
    hasBooksDir: boolean;
    availableBytes: number;
    usedBytes: number;
    cacheBytes: number;
  }>;
  mediaGetStorageInfo: () => Promise<{
    availableBytes: number;
    usedBytes: number;
    cacheBytes: number;
    persistentPath: string;
    cachePath: string;
  }>;
  mediaReadTextFile: (args: { path: string }) => Promise<{
    exists: boolean;
    content: string;
    recoveredFromBackup?: boolean;
    size?: number;
  }>;
  mediaWriteTextAtomic: (args: {
    path: string;
    content: string;
  }) => Promise<{ ok: boolean; bytes: number }>;
  mediaAppendTextLines: (args: {
    path: string;
    content: string;
  }) => Promise<{ ok: boolean; bytes: number }>;
  mediaReadBinaryFile: (args: { path: string }) => Promise<{
    exists: boolean;
    base64?: string;
    size?: number;
  }>;
  mediaWriteBinaryAtomic: (args: {
    path: string;
    base64: string;
  }) => Promise<{ ok: boolean; bytes: number }>;
  mediaBeginBinaryWrite: (args: {
    path: string;
    expectedBytes?: number;
  }) => Promise<{ sessionId: string }>;
  mediaAppendBinaryChunk: (args: {
    sessionId: string;
    base64: string;
  }) => Promise<{ ok: boolean; bytes: number }>;
  mediaFinishBinaryWrite: (args: {
    sessionId: string;
    cancel?: boolean;
  }) => Promise<{ ok: boolean }>;
  mediaReadBinarySlice: (args: {
    path: string;
    offset: number;
    length: number;
  }) => Promise<{ base64: string; bytesRead: number }>;
  mediaGetFileInfo: (args: { path: string }) => Promise<{
    exists: boolean;
    size: number;
    lastModified?: number;
  }>;
  mediaListDir: (args: { path: string }) => Promise<{ entries: FolderEntryInfo[] }>;
  mediaDeletePath: (args: { path: string }) => Promise<{
    deleted: boolean;
    existed: boolean;
  }>;
  cacheGetStats: () => Promise<{
    cachePath: string;
    cacheBytes: number;
    fileCount: number;
  }>;
  cacheWriteFile: (args: {
    key: string;
    base64: string;
  }) => Promise<{ ok: boolean; bytes: number }>;
  cacheReadFile: (args: { key: string }) => Promise<{
    exists: boolean;
    base64?: string;
    bytes?: number;
  }>;
  cacheDeletePrefix: (args: { prefix: string }) => Promise<{ deleted: boolean }>;
  cacheEvictLru: (args: { maxBytes: number }) => Promise<{
    ok: boolean;
    evicted: number;
    remainingBytes: number;
  }>;
  cacheClearAll: () => Promise<{ ok: boolean }>;
  pickBookFiles: () => Promise<{
    cancelled: boolean;
    files: NativePickedBookFile[];
  }>;
  pickSingleBookFile: () => Promise<{
    cancelled: boolean;
    file?: NativePickedBookFile;
  }>;
  checkExternalUriStatus: (args: { uri: string }) => Promise<ExternalUriStatusResult>;
  computeUriFingerprint: (args: { uri: string }) => Promise<{
    fingerprint: string;
    size: number;
  }>;
  readExternalUriBytes: (args: {
    uri: string;
    maxBytes?: number;
  }) => Promise<{ base64: string; size: number }>;
  registerBookUri: (args: { bookId: string; uri: string }) => Promise<{ ok: boolean }>;
  registerBookUris: (args: {
    entries: Array<{ bookId: string; uri: string }>;
  }) => Promise<{ count: number }>;
  unregisterBookUri: (args: { bookId: string }) => Promise<{ ok: boolean }>;
}

const LibraryFolderNative =
  typeof window !== "undefined"
    ? registerPlugin<LibraryFolderNativePlugin>("LibraryFolder")
    : (null as unknown as LibraryFolderNativePlugin);

export function isNativeAndroidPlatform(): boolean {
  try {
    return typeof window !== "undefined" && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function classifyPluginError(err: unknown): Error {
  const e = err as { code?: string; message?: string };
  const raw = `${e?.code || ""} ${e?.message || ""}`.toLowerCase();
  if (
    raw.includes("low_storage") ||
    raw.includes("enospc") ||
    raw.includes("no space") ||
    raw.includes("quota")
  ) {
    return new LowStorageError(e?.message || "Not enough free storage space.");
  }
  return err instanceof Error ? err : new Error(String(err || "Storage error"));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = (b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(dataUrl || "");
  if (!match) return null;
  const mime = match[1] || "image/jpeg";
  try {
    return { bytes: base64ToBytes(match[2]), mime };
  } catch {
    return null;
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime = "image/jpeg"): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

// ---------- Per-path async mutex ----------
const pathWriteQueues = new Map<string, Promise<unknown>>();

function enqueuePathOp<T>(key: string, op: () => Promise<T>): Promise<T> {
  const prev = pathWriteQueues.get(key) || Promise.resolve();
  const next = prev.then(op, op);
  const tracked = next.then(
    () => {
      if (pathWriteQueues.get(key) === tracked) {
        pathWriteQueues.delete(key);
      }
    },
    () => {
      if (pathWriteQueues.get(key) === tracked) {
        pathWriteQueues.delete(key);
      }
    }
  );
  pathWriteQueues.set(key, tracked);
  return next;
}

// ---------- Config & PendingDeletes Persistence ----------

export function loadFolderConfig(): LibraryFolderConfig | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(FOLDER_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LibraryFolderConfig;
    if (!parsed || !parsed.backend || parsed.backend === "none") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveFolderConfig(config: LibraryFolderConfig | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (!config) {
      localStorage.removeItem(FOLDER_CONFIG_KEY);
    } else {
      localStorage.setItem(FOLDER_CONFIG_KEY, JSON.stringify(config));
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadPendingDeletesLocal(): PendingDeleteBatch[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(PENDING_DELETES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as PendingDeleteBatch[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function savePendingDeletesLocal(batches: PendingDeleteBatch[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (batches.length === 0) {
      localStorage.removeItem(PENDING_DELETES_KEY);
    } else {
      localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify(batches));
    }
  } catch {
    // Ignore
  }
}

// ---------- Driver 0: Android Media Automatic Persistent Driver (Invisible) ----------

function createAndroidMediaDriver(config: LibraryFolderConfig): FolderDriver {
  return {
    backend: "android-media",
    displayName:
      config.displayName || "Android/media/com.kitabsuno.app/KitabSuno",
    persistentPath: config.path,
    cachePath: config.cachePath,

    async checkStatus() {
      try {
        const res = await LibraryFolderNative.openPersistentRoot();
        return {
          valid: res.ok,
          reason: "ok",
          displayName: res.displayName,
          hasLibraryJson: res.hasLibraryJson,
          hasBooksDir: res.hasBooksDir,
          availableBytes: res.availableBytes,
        };
      } catch {
        return { valid: false, reason: "not_found" };
      }
    },

    async getStorageInfo() {
      try {
        return await LibraryFolderNative.mediaGetStorageInfo();
      } catch (err) {
        throw classifyPluginError(err);
      }
    },

    async readText(relPath) {
      try {
        return await LibraryFolderNative.mediaReadTextFile({ path: relPath });
      } catch {
        return { exists: false, content: "" };
      }
    },

    async writeTextAtomic(relPath, content) {
      return await enqueuePathOp(`media:${relPath}`, async () => {
        try {
          return await LibraryFolderNative.mediaWriteTextAtomic({
            path: relPath,
            content,
          });
        } catch (err) {
          throw classifyPluginError(err);
        }
      });
    },

    async appendTextLines(relPath, content) {
      return await enqueuePathOp(`media:${relPath}`, async () => {
        try {
          return await LibraryFolderNative.mediaAppendTextLines({
            path: relPath,
            content,
          });
        } catch (err) {
          throw classifyPluginError(err);
        }
      });
    },

    async readBinary(relPath) {
      try {
        const res = await LibraryFolderNative.mediaReadBinaryFile({ path: relPath });
        if (!res.exists || !res.base64) return null;
        return base64ToBytes(res.base64);
      } catch {
        return null;
      }
    },

    async writeBinaryAtomic(relPath, bytes, mimeType) {
      return await enqueuePathOp(`media:${relPath}`, async () => {
        try {
          if (bytes.length > 1024 * 1024) {
            return await this.writeBinaryFromFileChunked(
              relPath,
              new Blob([new Uint8Array(bytes)], {
                type: mimeType || "application/octet-stream",
              }),
              mimeType
            );
          }
          return await LibraryFolderNative.mediaWriteBinaryAtomic({
            path: relPath,
            base64: bytesToBase64(bytes),
          });
        } catch (err) {
          throw classifyPluginError(err);
        }
      });
    },

    async writeBinaryFromFileChunked(relPath, file, _mimeType, onProgress) {
      return await enqueuePathOp(`media:${relPath}`, async () => {
        let sessionId = "";
        try {
          const begin = await LibraryFolderNative.mediaBeginBinaryWrite({
            path: relPath,
            expectedBytes: file.size,
          });
          sessionId = begin.sessionId;
          const CHUNK_SIZE = 512 * 1024;
          let offset = 0;
          while (offset < file.size) {
            const end = Math.min(file.size, offset + CHUNK_SIZE);
            const buf = await file.slice(offset, end).arrayBuffer();
            await LibraryFolderNative.mediaAppendBinaryChunk({
              sessionId,
              base64: bytesToBase64(new Uint8Array(buf)),
            });
            offset = end;
            onProgress?.(offset, file.size);
          }
          await LibraryFolderNative.mediaFinishBinaryWrite({
            sessionId,
            cancel: false,
          });
          return { ok: true, bytes: file.size };
        } catch (err) {
          if (sessionId) {
            await LibraryFolderNative.mediaFinishBinaryWrite({
              sessionId,
              cancel: true,
            }).catch(() => {});
          }
          throw classifyPluginError(err);
        }
      });
    },

    async readBinarySlice(relPath, offset, length) {
      const res = await LibraryFolderNative.mediaReadBinarySlice({
        path: relPath,
        offset,
        length,
      });
      return base64ToBytes(res.base64 || "");
    },

    async getFileInfo(relPath) {
      try {
        return await LibraryFolderNative.mediaGetFileInfo({ path: relPath });
      } catch {
        return { exists: false, size: 0 };
      }
    },

    async listDir(relPath) {
      try {
        const res = await LibraryFolderNative.mediaListDir({ path: relPath });
        return res.entries || [];
      } catch {
        return [];
      }
    },

    async deletePath(relPath) {
      try {
        return await LibraryFolderNative.mediaDeletePath({ path: relPath });
      } catch (err) {
        throw classifyPluginError(err);
      }
    },
  };
}

// ---------- Driver 1: OPFS Sandbox Driver (Web) ----------

async function resolveDirForHandle(
  root: FileSystemDirectoryHandle,
  relDir: string,
  create: boolean
): Promise<FileSystemDirectoryHandle | null> {
  const parts = relDir.split("/").filter((s) => s && s !== ".");
  let cur = root;
  for (const part of parts) {
    try {
      cur = await cur.getDirectoryHandle(part, { create });
    } catch {
      return null;
    }
  }
  return cur;
}

function splitPathParts(relPath: string): { parent: string; name: string } {
  const norm = relPath.replace(/^\/+|\/+$/g, "");
  const idx = norm.lastIndexOf("/");
  if (idx === -1) return { parent: "", name: norm };
  return { parent: norm.slice(0, idx), name: norm.slice(idx + 1) };
}

function createOpfsDriver(
  rootHandle: FileSystemDirectoryHandle,
  displayName: string
): FolderDriver {
  const getDir = async (relDir: string, create: boolean) =>
    await resolveDirForHandle(rootHandle, relDir, create);

  const getFileHandle = async (relPath: string): Promise<FileSystemFileHandle | null> => {
    const { parent, name } = splitPathParts(relPath);
    if (!name) return null;
    const dir = parent ? await getDir(parent, false) : rootHandle;
    if (!dir) return null;
    try {
      return await dir.getFileHandle(name, { create: false });
    } catch {
      return null;
    }
  };

  return {
    backend: "opfs",
    displayName,

    async checkStatus() {
      try {
        const lib = await getFileHandle("library.json");
        const booksDir = await getDir("books", false);
        let availableBytes = -1;
        if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
          const est = await navigator.storage.estimate();
          if (est.quota && est.usage !== undefined) {
            availableBytes = Math.max(0, est.quota - est.usage);
          }
        }
        return {
          valid: true,
          reason: "ok",
          displayName,
          hasLibraryJson: Boolean(lib),
          hasBooksDir: Boolean(booksDir),
          availableBytes,
        };
      } catch {
        return { valid: false, reason: "permission_lost" };
      }
    },

    async getStorageInfo() {
      let availableBytes = -1;
      if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
        try {
          const est = await navigator.storage.estimate();
          if (est.quota && est.usage !== undefined) {
            availableBytes = Math.max(0, est.quota - est.usage);
          }
        } catch {
          // Ignore
        }
      }
      const computeUsed = async (dir: FileSystemDirectoryHandle): Promise<number> => {
        let sum = 0;
        const iter = (dir as unknown as {
          values: () => AsyncIterable<FileSystemHandle>;
        }).values();
        for await (const entry of iter) {
          if (entry.kind === "file") {
            const f = await (entry as FileSystemFileHandle).getFile();
            sum += f.size;
          } else {
            sum += await computeUsed(entry as FileSystemDirectoryHandle);
          }
        }
        return sum;
      };
      let usedBytes = 0;
      try {
        usedBytes = await computeUsed(rootHandle);
      } catch {
        usedBytes = 0;
      }
      return { availableBytes, usedBytes };
    },

    async readText(relPath) {
      let recoveredFromBackup = false;
      let fh = await getFileHandle(relPath);
      if (!fh) {
        fh = await getFileHandle(`${relPath}.bak`);
        if (fh) recoveredFromBackup = true;
      }
      if (!fh) return { exists: false, content: "" };
      try {
        const f = await fh.getFile();
        return { exists: true, content: await f.text(), recoveredFromBackup };
      } catch {
        return { exists: false, content: "" };
      }
    },

    async writeTextAtomic(relPath, content) {
      const encoded = new TextEncoder().encode(content);
      return await this.writeBinaryAtomic(relPath, encoded, "application/json");
    },

    async readBinary(relPath) {
      const fh = await getFileHandle(relPath);
      if (!fh) return null;
      const f = await fh.getFile();
      return new Uint8Array(await f.arrayBuffer());
    },

    async writeBinaryAtomic(relPath, bytes) {
      return await this.writeBinaryFromFileChunked(
        relPath,
        new Blob([new Uint8Array(bytes)])
      );
    },

    async writeBinaryFromFileChunked(relPath, file, _mimeType, onProgress) {
      return await enqueuePathOp(`opfs:${relPath}`, async () => {
        const { parent, name } = splitPathParts(relPath);
        const dir = parent ? await getDir(parent, true) : rootHandle;
        if (!dir) throw new Error(`Could not create parent directory for ${relPath}`);

        const tempName = `${name}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
        const tempHandle = await dir.getFileHandle(tempName, { create: true });
        try {
          const writable = await tempHandle.createWritable();
          const CHUNK = 1024 * 1024;
          let offset = 0;
          while (offset < file.size) {
            const end = Math.min(file.size, offset + CHUNK);
            const slice = await file.slice(offset, end).arrayBuffer();
            await writable.write(new Uint8Array(slice));
            offset = end;
            onProgress?.(offset, file.size);
          }
          await writable.close();

          const movable = tempHandle as unknown as {
            move?: (destDir: FileSystemDirectoryHandle, newName: string) => Promise<void>;
          };
          let moved = false;
          if (typeof movable.move === "function") {
            try {
              await movable.move(dir, name);
              moved = true;
            } catch {
              moved = false;
            }
          }
          if (!moved) {
            const finalHandle = await dir.getFileHandle(name, { create: true });
            const outWritable = await finalHandle.createWritable();
            const tempFile = await tempHandle.getFile();
            let off2 = 0;
            while (off2 < tempFile.size) {
              const end2 = Math.min(tempFile.size, off2 + CHUNK);
              await outWritable.write(
                new Uint8Array(await tempFile.slice(off2, end2).arrayBuffer())
              );
              off2 = end2;
            }
            await outWritable.close();
            await dir.removeEntry(tempName).catch(() => {});
          }
          return { ok: true, bytes: file.size };
        } catch (err) {
          await dir.removeEntry(tempName).catch(() => {});
          throw classifyPluginError(err);
        }
      });
    },

    async readBinarySlice(relPath, offset, length) {
      const fh = await getFileHandle(relPath);
      if (!fh) throw new Error(`File not found: ${relPath}`);
      const f = await fh.getFile();
      const buf = await f.slice(offset, Math.min(f.size, offset + length)).arrayBuffer();
      return new Uint8Array(buf);
    },

    async getFileInfo(relPath) {
      const fh = await getFileHandle(relPath);
      if (!fh) return { exists: false, size: 0 };
      const f = await fh.getFile();
      return {
        exists: true,
        size: f.size,
        lastModified: f.lastModified,
        mimeType: f.type,
      };
    },

    async listDir(relPath) {
      const dir = relPath ? await getDir(relPath, false) : rootHandle;
      if (!dir) return [];
      const entries: FolderEntryInfo[] = [];
      const iter = (dir as unknown as {
        values: () => AsyncIterable<FileSystemHandle>;
      }).values();
      for await (const entry of iter) {
        if (entry.name.includes(".tmp.")) continue;
        if (entry.name.endsWith(".bak")) continue;
        if (entry.kind === "file") {
          const f = await (entry as FileSystemFileHandle).getFile();
          entries.push({
            name: entry.name,
            isDir: false,
            size: f.size,
            lastModified: f.lastModified,
          });
        } else {
          entries.push({
            name: entry.name,
            isDir: true,
            size: 0,
            lastModified: 0,
          });
        }
      }
      return entries;
    },

    async deletePath(relPath) {
      const { parent, name } = splitPathParts(relPath);
      if (!name) return { deleted: true, existed: false };
      const dir = parent ? await getDir(parent, false) : rootHandle;
      if (!dir) return { deleted: true, existed: false };
      try {
        await dir.removeEntry(name, { recursive: true });
        return { deleted: true, existed: true };
      } catch (err) {
        const msg = String(err || "").toLowerCase();
        if (msg.includes("not found") || msg.includes("notfound")) {
          return { deleted: true, existed: false };
        }
        throw err instanceof Error ? err : new Error("Delete failed");
      }
    },
  };
}

// ---------- Driver 2: In-Memory / IDB-Backed Virtual Driver (Fallback & Tests) ----------

async function openVirtualVfsDb(): Promise<IDBDatabase> {
  return await new Promise((resolve, reject) => {
    const req = indexedDB.open(VIRTUAL_VFS_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(VIRTUAL_VFS_STORE)) {
        req.result.createObjectStore(VIRTUAL_VFS_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function createMemoryFolderDriver(
  initialFiles: Record<string, string | Uint8Array> = {},
  options?: {
    displayName?: string;
    persistToIdb?: boolean;
    availableBytes?: number;
    failPaths?: Set<string>;
  }
): FolderDriver & { dumpFiles: () => Record<string, Uint8Array> } {
  interface VirtualFileEntry {
    bytes?: Uint8Array;
    blob?: Blob;
    size: number;
    updatedAt: number;
  }
  const files = new Map<string, VirtualFileEntry>();
  const persistToIdb = Boolean(options?.persistToIdb && typeof indexedDB !== "undefined");
  let hydratedFromIdb = !persistToIdb;

  for (const [k, v] of Object.entries(initialFiles)) {
    const norm = k.replace(/^\/+/, "");
    const bytes = typeof v === "string" ? new TextEncoder().encode(v) : new Uint8Array(v);
    files.set(norm, {
      bytes,
      size: bytes.length,
      updatedAt: Date.now(),
    });
  }

  const ensureHydrated = async () => {
    if (hydratedFromIdb) return;
    hydratedFromIdb = true;
    try {
      const db = await openVirtualVfsDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(VIRTUAL_VFS_STORE, "readonly");
        const store = tx.objectStore(VIRTUAL_VFS_STORE);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) {
            const val = cur.value as {
              bytes?: ArrayBuffer;
              blob?: Blob;
              size?: number;
              updatedAt: number;
            };
            if (val?.blob && val.blob.size >= 0) {
              files.set(String(cur.key), {
                blob: val.blob,
                size: val.size ?? val.blob.size,
                updatedAt: val.updatedAt || Date.now(),
              });
            } else if (val?.bytes) {
              const u8 = new Uint8Array(val.bytes);
              files.set(String(cur.key), {
                bytes: u8,
                size: u8.length,
                updatedAt: val.updatedAt || Date.now(),
              });
            }
            cur.continue();
          } else {
            db.close();
            resolve();
          }
        };
        req.onerror = () => {
          db.close();
          resolve();
        };
      });
    } catch {
      // Ignore IDB fallback errors
    }
  };

  const persistEntry = async (path: string, entry: VirtualFileEntry | null) => {
    if (!persistToIdb) return;
    try {
      const db = await openVirtualVfsDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(VIRTUAL_VFS_STORE, "readwrite");
        const store = tx.objectStore(VIRTUAL_VFS_STORE);
        if (entry === null) {
          store.delete(path);
        } else if (entry.blob) {
          store.put(
            { blob: entry.blob, size: entry.size, updatedAt: entry.updatedAt },
            path
          );
        } else if (entry.bytes) {
          store.put(
            {
              bytes: new Uint8Array(entry.bytes).buffer,
              size: entry.size,
              updatedAt: entry.updatedAt,
            },
            path
          );
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      });
    } catch {
      // Ignore
    }
  };

  const shouldWriteBackup = (normPath: string, size: number) =>
    size <= 2 * 1024 * 1024 || /\.(json|jsonl)$/i.test(normPath);

  return {
    backend: "opfs",
    displayName: options?.displayName || "KitabSuno App Storage",

    dumpFiles() {
      const out: Record<string, Uint8Array> = {};
      for (const [k, v] of files.entries()) {
        if (v.bytes) out[k] = v.bytes;
      }
      return out;
    },

    async checkStatus() {
      await ensureHydrated();
      const hasLibraryJson = files.has("library.json");
      const hasBooksDir = Array.from(files.keys()).some((k) => k.startsWith("books/"));
      return {
        valid: true,
        reason: "ok",
        displayName: this.displayName,
        hasLibraryJson,
        hasBooksDir,
        availableBytes: options?.availableBytes ?? 2 * 1024 * 1024 * 1024,
      };
    },

    async getStorageInfo() {
      await ensureHydrated();
      let usedBytes = 0;
      for (const v of files.values()) usedBytes += v.size;
      return {
        availableBytes: options?.availableBytes ?? 2 * 1024 * 1024 * 1024,
        usedBytes,
      };
    },

    async readText(relPath) {
      await ensureHydrated();
      const norm = relPath.replace(/^\/+/, "");
      let entry = files.get(norm);
      let recoveredFromBackup = false;
      if (!entry) {
        entry = files.get(`${norm}.bak`);
        if (entry) recoveredFromBackup = true;
      }
      if (!entry) return { exists: false, content: "" };
      const content = entry.bytes
        ? new TextDecoder().decode(entry.bytes)
        : entry.blob
          ? await entry.blob.text()
          : "";
      return {
        exists: true,
        content,
        recoveredFromBackup,
      };
    },

    async writeTextAtomic(relPath, content) {
      return await this.writeBinaryAtomic(
        relPath,
        new TextEncoder().encode(content),
        "application/json"
      );
    },

    async readBinary(relPath) {
      await ensureHydrated();
      const entry = files.get(relPath.replace(/^\/+/, ""));
      if (!entry) return null;
      if (entry.bytes) return new Uint8Array(entry.bytes);
      if (entry.blob) return new Uint8Array(await entry.blob.arrayBuffer());
      return null;
    },

    async writeBinaryAtomic(relPath, bytes) {
      await ensureHydrated();
      const norm = relPath.replace(/^\/+/, "");
      if (options?.failPaths?.has(norm)) {
        throw new Error(`Simulated write failure on ${norm}`);
      }
      const prev = files.get(norm);
      if (prev && shouldWriteBackup(norm, prev.size)) {
        files.set(`${norm}.bak`, prev);
        await persistEntry(`${norm}.bak`, prev);
      }
      const now = Date.now();
      const copy = new Uint8Array(bytes);
      const nextEntry: VirtualFileEntry = {
        bytes: copy,
        size: copy.length,
        updatedAt: now,
      };
      files.set(norm, nextEntry);
      await persistEntry(norm, nextEntry);
      return { ok: true, bytes: copy.length };
    },

    async writeBinaryFromFileChunked(relPath, file, _mimeType, onProgress) {
      await ensureHydrated();
      const norm = relPath.replace(/^\/+/, "");
      if (options?.failPaths?.has(norm)) {
        throw new Error(`Simulated write failure on ${norm}`);
      }
      if (persistToIdb && file.size > 1024 * 1024) {
        const now = Date.now();
        const storedBlob = new Blob([file], {
          type: file.type || "application/octet-stream",
        });
        const nextEntry: VirtualFileEntry = {
          blob: storedBlob,
          size: storedBlob.size,
          updatedAt: now,
        };
        files.set(norm, nextEntry);
        await persistEntry(norm, nextEntry);
        onProgress?.(storedBlob.size, storedBlob.size);
        return { ok: true, bytes: storedBlob.size };
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      onProgress?.(buf.length, buf.length);
      return await this.writeBinaryAtomic(relPath, buf);
    },

    async readBinarySlice(relPath, offset, length) {
      await ensureHydrated();
      const entry = files.get(relPath.replace(/^\/+/, ""));
      if (!entry) throw new Error(`File not found: ${relPath}`);
      const start = Math.max(0, offset);
      const end = Math.min(entry.size, start + length);
      if (entry.bytes) {
        return entry.bytes.slice(start, end);
      }
      if (entry.blob) {
        return new Uint8Array(await entry.blob.slice(start, end).arrayBuffer());
      }
      return new Uint8Array(0);
    },

    async getFileInfo(relPath) {
      await ensureHydrated();
      const entry = files.get(relPath.replace(/^\/+/, ""));
      if (!entry) return { exists: false, size: 0 };
      return {
        exists: true,
        size: entry.size,
        lastModified: entry.updatedAt,
      };
    },

    async listDir(relPath) {
      await ensureHydrated();
      const prefix = relPath.replace(/^\/+|\/+$/g, "");
      const withSlash = prefix ? `${prefix}/` : "";
      const seen = new Map<string, FolderEntryInfo>();
      for (const [k, v] of files.entries()) {
        if (!k.startsWith(withSlash)) continue;
        const rest = k.slice(withSlash.length);
        if (!rest) continue;
        const slashIdx = rest.indexOf("/");
        if (slashIdx === -1) {
          if (rest.includes(".tmp.") || rest.endsWith(".bak")) continue;
          seen.set(rest, {
            name: rest,
            isDir: false,
            size: v.size,
            lastModified: v.updatedAt,
          });
        } else {
          const dirName = rest.slice(0, slashIdx);
          if (!seen.has(dirName)) {
            seen.set(dirName, {
              name: dirName,
              isDir: true,
              size: 0,
              lastModified: v.updatedAt,
            });
          }
        }
      }
      return Array.from(seen.values());
    },

    async deletePath(relPath) {
      await ensureHydrated();
      const norm = relPath.replace(/^\/+|\/+$/g, "");
      if (options?.failPaths?.has(norm)) {
        throw new Error(`Simulated delete failure on ${norm}`);
      }
      let existed = false;
      const prefix = `${norm}/`;
      for (const k of Array.from(files.keys())) {
        if (k === norm || k === `${norm}.bak` || k.startsWith(prefix)) {
          files.delete(k);
          await persistEntry(k, null);
          existed = true;
        }
      }
      return { deleted: true, existed };
    },
  };
}

// ---------- Active Driver Singleton & Selection ----------

let cachedDriver: FolderDriver | null = null;
let sharedVirtualFallbackDriver: FolderDriver | null = null;

export function setActiveFolderDriverForTest(
  driver: FolderDriver | null,
  config?: LibraryFolderConfig | null
): void {
  cachedDriver = driver;
  if (config !== undefined) {
    saveFolderConfig(config);
  }
}

export function hasPersistentStorageDriver(): boolean {
  return Boolean(cachedDriver || loadFolderConfig());
}

export async function getActiveFolderDriver(): Promise<FolderDriver | null> {
  if (cachedDriver) return cachedDriver;
  const cfg = loadFolderConfig();
  if (!cfg) return null;

  if (cfg.backend === "android-media" && isNativeAndroidPlatform()) {
    cachedDriver = createAndroidMediaDriver(cfg);
    return cachedDriver;
  }

  if (cfg.backend === "opfs") {
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.storage &&
        typeof navigator.storage.getDirectory === "function"
      ) {
        const root = await navigator.storage.getDirectory();
        const kitDir = await root.getDirectoryHandle("KitabSuno", { create: true });
        cachedDriver = createOpfsDriver(
          kitDir,
          cfg.displayName || "KitabSuno App Storage"
        );
        return cachedDriver;
      }
    } catch {
      // Fall through to persistent virtual IDB fallback
    }
    if (!sharedVirtualFallbackDriver) {
      sharedVirtualFallbackDriver = createMemoryFolderDriver(
        {},
        { displayName: cfg.displayName || "KitabSuno App Storage", persistToIdb: true }
      );
    }
    cachedDriver = sharedVirtualFallbackDriver;
    return cachedDriver;
  }

  return null;
}

/**
 * Invisible automatic persistent storage initialization:
 * Always uses Android/media/com.kitabsuno.app/KitabSuno on Android, or OPFS on Web.
 * Never prompts the user to select any folder.
 */
export async function ensurePersistentLibraryInitialized(): Promise<{
  config: LibraryFolderConfig;
  hasExistingLibrary: boolean;
  availableBytes?: number;
  persistentPath?: string;
  cachePath?: string;
}> {
  const existing = loadFolderConfig();
  if (isNativeAndroidPlatform()) {
    const res = await LibraryFolderNative.openPersistentRoot();
    const cfg: LibraryFolderConfig = {
      backend: "android-media",
      path: res.persistentPath,
      cachePath: res.cachePath,
      displayName: res.displayName,
      configuredAt: existing?.configuredAt || Date.now(),
    };
    saveFolderConfig(cfg);
    cachedDriver = createAndroidMediaDriver(cfg);
    return {
      config: cfg,
      hasExistingLibrary: Boolean(res.hasLibraryJson || res.hasBooksDir),
      availableBytes: res.availableBytes,
      persistentPath: res.persistentPath,
      cachePath: res.cachePath,
    };
  }

  if (cachedDriver && existing) {
    const status = await cachedDriver.checkStatus();
    return {
      config: existing,
      hasExistingLibrary: Boolean(status.hasLibraryJson || status.hasBooksDir),
      availableBytes: status.availableBytes,
    };
  }

  const cfg: LibraryFolderConfig = {
    backend: "opfs",
    displayName: "KitabSuno App Storage",
    configuredAt: existing?.configuredAt || Date.now(),
  };
  saveFolderConfig(cfg);
  cachedDriver = null;
  const driver = await getActiveFolderDriver();
  const status = await driver?.checkStatus();
  return {
    config: cfg,
    hasExistingLibrary: Boolean(status?.hasLibraryJson || status?.hasBooksDir),
    availableBytes: status?.availableBytes,
  };
}

// ---------- Fast Content Hashing (Works for 10 KB to 1 GB+ Files) ----------

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function fnv1aFallbackHex(bytes: Uint8Array, totalSize: number): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0)
    .toString(16)
    .padStart(8, "0")}_${totalSize}`;
}

export async function computeContentHash(
  source: Blob | Uint8Array | string
): Promise<string> {
  let sampleBytes: Uint8Array;
  let totalSize: number;

  if (typeof source === "string") {
    sampleBytes = new TextEncoder().encode(source);
    totalSize = sampleBytes.length;
  } else if (source instanceof Uint8Array) {
    totalSize = source.length;
    sampleBytes = source;
  } else {
    totalSize = source.size;
    const FULL_LIMIT = 4 * 1024 * 1024;
    if (totalSize <= FULL_LIMIT) {
      sampleBytes = new Uint8Array(await source.arrayBuffer());
    } else {
      // Sampled fast fingerprint: head (1MB) + tail (1MB) + size header
      const CHUNK = 1024 * 1024;
      const tailStart = Math.max(0, totalSize - CHUNK);
      const [headBuf, tailBuf] = await Promise.all([
        source.slice(0, CHUNK).arrayBuffer(),
        source.slice(tailStart, totalSize).arrayBuffer(),
      ]);
      const sizeBytes = new TextEncoder().encode(`size:${totalSize}:`);
      sampleBytes = new Uint8Array(
        sizeBytes.length + headBuf.byteLength + tailBuf.byteLength
      );
      let off = 0;
      sampleBytes.set(sizeBytes, off);
      off += sizeBytes.length;
      sampleBytes.set(new Uint8Array(headBuf), off);
      off += headBuf.byteLength;
      sampleBytes.set(new Uint8Array(tailBuf), off);
    }
  }

  try {
    if (typeof crypto !== "undefined" && crypto.subtle?.digest) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(sampleBytes).buffer
      );
      return `${toHex(digest)}_${totalSize}`;
    }
  } catch {
    // Fallback when subtle crypto is unavailable in non-secure contexts
  }
  return fnv1aFallbackHex(sampleBytes, totalSize);
}

// ---------- Manifest & Invisible Persistence Schema Helpers ----------

export function inferOriginalExtension(
  book: Pick<Book, "sourceType" | "originalExt" | "originalFileName">
): string {
  if (book.originalExt) return book.originalExt.replace(/^\./, "").toLowerCase();
  if (book.originalFileName && book.originalFileName.includes(".")) {
    return book.originalFileName.split(".").pop()!.toLowerCase();
  }
  switch (book.sourceType) {
    case "pdf":
      return "pdf";
    case "docx":
      return "docx";
    case "epub":
      return "epub";
    case "image":
      return "jpg";
    default:
      return "txt";
  }
}

export function getBookOriginalRelPath(bookId: string, ext = "pdf"): string {
  return `books/${bookId}/book.${ext.replace(/^\./, "").toLowerCase()}`;
}

export interface FolderBookMetaJson {
  schemaVersion: number;
  id: string;
  title: string;
  author?: string;
  sourceType: BookSourceType;
  primaryLanguage: LanguageCode;
  pageCount: number;
  coverRef?: string;
  addedAt: number;
  updatedAt: number;
  hasOriginal: boolean;
  originalFileName?: string;
  originalExt?: string;
  fileSizeBytes?: number;
  contentHash?: string;
  sourceUri?: string;
  sourceUriPersisted?: boolean;
  sourceUriAccess?: Book["sourceUriAccess"];
  fingerprint?: string;
  lastModified?: number;
  chapters?: Array<{ title: string; pageNumber: number }>;
  isSample?: boolean;
  isFinished?: boolean;
}

export interface FolderPageOcrJson {
  pageNumber: number;
  text: string;
  sentences: string[];
  boxes?: BookPage["ocrWordBoxes"];
  confidence?: number;
  engine?: string;
  version?: number;
  userEdited?: boolean;
  ocrStatus?: BookPage["ocrStatus"];
  isScanned?: boolean;
  ocrNotes?: string;
  diagnostics?: BookPage["ocrDiagnostics"];
  chapterTitle?: string;
  updatedAt: number;
}

export interface FolderProgressJson {
  pageIndex: number;
  sentenceIndex: number;
  wordIndexInSentence: number;
  progressPct: number;
  speed?: number;
  voice?: { ur?: string; ar?: string; en?: string };
  finished?: boolean;
  updatedAt: number;
}

export interface FolderAnnotationsJson {
  bookmarks: number[];
  bookmarkItems: PageBookmark[];
  notes: BookNote[];
  highlights: BookHighlight[];
  customPronunciationWords: LearnedWordRule[];
  updatedAt: number;
}

export interface FolderStateJson {
  schemaVersion: number;
  progress: ReadingProgress;
  speed?: number;
  voice?: { ur?: string; ar?: string; en?: string };
  finished?: boolean;
  bookmarks: number[];
  bookmarkItems: PageBookmark[];
  notes: BookNote[];
  highlights: BookHighlight[];
  customPronunciationWords: LearnedWordRule[];
  updatedAt: number;
}

export interface LibraryManifestJson {
  schemaVersion: number;
  appVersion: string;
  updatedAt: number;
  books: Array<{
    id: string;
    title: string;
    author?: string;
    sourceType: BookSourceType;
    primaryLanguage: LanguageCode;
    pageCount: number;
    addedAt: number;
    updatedAt: number;
    contentHash?: string;
    fileSizeBytes?: number;
    originalFileName?: string;
    originalExt?: string;
    sourceUri?: string;
    sourceUriPersisted?: boolean;
    sourceUriAccess?: Book["sourceUriAccess"];
    fingerprint?: string;
    lastModified?: number;
    isFinished?: boolean;
    isSample?: boolean;
  }>;
  settings?: Partial<ReaderSettings>;
  adaptiveLearning?: ReturnType<typeof loadAdaptiveProfile>;
  pendingDeletes?: PendingDeleteBatch[];
}

// ---------- Write-Through Persistence (Compact ocr.jsonl + Consolidated state.json) ----------

export async function syncLibraryManifestToFolder(
  books: Book[],
  settings?: ReaderSettings,
  pendingDeletes?: PendingDeleteBatch[]
): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (!driver) return;

  const activePending = pendingDeletes ?? loadPendingDeletesLocal();
  const pendingIds = new Set(activePending.flatMap((b) => b.bookIds));

  const manifest: LibraryManifestJson = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    appVersion: LIBRARY_APP_VERSION,
    updatedAt: Date.now(),
    books: books
      .filter((b) => !pendingIds.has(b.id) && !b.isSample && b.id !== "sample-english-reading")
      .map((b) => ({
        id: b.id,
        title: b.title,
        author: b.author,
        sourceType: b.sourceType,
        primaryLanguage: b.primaryLanguage,
        pageCount: b.pages.length,
        addedAt: b.createdAt,
        updatedAt: b.updatedAt,
        contentHash: b.contentHash,
        fileSizeBytes: b.fileSizeBytes,
        originalFileName: b.originalFileName,
        originalExt: inferOriginalExtension(b),
        sourceUri: b.sourceUri,
        sourceUriPersisted: b.sourceUriPersisted,
        sourceUriAccess: b.sourceUriAccess,
        fingerprint: b.fingerprint,
        lastModified: b.lastModified,
        isFinished: Boolean(b.isFinished),
        isSample: Boolean(b.isSample),
      })),
    settings,
    adaptiveLearning: loadAdaptiveProfile(),
    pendingDeletes: activePending,
  };

  await driver.writeTextAtomic("library.json", JSON.stringify(manifest, null, 2));
}

export async function syncBookMetaToFolder(book: Book): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (!driver) return;
  const ext = inferOriginalExtension(book);
  const coverRef = book.coverDataUrl ? `covers/${book.id}.jpg` : undefined;

  const meta: FolderBookMetaJson = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    id: book.id,
    title: book.title,
    author: book.author,
    sourceType: book.sourceType,
    primaryLanguage: book.primaryLanguage,
    pageCount: book.pages.length,
    coverRef,
    addedAt: book.createdAt,
    updatedAt: book.updatedAt,
    hasOriginal: Boolean(book.sourceUri || book.hasFolderOriginal || book.hasStoredPdfBlob),
    originalFileName: book.originalFileName || `${book.title}.${ext}`,
    originalExt: ext,
    fileSizeBytes: book.fileSizeBytes,
    contentHash: book.contentHash,
    sourceUri: book.sourceUri,
    sourceUriPersisted: book.sourceUriPersisted,
    sourceUriAccess: book.sourceUriAccess,
    fingerprint: book.fingerprint,
    lastModified: book.lastModified,
    chapters: book.chapters,
    isSample: book.isSample,
    isFinished: book.isFinished,
  };
  await driver.writeTextAtomic(
    `books/${book.id}/meta.json`,
    JSON.stringify(meta, null, 2)
  );
}

// ---------- Two-Tier Cover & Thumbnail Cache Helpers ----------

const webMemoryCoverCache = new Map<string, string>();

export async function writeCoverToCache(
  bookId: string,
  coverDataUrl?: string
): Promise<void> {
  if (!coverDataUrl) return;
  webMemoryCoverCache.set(bookId, coverDataUrl);
  const parsed = dataUrlToBytes(coverDataUrl);
  if (!parsed) return;
  if (isNativeAndroidPlatform()) {
    try {
      await LibraryFolderNative.cacheWriteFile({
        key: `covers/${bookId}.jpg`,
        base64: bytesToBase64(parsed.bytes),
      });
      return;
    } catch {
      // Non-fatal cache write error
    }
  }
  const driver = await getActiveFolderDriver();
  if (driver && driver.backend !== "android-media") {
    await driver
      .writeBinaryAtomic(`covers/${bookId}.jpg`, parsed.bytes, parsed.mime)
      .catch(() => {});
  }
}

export async function readCoverFromCache(
  bookId: string
): Promise<string | undefined> {
  const mem = webMemoryCoverCache.get(bookId);
  if (mem) return mem;
  if (isNativeAndroidPlatform()) {
    try {
      const res = await LibraryFolderNative.cacheReadFile({
        key: `covers/${bookId}.jpg`,
      });
      if (res.exists && res.base64) {
        const url = `data:image/jpeg;base64,${res.base64}`;
        webMemoryCoverCache.set(bookId, url);
        return url;
      }
    } catch {
      // Fallback to persistent root covers/
    }
  }
  const driver = await getActiveFolderDriver();
  if (driver) {
    const legacy = await driver.readBinary(`covers/${bookId}.jpg`).catch(() => null);
    if (legacy && legacy.length > 0) {
      const url = bytesToDataUrl(legacy, "image/jpeg");
      webMemoryCoverCache.set(bookId, url);
      return url;
    }
  }
  return undefined;
}

export async function syncBookCoverToFolder(book: Book): Promise<void> {
  await writeCoverToCache(book.id, book.coverDataUrl);
}

function buildOcrPageJsonPayload(
  page: BookPage,
  primaryLanguage: LanguageCode
): FolderPageOcrJson {
  const parsed = page.text?.trim()
    ? parseDocumentText(page.text, primaryLanguage)
    : { sentences: [] };
  return {
    pageNumber: page.pageNumber,
    text: page.text || "",
    sentences: parsed.sentences.map((s) => s.text),
    boxes: page.ocrWordBoxes,
    confidence: page.ocrConfidence,
    engine: page.ocrEngine || (page.isScanned ? "tesseract-wasm-v7" : "native-extractor"),
    version: page.ocrVersion ?? 1,
    userEdited: Boolean(page.userEdited),
    ocrStatus: page.ocrStatus || "done",
    isScanned: Boolean(page.isScanned),
    ocrNotes: page.ocrNotes,
    diagnostics: page.ocrDiagnostics,
    chapterTitle: page.chapterTitle,
    updatedAt: Date.now(),
  };
}

function ocrRecordToBookPage(pj: FolderPageOcrJson): BookPage {
  return {
    pageNumber: pj.pageNumber,
    text: pj.text || "",
    chapterTitle: pj.chapterTitle,
    isScanned: Boolean(pj.isScanned),
    ocrStatus: pj.ocrStatus || "done",
    ocrNotes: pj.ocrNotes,
    ocrConfidence: pj.confidence,
    ocrEngine: pj.engine,
    ocrVersion: pj.version,
    ocrDiagnostics: pj.diagnostics,
    userEdited: pj.userEdited,
    ocrWordBoxes: pj.boxes,
  };
}

export async function writeAllOcrPagesJsonl(
  bookId: string,
  pages: BookPage[],
  primaryLanguage: LanguageCode = "mixed"
): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (!driver) return;
  const lines = pages.map((pg) =>
    JSON.stringify(buildOcrPageJsonPayload(pg, primaryLanguage))
  );
  await driver.writeTextAtomic(
    `books/${bookId}/ocr.jsonl`,
    lines.length > 0 ? `${lines.join("\n")}\n` : ""
  );
}

export async function readOcrPagesJsonl(
  bookId: string
): Promise<{ pages: BookPage[]; lineCount: number; skippedLines: number }> {
  const driver = await getActiveFolderDriver();
  if (!driver) return { pages: [], lineCount: 0, skippedLines: 0 };
  const read = await driver.readText(`books/${bookId}/ocr.jsonl`);
  if (!read.exists || !read.content.trim()) {
    return { pages: [], lineCount: 0, skippedLines: 0 };
  }
  const pageMap = new Map<number, BookPage>();
  const rawLines = read.content.split(/\r?\n/);
  let lineCount = 0;
  let skippedLines = 0;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    lineCount++;
    try {
      const pj = JSON.parse(trimmed) as FolderPageOcrJson;
      if (pj && typeof pj.pageNumber === "number") {
        pageMap.set(pj.pageNumber, ocrRecordToBookPage(pj));
      } else {
        skippedLines++;
      }
    } catch {
      skippedLines++;
    }
  }
  const pages = Array.from(pageMap.values()).sort(
    (a, b) => a.pageNumber - b.pageNumber
  );
  return { pages, lineCount, skippedLines };
}

export async function syncBookPageOcrToFolder(
  bookId: string,
  page: BookPage,
  primaryLanguage: LanguageCode = "mixed"
): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (!driver) return;
  const line = `${JSON.stringify(buildOcrPageJsonPayload(page, primaryLanguage))}\n`;
  const relPath = `books/${bookId}/ocr.jsonl`;
  if (typeof driver.appendTextLines === "function") {
    await driver.appendTextLines(relPath, line);
    return;
  }
  const existing = await driver.readText(relPath);
  const nextContent = existing.exists
    ? existing.content.endsWith("\n") || existing.content === ""
      ? `${existing.content}${line}`
      : `${existing.content}\n${line}`
    : line;
  await driver.writeTextAtomic(relPath, nextContent);
}

export async function syncBookStateToFolder(
  book: Pick<
    Book,
    "id" | "lastRead" | "isFinished" | "bookmarks" | "bookmarkItems" | "notes" | "highlights"
  >,
  settings?: ReaderSettings
): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (!driver) return;
  const profile = loadAdaptiveProfile();
  const payload: FolderStateJson = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    progress: book.lastRead || {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: Date.now(),
    },
    speed: settings?.playbackRate,
    voice: settings?.preferredVoices,
    finished: Boolean(book.isFinished),
    bookmarks: book.bookmarks || [],
    bookmarkItems: book.bookmarkItems || [],
    notes: book.notes || [],
    highlights: book.highlights || [],
    customPronunciationWords: profile.wordRules || [],
    updatedAt: Date.now(),
  };
  await driver.writeTextAtomic(
    `books/${book.id}/state.json`,
    JSON.stringify(payload, null, 2)
  );
}

export async function syncBookProgressToFolder(
  bookId: string,
  progress: ReadingProgress,
  settings?: ReaderSettings,
  finished?: boolean,
  bookSnapshot?: Book
): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (!driver) return;
  if (bookSnapshot) {
    await syncBookStateToFolder(
      {
        ...bookSnapshot,
        lastRead: progress,
        isFinished: finished ?? bookSnapshot.isFinished,
      },
      settings
    );
    return;
  }
  const existingRead = await driver.readText(`books/${bookId}/state.json`);
  let existingState: Partial<FolderStateJson> = {};
  if (existingRead.exists && existingRead.content.trim()) {
    try {
      existingState = JSON.parse(existingRead.content) as Partial<FolderStateJson>;
    } catch {
      existingState = {};
    }
  }
  const profile = loadAdaptiveProfile();
  const payload: FolderStateJson = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    progress,
    speed: settings?.playbackRate ?? existingState.speed,
    voice: settings?.preferredVoices ?? existingState.voice,
    finished: finished ?? existingState.finished ?? false,
    bookmarks: existingState.bookmarks || [],
    bookmarkItems: existingState.bookmarkItems || [],
    notes: existingState.notes || [],
    highlights: existingState.highlights || [],
    customPronunciationWords:
      existingState.customPronunciationWords || profile.wordRules || [],
    updatedAt: progress.updatedAt || Date.now(),
  };
  await driver.writeTextAtomic(
    `books/${bookId}/state.json`,
    JSON.stringify(payload, null, 2)
  );
}

export async function syncBookAnnotationsToFolder(book: Book): Promise<void> {
  await syncBookStateToFolder(book);
}

export async function writeOriginalBookFileToFolder(
  bookId: string,
  ext: string,
  source: { file?: Blob; mimeType?: string },
  onProgress?: (written: number, total: number) => void
): Promise<{ ok: boolean; bytes: number }> {
  const driver = await getActiveFolderDriver();
  if (!driver || !source.file) return { ok: false, bytes: 0 };

  const relPath = getBookOriginalRelPath(bookId, ext);
  return await driver.writeBinaryFromFileChunked(
    relPath,
    source.file,
    source.mimeType || source.file.type,
    onProgress
  );
}

/**
 * Persists book metadata, cover, state, and OCR pages.
 * Never copies picked user files; only stores an optional cache copy if explicitly requested
 * (for temporary Share/Open-With intents when the OFF-by-default setting is enabled).
 */
export async function syncFullBookToFolder(
  book: Book,
  options?: {
    sourceFile?: Blob;
    copyOriginal?: boolean;
    onFileProgress?: (written: number, total: number) => void;
    onPageProgress?: (done: number, total: number) => void;
  }
): Promise<boolean> {
  const driver = await getActiveFolderDriver();
  if (!driver) return false;

  const ext = inferOriginalExtension(book);
  let hasFolderOriginal = Boolean(book.hasFolderOriginal);

  if (options?.copyOriginal && options?.sourceFile) {
    const res = await writeOriginalBookFileToFolder(
      book.id,
      ext,
      {
        file: options.sourceFile,
        mimeType: options.sourceFile.type,
      },
      options.onFileProgress
    );
    hasFolderOriginal = res.ok;
  }

  const enrichedBook: Book = {
    ...book,
    hasFolderOriginal,
    originalExt: ext,
  };

  await syncBookMetaToFolder(enrichedBook);
  await syncBookCoverToFolder(enrichedBook);
  await syncBookStateToFolder(enrichedBook);
  await writeAllOcrPagesJsonl(
    enrichedBook.id,
    enrichedBook.pages,
    enrichedBook.primaryLanguage
  );
  options?.onPageProgress?.(enrichedBook.pages.length, enrichedBook.pages.length);

  return hasFolderOriginal;
}

export async function readOriginalBookSliceFromFolder(
  bookId: string,
  ext: string | undefined,
  offset: number,
  length: number
): Promise<Uint8Array> {
  const driver = await getActiveFolderDriver();
  if (!driver) throw new Error("App storage is not initialized.");
  return await driver.readBinarySlice(
    getBookOriginalRelPath(bookId, ext || "pdf"),
    offset,
    length
  );
}

export async function getOriginalBookInfoFromFolder(
  bookId: string,
  ext?: string
): Promise<{ exists: boolean; size: number; path: string }> {
  const driver = await getActiveFolderDriver();
  if (!driver) return { exists: false, size: 0, path: "" };
  const relPath = getBookOriginalRelPath(bookId, ext || "pdf");
  const info = await driver.getFileInfo(relPath);
  return { exists: info.exists, size: info.size, path: relPath };
}

export async function readOriginalBookBlobFromFolder(
  bookId: string,
  ext?: string,
  mimeType = "application/pdf"
): Promise<Blob | null> {
  const driver = await getActiveFolderDriver();
  if (!driver) return null;
  const relPath = getBookOriginalRelPath(bookId, ext || "pdf");
  const info = await driver.getFileInfo(relPath);
  if (!info.exists || info.size === 0 || info.size > 200 * 1024 * 1024) {
    return null;
  }
  const bytes = await driver.readBinary(relPath);
  if (!bytes) return null;
  return new Blob([new Uint8Array(bytes)], { type: mimeType });
}

// ---------- Restore & Index Rebuild ----------

export interface FolderRestoreSummary {
  books: Book[];
  restoredBooks: number;
  restoredOcrPages: number;
  skippedItems: string[];
  rebuiltFromScan: boolean;
  restoredSettings?: Partial<ReaderSettings>;
  pendingDeletesFromManifest: PendingDeleteBatch[];
}

export async function restoreLibraryFromFolder(
  onProgress?: (prog: { current: number; total: number; detail: string }) => void
): Promise<FolderRestoreSummary> {
  const driver = await getActiveFolderDriver();
  if (!driver) {
    throw new Error("App storage is not initialized.");
  }

  const skippedItems: string[] = [];
  let rebuiltFromScan = false;
  let manifest: LibraryManifestJson | null = null;

  const manifestRead = await driver.readText("library.json");
  if (manifestRead.exists && manifestRead.content.trim()) {
    try {
      manifest = JSON.parse(manifestRead.content) as LibraryManifestJson;
      if (!manifest || !Array.isArray(manifest.books)) {
        manifest = null;
        rebuiltFromScan = true;
      }
    } catch {
      manifest = null;
      rebuiltFromScan = true;
    }
  } else {
    rebuiltFromScan = true;
  }

  if (manifest?.adaptiveLearning) {
    try {
      saveAdaptiveProfile(manifest.adaptiveLearning);
    } catch {
      // Ignore
    }
  }

  const bookDirs = await driver.listDir("books");
  const candidateBookIds = new Set<string>();

  if (manifest && !rebuiltFromScan) {
    for (const entry of manifest.books) {
      if (entry?.id) candidateBookIds.add(entry.id);
    }
  }
  for (const dirEntry of bookDirs) {
    if (dirEntry.isDir) {
      candidateBookIds.add(dirEntry.name);
    }
  }

  const pendingDeletesFromManifest = Array.isArray(manifest?.pendingDeletes)
    ? manifest!.pendingDeletes
    : [];
  const pendingIdSet = new Set(
    pendingDeletesFromManifest.flatMap((b) => b.bookIds)
  );

  const ids = Array.from(candidateBookIds).filter((id) => !pendingIdSet.has(id));
  const restoredBooksList: Book[] = [];
  let restoredOcrPages = 0;

  for (let i = 0; i < ids.length; i++) {
    const bookId = ids[i];
    if (bookId === "sample-english-reading" || bookId.startsWith("sample-")) {
      continue;
    }
    onProgress?.({
      current: i + 1,
      total: Math.max(1, ids.length),
      detail: bookId,
    });

    try {
      const metaRes = await driver.readText(`books/${bookId}/meta.json`);
      let meta: Partial<FolderBookMetaJson> | null = null;
      if (metaRes.exists && metaRes.content.trim()) {
        try {
          meta = JSON.parse(metaRes.content) as FolderBookMetaJson;
        } catch {
          skippedItems.push(`books/${bookId}/meta.json (corrupt JSON)`);
        }
      }

      const manifestFallback = manifest?.books.find((m) => m.id === bookId);
      if (meta?.isSample || manifestFallback?.isSample) {
        continue;
      }
      const title = meta?.title || manifestFallback?.title || "";
      const sourceType: BookSourceType =
        meta?.sourceType || manifestFallback?.sourceType || "pdf";

      if (!title && !meta) {
        skippedItems.push(`books/${bookId} (missing meta.json)`);
        continue;
      }

      const ext =
        meta?.originalExt ||
        manifestFallback?.originalExt ||
        inferOriginalExtension({ sourceType });
      const origInfo = await driver.getFileInfo(getBookOriginalRelPath(bookId, ext));
      const sourceUri = meta?.sourceUri || manifestFallback?.sourceUri;

      let sourceUriAccess =
        meta?.sourceUriAccess ||
        manifestFallback?.sourceUriAccess ||
        (sourceUri ? "temporary" : undefined);
      let sourceUriPersisted = Boolean(
        meta?.sourceUriPersisted ?? manifestFallback?.sourceUriPersisted
      );
      if (sourceUri && isNativeAndroidPlatform()) {
        const uriStatus = await checkExternalUriStatusNative(sourceUri);
        if (uriStatus.readable) {
          sourceUriPersisted = uriStatus.persisted;
          sourceUriAccess = uriStatus.persisted ? "persisted" : "temporary";
        } else {
          sourceUriAccess = "missing";
          sourceUriPersisted = false;
        }
      }

      const pageMap = new Map<number, BookPage>();
      const jsonlResult = await readOcrPagesJsonl(bookId);
      for (const p of jsonlResult.pages) {
        pageMap.set(p.pageNumber, p);
        if (p.ocrStatus === "done" && p.text) {
          restoredOcrPages++;
        }
      }
      if (jsonlResult.skippedLines > 0) {
        skippedItems.push(
          `books/${bookId}/ocr.jsonl (${jsonlResult.skippedLines} partial lines)`
        );
      }

      if (pageMap.size === 0) {
        const ocrEntries = await driver.listDir(`books/${bookId}/ocr`);
        const pageFiles = ocrEntries
          .filter((e) => !e.isDir && /^page-\d+\.json$/i.test(e.name))
          .sort((a, b) => a.name.localeCompare(b.name));

        for (const pf of pageFiles) {
          const pRead = await driver.readText(`books/${bookId}/ocr/${pf.name}`);
          if (!pRead.exists) continue;
          try {
            const pj = JSON.parse(pRead.content) as FolderPageOcrJson;
            if (!pj || typeof pj.pageNumber !== "number") {
              skippedItems.push(`books/${bookId}/ocr/${pf.name} (invalid page)`);
              continue;
            }
            const bp = ocrRecordToBookPage(pj);
            if (bp.ocrStatus === "done" && bp.text) {
              restoredOcrPages++;
            }
            pageMap.set(bp.pageNumber, bp);
          } catch {
            skippedItems.push(`books/${bookId}/ocr/${pf.name} (corrupt)`);
          }
        }
      }

      const pages = Array.from(pageMap.values()).sort(
        (a, b) => a.pageNumber - b.pageNumber
      );

      const targetPageCount = Math.max(
        pages.length,
        meta?.pageCount || manifestFallback?.pageCount || 0
      );
      if (
        targetPageCount > pages.length &&
        (origInfo.exists || (sourceUri && sourceUriAccess !== "missing"))
      ) {
        const existingNums = new Set(pages.map((p) => p.pageNumber));
        for (let pn = 1; pn <= targetPageCount; pn++) {
          if (!existingNums.has(pn)) {
            pages.push({
              pageNumber: pn,
              text: "",
              isScanned: true,
              ocrStatus: "pending",
            });
          }
        }
        pages.sort((a, b) => a.pageNumber - b.pageNumber);
      }

      if (pages.length === 0 && !origInfo.exists && !sourceUri) {
        skippedItems.push(`books/${bookId} (empty entry, no pages or file)`);
        continue;
      }
      if (pages.length === 0) {
        pages.push({
          pageNumber: 1,
          text: "",
          isScanned: sourceType === "pdf" || sourceType === "image",
          ocrStatus: "pending",
        });
      }

      let lastRead: ReadingProgress = {
        pageIndex: 0,
        sentenceIndex: 0,
        wordIndexInSentence: 0,
        progressPct: 0,
        updatedAt: meta?.updatedAt || Date.now(),
      };
      let isFinished = Boolean(meta?.isFinished || manifestFallback?.isFinished);
      let bookmarks: number[] = [];
      let bookmarkItems: PageBookmark[] = [];
      let notes: BookNote[] = [];
      let highlights: BookHighlight[] = [];

      const stateRead = await driver.readText(`books/${bookId}/state.json`);
      if (stateRead.exists && stateRead.content.trim()) {
        try {
          const sj = JSON.parse(stateRead.content) as Partial<FolderStateJson>;
          if (sj.progress) {
            lastRead = {
              pageIndex: sj.progress.pageIndex ?? 0,
              sentenceIndex: sj.progress.sentenceIndex ?? 0,
              wordIndexInSentence: sj.progress.wordIndexInSentence ?? 0,
              progressPct: sj.progress.progressPct ?? 0,
              updatedAt: sj.progress.updatedAt || sj.updatedAt || Date.now(),
            };
          }
          if (sj.finished !== undefined) isFinished = Boolean(sj.finished);
          bookmarks = Array.isArray(sj.bookmarks) ? sj.bookmarks : [];
          bookmarkItems = Array.isArray(sj.bookmarkItems) ? sj.bookmarkItems : [];
          notes = Array.isArray(sj.notes) ? sj.notes : [];
          highlights = Array.isArray(sj.highlights) ? sj.highlights : [];
          if (
            Array.isArray(sj.customPronunciationWords) &&
            sj.customPronunciationWords.length > 0
          ) {
            const prof = loadAdaptiveProfile();
            const existingKeys = new Set(prof.wordRules.map((w) => w.cleanKey));
            for (const rule of sj.customPronunciationWords) {
              if (rule?.cleanKey && !existingKeys.has(rule.cleanKey)) {
                prof.wordRules.push(rule);
                existingKeys.add(rule.cleanKey);
              }
            }
            saveAdaptiveProfile(prof);
          }
        } catch {
          skippedItems.push(`books/${bookId}/state.json (corrupt)`);
        }
      } else {
        const progRead = await driver.readText(`books/${bookId}/progress.json`);
        if (progRead.exists && progRead.content.trim()) {
          try {
            const pj = JSON.parse(progRead.content) as FolderProgressJson;
            lastRead = {
              pageIndex: pj.pageIndex ?? 0,
              sentenceIndex: pj.sentenceIndex ?? 0,
              wordIndexInSentence: pj.wordIndexInSentence ?? 0,
              progressPct: pj.progressPct ?? 0,
              updatedAt: pj.updatedAt || Date.now(),
            };
            if (pj.finished !== undefined) isFinished = Boolean(pj.finished);
          } catch {
            skippedItems.push(`books/${bookId}/progress.json (corrupt)`);
          }
        }

        const annRead = await driver.readText(`books/${bookId}/annotations.json`);
        if (annRead.exists && annRead.content.trim()) {
          try {
            const aj = JSON.parse(annRead.content) as FolderAnnotationsJson;
            bookmarks = Array.isArray(aj.bookmarks) ? aj.bookmarks : [];
            bookmarkItems = Array.isArray(aj.bookmarkItems) ? aj.bookmarkItems : [];
            notes = Array.isArray(aj.notes) ? aj.notes : [];
            highlights = Array.isArray(aj.highlights) ? aj.highlights : [];
            if (
              Array.isArray(aj.customPronunciationWords) &&
              aj.customPronunciationWords.length > 0
            ) {
              const prof = loadAdaptiveProfile();
              const existingKeys = new Set(prof.wordRules.map((w) => w.cleanKey));
              for (const rule of aj.customPronunciationWords) {
                if (rule?.cleanKey && !existingKeys.has(rule.cleanKey)) {
                  prof.wordRules.push(rule);
                  existingKeys.add(rule.cleanKey);
                }
              }
              saveAdaptiveProfile(prof);
            }
          } catch {
            skippedItems.push(`books/${bookId}/annotations.json (corrupt)`);
          }
        }
      }

      const coverDataUrl = await readCoverFromCache(bookId);

      const rawText = pages
        .filter((p) => p.text)
        .slice(0, 5)
        .map((p) => p.text)
        .join("\n\n")
        .slice(0, 1200);

      restoredBooksList.push({
        id: bookId,
        title: title || bookId,
        author: meta?.author || manifestFallback?.author,
        sourceType,
        primaryLanguage:
          meta?.primaryLanguage || manifestFallback?.primaryLanguage || "mixed",
        createdAt: meta?.addedAt || manifestFallback?.addedAt || Date.now(),
        updatedAt: meta?.updatedAt || manifestFallback?.updatedAt || Date.now(),
        pages,
        rawText,
        lastRead,
        isFinished,
        bookmarks,
        bookmarkItems,
        notes,
        highlights,
        chapters: meta?.chapters,
        isSample: Boolean(meta?.isSample || manifestFallback?.isSample),
        hasFolderOriginal: origInfo.exists,
        hasStoredPdfBlob: false,
        coverDataUrl,
        previewStatus: coverDataUrl ? "ready" : undefined,
        contentHash: meta?.contentHash || manifestFallback?.contentHash,
        fingerprint: meta?.fingerprint || manifestFallback?.fingerprint,
        lastModified: meta?.lastModified || manifestFallback?.lastModified,
        sourceUri,
        sourceUriPersisted,
        sourceUriAccess,
        fileSizeBytes: origInfo.exists
          ? origInfo.size
          : meta?.fileSizeBytes || manifestFallback?.fileSizeBytes,
        originalFileName: meta?.originalFileName || manifestFallback?.originalFileName,
        originalExt: ext,
      });
    } catch {
      skippedItems.push(`books/${bookId} (unreadable entry)`);
    }
  }

  restoredBooksList.sort((a, b) => b.updatedAt - a.updatedAt);

  // Batch-register readable source URIs into native BookStreamServer on restore
  if (isNativeAndroidPlatform()) {
    const entries = restoredBooksList
      .filter((b) => b.sourceUri && b.sourceUriAccess !== "missing")
      .map((b) => ({ bookId: b.id, uri: b.sourceUri! }));
    if (entries.length > 0) {
      await registerBookUrisNative(entries).catch(() => {});
    }
  }

  if (rebuiltFromScan) {
    await syncLibraryManifestToFolder(
      restoredBooksList,
      manifest?.settings as ReaderSettings | undefined,
      pendingDeletesFromManifest
    ).catch(() => {});
  }

  return {
    books: restoredBooksList,
    restoredBooks: restoredBooksList.length,
    restoredOcrPages,
    skippedItems,
    rebuiltFromScan,
    restoredSettings: manifest?.settings,
    pendingDeletesFromManifest,
  };
}

// ---------- Transactional Book Delete (App Cache & Metadata ONLY) ----------

async function withRetries<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 80 * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export interface TransactionalDeleteDeps {
  stopActiveAudioAndNotification?: (bookId: string) => Promise<void> | void;
  cancelAndDisposeOcr?: (bookId: string) => Promise<void> | void;
  deleteFromIndexedDb: (bookId: string) => Promise<void>;
  verifyIndexedDbEmpty?: (bookId: string) => Promise<boolean>;
  remainingBooksProvider: () => Book[];
  settingsProvider?: () => ReaderSettings | undefined;
  pendingDeletesProvider?: () => PendingDeleteBatch[];
}

/**
 * Always removes ONLY the app's cache, metadata, OCR cache, and IndexedDB records for a book.
 * Never deletes or modifies the user's original device file.
 */
export async function executeTransactionalBookDelete(
  bookSnapshot: Book,
  _mode: DeleteBookMode,
  deps: TransactionalDeleteDeps
): Promise<DeleteFailureDetail | null> {
  const failedSteps: string[] = [];
  const errors: string[] = [];
  const bookId = bookSnapshot.id;

  try {
    await deps.stopActiveAudioAndNotification?.(bookId);
  } catch (err) {
    failedSteps.push("stop_tts");
    errors.push(err instanceof Error ? err.message : "Failed stopping TTS");
  }

  try {
    await deps.cancelAndDisposeOcr?.(bookId);
  } catch (err) {
    failedSteps.push("cancel_ocr");
    errors.push(err instanceof Error ? err.message : "Failed stopping OCR worker");
  }

  // Unregister URI from HTTP Range server
  await unregisterBookUriNative(bookId).catch(() => {});

  try {
    await withRetries(async () => {
      await deps.deleteFromIndexedDb(bookId);
      if (deps.verifyIndexedDbEmpty) {
        const clean = await deps.verifyIndexedDbEmpty(bookId);
        if (!clean) {
          throw new Error("IndexedDB still contains book record after delete.");
        }
      }
    }, 3);
  } catch (err) {
    failedSteps.push("indexeddb");
    errors.push(err instanceof Error ? err.message : "IndexedDB delete failed");
  }

  const driver = await getActiveFolderDriver();
  if (driver) {
    const ext = inferOriginalExtension(bookSnapshot);
    const origPath = getBookOriginalRelPath(bookId, ext);

    try {
      await withRetries(async () => {
        await driver.deletePath(`books/${bookId}`);
        const checkMeta = await driver.getFileInfo(`books/${bookId}/meta.json`);
        const checkOcr = await driver.getFileInfo(`books/${bookId}/ocr.jsonl`);
        const checkOrig = await driver.getFileInfo(origPath);
        if (checkMeta.exists || checkOcr.exists || checkOrig.exists) {
          throw new Error(`Cache files for ${bookId} still exist after delete.`);
        }
      }, 3);
    } catch (err) {
      failedSteps.push("folder_book_files");
      errors.push(
        err instanceof Error ? err.message : "Failed deleting book metadata cache"
      );
    }

    try {
      await withRetries(async () => {
        await driver.deletePath(`covers/${bookId}.jpg`);
      }, 2);
      await deleteBookCache(bookId);
    } catch (err) {
      failedSteps.push("folder_cover");
      errors.push(
        err instanceof Error ? err.message : "Failed deleting cover cache"
      );
    }

    try {
      await withRetries(async () => {
        const remaining = deps
          .remainingBooksProvider()
          .filter((b) => b.id !== bookId);
        await syncLibraryManifestToFolder(
          remaining,
          deps.settingsProvider?.(),
          deps.pendingDeletesProvider?.()
        );
      }, 3);
    } catch (err) {
      failedSteps.push("library_manifest");
      errors.push(
        err instanceof Error ? err.message : "Failed updating library.json"
      );
    }
  }

  if (failedSteps.length > 0) {
    return {
      bookId,
      title: bookSnapshot.title,
      mode: "appOnly",
      failedSteps,
      errors,
    };
  }
  return null;
}

export async function deleteBookFolderOnly(bookId: string): Promise<void> {
  await unregisterBookUriNative(bookId).catch(() => {});
  const driver = await getActiveFolderDriver();
  if (!driver) return;
  await driver.deletePath(`books/${bookId}`).catch(() => {});
  await driver.deletePath(`covers/${bookId}.jpg`).catch(() => {});
  await deleteBookCache(bookId).catch(() => {});
}

export async function eraseLibraryFolderContents(): Promise<void> {
  const driver = await getActiveFolderDriver();
  if (driver) {
    await driver.deletePath("books").catch(() => {});
    await driver.deletePath("covers").catch(() => {});
    await driver.deletePath("library.json").catch(() => {});
  }
  await clearAppCache().catch(() => {});
}

// ---------- App Cache, Native Picker, BookStreamServer & Relink Helpers ----------

export async function getAppCacheStats(): Promise<{
  cachePath: string;
  cacheBytes: number;
  fileCount: number;
}> {
  if (isNativeAndroidPlatform()) {
    try {
      return await LibraryFolderNative.cacheGetStats();
    } catch {
      return { cachePath: "", cacheBytes: 0, fileCount: 0 };
    }
  }
  let bytes = 0;
  for (const val of webMemoryCoverCache.values()) {
    bytes += val.length;
  }
  return {
    cachePath: "App Cache (Browser)",
    cacheBytes: bytes,
    fileCount: webMemoryCoverCache.size,
  };
}

export async function deleteBookCache(bookId: string): Promise<void> {
  webMemoryCoverCache.delete(bookId);
  if (isNativeAndroidPlatform()) {
    await LibraryFolderNative.cacheDeletePrefix({
      prefix: `covers/${bookId}.jpg`,
    }).catch(() => {});
    await LibraryFolderNative.cacheDeletePrefix({
      prefix: `pages/${bookId}`,
    }).catch(() => {});
  }
}

export async function pruneAppCacheLru(maxMb = 250): Promise<{
  evicted: number;
  remainingBytes: number;
}> {
  const maxBytes = Math.max(8, maxMb) * 1024 * 1024;
  if (isNativeAndroidPlatform()) {
    try {
      const res = await LibraryFolderNative.cacheEvictLru({ maxBytes });
      return { evicted: res.evicted, remainingBytes: res.remainingBytes };
    } catch {
      return { evicted: 0, remainingBytes: 0 };
    }
  }
  return { evicted: 0, remainingBytes: 0 };
}

export async function clearAppCache(): Promise<void> {
  webMemoryCoverCache.clear();
  if (isNativeAndroidPlatform()) {
    await LibraryFolderNative.cacheClearAll().catch(() => {});
  }
}

export async function pickBookFilesNative(): Promise<{
  cancelled: boolean;
  files: NativePickedBookFile[];
}> {
  if (!isNativeAndroidPlatform()) {
    return { cancelled: true, files: [] };
  }
  return await LibraryFolderNative.pickBookFiles();
}

export async function pickSingleBookFileNative(): Promise<{
  cancelled: boolean;
  file?: NativePickedBookFile;
}> {
  if (!isNativeAndroidPlatform()) {
    return { cancelled: true };
  }
  return await LibraryFolderNative.pickSingleBookFile();
}

export async function checkExternalUriStatusNative(
  uri: string
): Promise<ExternalUriStatusResult> {
  if (!isNativeAndroidPlatform() || !uri) {
    return { readable: false, exists: false, persisted: false };
  }
  try {
    return await LibraryFolderNative.checkExternalUriStatus({ uri });
  } catch {
    return { readable: false, exists: false, persisted: false };
  }
}

export async function computeUriFingerprintNative(
  uri: string
): Promise<{ fingerprint: string; size: number }> {
  if (!isNativeAndroidPlatform()) {
    throw new Error("Native fingerprint requires Android.");
  }
  return await LibraryFolderNative.computeUriFingerprint({ uri });
}

export async function registerBookUriNative(
  bookId: string,
  uri: string
): Promise<boolean> {
  if (!isNativeAndroidPlatform() || !bookId || !uri) return false;
  try {
    const res = await LibraryFolderNative.registerBookUri({ bookId, uri });
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

export async function registerBookUrisNative(
  entries: Array<{ bookId: string; uri: string }>
): Promise<number> {
  if (!isNativeAndroidPlatform() || entries.length === 0) return 0;
  try {
    const res = await LibraryFolderNative.registerBookUris({ entries });
    return res.count || 0;
  } catch {
    return 0;
  }
}

export async function unregisterBookUriNative(bookId: string): Promise<boolean> {
  if (!isNativeAndroidPlatform() || !bookId) return false;
  try {
    const res = await LibraryFolderNative.unregisterBookUri({ bookId });
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

export function getBookStreamUrl(bookId: string): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin && window.location.origin.startsWith("http")
      ? window.location.origin
      : "https://localhost";
  return `${origin}/__book/${encodeURIComponent(bookId)}`;
}

/**
 * Reads an external URI into ArrayBuffer using the native HTTP Range/stream server
 * (`https://localhost/__book/<id>`) without base64 bridging, with a timeout and tiny-file fallback.
 */
export async function fetchBookStreamArrayBuffer(
  bookId: string,
  uri?: string,
  timeoutMs = 20_000
): Promise<ArrayBuffer> {
  if (uri && isNativeAndroidPlatform()) {
    await registerBookUriNative(bookId, uri);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(getBookStreamUrl(bookId), {
      method: "GET",
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} while streaming book`);
    }
    return await resp.arrayBuffer();
  } catch (err) {
    if (uri && isNativeAndroidPlatform()) {
      const res = await LibraryFolderNative.readExternalUriBytes({
        uri,
        maxBytes: 16 * 1024 * 1024,
      });
      if (res.base64) {
        const bytes = base64ToBytes(res.base64);
        return bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
      }
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function readExternalUriBlobNative(
  uri: string,
  mimeType = "application/octet-stream",
  maxBytes = 16 * 1024 * 1024,
  bookIdForStream?: string
): Promise<Blob | null> {
  if (!isNativeAndroidPlatform() || !uri) return null;
  if (bookIdForStream) {
    try {
      const buf = await fetchBookStreamArrayBuffer(bookIdForStream, uri, 25_000);
      if (buf.byteLength > 0 && buf.byteLength <= maxBytes) {
        return new Blob([buf], { type: mimeType });
      }
    } catch {
      // Fall through to bounded bridge fallback for small files
    }
  }
  try {
    const res = await LibraryFolderNative.readExternalUriBytes({
      uri,
      maxBytes: Math.min(maxBytes, 16 * 1024 * 1024),
    });
    if (!res.base64) return null;
    const bytes = base64ToBytes(res.base64);
    return new Blob([new Uint8Array(bytes)], { type: mimeType });
  } catch {
    return null;
  }
}

export interface RelinkMatchCandidate {
  uri: string;
  name: string;
  size: number;
  lastModified: number;
  fingerprint?: string;
}

export async function findRelinkMatch(
  missingBook: Pick<Book, "originalFileName" | "fileSizeBytes" | "fingerprint" | "contentHash" | "title">,
  candidates: RelinkMatchCandidate[],
  computeCandidateFingerprint?: (uri: string) => Promise<string>
): Promise<{ candidate: RelinkMatchCandidate; fingerprint?: string; verified: boolean } | null> {
  const expectedName = (missingBook.originalFileName || "").trim().toLowerCase();
  const expectedSize = missingBook.fileSizeBytes || 0;
  const expectedFp = missingBook.fingerprint || missingBook.contentHash;

  // 1. Fingerprint match when available (strict verification)
  if (expectedFp) {
    for (const c of candidates) {
      if (expectedSize > 0 && c.size > 0 && c.size !== expectedSize) continue;
      const fp =
        c.fingerprint ||
        (computeCandidateFingerprint
          ? await computeCandidateFingerprint(c.uri).catch(() => "")
          : "");
      if (fp && fp === expectedFp) {
        return { candidate: c, fingerprint: fp, verified: true };
      }
    }
  }

  // 2. Exact filename + exact size match (when no expectedFp existed)
  if (expectedName && expectedSize > 0) {
    const exactNameSize = candidates.find(
      (c) => c.name.trim().toLowerCase() === expectedName && c.size === expectedSize
    );
    if (exactNameSize) {
      return { candidate: exactNameSize, verified: !expectedFp };
    }
  }

  // 3. Fallback filename match when size was unavailable
  if (expectedName && expectedSize === 0) {
    const byName = candidates.find((c) => c.name.trim().toLowerCase() === expectedName);
    if (byName) return { candidate: byName, verified: false };
  }

  return null;
}
