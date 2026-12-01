import { collection, doc, getDoc, getDocs, setDoc, arrayUnion, query, orderBy, limit } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { app, db } from './firebase-sync.js';
import { resolveGasUrl } from './v5-gif-service.js';

export const DEFAULT_FCM_VAPID_KEY = '';

const NOTIF_PREFS_KEY = 'studyloop_v5_notif_prefs_v1';
const READ_MAP_KEY = 'studyloop_v5_read_map_v1';

let chimeCtx = null;

export function loadNotifPrefs() {
  try {
    const raw = localStorage.getItem(NOTIF_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        inAppEnabled: p.inAppEnabled !== false,
        soundEnabled: p.soundEnabled !== false,
        pushEnabled: Boolean(p.pushEnabled),
        vapidKey: String(p.vapidKey || '').trim(),
        fcmToken: String(p.fcmToken || '').trim()
      };
    }
  } catch (_) {}
  return {
    inAppEnabled: true,
    soundEnabled: true,
    pushEnabled: false,
    vapidKey: '',
    fcmToken: ''
  };
}

export function saveNotifPrefs(patch) {
  const next = { ...loadNotifPrefs(), ...patch };
  try {
    localStorage.setItem(NOTIF_PREFS_KEY, JSON.stringify(next));
  } catch (_) {}
  return next;
}

export function getActiveVapidKey() {
  return loadNotifPrefs().vapidKey || DEFAULT_FCM_VAPID_KEY;
}

export function loadReadMap() {
  try {
    const raw = localStorage.getItem(READ_MAP_KEY);
    return raw ? (JSON.parse(raw) || {}) : {};
  } catch (_) {
    return {};
  }
}

export function markChatAsRead(chatId, ts = Date.now()) {
  if (!chatId) return;
  const map = loadReadMap();
  map[chatId] = Math.max(Number(map[chatId] || 0), Number(ts || Date.now()));
  try {
    localStorage.setItem(READ_MAP_KEY, JSON.stringify(map));
  } catch (_) {}
}

export function countUnreadChats(chats, myUid) {
  if (!myUid || !Array.isArray(chats)) return 0;
  const map = loadReadMap();
  let unread = 0;
  for (const ch of chats) {
    if (!ch || !ch.id) continue;
    const lastTs = Number(ch.lastMessageAtMs || 0);
    if (!lastTs) continue;
    if (ch.lastSenderId && ch.lastSenderId === myUid) continue;
    const readTs = Number(map[ch.id] || 0);
    if (lastTs > readTs) unread += 1;
  }
  return unread;
}

export function playNotifChime() {
  const prefs = loadNotifPrefs();
  if (!prefs.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!chimeCtx) chimeCtx = new AudioCtx();
    if (chimeCtx.state === 'suspended') {
      chimeCtx.resume().catch(() => {});
    }
    const now = chimeCtx.currentTime;
    const freqs = [784, 1046.5];
    freqs.forEach((f, idx) => {
      const osc = chimeCtx.createOscillator();
      const gain = chimeCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.09);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.09 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.22);
      osc.connect(gain);
      gain.connect(chimeCtx.destination);
      osc.start(now + idx * 0.09);
      osc.stop(now + idx * 0.09 + 0.24);
    });
  } catch (_) {}
}

export async function showSystemNotification({ title, body, chatId = '', tag = '' }) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  const opts = {
    body: String(body || '').slice(0, 140),
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: tag || (chatId ? `studyloop-chat-${chatId}` : 'studyloop-chat'),
    renotify: true,
    data: { chatId }
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title || 'StudyLoop', opts);
        return true;
      }
    }
  } catch (_) {}
  try {
    const n = new Notification(title || 'StudyLoop', opts);
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('studyloop:open-chat', { detail: { chatId } }));
      n.close();
    };
    return true;
  } catch (_) {
    return false;
  }
}

export async function registerFcmPushToken(uid) {
  if (!uid) throw new Error('Googleアカウントでログインしてください');
  if (typeof Notification === 'undefined') {
    throw new Error('このブラウザは通知に対応していません（iPhone/iPadはホーム画面に追加したアプリから開いてください）');
  }
  const perm = Notification.permission === 'granted'
    ? 'granted'
    : await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error('ブラウザの通知が許可されませんでした');
  }

  const vapidKey = getActiveVapidKey();
  if (!vapidKey) {
    saveNotifPrefs({ pushEnabled: true, fcmToken: '' });
    return { token: '', mode: 'foreground-only' };
  }

  const messagingMod = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging.js');
  const supported = await messagingMod.isSupported().catch(() => false);
  if (!supported) {
    saveNotifPrefs({ pushEnabled: true, fcmToken: '' });
    return { token: '', mode: 'foreground-only' };
  }

  const swReg = ('serviceWorker' in navigator) ? await navigator.serviceWorker.ready : undefined;
  const messaging = messagingMod.getMessaging(app);
  const token = await messagingMod.getToken(messaging, {
    vapidKey,
    serviceWorkerRegistration: swReg
  });

  if (!token) {
    throw new Error('FCMトークンの取得に失敗しました（VAPIDキーを確認してください）');
  }

  saveNotifPrefs({ pushEnabled: true, fcmToken: token });

  try {
    await setDoc(doc(db, 'users', uid), {
      fcmTokens: arrayUnion(token),
      fcmUpdatedAt: Date.now()
    }, { merge: true });
  } catch (_) {}
  try {
    await setDoc(doc(db, 'users', uid, 'sync', 'pushTokens'), {
      tokens: arrayUnion(token),
      updatedAt: Date.now()
    }, { merge: true });
  } catch (_) {}

  return { token, mode: 'fcm-ready' };
}

export async function sendPushToChatMembers({ chat, senderUid, senderName, text }) {
  if (!chat || !Array.isArray(chat.members) || !senderUid) return;
  const gasUrl = await resolveGasUrl();
  if (!gasUrl) return;

  const recipientUids = chat.members.filter((m) => m && m !== senderUid);
  if (recipientUids.length === 0) return;

  const tokenSet = new Set();
  await Promise.all(recipientUids.map(async (ruid) => {
    try {
      const snap = await getDoc(doc(db, 'users', ruid));
      if (!snap.exists()) return;
      const d = snap.data() || {};
      if (Array.isArray(d.fcmTokens)) {
        d.fcmTokens.slice(-5).forEach((t) => {
          if (typeof t === 'string' && t.length > 20) tokenSet.add(t);
        });
      }
    } catch (_) {}
  }));

  const tokens = Array.from(tokenSet);
  if (tokens.length === 0) return;

  const cleanText = String(text || '').trim();
  const body = cleanText.startsWith('[GIF]')
    ? `${senderName}: GIFを送信しました`
    : `${senderName}: ${cleanText.slice(0, 90)}`;
  const title = chat.type === 'group' && chat.title
    ? `${chat.title} - StudyLoop`
    : `${senderName} - StudyLoop`;

  try {
    await fetch(gasUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'sendPush',
        tokens,
        title,
        body,
        chatId: chat.id
      })
    });
  } catch (_) {}
}

function toMsSafe(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

/**
 * Counts unread messages in a specific chat since the local read timestamp.
 * Only queries Firestore when lastMessageAtMs > readTs to keep reads minimal.
 */
export async function fetchChatUnreadCount(chat, myUid) {
  if (!chat?.id || !myUid) return 0;
  const lastTs = Number(chat.lastMessageAtMs || 0);
  if (!lastTs) return 0;
  if (chat.lastSenderId && chat.lastSenderId === myUid) return 0;

  const map = loadReadMap();
  const readTs = Number(map[chat.id] || 0);
  if (lastTs <= readTs) return 0;

  try {
    const q = query(
      collection(db, 'chats', chat.id, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    let count = 0;
    snap.forEach((d) => {
      const data = d.data() || {};
      if (data.deleted) return;
      const ts = toMsSafe(data.createdAt) || Number(data.createdAtMs || 0) || toMsSafe(data.sentAt) || toMsSafe(data.timestamp) || 0;
      const sender = String(data.senderId || data.senderUid || data.authorUid || data.uid || '');
      if (sender && sender === myUid) return;
      if (readTs === 0 || ts > readTs) {
        count += 1;
      }
    });
    return Math.max(1, count);
  } catch (_) {
    return 1;
  }
}
