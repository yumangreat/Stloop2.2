import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  limit,
  where,
  serverTimestamp,
  increment
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db } from './firebase-sync.js';

export const QUICK_REACTIONS = ['👍', '🔥', '💯', '❤️', '😂', '👏', '❓', '👀', '🎉', '💪'];

export const CUSTOM_STATUS_PRESETS = [
  { emoji: '🔥', text: 'ガチ集中中' },
  { emoji: '📝', text: 'テスト勉強中' },
  { emoji: '📖', text: '単語暗記中' },
  { emoji: '☕', text: 'ちょっと休憩中' },
  { emoji: '🎧', text: 'BGM聴きながら作業' },
  { emoji: '❓', text: '質問歓迎！' },
  { emoji: '😴', text: '寝落ち注意' },
  { emoji: '🎉', text: 'ノルマ達成！' }
];

export const CHANNEL_PRESETS = [
  { name: '質問・解説', type: 'text', desc: 'わからない問題を聞き合う場所' },
  { name: '雑談', type: 'text', desc: '息抜きや普段のトーク' },
  { name: '単語テスト報告', type: 'text', desc: 'スコアや連続記録の共有' },
  { name: '自習室ログ', type: 'text', desc: 'ポモドーロ入退室ログ用' },
  { name: 'お知らせ', type: 'announcement', desc: '管理者のみ投稿できる連絡板' }
];

const CUSTOM_STATUS_LOCAL_KEY = 'studyloop_v6_custom_status_v1';
const AUTOLOG_PREFS_KEY = 'studyloop_v6_autolog_prefs_v1';
const TTS_PREFS_KEY = 'studyloop_v6_tts_prefs_v1';

export function toMs(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

/* ==================== Local Prefs ==================== */
export function loadCustomStatus() {
  try {
    const raw = localStorage.getItem(CUSTOM_STATUS_LOCAL_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return { emoji: String(p.emoji || '').slice(0, 4), text: String(p.text || '').slice(0, 40) };
    }
  } catch (_) {}
  return { emoji: '', text: '' };
}

export function saveCustomStatusLocal(status) {
  const clean = {
    emoji: String(status?.emoji || '').trim().slice(0, 4),
    text: String(status?.text || '').trim().slice(0, 40)
  };
  try {
    localStorage.setItem(CUSTOM_STATUS_LOCAL_KEY, JSON.stringify(clean));
  } catch (_) {}
  return clean;
}

export function loadAutoLogPrefs() {
  try {
    const raw = localStorage.getItem(AUTOLOG_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        enabled: Boolean(p.enabled),
        chatId: String(p.chatId || ''),
        channelId: String(p.channelId || 'general')
      };
    }
  } catch (_) {}
  return { enabled: false, chatId: '', channelId: 'general' };
}

export function saveAutoLogPrefs(prefs) {
  const clean = {
    enabled: Boolean(prefs?.enabled),
    chatId: String(prefs?.chatId || ''),
    channelId: String(prefs?.channelId || 'general')
  };
  try {
    localStorage.setItem(AUTOLOG_PREFS_KEY, JSON.stringify(clean));
  } catch (_) {}
  return clean;
}

export function loadTtsPrefs() {
  try {
    const raw = localStorage.getItem(TTS_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        enabled: Boolean(p.enabled),
        rate: Math.max(0.8, Math.min(2.0, Number(p.rate) || 1.15))
      };
    }
  } catch (_) {}
  return { enabled: false, rate: 1.15 };
}

export function saveTtsPrefs(prefs) {
  const clean = {
    enabled: Boolean(prefs?.enabled),
    rate: Math.max(0.8, Math.min(2.0, Number(prefs?.rate) || 1.15))
  };
  try {
    localStorage.setItem(TTS_PREFS_KEY, JSON.stringify(clean));
  } catch (_) {}
  return clean;
}

/* ==================== Helper: Message Collection Ref ==================== */
export function getChannelMessagesColRef(chatId, channelId = 'general') {
  if (!channelId || channelId === 'general') {
    return collection(db, 'chats', chatId, 'messages');
  }
  return collection(db, 'chats', chatId, 'channels', channelId, 'messages');
}

export function getMessageDocRef(chatId, channelId, messageId) {
  if (!channelId || channelId === 'general') {
    return doc(db, 'chats', chatId, 'messages', messageId);
  }
  return doc(db, 'chats', chatId, 'channels', channelId, 'messages', messageId);
}

/* ==================== Channels (Topic & Announcement) ==================== */
export function watchChannels(chatId, onUpdate, onError) {
  if (!chatId) return () => {};
  return onSnapshot(
    collection(db, 'chats', chatId, 'channels'),
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        list.push({
          id: d.id,
          name: String(data.name || 'チャンネル'),
          type: data.type === 'announcement' ? 'announcement' : 'text',
          description: String(data.description || ''),
          createdBy: String(data.createdBy || ''),
          createdByName: String(data.createdByName || ''),
          createdAtMs: toMs(data.createdAt) || Number(data.createdAtMs || 0)
        });
      });
      list.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function createChannel(chatId, { name, type = 'text', description = '', uid = '', userName = '' }) {
  const cleanName = String(name || '').trim().replace(/^#+\s*/, '').slice(0, 28);
  if (!chatId || !cleanName) throw new Error('チャンネル名を入力してください');
  const ref = await addDoc(collection(db, 'chats', chatId, 'channels'), {
    name: cleanName,
    type: type === 'announcement' ? 'announcement' : 'text',
    description: String(description || '').trim().slice(0, 120),
    createdBy: String(uid || ''),
    createdByName: String(userName || ''),
    createdAt: serverTimestamp(),
    createdAtMs: Date.now()
  });
  return ref.id;
}

export async function deleteChannel(chatId, channelId) {
  if (!chatId || !channelId || channelId === 'general') return;
  await deleteDoc(doc(db, 'chats', chatId, 'channels', channelId));
}

/* ==================== Messages ==================== */
function normalizeMessageDoc(d) {
  const data = d.data() || {};
  const reactionsRaw = data.reactions && typeof data.reactions === 'object' ? data.reactions : {};
  const reactions = {};
  Object.keys(reactionsRaw).forEach((emoji) => {
    const arr = reactionsRaw[emoji];
    if (Array.isArray(arr) && arr.length > 0) {
      reactions[emoji] = arr.map((u) => String(u));
    }
  });
  const deckObj = data.deck || data.deckData || data.sharedDeck || (Array.isArray(data.decks) && data.decks[0]) || null;
  const resolvedCardCount = Number(
    data.cardCount
    || data.totalCards
    || deckObj?.cards?.length
    || deckObj?.cardCount
    || (Array.isArray(data.decks) ? data.decks.reduce((acc, dk) => acc + Number(dk?.cards?.length || dk?.cardCount || 0), 0) : 0)
    || 0
  );
  return {
    id: d.id,
    senderId: String(data.senderId || data.senderUid || data.fromUid || data.authorUid || data.authorId || data.userId || data.uid || ''),
    senderName: String(data.senderName || data.authorName || 'ユーザー'),
    text: String(data.text ?? data.body ?? ''),
    type: String(data.type || 'text'),
    deck: data.deck || data.deckData || data.sharedDeck || null,
    decks: Array.isArray(data.decks) ? data.decks : null,
    deckTitle: String(data.deckTitle || deckObj?.title || deckObj?.name || ''),
    deckCount: resolvedCardCount,
    createdAtMs: toMs(data.createdAt) || Number(data.createdAtMs || 0) || toMs(data.sentAt) || toMs(data.timestamp) || (d.metadata?.hasPendingWrites ? Date.now() : 0),
    editedAtMs: Number(data.editedAt || 0) || toMs(data.editedAt),
    deleted: Boolean(data.deleted),
    pinned: Boolean(data.pinned),
    pinnedBy: String(data.pinnedBy || ''),
    replyTo: data.replyTo && typeof data.replyTo === 'object' ? {
      id: String(data.replyTo.id || ''),
      senderName: String(data.replyTo.senderName || ''),
      text: String(data.replyTo.text || '')
    } : null,
    mentions: Array.isArray(data.mentions) ? data.mentions.map((x) => String(x)) : [],
    reactions,
    threadCount: Math.max(0, Number(data.threadCount || 0)),
    images: Array.isArray(data.images) ? data.images.filter((u) => typeof u === 'string' && u) : [],
    attachments: Array.isArray(data.attachments)
      ? data.attachments.filter((a) => a && a.id && a.name).map((a) => ({
          id: String(a.id),
          name: String(a.name),
          mimeType: String(a.mimeType || 'application/octet-stream'),
          size: Number(a.size || 0),
          chunkCount: Math.max(1, Number(a.chunkCount || 1)),
          createdAt: Number(a.createdAt || 0)
        }))
      : [],
    threadTitle: String(data.threadTitle || ''),
    isBot: Boolean(data.isBot),
    botLabel: String(data.botLabel || (data.isBot ? 'BOT' : ''))
  };
}

export function watchChannelMessages(chatId, channelId = 'general', onUpdate, onError, opts = {}) {
  if (!chatId) return () => {};
  const colRef = getChannelMessagesColRef(chatId, channelId);
  let activeUnsub = null;
  let fellBack = false;
  let closed = false;

  const startUnorderedFallback = () => {
    if (closed || fellBack) return;
    fellBack = true;
    if (activeUnsub) {
      try { activeUnsub(); } catch (_) {}
      activeUnsub = null;
    }
    activeUnsub = onSnapshot(
      colRef,
      (snap) => {
        const list = [];
        snap.forEach((d) => list.push(normalizeMessageDoc(d)));
        list.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
        const trimmed = list.length > 150 ? list.slice(-150) : list;
        if (typeof onUpdate === 'function') onUpdate(trimmed);
      },
      (err) => {
        if (typeof onError === 'function') onError(err);
      }
    );
  };

  const q = query(colRef, orderBy('createdAt', 'desc'), limit(150));
  activeUnsub = onSnapshot(
    q,
    (snap) => {
      const list = [];
      snap.forEach((d) => list.push(normalizeMessageDoc(d)));
      // If parent chat reports messages exist but createdAt-ordered query returned 0, fallback to unordered scan
      if (list.length === 0 && opts.expectNonEmpty && !fellBack) {
        startUnorderedFallback();
        return;
      }
      list.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    (err) => {
      const msg = String(err?.code || err?.message || '').toLowerCase();
      if (!msg.includes('permission') && !fellBack) {
        startUnorderedFallback();
        return;
      }
      if (typeof onError === 'function') onError(err);
    }
  );

  return () => {
    closed = true;
    if (activeUnsub) {
      try { activeUnsub(); } catch (_) {}
      activeUnsub = null;
    }
  };
}

export async function sendChannelMessage({
  chatId,
  channelId = 'general',
  channelName = '一般',
  senderId,
  senderName,
  text = '',
  type = 'text',
  images = [],
  attachments = [],
  threadTitle = '',
  replyTo = null,
  mentions = [],
  isBot = false,
  botLabel = ''
}) {
  const cleanText = String(text || '').trim();
  const cleanImages = Array.isArray(images) ? images.filter((u) => typeof u === 'string' && u) : [];
  const cleanAttachments = Array.isArray(attachments) ? attachments.filter((a) => a && a.id && a.name) : [];
  if (!chatId || (!cleanText && cleanImages.length === 0 && cleanAttachments.length === 0)) return '';
  const colRef = getChannelMessagesColRef(chatId, channelId);

  const resolvedType = type !== 'text'
    ? type
    : (cleanAttachments.length > 0 ? 'file' : (cleanImages.length > 0 ? 'image' : 'text'));

  const payload = {
    senderId: String(senderId || ''),
    senderName: String(senderName || 'ユーザー'),
    text: cleanText,
    type: resolvedType,
    images: cleanImages,
    attachments: cleanAttachments,
    threadTitle: String(threadTitle || '').trim().slice(0, 60),
    createdAt: serverTimestamp(),
    createdAtMs: Date.now(),
    replyTo: replyTo ? {
      id: String(replyTo.id || ''),
      senderName: String(replyTo.senderName || ''),
      text: String(replyTo.text || '').slice(0, 120)
    } : null,
    mentions: Array.isArray(mentions) ? mentions : [],
    reactions: {},
    pinned: false,
    threadCount: 0,
    isBot: Boolean(isBot),
    botLabel: isBot ? String(botLabel || 'BOT') : ''
  };

  const docRef = await addDoc(colRef, payload);

  // Keep parent chat doc metadata updated so chat list & unread counts stay synced
  let basePreview = cleanText;
  if (!basePreview) {
    if (cleanAttachments.length > 0) {
      basePreview = cleanAttachments.length > 1
        ? `📎 ${cleanAttachments[0].name} 他${cleanAttachments.length - 1}件`
        : `📎 ${cleanAttachments[0].name}`;
    } else if (cleanImages.length > 0) {
      basePreview = cleanImages.length > 1 ? `📷 写真 (${cleanImages.length}枚)` : '📷 写真を送信しました';
    }
  }
  const previewText = channelId && channelId !== 'general'
    ? `[#${channelName}] ${basePreview}`
    : basePreview;
  try {
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessageText: previewText.slice(0, 140),
      lastSenderId: String(senderId || ''),
      lastSenderName: String(senderName || 'ユーザー'),
      lastMessageAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } catch (_) {}

  return docRef.id;
}

export async function editChannelMessage(chatId, channelId, messageId, newText) {
  const clean = String(newText || '').trim();
  if (!chatId || !messageId || !clean) return;
  await updateDoc(getMessageDocRef(chatId, channelId, messageId), {
    text: clean,
    editedAt: Date.now()
  });
}

export async function deleteChannelMessage(chatId, channelId, messageId) {
  if (!chatId || !messageId) return;
  await updateDoc(getMessageDocRef(chatId, channelId, messageId), {
    deleted: true,
    text: '',
    pinned: false,
    editedAt: Date.now()
  });
}

export async function toggleMessagePin(chatId, channelId, messageId, nextPinned, userName = '') {
  if (!chatId || !messageId) return;
  await updateDoc(getMessageDocRef(chatId, channelId, messageId), {
    pinned: Boolean(nextPinned),
    pinnedBy: nextPinned ? String(userName || '') : ''
  });
}

export async function toggleMessageReaction(chatId, channelId, messageId, emoji, uid, currentReactions = {}) {
  if (!chatId || !messageId || !emoji || !uid) return;
  const next = {};
  Object.keys(currentReactions || {}).forEach((k) => {
    if (Array.isArray(currentReactions[k])) {
      next[k] = [...currentReactions[k]];
    }
  });
  const arr = Array.isArray(next[emoji]) ? [...next[emoji]] : [];
  const idx = arr.indexOf(uid);
  if (idx >= 0) {
    arr.splice(idx, 1);
  } else {
    arr.push(uid);
  }
  if (arr.length > 0) next[emoji] = arr;
  else delete next[emoji];

  await updateDoc(getMessageDocRef(chatId, channelId, messageId), {
    reactions: next
  });
}

/* ==================== Threads ==================== */
export function watchThreadMessages(chatId, parentMsgId, onUpdate, onError) {
  if (!chatId || !parentMsgId) return () => {};
  const colRef = collection(db, 'chats', chatId, 'threads', parentMsgId, 'messages');
  return onSnapshot(
    colRef,
    (snap) => {
      const list = [];
      snap.forEach((d) => list.push(normalizeMessageDoc(d)));
      list.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function sendThreadMessage({
  chatId,
  channelId = 'general',
  parentMsgId,
  senderId,
  senderName,
  text
}) {
  const clean = String(text || '').trim();
  if (!chatId || !parentMsgId || !clean) return '';
  const colRef = collection(db, 'chats', chatId, 'threads', parentMsgId, 'messages');
  const ref = await addDoc(colRef, {
    senderId: String(senderId || ''),
    senderName: String(senderName || 'ユーザー'),
    text: clean,
    type: 'text',
    createdAt: serverTimestamp(),
    createdAtMs: Date.now(),
    reactions: {},
    deleted: false
  });
  try {
    await updateDoc(getMessageDocRef(chatId, channelId, parentMsgId), {
      threadCount: increment(1)
    });
  } catch (_) {}
  return ref.id;
}

export async function toggleThreadReaction(chatId, parentMsgId, threadMsgId, emoji, uid, currentReactions = {}) {
  if (!chatId || !parentMsgId || !threadMsgId || !emoji || !uid) return;
  const next = {};
  Object.keys(currentReactions || {}).forEach((k) => {
    if (Array.isArray(currentReactions[k])) next[k] = [...currentReactions[k]];
  });
  const arr = Array.isArray(next[emoji]) ? [...next[emoji]] : [];
  const idx = arr.indexOf(uid);
  if (idx >= 0) arr.splice(idx, 1);
  else arr.push(uid);
  if (arr.length > 0) next[emoji] = arr;
  else delete next[emoji];

  await updateDoc(doc(db, 'chats', chatId, 'threads', parentMsgId, 'messages', threadMsgId), {
    reactions: next
  });
}

export async function deleteThreadMessage(chatId, channelId, parentMsgId, threadMsgId) {
  if (!chatId || !parentMsgId || !threadMsgId) return;
  await updateDoc(doc(db, 'chats', chatId, 'threads', parentMsgId, 'messages', threadMsgId), {
    deleted: true,
    text: '',
    editedAt: Date.now()
  });
  try {
    await updateDoc(getMessageDocRef(chatId, channelId, parentMsgId), {
      threadCount: increment(-1)
    });
  } catch (_) {}
}

/* ==================== Presence & Custom Status ==================== */
export async function syncCustomStatusToUser(uid, status) {
  if (!uid) return;
  try {
    await setDoc(doc(db, 'users', uid, 'sync', 'status'), {
      emoji: String(status?.emoji || ''),
      text: String(status?.text || ''),
      updatedAt: Date.now()
    });
  } catch (_) {}
}

export function watchUserCustomStatus(uid, onUpdate) {
  if (!uid) return () => {};
  return onSnapshot(
    doc(db, 'users', uid, 'sync', 'status'),
    (snap) => {
      if (snap.exists()) {
        const d = snap.data() || {};
        const clean = saveCustomStatusLocal({ emoji: d.emoji || '', text: d.text || '' });
        if (typeof onUpdate === 'function') onUpdate(clean);
      }
    },
    () => {}
  );
}

export async function publishPresenceToChats(chatIds, uid, payload) {
  if (!uid || !Array.isArray(chatIds) || chatIds.length === 0) return;
  const targets = Array.from(new Set(chatIds.filter(Boolean))).slice(0, 5);
  await Promise.allSettled(
    targets.map((cid) =>
      setDoc(doc(db, 'chats', cid, 'presence', uid), {
        uid,
        name: String(payload.name || 'ユーザー'),
        activityType: String(payload.activityType || 'online'),
        activityText: String(payload.activityText || ''),
        customEmoji: String(payload.customEmoji || ''),
        customText: String(payload.customText || ''),
        online: payload.online !== false,
        updatedAtMs: Date.now()
      })
    )
  );
}

export function watchChatPresence(chatId, onUpdate) {
  if (!chatId) return () => {};
  return onSnapshot(
    collection(db, 'chats', chatId, 'presence'),
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        list.push({
          uid: d.id,
          name: String(data.name || 'ユーザー'),
          activityType: String(data.activityType || 'online'),
          activityText: String(data.activityText || ''),
          customEmoji: String(data.customEmoji || ''),
          customText: String(data.customText || ''),
          online: Boolean(data.online),
          updatedAtMs: Number(data.updatedAtMs || 0)
        });
      });
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    () => {}
  );
}

/* ==================== In-App Study Voice Room (WebRTC Signaling) ==================== */
export async function joinVoicePresence(chatId, uid, { name, muted = false, listenOnly = false, speaking = false }) {
  if (!chatId || !uid) return;
  await setDoc(doc(db, 'chats', chatId, 'voice', uid), {
    uid,
    name: String(name || 'ユーザー'),
    muted: Boolean(muted),
    listenOnly: Boolean(listenOnly),
    speaking: Boolean(speaking),
    joinedAtMs: Date.now(),
    updatedAtMs: Date.now()
  });
}

export async function updateVoicePresence(chatId, uid, patch) {
  if (!chatId || !uid) return;
  try {
    await updateDoc(doc(db, 'chats', chatId, 'voice', uid), {
      ...patch,
      updatedAtMs: Date.now()
    });
  } catch (_) {}
}

export async function leaveVoicePresence(chatId, uid) {
  if (!chatId || !uid) return;
  try {
    await deleteDoc(doc(db, 'chats', chatId, 'voice', uid));
  } catch (_) {}
}

export function watchVoiceParticipants(chatId, onUpdate, onError) {
  if (!chatId) return () => {};
  return onSnapshot(
    collection(db, 'chats', chatId, 'voice'),
    (snap) => {
      const now = Date.now();
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        const updated = Number(data.updatedAtMs || data.joinedAtMs || 0);
        // Ignore stale entries older than 3 minutes
        if (updated && now - updated > 180000) return;
        list.push({
          uid: d.id,
          name: String(data.name || 'ユーザー'),
          muted: Boolean(data.muted),
          listenOnly: Boolean(data.listenOnly),
          speaking: Boolean(data.speaking),
          joinedAtMs: Number(data.joinedAtMs || 0),
          updatedAtMs: updated
        });
      });
      list.sort((a, b) => (a.joinedAtMs || 0) - (b.joinedAtMs || 0));
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function sendVoiceSignal(chatId, { from, to, type, payload }) {
  if (!chatId || !from || !to) return;
  await addDoc(collection(db, 'chats', chatId, 'voiceSignals'), {
    from: String(from),
    to: String(to),
    type: String(type),
    payload: JSON.stringify(payload || {}),
    createdAtMs: Date.now()
  });
}

export function watchVoiceSignalsForMe(chatId, myUid, onSignal) {
  if (!chatId || !myUid) return () => {};
  const q = query(collection(db, 'chats', chatId, 'voiceSignals'), where('to', '==', myUid));
  return onSnapshot(
    q,
    (snap) => {
      snap.docChanges().forEach((chg) => {
        if (chg.type !== 'added') return;
        const d = chg.doc;
        const data = d.data() || {};
        // Clean up consumed signal
        deleteDoc(d.ref).catch(() => {});
        // Ignore signals older than 60s
        if (Date.now() - Number(data.createdAtMs || 0) > 60000) return;
        let parsed = {};
        try {
          parsed = JSON.parse(data.payload || '{}');
        } catch (_) {}
        if (typeof onSignal === 'function') {
          onSignal({
            id: d.id,
            from: String(data.from || ''),
            to: String(data.to || ''),
            type: String(data.type || ''),
            payload: parsed
          });
        }
      });
    },
    () => {}
  );
}

/* ==================== Read Receipts (既読機能) ==================== */
export async function updateChannelReadReceipt(chatId, channelId, uid, userName, readAtMs = Date.now()) {
  if (!chatId || !uid) return;
  const chKey = String(channelId || 'general');
  const ts = Math.max(Date.now(), Number(readAtMs || 0));
  const payload = {
    uid: String(uid),
    name: String(userName || 'ユーザー'),
    updatedAtMs: ts,
    channelReads: {
      [chKey]: ts
    }
  };
  if (chKey === 'general') {
    payload.lastReadAtMs = ts;
  }
  try {
    await setDoc(doc(db, 'chats', chatId, 'readReceipts', uid), payload, { merge: true });
  } catch (_) {}
}

export function watchChatReadReceipts(chatId, onUpdate) {
  if (!chatId) return () => {};
  return onSnapshot(
    collection(db, 'chats', chatId, 'readReceipts'),
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        list.push({
          uid: d.id,
          name: String(data.name || 'ユーザー'),
          lastReadAtMs: Number(data.lastReadAtMs || 0),
          updatedAtMs: Number(data.updatedAtMs || 0),
          channelReads: data.channelReads && typeof data.channelReads === 'object' ? data.channelReads : {}
        });
      });
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    () => {}
  );
}
