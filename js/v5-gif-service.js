import { doc, onSnapshot, setDoc } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db } from './firebase-sync.js';
import { uploadRawFileToCloudinary, isRemoteImageUrl } from './cloudinary-service.js';

export const QUICK_GIF_TAGS = [
  '応援', '勉強', '草', '猫', 'いいね', 'お疲れ', '眠い', '拍手', 'すごい', '焦る', '犬', '休憩'
];

const LOCAL_GIFS_KEY = 'studyloop_v5_personal_gifs_v1';
const GAS_OVERRIDE_KEY = 'studyloop_v5_gas_override_url_v1';
const SEARCH_CACHE_PREFIX = 'studyloop_v6_gif_search_';

const JA_TO_EN_GIF_MAP = [
  ['勉強', 'study'], ['べんきょう', 'study'], ['自習', 'studying'], ['テスト', 'exam'],
  ['試験', 'exam'], ['受験', 'study hard'], ['暗記', 'memorize'], ['宿題', 'homework'],
  ['集中', 'focus working'], ['頑張れ', 'good luck cheer'], ['がんばれ', 'good luck cheer'],
  ['応援', 'cheering'], ['ファイト', 'you got this'], ['お疲れ', 'good job'], ['おつかれ', 'good job'],
  ['ありがとう', 'thank you'], ['感謝', 'thank you'], ['おめでとう', 'congratulations'],
  ['すごい', 'amazing'], ['神', 'amazing'], ['天才', 'genius'], ['最高', 'awesome'],
  ['いいね', 'thumbs up'], ['ナイス', 'nice'], ['了解', 'ok'], ['りょ', 'ok'],
  ['拍手', 'clap'], ['パチパチ', 'applause'], ['草', 'lol funny'], ['www', 'laughing'],
  ['ワロタ', 'laughing'], ['笑', 'laugh'], ['爆笑', 'lmao'], ['面白い', 'funny'],
  ['猫', 'cat'], ['ねこ', 'cat'], ['ネコ', 'cat'], ['ぬこ', 'cat'],
  ['犬', 'dog'], ['いぬ', 'dog'], ['イヌ', 'dog'], ['柴犬', 'shiba inu'],
  ['うさぎ', 'bunny'], ['パンダ', 'panda'], ['鳥', 'bird'], ['ペンギン', 'penguin'],
  ['ハムスター', 'hamster'], ['カワウソ', 'otter'], ['くま', 'bear'], ['魚', 'fish'],
  ['眠い', 'sleepy'], ['ねむい', 'sleepy'], ['寝る', 'sleep'], ['おやすみ', 'good night'],
  ['おはよう', 'good morning'], ['疲れた', 'tired'], ['つかれた', 'tired'],
  ['休憩', 'coffee break'], ['コーヒー', 'coffee'], ['ご飯', 'food eating'], ['お腹すいた', 'hungry'],
  ['ラーメン', 'ramen'], ['カレー', 'curry'], ['スイーツ', 'cake'], ['お茶', 'tea'],
  ['泣く', 'crying'], ['泣き', 'crying'], ['悲しい', 'sad'], ['ぴえん', 'sad crying'],
  ['無理', 'give up'], ['終わった', 'exhausted fail'], ['オワタ', 'fail'], ['絶望', 'despair'],
  ['焦る', 'panic'], ['やばい', 'shocked'], ['驚き', 'shocked'], ['びっくり', 'surprised'],
  ['怒る', 'angry'], ['イライラ', 'frustrated'], ['嬉しい', 'happy'], ['うれしい', 'happy'],
  ['楽しい', 'happy fun'], ['やった', 'celebrate'], ['勝利', 'victory'], ['優勝', 'winner'],
  ['ハート', 'heart'], ['好き', 'love'], ['かわいい', 'cute'], ['可愛い', 'cute'],
  ['かっこいい', 'cool'], ['ダンス', 'dance'], ['踊る', 'dance'], ['音楽', 'music'],
  ['ノリノリ', 'vibing'], ['ゲーム', 'gaming'], ['マイクラ', 'minecraft'], ['アニメ', 'anime'],
  ['爆発', 'explosion'], ['炎', 'fire'], ['燃える', 'fire'], ['キラキラ', 'sparkle'],
  ['雨', 'rain'], ['雪', 'snow'], ['桜', 'sakura'], ['夏', 'summer'],
  ['冬', 'winter'], ['花火', 'fireworks'], ['クリスマス', 'christmas'], ['正月', 'new year'],
  ['誕生日', 'birthday'], ['バイバイ', 'bye'], ['またね', 'bye'], ['よろしく', 'hello'],
  ['こんにちは', 'hello'], ['こんばんは', 'hello'], ['ごめん', 'sorry'], ['謝る', 'sorry'],
  ['お願い', 'please'], ['助けて', 'help'], ['質問', 'question'], ['考える', 'thinking'],
  ['なるほど', 'nodding'], ['わかる', 'agree'], ['それな', 'agree'], ['マジ', 'shocked'],
  ['えっ', 'confused'], ['はてな', 'confused'], ['待つ', 'waiting'], ['急いで', 'hurry'],
  ['走る', 'running'], ['逃げる', 'run away'], ['パンチ', 'punch'], ['キック', 'kick'],
  ['ハイタッチ', 'high five'], ['乾杯', 'cheers'], ['グッド', 'good'],
  ['ダメ', 'no'], ['やめて', 'stop'], ['見て', 'look'], ['監視', 'watching'],
  ['静か', 'quiet'], ['数学', 'math'], ['英語', 'english'], ['科学', 'science'],
  ['化学', 'chemistry'], ['物理', 'physics'], ['歴史', 'history'], ['本', 'book']
];

let cachedGasUrl = null;
const memGifSearchCache = new Map();

export function loadGasOverrideUrl() {
  try {
    return String(localStorage.getItem(GAS_OVERRIDE_KEY) || '').trim();
  } catch (_) {
    return '';
  }
}

export function saveGasOverrideUrl(url) {
  const clean = String(url || '').trim();
  cachedGasUrl = null;
  try {
    if (clean) localStorage.setItem(GAS_OVERRIDE_KEY, clean);
    else localStorage.removeItem(GAS_OVERRIDE_KEY);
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
  const s = String(rawText || '').trim();
  if (!s) return '';
  const tagMatch = s.match(/^\[GIF\]\s*(https?:\/\/\S+)$/i);
  if (tagMatch && isRemoteImageUrl(tagMatch[1])) return tagMatch[1];
  if (/^https?:\/\/\S+\.(?:gif|webp)(?:\?\S*)?$/i.test(s)) return s;
  if (/^https?:\/\/media\d*\.giphy\.com\/media\/\S+$/i.test(s)) return s;
  return '';
}

export function formatGifMessagePayload(url) {
  return `[GIF] ${String(url || '').trim()}`;
}

export function loadLocalPersonalGifs() {
  try {
    const raw = localStorage.getItem(LOCAL_GIFS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => x && isRemoteImageUrl(x.url)) : [];
  } catch (_) {
    return [];
  }
}

function saveLocalPersonalGifs(list) {
  try {
    localStorage.setItem(LOCAL_GIFS_KEY, JSON.stringify((list || []).slice(0, 120)));
  } catch (_) {}
}

export function watchPersonalGifs(uid, onUpdate) {
  const local = loadLocalPersonalGifs();
  if (typeof onUpdate === 'function') onUpdate(local);
  if (!uid) return () => {};

  return onSnapshot(
    doc(db, 'users', uid, 'sync', 'gifs'),
    (snap) => {
      if (snap.exists()) {
        const data = snap.data() || {};
        if (Array.isArray(data.items)) {
          const clean = data.items.filter((x) => x && isRemoteImageUrl(x.url));
          saveLocalPersonalGifs(clean);
          if (typeof onUpdate === 'function') onUpdate(clean);
        }
      }
    },
    () => {}
  );
}

export async function togglePersonalGifFavorite(uid, currentList, gifObj) {
  const url = String(gifObj?.url || '').trim();
  if (!isRemoteImageUrl(url)) return { saved: false, list: currentList || [] };

  const list = Array.isArray(currentList) ? [...currentList] : [];
  const idx = list.findIndex((g) => g.url === url);
  let saved = false;
  if (idx >= 0) {
    list.splice(idx, 1);
    saved = false;
  } else {
    list.unshift({
      id: String(gifObj.id || `gif_${Date.now()}`),
      url,
      previewUrl: String(gifObj.previewUrl || url),
      title: String(gifObj.title || '').slice(0, 80),
      addedAt: Date.now()
    });
    saved = true;
  }

  saveLocalPersonalGifs(list);
  if (uid) {
    try {
      await setDoc(doc(db, 'users', uid, 'sync', 'gifs'), {
        updatedAt: Date.now(),
        items: list.slice(0, 120)
      });
    } catch (_) {}
  }
  return { saved, list };
}

export async function uploadPersonalGifFile(file) {
  if (!file) throw new Error('ファイルが選択されていません');
  return uploadRawFileToCloudinary(file);
}

export function translateGifQueryJaToEn(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q) return '';
  const hasJa = /[\u3040-\u30ff\u3400-\u9fff]/.test(q);
  if (!hasJa) return q;

  const lower = q.toLowerCase();
  const matched = [];
  for (const [ja, en] of JA_TO_EN_GIF_MAP) {
    if (lower.includes(ja.toLowerCase())) {
      matched.push(en);
    }
  }
  if (matched.length > 0) {
    return Array.from(new Set(matched)).slice(0, 2).join(' ');
  }
  return q;
}

async function fetchGasGifQuery(gasUrl, q, limit) {
  const action = q ? 'gifSearch' : 'gifTrending';
  const endpoint = `${gasUrl}${gasUrl.includes('?') ? '&' : '?'}action=${action}&limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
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
  const seen = new Set();
  const items = [];
  for (const it of (json.items || [])) {
    const url = String(it.url || '').trim();
    const previewUrl = String(it.previewUrl || url).trim();
    const key = String(it.id || url);
    if (!isRemoteImageUrl(url) || seen.has(key) || seen.has(url)) continue;
    seen.add(key);
    seen.add(url);
    items.push({
      id: String(it.id || ''),
      url,
      previewUrl,
      title: String(it.title || '')
    });
  }
  return { ok: true, items, cached: Boolean(json.cached) };
}

export async function searchGifsViaGas(query = '', limit = 24) {
  const rawQ = String(query || '').trim();
  const translatedQ = translateGifQueryJaToEn(rawQ);
  const effectiveQ = translatedQ || rawQ;
  const cacheKey = `${effectiveQ.toLowerCase()}:${limit}`;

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

  try {
    let result = await fetchGasGifQuery(gasUrl, effectiveQ, limit);

    if (result.ok && result.items.length === 0 && rawQ && effectiveQ !== rawQ) {
      result = await fetchGasGifQuery(gasUrl, rawQ, limit);
    }

    if (result.ok && result.items.length === 0 && effectiveQ.includes(' ')) {
      const firstWord = effectiveQ.split(/\s+/)[0];
      if (firstWord) result = await fetchGasGifQuery(gasUrl, firstWord, limit);
    }

    if (result.ok) {
      result.translatedTo = rawQ && effectiveQ !== rawQ ? effectiveQ : '';
      memGifSearchCache.set(cacheKey, result);
      try {
        sessionStorage.setItem(SEARCH_CACHE_PREFIX + cacheKey, JSON.stringify({ ts: Date.now(), res: result }));
      } catch (_) {}
    }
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
