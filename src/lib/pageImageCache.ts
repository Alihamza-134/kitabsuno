/**
 * Rebuildable bounded LRU cache for page preview images and ObjectURLs.
 * Keeps large image payloads & rendered page bitmaps OUT of Zustand and IndexedDB.
 */

const CACHE_API_NAME = "kitabsuno-page-images-v1";
const DEFAULT_MAX_MEMORY_BYTES = 48 * 1024 * 1024;
const DEFAULT_MAX_MEMORY_ENTRIES = 24;

interface CachedImageEntry {
  key: string;
  bookId: string;
  pageNumber: number;
  scaleBucket: string;
  blob: Blob;
  objectUrl: string;
  bytes: number;
  width?: number;
  height?: number;
  lastAccessAt: number;
}

const memoryLru = new Map<string, CachedImageEntry>();
let totalMemoryBytes = 0;

// In-process blob fallback for headless / Node tests where Cache API is absent
const fallbackPersistedBlobs = new Map<string, Blob>();

export interface ViewerProfilerSnapshot {
  originalViewerRenders: number;
  backgroundCanvasRenders: number;
  imageSrcChanges: number;
  canvasRedraws: number;
  cacheHits: number;
  cacheMisses: number;
  evictions: number;
}

const profilerStats: ViewerProfilerSnapshot = {
  originalViewerRenders: 0,
  backgroundCanvasRenders: 0,
  imageSrcChanges: 0,
  canvasRedraws: 0,
  cacheHits: 0,
  cacheMisses: 0,
  evictions: 0,
};

export const viewerProfiler = {
  recordOriginalRender(): void {
    profilerStats.originalViewerRenders += 1;
  },
  recordBackgroundRender(): void {
    profilerStats.backgroundCanvasRenders += 1;
  },
  recordSrcChange(): void {
    profilerStats.imageSrcChanges += 1;
  },
  recordCanvasRedraw(): void {
    profilerStats.canvasRedraws += 1;
  },
  recordCacheHit(): void {
    profilerStats.cacheHits += 1;
  },
  recordCacheMiss(): void {
    profilerStats.cacheMisses += 1;
  },
  getSnapshot(): ViewerProfilerSnapshot {
    return { ...profilerStats };
  },
  reset(): void {
    profilerStats.originalViewerRenders = 0;
    profilerStats.backgroundCanvasRenders = 0;
    profilerStats.imageSrcChanges = 0;
    profilerStats.canvasRedraws = 0;
    profilerStats.cacheHits = 0;
    profilerStats.cacheMisses = 0;
    profilerStats.evictions = 0;
  },
};

export function makePageCacheKey(
  bookId: string,
  pageNumber: number,
  scaleBucket = "orig"
): string {
  return `${bookId}:${pageNumber}:${scaleBucket}`;
}

function makePersistedCacheUrl(bookId: string, pageNumber: number): string {
  return `/__ks_page_cache/${encodeURIComponent(bookId)}/${pageNumber}.jpg`;
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx <= 0) return null;
    const header = dataUrl.slice(0, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+)(;base64)?/i);
    const mime = mimeMatch?.[1] || "image/jpeg";
    const isBase64 = Boolean(mimeMatch?.[2]);
    if (isBase64) {
      const bin = atob(body);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  } catch {
    return null;
  }
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Blob read failed"));
      reader.readAsDataURL(blob);
    });
  }
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i++) {
    binary += String.fromCharCode(buf[i]);
  }
  const mime = blob.type || "image/jpeg";
  return `data:${mime};base64,${btoa(binary)}`;
}

function createSafeObjectUrl(blob: Blob): string {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(blob);
  }
  return `blob:mock/${Math.random().toString(36).slice(2)}`;
}

function revokeSafeObjectUrl(url: string): void {
  if (
    url.startsWith("blob:") &&
    typeof URL !== "undefined" &&
    typeof URL.revokeObjectURL === "function"
  ) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke issues
    }
  }
}

function evictIfNeeded(): void {
  while (
    memoryLru.size > DEFAULT_MAX_MEMORY_ENTRIES ||
    totalMemoryBytes > DEFAULT_MAX_MEMORY_BYTES
  ) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, entry] of memoryLru.entries()) {
      if (entry.lastAccessAt < oldestTime) {
        oldestTime = entry.lastAccessAt;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    const victim = memoryLru.get(oldestKey);
    if (victim) {
      memoryLru.delete(oldestKey);
      totalMemoryBytes = Math.max(0, totalMemoryBytes - victim.bytes);
      revokeSafeObjectUrl(victim.objectUrl);
      profilerStats.evictions += 1;
    } else {
      break;
    }
  }
}

export function getCachedPageEntry(
  bookId: string,
  pageNumber: number,
  scaleBucket = "orig"
): { objectUrl: string; blob: Blob; width?: number; height?: number } | null {
  const key = makePageCacheKey(bookId, pageNumber, scaleBucket);
  const existing = memoryLru.get(key);
  if (!existing) {
    viewerProfiler.recordCacheMiss();
    return null;
  }
  existing.lastAccessAt = Date.now();
  // Refresh Map insertion order
  memoryLru.delete(key);
  memoryLru.set(key, existing);
  viewerProfiler.recordCacheHit();
  return {
    objectUrl: existing.objectUrl,
    blob: existing.blob,
    width: existing.width,
    height: existing.height,
  };
}

export function putMemoryPageImageBlob(
  bookId: string,
  pageNumber: number,
  blob: Blob,
  scaleBucket = "orig",
  dims?: { width?: number; height?: number }
): string {
  const key = makePageCacheKey(bookId, pageNumber, scaleBucket);
  const existing = memoryLru.get(key);
  if (existing) {
    if (existing.blob === blob || (existing.bytes === blob.size && existing.scaleBucket === scaleBucket)) {
      existing.lastAccessAt = Date.now();
      return existing.objectUrl;
    }
    totalMemoryBytes = Math.max(0, totalMemoryBytes - existing.bytes);
    revokeSafeObjectUrl(existing.objectUrl);
    memoryLru.delete(key);
  }

  const objectUrl = createSafeObjectUrl(blob);
  const bytes = blob.size || 0;
  memoryLru.set(key, {
    key,
    bookId,
    pageNumber,
    scaleBucket,
    blob,
    objectUrl,
    bytes,
    width: dims?.width,
    height: dims?.height,
    lastAccessAt: Date.now(),
  });
  totalMemoryBytes += bytes;
  evictIfNeeded();
  return objectUrl;
}

export async function putPersistedPageImageBlob(
  bookId: string,
  pageNumber: number,
  blob: Blob,
  scaleBucket = "orig"
): Promise<string> {
  const url = putMemoryPageImageBlob(bookId, pageNumber, blob, scaleBucket);
  const cacheKey = makePersistedCacheUrl(bookId, pageNumber);
  fallbackPersistedBlobs.set(cacheKey, blob);

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_API_NAME);
      await cache.put(
        cacheKey,
        new Response(blob, {
          headers: {
            "Content-Type": blob.type || "image/jpeg",
            "X-KitabSuno-Cached-At": String(Date.now()),
          },
        })
      );
    } catch {
      // Cache API unavailable or quota limited; memory LRU stays active
    }
  }
  return url;
}

export async function putPersistedPageImageDataUrl(
  bookId: string,
  pageNumber: number,
  dataUrl: string,
  scaleBucket = "orig"
): Promise<string | null> {
  const blob = dataUrlToBlob(dataUrl);
  if (!blob) return null;
  return await putPersistedPageImageBlob(bookId, pageNumber, blob, scaleBucket);
}

export async function getPersistedPageImageBlob(
  bookId: string,
  pageNumber: number
): Promise<Blob | null> {
  const mem = memoryLru.get(makePageCacheKey(bookId, pageNumber, "orig"));
  if (mem?.blob) return mem.blob;

  const cacheKey = makePersistedCacheUrl(bookId, pageNumber);
  const fallback = fallbackPersistedBlobs.get(cacheKey);
  if (fallback) {
    putMemoryPageImageBlob(bookId, pageNumber, fallback, "orig");
    return fallback;
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_API_NAME);
      const match = await cache.match(cacheKey);
      if (match) {
        const blob = await match.blob();
        if (blob && blob.size > 0) {
          putMemoryPageImageBlob(bookId, pageNumber, blob, "orig");
          return blob;
        }
      }
    } catch {
      // Ignore cache read error
    }
  }
  return null;
}

export async function getPersistedPageImageObjectUrl(
  bookId: string,
  pageNumber: number,
  scaleBucket = "orig"
): Promise<string | null> {
  const cached = getCachedPageEntry(bookId, pageNumber, scaleBucket);
  if (cached) return cached.objectUrl;

  if (scaleBucket !== "orig") {
    const orig = getCachedPageEntry(bookId, pageNumber, "orig");
    if (orig) return orig.objectUrl;
  }

  const blob = await getPersistedPageImageBlob(bookId, pageNumber);
  if (!blob) return null;
  return putMemoryPageImageBlob(bookId, pageNumber, blob, "orig");
}

export async function getPersistedPageImageDataUrl(
  bookId: string,
  pageNumber: number,
  _scaleBucket = "orig"
): Promise<string | null> {
  const blob = await getPersistedPageImageBlob(bookId, pageNumber);
  if (!blob) return null;
  return await blobToDataUrl(blob);
}

export async function deleteBookPageImages(bookId: string): Promise<void> {
  for (const [key, entry] of memoryLru.entries()) {
    if (entry.bookId === bookId) {
      memoryLru.delete(key);
      totalMemoryBytes = Math.max(0, totalMemoryBytes - entry.bytes);
      revokeSafeObjectUrl(entry.objectUrl);
    }
  }
  const prefix = `/__ks_page_cache/${encodeURIComponent(bookId)}/`;
  for (const key of fallbackPersistedBlobs.keys()) {
    if (key.startsWith(prefix)) {
      fallbackPersistedBlobs.delete(key);
    }
  }
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_API_NAME);
      const keys = await cache.keys();
      await Promise.all(
        keys
          .filter((req) => new URL(req.url, "http://localhost").pathname.startsWith(prefix))
          .map((req) => cache.delete(req))
      );
    } catch {
      // Ignore
    }
  }
}

export async function clearAllPageImageCache(): Promise<void> {
  for (const entry of memoryLru.values()) {
    revokeSafeObjectUrl(entry.objectUrl);
  }
  memoryLru.clear();
  totalMemoryBytes = 0;
  fallbackPersistedBlobs.clear();
  if (typeof caches !== "undefined") {
    try {
      await caches.delete(CACHE_API_NAME);
    } catch {
      // Ignore
    }
  }
}

export function getPageImageCacheStats(): {
  entryCount: number;
  memoryBytes: number;
} {
  return {
    entryCount: memoryLru.size,
    memoryBytes: totalMemoryBytes,
  };
}
