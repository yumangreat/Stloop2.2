// URL Sharing backend (Google Apps Script Web App)
// Note: deploy command automatically preserves your existing GAS_URL here.
export const GAS_URL = 'https://script.google.com/macros/s/AKfycbzkiJgjXoYY1hifkeG64eR6O-JyUIgi3Y6YAy_e_Y-6m1glaS95Ca-caE1X36sfrVF2/exec';

const SHARE_PREFS_KEY = 'studyloop_share_prefs_v1';
const MY_SHARES_KEY = 'studyloop_my_shares_v1';

function getGasEndpoint() {
  const prefs = loadSharePrefs();
  const custom = String(prefs.gasUrl || '').trim();
  if (custom.startsWith('https://script.google.com/')) return custom;
  if (GAS_URL.startsWith('https://script.google.com/')) return GAS_URL;
  return '';
}

export function loadSharePrefs() {
  try {
    const raw = localStorage.getItem(SHARE_PREFS_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return { author: '', passcode: '', gasUrl: '' };
}

export function saveSharePrefs(prefs) {
  try {
    localStorage.setItem(SHARE_PREFS_KEY, JSON.stringify(prefs || {}));
  } catch (_) {}
}

export function loadMyShares() {
  try {
    const raw = localStorage.getItem(MY_SHARES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

export function upsertMyShare(entry) {
  if (!entry || !entry.id) return;
  const list = loadMyShares().filter((it) => it.id !== entry.id);
  list.unshift(entry);
  try {
    localStorage.setItem(MY_SHARES_KEY, JSON.stringify(list.slice(0, 100)));
  } catch (_) {}
}

export function removeMyShare(id) {
  const list = loadMyShares().filter((it) => it.id !== id);
  try {
    localStorage.setItem(MY_SHARES_KEY, JSON.stringify(list));
  } catch (_) {}
}

export function buildShareUrl(shareId) {
  const base = `${location.origin}${location.pathname}`;
  return `${base}?share=${encodeURIComponent(shareId)}`;
}

export function buildSharePayload(appData, selectedDeckIds) {
  const idSet = new Set(selectedDeckIds || []);
  const decks = (appData?.decks || [])
    .filter((d) => idSet.has(d.id))
    .map((d) => ({
      id: d.id,
      folderId: d.folderId || '',
      title: d.title,
      cards: (d.cards || []).map((c) => ({
        category: c.category || '一般',
        front: c.front || '',
        back: c.back || '',
        hint: c.hint || ''
      }))
    }));
  const usedFolderIds = new Set(decks.map((d) => d.folderId).filter(Boolean));
  const folders = (appData?.folders || [])
    .filter((f) => f && usedFolderIds.has(f.id))
    .map((f) => ({ id: f.id, name: f.name }));

  return {
    format: 'studyloop_share_v1',
    folders,
    decks
  };
}

async function callGasJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (_) {
    throw new Error('共有サーバーからの応答を読み込めませんでした');
  }
  if (!res.ok || json.ok === false || json.error) {
    throw new Error(json.error || `サーバーエラー (${res.status})`);
  }
  return json;
}

export async function pingGas() {
  const ep = getGasEndpoint();
  if (!ep) return { ok: false, requiresPasscode: false };
  return callGasJson(`${ep}?action=ping`);
}

export async function publishShare({
  payload,
  title,
  author = '',
  visibility = 'unlisted',
  passcode = '',
  existingId = '',
  existingEditKey = ''
}) {
  const ep = getGasEndpoint();
  if (!ep) throw new Error('共有サーバー(GAS)のURLが設定されていません。');
  const body = {
    action: existingId ? 'update' : 'publish',
    id: existingId || undefined,
    editKey: existingEditKey || undefined,
    title: String(title || '共有単語帳').trim(),
    author: String(author || '').trim(),
    visibility: visibility === 'public' ? 'public' : 'unlisted',
    passcode: String(passcode || ''),
    payload
  };
  return callGasJson(ep, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body)
  });
}

export async function fetchShareById(id) {
  const ep = getGasEndpoint();
  if (!ep) throw new Error('共有サーバー(GAS)のURLが設定されていません。');
  return callGasJson(`${ep}?action=get&id=${encodeURIComponent(id)}`);
}

export async function searchPublicShares(query = '', limit = 30) {
  const ep = getGasEndpoint();
  if (!ep) throw new Error('共有サーバー(GAS)のURLが設定されていません。');
  const json = await callGasJson(`${ep}?action=search&q=${encodeURIComponent(query)}&limit=${encodeURIComponent(limit)}`);
  return Array.isArray(json.items) ? json.items : [];
}

export async function deleteShare(id, editKey) {
  const ep = getGasEndpoint();
  if (!ep) throw new Error('共有サーバー(GAS)のURLが設定されていません。');
  return callGasJson(ep, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'delete', id, editKey })
  });
}
