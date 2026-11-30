import { getImageUrl } from './image-db.js';

export const DEFAULT_CLOUDINARY_CLOUD_NAME = 'c5i7i8l1';
export const DEFAULT_CLOUDINARY_UPLOAD_PRESET = 'studyloop_img';

const CLOUDINARY_PREFS_KEY = 'studyloop_cloudinary_prefs_v1';
const IMAGE_CACHE_NAME = 'studyloop-images-v1';

export function isRemoteImageUrl(ref) {
  return typeof ref === 'string' && /^https?:\/\//i.test(ref.trim());
}

export function isCloudinaryUrl(ref) {
  return typeof ref === 'string' && /^https:\/\/res\.cloudinary\.com\//i.test(ref.trim());
}

export function loadCloudinaryPrefs() {
  try {
    const raw = localStorage.getItem(CLOUDINARY_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        cloudName: String(p.cloudName || '').trim().toLowerCase(),
        uploadPreset: String(p.uploadPreset || '').trim()
      };
    }
  } catch (_) {}
  return { cloudName: '', uploadPreset: '' };
}

export function saveCloudinaryPrefs({ cloudName = '', uploadPreset = '' } = {}) {
  try {
    const cn = String(cloudName || '').trim().toLowerCase();
    const up = String(uploadPreset || '').trim();
    if (cn && up) {
      localStorage.setItem(CLOUDINARY_PREFS_KEY, JSON.stringify({ cloudName: cn, uploadPreset: up }));
    } else {
      localStorage.removeItem(CLOUDINARY_PREFS_KEY);
    }
  } catch (_) {}
}

export function clearCloudinaryPrefs() {
  try {
    localStorage.removeItem(CLOUDINARY_PREFS_KEY);
  } catch (_) {}
}

export function getActiveCloudinaryConfig() {
  const custom = loadCloudinaryPrefs();
  if (custom.cloudName && custom.uploadPreset) {
    return {
      cloudName: custom.cloudName,
      uploadPreset: custom.uploadPreset,
      isCustom: true
    };
  }
  return {
    cloudName: DEFAULT_CLOUDINARY_CLOUD_NAME,
    uploadPreset: DEFAULT_CLOUDINARY_UPLOAD_PRESET,
    isCustom: false
  };
}

function dataUrlToBlob(dataUrl) {
  const parts = String(dataUrl || '').split(',');
  if (parts.length < 2) throw new Error('画像データの形式が不正です');
  const mimeMatch = parts[0].match(/data:(image\/[a-zA-Z0-9.+-]+);base64/i);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const bin = atob(parts[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { blob: new Blob([bytes], { type: mime }), mime };
}

function optimizeCloudinaryDeliveryUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (url.includes('/image/upload/f_auto')) return url;
  return url.replace('/image/upload/', '/image/upload/f_auto,q_auto:good,w_1280,c_limit/');
}

async function cacheRemoteImageForOffline(url) {
  if (!isRemoteImageUrl(url) || typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(IMAGE_CACHE_NAME);
    const existing = await cache.match(url);
    if (existing) return;
    const res = await fetch(url, { mode: 'cors' });
    if (res && res.ok) {
      await cache.put(url, res.clone());
    }
  } catch (_) {}
}

export async function uploadImageDataUrlToCloudinary(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new Error('アップロードする画像がありません');
  }
  if (isRemoteImageUrl(dataUrl)) return dataUrl;

  const cfg = getActiveCloudinaryConfig();
  if (!cfg.cloudName || !cfg.uploadPreset) {
    throw new Error('Cloudinary の設定（Cloud Name / Upload Preset）が未設定です');
  }

  const { blob, mime } = dataUrlToBlob(dataUrl);
  const ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');

  const form = new FormData();
  form.append('file', blob, `studyloop.${ext}`);
  form.append('upload_preset', cfg.uploadPreset);

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/upload`;
  const res = await fetch(endpoint, {
    method: 'POST',
    body: form
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.secure_url) {
    const detail = json?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Cloudinaryアップロード失敗: ${detail}`);
  }

  const optimizedUrl = optimizeCloudinaryDeliveryUrl(json.secure_url);
  // Warm offline image cache in background
  cacheRemoteImageForOffline(optimizedUrl);
  return optimizedUrl;
}

/**
 * Finds all local (idb:... or data:image/...) card photos in appData,
 * uploads each unique image once to Cloudinary, and replaces the card refs
 * with permanent HTTPS URLs so cloud sync / sharing preserves all photos.
 * If an upload fails (e.g. offline), the local ref is kept intact for retry.
 */
export async function syncAppDataImagesToCloudinary(appData, { onProgress = null } = {}) {
  const targets = [];
  const seenRefs = new Set();

  for (const deck of (appData?.decks || [])) {
    for (const card of (deck.cards || [])) {
      for (const field of ['image', 'backImage']) {
        const ref = String(card[field] || '').trim();
        if (!ref || isRemoteImageUrl(ref)) continue;
        targets.push({ card, field, ref });
        seenRefs.add(ref);
      }
    }
  }

  const uniqueRefs = Array.from(seenRefs);
  if (uniqueRefs.length === 0) {
    return { total: 0, uploadedCount: 0, failedCount: 0, changed: false, lastError: '' };
  }

  const uploadedMap = new Map();
  let uploadedCount = 0;
  let failedCount = 0;
  let lastError = '';

  for (let i = 0; i < uniqueRefs.length; i++) {
    const ref = uniqueRefs[i];
    if (typeof onProgress === 'function') {
      try { onProgress(i + 1, uniqueRefs.length); } catch (_) {}
    }
    try {
      const dataUrl = ref.startsWith('data:image/') ? ref : await getImageUrl(ref);
      if (!dataUrl || !dataUrl.startsWith('data:image/')) {
        continue;
      }
      const remoteUrl = await uploadImageDataUrlToCloudinary(dataUrl);
      if (isRemoteImageUrl(remoteUrl)) {
        uploadedMap.set(ref, remoteUrl);
        uploadedCount += 1;
      }
    } catch (err) {
      failedCount += 1;
      lastError = err?.message || String(err);
    }
  }

  let changed = false;
  for (const t of targets) {
    const remoteUrl = uploadedMap.get(t.ref);
    if (remoteUrl) {
      t.card[t.field] = remoteUrl;
      changed = true;
    }
  }

  return {
    total: uniqueRefs.length,
    uploadedCount,
    failedCount,
    changed,
    lastError
  };
}

/**
 * Pre-caches remote Cloudinary images referenced in appData into Cache API
 * in the background so synced photos display smoothly offline.
 */
export async function warmOfflineImageCache(appData, maxCount = 60) {
  if (typeof caches === 'undefined') return;
  const urls = [];
  const seen = new Set();
  for (const deck of (appData?.decks || [])) {
    for (const card of (deck.cards || [])) {
      for (const field of ['image', 'backImage']) {
        const ref = String(card[field] || '').trim();
        if (isCloudinaryUrl(ref) && !seen.has(ref)) {
          seen.add(ref);
          urls.push(ref);
        }
      }
    }
  }
  const slice = urls.slice(0, maxCount);
  for (const u of slice) {
    await cacheRemoteImageForOffline(u);
  }
}

/**
 * Uploads a raw File/Blob (e.g. animated GIF or shared document photo) to Cloudinary.
 * Preserves GIF animation cleanly while capping width for fast chat/file loading.
 */
export async function uploadRawFileToCloudinary(file, { isGif = false } = {}) {
  if (!file) throw new Error('アップロードするファイルがありません');
  const cfg = getActiveCloudinaryConfig();
  if (!cfg.cloudName || !cfg.uploadPreset) {
    throw new Error('Cloudinary の設定（Cloud Name / Upload Preset）が未設定です');
  }
  const mime = String(file.type || '');
  const looksGif = isGif || mime === 'image/gif' || /\.gif$/i.test(String(file.name || ''));

  const form = new FormData();
  form.append('file', file, file.name || (looksGif ? 'studyloop.gif' : 'studyloop.jpg'));
  form.append('upload_preset', cfg.uploadPreset);

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/upload`;
  const res = await fetch(endpoint, { method: 'POST', body: form });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.secure_url) {
    const detail = json?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Cloudinaryアップロード失敗: ${detail}`);
  }
  const rawUrl = String(json.secure_url);
  const finalUrl = looksGif
    ? rawUrl.replace('/image/upload/', '/image/upload/w_480,c_limit,q_auto/')
    : optimizeCloudinaryDeliveryUrl(rawUrl);
  cacheRemoteImageForOffline(finalUrl);
  return finalUrl;
}
