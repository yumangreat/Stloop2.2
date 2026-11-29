import {
  collection,
  query,
  orderBy,
  limit,
  onSnapshot,
  addDoc,
  deleteDoc,
  doc
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import {
  db,
  getCurrentUser,
  watchAuthState,
  formatFirebaseError
} from './firebase-sync.js';
import { GAS_URL, loadSharePrefs } from './share-service.js';

const YT_KEY_STORAGE = 'studyloop_yt_api_key_v1';
const YT_CACHE_STORAGE = 'studyloop_yt_search_cache_v1';
const YT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours local cache
const YT_CACHE_MAX_ENTRIES = 40;

export function loadYoutubeApiKey() {
  try {
    return String(localStorage.getItem(YT_KEY_STORAGE) || '').trim();
  } catch (_) {
    return '';
  }
}

export function saveYoutubeApiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (clean) localStorage.setItem(YT_KEY_STORAGE, clean);
    else localStorage.removeItem(YT_KEY_STORAGE);
  } catch (_) {}
}

export function getGasRelayEndpoint() {
  try {
    const prefs = loadSharePrefs();
    const custom = String(prefs?.gasUrl || '').trim();
    if (custom.startsWith('https://script.google.com/')) return custom;
  } catch (_) {}
  if (typeof GAS_URL === 'string' && GAS_URL.startsWith('https://script.google.com/')) {
    return GAS_URL;
  }
  return '';
}

function normalizeQueryKey(q) {
  return String(q || '').trim().toLowerCase().replace(/[\s　]+/g, ' ');
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function readLocalSearchCache() {
  try {
    const raw = localStorage.getItem(YT_CACHE_STORAGE);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeLocalSearchCache(cacheObj) {
  try {
    const entries = Object.entries(cacheObj || {})
      .filter(([, v]) => v && Array.isArray(v.items) && Number(v.savedAt || 0) > 0)
      .sort((a, b) => Number(b[1].savedAt) - Number(a[1].savedAt))
      .slice(0, YT_CACHE_MAX_ENTRIES);
    localStorage.setItem(YT_CACHE_STORAGE, JSON.stringify(Object.fromEntries(entries)));
  } catch (_) {}
}

export function getYoutubeCacheStats() {
  const cache = readLocalSearchCache();
  const now = Date.now();
  const validCount = Object.values(cache).filter((v) => v && (now - Number(v.savedAt || 0)) < YT_CACHE_TTL_MS).length;
  return { count: validCount };
}

export function clearYoutubeSearchCache() {
  try {
    localStorage.removeItem(YT_CACHE_STORAGE);
  } catch (_) {}
}

export function getYoutubeDirectSearchUrl(rawQuery) {
  const q = String(rawQuery || '').trim();
  return q
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
    : 'https://www.youtube.com/';
}

function mapRawYoutubeItem(it) {
  const videoId = String(it?.videoId || it?.id?.videoId || '').trim();
  if (!videoId) return null;
  const snippet = it?.snippet || {};
  const title = decodeHtmlEntities(it?.title || snippet.title || 'YouTube動画');
  const channelTitle = decodeHtmlEntities(it?.channelTitle || snippet.channelTitle || '');
  const thumbnail = String(
    it?.thumbnail ||
    snippet?.thumbnails?.medium?.url ||
    snippet?.thumbnails?.default?.url ||
    `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`
  );
  return {
    videoId,
    title,
    channelTitle,
    thumbnail,
    service: 'youtube',
    serviceLabel: 'YouTube',
    embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&rel=0`,
    cleanEmbedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?rel=0`,
    openUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
    height: 220,
    defaultTitle: title
  };
}

async function searchViaPersonalApiKey(queryText, apiKey, maxResults = 25) {
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: String(Math.max(5, Math.min(50, maxResults))),
    q: queryText,
    key: apiKey
  });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = String(json?.error?.errors?.[0]?.reason || '');
    const msg = String(json?.error?.message || `YouTube APIエラー (${res.status})`);
    const err = new Error(reason === 'quotaExceeded' ? '個人YouTube APIキーの本日の上限に達しました' : msg);
    err.code = reason === 'quotaExceeded' ? 'QUOTA_EXCEEDED' : 'PERSONAL_API_ERROR';
    throw err;
  }
  const items = (json.items || []).map(mapRawYoutubeItem).filter(Boolean);
  return { items, source: 'personal' };
}

async function searchViaGasRelay(queryText, gasEndpoint, maxResults = 25) {
  const url = `${gasEndpoint}?action=ytSearch&q=${encodeURIComponent(queryText)}&maxResults=${encodeURIComponent(maxResults)}`;
  const res = await fetch(url);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (_) {
    const err = new Error('GAS共有検索の応答を読み込めませんでした');
    err.code = 'GAS_PARSE_ERROR';
    throw err;
  }
  if (!res.ok || json.ok === false || json.error) {
    const rawMsg = String(json.error || `GASエラー (${res.status})`);
    const err = new Error(rawMsg);
    if (json.quotaExceeded || /quota/i.test(rawMsg)) {
      err.code = 'QUOTA_EXCEEDED';
    } else if (json.notConfigured || /unknown action|未対応|未設定/i.test(rawMsg)) {
      err.code = 'GAS_NOT_CONFIGURED';
    } else {
      err.code = 'GAS_ERROR';
    }
    throw err;
  }
  const items = (json.items || []).map(mapRawYoutubeItem).filter(Boolean);
  return { items, source: json.cached ? 'gas_cache' : 'gas_live' };
}

/**
 * Hybrid YouTube Search:
 * 1. Check 24h local cache (0 quota)
 * 2. If personal API key exists -> try personal key, fallback to GAS on quota error
 * 3. Else if GAS endpoint exists -> try GAS shared relay (with server-side cache)
 * 4. If unavailable / quota exceeded -> throws typed error so UI offers direct YouTube fallback
 */
export async function searchYoutubeHybrid(rawQuery, { maxResults = 25, forceRefresh = false } = {}) {
  const queryText = String(rawQuery || '').trim();
  if (!queryText) return { items: [], source: 'empty' };

  const key = normalizeQueryKey(queryText);
  const cache = readLocalSearchCache();
  if (!forceRefresh && cache[key] && (Date.now() - Number(cache[key].savedAt || 0)) < YT_CACHE_TTL_MS) {
    return {
      items: cache[key].items,
      source: 'local_cache',
      savedAt: cache[key].savedAt
    };
  }

  const personalKey = loadYoutubeApiKey();
  const gasEndpoint = getGasRelayEndpoint();

  let result = null;
  let primaryErr = null;

  if (personalKey) {
    try {
      result = await searchViaPersonalApiKey(queryText, personalKey, maxResults);
    } catch (err) {
      primaryErr = err;
      if (gasEndpoint) {
        try {
          result = await searchViaGasRelay(queryText, gasEndpoint, maxResults);
        } catch (gasErr) {
          primaryErr = err.code === 'QUOTA_EXCEEDED' ? gasErr : err;
        }
      }
    }
  } else if (gasEndpoint) {
    try {
      result = await searchViaGasRelay(queryText, gasEndpoint, maxResults);
    } catch (err) {
      primaryErr = err;
    }
  } else {
    const err = new Error('YouTube検索を使うには、下の「検索API設定」でYouTube APIキーを登録するか、GASに検索機能を追加してください。');
    err.code = 'NO_API_CONFIG';
    throw err;
  }

  if (!result) {
    throw primaryErr || new Error('YouTube検索に失敗しました');
  }

  cache[key] = { savedAt: Date.now(), items: result.items };
  writeLocalSearchCache(cache);
  return result;
}

/* ==================== Firestore 共有BGM図書館 ==================== */

export function watchBgmAuth(callback) {
  return watchAuthState(callback);
}

export function getBgmCurrentUser() {
  return getCurrentUser();
}

export function subscribeSharedBgm(onItems, onError) {
  const q = query(
    collection(db, 'sharedBgm'),
    orderBy('createdAt', 'desc'),
    limit(80)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        if (!data.embedUrl) return;
        items.push({ id: d.id, ...data });
      });
      if (typeof onItems === 'function') onItems(items);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function addSharedBgmItem(item) {
  const user = getCurrentUser();
  if (!user) {
    throw new Error('共有BGM図書館に追加するには、ホーム右上のクラウド同期からGoogleログインしてください。');
  }
  const embedUrl = String(item?.cleanEmbedUrl || item?.embedUrl || '').trim();
  if (!embedUrl) throw new Error('共有できるURLがありません');

  const payload = {
    title: String(item.title || item.defaultTitle || '共有BGM').trim().slice(0, 120),
    service: String(item.service || 'youtube'),
    serviceLabel: String(item.serviceLabel || 'YouTube'),
    embedUrl,
    openUrl: String(item.openUrl || embedUrl).trim(),
    height: Number(item.height) || 220,
    thumbnail: String(item.thumbnail || '').trim(),
    channelTitle: String(item.channelTitle || '').trim().slice(0, 80),
    addedByUid: user.uid,
    addedByName: String(user.displayName || user.email?.split('@')[0] || 'メンバー').slice(0, 40),
    createdAt: Date.now()
  };

  try {
    const docRef = await addDoc(collection(db, 'sharedBgm'), payload);
    return { id: docRef.id, ...payload };
  } catch (err) {
    throw new Error(formatFirebaseError(err));
  }
}

export async function deleteSharedBgmItem(docId) {
  if (!docId) return;
  try {
    await deleteDoc(doc(db, 'sharedBgm', docId));
  } catch (err) {
    throw new Error(formatFirebaseError(err));
  }
}
