import { doc, setDoc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db } from './firebase-sync.js';
import { uploadRawFileToCloudinary, isRemoteImageUrl } from './cloudinary-service.js';

const LOCAL_FAV_KEY = 'studyloop_v5_personal_gifs_v1';
const GAS_OVERRIDE_KEY = 'studyloop_v5_gas_url_v1';
const SEARCH_CACHE_PREFIX = 'studyloop_v5_gif_cache_';
const MAX_PERSONAL_GIFS = 120;

let cachedGasUrl = null;
const memGifSearchCache = new Map();

export const QUICK_GIF_TAGS = ['応援', '勉強', '草', '猫', 'お疲れ', 'ありがとう', '眠い', '神', '拍手', '焦る'];

export function loadGasOverrideUrl() {
  try {
    return String(localStorage.getItem(GAS_OVERRIDE_KEY) || '').trim();
  } catch (_) {
    return '';
  }
}

export function saveGasOverrideUrl(url) {
  try {
    const clean = String(url || '').trim();
    if (clean) localStorage.setItem(GAS_OVERRIDE_KEY, clean);
    else localStorage.removeItem(GAS_OVERRIDE_KEY);
    cachedGasUrl = null;
  } catch (_) {}
}

export async function resolveGasUrl() {
  const override = loadGasOverrideUrl();
  if (/^https:\/\/script\.google\.com\/macros\/s\//i.test(override)) return override;
  if (cachedGasUrl !== null) return cachedGasUrl;

  try {
    const mod = await import('./share-service.js');
    for (const fn of ['getShareEndpoint', 'getGasEndpoint', 'loadShareEndpoint', 'getEndpoint', 'getGasUrl']) {
      if (typeof mod[fn] === 'function') {
        const val = String(mod[fn]() || '').trim();
        if (/^https:\/\/script\.google\.com\/macros\/s\//i.test(val)) {
          cachedGasUrl = val;
          return val;
        }
      }
    }
    for (const k of ['DEFAULT_GAS_URL', 'DEFAULT_SHARE_ENDPOINT', 'GAS_URL', 'GAS_ENDPOINT', 'SHARE_ENDPOINT']) {
      const val = String(mod[k] || '').trim();
      if (/^https:\/\/script\.google\.com\/macros\/s\//i.test(val)) {
        cachedGasUrl = val;
        return val;
      }
    }
  } catch (_) {}

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const v = String(localStorage.getItem(localStorage.key(i)) || '');
      const m = v.match(/https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec/);
      if (m) {
        cachedGasUrl = m[0];
        return m[0];
      }
    }
  } catch (_) {}

  try {
    const res = await fetch('./js/share-service.js');
    if (res.ok) {
      const txt = await res.text();
      const m = txt.match(/https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec/);
      if (m) {
        cachedGasUrl = m[0];
        return m[0];
      }
    }
  } catch (_) {}

  cachedGasUrl = '';
  return '';
}

export function extractGifUrlFromText(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return '';
  if (txt.startsWith('[GIF]')) {
    const u = txt.slice(5).trim();
    return isRemoteImageUrl(u) ? u : '';
  }
  if (/^https?:\/\/\S+$/i.test(txt)) {
    if (
      /\.gif(\?.*)?$/i.test(txt) ||
      /media\d*\.giphy\.com\//i.test(txt) ||
      /media\.tenor\.com\//i.test(txt) ||
      (/res\.cloudinary\.com\//i.test(txt) && /\.gif/i.test(txt))
    ) {
      return txt;
    }
  }
  return '';
}

export function formatGifMessagePayload(url) {
  return `[GIF]${String(url || '').trim()}`;
}

function normalizeGifEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const url = String(raw.url || '').trim();
  if (!isRemoteImageUrl(url)) return null;
  return {
    id: String(raw.id || `gif_${Math.random().toString(36).slice(2, 9)}`),
    url,
    previewUrl: String(raw.previewUrl || url).trim(),
    title: String(raw.title || '').trim().slice(0, 60),
    savedAt: Number(raw.savedAt || Date.now())
  };
}

export function loadLocalPersonalGifs() {
  try {
    const raw = localStorage.getItem(LOCAL_FAV_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(normalizeGifEntry).filter(Boolean);
  } catch (_) {
    return [];
  }
}

export function saveLocalPersonalGifs(list) {
  try {
    const clean = (list || []).map(normalizeGifEntry).filter(Boolean).slice(0, MAX_PERSONAL_GIFS);
    localStorage.setItem(LOCAL_FAV_KEY, JSON.stringify(clean));
  } catch (_) {}
}

function getUserGifsDocRef(uid) {
  return doc(db, 'users', uid, 'sync', 'gifs');
}

export function watchPersonalGifs(uid, onUpdate) {
  if (!uid) {
    onUpdate(loadLocalPersonalGifs());
    return () => {};
  }
  return onSnapshot(
    getUserGifsDocRef(uid),
    (snap) => {
      if (snap.exists()) {
        const data = snap.data() || {};
        const items = Array.isArray(data.items)
          ? data.items.map(normalizeGifEntry).filter(Boolean)
          : [];
        saveLocalPersonalGifs(items);
        onUpdate(items);
      } else {
        onUpdate(loadLocalPersonalGifs());
      }
    },
    () => {
      onUpdate(loadLocalPersonalGifs());
    }
  );
}

async function persistPersonalGifs(uid, list) {
  const clean = (list || []).map(normalizeGifEntry).filter(Boolean).slice(0, MAX_PERSONAL_GIFS);
  saveLocalPersonalGifs(clean);
  if (uid) {
    try {
      await setDoc(getUserGifsDocRef(uid), {
        updatedAt: Date.now(),
        items: clean
      });
    } catch (_) {}
  }
  return clean;
}

export async function togglePersonalGifFavorite(uid, currentList, item) {
  const url = String(item?.url || '').trim();
  if (!isRemoteImageUrl(url)) return { saved: false, list: currentList || [] };
  const base = Array.isArray(currentList) ? [...currentList] : loadLocalPersonalGifs();
  const existsIdx = base.findIndex((g) => g.url === url);
  if (existsIdx >= 0) {
    base.splice(existsIdx, 1);
    const next = await persistPersonalGifs(uid, base);
    return { saved: false, list: next };
  }
  const entry = normalizeGifEntry({
    id: `gif_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    url,
    previewUrl: item.previewUrl || url,
    title: item.title || '',
    savedAt: Date.now()
  });
  const next = await persistPersonalGifs(uid, [entry, ...base]);
  return { saved: true, list: next };
}

export async function uploadPersonalGifFile(file) {
  if (!file) throw new Error('GIFファイルを選択してください');
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('GIFファイルは 8MB 以下にしてください');
  }
  return await uploadRawFileToCloudinary(file, { isGif: true });
}

export async function searchGifsViaGas(query = '', limit = 24) {
  const q = String(query || '').trim();
  const cacheKey = `${q.toLowerCase()}:${limit}`;
  if (memGifSearchCache.has(cacheKey)) {
    return memGifSearchCache.get(cacheKey);
  }
  try {
    const ss = sessionStorage.getItem(SEARCH_CACHE_PREFIX + cacheKey);
    if (ss) {
      const parsed = JSON.parse(ss);
      if (parsed && Date.now() - Number(parsed.ts || 0) < 30 * 60 * 1000) {
        memGifSearchCache.set(cacheKey, parsed.res);
        return parsed.res;
      }
    }
  } catch (_) {}

  const gasUrl = await resolveGasUrl();
  if (!gasUrl) {
    return { ok: false, notConfigured: true, error: 'GAS URL が未設定です（URL共有または通知設定で設定可能）', items: [] };
  }

  const action = q ? 'gifSearch' : 'gifTrending';
  const endpoint = `${gasUrl}${gasUrl.includes('?') ? '&' : '?'}action=${action}&limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}`;

  try {
    const res = await fetch(endpoint);
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json || json.ok === false) {
      return {
        ok: false,
        notConfigured: Boolean(json?.notConfigured) || /unknown action/i.test(String(json?.error || '')),
        error: json?.error || 'GAS 側の GIF 検索がまだ設定されていません',
        items: []
      };
    }
    const items = (json.items || []).map((it) => ({
      id: String(it.id || ''),
      url: String(it.url || ''),
      previewUrl: String(it.previewUrl || it.url || ''),
      title: String(it.title || '')
    })).filter((it) => isRemoteImageUrl(it.url));

    const result = { ok: true, items, cached: Boolean(json.cached) };
    memGifSearchCache.set(cacheKey, result);
    try {
      sessionStorage.setItem(SEARCH_CACHE_PREFIX + cacheKey, JSON.stringify({ ts: Date.now(), res: result }));
    } catch (_) {}
    return result;
  } catch (err) {
    return {
      ok: false,
      notConfigured: false,
      error: err?.message || 'GIF 検索通信エラー',
      items: []
    };
  }
}
