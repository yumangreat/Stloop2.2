import { watchAuthState, getCurrentUser } from './firebase-sync.js';
import { escapeHtml } from './math-renderer.js';
import { showAlert, showConfirm, showToast } from './views/modal.js';
import { uploadRawFileToCloudinary, isRemoteImageUrl } from './cloudinary-service.js';
import { extractGifUrlFromText } from './v5-gif-service.js';
import {
  FILE_CATEGORIES,
  MAX_ATTACHMENT_BYTES,
  formatFileSize,
  getAttachmentMetaIcon,
  uploadRoomFileAttachment,
  createRoomFile
} from './v5-files-service.js';
import {
  QUICK_REACTIONS,
  CUSTOM_STATUS_PRESETS,
  CHANNEL_PRESETS,
  loadCustomStatus,
  saveCustomStatusLocal,
  loadAutoLogPrefs,
  saveAutoLogPrefs,
  loadTtsPrefs,
  saveTtsPrefs,
  watchChannels,
  createChannel,
  deleteChannel,
  watchChannelMessages,
  sendChannelMessage,
  editChannelMessage,
  deleteChannelMessage,
  toggleMessagePin,
  toggleMessageReaction,
  watchThreadMessages,
  sendThreadMessage,
  toggleThreadReaction,
  deleteThreadMessage,
  syncCustomStatusToUser,
  watchUserCustomStatus,
  publishPresenceToChats,
  watchChatPresence,
  joinVoicePresence,
  updateVoicePresence,
  leaveVoicePresence,
  watchVoiceParticipants,
  sendVoiceSignal,
  watchVoiceSignalsForMe,
  updateChannelReadReceipt,
  watchChatReadReceipts,
  PROFILE_BANNER_COLORS,
  pickAvatarBgColor,
  loadLocalMyProfile,
  saveLocalMyProfile,
  watchMyProfile,
  saveMyProfileToCloud,
  syncMyProfileToChats
} from './v6-discord-service.js';

const $ = (id) => document.getElementById(id);

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

const v6State = {
  user: null,
  activeChatId: '',
  activeChannelId: 'general',
  channels: [],
  messages: [],
  presence: [],
  roomVoiceMembers: [],
  readReceipts: [],

  unsubChannels: null,
  unsubMessages: null,
  unsubPresence: null,
  unsubRoomVoice: null,
  unsubReadReceipts: null,
  unsubCustomStatus: null,

  lastPublishedReadKey: '',
  composerTrayOpen: false,
  selectShareMode: false,
  selectedMsgIds: new Set(),
  pendingForwardItems: [],

  replyTo: null,      // { id, senderName, text }
  editingMsg: null,   // { id, text }
  reactionTarget: null, // { mode: 'channel'|'thread', msgId, currentReactions }

  // Thread state
  threadOpen: false,
  threadParentMsg: null,
  threadMessages: [],
  unsubThread: null,

  // Profile, Status & Activity
  myProfile: loadLocalMyProfile(),
  unsubMyProfile: null,
  lastProfileSyncHash: '',
  editingMyAvatarUrl: '',
  editingMyBannerColor: '#5865F2',
  customStatus: loadCustomStatus(),
  lastPresenceHash: '',
  presenceTimer: null,

  // Auto-log Pomodoro
  autoLog: loadAutoLogPrefs(),
  pomoWasRunning: false,
  pomoLastPhase: '',
  pomoStartTimeMs: 0,
  pomoPlannedMin: 25,

  // Voice & TTS
  tts: loadTtsPrefs(),
  voiceActive: false,
  voiceChatId: '',
  voiceChatTitle: '',
  voiceMuted: false,
  voiceListenOnly: false,
  voiceLocalStream: null,
  voicePeers: new Map(),      // remoteUid -> RTCPeerConnection
  voiceAudios: new Map(),     // remoteUid -> HTMLAudioElement
  voiceParticipants: [],
  unsubActiveVoice: null,
  unsubVoiceSignals: null,
  unsubVoiceChatMsgs: null,
  voiceMsgsPrimed: false,
  voiceSpokenIds: new Set(),
  voiceHeartbeatTimer: null,
  voiceAnalyserTimer: null,
  voiceAudioCtx: null,
  voiceSpeaking: false
};

/* ==================== Helpers ==================== */
function getBridge() {
  return window.__studyloopV5 || {};
}

function getMyUid() {
  return v6State.user?.uid || getCurrentUser()?.uid || '';
}

function getMyFriendCodeFromDom() {
  const txt = ($('social-my-code')?.textContent || '').trim();
  if (txt && txt !== '---' && /^SL-[A-Z0-9-]+$/i.test(txt)) return txt.toUpperCase();
  return v6State.myProfile?.friendCode || '';
}

function getMyName() {
  const customMain = String(v6State.myProfile?.mainName || '').trim();
  if (customMain) return customMain;
  const b = getBridge();
  if (typeof b.getMyDisplayName === 'function') return b.getMyDisplayName();
  const n = ($('social-my-name')?.textContent || '').trim();
  return n && n !== 'ユーザー' ? n : (v6State.user?.displayName || 'ユーザー');
}

function getMySubName() {
  return String(v6State.myProfile?.subName || '').trim();
}

function getMyAvatarUrl() {
  const u = String(v6State.myProfile?.avatarUrl || '').trim();
  return isRemoteImageUrl(u) ? u : '';
}

function resolveUserProfile(uid, { fallbackName = '', fallbackAvatar = '', fallbackSubName = '' } = {}) {
  const cleanUid = String(uid || '').trim();
  const myUid = getMyUid();
  const chat = getActiveChatObj();
  const allChats = getBridge().getChats?.() || [];

  let mainName = '';
  let subName = '';
  let avatarUrl = '';
  let bio = '';
  let bannerColor = '';
  let friendCode = '';
  let customEmoji = '';
  let customText = '';

  if (cleanUid && cleanUid === myUid) {
    mainName = getMyName();
    subName = getMySubName();
    avatarUrl = getMyAvatarUrl();
    bio = String(v6State.myProfile?.bio || '');
    bannerColor = String(v6State.myProfile?.bannerColor || '#5865F2');
    friendCode = getMyFriendCodeFromDom();
    customEmoji = String(v6State.customStatus?.emoji || '');
    customText = String(v6State.customStatus?.text || '');
  } else if (cleanUid) {
    // 1. Active chat memberProfiles
    const mp = chat?.memberProfiles?.[cleanUid];
    if (mp && typeof mp === 'object') {
      mainName = String(mp.mainName || '');
      subName = String(mp.subName || '');
      avatarUrl = String(mp.avatarUrl || '');
      bio = String(mp.bio || '');
      bannerColor = String(mp.bannerColor || '');
      friendCode = String(mp.friendCode || '');
      customEmoji = String(mp.customEmoji || '');
      customText = String(mp.customText || '');
    }
    // 2. Fallback across other chats' memberProfiles if any field missing
    if (!avatarUrl || !friendCode || !mainName) {
      for (const c of allChats) {
        const p2 = c?.memberProfiles?.[cleanUid];
        if (!p2 || typeof p2 !== 'object') continue;
        if (!mainName && p2.mainName) mainName = String(p2.mainName);
        if (!subName && p2.subName) subName = String(p2.subName);
        if (!avatarUrl && p2.avatarUrl) avatarUrl = String(p2.avatarUrl);
        if (!bio && p2.bio) bio = String(p2.bio);
        if (!bannerColor && p2.bannerColor) bannerColor = String(p2.bannerColor);
        if (!friendCode && p2.friendCode) friendCode = String(p2.friendCode);
        if (!customEmoji && p2.customEmoji) customEmoji = String(p2.customEmoji);
        if (!customText && p2.customText) customText = String(p2.customText);
      }
    }
    if (!mainName && chat?.memberNames?.[cleanUid]) {
      mainName = String(chat.memberNames[cleanUid]);
    }
  }

  // Merge live presence info
  const now = Date.now();
  const pres = cleanUid ? v6State.presence.find((p) => p.uid === cleanUid) : null;
  const isOnline = Boolean(pres && pres.online && now - (pres.updatedAtMs || 0) < 210000);
  if (pres) {
    if (!mainName && pres.name) mainName = String(pres.name);
    if (!subName && pres.subName) subName = String(pres.subName);
    if (!avatarUrl && pres.avatarUrl) avatarUrl = String(pres.avatarUrl);
    if (!friendCode && pres.friendCode) friendCode = String(pres.friendCode);
    if (pres.customEmoji || pres.customText) {
      customEmoji = String(pres.customEmoji || '');
      customText = String(pres.customText || '');
    }
  }

  // Fallbacks
  mainName = mainName || String(fallbackName || 'ユーザー');
  subName = subName || String(fallbackSubName || '');
  avatarUrl = isRemoteImageUrl(avatarUrl) ? avatarUrl : (isRemoteImageUrl(fallbackAvatar) ? fallbackAvatar : '');
  bannerColor = bannerColor || pickAvatarBgColor(cleanUid || mainName);

  const act = cleanUid === myUid
    ? detectCurrentActivity()
    : (isOnline
        ? { activityType: pres.activityType || 'online', activityText: pres.activityText || '🟢 オンライン' }
        : { activityType: 'offline', activityText: 'オフライン' });

  return {
    uid: cleanUid,
    mainName,
    subName,
    avatarUrl,
    bio,
    bannerColor,
    friendCode,
    customEmoji,
    customText,
    online: cleanUid === myUid ? true : isOnline,
    activityType: act.activityType,
    activityText: act.activityText
  };
}

function createAvatarButton({ uid = '', name = '?', avatarUrl = '', extraClass = '', isBot = false, onClick = null }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `v6-avatar-btn ${extraClass}`.trim();
  if (isBot) {
    btn.classList.add('is-bot-av');
    btn.textContent = '🤖';
    btn.disabled = true;
    return btn;
  }
  const cleanUrl = isRemoteImageUrl(avatarUrl) ? avatarUrl : '';
  if (cleanUrl) {
    btn.classList.add('has-img');
    const img = document.createElement('img');
    img.src = cleanUrl;
    img.alt = name || 'アイコン';
    img.loading = 'lazy';
    btn.appendChild(img);
  } else {
    btn.style.background = pickAvatarBgColor(uid || name);
    btn.textContent = String(name || '?').trim().charAt(0).toUpperCase() || '?';
  }
  if (typeof onClick === 'function') {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
  }
  return btn;
}

function renderMyProfileBarUI() {
  const myName = getMyName();
  const subName = getMySubName();
  const avUrl = getMyAvatarUrl();
  const uid = getMyUid();

  const nameEl = $('social-my-name');
  if (nameEl && myName && nameEl.textContent !== myName) {
    nameEl.textContent = myName;
  }

  const subEl = $('v6-my-subname');
  if (subEl) {
    subEl.textContent = subName ? subName : 'サブ名未設定';
    subEl.classList.toggle('is-empty', !subName);
  }

  const fillAv = (el) => {
    if (!el) return;
    el.innerHTML = '';
    if (avUrl) {
      el.classList.add('has-img');
      el.style.background = '';
      const img = document.createElement('img');
      img.src = avUrl;
      img.alt = myName;
      el.appendChild(img);
    } else {
      el.classList.remove('has-img');
      el.style.background = pickAvatarBgColor(uid || myName);
      el.textContent = myName.charAt(0).toUpperCase() || 'U';
    }
  };
  fillAv($('v6-my-avatar-btn'));
  fillAv($('v6-hdr-prof-av'));
  applyProfileBarCollapsedState();
}

const PROFILE_COLLAPSED_KEY = 'studyloop_v6_profile_collapsed_v1';

function isProfileBarCollapsed() {
  try {
    return localStorage.getItem(PROFILE_COLLAPSED_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function setProfileBarCollapsed(collapsed) {
  try {
    localStorage.setItem(PROFILE_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch (_) {}
  applyProfileBarCollapsedState();
}

function applyProfileBarCollapsedState() {
  const collapsed = isProfileBarCollapsed();
  const loggedIn = Boolean(getMyUid());
  const bar = $('v6-profile-bar');
  const hdrBtn = $('btn-v6-toggle-profile');
  const arrow = $('v6-hdr-prof-arrow');

  if (bar) bar.classList.toggle('v6-pb-collapsed', collapsed);
  if (hdrBtn) {
    hdrBtn.classList.toggle('hidden', !loggedIn);
    hdrBtn.classList.toggle('is-collapsed', collapsed);
    hdrBtn.title = collapsed ? 'プロフィールを表示' : 'プロフィールを隠す';
  }
  if (arrow) {
    arrow.textContent = collapsed ? '▼' : '▲';
  }
}

async function syncMyProfileAcrossChats(force = false) {
  const uid = getMyUid();
  if (!uid) return;
  const chats = getBridge().getChats?.() || [];
  if (chats.length === 0) return;

  const friendCode = getMyFriendCodeFromDom();
  if (friendCode && friendCode !== v6State.myProfile.friendCode) {
    v6State.myProfile = saveLocalMyProfile({ ...v6State.myProfile, friendCode });
  }

  const payload = {
    mainName: getMyName(),
    subName: getMySubName(),
    avatarUrl: getMyAvatarUrl(),
    bio: String(v6State.myProfile?.bio || ''),
    bannerColor: String(v6State.myProfile?.bannerColor || '#5865F2'),
    friendCode: friendCode || v6State.myProfile?.friendCode || ''
  };

  const hash = JSON.stringify({ payload, custom: v6State.customStatus, count: chats.length });
  if (!force && hash === v6State.lastProfileSyncHash) return;
  v6State.lastProfileSyncHash = hash;

  await syncMyProfileToChats(chats.map((c) => c.id), uid, payload, v6State.customStatus);
}

function getActiveChatObj() {
  const b = getBridge();
  const chats = typeof b.getChats === 'function' ? b.getChats() : [];
  if (v6State.activeChatId) {
    const found = chats.find((c) => c.id === v6State.activeChatId);
    if (found) return found;
  }
  return typeof b.getActiveChat === 'function' ? b.getActiveChat() : null;
}

function getActiveChannelObj() {
  if (!v6State.activeChannelId || v6State.activeChannelId === 'general') {
    return { id: 'general', name: '一般', type: 'text', createdBy: '' };
  }
  return v6State.channels.find((c) => c.id === v6State.activeChannelId) || { id: 'general', name: '一般', type: 'text', createdBy: '' };
}

function formatMsgTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mi}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mi}`;
}

function getChatMemberList(chat) {
  if (!chat) return [];
  const names = chat.memberNames && typeof chat.memberNames === 'object' ? chat.memberNames : {};
  const members = Array.isArray(chat.members) ? chat.members : [];
  return members.map((uid) => ({
    uid,
    name: String(names[uid] || (uid === getMyUid() ? getMyName() : 'メンバー'))
  }));
}

function parseMentionsFromText(text, chat) {
  const found = [];
  if (!text) return found;
  if (text.includes('@全員') || text.toLowerCase().includes('@everyone')) {
    found.push('@全員');
  }
  const members = getChatMemberList(chat);
  members.forEach((m) => {
    if (m.name && text.includes(`@${m.name}`)) {
      found.push(m.uid);
    }
  });
  return Array.from(new Set(found));
}

function formatInlineMarkdown(escapedLine, memberNames) {
  let s = escapedLine;
  // Inline code placeholders so formatting doesn't touch inside backticks
  const codeSlots = [];
  s = s.replace(/`([^`\n]+)`/g, (_, inner) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code class="v6-md-code">${inner}</code>`);
    return `\uE000C${idx}\uE001`;
  });

  // Auto-link URLs
  s = s.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="v6-msg-link">${url}</a>`;
  });

  // Spoiler ||text||
  s = s.replace(/\|\|([^|\n]+)\|\|/g, '<span class="v6-md-spoiler" role="button" tabindex="0" title="タップして表示">$1</span>');
  // Bold **text**
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  // Strikethrough ~~text~~
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  // Italic *text*
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Mentions
  s = s.replace(/(@全員|@everyone)/gi, '<span class="v6-mention-chip all">$1</span>');
  memberNames.forEach((name) => {
    const safe = escapeHtml(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!safe) return;
    const re = new RegExp(`@${safe}`, 'g');
    s = s.replace(re, `<span class="v6-mention-chip">@${escapeHtml(name)}</span>`);
  });

  // Restore inline code slots
  s = s.replace(/\uE000C(\d+)\uE001/g, (_, i) => codeSlots[Number(i)] || '');
  return s;
}

function renderFormattedMessageText(text, chat) {
  const memberNames = getChatMemberList(chat).map((m) => m.name).filter(Boolean);
  const lines = String(text || '').split(/\r?\n/);
  const parts = lines.map((rawLine) => {
    // Support both half-width space and Japanese full-width space after #
    const h1 = rawLine.match(/^#[\s\u3000]+(.+)$/);
    if (h1) return `<div class="v6-md-h1">${formatInlineMarkdown(escapeHtml(h1[1]), memberNames)}</div>`;

    const h2 = rawLine.match(/^##[\s\u3000]+(.+)$/);
    if (h2) return `<div class="v6-md-h2">${formatInlineMarkdown(escapeHtml(h2[1]), memberNames)}</div>`;

    const h3 = rawLine.match(/^###[\s\u3000]+(.+)$/);
    if (h3) return `<div class="v6-md-h3">${formatInlineMarkdown(escapeHtml(h3[1]), memberNames)}</div>`;

    const sub = rawLine.match(/^-#[\s\u3000]+(.+)$/);
    if (sub) return `<div class="v6-md-sub">${formatInlineMarkdown(escapeHtml(sub[1]), memberNames)}</div>`;

    const qt = rawLine.match(/^>[\s\u3000]?(.+)$/);
    if (qt) return `<div class="v6-md-quote">${formatInlineMarkdown(escapeHtml(qt[1]), memberNames)}</div>`;

    if (!rawLine.trim()) return '<div class="v6-md-spacer"></div>';
    return `<div class="v6-md-line">${formatInlineMarkdown(escapeHtml(rawLine), memberNames)}</div>`;
  });
  return parts.join('');
}

function getReadersForMessage(msg) {
  const myUid = getMyUid();
  if (!msg || !myUid || msg.deleted || msg.isBot) return [];
  const msgTs = Number(msg.createdAtMs || 0);
  if (!msgTs) return [];
  const chId = v6State.activeChannelId || 'general';
  const chat = getActiveChatObj();
  const namesMap = chat?.memberNames && typeof chat.memberNames === 'object' ? chat.memberNames : {};

  return v6State.readReceipts
    .filter((r) => {
      if (!r.uid || r.uid === myUid) return false;
      const chTs = Number(r.channelReads?.[chId] || 0);
      const fallbackTs = chId === 'general' ? Number(r.lastReadAtMs || 0) : 0;
      const readTs = Math.max(chTs, fallbackTs);
      return readTs >= msgTs;
    })
    .map((r) => ({
      uid: r.uid,
      name: String(namesMap[r.uid] || r.name || 'メンバー')
    }));
}

function publishMyChannelReadReceipt(force = false) {
  const uid = getMyUid();
  const chatId = v6State.activeChatId;
  const chId = v6State.activeChannelId || 'general';
  if (!uid || !chatId) return;

  const socialOpen = Boolean($('social-modal') && !$('social-modal').classList.contains('hidden'));
  const roomOpen = Boolean($('social-room-panel') && !$('social-room-panel').classList.contains('hidden'));
  if (!socialOpen || !roomOpen || document.visibilityState !== 'visible') return;

  const latestMsg = v6State.messages.length > 0 ? v6State.messages[v6State.messages.length - 1] : null;
  const latestTs = Number(latestMsg?.createdAtMs || 0);
  const key = `${chatId}:${chId}:${latestTs}`;
  if (!force && key === v6State.lastPublishedReadKey) return;
  v6State.lastPublishedReadKey = key;

  updateChannelReadReceipt(chatId, chId, uid, getMyName(), Math.max(Date.now(), latestTs));
}

function isMessageMentioningMe(msg) {
  const myUid = getMyUid();
  const myName = getMyName();
  if (!msg || !myUid) return false;
  if (Array.isArray(msg.mentions) && (msg.mentions.includes('@全員') || msg.mentions.includes(myUid))) {
    return true;
  }
  const txt = String(msg.text || '');
  if (txt.includes('@全員') || txt.toLowerCase().includes('@everyone')) return true;
  if (myName && txt.includes(`@${myName}`)) return true;
  return false;
}

/* ==================== Deck Import Proxy (Keep existing deck sharing 100% working) ==================== */
function triggerHiddenDeckImport(deckTitle, deckOrdinalIndex) {
  const origList = $('social-messages-list');
  if (!origList) {
    showToast('元の単語帳ボタンが見つかりません');
    return;
  }
  const btns = Array.from(origList.querySelectorAll('button')).filter((b) =>
    (b.textContent || '').includes('マイ単語帳に取り込む') || (b.textContent || '').includes('取り込む')
  );
  if (btns.length === 0) {
    showToast('単語帳の読み込み中です。少し待って再度お試しください');
    return;
  }
  // Try matching by deckTitle inside parent bubble first
  if (deckTitle) {
    const matched = btns.find((b) => {
      const box = b.closest('div');
      return box && (box.textContent || '').includes(deckTitle);
    });
    if (matched) {
      matched.click();
      return;
    }
  }
  const byIdx = btns[deckOrdinalIndex] || btns[btns.length - 1];
  if (byIdx) byIdx.click();
}

/* ==================== Channels UI ==================== */
function renderChannelBar() {
  const bar = $('v6-channel-bar');
  const listEl = $('v6-channel-list');
  const delBtn = $('btn-v6-del-channel');
  if (!bar || !listEl) return;

  listEl.innerHTML = '';
  const allChannels = [
    { id: 'general', name: '一般', type: 'text', createdBy: '' },
    ...v6State.channels
  ];

  allChannels.forEach((ch) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'v6-channel-pill' + (ch.id === v6State.activeChannelId ? ' active' : '');
    const icon = ch.type === 'announcement' ? '📢' : '#';
    btn.textContent = `${icon} ${ch.name}`;
    btn.title = ch.description || (ch.type === 'announcement' ? 'アナウンス（管理者のみ投稿可）' : ch.name);
    btn.addEventListener('click', () => switchChannel(ch.id));
    listEl.appendChild(btn);
  });

  const activeCh = getActiveChannelObj();
  const canDelete = activeCh.id !== 'general' && (!activeCh.createdBy || activeCh.createdBy === getMyUid());
  if (delBtn) delBtn.classList.toggle('hidden', !canDelete);

  updateComposerReadOnlyState();
  renderServerHub();
  renderCleanRoomHeader();
}

function updateComposerReadOnlyState() {
  const activeCh = getActiveChannelObj();
  const isAnnounce = activeCh.type === 'announcement';
  const myUid = getMyUid();
  const isCreator = !activeCh.createdBy || activeCh.createdBy === myUid;
  const readOnly = isAnnounce && !isCreator;

  const roBar = $('v6-channel-readonly-bar');
  const composer = document.querySelector('#social-room-panel .social-composer');
  const input = $('social-chat-input');
  const deckBtn = $('btn-chat-share-deck');

  if (roBar) roBar.classList.toggle('hidden', !readOnly);
  if (composer) composer.classList.toggle('v6-composer-locked', readOnly);

  if (deckBtn) {
    deckBtn.classList.add('hidden');
  }
  const trayDeckBtn = $('btn-v6-tray-deck');
  if (trayDeckBtn) {
    trayDeckBtn.disabled = activeCh.id !== 'general';
    trayDeckBtn.title = activeCh.id === 'general' ? '単語帳を共有' : '単語帳共有は #一般 で利用できます';
  }
  if (input && !v6State.editingMsg) {
    input.placeholder = activeCh.id === 'general'
      ? 'メッセージを送信'
      : `#${activeCh.name} へメッセージを送信`;
  }
}

function switchChannel(channelId) {
  const nextId = String(channelId || 'general');
  v6State.activeChannelId = nextId;
  clearReplyState();
  clearEditState();
  hideMentionPopup();
  renderChannelBar();
  startWatchingActiveChannelMessages();
}

/* ==================== Channel Messages Watching & Rendering ==================== */
function startWatchingActiveChannelMessages() {
  if (v6State.unsubMessages) {
    v6State.unsubMessages();
    v6State.unsubMessages = null;
  }
  v6State.messages = [];
  renderMessagesList();

  const chatId = v6State.activeChatId;
  if (!chatId) return;

  const origList = $('social-messages-list');
  const v6List = $('v6-channel-messages-list');
  if (origList) origList.classList.add('v6-orig-msgs-hidden');
  if (v6List) v6List.classList.remove('hidden');

  const chatObj = getActiveChatObj();
  const expectNonEmpty = v6State.activeChannelId === 'general' && Boolean(chatObj?.lastMessageText);
  v6State.unsubMessages = watchChannelMessages(
    chatId,
    v6State.activeChannelId,
    (list) => {
      v6State.messages = list;
      renderMessagesList();
      updatePinsBadge();
      publishMyChannelReadReceipt(false);
      if (v6State.threadOpen && v6State.threadParentMsg) {
        const updatedParent = list.find((m) => m.id === v6State.threadParentMsg.id);
        if (updatedParent) v6State.threadParentMsg = updatedParent;
      }
    },
    () => {
      // Fallback to original list if rules block subcollection
      if (v6State.activeChannelId === 'general') {
        if (origList) origList.classList.remove('v6-orig-msgs-hidden');
        if (v6List) v6List.classList.add('hidden');
      } else {
        if (v6List) {
          v6List.innerHTML = '<div class="v6-empty-msg">このチャンネルを読み込むには Firestore ルールに <code>chats/{chatId}/{subcollection=**}</code> の許可を追加してください。</div>';
        }
      }
    },
    { expectNonEmpty }
  );
}

function updatePinsBadge() {
  const pinned = v6State.messages.filter((m) => m.pinned && !m.deleted);
  const badge = $('v6-pins-count');
  const btn = $('btn-v6-pins');
  if (badge) {
    badge.textContent = String(pinned.length);
    badge.classList.toggle('hidden', pinned.length === 0);
  }
  if (btn) {
    btn.classList.toggle('has-pins', pinned.length > 0);
  }
  renderCleanRoomHeader();
}

function renderMessagesList() {
  const listEl = $('v6-channel-messages-list');
  if (!listEl) return;

  const wasNearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 120;
  const myUid = getMyUid();
  const chat = getActiveChatObj();
  const activeCh = getActiveChannelObj();

  listEl.innerHTML = '';

  if (v6State.messages.length === 0) {
    const icon = activeCh.type === 'announcement' ? '📢' : '#';
    listEl.innerHTML = `<div class="v6-empty-msg"><strong>${icon} ${escapeHtml(activeCh.name)}</strong><br>まだメッセージはありません</div>`;
    return;
  }

  let deckOrdinal = 0;
  let prevMsg = null;

  v6State.messages.forEach((msg) => {
    const isMe = Boolean(myUid && msg.senderId === myUid && !msg.isBot);
    const isMentioned = !isMe && !msg.deleted && isMessageMentioningMe(msg);
    const prof = msg.isBot
      ? { uid: '', mainName: msg.senderName || 'StudyLoop 自習室', subName: '', avatarUrl: '' }
      : resolveUserProfile(msg.senderId, {
          fallbackName: msg.senderName,
          fallbackAvatar: msg.senderAvatar,
          fallbackSubName: msg.senderSubName
        });

    const isGrouped = Boolean(
      prevMsg
      && !msg.isBot
      && !prevMsg.isBot
      && !msg.replyTo
      && !msg.pinned
      && !msg.deleted
      && !prevMsg.deleted
      && !v6State.selectShareMode
      && prevMsg.senderId
      && prevMsg.senderId === msg.senderId
      && Math.abs((msg.createdAtMs || 0) - (prevMsg.createdAtMs || 0)) < 4 * 60 * 1000
    );

    const row = document.createElement('div');
    row.className = 'v6-msg-row v6-discord-row'
      + (isMe ? ' is-me' : '')
      + (msg.isBot ? ' is-bot' : '')
      + (isMentioned ? ' is-mentioned' : '')
      + (msg.pinned && !msg.deleted ? ' is-pinned' : '')
      + (isGrouped ? ' is-grouped' : '');
    row.dataset.msgId = msg.id;

    // Reply quote header above avatar + content
    if (msg.replyTo && !msg.deleted) {
      const replyDiv = document.createElement('button');
      replyDiv.type = 'button';
      replyDiv.className = 'v6-reply-quote';
      const qTxt = msg.replyTo.text.startsWith('[GIF]') ? '🎞 GIF' : msg.replyTo.text;
      replyDiv.innerHTML = `<span class="v6-rq-arrow">↩</span><strong>${escapeHtml(msg.replyTo.senderName)}</strong><span class="v6-rq-text">${escapeHtml(qTxt)}</span>`;
      replyDiv.addEventListener('click', () => scrollToMessage(msg.replyTo.id));
      row.appendChild(replyDiv);
    }

    const gifUrl = !msg.deleted ? extractGifUrlFromText(msg.text) : '';
    const isDeckMsg = !msg.deleted && (msg.type === 'deck' || Boolean(msg.deck) || (Array.isArray(msg.decks) && msg.decks.length > 0));
    const msgImages = !msg.deleted && Array.isArray(msg.images) ? msg.images : [];
    const msgAttachments = !msg.deleted && Array.isArray(msg.attachments) ? msg.attachments : [];
    const hasRichMedia = msgImages.length > 0 || msgAttachments.length > 0;
    const isShareable = !msg.deleted && !isDeckMsg && !gifUrl && (hasRichMedia || Boolean(msg.text));

    // Selection checkbox when multi-select-to-shared mode is active
    if (v6State.selectShareMode && isShareable) {
      const isSelected = v6State.selectedMsgIds.has(msg.id);
      row.classList.add('v6-select-mode-row');
      if (isSelected) row.classList.add('v6-row-selected');
      const selPill = document.createElement('button');
      selPill.type = 'button';
      selPill.className = 'v6-select-check-pill' + (isSelected ? ' checked' : '');
      selPill.textContent = isSelected ? '☑ 選択中' : '☐ 共有へ選択';
      selPill.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSelectMsgForShare(msg.id);
      });
      row.appendChild(selPill);
    }

    // Discord 2-column line: [Avatar gutter] [Main column]
    const mainGrid = document.createElement('div');
    mainGrid.className = 'v6-discord-grid';

    const avatarCol = document.createElement('div');
    avatarCol.className = 'v6-avatar-col';
    if (isGrouped) {
      const miniTime = document.createElement('span');
      miniTime.className = 'v6-grouped-time';
      miniTime.textContent = formatMsgTime(msg.createdAtMs).slice(-5);
      avatarCol.appendChild(miniTime);
    } else {
      const avBtn = createAvatarButton({
        uid: msg.senderId,
        name: prof.mainName,
        avatarUrl: prof.avatarUrl,
        extraClass: 'v6-msg-avatar',
        isBot: msg.isBot,
        onClick: () => openUserProfile(msg.senderId, {
          fallbackName: prof.mainName,
          fallbackAvatar: prof.avatarUrl,
          fallbackSubName: prof.subName
        })
      });
      avatarCol.appendChild(avBtn);
    }
    mainGrid.appendChild(avatarCol);

    const contentCol = document.createElement('div');
    contentCol.className = 'v6-content-col';

    // Header (Main Name + Sub Name + Badges + Time) shown on non-grouped messages
    if (!isGrouped) {
      const meta = document.createElement('div');
      meta.className = 'v6-msg-meta';

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'v6-msg-sender-btn';
      nameBtn.textContent = prof.mainName;
      if (!msg.isBot && msg.senderId) {
        nameBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openUserProfile(msg.senderId, {
            fallbackName: prof.mainName,
            fallbackAvatar: prof.avatarUrl,
            fallbackSubName: prof.subName
          });
        });
      } else {
        nameBtn.disabled = true;
      }
      meta.appendChild(nameBtn);

      if (!msg.isBot && prof.subName) {
        const subSpan = document.createElement('span');
        subSpan.className = 'v6-msg-subname';
        subSpan.textContent = prof.subName;
        meta.appendChild(subSpan);
      }

      if (msg.isBot) {
        const botTag = document.createElement('span');
        botTag.className = 'v6-bot-badge';
        botTag.textContent = msg.botLabel || 'BOT';
        meta.appendChild(botTag);
      }
      if (msg.pinned && !msg.deleted) {
        const pinTag = document.createElement('span');
        pinTag.className = 'v6-pin-tag';
        pinTag.textContent = '📌 ピン留め';
        meta.appendChild(pinTag);
      }
      const timeSpan = document.createElement('span');
      timeSpan.className = 'v6-msg-time';
      timeSpan.textContent = formatMsgTime(msg.createdAtMs) + (msg.editedAtMs && !msg.deleted ? ' (編集済み)' : '');
      meta.appendChild(timeSpan);
      contentCol.appendChild(meta);
    }

    // Bubble / Content body
    const bubbleWrap = document.createElement('div');
    bubbleWrap.className = 'v6-msg-bubble-wrap';

    const bubble = document.createElement('div');
    bubble.className = 'v6-msg-bubble';

    if (msg.deleted) {
      bubble.classList.add('is-deleted');
      bubble.textContent = 'このメッセージは削除されました';
    } else if (gifUrl) {
      bubble.classList.add('is-gif');
      const card = document.createElement('div');
      card.className = 'v5-msg-gif-card';
      const img = document.createElement('img');
      img.src = gifUrl;
      img.alt = 'GIF';
      img.loading = 'lazy';
      img.addEventListener('click', () => getBridge().openLightbox?.(gifUrl));

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      const fav = Boolean(getBridge().isGifFavorited?.(gifUrl));
      starBtn.className = 'v5-msg-gif-star' + (fav ? ' is-fav' : '');
      starBtn.textContent = fav ? '★' : '☆';
      starBtn.title = fav ? 'マイGIF保存済み' : 'マイGIFに保存';
      starBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const res = await getBridge().togglePersonalGifFavorite?.({ url: gifUrl, title: 'チャットから保存' });
        if (res) {
          starBtn.classList.toggle('is-fav', res.saved);
          starBtn.textContent = res.saved ? '★' : '☆';
          showToast(res.saved ? 'マイGIFに保存しました ★' : 'マイGIFから削除しました');
        }
      });

      card.appendChild(img);
      card.appendChild(starBtn);
      bubble.appendChild(card);
    } else if (isDeckMsg) {
      const thisOrdinal = deckOrdinal++;
      bubble.classList.add('is-deck');
      const dTitle = msg.deckTitle || msg.text || '共有単語帳';
      const dCount = msg.deckCount ? `（${msg.deckCount}問）` : '';
      const info = document.createElement('div');
      info.className = 'v6-deck-card-title';
      info.textContent = `📚 ${dTitle}${dCount}`;
      const impBtn = document.createElement('button');
      impBtn.type = 'button';
      impBtn.className = 'solid-action-btn primary v6-deck-import-btn';
      impBtn.textContent = 'マイ単語帳に取り込む';
      impBtn.addEventListener('click', () => triggerHiddenDeckImport(msg.deckTitle, thisOrdinal));
      bubble.appendChild(info);
      bubble.appendChild(impBtn);
    } else if (hasRichMedia) {
      bubble.classList.add('is-media');
      if (msg.text) {
        const cap = document.createElement('div');
        cap.className = 'v6-media-caption';
        cap.innerHTML = renderFormattedMessageText(msg.text, chat);
        bubble.appendChild(cap);
      }

      if (msgImages.length > 0) {
        const gallery = document.createElement('div');
        gallery.className = 'v6-chat-img-grid' + (msgImages.length === 1 ? ' single' : '');
        msgImages.forEach((url) => {
          const imgBtn = document.createElement('button');
          imgBtn.type = 'button';
          imgBtn.className = 'v6-chat-img-item';
          const im = document.createElement('img');
          im.src = url;
          im.alt = '添付写真';
          im.loading = 'lazy';
          imgBtn.appendChild(im);
          imgBtn.addEventListener('click', () => {
            if (v6State.selectShareMode) {
              toggleSelectMsgForShare(msg.id);
            } else {
              getBridge().openLightbox?.(url);
            }
          });
          gallery.appendChild(imgBtn);
        });
        bubble.appendChild(gallery);

        const imgFoot = document.createElement('div');
        imgFoot.className = 'v6-media-foot';
        const saveImgBtn = document.createElement('button');
        saveImgBtn.type = 'button';
        saveImgBtn.className = 'mini-link-btn v6-to-shared-pill';
        saveImgBtn.textContent = '📁 共有ファイルへ飛ばす';
        saveImgBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openSendToSharedModal([msg]);
        });
        imgFoot.appendChild(saveImgBtn);
        bubble.appendChild(imgFoot);
      }

      if (msgAttachments.length > 0) {
        const attList = document.createElement('div');
        attList.className = 'v6-chat-att-list';
        msgAttachments.forEach((att) => {
          const meta = getAttachmentMetaIcon(att.name, att.mimeType);
          const card = document.createElement('div');
          card.className = 'v6-chat-att-card';
          card.innerHTML = `
            <div class="v6-chat-att-top">
              <span class="v6-chat-att-ic">${meta.icon}</span>
              <div class="v6-chat-att-info">
                <div class="v6-chat-att-name">${escapeHtml(att.name)}</div>
                <div class="v6-chat-att-sub">${escapeHtml(meta.badge)} ・ ${escapeHtml(formatFileSize(att.size))}</div>
              </div>
            </div>
            <div class="v6-chat-att-btns">
              <button type="button" class="mini-link-btn primary-pill" data-act="open">👁 開く</button>
              <button type="button" class="mini-link-btn" data-act="dl">⬇ 保存</button>
              <button type="button" class="mini-link-btn v6-to-shared-pill" data-act="share">📁 共有へ</button>
            </div>
          `;
          card.querySelector('[data-act="open"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            getBridge().openAttachmentPreview?.(att);
          });
          card.querySelector('[data-act="dl"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            getBridge().triggerAttachmentDownload?.(att);
          });
          card.querySelector('[data-act="share"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            openSendToSharedModal([{ ...msg, attachments: [att], images: [] }]);
          });
          attList.appendChild(card);
        });
        bubble.appendChild(attList);
      }
    } else {
      if (msg.threadTitle) {
        const tBadge = document.createElement('div');
        tBadge.className = 'v6-thread-starter-tag';
        tBadge.textContent = `🧵 スレッド: ${msg.threadTitle}`;
        bubble.appendChild(tBadge);
      }
      const txtBox = document.createElement('div');
      txtBox.className = 'v6-msg-rich-text';
      txtBox.innerHTML = renderFormattedMessageText(msg.text, chat);
      if (isGrouped && msg.editedAtMs && !msg.deleted) {
        const ed = document.createElement('span');
        ed.className = 'v6-inline-edited';
        ed.textContent = ' (編集済み)';
        txtBox.appendChild(ed);
      }
      bubble.appendChild(txtBox);
    }

    bubbleWrap.appendChild(bubble);

    // Read receipt indicator for my own messages (DM: 既読 / Group: 既読 N)
    if (isMe && !msg.deleted) {
      const readers = getReadersForMessage(msg);
      if (readers.length > 0) {
        const readBtn = document.createElement('button');
        readBtn.type = 'button';
        readBtn.className = 'v6-read-receipt-btn';
        readBtn.textContent = chat?.type === 'group' ? `✓ 既読 ${readers.length}` : '✓ 既読';
        readBtn.title = `既読: ${readers.map((r) => r.name).join('・')}`;
        readBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const listStr = readers.map((r) => r.name).join('、');
          showToast(`👀 既読 (${readers.length}人): ${listStr}`);
        });
        bubbleWrap.appendChild(readBtn);
      }
    }

    if (!msg.deleted) {
      row.classList.add('v6-pressable');
      attachMessageLongPress(bubble, row, () => {
        if (v6State.selectShareMode && isShareable) {
          toggleSelectMsgForShare(msg.id);
          return;
        }
        openMessageActionSheet({
          mode: 'channel',
          msg,
          isMe,
          isDeckMsg,
          gifUrl
        });
      });
    }

    contentCol.appendChild(bubbleWrap);

    // Reactions row
    const reactionKeys = Object.keys(msg.reactions || {});
    if (reactionKeys.length > 0 && !msg.deleted) {
      const rxRow = document.createElement('div');
      rxRow.className = 'v6-reactions-row';
      reactionKeys.forEach((emoji) => {
        const uids = msg.reactions[emoji] || [];
        if (uids.length === 0) return;
        const pill = document.createElement('button');
        pill.type = 'button';
        const reacted = Boolean(myUid && uids.includes(myUid));
        pill.className = 'v6-reaction-pill' + (reacted ? ' active' : '');
        pill.textContent = `${emoji} ${uids.length}`;
        pill.addEventListener('click', () => {
          toggleMessageReaction(v6State.activeChatId, v6State.activeChannelId, msg.id, emoji, myUid, msg.reactions);
        });
        rxRow.appendChild(pill);
      });
      contentCol.appendChild(rxRow);
    }

    // Thread badge
    if (msg.threadCount > 0 && !msg.deleted) {
      const thBtn = document.createElement('button');
      thBtn.type = 'button';
      thBtn.className = 'v6-thread-badge-btn';
      thBtn.textContent = `🧵 ${msg.threadCount}件の返信を表示`;
      thBtn.addEventListener('click', () => openThreadModal(msg));
      contentCol.appendChild(thBtn);
    }

    mainGrid.appendChild(contentCol);
    row.appendChild(mainGrid);
    listEl.appendChild(row);
    prevMsg = msg;
  });

  if (wasNearBottom) {
    requestAnimationFrame(() => {
      listEl.scrollTop = listEl.scrollHeight;
    });
  }
}

function makeActionBtn(label, title, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'v6-msg-act-btn';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}


let suppressClickUntil = 0;

function attachMessageLongPress(targetEl, highlightEl, onTrigger) {
  if (!targetEl || typeof onTrigger !== 'function') return;
  let timer = null;
  let startX = 0;
  let startY = 0;
  let triggered = false;

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    highlightEl?.classList.remove('v6-msg-pressing');
  };

  targetEl.addEventListener('touchstart', (e) => {
    if (e.target.closest('button, a, input, select')) return;
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    triggered = false;
    highlightEl?.classList.add('v6-msg-pressing');
    timer = setTimeout(() => {
      timer = null;
      triggered = true;
      suppressClickUntil = Date.now() + 450;
      highlightEl?.classList.remove('v6-msg-pressing');
      try { navigator.vibrate?.(15); } catch (_) {}
      onTrigger();
    }, 380);
  }, { passive: true });

  targetEl.addEventListener('touchmove', (e) => {
    if (!timer || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10) {
      cancel();
    }
  }, { passive: true });

  targetEl.addEventListener('touchend', () => {
    cancel();
  }, { passive: true });

  targetEl.addEventListener('touchcancel', cancel, { passive: true });

  // Prevent accidental click on GIF/link right after long-press
  targetEl.addEventListener('click', (e) => {
    if (triggered || Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      triggered = false;
    }
  }, true);

  // Desktop / trackpad right-click (and iPad secondary click)
  targetEl.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input, textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
    onTrigger();
  });

  // Mouse long-press fallback on desktop
  targetEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button, a, input, select')) return;
    startX = e.clientX;
    startY = e.clientY;
    triggered = false;
    timer = setTimeout(() => {
      timer = null;
      triggered = true;
      suppressClickUntil = Date.now() + 400;
      onTrigger();
    }, 460);
  });

  targetEl.addEventListener('mousemove', (e) => {
    if (!timer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) cancel();
  });

  targetEl.addEventListener('mouseup', cancel);
  targetEl.addEventListener('mouseleave', cancel);
}

function closeMessageActionSheet() {
  $('v6-msg-sheet')?.classList.add('hidden');
  $('v6-sheet-more-emojis')?.classList.add('hidden');
}

function openMessageActionSheet({ mode = 'channel', msg, isMe = false, isDeckMsg = false, gifUrl = '' }) {
  const modal = $('v6-msg-sheet');
  const prevEl = $('v6-sheet-preview');
  const rxRow = $('v6-sheet-quick-rx');
  const moreBox = $('v6-sheet-more-emojis');
  const moreGrid = $('v6-sheet-more-grid');
  const listEl = $('v6-sheet-actions-list');
  if (!modal || !rxRow || !listEl || !msg) return;

  const uid = getMyUid();

  // Preview header
  if (prevEl) {
    const snippet = gifUrl
      ? '🎞 GIF画像'
      : (isDeckMsg
          ? `📚 ${msg.deckTitle || '共有単語帳'}`
          : (Array.isArray(msg.attachments) && msg.attachments.length > 0
              ? `📎 ${msg.attachments[0].name}`
              : (Array.isArray(msg.images) && msg.images.length > 0
                  ? `📷 写真 (${msg.images.length}枚)`
                  : String(msg.text || '').slice(0, 70))));
    prevEl.innerHTML = `<strong>${escapeHtml(msg.senderName || 'ユーザー')}</strong><span>${escapeHtml(snippet)}</span>`;
  }

  // Quick emoji bar (top 6 + expand button)
  const applyEmoji = async (emoji) => {
    const clean = String(emoji || '').trim().slice(0, 8);
    closeMessageActionSheet();
    if (!clean || !uid || !v6State.activeChatId) return;
    try {
      if (mode === 'thread' && v6State.threadParentMsg) {
        await toggleThreadReaction(v6State.activeChatId, v6State.threadParentMsg.id, msg.id, clean, uid, msg.reactions || {});
      } else {
        await toggleMessageReaction(v6State.activeChatId, v6State.activeChannelId, msg.id, clean, uid, msg.reactions || {});
      }
    } catch (_) {
      showToast('リアクションの更新に失敗しました');
    }
  };

  rxRow.innerHTML = '';
  QUICK_REACTIONS.slice(0, 6).forEach((emoji) => {
    const b = document.createElement('button');
    b.type = 'button';
    const reacted = Boolean(uid && Array.isArray(msg.reactions?.[emoji]) && msg.reactions[emoji].includes(uid));
    b.className = 'v6-sheet-rx-btn' + (reacted ? ' active' : '');
    b.textContent = emoji;
    b.addEventListener('click', () => applyEmoji(emoji));
    rxRow.appendChild(b);
  });

  const plusBtn = document.createElement('button');
  plusBtn.type = 'button';
  plusBtn.className = 'v6-sheet-rx-btn v6-sheet-rx-more';
  plusBtn.textContent = '＋';
  plusBtn.title = '他の絵文字';
  plusBtn.addEventListener('click', () => {
    moreBox?.classList.toggle('hidden');
  });
  rxRow.appendChild(plusBtn);

  // Expanded emojis + custom input
  if (moreBox) moreBox.classList.add('hidden');
  if (moreGrid) {
    moreGrid.innerHTML = '';
    const extraEmojis = [...QUICK_REACTIONS.slice(6), '🙏', '😭', '✨', '👌', '🤝', '😮', '🤔', '💯', '🚀', '📚', '✏️', '☕'];
    Array.from(new Set(extraEmojis)).forEach((emoji) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'v6-sheet-rx-btn';
      b.textContent = emoji;
      b.addEventListener('click', () => applyEmoji(emoji));
      moreGrid.appendChild(b);
    });
  }

  const customInput = $('input-v6-sheet-emoji');
  const customBtn = $('btn-v6-sheet-emoji-ok');
  if (customInput) customInput.value = '';
  if (customBtn) {
    customBtn.onclick = () => {
      const v = (customInput?.value || '').trim();
      if (v) applyEmoji(v);
    };
  }

  // Action rows (Discord style)
  listEl.innerHTML = '';
  const addSheetItem = (icon, label, onClick, { danger = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'v6-sheet-item' + (danger ? ' is-danger' : '');
    btn.innerHTML = `<span class="v6-sheet-item-ic">${icon}</span><span class="v6-sheet-item-lbl">${escapeHtml(label)}</span>`;
    btn.addEventListener('click', () => {
      closeMessageActionSheet();
      onClick();
    });
    listEl.appendChild(btn);
  };

  if (mode === 'channel') {
    addSheetItem('↩', '返信する', () => startReplyTo(msg));
    const thLabel = msg.threadCount > 0 ? `スレッドを開く（${msg.threadCount}件）` : 'スレッドを作成・開く';
    addSheetItem('🧵', thLabel, () => openThreadModal(msg));
    addSheetItem('📌', msg.pinned ? 'ピン留めを解除' : 'メッセージをピン留め', async () => {
      await toggleMessagePin(v6State.activeChatId, v6State.activeChannelId, msg.id, !msg.pinned, getMyName());
      showToast(msg.pinned ? 'ピン留めを解除しました' : 'メッセージをピン留めしました 📌');
    });
  }

  const msgHasMedia = (Array.isArray(msg.images) && msg.images.length > 0) || (Array.isArray(msg.attachments) && msg.attachments.length > 0);
  if (mode === 'channel' && !isDeckMsg && !gifUrl && (msgHasMedia || msg.text)) {
    addSheetItem('📁', '共有ファイルへ飛ばす', () => openSendToSharedModal([msg]));
    addSheetItem('☑️', '複数選んで共有ファイルへ', () => enterSelectShareMode(msg.id));
  }

  if (!isDeckMsg && !gifUrl && msg.text) {
    addSheetItem('📋', 'テキストをコピー', async () => {
      try {
        await navigator.clipboard.writeText(msg.text);
        showToast('テキストをコピーしました');
      } catch (_) {
        showToast('コピーできませんでした');
      }
    });
  }

  if (mode === 'channel' && isMe && !isDeckMsg && !gifUrl && (!msgHasMedia || msg.text)) {
    addSheetItem('✏️', 'メッセージを編集', () => startEditMessage(msg));
  }

  if (mode === 'channel' && (isMe || msg.isBot)) {
    addSheetItem('🗑', 'メッセージを削除', async () => {
      const ok = await showConfirm('メッセージを削除', 'このメッセージを削除しますか？');
      if (!ok) return;
      await deleteChannelMessage(v6State.activeChatId, v6State.activeChannelId, msg.id);
    }, { danger: true });
  } else if (mode === 'thread' && isMe && v6State.threadParentMsg) {
    addSheetItem('🗑', '返信を削除', async () => {
      await deleteThreadMessage(v6State.activeChatId, v6State.activeChannelId, v6State.threadParentMsg.id, msg.id);
    }, { danger: true });
  }

  modal.classList.remove('hidden');
}

function scrollToMessage(msgId) {
  if (!msgId) return;
  const el = $('v6-channel-messages-list')?.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`);
  if (!el) {
    showToast('該当メッセージは表示範囲外です');
    return;
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('v6-msg-flash');
  setTimeout(() => el.classList.remove('v6-msg-flash'), 1600);
}

/* ==================== Reply & Edit Composer State ==================== */
function startReplyTo(msg) {
  clearEditState();
  v6State.replyTo = {
    id: msg.id,
    senderName: msg.senderName,
    text: msg.text || '（添付）'
  };
  const bar = $('v6-reply-bar');
  const prev = $('v6-reply-preview');
  if (prev) {
    const shortTxt = v6State.replyTo.text.startsWith('[GIF]') ? '🎞 GIF' : v6State.replyTo.text.slice(0, 60);
    prev.textContent = `↩ ${v6State.replyTo.senderName} に返信: ${shortTxt}`;
  }
  bar?.classList.remove('hidden');
  $('social-chat-input')?.focus();
}

function clearReplyState() {
  v6State.replyTo = null;
  $('v6-reply-bar')?.classList.add('hidden');
}

function startEditMessage(msg) {
  clearReplyState();
  v6State.editingMsg = { id: msg.id, text: msg.text };
  $('v6-edit-bar')?.classList.remove('hidden');
  const input = $('social-chat-input');
  if (input) {
    input.value = msg.text;
    input.focus();
  }
}

function clearEditState() {
  v6State.editingMsg = null;
  $('v6-edit-bar')?.classList.add('hidden');
}

/* ==================== Send / Edit Interceptor ==================== */
async function handleV6ComposerSend() {
  const input = $('social-chat-input');
  const txt = (input?.value || '').trim();
  const chatId = v6State.activeChatId;
  const uid = getMyUid();
  if (!txt || !chatId || !uid) return;

  const activeCh = getActiveChannelObj();
  if (activeCh.type === 'announcement' && activeCh.createdBy && activeCh.createdBy !== uid) {
    showToast('アナウンスチャンネルは作成者のみ投稿できます');
    return;
  }

  // Edit mode
  if (v6State.editingMsg) {
    const targetId = v6State.editingMsg.id;
    clearEditState();
    input.value = '';
    try {
      await editChannelMessage(chatId, v6State.activeChannelId, targetId, txt);
      showToast('メッセージを編集しました');
    } catch (err) {
      showToast('編集に失敗しました');
    }
    return;
  }

  // New message
  const chat = getActiveChatObj();
  const senderName = getMyName();
  const replyPayload = v6State.replyTo ? { ...v6State.replyTo } : null;
  const mentions = parseMentionsFromText(txt, chat);

  input.value = '';
  if (input.tagName === 'TEXTAREA') input.style.height = '38px';
  clearReplyState();
  hideMentionPopup();

  try {
    await sendChannelMessage({
      chatId,
      channelId: v6State.activeChannelId,
      channelName: activeCh.name,
      senderId: uid,
      senderName,
      senderSubName: getMySubName(),
      senderAvatar: getMyAvatarUrl(),
      text: txt,
      replyTo: replyPayload,
      mentions
    });

    if (chat) {
      getBridge().sendPushToChatMembers?.({
        chat,
        senderUid: uid,
        senderName,
        text: activeCh.id !== 'general' ? `[#${activeCh.name}] ${txt}` : txt
      });
    }
  } catch (err) {
    input.value = txt;
    showAlert('送信エラー', err?.message || 'メッセージの送信に失敗しました');
  }
}

/* ==================== Mention Autocomplete ==================== */
function hideMentionPopup() {
  $('v6-mention-popup')?.classList.add('hidden');
}

function updateMentionPopup() {
  const input = $('social-chat-input');
  const popup = $('v6-mention-popup');
  if (!input || !popup) return;

  const val = input.value || '';
  const cursor = input.selectionStart ?? val.length;
  const before = val.slice(0, cursor);
  const m = before.match(/(?:^|\s)@([^\s@]{0,20})$/);
  if (!m) {
    hideMentionPopup();
    return;
  }

  const query = m[1].toLowerCase();
  const chat = getActiveChatObj();
  const candidates = [];
  if (chat?.type === 'group') {
    candidates.push({ label: '@全員', desc: 'グループ全員に通知', insert: '@全員 ' });
  }
  getChatMemberList(chat).forEach((mem) => {
    if (mem.uid === getMyUid()) return;
    candidates.push({ label: `@${mem.name}`, desc: 'メンバー', insert: `@${mem.name} ` });
  });

  const filtered = candidates.filter((c) => !query || c.label.toLowerCase().includes(query));
  if (filtered.length === 0) {
    hideMentionPopup();
    return;
  }

  popup.innerHTML = '';
  filtered.slice(0, 8).forEach((cand) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'v6-mention-item';
    item.innerHTML = `<strong>${escapeHtml(cand.label)}</strong><span>${escapeHtml(cand.desc)}</span>`;
    item.addEventListener('click', () => {
      const startIdx = before.lastIndexOf('@');
      const nextVal = val.slice(0, startIdx) + cand.insert + val.slice(cursor);
      input.value = nextVal;
      const newPos = startIdx + cand.insert.length;
      input.focus();
      input.setSelectionRange(newPos, newPos);
      hideMentionPopup();
    });
    popup.appendChild(item);
  });
  popup.classList.remove('hidden');
}

/* ==================== Reaction Popover ==================== */
function openReactionPopover(anchorEl, target) {
  const pop = $('v6-reaction-popover');
  if (!pop) return;
  v6State.reactionTarget = target;

  const row = pop.querySelector('.v6-rx-quick-row');
  if (row) {
    row.innerHTML = '';
    QUICK_REACTIONS.forEach((emoji) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'v6-rx-pick-btn';
      b.textContent = emoji;
      b.addEventListener('click', () => applyPickedReaction(emoji));
      row.appendChild(b);
    });
  }

  pop.classList.remove('hidden');
  const rect = anchorEl.getBoundingClientRect();
  const popW = Math.min(300, window.innerWidth - 20);
  let left = Math.max(10, Math.min(rect.left - popW / 2 + rect.width / 2, window.innerWidth - popW - 10));
  let top = rect.top - 96;
  if (top < 12) top = rect.bottom + 8;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function closeReactionPopover() {
  $('v6-reaction-popover')?.classList.add('hidden');
  v6State.reactionTarget = null;
}

async function applyPickedReaction(emoji) {
  const clean = String(emoji || '').trim().slice(0, 8);
  const t = v6State.reactionTarget;
  const uid = getMyUid();
  closeReactionPopover();
  if (!clean || !t || !uid || !v6State.activeChatId) return;

  try {
    if (t.mode === 'thread' && v6State.threadParentMsg) {
      await toggleThreadReaction(v6State.activeChatId, v6State.threadParentMsg.id, t.msgId, clean, uid, t.currentReactions);
    } else {
      await toggleMessageReaction(v6State.activeChatId, v6State.activeChannelId, t.msgId, clean, uid, t.currentReactions);
    }
  } catch (_) {
    showToast('リアクションの更新に失敗しました');
  }
}

/* ==================== Pinned Messages Modal ==================== */
function openPinsModal() {
  const modal = $('v6-pins-modal');
  const listEl = $('v6-pins-list');
  if (!modal || !listEl) return;

  const pinned = v6State.messages.filter((m) => m.pinned && !m.deleted).slice().reverse();
  listEl.innerHTML = '';

  if (pinned.length === 0) {
    listEl.innerHTML = '<div class="v6-empty-msg">ピン留めはありません</div>';
  } else {
    pinned.forEach((m) => {
      const card = document.createElement('div');
      card.className = 'v6-pin-card';
      const bodyTxt = m.text.startsWith('[GIF]') ? '🎞 GIF画像' : m.text;
      card.innerHTML = `
        <div class="v6-pin-card-head">
          <strong>${escapeHtml(m.senderName)}</strong>
          <span>${escapeHtml(formatMsgTime(m.createdAtMs))}</span>
        </div>
        <div class="v6-pin-card-body">${escapeHtml(bodyTxt)}</div>
      `;
      const foot = document.createElement('div');
      foot.className = 'v6-pin-card-actions';

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'mini-link-btn primary-pill';
      jumpBtn.textContent = 'メッセージへ移動';
      jumpBtn.addEventListener('click', () => {
        modal.classList.add('hidden');
        scrollToMessage(m.id);
      });

      const unpinBtn = document.createElement('button');
      unpinBtn.type = 'button';
      unpinBtn.className = 'mini-link-btn danger-link';
      unpinBtn.textContent = 'ピン解除';
      unpinBtn.addEventListener('click', async () => {
        await toggleMessagePin(v6State.activeChatId, v6State.activeChannelId, m.id, false, '');
        card.remove();
        showToast('ピン留めを解除しました');
      });

      foot.appendChild(jumpBtn);
      foot.appendChild(unpinBtn);
      card.appendChild(foot);
      listEl.appendChild(card);
    });
  }

  modal.classList.remove('hidden');
}

/* ==================== Thread Modal ==================== */
function openThreadModal(parentMsg) {
  const modal = $('v6-thread-modal');
  const parentBox = $('v6-thread-parent');
  if (!modal || !parentMsg || !v6State.activeChatId) return;

  if (v6State.unsubThread) {
    v6State.unsubThread();
    v6State.unsubThread = null;
  }

  v6State.threadOpen = true;
  v6State.threadParentMsg = parentMsg;
  v6State.threadMessages = [];

  if (parentBox) {
    const preview = parentMsg.text.startsWith('[GIF]') ? '🎞 GIF画像' : parentMsg.text;
    parentBox.innerHTML = `
      <div class="v6-thread-parent-meta"><strong>${escapeHtml(parentMsg.senderName)}</strong> <span>${escapeHtml(formatMsgTime(parentMsg.createdAtMs))}</span></div>
      <div class="v6-thread-parent-text">${escapeHtml(preview)}</div>
    `;
  }

  renderThreadMessages();
  modal.classList.remove('hidden');

  v6State.unsubThread = watchThreadMessages(
    v6State.activeChatId,
    parentMsg.id,
    (list) => {
      v6State.threadMessages = list;
      renderThreadMessages();
    },
    () => {
      if ($('v6-thread-messages')) {
        $('v6-thread-messages').innerHTML = '<div class="v6-empty-msg">スレッドの読み込み権限がありません（Firestoreルールを確認してください）。</div>';
      }
    }
  );
}

function closeThreadModal() {
  $('v6-thread-modal')?.classList.add('hidden');
  v6State.threadOpen = false;
  v6State.threadParentMsg = null;
  if (v6State.unsubThread) {
    v6State.unsubThread();
    v6State.unsubThread = null;
  }
}

function renderThreadMessages() {
  const listEl = $('v6-thread-messages');
  if (!listEl) return;
  const myUid = getMyUid();
  const chat = getActiveChatObj();
  listEl.innerHTML = '';

  if (v6State.threadMessages.length === 0) {
    listEl.innerHTML = '<div class="v6-empty-msg">まだ返信はありません</div>';
    return;
  }

  v6State.threadMessages.forEach((tm) => {
    const isMe = Boolean(myUid && tm.senderId === myUid);
    const prof = resolveUserProfile(tm.senderId, {
      fallbackName: tm.senderName,
      fallbackAvatar: tm.senderAvatar,
      fallbackSubName: tm.senderSubName
    });
    const item = document.createElement('div');
    item.className = 'v6-thread-item v6-discord-row' + (isMe ? ' is-me' : '');

    const grid = document.createElement('div');
    grid.className = 'v6-discord-grid';

    const avCol = document.createElement('div');
    avCol.className = 'v6-avatar-col';
    avCol.appendChild(createAvatarButton({
      uid: tm.senderId,
      name: prof.mainName,
      avatarUrl: prof.avatarUrl,
      extraClass: 'v6-msg-avatar',
      onClick: () => openUserProfile(tm.senderId, { fallbackName: prof.mainName, fallbackAvatar: prof.avatarUrl, fallbackSubName: prof.subName })
    }));
    grid.appendChild(avCol);

    const col = document.createElement('div');
    col.className = 'v6-content-col';

    const head = document.createElement('div');
    head.className = 'v6-msg-meta';
    const nb = document.createElement('button');
    nb.type = 'button';
    nb.className = 'v6-msg-sender-btn';
    nb.textContent = prof.mainName;
    nb.addEventListener('click', (e) => {
      e.stopPropagation();
      openUserProfile(tm.senderId, { fallbackName: prof.mainName, fallbackAvatar: prof.avatarUrl, fallbackSubName: prof.subName });
    });
    head.appendChild(nb);
    if (prof.subName) {
      const ss = document.createElement('span');
      ss.className = 'v6-msg-subname';
      ss.textContent = prof.subName;
      head.appendChild(ss);
    }
    const ts = document.createElement('span');
    ts.className = 'v6-msg-time';
    ts.textContent = formatMsgTime(tm.createdAtMs);
    head.appendChild(ts);
    col.appendChild(head);

    const body = document.createElement('div');
    body.className = 'v6-msg-bubble' + (tm.deleted ? ' is-deleted' : '');
    if (tm.deleted) {
      body.textContent = 'この返信は削除されました';
    } else {
      body.innerHTML = renderFormattedMessageText(tm.text, chat);
    }
    col.appendChild(body);
    grid.appendChild(col);
    item.appendChild(grid);

    if (!tm.deleted) {
      item.classList.add('v6-pressable');
      attachMessageLongPress(body, item, () => {
        openMessageActionSheet({
          mode: 'thread',
          msg: tm,
          isMe,
          isDeckMsg: false,
          gifUrl: ''
        });
      });

      const rKeys = Object.keys(tm.reactions || {});
      if (rKeys.length > 0) {
        const rxRow = document.createElement('div');
        rxRow.className = 'v6-reactions-row';
        rKeys.forEach((em) => {
          const uids = tm.reactions[em] || [];
          if (!uids.length) return;
          const p = document.createElement('button');
          p.type = 'button';
          p.className = 'v6-reaction-pill' + (uids.includes(myUid) ? ' active' : '');
          p.textContent = `${em} ${uids.length}`;
          p.addEventListener('click', () => {
            toggleThreadReaction(v6State.activeChatId, v6State.threadParentMsg.id, tm.id, em, myUid, tm.reactions);
          });
          rxRow.appendChild(p);
        });
        item.appendChild(rxRow);
      }
    }

    listEl.appendChild(item);
  });

  requestAnimationFrame(() => {
    listEl.scrollTop = listEl.scrollHeight;
  });
}

async function handleSendThreadMessage() {
  const input = $('input-v6-thread-msg');
  const txt = (input?.value || '').trim();
  const uid = getMyUid();
  if (!txt || !uid || !v6State.activeChatId || !v6State.threadParentMsg) return;
  input.value = '';
  try {
    await sendThreadMessage({
      chatId: v6State.activeChatId,
      channelId: v6State.activeChannelId,
      parentMsgId: v6State.threadParentMsg.id,
      senderId: uid,
      senderName: getMyName(),
      senderSubName: getMySubName(),
      senderAvatar: getMyAvatarUrl(),
      text: txt
    });
  } catch (err) {
    input.value = txt;
    showAlert('スレッド送信エラー', err?.message || '送信に失敗しました');
  }
}

/* ==================== Channel Creation Modal ==================== */
function openChannelCreateModal() {
  const modal = $('v6-channel-modal');
  const presetsEl = $('v6-channel-presets');
  if (!modal) return;
  if ($('input-v6-channel-name')) $('input-v6-channel-name').value = '';
  if ($('input-v6-channel-desc')) $('input-v6-channel-desc').value = '';
  if ($('opt-v6-channel-announce')) $('opt-v6-channel-announce').checked = false;

  if (presetsEl && presetsEl.children.length === 0) {
    CHANNEL_PRESETS.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-link-btn';
      b.textContent = `${p.type === 'announcement' ? '📢' : '#'} ${p.name}`;
      b.addEventListener('click', () => {
        if ($('input-v6-channel-name')) $('input-v6-channel-name').value = p.name;
        if ($('input-v6-channel-desc')) $('input-v6-channel-desc').value = p.desc;
        if ($('opt-v6-channel-announce')) $('opt-v6-channel-announce').checked = p.type === 'announcement';
      });
      presetsEl.appendChild(b);
    });
  }
  modal.classList.remove('hidden');
}

/* ==================== Real-time Activity Presence & Custom Status ==================== */
function detectCurrentActivity() {
  const studyView = $('view-study');
  const studyVisible = Boolean(studyView && !studyView.classList.contains('hidden'));
  const toggleText = ($('btn-focus-toggle')?.textContent || '').trim();
  const timerRunning = toggleText.includes('停止') || toggleText.includes('一時');
  const phase = ($('focus-phase-pill')?.textContent || '').trim();
  const clock = ($('focus-clock-display')?.textContent || '').trim();

  if (timerRunning) {
    if (phase.includes('休憩')) {
      return { activityType: 'break', activityText: `☕ 休憩中 (${clock})` };
    }
    return { activityType: 'focus', activityText: `🔥 集中中 (${clock})` };
  }

  if (studyVisible) {
    const deckTitle = ($('deck-view-title')?.textContent || $('study-deck-title')?.textContent || '').trim();
    const label = deckTitle && deckTitle !== '単語帳' ? `📖 ${deckTitle.slice(0, 14)} を暗記中` : '📖 単語帳を学習中';
    return { activityType: 'study', activityText: label };
  }

  if (v6State.voiceActive) {
    return { activityType: 'voice', activityText: '🎙 自習通話に参加中' };
  }

  const noisePlaying = ($('noise-status-badge')?.textContent || '').includes('再生');
  const embedOpen = Boolean($('embed-player-card') && !$('embed-player-card').classList.contains('hidden'));
  if (noisePlaying || embedOpen) {
    return { activityType: 'bgm', activityText: '🎵 BGMで作業中' };
  }

  return { activityType: 'online', activityText: '🟢 オンライン' };
}

function renderMyStatusButton() {
  const btn = $('btn-v6-my-status');
  if (!btn) return;
  const st = v6State.customStatus;
  if (st.emoji || st.text) {
    btn.textContent = `${st.emoji || '💬'} ${st.text || 'ステータス'}`;
    btn.classList.add('has-custom');
  } else {
    btn.textContent = '🟢 ステータス設定';
    btn.classList.remove('has-custom');
  }
}

async function broadcastMyPresence(force = false, online = true) {
  const uid = getMyUid();
  if (!uid) return;
  const chats = getBridge().getChats?.() || [];
  if (chats.length === 0) return;

  const act = online ? detectCurrentActivity() : { activityType: 'offline', activityText: '' };
  const payload = {
    name: getMyName(),
    subName: getMySubName(),
    avatarUrl: getMyAvatarUrl(),
    friendCode: getMyFriendCodeFromDom(),
    activityType: act.activityType,
    activityText: act.activityText,
    customEmoji: v6State.customStatus.emoji || '',
    customText: v6State.customStatus.text || '',
    online
  };

  const hash = JSON.stringify(payload);
  if (!force && hash === v6State.lastPresenceHash) return;
  v6State.lastPresenceHash = hash;

  const orderedIds = [];
  if (v6State.activeChatId) orderedIds.push(v6State.activeChatId);
  chats.forEach((c) => {
    if (c.id && c.id !== v6State.activeChatId) orderedIds.push(c.id);
  });
  await publishPresenceToChats(orderedIds, uid, payload);
}

function renderPresenceBar() {
  const bar = $('v6-presence-bar');
  if (!bar) return;

  const now = Date.now();
  const active = v6State.presence.filter((p) => p.online && now - (p.updatedAtMs || 0) < 210000);
  if (active.length === 0) {
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML = '';
  active.forEach((p) => {
    const prof = resolveUserProfile(p.uid, { fallbackName: p.name, fallbackAvatar: p.avatarUrl, fallbackSubName: p.subName });
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `v6-presence-chip type-${p.activityType || 'online'}`;
    const custom = (p.customEmoji || p.customText) ? ` ・ ${p.customEmoji}${p.customText}` : '';
    const actTxt = p.activityText || 'オンライン';
    const avHtml = prof.avatarUrl
      ? `<span class="v6-p-av has-img"><img src="${escapeHtml(prof.avatarUrl)}" alt=""></span>`
      : `<span class="v6-p-av" style="background:${escapeHtml(pickAvatarBgColor(p.uid || prof.mainName))}">${escapeHtml(prof.mainName.charAt(0) || '?')}</span>`;
    chip.innerHTML = `${avHtml}<span class="v6-p-dot"></span><strong>${escapeHtml(prof.mainName)}</strong><span class="v6-p-act">${escapeHtml(actTxt + custom)}</span>`;
    chip.addEventListener('click', () => openUserProfile(p.uid, { fallbackName: prof.mainName, fallbackAvatar: prof.avatarUrl, fallbackSubName: prof.subName }));
    bar.appendChild(chip);
  });
}

function openCustomStatusModal() {
  const modal = $('v6-status-modal');
  const presetsEl = $('v6-status-presets');
  if (!modal) return;

  if ($('input-v6-status-emoji')) $('input-v6-status-emoji').value = v6State.customStatus.emoji || '';
  if ($('input-v6-status-text')) $('input-v6-status-text').value = v6State.customStatus.text || '';

  if (presetsEl && presetsEl.children.length === 0) {
    CUSTOM_STATUS_PRESETS.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-link-btn';
      b.textContent = `${p.emoji} ${p.text}`;
      b.addEventListener('click', () => {
        if ($('input-v6-status-emoji')) $('input-v6-status-emoji').value = p.emoji;
        if ($('input-v6-status-text')) $('input-v6-status-text').value = p.text;
      });
      presetsEl.appendChild(b);
    });
  }
  modal.classList.remove('hidden');
}

/* ==================== Study Room Auto-Log (Pomodoro BOT) ==================== */
function syncAutoLogChatDropdown() {
  const sel = $('select-v6-autolog-chat');
  const cb = $('opt-v6-autolog-enabled');
  if (cb) cb.checked = Boolean(v6State.autoLog.enabled);
  if (!sel) return;

  const chats = getBridge().getChats?.() || [];
  const prev = v6State.autoLog.chatId || sel.value || '';
  sel.innerHTML = '';

  if (chats.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '（チャットにログインすると選択可能）';
    sel.appendChild(opt);
    return;
  }

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '投稿先のチャットを選択...';
  sel.appendChild(placeholder);

  chats.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c.id;
    const title = getBridge().getChatDisplayTitle?.(c) || c.title || 'チャット';
    opt.textContent = c.type === 'group' ? `👥 ${title}` : `💬 ${title}`;
    sel.appendChild(opt);
  });

  if (prev && chats.some((c) => c.id === prev)) {
    sel.value = prev;
  } else if (chats.length > 0 && !prev) {
    const firstGroup = chats.find((c) => c.type === 'group') || chats[0];
    sel.value = firstGroup.id;
    v6State.autoLog = saveAutoLogPrefs({ ...v6State.autoLog, chatId: firstGroup.id });
  }
}

async function postStudyRoomBotLog(text) {
  const uid = getMyUid();
  if (!uid || !v6State.autoLog.enabled) return;
  const targetChatId = v6State.autoLog.chatId || v6State.activeChatId;
  if (!targetChatId) return;

  try {
    await sendChannelMessage({
      chatId: targetChatId,
      channelId: 'general',
      channelName: '一般',
      senderId: uid,
      senderName: '自習室ボット',
      text,
      isBot: true,
      botLabel: 'BOT'
    });
  } catch (_) {}
}

function setupPomodoroAutoLogObserver() {
  const toggleBtn = $('btn-focus-toggle');
  const phaseEl = $('focus-phase-pill');
  if (!toggleBtn) return;

  const checkPomoChange = () => {
    const toggleTxt = (toggleBtn.textContent || '').trim();
    const isRunning = toggleTxt.includes('停止') || toggleTxt.includes('一時');
    const phaseTxt = (phaseEl?.textContent || '集中').trim();
    const isBreak = phaseTxt.includes('休憩');
    const focusMin = Number($('input-focus-min')?.value || 25) || 25;
    const myName = getMyName();

    if (isRunning && !v6State.pomoWasRunning) {
      // Started
      v6State.pomoWasRunning = true;
      v6State.pomoLastPhase = isBreak ? 'break' : 'focus';
      v6State.pomoStartTimeMs = Date.now();
      v6State.pomoPlannedMin = focusMin;
      if (!isBreak) {
        postStudyRoomBotLog(`🔥 ${myName} が自習室に入室しました（${focusMin}分集中）`);
      } else {
        postStudyRoomBotLog(`☕ ${myName} が休憩タイマーを開始しました`);
      }
      broadcastMyPresence(true, true);
    } else if (!isRunning && v6State.pomoWasRunning) {
      // Stopped / Paused
      v6State.pomoWasRunning = false;
      const elapsedMin = Math.max(1, Math.round((Date.now() - v6State.pomoStartTimeMs) / 60000));
      postStudyRoomBotLog(`🏁 ${myName} が自習室から退室しました（集中時間: 約${elapsedMin}分）`);
      broadcastMyPresence(true, true);
    } else if (isRunning && v6State.pomoWasRunning) {
      const curPhase = isBreak ? 'break' : 'focus';
      if (curPhase !== v6State.pomoLastPhase) {
        v6State.pomoLastPhase = curPhase;
        if (curPhase === 'break') {
          postStudyRoomBotLog(`☕ ${myName} が集中を終えて休憩に入りました！お疲れさま🎉`);
        } else {
          postStudyRoomBotLog(`🔥 ${myName} が次の集中セットを開始しました（${focusMin}分）`);
        }
        broadcastMyPresence(true, true);
      }
    }
  };

  const mo = new MutationObserver(checkPomoChange);
  mo.observe(toggleBtn, { childList: true, characterData: true, subtree: true });
  if (phaseEl) mo.observe(phaseEl, { childList: true, characterData: true, subtree: true });
}

/* ==================== In-App Study Voice Room (WebRTC) + TTS Reading Bot ==================== */
function renderVcStrip() {
  const strip = $('v6-vc-strip');
  if (!strip) return;

  const chatId = v6State.activeChatId;
  if (!chatId) {
    strip.classList.add('hidden');
    return;
  }
  strip.classList.remove('hidden');

  const joinedHere = Boolean(v6State.voiceActive && v6State.voiceChatId === chatId);
  const members = joinedHere && v6State.voiceParticipants.length > 0
    ? v6State.voiceParticipants
    : v6State.roomVoiceMembers;
  const count = members.length;

  strip.className = 'v6-vc-strip' + (count > 0 ? ' is-live' : '') + (joinedHere ? ' is-joined' : '');
  strip.innerHTML = '';

  // Left: Discord-style VC icon & status
  const left = document.createElement('div');
  left.className = 'v6-vc-strip-left';
  left.innerHTML = count > 0
    ? `<span class="v6-vc-live-dot"></span><span class="v6-vc-label">🔊 ボイス</span><span class="v6-vc-count-pill">${count}人通話中</span>`
    : `<span class="v6-vc-label">🔊 ボイスチャンネル</span><span class="v6-vc-idle-txt">待機中</span>`;
  strip.appendChild(left);

  // Center: Participant avatar chips (clickable -> profile!)
  if (count > 0) {
    const memRow = document.createElement('div');
    memRow.className = 'v6-vc-strip-members';
    members.forEach((m) => {
      const prof = resolveUserProfile(m.uid, { fallbackName: m.name, fallbackAvatar: m.avatarUrl, fallbackSubName: m.subName });
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'v6-vc-mem-pill'
        + (m.speaking && !m.muted ? ' speaking' : '')
        + (m.muted ? ' muted' : '');
      const avHtml = prof.avatarUrl
        ? `<span class="v6-vc-mem-av has-img"><img src="${escapeHtml(prof.avatarUrl)}" alt=""></span>`
        : `<span class="v6-vc-mem-av" style="background:${escapeHtml(pickAvatarBgColor(m.uid || prof.mainName))}">${escapeHtml(prof.mainName.charAt(0) || '?')}</span>`;
      const stateIc = m.listenOnly ? '🎧' : (m.muted ? '🔇' : '');
      chip.innerHTML = `${avHtml}<span class="v6-vc-mem-name">${escapeHtml(prof.mainName)}</span>${stateIc ? `<span class="v6-vc-mem-st">${stateIc}</span>` : ''}`;
      chip.addEventListener('click', () => openUserProfile(m.uid, { fallbackName: prof.mainName, fallbackAvatar: prof.avatarUrl, fallbackSubName: prof.subName }));
      memRow.appendChild(chip);
    });
    strip.appendChild(memRow);
  }

  // Right: Instant Join OR In-Room Mute/TTS/Leave controls
  const right = document.createElement('div');
  right.className = 'v6-vc-strip-actions';
  if (joinedHere) {
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'mini-link-btn v6-vc-act-btn' + (v6State.voiceMuted || v6State.voiceListenOnly ? ' is-muted' : '');
    muteBtn.textContent = v6State.voiceListenOnly ? '🎧 聞き専' : (v6State.voiceMuted ? '🔇 ミュート' : '🎤 ON');
    muteBtn.addEventListener('click', toggleVoiceMute);

    const ttsBtn = document.createElement('button');
    ttsBtn.type = 'button';
    ttsBtn.className = 'mini-link-btn v6-vc-act-btn' + (v6State.tts.enabled ? ' is-active' : '');
    ttsBtn.textContent = v6State.tts.enabled ? '🔊 読上ON' : '🔈 読上';
    ttsBtn.addEventListener('click', () => $('btn-v6-vb-tts')?.click());

    const leaveBtn = document.createElement('button');
    leaveBtn.type = 'button';
    leaveBtn.className = 'mini-link-btn danger-link v6-vc-act-btn';
    leaveBtn.textContent = '退出';
    leaveBtn.addEventListener('click', leaveInAppVoiceRoom);

    right.appendChild(muteBtn);
    right.appendChild(ttsBtn);
    right.appendChild(leaveBtn);
  } else {
    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'solid-action-btn v6-vc-join-btn' + (count > 0 ? ' is-live' : '');
    joinBtn.textContent = count > 0 ? '🎙 通話に参加' : '🎙 参加';
    joinBtn.addEventListener('click', openVoiceJoinModal);
    right.appendChild(joinBtn);
  }
  strip.appendChild(right);
}

function updateVoiceTopButton() {
  const btn = $('btn-v6-voice-join');
  const badge = $('v6-voice-count');
  const count = v6State.roomVoiceMembers.length;
  if (badge) {
    badge.textContent = String(count);
    badge.classList.toggle('hidden', count === 0);
  }
  if (btn) {
    const joinedHere = v6State.voiceActive && v6State.voiceChatId === v6State.activeChatId;
    btn.classList.toggle('is-live', count > 0 || joinedHere);
  }
  renderVcStrip();
  renderServerHub();
  renderCleanRoomHeader();
  renderVoiceBar();
}

function openVoiceJoinModal() {
  const chat = getActiveChatObj();
  if (!chat) {
    showToast('先にチャットルームを開いてください');
    return;
  }
  if (v6State.voiceActive && v6State.voiceChatId === chat.id) {
    showToast('すでにこの部屋の自習通話に参加中です');
    return;
  }
  const title = getBridge().getChatDisplayTitle?.(chat) || chat.title || 'チャット';
  if ($('v6-vj-room-name')) $('v6-vj-room-name').textContent = `🎙 ${title} - もくもく自習通話`;
  const memEl = $('v6-vj-members');
  if (memEl) {
    if (v6State.roomVoiceMembers.length === 0) {
      memEl.textContent = '現在の参加者: 0人（最初に入室します）';
    } else {
      memEl.textContent = `現在の参加者 (${v6State.roomVoiceMembers.length}人): ` +
        v6State.roomVoiceMembers.map((m) => m.name + (m.listenOnly ? '(聞き専)' : '')).join('・');
    }
  }
  $('v6-voice-join-modal')?.classList.remove('hidden');
}

async function joinInAppVoiceRoom({ listenOnly = false } = {}) {
  const chat = getActiveChatObj();
  const uid = getMyUid();
  if (!chat || !uid) return;

  if (v6State.voiceActive) {
    await leaveInAppVoiceRoom();
  }

  let localStream = null;
  if (!listenOnly) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('このブラウザはマイク通話非対応のため、聞き専モードで参加します');
      listenOnly = true;
    } else {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        });
      } catch (err) {
        showToast('マイク許可が取得できなかったため、聞き専モードで参加します');
        listenOnly = true;
      }
    }
  }

  v6State.voiceActive = true;
  v6State.voiceChatId = chat.id;
  v6State.voiceChatTitle = getBridge().getChatDisplayTitle?.(chat) || chat.title || '自習室';
  v6State.voiceListenOnly = listenOnly;
  v6State.voiceMuted = listenOnly;
  v6State.voiceLocalStream = localStream;
  v6State.voiceMsgsPrimed = false;
  v6State.voiceSpokenIds.clear();

  try {
    await joinVoicePresence(chat.id, uid, {
      name: getMyName(),
      subName: getMySubName(),
      avatarUrl: getMyAvatarUrl(),
      muted: v6State.voiceMuted,
      listenOnly,
      speaking: false
    });
  } catch (err) {
    await leaveInAppVoiceRoom();
    showAlert('通話エラー', '通話ルームへの入室に失敗しました。Firestoreルールに chats/{chatId}/{subcollection=**} の許可があるか確認してください。');
    return;
  }

  if (localStream) {
    startSpeakingDetector(localStream);
  }

  // Watch participants & connect WebRTC peers
  v6State.unsubActiveVoice = watchVoiceParticipants(chat.id, (participants) => {
    v6State.voiceParticipants = participants;
    renderVoiceBar();
    syncVoicePeerConnections(participants);
  });

  // Watch WebRTC signals addressed to me
  v6State.unsubVoiceSignals = watchVoiceSignalsForMe(chat.id, uid, handleIncomingVoiceSignal);

  // Watch chat messages for TTS Reading Bot
  v6State.unsubVoiceChatMsgs = watchChannelMessages(chat.id, 'general', (msgs) => {
    if (!v6State.voiceMsgsPrimed) {
      msgs.forEach((m) => v6State.voiceSpokenIds.add(m.id));
      v6State.voiceMsgsPrimed = true;
      return;
    }
    msgs.forEach((m) => {
      if (v6State.voiceSpokenIds.has(m.id)) return;
      v6State.voiceSpokenIds.add(m.id);
      if (v6State.tts.enabled && !m.deleted) {
        speakChatMessageTts(m);
      }
    });
  });

  // Heartbeat every 40s
  v6State.voiceHeartbeatTimer = setInterval(() => {
    if (v6State.voiceActive) {
      updateVoicePresence(v6State.voiceChatId, uid, {
        muted: v6State.voiceMuted,
        listenOnly: v6State.voiceListenOnly,
        _heartbeat: true
      });
    }
  }, 40000);

  renderVoiceBar();
  updateVoiceTopButton();
  broadcastMyPresence(true, true);
  showToast(listenOnly ? '🎧 聞き専で自習通話に参加しました' : '🎙 自習通話に参加しました（単語帳へ移動しても継続します）');
}

function startSpeakingDetector(stream) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    v6State.voiceAudioCtx = ctx;

    const data = new Uint8Array(analyser.frequencyBinCount);
    v6State.voiceAnalyserTimer = setInterval(() => {
      if (!v6State.voiceActive || v6State.voiceMuted) {
        if (v6State.voiceSpeaking) {
          v6State.voiceSpeaking = false;
          updateVoicePresence(v6State.voiceChatId, getMyUid(), { speaking: false });
        }
        return;
      }
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      const avg = sum / data.length;
      const nowSpeaking = avg > 18;
      if (nowSpeaking !== v6State.voiceSpeaking) {
        v6State.voiceSpeaking = nowSpeaking;
        updateVoicePresence(v6State.voiceChatId, getMyUid(), { speaking: nowSpeaking });
      }
    }, 350);
  } catch (_) {}
}

function createPeerConnection(remoteUid) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  if (v6State.voiceLocalStream) {
    v6State.voiceLocalStream.getTracks().forEach((tr) => {
      pc.addTrack(tr, v6State.voiceLocalStream);
    });
  } else {
    try {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    } catch (_) {}
  }

  pc.onicecandidate = (e) => {
    if (e.candidate && v6State.voiceActive) {
      sendVoiceSignal(v6State.voiceChatId, {
        from: getMyUid(),
        to: remoteUid,
        type: 'ice',
        payload: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate
      }).catch(() => {});
    }
  };

  pc.ontrack = (e) => {
    const stream = e.streams?.[0] || new MediaStream([e.track]);
    let audio = v6State.voiceAudios.get(remoteUid);
    if (!audio) {
      audio = document.createElement('audio');
      audio.autoplay = true;
      audio.playsInline = true;
      $('v6-voice-audios')?.appendChild(audio);
      v6State.voiceAudios.set(remoteUid, audio);
    }
    audio.srcObject = stream;
    audio.play().catch(() => {});
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      closePeer(remoteUid);
    }
  };

  v6State.voicePeers.set(remoteUid, pc);
  return pc;
}

function closePeer(remoteUid) {
  const pc = v6State.voicePeers.get(remoteUid);
  if (pc) {
    try { pc.close(); } catch (_) {}
    v6State.voicePeers.delete(remoteUid);
  }
  const audio = v6State.voiceAudios.get(remoteUid);
  if (audio) {
    audio.srcObject = null;
    audio.remove();
    v6State.voiceAudios.delete(remoteUid);
  }
}

async function syncVoicePeerConnections(participants) {
  const myUid = getMyUid();
  if (!myUid || !v6State.voiceActive) return;

  const activeSet = new Set(participants.map((p) => p.uid));
  // Remove departed peers
  Array.from(v6State.voicePeers.keys()).forEach((rid) => {
    if (!activeSet.has(rid)) closePeer(rid);
  });

  // Deterministic initiator: higher UID initiates offer to lower UID to avoid glare
  for (const p of participants) {
    if (p.uid === myUid) continue;
    if (v6State.voicePeers.has(p.uid)) continue;
    if (myUid > p.uid) {
      const pc = createPeerConnection(p.uid);
      try {
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        await sendVoiceSignal(v6State.voiceChatId, {
          from: myUid,
          to: p.uid,
          type: 'offer',
          payload: { sdp: offer.sdp, type: offer.type }
        });
      } catch (_) {}
    }
  }
}

async function handleIncomingVoiceSignal(sig) {
  if (!v6State.voiceActive || !sig?.from) return;
  const remoteUid = sig.from;
  let pc = v6State.voicePeers.get(remoteUid);

  try {
    if (sig.type === 'offer') {
      if (pc) closePeer(remoteUid);
      pc = createPeerConnection(remoteUid);
      await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendVoiceSignal(v6State.voiceChatId, {
        from: getMyUid(),
        to: remoteUid,
        type: 'answer',
        payload: { sdp: answer.sdp, type: answer.type }
      });
    } else if (sig.type === 'answer' && pc) {
      if (pc.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
      }
    } else if (sig.type === 'ice' && pc) {
      await pc.addIceCandidate(new RTCIceCandidate(sig.payload));
    }
  } catch (_) {}
}

async function toggleVoiceMute() {
  if (!v6State.voiceActive) return;
  if (v6State.voiceListenOnly) {
    showToast('聞き専モードで参加中です（話すには一度退出してマイクONで再参加してください）');
    return;
  }
  v6State.voiceMuted = !v6State.voiceMuted;
  if (v6State.voiceLocalStream) {
    v6State.voiceLocalStream.getAudioTracks().forEach((tr) => {
      tr.enabled = !v6State.voiceMuted;
    });
  }
  await updateVoicePresence(v6State.voiceChatId, getMyUid(), {
    muted: v6State.voiceMuted,
    speaking: false
  });
  renderVoiceBar();
}

async function leaveInAppVoiceRoom() {
  const prevChatId = v6State.voiceChatId;
  const uid = getMyUid();

  v6State.voiceActive = false;
  v6State.voiceChatId = '';
  v6State.voiceChatTitle = '';
  v6State.voiceParticipants = [];
  v6State.voiceSpeaking = false;

  if (v6State.unsubActiveVoice) { v6State.unsubActiveVoice(); v6State.unsubActiveVoice = null; }
  if (v6State.unsubVoiceSignals) { v6State.unsubVoiceSignals(); v6State.unsubVoiceSignals = null; }
  if (v6State.unsubVoiceChatMsgs) { v6State.unsubVoiceChatMsgs(); v6State.unsubVoiceChatMsgs = null; }
  if (v6State.voiceHeartbeatTimer) { clearInterval(v6State.voiceHeartbeatTimer); v6State.voiceHeartbeatTimer = null; }
  if (v6State.voiceAnalyserTimer) { clearInterval(v6State.voiceAnalyserTimer); v6State.voiceAnalyserTimer = null; }
  if (v6State.voiceAudioCtx) {
    try { v6State.voiceAudioCtx.close(); } catch (_) {}
    v6State.voiceAudioCtx = null;
  }
  if (v6State.voiceLocalStream) {
    v6State.voiceLocalStream.getTracks().forEach((t) => t.stop());
    v6State.voiceLocalStream = null;
  }
  Array.from(v6State.voicePeers.keys()).forEach((rid) => closePeer(rid));

  if (prevChatId && uid) {
    await leaveVoicePresence(prevChatId, uid);
  }
  if (window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (_) {}
  }

  renderVoiceBar();
  updateVoiceTopButton();
  broadcastMyPresence(true, true);
}

function renderVoiceBar() {
  const bar = $('v6-voice-bar');
  if (!bar) return;
  const socialOpen = Boolean($('social-modal') && !$('social-modal').classList.contains('hidden'));
  const roomOpen = Boolean($('social-room-panel') && !$('social-room-panel').classList.contains('hidden'));
  const serverHubVisible = Boolean($('v6-server-hub') && !$('v6-server-hub').classList.contains('hidden'));
  const viewingSameVcRoom = v6State.voiceActive && socialOpen && serverHubVisible && v6State.activeChatId === v6State.voiceChatId;

  const showFloating = v6State.voiceActive && !viewingSameVcRoom;
  bar.classList.toggle('hidden', !showFloating);
  document.body.classList.toggle('v6-has-voice-bar', showFloating);
  renderVcStrip();
  if (!showFloating) return;

  if ($('v6-vb-room')) {
    $('v6-vb-room').textContent = `🔊 ${v6State.voiceChatTitle} (${v6State.voiceParticipants.length}人)`;
  }

  const memWrap = $('v6-vb-members');
  if (memWrap) {
    memWrap.innerHTML = '';
    v6State.voiceParticipants.forEach((p) => {
      const prof = resolveUserProfile(p.uid, { fallbackName: p.name, fallbackAvatar: p.avatarUrl, fallbackSubName: p.subName });
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'v6-vb-member'
        + (p.speaking && !p.muted ? ' speaking' : '')
        + (p.muted ? ' muted' : '');
      const avHtml = prof.avatarUrl
        ? `<span class="v6-vc-mem-av has-img"><img src="${escapeHtml(prof.avatarUrl)}" alt=""></span>`
        : `<span class="v6-vc-mem-av" style="background:${escapeHtml(pickAvatarBgColor(p.uid || prof.mainName))}">${escapeHtml(prof.mainName.charAt(0) || '?')}</span>`;
      const icon = p.listenOnly ? '🎧' : (p.muted ? '🔇' : '🎙');
      chip.innerHTML = `${avHtml}<span>${escapeHtml(prof.mainName)}</span><span>${icon}</span>`;
      chip.addEventListener('click', () => openUserProfile(p.uid, { fallbackName: prof.mainName, fallbackAvatar: prof.avatarUrl, fallbackSubName: prof.subName }));
      memWrap.appendChild(chip);
    });
  }

  const muteBtn = $('btn-v6-vb-mute');
  if (muteBtn) {
    muteBtn.textContent = v6State.voiceListenOnly ? '🎧 聞き専' : (v6State.voiceMuted ? '🔇 ミュート中' : '🎤 マイクON');
    muteBtn.classList.toggle('is-muted', v6State.voiceMuted || v6State.voiceListenOnly);
  }

  const ttsBtn = $('btn-v6-vb-tts');
  if (ttsBtn) {
    ttsBtn.textContent = v6State.tts.enabled ? '🔊 読み上げON' : '🔈 読み上げOFF';
    ttsBtn.classList.toggle('active', v6State.tts.enabled);
  }

  const rateSel = $('select-v6-vb-tts-rate');
  if (rateSel) rateSel.value = String(v6State.tts.rate);
}

function speakChatMessageTts(msg) {
  if (!('speechSynthesis' in window) || !msg) return;
  let body = String(msg.text || '').trim();
  if (!body) return;
  if (extractGifUrlFromText(body)) {
    body = 'ジフ画像を送信しました';
  } else {
    body = body.replace(/https?:\/\/\S+/g, 'リンク');
    if (body.length > 80) body = body.slice(0, 80) + '、以下省略';
  }
  const speaker = msg.isBot ? '' : `${msg.senderName}、`;
  const utter = new SpeechSynthesisUtterance(`${speaker}${body}`);
  utter.lang = 'ja-JP';
  utter.rate = v6State.tts.rate || 1.15;
  try {
    window.speechSynthesis.speak(utter);
  } catch (_) {}
}

/* ==================== Active Chat Room Switching ==================== */
function onActiveChatChanged(chatId, { force = false } = {}) {
  const clean = String(chatId || '').trim();
  if (!force && clean === v6State.activeChatId && clean) return;
  const keepChannel = force && clean === v6State.activeChatId ? v6State.activeChannelId : 'general';

  v6State.activeChatId = clean;
  v6State.activeChannelId = keepChannel;
  v6State.channels = [];
  v6State.messages = [];
  v6State.presence = [];
  v6State.roomVoiceMembers = [];

  clearReplyState();
  clearEditState();
  hideMentionPopup();
  closeThreadModal();

  if (v6State.unsubChannels) { v6State.unsubChannels(); v6State.unsubChannels = null; }
  if (v6State.unsubMessages) { v6State.unsubMessages(); v6State.unsubMessages = null; }
  if (v6State.unsubPresence) { v6State.unsubPresence(); v6State.unsubPresence = null; }
  if (v6State.unsubRoomVoice) { v6State.unsubRoomVoice(); v6State.unsubRoomVoice = null; }
  if (v6State.unsubReadReceipts) { v6State.unsubReadReceipts(); v6State.unsubReadReceipts = null; }
  v6State.readReceipts = [];
  v6State.lastPublishedReadKey = '';
  exitSelectShareMode();
  toggleComposerTray(false);

  renderChannelBar();
  renderPresenceBar();
  updateVoiceTopButton();
  updatePinsBadge();

  if (!clean) return;

  v6State.unsubChannels = watchChannels(clean, (list) => {
    v6State.channels = list;
    if (v6State.activeChannelId !== 'general' && !list.some((c) => c.id === v6State.activeChannelId)) {
      v6State.activeChannelId = 'general';
      startWatchingActiveChannelMessages();
    }
    renderChannelBar();
  });

  v6State.unsubPresence = watchChatPresence(clean, (list) => {
    v6State.presence = list;
    renderPresenceBar();
    renderServerHub();
  });

  v6State.unsubReadReceipts = watchChatReadReceipts(clean, (list) => {
    v6State.readReceipts = list;
    renderMessagesList();
  });

  v6State.unsubRoomVoice = watchVoiceParticipants(clean, (list) => {
    v6State.roomVoiceMembers = list;
    updateVoiceTopButton();
  });

  startWatchingActiveChannelMessages();
}

/* ==================== Init ==================== */

/* ==================== v6.2.0 Composer Tray, In-Chat Files, Thread Creator & Forward to Shared ==================== */
function toggleComposerTray(force = null) {
  const next = force === null ? !v6State.composerTrayOpen : Boolean(force);
  v6State.composerTrayOpen = next;
  const tray = $('v6-composer-tray');
  const btn = $('btn-v6-composer-plus');
  if (tray) tray.classList.toggle('hidden', !next);
  if (btn) {
    btn.classList.toggle('active', next);
    btn.textContent = next ? '×' : '＋';
  }
  if (next) {
    getBridge().toggleGifPicker?.(false);
    $('social-deck-picker')?.classList.add('hidden');
  }
}

function setChatUploadProgress(visible, label = '', pct = 0) {
  const box = $('v6-chat-upload-progress');
  if (!box) return;
  box.classList.toggle('hidden', !visible);
  if ($('v6-cup-label')) $('v6-cup-label').textContent = label;
  if ($('v6-cup-pct')) $('v6-cup-pct').textContent = `${pct}%`;
  if ($('v6-cup-fill')) $('v6-cup-fill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function insertComposerFormat(prefix, suffix = '', lineStart = false) {
  const input = $('social-chat-input');
  if (!input) return;
  const val = input.value || '';
  const s = input.selectionStart ?? val.length;
  const e = input.selectionEnd ?? val.length;
  const selected = val.slice(s, e);

  if (lineStart) {
    const before = val.slice(0, s);
    const needNl = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
    const ins = needNl + prefix + selected;
    input.value = before + ins + val.slice(e);
    const pos = before.length + ins.length;
    input.focus();
    input.setSelectionRange(pos, pos);
  } else {
    const ins = prefix + selected + suffix;
    input.value = val.slice(0, s) + ins + val.slice(e);
    const pos = selected ? s + ins.length : s + prefix.length;
    input.focus();
    input.setSelectionRange(pos, pos);
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function handleChatPhotoUpload(files) {
  const list = Array.from(files || []);
  const chatId = v6State.activeChatId;
  const uid = getMyUid();
  if (!list.length || !chatId || !uid) return;
  toggleComposerTray(false);

  const activeCh = getActiveChannelObj();
  if (activeCh.type === 'announcement' && activeCh.createdBy && activeCh.createdBy !== uid) {
    showToast('アナウンスチャンネルは作成者のみ投稿できます');
    return;
  }

  const caption = ($('social-chat-input')?.value || '').trim();
  const urls = [];
  try {
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const pct = Math.round(((i + 0.3) / list.length) * 100);
      setChatUploadProgress(true, `📷 写真を送信中 (${i + 1}/${list.length})`, pct);
      const url = await uploadRawFileToCloudinary(f, { isGif: f.type === 'image/gif' });
      urls.push(url);
    }
    setChatUploadProgress(true, '送信完了処理中...', 100);
    const chat = getActiveChatObj();
    const senderName = getMyName();
    await sendChannelMessage({
      chatId,
      channelId: v6State.activeChannelId,
      channelName: activeCh.name,
      senderId: uid,
      senderName,
      text: caption,
      type: 'image',
      images: urls,
      replyTo: v6State.replyTo ? { ...v6State.replyTo } : null
    });
    if ($('social-chat-input')) {
      $('social-chat-input').value = '';
      if ($('social-chat-input').tagName === 'TEXTAREA') $('social-chat-input').style.height = '38px';
    }
    clearReplyState();
    if (chat) {
      getBridge().sendPushToChatMembers?.({
        chat,
        senderUid: uid,
        senderName,
        text: `📷 写真を送信しました (${urls.length}枚)`
      });
    }
  } catch (err) {
    await showAlert('写真送信エラー', err?.message || '写真のアップロードに失敗しました');
  } finally {
    setChatUploadProgress(false);
  }
}

async function handleChatFileUpload(files) {
  const list = Array.from(files || []);
  const chatId = v6State.activeChatId;
  const uid = getMyUid();
  if (!list.length || !chatId || !uid) return;
  toggleComposerTray(false);

  const activeCh = getActiveChannelObj();
  if (activeCh.type === 'announcement' && activeCh.createdBy && activeCh.createdBy !== uid) {
    showToast('アナウンスチャンネルは作成者のみ投稿できます');
    return;
  }

  const caption = ($('social-chat-input')?.value || '').trim();
  const imgFiles = list.filter((f) => String(f.type || '').startsWith('image/'));
  const docFiles = list.filter((f) => !String(f.type || '').startsWith('image/'));
  const uploadedUrls = [];
  const uploadedAtts = [];

  try {
    for (let i = 0; i < imgFiles.length; i++) {
      const f = imgFiles[i];
      setChatUploadProgress(true, `📷 「${f.name}」を送信中...`, Math.round(((i + 0.5) / list.length) * 100));
      const url = await uploadRawFileToCloudinary(f, { isGif: f.type === 'image/gif' });
      uploadedUrls.push(url);
    }

    for (let i = 0; i < docFiles.length; i++) {
      const f = docFiles[i];
      if (f.size > MAX_ATTACHMENT_BYTES) {
        await showAlert('サイズ上限', `「${f.name}」は 15MB を超えています（${formatFileSize(f.size)}）。`);
        continue;
      }
      setChatUploadProgress(true, `📎 「${f.name}」を送信中 (${i + 1}/${docFiles.length})`, 5);
      const att = await uploadRoomFileAttachment(chatId, f, v6State.user || getCurrentUser(), (pct) => {
        setChatUploadProgress(true, `📎 「${f.name}」を送信中 (${i + 1}/${docFiles.length})`, pct);
      });
      uploadedAtts.push(att);
    }

    if (uploadedUrls.length === 0 && uploadedAtts.length === 0) return;

    const chat = getActiveChatObj();
    const senderName = getMyName();
    await sendChannelMessage({
      chatId,
      channelId: v6State.activeChannelId,
      channelName: activeCh.name,
      senderId: uid,
      senderName,
      text: caption,
      type: uploadedAtts.length > 0 ? 'file' : 'image',
      images: uploadedUrls,
      attachments: uploadedAtts,
      replyTo: v6State.replyTo ? { ...v6State.replyTo } : null
    });

    if ($('social-chat-input')) {
      $('social-chat-input').value = '';
      if ($('social-chat-input').tagName === 'TEXTAREA') $('social-chat-input').style.height = '38px';
    }
    clearReplyState();
    if (chat) {
      const pushBody = uploadedAtts.length > 0
        ? `📎 ${uploadedAtts[0].name}`
        : `📷 写真を送信しました (${uploadedUrls.length}枚)`;
      getBridge().sendPushToChatMembers?.({ chat, senderUid: uid, senderName, text: pushBody });
    }
  } catch (err) {
    await showAlert('ファイル送信エラー', err?.message || 'ファイルの送信に失敗しました');
  } finally {
    setChatUploadProgress(false);
  }
}

/* ==================== New Thread Creator from Composer ==================== */
function openNewThreadModal() {
  toggleComposerTray(false);
  const modal = $('v6-new-thread-modal');
  if (!modal) return;
  if ($('input-v6-nt-title')) $('input-v6-nt-title').value = '';
  if ($('input-v6-nt-first')) $('input-v6-nt-first').value = ($('social-chat-input')?.value || '').trim();
  modal.classList.remove('hidden');
  setTimeout(() => $('input-v6-nt-title')?.focus(), 40);
}

async function handleCreateNewThread() {
  const title = ($('input-v6-nt-title')?.value || '').trim();
  const firstMsg = ($('input-v6-nt-first')?.value || '').trim();
  const chatId = v6State.activeChatId;
  const uid = getMyUid();
  if (!title) {
    showToast('スレッドのタイトルを入力してください');
    return;
  }
  if (!chatId || !uid) return;

  const activeCh = getActiveChannelObj();
  const btn = $('btn-v6-nt-create');
  if (btn) btn.disabled = true;
  try {
    const senderName = getMyName();
    const bodyText = firstMsg || `スレッド「${title}」を開始しました`;
    const msgId = await sendChannelMessage({
      chatId,
      channelId: v6State.activeChannelId,
      channelName: activeCh.name,
      senderId: uid,
      senderName,
      text: bodyText,
      threadTitle: title
    });
    if ($('social-chat-input')) {
      $('social-chat-input').value = '';
      if ($('social-chat-input').tagName === 'TEXTAREA') $('social-chat-input').style.height = '38px';
    }
    $('v6-new-thread-modal')?.classList.add('hidden');
    showToast(`🧵 スレッド「${title}」を作成しました`);
    if (msgId) {
      openThreadModal({
        id: msgId,
        senderId: uid,
        senderName,
        text: bodyText,
        threadTitle: title,
        createdAtMs: Date.now()
      });
    }
  } catch (err) {
    await showAlert('スレッド作成エラー', err?.message || 'スレッドを作成できませんでした');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ==================== Select Messages & Forward to Shared Files ==================== */
function enterSelectShareMode(initialMsgId = '') {
  toggleComposerTray(false);
  v6State.selectShareMode = true;
  v6State.selectedMsgIds = new Set();
  if (initialMsgId) v6State.selectedMsgIds.add(initialMsgId);
  updateSelectShareBar();
  renderMessagesList();
}

function exitSelectShareMode() {
  if (!v6State.selectShareMode) return;
  v6State.selectShareMode = false;
  v6State.selectedMsgIds.clear();
  $('v6-select-share-bar')?.classList.add('hidden');
  renderMessagesList();
}

function toggleSelectMsgForShare(msgId) {
  if (!msgId) return;
  if (v6State.selectedMsgIds.has(msgId)) v6State.selectedMsgIds.delete(msgId);
  else v6State.selectedMsgIds.add(msgId);
  updateSelectShareBar();
  renderMessagesList();
}

function updateSelectShareBar() {
  const bar = $('v6-select-share-bar');
  const countEl = $('v6-select-share-count');
  const goBtn = $('btn-v6-select-share-go');
  if (!bar) return;
  bar.classList.toggle('hidden', !v6State.selectShareMode);
  const n = v6State.selectedMsgIds.size;
  if (countEl) countEl.textContent = `${n}件選択中`;
  if (goBtn) goBtn.disabled = n === 0;
}

function stripExtSafe(name) {
  return String(name || '').replace(/\.[^./\\]{1,8}$/, '').trim() || String(name || '共有ファイル');
}

function openSendToSharedModal(msgs) {
  const items = Array.isArray(msgs) ? msgs.filter(Boolean) : [];
  if (items.length === 0) {
    showToast('共有ファイルへ送る項目を選択してください');
    return;
  }
  v6State.pendingForwardItems = items;

  const modal = $('v6-send-shared-modal');
  const sumEl = $('v6-ss-summary');
  const titleWrap = $('v6-ss-title-wrap');
  const titleInp = $('input-v6-ss-title');
  const catSel = $('select-v6-ss-cat');
  const folderSel = $('select-v6-ss-folder');
  const newFolderInp = $('input-v6-ss-new-folder');
  if (!modal) return;

  // Populate categories
  if (catSel && catSel.options.length === 0) {
    FILE_CATEGORIES.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      catSel.appendChild(opt);
    });
  }
  if (catSel) catSel.value = 'プリント・資料';

  // Populate existing shared folders
  if (folderSel) {
    const folders = getBridge().getFileFolders?.() || [];
    folderSel.innerHTML = '';
    const rootOpt = document.createElement('option');
    rootOpt.value = '';
    rootOpt.textContent = '📂 フォルダなし（ルート）';
    folderSel.appendChild(rootOpt);
    folders.forEach((fo) => {
      const opt = document.createElement('option');
      opt.value = fo.id;
      opt.textContent = `📁 ${fo.name}`;
      folderSel.appendChild(opt);
    });
  }
  if (newFolderInp) newFolderInp.value = '';

  const totalAtts = items.reduce((acc, m) => acc + (Array.isArray(m.attachments) ? m.attachments.length : 0), 0);
  const totalImgs = items.reduce((acc, m) => acc + (Array.isArray(m.images) ? m.images.length : 0), 0);

  if (items.length === 1) {
    const m = items[0];
    if (titleWrap) titleWrap.classList.remove('hidden');
    let defTitle = '';
    if (m.attachments?.length > 0) defTitle = stripExtSafe(m.attachments[0].name);
    else if (m.text) defTitle = m.text.replace(/^#+\s*/, '').split('\n')[0].slice(0, 40);
    else if (m.images?.length > 0) defTitle = `チャットの写真 (${m.images.length}枚)`;
    else defTitle = 'チャットから保存';
    if (titleInp) titleInp.value = defTitle;
    if (sumEl) {
      const parts = [];
      if (totalAtts) parts.push(`添付ファイル ${totalAtts}件`);
      if (totalImgs) parts.push(`写真 ${totalImgs}枚`);
      if (m.text) parts.push('テキスト');
      sumEl.textContent = parts.join(' ・ ');
    }
  } else {
    if (titleWrap) titleWrap.classList.add('hidden');
    if (sumEl) {
      sumEl.textContent = `${items.length}件を選択中`;
    }
  }

  modal.classList.remove('hidden');
}

async function handleConfirmSendToShared() {
  const items = v6State.pendingForwardItems || [];
  const chatId = v6State.activeChatId;
  const user = v6State.user || getCurrentUser();
  if (!items.length || !chatId || !user) return;

  const btn = $('btn-v6-ss-confirm');
  if (btn) btn.disabled = true;

  try {
    let folderId = String($('select-v6-ss-folder')?.value || '');
    const newFolderName = ($('input-v6-ss-new-folder')?.value || '').trim();
    if (newFolderName) {
      const createdFo = await getBridge().createRoomFileFolder?.(newFolderName);
      if (createdFo?.id) folderId = createdFo.id;
    }

    const category = String($('select-v6-ss-cat')?.value || 'プリント・資料');
    const customTitle = ($('input-v6-ss-title')?.value || '').trim();
    const myName = getMyName();

    let savedCount = 0;
    for (const m of items) {
      const atts = (Array.isArray(m.attachments) ? m.attachments : []).map((a) => ({
        ...a,
        keepBlobOnDelete: true
      }));
      const imgs = Array.isArray(m.images) ? [...m.images] : [];
      const body = String(m.text || '');

      let title = items.length === 1 && customTitle ? customTitle : '';
      if (!title) {
        if (atts.length > 0) title = stripExtSafe(atts[0].name);
        else if (body) title = body.replace(/^#+\s*/, '').split('\n')[0].slice(0, 40);
        else if (imgs.length > 0) title = `共有写真 (${imgs.length}枚)`;
        else title = 'チャットから保存';
      }

      const kind = atts.length > 0 || (imgs.length > 0 && !body) ? 'asset' : 'note';
      await createRoomFile(
        chatId,
        {
          kind,
          title,
          category,
          folderId,
          linkUrl: '',
          body,
          images: imgs,
          attachments: atts
        },
        user,
        myName
      );
      savedCount += 1;
    }

    $('v6-send-shared-modal')?.classList.add('hidden');
    v6State.pendingForwardItems = [];
    exitSelectShareMode();
    showToast(`📁 ${savedCount}件を「共有ファイル」へ飛ばしました！`);
  } catch (err) {
    await showAlert('保存エラー', err?.message || '共有ファイルへの保存に失敗しました');
  } finally {
    if (btn) btn.disabled = false;
  }
}


/* ==================== v6.3.0 Discord User Profile Card & My Profile Editor ==================== */
function openUserProfile(uid, fallback = {}) {
  const modal = $('v6-profile-modal');
  if (!modal) return;
  const cleanUid = String(uid || '').trim();
  const myUid = getMyUid();
  const isMe = Boolean(cleanUid && cleanUid === myUid);
  const prof = resolveUserProfile(cleanUid, fallback);

  const bannerEl = $('v6-prof-banner');
  if (bannerEl) bannerEl.style.background = prof.bannerColor || '#5865F2';

  const avEl = $('v6-prof-avatar');
  if (avEl) {
    avEl.innerHTML = '';
    if (prof.avatarUrl) {
      avEl.classList.add('has-img');
      avEl.style.background = '';
      const img = document.createElement('img');
      img.src = prof.avatarUrl;
      img.alt = prof.mainName;
      avEl.appendChild(img);
    } else {
      avEl.classList.remove('has-img');
      avEl.style.background = pickAvatarBgColor(cleanUid || prof.mainName);
      avEl.textContent = prof.mainName.charAt(0).toUpperCase() || '?';
    }
  }

  const dotEl = $('v6-prof-status-dot');
  if (dotEl) {
    dotEl.className = `v6-prof-status-dot st-${prof.activityType || (prof.online ? 'online' : 'offline')}`;
  }

  if ($('v6-prof-main-name')) $('v6-prof-main-name').textContent = prof.mainName;
  const subEl = $('v6-prof-sub-name');
  if (subEl) {
    subEl.textContent = prof.subName || '';
    subEl.classList.toggle('hidden', !prof.subName);
  }

  const actWrap = $('v6-prof-activity');
  if (actWrap) {
    const parts = [];
    if (prof.activityText) parts.push(prof.activityText);
    if (prof.customEmoji || prof.customText) parts.push(`${prof.customEmoji} ${prof.customText}`.trim());
    actWrap.textContent = parts.join(' ・ ') || 'オフライン';
  }

  const bioEl = $('v6-prof-bio');
  if (bioEl) {
    bioEl.textContent = prof.bio || '';
    bioEl.classList.toggle('hidden', !prof.bio);
  }

  const codeRow = $('v6-prof-code-row');
  const codeVal = $('v6-prof-code-val');
  const copyCodeBtn = $('btn-v6-prof-copy-code');
  if (codeRow && codeVal) {
    if (prof.friendCode) {
      codeRow.classList.remove('hidden');
      codeVal.textContent = prof.friendCode;
      if (copyCodeBtn) {
        copyCodeBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(prof.friendCode);
            showToast(`ID「${prof.friendCode}」をコピーしました`);
          } catch (_) {
            showToast(`ID: ${prof.friendCode}`);
          }
        };
      }
    } else {
      codeRow.classList.add('hidden');
    }
  }

  const actionsEl = $('v6-prof-actions');
  if (actionsEl) {
    actionsEl.innerHTML = '';
    if (isMe) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'solid-action-btn primary';
      editBtn.textContent = '✏️ プロフィール・アイコンを編集';
      editBtn.addEventListener('click', () => {
        modal.classList.add('hidden');
        openMyProfileModal();
      });

      const statusBtn = document.createElement('button');
      statusBtn.type = 'button';
      statusBtn.className = 'solid-action-btn';
      statusBtn.textContent = '🟢 カスタムステータスを変更';
      statusBtn.addEventListener('click', () => {
        modal.classList.add('hidden');
        openCustomStatusModal();
      });

      actionsEl.appendChild(editBtn);
      actionsEl.appendChild(statusBtn);
    } else {
      const existingDm = getBridge().findDmWithUser?.(cleanUid) || null;
      if (existingDm) {
        const dmBtn = document.createElement('button');
        dmBtn.type = 'button';
        dmBtn.className = 'solid-action-btn primary';
        dmBtn.textContent = '💬 DM（個人チャット）を開く';
        dmBtn.addEventListener('click', () => {
          modal.classList.add('hidden');
          getBridge().openDmWithUser?.(cleanUid);
        });
        actionsEl.appendChild(dmBtn);
      } else {
        const reqBtn = document.createElement('button');
        reqBtn.type = 'button';
        reqBtn.className = 'solid-action-btn primary';
        if (prof.friendCode) {
          reqBtn.textContent = '🤝 フレンド申請を送る';
          reqBtn.addEventListener('click', () => {
            const ok = getBridge().sendFriendRequestByCode?.(prof.friendCode);
            modal.classList.add('hidden');
            if (ok) {
              showToast(`🤝 ${prof.mainName} (${prof.friendCode}) にフレンド申請を送りました！`);
            } else {
              showToast(`ID「${prof.friendCode}」をコピーしてフレンドタブから申請してください`);
            }
          });
        } else {
          reqBtn.textContent = '🤝 フレンド交換（ID未連携）';
          reqBtn.addEventListener('click', () => {
            showToast('相手が一度アップデート後のアプリを開くとフレンドIDが自動連携されます');
          });
        }
        actionsEl.appendChild(reqBtn);
      }

      if (v6State.activeChatId) {
        const mentionBtn = document.createElement('button');
        mentionBtn.type = 'button';
        mentionBtn.className = 'solid-action-btn';
        mentionBtn.textContent = `@ ${prof.mainName} をメンション`;
        mentionBtn.addEventListener('click', () => {
          modal.classList.add('hidden');
          insertComposerFormat(`@${prof.mainName} `, '', false);
        });
        actionsEl.appendChild(mentionBtn);
      }
    }
  }

  modal.classList.remove('hidden');
}

function renderMyProfileEditorPreview() {
  const avEl = $('v6-mp-avatar-preview');
  const bannerEl = $('v6-mp-banner-preview');
  const mainName = ($('input-v6-mp-main')?.value || getMyName() || 'U').trim();
  const avUrl = v6State.editingMyAvatarUrl;

  if (bannerEl) bannerEl.style.background = v6State.editingMyBannerColor || '#5865F2';
  if (avEl) {
    avEl.innerHTML = '';
    if (avUrl && isRemoteImageUrl(avUrl)) {
      avEl.classList.add('has-img');
      avEl.style.background = '';
      const img = document.createElement('img');
      img.src = avUrl;
      img.alt = mainName;
      avEl.appendChild(img);
    } else {
      avEl.classList.remove('has-img');
      avEl.style.background = pickAvatarBgColor(getMyUid() || mainName);
      avEl.textContent = mainName.charAt(0).toUpperCase() || 'U';
    }
  }
  $('btn-v6-mp-avatar-del')?.classList.toggle('hidden', !avUrl);
}

function openMyProfileModal() {
  const modal = $('v6-my-profile-modal');
  if (!modal) return;
  v6State.editingMyAvatarUrl = getMyAvatarUrl();
  v6State.editingMyBannerColor = v6State.myProfile?.bannerColor || '#5865F2';

  if ($('input-v6-mp-main')) $('input-v6-mp-main').value = getMyName();
  if ($('input-v6-mp-sub')) $('input-v6-mp-sub').value = getMySubName();
  if ($('input-v6-mp-bio')) $('input-v6-mp-bio').value = String(v6State.myProfile?.bio || '');

  const colorWrap = $('v6-mp-banner-colors');
  if (colorWrap) {
    colorWrap.innerHTML = '';
    PROFILE_BANNER_COLORS.forEach((col) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'v6-color-dot' + (col === v6State.editingMyBannerColor ? ' active' : '');
      b.style.background = col;
      b.setAttribute('aria-label', col);
      b.addEventListener('click', () => {
        v6State.editingMyBannerColor = col;
        colorWrap.querySelectorAll('.v6-color-dot').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        renderMyProfileEditorPreview();
      });
      colorWrap.appendChild(b);
    });
  }

  renderMyProfileEditorPreview();
  modal.classList.remove('hidden');
}

async function handleSaveMyProfile() {
  const uid = getMyUid();
  if (!uid) {
    showToast('ログインしてください');
    return;
  }
  const mainName = ($('input-v6-mp-main')?.value || '').trim();
  const subName = ($('input-v6-mp-sub')?.value || '').trim();
  const bio = ($('input-v6-mp-bio')?.value || '').trim();
  if (!mainName) {
    showToast('メインの名前を入力してください');
    return;
  }

  const btn = $('btn-v6-mp-save');
  if (btn) btn.disabled = true;
  try {
    const nextProf = await saveMyProfileToCloud(uid, {
      mainName,
      subName,
      avatarUrl: v6State.editingMyAvatarUrl,
      bio,
      bannerColor: v6State.editingMyBannerColor,
      friendCode: getMyFriendCodeFromDom()
    });
    v6State.myProfile = nextProf;
    renderMyProfileBarUI();
    await syncMyProfileAcrossChats(true);
    await broadcastMyPresence(true, true);
    renderMessagesList();
    renderPresenceBar();
    renderVcStrip();
    $('v6-my-profile-modal')?.classList.add('hidden');
    showToast('プロフィールを更新しました！');
  } catch (err) {
    await showAlert('保存エラー', err?.message || 'プロフィールの保存に失敗しました');
  } finally {
    if (btn) btn.disabled = false;
  }
}


/* ==================== v6.4.0 Discord Full-Page Server Hub & Clean 1-Bar Room Header ==================== */
function renderServerHub() {
  const hubEl = $('v6-server-hub');
  if (!hubEl) return;

  const chat = getActiveChatObj();
  if (!chat || chat.type !== 'group') return;

  const title = getBridge().getChatDisplayTitle?.(chat) || chat.title || 'グループ';
  const members = Array.isArray(chat.members) ? chat.members : [];
  const avUrl = String(chat.avatarUrl || '');
  const now = Date.now();
  const myUid = getMyUid();

  // Header
  const avEl = $('v6-sh-avatar');
  if (avEl) {
    avEl.innerHTML = '';
    if (avUrl && isRemoteImageUrl(avUrl)) {
      avEl.classList.add('has-img');
      const im = document.createElement('img');
      im.src = avUrl;
      im.alt = title;
      avEl.appendChild(im);
    } else {
      avEl.classList.remove('has-img');
      avEl.textContent = title.charAt(0) || 'G';
    }
  }
  if ($('v6-sh-name')) $('v6-sh-name').textContent = title;

  const onlineUids = new Set(
    v6State.presence
      .filter((p) => p.online && now - (p.updatedAtMs || 0) < 210000)
      .map((p) => p.uid)
  );
  if (myUid) onlineUids.add(myUid);

  if ($('v6-sh-meta')) {
    $('v6-sh-meta').textContent = `🟢 ${onlineUids.size} オンライン ・ ${members.length}人`;
  }

  // 1. Text Channels List
  const chListEl = $('v6-sh-text-channels');
  if (chListEl) {
    chListEl.innerHTML = '';
    const allChannels = [
      { id: 'general', name: '一般', type: 'text', createdBy: '' },
      ...v6State.channels
    ];
    const activeTab = getBridge().getActiveRoomTab?.() || 'talk';
    allChannels.forEach((ch) => {
      const isSelected = activeTab === 'talk' && ch.id === v6State.activeChannelId;
      const row = document.createElement('div');
      row.className = 'v6-sh-ch-row' + (isSelected ? ' active' : '');

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'v6-sh-item';
      const ic = ch.type === 'announcement' ? '📢' : '#';
      mainBtn.innerHTML = `<span class="v6-sh-ic">${ic}</span><span class="v6-sh-lbl">${escapeHtml(ch.name)}</span>`;
      mainBtn.addEventListener('click', () => {
        switchChannel(ch.id);
        getBridge().navigateToChannelRoom?.('talk');
        renderServerHub();
        renderCleanRoomHeader();
      });
      row.appendChild(mainBtn);

      const canDel = ch.id !== 'general' && (!ch.createdBy || ch.createdBy === myUid);
      if (canDel) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'v6-sh-ch-del';
        delBtn.textContent = '🗑';
        delBtn.title = '削除';
        delBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const ok = await showConfirm('チャンネル削除', `「#${ch.name}」を削除しますか？`);
          if (!ok) return;
          try {
            await deleteChannel(v6State.activeChatId, ch.id);
            if (v6State.activeChannelId === ch.id) switchChannel('general');
            showToast('削除しました');
          } catch (_) {
            showToast('削除に失敗しました');
          }
        });
        row.appendChild(delBtn);
      }

      chListEl.appendChild(row);
    });
  }

  // Highlight Shared Files row if currently open
  const filesBtn = $('btn-v6-sh-files');
  if (filesBtn) {
    filesBtn.classList.toggle('active', (getBridge().getActiveRoomTab?.() || 'talk') === 'files');
  }

  // 2. Voice Channel Card (Discord style)
  const vcCard = $('v6-sh-vc-card');
  if (vcCard) {
    const joinedHere = Boolean(v6State.voiceActive && v6State.voiceChatId === chat.id);
    const vcMembers = joinedHere && v6State.voiceParticipants.length > 0
      ? v6State.voiceParticipants
      : v6State.roomVoiceMembers;
    const count = vcMembers.length;

    vcCard.className = 'v6-sh-vc-card' + (count > 0 ? ' is-live' : '') + (joinedHere ? ' is-joined' : '');
    vcCard.innerHTML = '';

    const vcTop = document.createElement('div');
    vcTop.className = 'v6-sh-vc-top';
    vcTop.innerHTML = `
      <div class="v6-sh-vc-title-wrap">
        <span class="v6-sh-vc-ic">🔊</span>
        <span class="v6-sh-vc-title">ボイスチャンネル</span>
        ${count > 0 ? `<span class="v6-vc-count-pill">${count}人</span>` : '<span class="v6-vc-idle-txt">待機中</span>'}
      </div>
    `;

    const vcBtns = document.createElement('div');
    vcBtns.className = 'v6-sh-vc-btns';
    if (joinedHere) {
      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'mini-link-btn v6-vc-act-btn' + (v6State.voiceMuted || v6State.voiceListenOnly ? ' is-muted' : '');
      muteBtn.textContent = v6State.voiceListenOnly ? '🎧 聞き専' : (v6State.voiceMuted ? '🔇 ミュート' : '🎤 ON');
      muteBtn.addEventListener('click', toggleVoiceMute);

      const ttsBtn = document.createElement('button');
      ttsBtn.type = 'button';
      ttsBtn.className = 'mini-link-btn v6-vc-act-btn' + (v6State.tts.enabled ? ' is-active' : '');
      ttsBtn.textContent = v6State.tts.enabled ? '🔊 読上ON' : '🔈 読上';
      ttsBtn.addEventListener('click', () => $('btn-v6-vb-tts')?.click());

      const leaveBtn = document.createElement('button');
      leaveBtn.type = 'button';
      leaveBtn.className = 'mini-link-btn danger-link v6-vc-act-btn';
      leaveBtn.textContent = '退出';
      leaveBtn.addEventListener('click', leaveInAppVoiceRoom);

      vcBtns.appendChild(muteBtn);
      vcBtns.appendChild(ttsBtn);
      vcBtns.appendChild(leaveBtn);
    } else {
      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'solid-action-btn v6-vc-join-btn' + (count > 0 ? ' is-live' : '');
      joinBtn.textContent = count > 0 ? '🎙 参加' : '🎙 通話開始';
      joinBtn.addEventListener('click', openVoiceJoinModal);
      vcBtns.appendChild(joinBtn);
    }
    vcTop.appendChild(vcBtns);
    vcCard.appendChild(vcTop);

    if (count > 0) {
      const memBox = document.createElement('div');
      memBox.className = 'v6-sh-vc-members';
      vcMembers.forEach((m) => {
        const prof = resolveUserProfile(m.uid, { fallbackName: m.name, fallbackAvatar: m.avatarUrl, fallbackSubName: m.subName });
        const rowBtn = document.createElement('button');
        rowBtn.type = 'button';
        rowBtn.className = 'v6-sh-vc-mem-row' + (m.speaking && !m.muted ? ' speaking' : '');
        const avHtml = prof.avatarUrl
          ? `<span class="v6-sh-mem-av has-img"><img src="${escapeHtml(prof.avatarUrl)}" alt=""></span>`
          : `<span class="v6-sh-mem-av" style="background:${escapeHtml(pickAvatarBgColor(m.uid || prof.mainName))}">${escapeHtml(prof.mainName.charAt(0) || '?')}</span>`;
        const stIc = m.listenOnly ? '🎧' : (m.muted ? '🔇' : '🎙');
        rowBtn.innerHTML = `${avHtml}<span class="v6-sh-vc-mem-name">${escapeHtml(prof.mainName)}</span><span class="v6-sh-vc-mem-st">${stIc}</span>`;
        rowBtn.addEventListener('click', () => openUserProfile(m.uid, { fallbackName: prof.mainName, fallbackAvatar: prof.avatarUrl, fallbackSubName: prof.subName }));
        memBox.appendChild(rowBtn);
      });
      vcCard.appendChild(memBox);
    }
  }

  // 3. Members List (Online first, clickable -> Profile Card)
  const memListEl = $('v6-sh-members-list');
  const memHeadEl = $('v6-sh-members-heading');
  if (memHeadEl) memHeadEl.textContent = `メンバー — ${members.length}`;
  if (memListEl) {
    memListEl.innerHTML = '';
    const resolved = members.map((uid) => resolveUserProfile(uid));
    resolved.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.mainName.localeCompare(b.mainName, 'ja');
    });

    resolved.forEach((prof) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'v6-sh-member-item' + (prof.online ? ' is-online' : ' is-offline');

      const avHtml = prof.avatarUrl
        ? `<img src="${escapeHtml(prof.avatarUrl)}" alt="">`
        : escapeHtml(prof.mainName.charAt(0) || '?');
      const avBg = prof.avatarUrl ? '' : `style="background:${escapeHtml(pickAvatarBgColor(prof.uid || prof.mainName))}"`;

      const subParts = [];
      if (prof.online && prof.activityText && prof.activityText !== '🟢 オンライン') {
        subParts.push(prof.activityText);
      }
      if (prof.customEmoji || prof.customText) {
        subParts.push(`${prof.customEmoji}${prof.customText}`.trim());
      } else if (prof.subName) {
        subParts.push(prof.subName);
      }
      const subLine = subParts.join(' ・ ');

      item.innerHTML = `
        <span class="v6-sh-mem-av-wrap">
          <span class="v6-sh-mem-av${prof.avatarUrl ? ' has-img' : ''}" ${avBg}>${avHtml}</span>
          <span class="v6-sh-mem-dot st-${escapeHtml(prof.online ? (prof.activityType || 'online') : 'offline')}"></span>
        </span>
        <span class="v6-sh-mem-text">
          <span class="v6-sh-mem-name">${escapeHtml(prof.mainName)}</span>
          ${subLine ? `<span class="v6-sh-mem-sub">${escapeHtml(subLine)}</span>` : ''}
        </span>
      `;
      item.addEventListener('click', () => openUserProfile(prof.uid, {
        fallbackName: prof.mainName,
        fallbackAvatar: prof.avatarUrl,
        fallbackSubName: prof.subName
      }));
      memListEl.appendChild(item);
    });
  }
}

function renderCleanRoomHeader() {
  const bar = $('v6-clean-room-bar');
  if (!bar) return;

  const chat = getActiveChatObj();
  if (!chat) return;

  const isGroup = chat.type === 'group';
  const activeTab = getBridge().getActiveRoomTab?.() || 'talk';
  const isFiles = activeTab === 'files';
  const activeCh = getActiveChannelObj();
  const desktop3 = window.innerWidth >= 1024;
  const tablet2 = window.innerWidth >= 820;

  // Back button visibility
  const backBtn = $('btn-v6-room-back-btn');
  if (backBtn) {
    const showBack = isGroup ? !desktop3 : !tablet2;
    backBtn.classList.toggle('hidden', !showBack);
    backBtn.textContent = isGroup ? '← 鯖' : '← 戻る';
  }

  // Title prefix & label
  const prefEl = $('v6-crb-prefix');
  const nameEl = $('v6-crb-name');
  if (isFiles) {
    if (prefEl) {
      prefEl.className = 'v6-crb-prefix';
      prefEl.textContent = '📁';
    }
    if (nameEl) nameEl.textContent = '共有ファイル';
  } else if (isGroup) {
    if (prefEl) {
      prefEl.className = 'v6-crb-prefix';
      prefEl.textContent = activeCh.type === 'announcement' ? '📢' : '#';
    }
    if (nameEl) nameEl.textContent = activeCh.name;
  } else {
    const myUid = getMyUid();
    const otherUid = (chat.members || []).find((u) => u !== myUid) || '';
    const otherProf = resolveUserProfile(otherUid, { fallbackName: getBridge().getChatDisplayTitle?.(chat) || chat.title });
    if (prefEl) {
      if (otherProf.avatarUrl) {
        prefEl.className = 'v6-crb-prefix v6-crb-dm-av has-img';
        prefEl.innerHTML = `<img src="${escapeHtml(otherProf.avatarUrl)}" alt="">`;
      } else {
        prefEl.className = 'v6-crb-prefix v6-crb-dm-av';
        prefEl.style.background = pickAvatarBgColor(otherUid || otherProf.mainName);
        prefEl.textContent = otherProf.mainName.charAt(0) || '?';
      }
    }
    if (nameEl) nameEl.textContent = otherProf.mainName;
  }

  // Files toggle button (for DMs, or quick switch back to Talk from Files)
  const hdrFilesBtn = $('btn-v6-hdr-files');
  if (hdrFilesBtn) {
    hdrFilesBtn.classList.toggle('hidden', isGroup && !isFiles);
    hdrFilesBtn.textContent = isFiles ? '💬' : '📁';
    hdrFilesBtn.title = isFiles ? 'トークへ戻る' : '共有ファイル';
  }

  // VC button (for DMs always, for Groups when live so it's visible even inside a channel)
  const hdrVcBtn = $('btn-v6-hdr-vc');
  const hdrVcCount = $('v6-hdr-vc-count');
  const joinedHere = Boolean(v6State.voiceActive && v6State.voiceChatId === chat.id);
  const vcCount = (joinedHere && v6State.voiceParticipants.length > 0)
    ? v6State.voiceParticipants.length
    : v6State.roomVoiceMembers.length;
  if (hdrVcBtn) {
    const showVcBtn = !isGroup || vcCount > 0 || joinedHere;
    hdrVcBtn.classList.toggle('hidden', !showVcBtn);
    hdrVcBtn.classList.toggle('is-live', vcCount > 0 || joinedHere);
  }
  if (hdrVcCount) {
    hdrVcCount.textContent = String(vcCount);
    hdrVcCount.classList.toggle('hidden', vcCount === 0);
  }

  // Pins button (only on Talk tab)
  const hdrPinsBtn = $('btn-v6-hdr-pins');
  const hdrPinsCount = $('v6-hdr-pins-count');
  const pinN = v6State.messages.filter((m) => m.pinned && !m.deleted).length;
  if (hdrPinsBtn) {
    hdrPinsBtn.classList.toggle('hidden', isFiles);
    hdrPinsBtn.classList.toggle('has-pins', pinN > 0);
  }
  if (hdrPinsCount) {
    hdrPinsCount.textContent = String(pinN);
    hdrPinsCount.classList.toggle('hidden', pinN === 0);
  }
}

function initV6Discord() {
  renderMyStatusButton();
  renderMyProfileBarUI();

  // My Profile Bar & Editor bindings
  $('v6-my-avatar-btn')?.addEventListener('click', openMyProfileModal);
  $('btn-v6-edit-profile')?.addEventListener('click', openMyProfileModal);
  const toggleProfBar = () => setProfileBarCollapsed(!isProfileBarCollapsed());
  $('btn-v6-toggle-profile')?.addEventListener('click', toggleProfBar);
  $('btn-v6-pb-hide')?.addEventListener('click', () => setProfileBarCollapsed(true));
  $('btn-v6-mp-close')?.addEventListener('click', () => $('v6-my-profile-modal')?.classList.add('hidden'));
  $('btn-v6-mp-cancel')?.addEventListener('click', () => $('v6-my-profile-modal')?.classList.add('hidden'));
  $('v6-my-profile-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-my-profile-modal')) $('v6-my-profile-modal')?.classList.add('hidden');
  });
  $('input-v6-mp-main')?.addEventListener('input', renderMyProfileEditorPreview);
  $('input-v6-mp-avatar')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    showToast('アイコンをアップロード中...');
    try {
      const url = await uploadRawFileToCloudinary(file, { isGif: file.type === 'image/gif' });
      v6State.editingMyAvatarUrl = url;
      renderMyProfileEditorPreview();
      showToast('アイコンを読み込みました（「保存する」で反映）');
    } catch (err) {
      await showAlert('アップロードエラー', err?.message || 'アイコンのアップロードに失敗しました');
    }
  });
  $('btn-v6-mp-avatar-del')?.addEventListener('click', () => {
    v6State.editingMyAvatarUrl = '';
    renderMyProfileEditorPreview();
  });
  $('btn-v6-mp-save')?.addEventListener('click', handleSaveMyProfile);

  // v6.4 Discord Server Hub & Clean Room Header bindings
  $('btn-v6-sh-back')?.addEventListener('click', () => {
    getBridge().navigateBackToChatList?.();
  });
  $('btn-v6-sh-settings')?.addEventListener('click', () => {
    getBridge().openRoomSettingsModal?.();
  });
  $('btn-v6-sh-add-ch')?.addEventListener('click', openChannelCreateModal);
  $('btn-v6-sh-files')?.addEventListener('click', () => {
    getBridge().navigateToChannelRoom?.('files');
    renderServerHub();
    renderCleanRoomHeader();
  });
  $('btn-v6-sh-collab')?.addEventListener('click', () => {
    $('btn-room-collab')?.click();
  });
  $('btn-v6-sh-add-member')?.addEventListener('click', () => {
    $('btn-room-add-member')?.click();
  });

  $('btn-v6-room-back-btn')?.addEventListener('click', () => {
    const chat = getActiveChatObj();
    if (chat?.type === 'group' && window.innerWidth < 1024) {
      getBridge().navigateToServerHub?.();
    } else {
      getBridge().navigateBackToChatList?.();
    }
  });
  $('btn-v6-room-header-title')?.addEventListener('click', () => {
    const chat = getActiveChatObj();
    if (!chat) return;
    if (chat.type === 'group') {
      if (window.innerWidth < 1024) {
        getBridge().navigateToServerHub?.();
      }
    } else {
      const otherUid = (chat.members || []).find((u) => u !== getMyUid()) || '';
      if (otherUid) openUserProfile(otherUid, { fallbackName: getBridge().getChatDisplayTitle?.(chat) || chat.title });
    }
  });
  $('btn-v6-hdr-files')?.addEventListener('click', () => {
    const cur = getBridge().getActiveRoomTab?.() || 'talk';
    getBridge().switchRoomTab?.(cur === 'files' ? 'talk' : 'files');
    renderCleanRoomHeader();
  });
  $('btn-v6-hdr-vc')?.addEventListener('click', () => {
    const chat = getActiveChatObj();
    if (v6State.voiceActive && v6State.voiceChatId === chat?.id) {
      if (chat?.type === 'group' && window.innerWidth < 1024) {
        getBridge().navigateToServerHub?.();
      } else {
        showToast('通話中です（下バーで操作できます）');
      }
      return;
    }
    openVoiceJoinModal();
  });
  $('btn-v6-hdr-pins')?.addEventListener('click', openPinsModal);
  $('btn-v6-hdr-settings')?.addEventListener('click', () => {
    getBridge().openRoomSettingsModal?.();
  });

  window.addEventListener('studyloop:room-tab-changed', () => {
    renderServerHub();
    renderCleanRoomHeader();
  });
  window.addEventListener('studyloop:layout-changed', () => {
    renderServerHub();
    renderCleanRoomHeader();
    if (v6State.voiceActive) renderVoiceBar();
  });

  // User Profile Card modal close
  $('btn-v6-prof-close')?.addEventListener('click', () => $('v6-profile-modal')?.classList.add('hidden'));
  $('v6-profile-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-profile-modal')) $('v6-profile-modal')?.classList.add('hidden');
  });

  // Observe #social-my-code so friendCode auto-syncs as soon as legacy social-view populates it
  const myCodeEl = $('social-my-code');
  if (myCodeEl) {
    new MutationObserver(() => {
      const code = getMyFriendCodeFromDom();
      if (code && code !== v6State.myProfile.friendCode) {
        v6State.myProfile = saveLocalMyProfile({ ...v6State.myProfile, friendCode: code });
        if (getMyUid()) {
          saveMyProfileToCloud(getMyUid(), v6State.myProfile);
          syncMyProfileAcrossChats(true);
        }
      }
    }).observe(myCodeEl, { childList: true, characterData: true, subtree: true });
  }

  // Keep floating voice bar visibility smartly synced when switching views/tabs
  const vbVisMo = new MutationObserver(() => {
    if (v6State.voiceActive) renderVoiceBar();
  });
  [$('social-modal'), $('social-room-panel'), $('v5-files-panel')].forEach((el) => {
    if (el) vbVisMo.observe(el, { attributes: true, attributeFilter: ['class'] });
  });

  // Capture-phase send interception so all messages support replies, mentions, edits, channels
  $('btn-chat-send')?.addEventListener('click', (e) => {
    if (!v6State.activeChatId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    handleV6ComposerSend();
  }, true);

  const autoGrowChatInput = () => {
    const el = $('social-chat-input');
    if (!el || el.tagName !== 'TEXTAREA') return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(116, Math.max(38, el.scrollHeight))}px`;
  };

  $('social-chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      if (!v6State.activeChatId) return;
      const isTouchDevice = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
      // On mobile/touch or Shift+Enter on PC: insert newline so multi-line `# 大文字` messages are easy to write!
      if (e.shiftKey || isTouchDevice) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      handleV6ComposerSend();
    } else if (e.key === 'Escape') {
      hideMentionPopup();
      toggleComposerTray(false);
    }
  }, true);

  $('social-chat-input')?.addEventListener('input', () => {
    updateMentionPopup();
    autoGrowChatInput();
  });

  // Spoiler tap-to-reveal inside message feed & thread
  document.addEventListener('click', (e) => {
    const sp = e.target.closest('.v6-md-spoiler');
    if (sp) sp.classList.toggle('revealed');
  });

  // Discord-style `+` Composer Tray
  $('btn-v6-composer-plus')?.addEventListener('click', () => toggleComposerTray());
  $('input-v6-chat-photo')?.addEventListener('change', (e) => {
    const files = e.target.files;
    if (files?.length) handleChatPhotoUpload(files);
    e.target.value = '';
  });
  $('input-v6-chat-file')?.addEventListener('change', (e) => {
    const files = e.target.files;
    if (files?.length) handleChatFileUpload(files);
    e.target.value = '';
  });
  $('btn-v6-tray-deck')?.addEventListener('click', () => {
    toggleComposerTray(false);
    $('btn-chat-share-deck')?.click();
  });
  $('btn-v6-tray-thread')?.addEventListener('click', openNewThreadModal);
  $('btn-v6-tray-select-share')?.addEventListener('click', () => enterSelectShareMode(''));
  $('btn-v6-tray-channel')?.addEventListener('click', () => {
    toggleComposerTray(false);
    openChannelCreateModal();
  });

  // Quick format chips in tray (# 大文字 etc.)
  $('v6-tray-fmt-bar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fmt]');
    if (!btn) return;
    const fmt = btn.dataset.fmt;
    if (fmt === 'h1') insertComposerFormat('# ', '', true);
    else if (fmt === 'h2') insertComposerFormat('## ', '', true);
    else if (fmt === 'h3') insertComposerFormat('### ', '', true);
    else if (fmt === 'sub') insertComposerFormat('-# ', '', true);
    else if (fmt === 'quote') insertComposerFormat('> ', '', true);
    else if (fmt === 'bold') insertComposerFormat('**', '**', false);
    else if (fmt === 'spoiler') insertComposerFormat('||', '||', false);
    toggleComposerTray(false);
  });

  // New Thread modal
  $('btn-v6-nt-close')?.addEventListener('click', () => $('v6-new-thread-modal')?.classList.add('hidden'));
  $('btn-v6-nt-cancel')?.addEventListener('click', () => $('v6-new-thread-modal')?.classList.add('hidden'));
  $('v6-new-thread-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-new-thread-modal')) $('v6-new-thread-modal')?.classList.add('hidden');
  });
  $('btn-v6-nt-create')?.addEventListener('click', handleCreateNewThread);

  // Select-to-Share bar
  $('btn-v6-select-share-cancel')?.addEventListener('click', exitSelectShareMode);
  $('btn-v6-select-share-go')?.addEventListener('click', () => {
    const picked = v6State.messages.filter((m) => v6State.selectedMsgIds.has(m.id));
    openSendToSharedModal(picked);
  });

  // Send-to-Shared modal
  $('btn-v6-ss-close')?.addEventListener('click', () => $('v6-send-shared-modal')?.classList.add('hidden'));
  $('btn-v6-ss-cancel')?.addEventListener('click', () => $('v6-send-shared-modal')?.classList.add('hidden'));
  $('v6-send-shared-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-send-shared-modal')) $('v6-send-shared-modal')?.classList.add('hidden');
  });
  $('btn-v6-ss-confirm')?.addEventListener('click', handleConfirmSendToShared);

  // Reply & Edit cancel
  $('btn-v6-reply-cancel')?.addEventListener('click', clearReplyState);
  $('btn-v6-edit-cancel')?.addEventListener('click', () => {
    clearEditState();
    if ($('social-chat-input')) $('social-chat-input').value = '';
  });

  // Discord-style Long-Press Action Sheet
  $('btn-v6-sheet-cancel')?.addEventListener('click', closeMessageActionSheet);
  $('v6-msg-sheet')?.addEventListener('click', (e) => {
    if (e.target === $('v6-msg-sheet')) closeMessageActionSheet();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMessageActionSheet();
  });

  // Pins modal
  $('btn-v6-pins')?.addEventListener('click', openPinsModal);
  $('btn-v6-pins-close')?.addEventListener('click', () => $('v6-pins-modal')?.classList.add('hidden'));
  $('v6-pins-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-pins-modal')) $('v6-pins-modal')?.classList.add('hidden');
  });

  // Thread modal
  $('btn-v6-thread-close')?.addEventListener('click', closeThreadModal);
  $('v6-thread-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-thread-modal')) closeThreadModal();
  });
  $('btn-v6-thread-send')?.addEventListener('click', handleSendThreadMessage);
  $('input-v6-thread-msg')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      handleSendThreadMessage();
    }
  });

  // Channel create & delete
  $('btn-v6-add-channel')?.addEventListener('click', openChannelCreateModal);
  $('btn-v6-channel-close')?.addEventListener('click', () => $('v6-channel-modal')?.classList.add('hidden'));
  $('v6-channel-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-channel-modal')) $('v6-channel-modal')?.classList.add('hidden');
  });
  $('btn-v6-channel-create')?.addEventListener('click', async () => {
    const name = ($('input-v6-channel-name')?.value || '').trim();
    const desc = ($('input-v6-channel-desc')?.value || '').trim();
    const isAnnounce = Boolean($('opt-v6-channel-announce')?.checked);
    if (!name) {
      showToast('チャンネル名を入力してください');
      return;
    }
    try {
      const newId = await createChannel(v6State.activeChatId, {
        name,
        type: isAnnounce ? 'announcement' : 'text',
        description: desc,
        uid: getMyUid(),
        userName: getMyName()
      });
      $('v6-channel-modal')?.classList.add('hidden');
      showToast(`チャンネル「${name}」を作成しました`);
      switchChannel(newId);
    } catch (err) {
      showAlert('チャンネル作成エラー', err?.message || 'Firestoreルールを確認してください');
    }
  });

  $('btn-v6-del-channel')?.addEventListener('click', async () => {
    const ch = getActiveChannelObj();
    if (ch.id === 'general') return;
    const ok = await showConfirm('チャンネルを削除', `チャンネル「#${ch.name}」を削除しますか？`);
    if (!ok) return;
    try {
      await deleteChannel(v6State.activeChatId, ch.id);
      showToast('チャンネルを削除しました');
      switchChannel('general');
    } catch (_) {
      showToast('削除に失敗しました');
    }
  });

  // Reaction popover close & custom emoji
  document.addEventListener('click', (e) => {
    const pop = $('v6-reaction-popover');
    if (pop && !pop.classList.contains('hidden') && !pop.contains(e.target)) {
      closeReactionPopover();
    }
  });
  $('btn-v6-custom-emoji-ok')?.addEventListener('click', () => {
    const val = ($('input-v6-custom-emoji')?.value || '').trim();
    if ($('input-v6-custom-emoji')) $('input-v6-custom-emoji').value = '';
    if (val) applyPickedReaction(val);
  });

  // Custom Status modal
  $('btn-v6-my-status')?.addEventListener('click', openCustomStatusModal);
  $('btn-v6-status-close')?.addEventListener('click', () => $('v6-status-modal')?.classList.add('hidden'));
  $('v6-status-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-status-modal')) $('v6-status-modal')?.classList.add('hidden');
  });
  $('btn-v6-status-save')?.addEventListener('click', async () => {
    const emoji = ($('input-v6-status-emoji')?.value || '').trim();
    const text = ($('input-v6-status-text')?.value || '').trim();
    v6State.customStatus = saveCustomStatusLocal({ emoji, text });
    renderMyStatusButton();
    $('v6-status-modal')?.classList.add('hidden');
    await syncCustomStatusToUser(getMyUid(), v6State.customStatus);
    await broadcastMyPresence(true, true);
    showToast('カスタムステータスを更新しました');
  });
  $('btn-v6-status-clear')?.addEventListener('click', async () => {
    v6State.customStatus = saveCustomStatusLocal({ emoji: '', text: '' });
    renderMyStatusButton();
    $('v6-status-modal')?.classList.add('hidden');
    await syncCustomStatusToUser(getMyUid(), v6State.customStatus);
    await broadcastMyPresence(true, true);
    showToast('ステータスをクリアしました');
  });

  // Pomodoro Auto-log controls
  $('opt-v6-autolog-enabled')?.addEventListener('change', (e) => {
    v6State.autoLog = saveAutoLogPrefs({
      ...v6State.autoLog,
      enabled: Boolean(e.target.checked),
      chatId: $('select-v6-autolog-chat')?.value || v6State.autoLog.chatId
    });
    showToast(v6State.autoLog.enabled ? '🤖 自習室の自動入退室アナウンスをONにしました' : '自動アナウンスをOFFにしました');
  });
  $('select-v6-autolog-chat')?.addEventListener('change', (e) => {
    v6State.autoLog = saveAutoLogPrefs({
      ...v6State.autoLog,
      chatId: String(e.target.value || '')
    });
  });
  setupPomodoroAutoLogObserver();

  // Voice join modal & floating voice bar
  $('btn-v6-voice-join')?.addEventListener('click', openVoiceJoinModal);
  $('btn-v6-vj-close')?.addEventListener('click', () => $('v6-voice-join-modal')?.classList.add('hidden'));
  $('v6-voice-join-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v6-voice-join-modal')) $('v6-voice-join-modal')?.classList.add('hidden');
  });
  $('btn-v6-vj-mic')?.addEventListener('click', () => {
    $('v6-voice-join-modal')?.classList.add('hidden');
    joinInAppVoiceRoom({ listenOnly: false });
  });
  $('btn-v6-vj-listen')?.addEventListener('click', () => {
    $('v6-voice-join-modal')?.classList.add('hidden');
    joinInAppVoiceRoom({ listenOnly: true });
  });

  $('btn-v6-vb-mute')?.addEventListener('click', toggleVoiceMute);
  $('btn-v6-vb-tts')?.addEventListener('click', () => {
    v6State.tts = saveTtsPrefs({ ...v6State.tts, enabled: !v6State.tts.enabled });
    renderVoiceBar();
    showToast(v6State.tts.enabled ? '🔊 チャット読み上げボットをONにしました' : '読み上げボットをOFFにしました');
    if (v6State.tts.enabled && 'speechSynthesis' in window) {
      try {
        const u = new SpeechSynthesisUtterance('読み上げを開始します');
        u.lang = 'ja-JP';
        u.rate = v6State.tts.rate;
        window.speechSynthesis.speak(u);
      } catch (_) {}
    }
  });
  $('select-v6-vb-tts-rate')?.addEventListener('change', (e) => {
    v6State.tts = saveTtsPrefs({ ...v6State.tts, rate: Number(e.target.value) || 1.15 });
  });
  $('btn-v6-vb-leave')?.addEventListener('click', leaveInAppVoiceRoom);

  // Events from v5-hub.js
  window.addEventListener('studyloop:active-chat-changed', (e) => {
    onActiveChatChanged(e.detail?.chatId || '', { force: Boolean(e.detail?.force) });
  });
  window.addEventListener('studyloop:force-resync', () => {
    const cid = getBridge().getActiveChatId?.() || v6State.activeChatId;
    if (cid) {
      onActiveChatChanged(cid, { force: true });
    }
    broadcastMyPresence(true, true);
  });
  window.addEventListener('studyloop:chats-updated', () => {
    syncAutoLogChatDropdown();
    syncMyProfileAcrossChats(false);
    broadcastMyPresence(false, true);
    renderMessagesList();
    renderVcStrip();
    renderServerHub();
    renderCleanRoomHeader();
  });

  // Presence heartbeat & lifecycle
  v6State.presenceTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      broadcastMyPresence(true, true);
      renderPresenceBar();
    }
  }, 90000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      broadcastMyPresence(true, true);
      publishMyChannelReadReceipt(false);
    }
  });
  window.addEventListener('pagehide', () => {
    broadcastMyPresence(true, false);
    if (v6State.voiceActive && v6State.voiceChatId && getMyUid()) {
      leaveVoicePresence(v6State.voiceChatId, getMyUid());
    }
  });

  // Observe view-study for instant "暗記中" activity updates
  const studyView = $('view-study');
  if (studyView) {
    new MutationObserver(() => broadcastMyPresence(false, true)).observe(studyView, { attributes: true, attributeFilter: ['class'] });
  }

  // Auth watcher
  watchAuthState((user) => {
    v6State.user = user || null;
    if (v6State.unsubCustomStatus) {
      v6State.unsubCustomStatus();
      v6State.unsubCustomStatus = null;
    }
    if (v6State.unsubMyProfile) {
      v6State.unsubMyProfile();
      v6State.unsubMyProfile = null;
    }
    if (user?.uid) {
      v6State.unsubCustomStatus = watchUserCustomStatus(user.uid, (st) => {
        v6State.customStatus = st;
        renderMyStatusButton();
        syncMyProfileAcrossChats(false);
        broadcastMyPresence(true, true);
      });
      v6State.unsubMyProfile = watchMyProfile(user.uid, (prof) => {
        v6State.myProfile = prof;
        renderMyProfileBarUI();
        syncMyProfileAcrossChats(false);
        renderMessagesList();
      });
      setTimeout(() => {
        renderMyProfileBarUI();
        syncAutoLogChatDropdown();
        syncMyProfileAcrossChats(false);
        broadcastMyPresence(true, true);
      }, 900);
    } else {
      applyProfileBarCollapsedState();
      leaveInAppVoiceRoom();
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initV6Discord);
} else {
  initV6Discord();
}

window.__studyloopV6 = {
  openUserProfile,
  openMyProfileModal,
  renderVcStrip
};
