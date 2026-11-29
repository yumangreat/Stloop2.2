import { DEFAULT_UNORDERED_DELIMITERS } from './math-renderer.js';

const STORAGE_KEY = 'studyloop_v5_data';
const LEGACY_KEYS = ['studyloop_pro_data', 'studyloop_v4_data', 'studyloop_v3_data', 'studyloop_data'];
const undoStack = [];

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getTodayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeTestCount(val) {
  const str = String(val ?? '10').trim().toUpperCase();
  if (str === 'ALL') return 'ALL';
  const num = parseInt(str, 10);
  if (Number.isFinite(num) && num >= 1) {
    return String(Math.min(9999, num));
  }
  return '10';
}

export function normalizeRedsheetMode(val) {
  if (val === true || val === 'hide') return 'hide';
  if (val === 'plain') return 'plain';
  return 'mark';
}

export function cycleRedsheetMode(val) {
  const cur = normalizeRedsheetMode(val);
  if (cur === 'hide') return 'mark';
  if (cur === 'mark') return 'plain';
  return 'hide';
}

export function defaultPreferences() {
  return {
    studyType: 'memorize', // 'memorize' | 'test'
    mode: 'smart',         // 'smart' | 'all' | 'srs'
    format: 'flip',        // 'flip' | 'choice' | 'input'
    category: 'ALL',
    filterFavorites: false,
    filterWrong: false,
    filterUnstudied: false,
    reverse: false,
    shuffle: false,
    redsheet: 'mark', // 'hide' | 'mark' | 'plain'
    questionTimerSec: 0, // 0 (OFF) or 1..300 sec
    speechRate: 1, // 0.5..2.5x
    autoListen: false,
    autoListenLoop: true,
    testCount: '10',       // 'ALL' or positive integer string
    testGrading: 'instant',// 'instant' | 'batch'
    testTimer: false
  };
}

export function normalizeCard(raw) {
  const parseLocks = (arr) =>
    Array.isArray(arr)
      ? Array.from(new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 0))).sort((a, b) => a - b)
      : [];

  return {
    id: raw.id || uid('c'),
    category: String(raw.category || '一般').trim() || '一般',
    front: String(raw.front || raw.q || '').trim(),
    back: String(raw.back || raw.a || '').trim(),
    hint: String(raw.hint || '').trim(),
    image: String(raw.image || ''),
    backImage: String(raw.backImage || ''),
    correctCount: Math.max(0, Number(raw.correctCount ?? raw.correct ?? 0) || 0),
    wrongCount: Math.max(0, Number(raw.wrongCount ?? raw.wrong ?? 0) || 0),
    pinned: Boolean(raw.pinned),
    srsLevel: Math.max(0, Number(raw.srsLevel || 0) || 0),
    ease: (() => {
      const n = Number(raw.ease);
      return Number.isFinite(n) && n >= 1.3 && n <= 3.0 ? Math.round(n * 100) / 100 : 2.5;
    })(),
    interval: (() => {
      const iv = Number(raw.interval);
      if (Number.isFinite(iv) && iv > 0) return Math.min(365, Math.round(iv));
      const lvl = Math.max(0, Number(raw.srsLevel || 0) || 0);
      if (lvl <= 0) return 0;
      const legacy = [1, 3, 7, 14, 30, 60];
      return legacy[Math.min(legacy.length - 1, lvl - 1)];
    })(),
    nextReview: Math.max(0, Number(raw.nextReview || 0) || 0),
    lockedIndices: parseLocks(raw.lockedIndices),
    lockedIndicesReverse: parseLocks(raw.lockedIndicesReverse),
    ...(raw.collabCardId ? { collabCardId: String(raw.collabCardId) } : {})
  };
}

export function createDefaultData() {
  const deckId = uid('deck');
  return {
    activeDeckId: deckId,
    examDate: '',
    theme: 'light',
    updatedAt: Date.now(),
    unorderedEnabled: true,
    unorderedDelimiters: DEFAULT_UNORDERED_DELIMITERS,
    preferences: defaultPreferences(),
    studyLog: {},
    savedSessions: {},
    activeStudy: null,
    folders: [],
    decks: [
      {
        id: deckId,
        folderId: '',
        title: 'サンプル（数式・赤シート確認）',
        cards: [
          normalizeCard({
            category: '数学',
            front: '二次方程式 $ax^2 + bx + c = 0$ ($a \\neq 0$) の解の公式',
            back: '【$$x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$$】',
            hint: '判別式 $D = b^2 - 4ac$ をルートの中に入れます。'
          }),
          normalizeCard({
            category: '物理',
            front: '真空中のクーロンの法則の比例定数 $k$ を含む静電気力 $F$ の式',
            back: '【$$F = k\\frac{|q_1 q_2|}{r^2}$$】',
            hint: '距離 $r$ の2乗に反比例します。'
          }),
          normalizeCard({
            category: '化学',
            front: '理想気体の状態方程式',
            back: '【$$PV = nRT$$】',
            hint: '圧力 $P$、体積 $V$、物質量 $n$、気体定数 $R$、絶対温度 $T$'
          })
        ]
      }
    ]
  };
}

export function normalizeStructure(parsed) {
  const folders = Array.isArray(parsed.folders)
    ? parsed.folders
        .filter((f) => f && (f.id || f.name))
        .map((f) => ({
          id: f.id || uid('folder'),
          name: String(f.name || 'フォルダ').trim() || 'フォルダ'
        }))
    : [];
  const folderIds = new Set(folders.map((f) => f.id));

  const decks = Array.isArray(parsed.decks)
    ? parsed.decks.map((d) => ({
        id: d.id || uid('deck'),
        folderId: d.folderId && folderIds.has(d.folderId) ? d.folderId : '',
        ...(d.collabSourceKey ? { collabSourceKey: String(d.collabSourceKey) } : {}),
        title: String(d.title || d.name || '無題の単語帳').trim() || '無題の単語帳',
        cards: Array.isArray(d.cards) ? d.cards.map(normalizeCard) : []
      }))
    : [];

  return { folders, decks };
}

function hydrateData(parsed) {
  const { folders, decks } = normalizeStructure(parsed);
  if (decks.length === 0) return null;

  const prefs = { ...defaultPreferences(), ...(parsed.preferences || {}) };
  if (!['memorize', 'test'].includes(prefs.studyType)) prefs.studyType = 'memorize';
  // Migrate legacy 'weak' mode into filter toggles
  if (prefs.mode === 'weak') {
    prefs.mode = 'smart';
    prefs.filterFavorites = true;
    prefs.filterWrong = true;
  }
  if (!['smart', 'all', 'srs'].includes(prefs.mode)) prefs.mode = 'smart';
  if (!['flip', 'choice', 'input'].includes(prefs.format)) prefs.format = 'flip';
  prefs.filterFavorites = Boolean(prefs.filterFavorites);
  prefs.filterWrong = Boolean(prefs.filterWrong);
  prefs.filterUnstudied = Boolean(prefs.filterUnstudied);
  prefs.redsheet = normalizeRedsheetMode(prefs.redsheet);
  const qt = Math.round(Number(prefs.questionTimerSec || 0));
  prefs.questionTimerSec = Number.isFinite(qt) && qt > 0 ? Math.min(300, qt) : 0;
  const sr = Number(prefs.speechRate);
  prefs.speechRate = Number.isFinite(sr) && sr > 0
    ? Math.round(Math.max(0.5, Math.min(2.5, sr)) * 100) / 100
    : 1;
  prefs.autoListen = Boolean(prefs.autoListen);
  prefs.autoListenLoop = prefs.autoListenLoop !== false;
  prefs.testCount = normalizeTestCount(prefs.testCount);
  if (!['instant', 'batch'].includes(prefs.testGrading)) prefs.testGrading = 'instant';

  return {
    activeDeckId: parsed.activeDeckId && decks.some((d) => d.id === parsed.activeDeckId)
      ? parsed.activeDeckId
      : decks[0].id,
    examDate: typeof parsed.examDate === 'string' ? parsed.examDate : '',
    theme: parsed.theme === 'dark' ? 'dark' : 'light',
    updatedAt: Number(parsed.updatedAt || Date.now()),
    unorderedEnabled: typeof parsed.unorderedEnabled === 'boolean' ? parsed.unorderedEnabled : true,
    unorderedDelimiters: typeof parsed.unorderedDelimiters === 'string'
      ? parsed.unorderedDelimiters
      : DEFAULT_UNORDERED_DELIMITERS,
    preferences: prefs,
    studyLog: parsed.studyLog && typeof parsed.studyLog === 'object' && !Array.isArray(parsed.studyLog)
      ? parsed.studyLog
      : {},
    savedSessions: parsed.savedSessions && typeof parsed.savedSessions === 'object' && !Array.isArray(parsed.savedSessions)
      ? parsed.savedSessions
      : {},
    activeStudy: parsed.activeStudy && typeof parsed.activeStudy === 'object' && parsed.activeStudy.deckId && parsed.activeStudy.format
      ? parsed.activeStudy
      : null,
    folders,
    decks
  };
}

/**
 * Replaces appData in-place with a cloud snapshot while preserving local
 * IndexedDB image refs for cards whose IDs still exist locally.
 */
export function replaceAppDataInPlace(target, incomingRaw, cloudUpdatedAt = Date.now()) {
  const localImagesByCardId = new Map();
  for (const d of target.decks || []) {
    for (const c of d.cards || []) {
      if (c.id && (c.image || c.backImage)) {
        localImagesByCardId.set(c.id, { image: c.image || '', backImage: c.backImage || '' });
      }
    }
  }

  const hydrated = hydrateData({ ...incomingRaw, updatedAt: cloudUpdatedAt });
  if (!hydrated) return;

  for (const d of hydrated.decks) {
    for (const c of d.cards) {
      const savedImg = localImagesByCardId.get(c.id);
      if (savedImg) {
        if (!c.image && savedImg.image) c.image = savedImg.image;
        if (!c.backImage && savedImg.backImage) c.backImage = savedImg.backImage;
      }
    }
  }

  target.folders = hydrated.folders;
  target.decks = hydrated.decks;
  target.activeDeckId = hydrated.activeDeckId;
  target.examDate = hydrated.examDate;
  target.theme = hydrated.theme;
  target.unorderedEnabled = hydrated.unorderedEnabled;
  target.unorderedDelimiters = hydrated.unorderedDelimiters;
  target.preferences = hydrated.preferences;
  target.studyLog = hydrated.studyLog;
  target.updatedAt = Number(cloudUpdatedAt || Date.now());
  target.savedSessions = hydrated.savedSessions || {};
  target.activeStudy = hydrated.activeStudy || null;
}

function migrateLegacyData() {
  const candidateKeys = [...LEGACY_KEYS];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k !== STORAGE_KEY && k.toLowerCase().includes('studyloop') && !candidateKeys.includes(k)) {
        candidateKeys.push(k);
      }
    }
  } catch (_) {}

  for (const key of candidateKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const hydrated = hydrateData(parsed);
      if (hydrated) {
        hydrated.decks.forEach((d) => {
          d.cards = d.cards.filter((c) => (c.front || c.image) && (c.back || c.backImage));
        });
        return hydrated;
      }
    } catch (e) {
      console.warn('Migration skip:', key, e);
    }
  }
  return null;
}

export function loadData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const hydrated = hydrateData(JSON.parse(raw));
      if (hydrated) return hydrated;
    }
  } catch (e) {
    console.error('Failed to read storage:', e);
  }
  const migrated = migrateLegacyData();
  if (migrated) {
    saveData(migrated);
    return migrated;
  }
  const fresh = createDefaultData();
  saveData(fresh);
  return fresh;
}

export function saveData(data, onError, preserveTimestamp = false) {
  try {
    if (!preserveTimestamp) {
      data.updatedAt = Date.now();
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch (e) {
    console.error('Failed to save storage:', e);
    if (typeof onError === 'function') {
      onError(e);
    }
    return false;
  }
}

export function recordDailyActivity(appData, count = 1) {
  if (!appData.studyLog || typeof appData.studyLog !== 'object') {
    appData.studyLog = {};
  }
  const key = getTodayKey();
  appData.studyLog[key] = (Number(appData.studyLog[key]) || 0) + count;
}

export function getStudyStreak(appData) {
  const log = appData.studyLog || {};
  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);

  if (!log[getTodayKey(cursor)]) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (log[getTodayKey(cursor)] > 0) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function getTodayStudyCount(appData) {
  return Number((appData.studyLog || {})[getTodayKey()] || 0);
}

export function pushUndo(snapshot) {
  undoStack.push(snapshot);
  if (undoStack.length > 40) undoStack.shift();
}

export function popUndo() {
  return undoStack.length > 0 ? undoStack.pop() : null;
}

export function clearUndo() {
  undoStack.length = 0;
}

export function getUndoDepth() {
  return undoStack.length;
}
