import {
  collection,
  doc,
  setDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db, watchAuthState, getCurrentUser } from './firebase-sync.js';
import { uploadRawFileToCloudinary, isRemoteImageUrl } from './cloudinary-service.js';
import { renderContent, escapeHtml } from './math-renderer.js';
import { showAlert, showConfirm, showToast } from './views/modal.js';
import {
  QUICK_GIF_TAGS,
  extractGifUrlFromText,
  formatGifMessagePayload,
  loadLocalPersonalGifs,
  watchPersonalGifs,
  togglePersonalGifFavorite,
  uploadPersonalGifFile,
  searchGifsViaGas,
  resolveGasUrl,
  loadGasOverrideUrl,
  saveGasOverrideUrl
} from './v5-gif-service.js';
import {
  FILE_CATEGORIES,
  MAX_ATTACHMENT_BYTES,
  formatFileSize,
  getAttachmentMetaIcon,
  uploadRoomFileAttachment,
  downloadRoomFileAttachment,
  deleteRoomFileAttachmentBlob,
  watchRoomFiles,
  createRoomFile,
  updateRoomFile,
  deleteRoomFile,
  watchRoomFileFolders,
  createRoomFileFolder,
  renameRoomFileFolder,
  deleteRoomFileFolder
} from './v5-files-service.js';
import {
  loadNotifPrefs,
  saveNotifPrefs,
  getActiveVapidKey,
  markChatAsRead,
  countUnreadChats,
  fetchChatUnreadCount,
  playNotifChime,
  showSystemNotification,
  registerFcmPushToken,
  sendPushToChatMembers
} from './v5-push-service.js';

const $ = (id) => document.getElementById(id);

function formatRelativeTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function toTimestampMs(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

const state = {
  user: null,
  chats: [],
  activeChatId: '',
  activeRoomTab: 'talk',
  files: [],
  fileFolders: [],
  activeFileFolderId: '',
  unsubFileFolders: null,
  editingFolderId: '',
  activeFileId: '',
  fileMode: 'list',
  editingFileImages: [],
  editingFileAttachments: [],
  removedAttachmentIds: [],
  previewDocEntry: null,
  editingFileKind: 'note',
  personalGifs: loadLocalPersonalGifs(),
  gifTab: 'fav',
  gifSearchResults: [],
  gifLoading: false,
  gifApiNotConfigured: false,
  gifApiError: '',
  lastBgmSubTab: 'audio',
  pendingFocusMode: null,
  unsubChats: null,
  unsubFiles: null,
  unsubGifs: null,
  chatsSnapshotPrimed: false,
  lastSeenMsgTsByChat: new Map(),
  toastTimer: null,
  pendingDeepLinkChatId: '',
  unreadCountByChat: new Map(),
  unreadFetchedTsByChat: new Map(),
  favDeckKeys: new Set(),
  favDeckFilterOnly: false,
  unsubFavDecks: null,
  decoratingChatList: false,
  decoratingDeckList: false,
  knownChatIds: new Set(),
  groupCreatePendingAt: 0,
  syncingLegacyClick: false,
  lastHiddenAt: 0,
  syncState: 'connecting',
  chatNavScreen: 'list'
};

function setupFocusAndBgmSplit() {
  const focusModal = $('focus-modal');
  const focusTitle = focusModal?.querySelector('.modal-title');
  const btnHomeTimer = $('btn-open-focus');
  const btnHomeBgm = $('btn-open-bgm');
  const btnStudyFocus = $('btn-study-focus');
  const tabTimer = $('btn-focus-tab-timer');
  const tabAudio = $('btn-focus-tab-audio');
  const tabMusic = $('btn-focus-tab-music');

  if (!focusModal) return;

  const applyFocusMode = (mode) => {
    focusModal.dataset.focusMode = mode;
    if (mode === 'timer') {
      if (focusTitle) focusTitle.textContent = 'ポモドーロタイマー';
      tabTimer?.click();
    } else if (mode === 'bgm') {
      if (focusTitle) focusTitle.textContent = 'BGM・ノイズ調合';
      if (state.lastBgmSubTab === 'music') tabMusic?.click();
      else tabAudio?.click();
    } else {
      if (focusTitle) focusTitle.textContent = '集中タイマー・BGM';
    }
  };

  tabAudio?.addEventListener('click', () => { state.lastBgmSubTab = 'audio'; });
  tabMusic?.addEventListener('click', () => { state.lastBgmSubTab = 'music'; });

  btnHomeTimer?.addEventListener('click', () => {
    if (!state.pendingFocusMode) {
      state.pendingFocusMode = 'timer';
    }
    const mode = state.pendingFocusMode;
    state.pendingFocusMode = null;
    requestAnimationFrame(() => applyFocusMode(mode));
  });

  btnHomeBgm?.addEventListener('click', () => {
    state.pendingFocusMode = 'bgm';
    btnHomeTimer?.click();
  });

  btnStudyFocus?.addEventListener('click', () => {
    state.pendingFocusMode = 'all';
    requestAnimationFrame(() => {
      applyFocusMode('all');
      state.pendingFocusMode = null;
    });
  });

  const updateActiveDots = () => {
    const toggleText = ($('btn-focus-toggle')?.textContent || '').trim();
    const timerRunning = toggleText.includes('停止') || toggleText.includes('一時');
    const noiseBadge = ($('noise-status-badge')?.textContent || '').trim();
    const noisePlaying = noiseBadge.includes('再生');
    const embedOpen = Boolean($('embed-player-card') && !$('embed-player-card').classList.contains('hidden'));
    const bgmPlaying = noisePlaying || embedOpen;

    $('focus-active-dot')?.classList.toggle('hidden', !timerRunning);
    $('bgm-active-dot')?.classList.toggle('hidden', !bgmPlaying);
  };

  const mo = new MutationObserver(updateActiveDots);
  [$('btn-focus-toggle'), $('noise-status-badge'), $('embed-player-card')].forEach((el) => {
    if (el) mo.observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  updateActiveDots();
}

function isDesktop3Col() {
  return window.innerWidth >= 1024;
}

function isTabletOrWider() {
  return window.innerWidth >= 820;
}

function applyResponsiveChatLayout() {
  const mainSec = $('social-main-section');
  const homePanels = $('social-home-panels');
  const serverHub = $('v6-server-hub');
  const roomPanel = $('social-room-panel');
  const placeholder = $('v5-desktop-room-placeholder');
  const socialModal = $('social-modal');

  if (!mainSec) return;

  const activeChat = state.chats.find((c) => c.id === state.activeChatId) || null;
  const isGroup = Boolean(activeChat && activeChat.type === 'group');
  const subPanelOpen = ['social-group-panel', 'social-collab-panel', 'social-collab-detail-panel']
    .some((id) => $(id) && !$(id).classList.contains('hidden'));

  const desktop3 = isDesktop3Col();
  const tablet2 = isTabletOrWider();

  mainSec.classList.toggle('v6-3col-server', desktop3 && isGroup);

  if (subPanelOpen) {
    if (!tablet2) {
      homePanels?.classList.add('hidden');
      serverHub?.classList.add('hidden');
      roomPanel?.classList.add('hidden');
    } else {
      homePanels?.classList.remove('hidden');
      if (desktop3 && isGroup) serverHub?.classList.remove('hidden');
      else serverHub?.classList.add('hidden');
      roomPanel?.classList.add('hidden');
    }
    placeholder?.classList.add('hidden');
    socialModal?.classList.toggle('v6-mobile-immersive', !tablet2);
    updateBottomNavState();
    return;
  }

  if (desktop3) {
    // PC / iPad Landscape: 3-column Discord for groups, 2-column for DMs
    homePanels?.classList.remove('hidden');
    if (activeChat) {
      if (isGroup) {
        serverHub?.classList.remove('hidden');
      } else {
        serverHub?.classList.add('hidden');
      }
      roomPanel?.classList.remove('hidden');
      placeholder?.classList.add('hidden');
    } else {
      serverHub?.classList.add('hidden');
      roomPanel?.classList.add('hidden');
      placeholder?.classList.remove('hidden');
    }
    socialModal?.classList.remove('v6-mobile-immersive');
  } else if (tablet2) {
    // Tablet (820-1023px): Col 1 = Chat List, Col 2 = Full Server Hub OR Room
    homePanels?.classList.remove('hidden');
    if (!activeChat || state.chatNavScreen === 'list') {
      serverHub?.classList.add('hidden');
      roomPanel?.classList.add('hidden');
      placeholder?.classList.remove('hidden');
    } else if (isGroup && state.chatNavScreen === 'server') {
      serverHub?.classList.remove('hidden');
      roomPanel?.classList.add('hidden');
      placeholder?.classList.add('hidden');
    } else {
      serverHub?.classList.add('hidden');
      roomPanel?.classList.remove('hidden');
      placeholder?.classList.add('hidden');
    }
    socialModal?.classList.remove('v6-mobile-immersive');
  } else {
    // Mobile (< 820px): Full-screen flow List -> Full-Page Server Hub -> Full-Screen Room
    placeholder?.classList.add('hidden');
    if (!activeChat || state.chatNavScreen === 'list') {
      homePanels?.classList.remove('hidden');
      serverHub?.classList.add('hidden');
      roomPanel?.classList.add('hidden');
      socialModal?.classList.remove('v6-mobile-immersive');
    } else if (isGroup && state.chatNavScreen === 'server') {
      homePanels?.classList.add('hidden');
      serverHub?.classList.remove('hidden');
      roomPanel?.classList.add('hidden');
      socialModal?.classList.add('v6-mobile-immersive');
    } else {
      homePanels?.classList.add('hidden');
      serverHub?.classList.add('hidden');
      roomPanel?.classList.remove('hidden');
      socialModal?.classList.add('v6-mobile-immersive');
    }
  }

  updateBottomNavState();
  window.dispatchEvent(new CustomEvent('studyloop:layout-changed', {
    detail: { screen: state.chatNavScreen, isGroup, desktop3, tablet2 }
  }));
}

function updateBottomNavState() {
  const nav = $('v5-bottom-nav');
  if (!nav) return;
  const viewHome = $('view-home');
  const viewDeck = $('view-deck');
  const viewStudy = $('view-study');
  const socialModal = $('social-modal');

  const chatOpen = Boolean(socialModal && !socialModal.classList.contains('hidden'));
  const homeVisible = Boolean(viewHome && !viewHome.classList.contains('hidden'));
  const deckVisible = Boolean(viewDeck && !viewDeck.classList.contains('hidden'));
  const studyVisible = Boolean(viewStudy && !viewStudy.classList.contains('hidden'));

  const roomVisible = Boolean($('social-room-panel') && !$('social-room-panel').classList.contains('hidden'));
  const serverVisible = Boolean($('v6-server-hub') && !$('v6-server-hub').classList.contains('hidden'));
  const isMobile = window.innerWidth < 820;
  const hideForMobileSub = chatOpen && (roomVisible || serverVisible) && isMobile;

  const shouldShow = (homeVisible || chatOpen) && !studyVisible && !deckVisible && !hideForMobileSub;
  nav.classList.toggle('hidden', !shouldShow);
  document.body.classList.toggle('v5-has-bottom-nav', shouldShow);

  $('btn-v5-nav-home')?.classList.toggle('active', !chatOpen);
  $('btn-v5-nav-chat')?.classList.toggle('active', chatOpen);
}

function getTotalUnreadCount() {
  let total = 0;
  state.unreadCountByChat.forEach((n) => {
    total += Math.max(0, Number(n || 0));
  });
  if (total === 0) {
    return countUnreadChats(state.chats, state.user?.uid);
  }
  return total;
}

function matchChatForRow(row, rowIdx) {
  const txt = (row.textContent || '').trim();
  const byExact = state.chats.find((c) => {
    const title = getChatDisplayTitle(c);
    return title && txt.includes(title);
  });
  return byExact || state.chats[rowIdx] || null;
}

function setSyncStatusUI(mode, label) {
  state.syncState = mode;
  const el = $('v6-sync-status');
  if (!el) return;
  el.className = `v6-sync-status state-${mode}`;
  el.innerHTML = `<span class="v6-sync-dot"></span>${escapeHtml(label)}`;
}

function formatChatListTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const isToday = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (isToday) return `${hh}:${mi}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mi}`;
}

function formatChatPreviewLine(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'メッセージはまだありません';
  if (/^\[GIF\]\s*https?:\/\//i.test(s) || /^https?:\/\/\S+\.(?:gif|webp)(?:\?\S*)?$/i.test(s) || /^https?:\/\/media\d*\.giphy\.com\//i.test(s)) {
    return '🎞 GIF';
  }
  return s.replace(/\s+/g, ' ').slice(0, 64);
}

function renderDirectChatsList() {
  const container = $('v6-direct-chats-list');
  if (!container) return;

  container.innerHTML = '';
  if (!state.user) {
    container.innerHTML = '<div class="v6-direct-empty">ログインするとチャット一覧が表示されます</div>';
    return;
  }

  if (state.chats.length === 0) {
    container.innerHTML = '<div class="v6-direct-empty">チャットはまだありません</div>';
    return;
  }

  const now = Date.now();
  const myUid = state.user?.uid || '';
  const frag = document.createDocumentFragment();
  state.chats.forEach((chat) => {
    const title = getChatDisplayTitle(chat);
    const isGroup = chat.type === 'group';
    const memberCount = Array.isArray(chat.members) ? chat.members.length : 0;
    const displayName = isGroup ? `${title} (${memberCount})` : title;
    const otherUid = !isGroup ? (chat.members || []).find((m) => m !== myUid) : '';
    const otherProf = otherUid && chat.memberProfiles ? chat.memberProfiles[otherUid] : null;
    const avatarUrl = isGroup
      ? String(chat.avatarUrl || '')
      : String(otherProf?.avatarUrl || '');
    const avatarChar = isGroup ? (title.charAt(0) || 'G') : (title.charAt(0) || '💬');
    const unread = Number(state.unreadCountByChat.get(chat.id) || 0);
    const isActive = Boolean(state.activeChatId && state.activeChatId === chat.id);
    const timeText = formatChatListTime(chat.lastMessageAtMs || chat.sortTs);
    const previewText = formatChatPreviewLine(chat.lastMessageText);

    // Count active (non-stale) VC members from parent chat summary
    const vcMap = chat.activeVoice && typeof chat.activeVoice === 'object' ? chat.activeVoice : {};
    const vcCount = Object.values(vcMap).filter((v) => v && now - Number(v.updatedAtMs || 0) < 180000).length;

    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'v6-direct-chat-row'
      + (isActive ? ' is-active' : '')
      + (unread > 0 ? ' has-unread' : '')
      + (vcCount > 0 ? ' has-live-vc' : '');
    row.dataset.chatId = chat.id;

    const avatarInner = avatarUrl && isRemoteImageUrl(avatarUrl)
      ? `<img src="${escapeHtml(avatarUrl)}" alt="" loading="lazy">`
      : escapeHtml(avatarChar);

    row.innerHTML = `
      <span class="v6-dc-avatar ${isGroup ? 'is-group' : 'is-dm'}${avatarUrl ? ' has-img' : ''}">${avatarInner}</span>
      <span class="v6-dc-main">
        <span class="v6-dc-top">
          <span class="v6-dc-title">${escapeHtml(displayName)}</span>
          <span class="v6-dc-time">${escapeHtml(timeText)}</span>
        </span>
        <span class="v6-dc-bottom">
          <span class="v6-dc-preview">${escapeHtml(previewText)}</span>
          <span class="v6-dc-badges-right">
            ${vcCount > 0 ? `<span class="v6-dc-vc-pill">🔊 ${vcCount}</span>` : ''}
            ${unread > 0 ? `<span class="v6-dc-badge">${unread >= 25 ? '25+' : unread}</span>` : ''}
          </span>
        </span>
      </span>
    `;

    row.addEventListener('click', () => {
      openDirectChatRoom(chat.id);
    });

    frag.appendChild(row);
  });

  container.appendChild(frag);
}

function decorateChatListUnreadBadges() {
  renderDirectChatsList();
}

async function refreshPerChatUnreadCounts(uid) {
  if (!uid) {
    state.unreadCountByChat.clear();
    state.unreadFetchedTsByChat.clear();
    updateUnreadBadges();
    decorateChatListUnreadBadges();
    return;
  }
  const socialOpen = Boolean($('social-modal') && !$('social-modal').classList.contains('hidden'));
  const roomOpen = Boolean($('social-room-panel') && !$('social-room-panel').classList.contains('hidden'));

  const jobs = state.chats.map(async (ch) => {
    const viewingThis = socialOpen && roomOpen && state.activeChatId === ch.id && document.visibilityState === 'visible';
    if (viewingThis || !ch.lastMessageAtMs || ch.lastSenderId === uid) {
      state.unreadCountByChat.set(ch.id, 0);
      state.unreadFetchedTsByChat.set(ch.id, ch.lastMessageAtMs || 0);
      return;
    }
    const prevFetchedTs = state.unreadFetchedTsByChat.get(ch.id) || 0;
    if (prevFetchedTs === ch.lastMessageAtMs && state.unreadCountByChat.has(ch.id)) {
      return;
    }
    const n = await fetchChatUnreadCount(ch, uid);
    state.unreadCountByChat.set(ch.id, n);
    state.unreadFetchedTsByChat.set(ch.id, ch.lastMessageAtMs);
  });

  await Promise.all(jobs);
  updateUnreadBadges();
  decorateChatListUnreadBadges();
}

function updateUnreadBadges() {
  const unread = getTotalUnreadCount();
  const navBadge = $('v5-nav-chat-badge');
  const homeDot = $('social-badge-dot');
  const heroBadge = $('v5-home-chat-unread');

  if (navBadge) {
    navBadge.textContent = unread > 99 ? '99+' : String(unread);
    navBadge.classList.toggle('hidden', unread === 0);
  }
  if (heroBadge) {
    heroBadge.textContent = unread > 0 ? `${unread}件の新着` : '';
    heroBadge.classList.toggle('hidden', unread === 0);
  }
  if (homeDot) {
    homeDot.classList.toggle('hidden', unread === 0);
  }
  document.title = unread > 0 ? `(${unread}) StudyLoop` : 'StudyLoop';
}

function openChatPage() {
  const socialModal = $('social-modal');
  if (socialModal && socialModal.classList.contains('hidden')) {
    $('btn-open-social')?.click();
  }
  updateBottomNavState();
}

function closeChatPage() {
  const socialModal = $('social-modal');
  if (socialModal && !socialModal.classList.contains('hidden')) {
    $('btn-social-close')?.click();
  }
  updateBottomNavState();
}

function getChatDisplayTitle(chat) {
  if (!chat) return 'チャット';
  if (chat.type === 'group') return chat.title || 'グループチャット';
  const myUid = state.user?.uid || '';
  const names = chat.memberNames && typeof chat.memberNames === 'object' ? chat.memberNames : {};
  const profiles = chat.memberProfiles && typeof chat.memberProfiles === 'object' ? chat.memberProfiles : {};
  const otherUid = (chat.members || []).find((m) => m !== myUid);
  if (otherUid && profiles[otherUid]?.mainName) return String(profiles[otherUid].mainName);
  if (otherUid && names[otherUid]) return String(names[otherUid]);
  return chat.title || 'チャット';
}

function getMyDisplayName() {
  const elName = ($('social-my-name')?.textContent || '').trim();
  if (elName && elName !== 'ユーザー') return elName;
  return state.user?.displayName || 'ユーザー';
}

function resolveChatByDomTitle() {
  const titleText = ($('social-room-title')?.textContent || '').trim();
  if (!titleText) return null;
  const exact = state.chats.find((c) => getChatDisplayTitle(c) === titleText);
  if (exact) return exact;
  return state.chats.find((c) => c.title === titleText) || null;
}

function syncRoomDomFromChat(chat) {
  if (!chat) return;
  const title = getChatDisplayTitle(chat);
  const titleEl = $('social-room-title');
  if (titleEl) titleEl.textContent = title;

  const isGroup = chat.type === 'group';
  const subEl = $('social-room-sub');
  if (subEl) {
    if (isGroup) {
      const names = chat.memberNames && typeof chat.memberNames === 'object' ? chat.memberNames : {};
      const members = Array.isArray(chat.members) ? chat.members : [];
      const memberStr = members.map((u) => names[u] || (u === state.user?.uid ? getMyDisplayName() : 'メンバー')).join('・');
      subEl.textContent = `${members.length}人: ${memberStr}`;
      subEl.classList.remove('hidden');
    } else {
      subEl.textContent = '';
      subEl.classList.add('hidden');
    }
  }

  $('social-room-subbar')?.classList.toggle('hidden', !isGroup);
}

function findMatchingLegacyChatRow(chat) {
  const legacyList = $('social-chats-list');
  if (!legacyList || !chat) return null;
  const rows = Array.from(legacyList.children);
  if (rows.length === 0) return null;

  // 1. Direct data-chat-id match if legacy row has it
  const byAttr = rows.find((r) => (r.dataset?.chatId || r.dataset?.id || r.getAttribute('data-chat-id')) === chat.id);
  if (byAttr) return byAttr;

  // 2. Exact title match on first heading/title element (prevents short-name substring collisions like "全")
  const title = getChatDisplayTitle(chat);
  const memberCount = Array.isArray(chat.members) ? chat.members.length : 0;
  const groupTitleWithCount = chat.type === 'group' ? `${title} (${memberCount})` : title;

  const byExactHeader = rows.find((r) => {
    const h = r.querySelector('.chat-title, .social-chat-title, strong, h4, .title');
    if (h) {
      const ht = (h.textContent || '').trim();
      if (ht === groupTitleWithCount || ht === title) return true;
    }
    const firstLine = (r.innerText || r.textContent || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    return firstLine === groupTitleWithCount || firstLine === title;
  });
  return byExactHeader || null;
}

function openDirectChatRoom(chatId, { force = false, preferRoom = false } = {}) {
  const clean = String(chatId || '').trim();
  if (!clean) return;
  const chat = state.chats.find((c) => c.id === clean) || null;
  const isGroup = Boolean(chat && chat.type === 'group');

  openChatPage();

  // Close group/collab subpanels
  $('social-group-panel')?.classList.add('hidden');
  $('social-collab-panel')?.classList.add('hidden');
  $('social-collab-detail-panel')?.classList.add('hidden');

  if (isGroup && !preferRoom && !isDesktop3Col()) {
    state.chatNavScreen = 'server';
  } else {
    state.chatNavScreen = 'room';
  }

  // Sync legacy social-view.js selection in background so Deck Sharing / Collab / Add Member / Leave work seamlessly
  if (chat) {
    syncRoomDomFromChat(chat);
    const legacyRow = findMatchingLegacyChatRow(chat);
    if (legacyRow) {
      state.syncingLegacyClick = true;
      try {
        legacyRow.click();
      } catch (_) {}
      setTimeout(() => {
        state.syncingLegacyClick = false;
        syncRoomDomFromChat(chat);
        applyResponsiveChatLayout();
      }, 60);
    }
  }

  setActiveChatId(clean, { force });
  applyResponsiveChatLayout();
  renderDirectChatsList();
}

function navigateToServerHub() {
  state.chatNavScreen = 'server';
  applyResponsiveChatLayout();
}

function navigateToChannelRoom(tab = 'talk') {
  state.chatNavScreen = 'room';
  switchRoomTab(tab);
  applyResponsiveChatLayout();
}

function navigateBackToChatList() {
  state.chatNavScreen = 'list';
  $('social-room-panel')?.classList.add('hidden');
  $('v6-server-hub')?.classList.add('hidden');
  $('social-home-panels')?.classList.remove('hidden');
  applyResponsiveChatLayout();
}

function setActiveChatId(chatId, { force = false } = {}) {
  const clean = String(chatId || '').trim();
  if (!force && clean === state.activeChatId) {
    if (clean) {
      markChatAsRead(clean, Date.now());
      state.unreadCountByChat.set(clean, 0);
    }
    updateUnreadBadges();
    renderDirectChatsList();
    return;
  }
  state.activeChatId = clean;
  if (state.unsubFiles) {
    state.unsubFiles();
    state.unsubFiles = null;
  }
  if (state.unsubFileFolders) {
    state.unsubFileFolders();
    state.unsubFileFolders = null;
  }
  state.files = [];
  state.fileFolders = [];
  state.activeFileFolderId = '';
  state.activeFileId = '';
  state.fileMode = 'list';

  if (clean) {
    markChatAsRead(clean, Date.now());
    state.unreadCountByChat.set(clean, 0);
    updateUnreadBadges();
    renderDirectChatsList();
    startWatchingRoomFiles(clean);
  } else {
    renderFilesCountBadge();
    renderDirectChatsList();
  }
  switchRoomTab('talk');
  window.dispatchEvent(new CustomEvent('studyloop:active-chat-changed', {
    detail: {
      chatId: state.activeChatId,
      chat: state.chats.find((c) => c.id === state.activeChatId) || null,
      force
    }
  }));
}

function openChatRoomById(chatId) {
  if (!chatId) {
    openChatPage();
    return;
  }
  if (state.chats.some((c) => c.id === chatId)) {
    openDirectChatRoom(chatId, { preferRoom: true });
    return;
  }
  state.pendingDeepLinkChatId = chatId;
  openChatPage();
}

function startWatchingUserChats(uid, { isResync = false } = {}) {
  if (state.unsubChats) {
    state.unsubChats();
    state.unsubChats = null;
  }
  if (!isResync) {
    state.chats = [];
    state.chatsSnapshotPrimed = false;
    state.lastSeenMsgTsByChat.clear();
    state.knownChatIds.clear();
  }

  if (!uid) {
    setSyncStatusUI('offline', '未ログイン');
    updateUnreadBadges();
    renderDirectChatsList();
    return;
  }

  setSyncStatusUI('connecting', isResync ? '再同期中...' : '接続中...');
  const q = query(collection(db, 'chats'), where('members', 'array-contains', uid));
  state.unsubChats = onSnapshot(
    q,
    (snap) => {
      const fromCacheOnly = Boolean(snap.metadata?.fromCache && !navigator.onLine);
      setSyncStatusUI(fromCacheOnly ? 'offline' : 'online', fromCacheOnly ? 'オフライン（キャッシュ）' : 'リアルタイム接続中');

      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        const lastMs = toTimestampMs(data.lastMessageAt) || toTimestampMs(data.updatedAt) || 0;
        const createdMs = toTimestampMs(data.createdAt) || Number(data.createdAtMs || 0) || 0;
        const sortTs = lastMs || createdMs || Date.now();
        list.push({
          id: d.id,
          type: data.type || 'dm',
          title: String(data.title || ''),
          avatarUrl: String(data.avatarUrl || ''),
          members: Array.isArray(data.members) ? data.members : [],
          memberNames: data.memberNames || {},
          memberProfiles: data.memberProfiles && typeof data.memberProfiles === 'object' ? data.memberProfiles : {},
          activeVoice: data.activeVoice && typeof data.activeVoice === 'object' ? data.activeVoice : {},
          lastMessageText: String(data.lastMessageText || ''),
          lastSenderId: String(data.lastSenderId || ''),
          lastSenderName: String(data.lastSenderName || ''),
          lastMessageAtMs: lastMs,
          createdAtMs: createdMs,
          sortTs
        });
      });
      list.sort((a, b) => (b.sortTs || 0) - (a.sortTs || 0));

      // Detect newly added group chats (e.g., right after creating a group or being invited)
      const newlyAddedChats = state.chatsSnapshotPrimed
        ? list.filter((c) => !state.knownChatIds.has(c.id))
        : [];
      state.knownChatIds = new Set(list.map((c) => c.id));
      state.chats = list;

      const socialOpen = Boolean($('social-modal') && !$('social-modal').classList.contains('hidden'));
      const roomOpen = Boolean($('social-room-panel') && !$('social-room-panel').classList.contains('hidden'));

      for (const ch of list) {
        const prevTs = state.lastSeenMsgTsByChat.get(ch.id) || 0;
        if (state.chatsSnapshotPrimed && ch.lastMessageAtMs > prevTs && ch.lastSenderId && ch.lastSenderId !== uid) {
          const viewingThisRoom = socialOpen && roomOpen && state.activeChatId === ch.id && document.visibilityState === 'visible';
          if (viewingThisRoom) {
            markChatAsRead(ch.id, ch.lastMessageAtMs);
            state.unreadCountByChat.set(ch.id, 0);
          } else {
            handleIncomingChatNotification(ch);
          }
        }
        state.lastSeenMsgTsByChat.set(ch.id, Math.max(prevTs, ch.lastMessageAtMs));
      }

      if (!state.chatsSnapshotPrimed) {
        state.chatsSnapshotPrimed = true;
        if (state.pendingDeepLinkChatId && list.some((c) => c.id === state.pendingDeepLinkChatId)) {
          const cid = state.pendingDeepLinkChatId;
          state.pendingDeepLinkChatId = '';
          openDirectChatRoom(cid);
        }
      } else if (newlyAddedChats.length > 0) {
        const recentCreate = Date.now() - state.groupCreatePendingAt < 12000;
        const newGroup = newlyAddedChats.find((c) => c.type === 'group') || newlyAddedChats[0];
        if (recentCreate && newGroup) {
          state.groupCreatePendingAt = 0;
          openDirectChatRoom(newGroup.id, { force: true });
          showToast(`グループ「${getChatDisplayTitle(newGroup)}」を反映しました`);
        }
      }

      // Keep active room metadata synced when members or title change
      if (state.activeChatId) {
        const activeObj = list.find((c) => c.id === state.activeChatId);
        if (activeObj) {
          syncRoomDomFromChat(activeObj);
        }
      } else if (roomOpen) {
        const found = resolveChatByDomTitle();
        if (found) setActiveChatId(found.id);
      }

      renderDirectChatsList();
      updateUnreadBadges();
      refreshPerChatUnreadCounts(uid);
      window.dispatchEvent(new CustomEvent('studyloop:chats-updated', {
        detail: { chats: state.chats, activeChatId: state.activeChatId }
      }));
    },
    () => {
      setSyncStatusUI('offline', '再接続待機中（↻で再同期）');
    }
  );
}

function resyncAllRealtimeStreams({ manual = false } = {}) {
  const uid = state.user?.uid || getCurrentUser()?.uid || '';
  if (!uid) return;
  if (manual) showToast('チャットを再同期しています...');
  state.unreadFetchedTsByChat.clear();
  startWatchingUserChats(uid, { isResync: true });
  if (state.activeChatId) {
    startWatchingRoomFiles(state.activeChatId);
  }
  window.dispatchEvent(new CustomEvent('studyloop:force-resync'));
}

function renderFilesCountBadge() {
  const n = state.files.length;
  [$('v5-files-count-badge'), $('v6-sh-files-badge')].forEach((badge) => {
    if (!badge) return;
    badge.textContent = String(n);
    badge.classList.toggle('hidden', n === 0);
  });
}

function switchRoomTab(tab) {
  state.activeRoomTab = tab === 'files' ? 'files' : 'talk';
  const isFiles = state.activeRoomTab === 'files';

  $('btn-v5-room-tab-talk')?.classList.toggle('active', !isFiles);
  $('btn-v5-room-tab-files')?.classList.toggle('active', isFiles);

  const talkEls = [
    $('social-messages-list'),
    $('v6-channel-bar'),
    $('v6-vc-strip'),
    $('v6-presence-bar'),
    $('v6-channel-messages-list'),
    $('v6-channel-readonly-bar'),
    $('v6-reply-bar'),
    $('v6-edit-bar'),
    $('v6-mention-popup'),
    $('v6-composer-tray'),
    $('v6-chat-upload-progress'),
    $('v6-select-share-bar'),
    $('social-deck-picker'),
    $('social-edit-banner'),
    $('v5-gif-picker'),
    document.querySelector('#social-room-panel .social-composer')
  ];
  talkEls.forEach((el) => {
    if (!el) return;
    if (isFiles) el.classList.add('v5-tab-hidden');
    else el.classList.remove('v5-tab-hidden');
  });

  $('v5-files-panel')?.classList.toggle('hidden', !isFiles);
  if (isFiles) {
    if (!state.activeChatId) {
      const matched = resolveChatByDomTitle();
      if (matched) setActiveChatId(matched.id);
    }
    renderFilesPanel();
  }
  window.dispatchEvent(new CustomEvent('studyloop:room-tab-changed', {
    detail: { tab: state.activeRoomTab }
  }));
}

function startWatchingRoomFiles(chatId) {
  if (state.unsubFiles) {
    state.unsubFiles();
    state.unsubFiles = null;
  }
  if (state.unsubFileFolders) {
    state.unsubFileFolders();
    state.unsubFileFolders = null;
  }
  $('v5-files-perm-warn')?.classList.add('hidden');
  if (!chatId) return;

  state.unsubFiles = watchRoomFiles(
    chatId,
    (files) => {
      state.files = files;
      renderFilesCountBadge();
      if (state.activeRoomTab === 'files' && state.fileMode !== 'edit') {
        renderFilesPanel();
      }
    },
    (err) => {
      if (String(err?.code || '').includes('permission') || String(err?.message || '').includes('permission')) {
        $('v5-files-perm-warn')?.classList.remove('hidden');
      }
    }
  );

  state.unsubFileFolders = watchRoomFileFolders(
    chatId,
    (folders) => {
      state.fileFolders = folders;
      if (state.activeFileFolderId && !folders.some((fo) => fo.id === state.activeFileFolderId)) {
        state.activeFileFolderId = '';
      }
      populateFileFolderSelect();
      if (state.activeRoomTab === 'files' && state.fileMode !== 'edit') {
        renderFilesPanel();
      }
    },
    () => {}
  );
}

function getFileFolderName(folderId) {
  if (!folderId) return '';
  const f = state.fileFolders.find((x) => x.id === folderId);
  return f ? f.name : '';
}

function populateFileFolderSelect(selectedId = null) {
  const sel = $('select-v5-file-folder');
  if (!sel) return;
  const curVal = selectedId !== null ? String(selectedId || '') : sel.value;
  sel.innerHTML = '';
  const rootOpt = document.createElement('option');
  rootOpt.value = '';
  rootOpt.textContent = '📁 フォルダなし（ルート）';
  sel.appendChild(rootOpt);
  state.fileFolders.forEach((fo) => {
    const opt = document.createElement('option');
    opt.value = fo.id;
    opt.textContent = `📁 ${fo.name}`;
    sel.appendChild(opt);
  });
  if (curVal && state.fileFolders.some((fo) => fo.id === curVal)) {
    sel.value = curVal;
  } else {
    sel.value = '';
  }
}

function openFileFolderModal(existingFolder = null) {
  state.editingFolderId = existingFolder ? existingFolder.id : '';
  if ($('v5-ff-modal-title')) {
    $('v5-ff-modal-title').textContent = existingFolder ? 'フォルダ名を変更' : '新しいフォルダを作成';
  }
  const inp = $('input-v5-ff-name');
  if (inp) {
    inp.value = existingFolder ? existingFolder.name : '';
  }
  $('v5-file-folder-modal')?.classList.remove('hidden');
  setTimeout(() => inp?.focus(), 40);
}

function closeFileFolderModal() {
  $('v5-file-folder-modal')?.classList.add('hidden');
  state.editingFolderId = '';
}

function openFileMoveModal(file) {
  const modal = $('v5-file-move-modal');
  const listEl = $('v5-fm-list');
  if (!modal || !listEl || !file) return;

  listEl.innerHTML = '';
  const options = [
    { id: '', label: '📂 フォルダなし（ルート）' },
    ...state.fileFolders.map((fo) => ({ id: fo.id, label: `📁 ${fo.name}` }))
  ];

  options.forEach((opt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isCur = String(file.folderId || '') === opt.id;
    btn.className = 'v5-fm-item' + (isCur ? ' active' : '');
    btn.innerHTML = `<span>${escapeHtml(opt.label)}</span>${isCur ? '<span class="v5-fm-cur">現在</span>' : ''}`;
    btn.addEventListener('click', async () => {
      modal.classList.add('hidden');
      if (isCur || !state.activeChatId || !state.user) return;
      try {
        await updateRoomFile(state.activeChatId, file.id, { folderId: opt.id }, state.user, getMyDisplayName());
        showToast(opt.id ? `「${getFileFolderName(opt.id)}」へ移動しました` : 'ルートへ移動しました');
      } catch (err) {
        showToast(err?.message || 'フォルダ移動に失敗しました');
      }
    });
    listEl.appendChild(btn);
  });

  modal.classList.remove('hidden');
}

function renderRichNoteBody(container, rawBody, fileObj) {
  container.innerHTML = '';
  const lines = String(rawBody || '').split(/\r?\n/);

  lines.forEach((line, lineIdx) => {
    const checkMatch = line.match(/^\s*-\s*\[([ xX])\]\s*(.*)$/);
    if (checkMatch) {
      const checked = checkMatch[1].toLowerCase() === 'x';
      const label = checkMatch[2] || '';
      const row = document.createElement('label');
      row.className = 'v5-note-check-row' + (checked ? ' is-done' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.addEventListener('change', async () => {
        if (!state.activeChatId || !fileObj || !state.user) return;
        const nextLines = String(fileObj.body || '').split(/\r?\n/);
        if (lineIdx >= nextLines.length) return;
        nextLines[lineIdx] = cb.checked
          ? nextLines[lineIdx].replace(/^\s*-\s*\[ \]/, '- [x]')
          : nextLines[lineIdx].replace(/^\s*-\s*\[[xX]\]/, '- [ ]');
        try {
          await updateRoomFile(state.activeChatId, fileObj.id, { body: nextLines.join('\n') }, state.user, getMyDisplayName());
        } catch (err) {
          cb.checked = !cb.checked;
          showToast(err?.message || 'チェックの保存に失敗しました');
        }
      });

      const span = document.createElement('span');
      span.className = 'v5-note-check-text';
      renderContent(span, label);
      row.appendChild(cb);
      row.appendChild(span);
      container.appendChild(row);
      return;
    }

    const headMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headMatch) {
      const h = document.createElement('div');
      h.className = `v5-note-heading h${headMatch[1].length}`;
      renderContent(h, headMatch[2]);
      container.appendChild(h);
      return;
    }

    if (!line.trim()) {
      const sp = document.createElement('div');
      sp.className = 'v5-note-spacer';
      container.appendChild(sp);
      return;
    }

    const p = document.createElement('div');
    p.className = 'v5-note-line';
    renderContent(p, line);
    container.appendChild(p);
  });
}

function renderFilesPanel() {
  const listView = $('v5-files-list-view');
  const detailView = $('v5-file-detail-view');
  const editView = $('v5-file-edit-view');
  if (!listView || !detailView || !editView) return;

  listView.classList.toggle('hidden', state.fileMode !== 'list');
  detailView.classList.toggle('hidden', state.fileMode !== 'view');
  editView.classList.toggle('hidden', state.fileMode !== 'edit');

  if (state.fileMode === 'list') {
    renderFilesList();
  } else if (state.fileMode === 'view') {
    const file = state.files.find((f) => f.id === state.activeFileId);
    if (!file) {
      state.fileMode = 'list';
      renderFilesPanel();
      return;
    }
    renderFileDetail(file);
  }
}

function renderFilesList() {
  const listEl = $('v5-files-list');
  const foldersEl = $('v5-file-folders-list');
  const folderNav = $('v5-file-folder-nav');
  const folderTitleEl = $('v5-file-folder-title');
  if (!listEl) return;

  const q = ($('input-v5-files-search')?.value || '').trim().toLowerCase();
  const activeFolder = state.activeFileFolderId
    ? state.fileFolders.find((fo) => fo.id === state.activeFileFolderId) || null
    : null;

  // Folder breadcrumb nav (only when inside a folder & not searching)
  if (folderNav) {
    const showNav = Boolean(activeFolder && !q);
    folderNav.classList.toggle('hidden', !showNav);
    if (showNav && folderTitleEl) {
      const cnt = state.files.filter((f) => f.folderId === activeFolder.id).length;
      folderTitleEl.textContent = `📁 ${activeFolder.name} (${cnt})`;
    }
  }

  // Folders grid (shown at root, or filtered when searching)
  if (foldersEl) {
    foldersEl.innerHTML = '';
    const showFolders = !activeFolder;
    const matchedFolders = showFolders
      ? state.fileFolders.filter((fo) => !q || fo.name.toLowerCase().includes(q))
      : [];

    foldersEl.classList.toggle('hidden', matchedFolders.length === 0);
    matchedFolders.forEach((fo) => {
      const cnt = state.files.filter((f) => f.folderId === fo.id).length;
      const card = document.createElement('div');
      card.className = 'v5-file-folder-card';
      card.innerHTML = `
        <button type="button" class="v5-ff-card-main">
          <span class="v5-ff-icon">📁</span>
          <span class="v5-ff-name">${escapeHtml(fo.name)}</span>
          <span class="v5-ff-count">${cnt}件</span>
        </button>
        <div class="v5-ff-card-acts">
          <button type="button" class="v5-ff-act-btn" data-act="rename" title="名前変更">✏️</button>
          <button type="button" class="v5-ff-act-btn" data-act="delete" title="削除">🗑</button>
        </div>
      `;
      card.querySelector('.v5-ff-card-main')?.addEventListener('click', () => {
        state.activeFileFolderId = fo.id;
        if ($('input-v5-files-search')) $('input-v5-files-search').value = '';
        renderFilesList();
      });
      card.querySelector('[data-act="rename"]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openFileFolderModal(fo);
      });
      card.querySelector('[data-act="delete"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await showConfirm('フォルダを削除', `フォルダ「${fo.name}」を削除しますか？（中のファイルは消えずルートへ戻ります）`);
        if (!ok) return;
        try {
          await deleteRoomFileFolder(state.activeChatId, fo.id);
          showToast('フォルダを削除しました');
        } catch (err) {
          showToast(err?.message || 'フォルダの削除に失敗しました');
        }
      });
      foldersEl.appendChild(card);
    });
  }

  const validFolderIds = new Set(state.fileFolders.map((fo) => fo.id));

  const filtered = state.files.filter((f) => {
    const fName = getFileFolderName(f.folderId).toLowerCase();
    if (q) {
      return f.title.toLowerCase().includes(q)
        || f.body.toLowerCase().includes(q)
        || f.category.toLowerCase().includes(q)
        || f.updatedByName.toLowerCase().includes(q)
        || fName.includes(q);
    }
    if (activeFolder) {
      return f.folderId === activeFolder.id;
    }
    // Root view: show files not in any existing folder
    return !f.folderId || !validFolderIds.has(f.folderId);
  });

  listEl.innerHTML = '';
  const hasVisibleFolders = Boolean(foldersEl && !foldersEl.classList.contains('hidden'));
  if (filtered.length === 0) {
    if (!hasVisibleFolders || activeFolder || q) {
      const empty = document.createElement('div');
      empty.className = 'v5-empty-box';
      empty.innerHTML = q
        ? '一致する共有ファイルがありません'
        : (activeFolder
            ? 'このフォルダは空です'
            : '共有ファイルはまだありません');
      listEl.appendChild(empty);
    }
    return;
  }

  filtered.forEach((f) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'v5-file-card' + (f.pinned ? ' is-pinned' : '');

    const atts = Array.isArray(f.attachments) ? f.attachments : [];
    const firstAttMeta = atts.length > 0 ? getAttachmentMetaIcon(atts[0].name, atts[0].mimeType) : null;
    const icon = firstAttMeta ? firstAttMeta.icon : (f.images.length > 0 && !f.body.trim() ? '🖼' : (f.kind === 'asset' ? '📎' : '📝'));
    const attSummary = atts.length > 0
      ? atts.map((a) => `${a.name} (${formatFileSize(a.size)})`).join(' / ').slice(0, 80)
      : '';
    const preview = f.body.replace(/\s+/g, ' ').trim().slice(0, 72)
      || attSummary
      || (f.linkUrl ? f.linkUrl.slice(0, 60) : (f.images.length ? `写真 ${f.images.length}枚` : ''));
    const folderLabel = q ? getFileFolderName(f.folderId) : '';

    card.innerHTML = `
      <div class="v5-file-card-top">
        <span class="v5-file-kind">${icon}</span>
        <span class="v5-file-title">${escapeHtml(f.title)}</span>
        ${f.pinned ? '<span class="v5-file-pin-tag">固定</span>' : ''}
        <span class="v5-file-cat-pill">${escapeHtml(f.category)}</span>
      </div>
      ${preview ? `<div class="v5-file-preview">${escapeHtml(preview)}</div>` : ''}
      <div class="v5-file-meta">
        <span>更新: ${escapeHtml(f.updatedByName)} ・ ${formatRelativeTime(f.updatedAt)}</span>
        <span class="v5-file-meta-right">
          ${folderLabel ? `<span class="v5-file-folder-pill">📁 ${escapeHtml(folderLabel)}</span>` : ''}
          ${atts.length > 0 ? `<span class="v5-file-att-badge">${firstAttMeta.badge} ${atts.length > 1 ? `×${atts.length}` : formatFileSize(atts[0].size)}</span>` : ''}
          ${f.images.length > 0 ? `<span class="v5-file-img-badge">🖼 ${f.images.length}</span>` : ''}
        </span>
      </div>
    `;
    card.addEventListener('click', () => {
      state.activeFileId = f.id;
      state.fileMode = 'view';
      renderFilesPanel();
    });
    listEl.appendChild(card);
  });
}

function renderFileDetail(file) {
  const titleEl = $('v5-detail-title');
  const metaEl = $('v5-detail-meta');
  const catEl = $('v5-detail-cat');
  const linkWrap = $('v5-detail-link-wrap');
  const linkAnchor = $('v5-detail-link');
  const bodyEl = $('v5-detail-body');
  const imgsEl = $('v5-detail-images');
  const pinBtn = $('btn-v5-file-pin');

  if (titleEl) titleEl.textContent = file.title;
  if (catEl) catEl.textContent = file.category;
  const folderPill = $('v5-detail-folder');
  if (folderPill) {
    const fn = getFileFolderName(file.folderId);
    folderPill.textContent = fn ? `📁 ${fn}` : '';
    folderPill.classList.toggle('hidden', !fn);
  }
  if (metaEl) metaEl.textContent = `最終編集: ${file.updatedByName}（${formatRelativeTime(file.updatedAt)}）`;
  if (pinBtn) {
    pinBtn.textContent = file.pinned ? '固定解除' : 'ピン固定';
    pinBtn.classList.toggle('primary-pill', file.pinned);
  }

  if (linkWrap && linkAnchor) {
    if (file.linkUrl && /^https?:\/\//i.test(file.linkUrl)) {
      linkWrap.classList.remove('hidden');
      linkAnchor.href = file.linkUrl;
      linkAnchor.textContent = file.linkUrl;
    } else {
      linkWrap.classList.add('hidden');
    }
  }

  if (bodyEl) {
    if (file.body.trim()) {
      bodyEl.classList.remove('hidden');
      renderRichNoteBody(bodyEl, file.body, file);
    } else {
      bodyEl.classList.add('hidden');
      bodyEl.innerHTML = '';
    }
  }

  const attsEl = $('v5-detail-attachments');
  const atts = Array.isArray(file.attachments) ? file.attachments : [];
  if (attsEl) {
    attsEl.innerHTML = '';
    attsEl.classList.toggle('hidden', atts.length === 0);
    atts.forEach((att) => {
      const meta = getAttachmentMetaIcon(att.name, att.mimeType);
      const row = document.createElement('div');
      row.className = 'v5-att-card';
      row.innerHTML = `
        <div class="v5-att-info">
          <span class="v5-att-ic">${meta.icon}</span>
          <div class="v5-att-text">
            <div class="v5-att-name">${escapeHtml(att.name)}</div>
            <div class="v5-att-sub">${escapeHtml(meta.badge)} ・ ${escapeHtml(formatFileSize(att.size))}</div>
          </div>
        </div>
        <div class="v5-att-actions">
          <button type="button" class="mini-link-btn primary-pill" data-act="open">👁 開く</button>
          <button type="button" class="mini-link-btn" data-act="download">⬇ 保存</button>
        </div>
      `;
      row.querySelector('[data-act="open"]')?.addEventListener('click', () => openAttachmentPreview(att));
      row.querySelector('[data-act="download"]')?.addEventListener('click', () => triggerAttachmentDownload(att));
      attsEl.appendChild(row);
    });
  }

  if (imgsEl) {
    imgsEl.innerHTML = '';
    imgsEl.classList.toggle('hidden', file.images.length === 0);
    file.images.forEach((url) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v5-detail-img-btn';
      const img = document.createElement('img');
      img.src = url;
      img.alt = '添付写真';
      img.loading = 'lazy';
      btn.appendChild(img);
      btn.addEventListener('click', () => openLightbox(url));
      imgsEl.appendChild(btn);
    });
  }
}

async function triggerAttachmentDownload(att) {
  if (!state.activeChatId || !att) return;
  showToast(`「${att.name}」を取得中...`);
  try {
    const { url } = await downloadRoomFileAttachment(state.activeChatId, att);
    const a = document.createElement('a');
    a.href = url;
    a.download = att.name || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`「${att.name}」を保存しました`);
  } catch (err) {
    await showAlert('ダウンロードエラー', err?.message || 'ファイルの読み込みに失敗しました');
  }
}

const PDFJS_VERSION = '3.11.174';
const PDFJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`;
let pdfJsLoadPromise = null;
let previewRenderSeq = 0;
let activePdfState = {
  doc: null,
  zoom: 1.0,
  rendering: false
};

function ensurePdfJsLoaded() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (pdfJsLoadPromise) return pdfJsLoadPromise;
  pdfJsLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${PDFJS_CDN_BASE}/build/pdf.min.js`;
    script.async = true;
    script.onload = () => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN_BASE}/build/pdf.worker.min.js`;
        resolve(window.pdfjsLib);
      } else {
        pdfJsLoadPromise = null;
        reject(new Error('PDF.js の初期化に失敗しました'));
      }
    };
    script.onerror = () => {
      pdfJsLoadPromise = null;
      reject(new Error('PDFビューアの読み込みに失敗しました'));
    };
    document.head.appendChild(script);
  });
  return pdfJsLoadPromise;
}

function cleanupActivePdfPreview() {
  previewRenderSeq += 1;
  if (activePdfState.doc) {
    try { activePdfState.doc.destroy(); } catch (_) {}
    activePdfState.doc = null;
  }
  activePdfState.rendering = false;
  $('v5-pdf-toolbar')?.classList.add('hidden');
}

async function renderPdfPagesToBody(pdfDoc, seq) {
  const bodyEl = $('v5-doc-preview-body');
  const pageInfo = $('v5-pdf-page-info');
  const zoomVal = $('v5-pdf-zoom-val');
  if (!bodyEl || !pdfDoc) return;

  activePdfState.rendering = true;
  const totalPages = pdfDoc.numPages;
  const zoom = activePdfState.zoom;
  if (zoomVal) zoomVal.textContent = `${Math.round(zoom * 100)}%`;
  if (pageInfo) pageInfo.textContent = `全${totalPages}ページ（描画中...）`;

  const pagesWrap = document.createElement('div');
  pagesWrap.className = 'v5-pdf-pages-wrap';
  bodyEl.innerHTML = '';
  bodyEl.appendChild(pagesWrap);

  const containerW = Math.max(240, (bodyEl.clientWidth || Math.min(window.innerWidth - 48, 720)) - 16);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.2);

  try {
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      if (seq !== previewRenderSeq) return;
      const page = await pdfDoc.getPage(pageNum);
      if (seq !== previewRenderSeq) return;

      const baseVp = page.getViewport({ scale: 1.0 });
      const fitScale = (containerW / baseVp.width) * zoom;
      const cssW = Math.floor(baseVp.width * fitScale);
      const cssH = Math.floor(baseVp.height * fitScale);
      const renderVp = page.getViewport({ scale: fitScale * dpr });

      const pageBox = document.createElement('div');
      pageBox.className = 'v5-pdf-page-box';

      const canvas = document.createElement('canvas');
      canvas.className = 'v5-pdf-canvas';
      canvas.width = Math.max(1, Math.floor(renderVp.width));
      canvas.height = Math.max(1, Math.floor(renderVp.height));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      const badge = document.createElement('div');
      badge.className = 'v5-pdf-page-num';
      badge.textContent = `${pageNum} / ${totalPages}`;

      pageBox.appendChild(canvas);
      pageBox.appendChild(badge);
      pagesWrap.appendChild(pageBox);

      const ctx = canvas.getContext('2d', { alpha: false });
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
      }
      if (seq !== previewRenderSeq) return;
      if (pageInfo) pageInfo.textContent = pageNum < totalPages ? `描画中 ${pageNum} / ${totalPages}` : `全${totalPages}ページ`;
    }
  } finally {
    if (seq === previewRenderSeq) {
      activePdfState.rendering = false;
      if (pageInfo) pageInfo.textContent = `全${totalPages}ページ`;
    }
  }
}

async function openAttachmentPreview(att) {
  const modal = $('v5-doc-preview-modal');
  const titleEl = $('v5-doc-preview-title');
  const bodyEl = $('v5-doc-preview-body');
  const openTabBtn = $('btn-v5-doc-open-tab');
  const dlBtn = $('btn-v5-doc-download');
  const pdfBar = $('v5-pdf-toolbar');
  if (!modal || !bodyEl || !state.activeChatId || !att) return;

  cleanupActivePdfPreview();
  const mySeq = ++previewRenderSeq;
  state.previewDocEntry = null;
  if (titleEl) titleEl.textContent = att.name;
  if (openTabBtn) openTabBtn.disabled = true;
  if (dlBtn) dlBtn.disabled = true;
  if (pdfBar) pdfBar.classList.add('hidden');
  bodyEl.innerHTML = '<div class="v5-empty-box">読み込み中...</div>';
  modal.classList.remove('hidden');

  try {
    const entry = await downloadRoomFileAttachment(state.activeChatId, att);
    if (mySeq !== previewRenderSeq) return;
    state.previewDocEntry = { ...entry, att };
    if (openTabBtn) openTabBtn.disabled = false;
    if (dlBtn) dlBtn.disabled = false;

    const meta = getAttachmentMetaIcon(att.name, att.mimeType);
    bodyEl.innerHTML = '';

    if (meta.kind === 'pdf') {
      try {
        bodyEl.innerHTML = '<div class="v5-empty-box">PDFを展開中...</div>';
        const pdfjsLib = await ensurePdfJsLoaded();
        if (mySeq !== previewRenderSeq) return;
        const buf = await entry.blob.arrayBuffer();
        if (mySeq !== previewRenderSeq) return;

        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buf),
          cMapUrl: `${PDFJS_CDN_BASE}/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${PDFJS_CDN_BASE}/standard_fonts/`
        });
        const pdfDoc = await loadingTask.promise;
        if (mySeq !== previewRenderSeq) {
          try { pdfDoc.destroy(); } catch (_) {}
          return;
        }
        activePdfState.doc = pdfDoc;
        activePdfState.zoom = 1.0;
        if (pdfBar) pdfBar.classList.remove('hidden');
        await renderPdfPagesToBody(pdfDoc, mySeq);
      } catch (pdfErr) {
        if (mySeq !== previewRenderSeq) return;
        if (pdfBar) pdfBar.classList.add('hidden');
        // Fallback to native iframe if PDF.js could not load (e.g. offline)
        const iframe = document.createElement('iframe');
        iframe.src = entry.url;
        iframe.className = 'v5-doc-preview-iframe';
        iframe.title = att.name;
        bodyEl.innerHTML = '';
        bodyEl.appendChild(iframe);
      }
    } else if (meta.kind === 'image') {
      const img = document.createElement('img');
      img.src = entry.url;
      img.alt = att.name;
      img.className = 'v5-doc-preview-img';
      bodyEl.appendChild(img);
    } else if (meta.kind === 'audio') {
      const audio = document.createElement('audio');
      audio.src = entry.url;
      audio.controls = true;
      audio.className = 'v5-doc-preview-audio';
      bodyEl.appendChild(audio);
    } else if (meta.kind === 'text') {
      const txt = await entry.blob.text();
      const pre = document.createElement('pre');
      pre.className = 'v5-doc-preview-text';
      pre.textContent = txt.slice(0, 120000);
      bodyEl.appendChild(pre);
    } else {
      bodyEl.innerHTML = `
        <div class="v5-empty-box">
          <div style="font-size:2.2rem; margin-bottom:8px;">${meta.icon}</div>
          <strong style="color:var(--text);">${escapeHtml(att.name)}</strong><br>
          <span>${escapeHtml(meta.badge)} ・ ${escapeHtml(formatFileSize(att.size))}</span>
        </div>
      `;
    }
  } catch (err) {
    if (mySeq !== previewRenderSeq) return;
    bodyEl.innerHTML = `<div class="v5-empty-box">${escapeHtml(err?.message || '読み込みに失敗しました')}</div>`;
  }
}

function renderEditAttachmentsPreview() {
  const wrap = $('v5-edit-attachments-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  state.editingFileAttachments.forEach((att, idx) => {
    const meta = getAttachmentMetaIcon(att.name, att.mimeType);
    const chip = document.createElement('div');
    chip.className = 'v5-edit-att-chip';
    chip.innerHTML = `
      <span class="v5-edit-att-ic">${meta.icon}</span>
      <span class="v5-edit-att-name">${escapeHtml(att.name)}</span>
      <span class="v5-edit-att-size">${escapeHtml(formatFileSize(att.size))}</span>
      <button type="button" class="v5-edit-att-del" aria-label="添付を削除">×</button>
    `;
    chip.querySelector('button')?.addEventListener('click', () => {
      const removed = state.editingFileAttachments.splice(idx, 1)[0];
      if (removed?.id) state.removedAttachmentIds.push(removed.id);
      renderEditAttachmentsPreview();
    });
    wrap.appendChild(chip);
  });
}

function setQuickUploadProgress(visible, label = '', pct = 0) {
  const box = $('v5-upload-progress-box');
  if (!box) return;
  box.classList.toggle('hidden', !visible);
  if ($('v5-upload-progress-label')) $('v5-upload-progress-label').textContent = label;
  if ($('v5-upload-progress-pct')) $('v5-upload-progress-pct').textContent = `${pct}%`;
  if ($('v5-upload-bar-fill')) $('v5-upload-bar-fill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function stripFileExtension(filename) {
  return String(filename || '').replace(/\.[^./\\]{1,8}$/, '').trim() || String(filename || '無題のファイル');
}

function renderEditImagesPreview() {
  const wrap = $('v5-edit-images-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  state.editingFileImages.forEach((url, idx) => {
    const item = document.createElement('div');
    item.className = 'v5-edit-img-chip';
    item.innerHTML = `<img src="${escapeHtml(url)}" alt="写真"><button type="button" class="v5-edit-img-del" aria-label="削除">×</button>`;
    item.querySelector('button')?.addEventListener('click', () => {
      state.editingFileImages.splice(idx, 1);
      renderEditImagesPreview();
    });
    wrap.appendChild(item);
  });
}

function openFileEditor(existingFile = null, kind = 'note') {
  state.fileMode = 'edit';
  state.activeFileId = existingFile ? existingFile.id : '';
  state.editingFileKind = existingFile ? existingFile.kind : kind;
  state.editingFileImages = existingFile ? [...existingFile.images] : [];
  state.editingFileAttachments = existingFile && Array.isArray(existingFile.attachments) ? [...existingFile.attachments] : [];
  state.removedAttachmentIds = [];

  const heading = $('v5-edit-heading');
  if (heading) {
    heading.textContent = existingFile
      ? '共有ファイルを編集'
      : (kind === 'asset' ? '写真・資料を追加' : '新しい共有ノート');
  }
  if ($('input-v5-file-title')) $('input-v5-file-title').value = existingFile ? existingFile.title : '';
  if ($('select-v5-file-cat')) {
    $('select-v5-file-cat').value = existingFile
      ? existingFile.category
      : (kind === 'asset' ? 'プリント・資料' : 'テスト範囲');
  }
  populateFileFolderSelect(existingFile ? (existingFile.folderId || '') : (state.activeFileFolderId || ''));
  if ($('input-v5-file-link')) $('input-v5-file-link').value = existingFile ? existingFile.linkUrl : '';
  if ($('input-v5-file-body')) $('input-v5-file-body').value = existingFile ? existingFile.body : '';

  renderEditImagesPreview();
  renderEditAttachmentsPreview();
  $('v5-edit-upload-status')?.classList.add('hidden');
  renderFilesPanel();
  setTimeout(() => $('input-v5-file-title')?.focus(), 50);
}

function isGifFavorited(url) {
  return state.personalGifs.some((g) => g.url === url);
}

function toggleGifPicker(forceOpen = null) {
  const picker = $('v5-gif-picker');
  if (!picker) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : picker.classList.contains('hidden');
  picker.classList.toggle('hidden', !open);
  $('btn-v5-open-gif')?.classList.toggle('active', open);
  if (open) {
    if (state.gifTab === 'browse' && state.gifSearchResults.length === 0 && !state.gifLoading) {
      runGifSearch('');
    } else {
      renderGifPickerContent();
    }
  }
}

function switchGifTab(tab) {
  state.gifTab = tab;
  $('btn-v5-gif-tab-fav')?.classList.toggle('active', tab === 'fav');
  $('btn-v5-gif-tab-browse')?.classList.toggle('active', tab === 'browse');
  $('btn-v5-gif-tab-add')?.classList.toggle('active', tab === 'add');

  $('v5-gif-search-wrap')?.classList.toggle('hidden', tab === 'add');
  $('v5-gif-tags-row')?.classList.toggle('hidden', tab !== 'browse');
  $('v5-gif-grid')?.classList.toggle('hidden', tab === 'add');
  $('v5-gif-add-panel')?.classList.toggle('hidden', tab !== 'add');

  const searchInput = $('input-v5-gif-search');
  if (searchInput) {
    searchInput.placeholder = tab === 'fav'
      ? 'お気に入りGIFを絞り込み...'
      : 'GIFを検索';
  }

  if (tab === 'browse' && state.gifSearchResults.length === 0 && !state.gifLoading) {
    runGifSearch(searchInput?.value || '');
  } else {
    renderGifPickerContent();
  }
}

let gifSearchSeq = 0;
async function runGifSearch(q) {
  const mySeq = ++gifSearchSeq;
  state.gifLoading = true;
  state.gifApiError = '';
  renderGifPickerContent();

  const res = await searchGifsViaGas(q, 24);
  if (mySeq !== gifSearchSeq) return;
  state.gifLoading = false;
  if (res.ok) {
    state.gifSearchResults = res.items;
    state.gifApiNotConfigured = false;
    state.gifApiError = '';
  } else {
    state.gifSearchResults = [];
    state.gifApiNotConfigured = Boolean(res.notConfigured);
    state.gifApiError = res.error || 'GIF検索に失敗しました';
  }
  renderGifPickerContent();
}

function sendGifToActiveChat(url) {
  if (!isRemoteImageUrl(url)) return;
  const input = $('social-chat-input');
  const sendBtn = $('btn-chat-send');
  if (!input || !sendBtn) return;

  const payload = formatGifMessagePayload(url);
  input.value = payload;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  toggleGifPicker(false);
  sendBtn.click();
}

function renderGifPickerContent() {
  const grid = $('v5-gif-grid');
  const hint = $('v5-gif-api-hint');
  if (!grid) return;

  if (hint) {
    hint.classList.toggle('hidden', !(state.gifTab === 'browse' && state.gifApiNotConfigured));
  }

  if (state.gifTab === 'add') return;

  grid.innerHTML = '';

  if (state.gifTab === 'browse' && state.gifLoading) {
    grid.innerHTML = '<div class="v5-gif-empty">GIFを読み込み中...</div>';
    return;
  }

  const q = ($('input-v5-gif-search')?.value || '').trim().toLowerCase();
  let items = [];
  if (state.gifTab === 'fav') {
    items = state.personalGifs.filter((g) => !q || (g.title || '').toLowerCase().includes(q));
    if (items.length === 0) {
      grid.innerHTML = `<div class="v5-gif-empty">${
        q
          ? '一致するお気に入りGIFがありません'
          : 'お気に入りGIFはまだありません'
      }</div>`;
      return;
    }
  } else {
    items = state.gifSearchResults;
    if (items.length === 0) {
      grid.innerHTML = `<div class="v5-gif-empty">${escapeHtml(state.gifApiError || 'GIFが見つかりませんでした。「＋ 追加」タブから手持ちGIFのアップロードやURL登録もできます。')}</div>`;
      return;
    }
  }

  items.forEach((gif) => {
    const tile = document.createElement('div');
    tile.className = 'v5-gif-tile';

    const img = document.createElement('img');
    img.src = gif.previewUrl || gif.url;
    img.alt = gif.title || 'GIF';
    img.loading = 'lazy';
    img.addEventListener('click', () => sendGifToActiveChat(gif.url));

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    const fav = isGifFavorited(gif.url);
    favBtn.className = 'v5-gif-fav-btn' + (fav ? ' is-fav' : '');
    favBtn.textContent = fav ? '★' : '☆';
    favBtn.title = fav ? 'お気に入りから削除' : '自分のお気に入りに保存';
    favBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const res = await togglePersonalGifFavorite(state.user?.uid, state.personalGifs, gif);
      state.personalGifs = res.list;
      showToast(res.saved ? 'マイGIFに保存しました ★' : 'マイGIFから削除しました');
      renderGifPickerContent();
      refreshMessageGifStarButtons();
    });

    tile.appendChild(img);
    tile.appendChild(favBtn);
    grid.appendChild(tile);
  });
}

function refreshMessageGifStarButtons() {
  document.querySelectorAll('.v5-msg-gif-star[data-gif-url]').forEach((btn) => {
    const u = btn.dataset.gifUrl || '';
    const fav = isGifFavorited(u);
    btn.classList.toggle('is-fav', fav);
    btn.textContent = fav ? '★' : '☆';
    btn.title = fav ? 'マイGIF保存済み（押して解除）' : 'マイGIFに保存';
  });
}

let upgradingGifsFlag = false;
function upgradeGifBubblesInChat() {
  const list = $('social-messages-list');
  if (!list || upgradingGifsFlag) return;
  upgradingGifsFlag = true;
  try {
  const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
  const targets = [];
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || parent.closest('.v5-msg-gif-card') || parent.dataset.v5GifUpgraded === '1') continue;
    const raw = (node.nodeValue || '').trim();
    const gifUrl = extractGifUrlFromText(raw);
    if (gifUrl) {
      targets.push({ node, parent, gifUrl });
    }
  }

  targets.forEach(({ node, parent, gifUrl }) => {
    const card = document.createElement('div');
    card.className = 'v5-msg-gif-card';

    const img = document.createElement('img');
    img.src = gifUrl;
    img.alt = 'GIF';
    img.loading = 'lazy';
    img.addEventListener('click', () => openLightbox(gifUrl));

    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    const fav = isGifFavorited(gifUrl);
    starBtn.className = 'v5-msg-gif-star' + (fav ? ' is-fav' : '');
    starBtn.dataset.gifUrl = gifUrl;
    starBtn.textContent = fav ? '★' : '☆';
    starBtn.title = fav ? 'マイGIF保存済み（押して解除）' : 'マイGIFに保存';
    starBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const res = await togglePersonalGifFavorite(state.user?.uid, state.personalGifs, { url: gifUrl, title: 'チャットから保存' });
      state.personalGifs = res.list;
      showToast(res.saved ? 'マイGIFに保存しました ★' : 'マイGIFから削除しました');
      refreshMessageGifStarButtons();
      if (state.gifTab === 'fav') renderGifPickerContent();
    });

    card.appendChild(img);
    card.appendChild(starBtn);
    parent.classList.add('v5-has-gif');
    parent.dataset.v5GifUpgraded = '1';
    if (!parent.querySelector('.v5-msg-gif-card')) {
      node.parentNode.replaceChild(card, node);
    } else {
      node.nodeValue = '';
    }
  });
  } finally {
    upgradingGifsFlag = false;
  }
}

function cleanGifPreviewsInChatList() {
  const list = $('social-chats-list');
  if (!list) return;
  const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes('[GIF]http')) {
      node.nodeValue = node.nodeValue.replace(/\[GIF\]https?:\/\/\S+/g, '🎞 GIF');
    }
  }
}

function showInAppChatBanner({ chatId, title, body }) {
  const banner = $('v5-chat-toast');
  if (!banner) return;
  if ($('v5-chat-toast-title')) $('v5-chat-toast-title').textContent = title || '新着メッセージ';
  if ($('v5-chat-toast-body')) $('v5-chat-toast-body').textContent = body || '';
  banner.dataset.chatId = chatId || '';
  banner.classList.remove('hidden');

  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    banner.classList.add('hidden');
  }, 5200);
}

function handleIncomingChatNotification(chat) {
  const prefs = loadNotifPrefs();
  if (!prefs.inAppEnabled && !prefs.pushEnabled) return;

  const sender = chat.lastSenderName || getChatDisplayTitle(chat);
  const rawMsg = chat.lastMessageText || '新しいメッセージ';
  const preview = rawMsg.startsWith('[GIF]') ? '🎞 GIFを送信しました' : rawMsg;
  const title = chat.type === 'group' && chat.title
    ? `${chat.title}（${sender}）`
    : sender;

  if (prefs.inAppEnabled) {
    playNotifChime();
    if (document.visibilityState === 'visible') {
      showInAppChatBanner({ chatId: chat.id, title, body: preview });
    }
  }

  if (document.visibilityState !== 'visible' || prefs.pushEnabled) {
    showSystemNotification({
      title: `StudyLoop: ${title}`,
      body: preview,
      chatId: chat.id
    });
  }
}

async function syncNotifSettingsModalUI() {
  const prefs = loadNotifPrefs();
  if ($('opt-v5-inapp-notif')) $('opt-v5-inapp-notif').checked = prefs.inAppEnabled;
  if ($('opt-v5-notif-sound')) $('opt-v5-notif-sound').checked = prefs.soundEnabled;
  if ($('opt-v5-push-enabled')) $('opt-v5-push-enabled').checked = prefs.pushEnabled;
  if ($('input-v5-vapid-key')) $('input-v5-vapid-key').value = prefs.vapidKey || '';

  const gasInput = $('input-v5-gas-url');
  if (gasInput) {
    const override = loadGasOverrideUrl();
    const detected = await resolveGasUrl();
    gasInput.value = override || detected || '';
  }

  const statusEl = $('v5-notif-status');
  if (statusEl) {
    const perm = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
    const permLabel = perm === 'granted' ? '許可済み' : (perm === 'denied' ? 'ブロック中' : (perm === 'default' ? '未許可' : '非対応'));
    const fcmLabel = prefs.fcmToken ? 'FCM登録済み（アプリ終了時も受信OK）' : (getActiveVapidKey() ? '未登録（「保存＆プッシュ登録」を押してください）' : 'VAPIDキー未設定（起動中通知のみ動作）');
    statusEl.innerHTML = `<div>ブラウザ通知権限: <strong>${permLabel}</strong></div><div>バックグラウンドPush: <strong>${fcmLabel}</strong></div>`;
  }
}

function openLightbox(url) {
  const lb = $('v5-lightbox');
  const img = $('v5-lightbox-img');
  if (!lb || !img || !url) return;
  img.src = url;
  lb.classList.remove('hidden');
}


/* ==================== v5.1 Room Settings Modal ==================== */
function openRoomSettingsModal() {
  const modal = $('v5-room-settings-modal');
  if (!modal) return;

  const activeChat = state.chats.find((c) => c.id === state.activeChatId) || resolveChatByDomTitle() || null;
  const titleText = activeChat ? getChatDisplayTitle(activeChat) : (($('social-room-title')?.textContent || 'チャット').trim());
  const myUid = state.user?.uid || '';

  let isGroup = false;
  let roomAvatarUrl = '';
  if (activeChat) {
    isGroup = activeChat.type === 'group';
    if (isGroup) {
      roomAvatarUrl = String(activeChat.avatarUrl || '');
    } else {
      const otherUid = (activeChat.members || []).find((u) => u !== myUid);
      roomAvatarUrl = String(activeChat.memberProfiles?.[otherUid]?.avatarUrl || '');
    }
  } else {
    const subbar = $('social-room-subbar');
    isGroup = Boolean(subbar && !subbar.classList.contains('hidden'));
  }

  if ($('v5-rs-title')) $('v5-rs-title').textContent = titleText || 'チャット';

  // Render Room / Group Avatar preview
  const avEl = $('v6-rs-avatar');
  if (avEl) {
    if (roomAvatarUrl && isRemoteImageUrl(roomAvatarUrl)) {
      avEl.innerHTML = `<img src="${escapeHtml(roomAvatarUrl)}" alt="">`;
      avEl.classList.add('has-img');
    } else {
      avEl.textContent = (titleText || 'G').charAt(0);
      avEl.classList.remove('has-img');
    }
  }

  const groupAvTools = $('v6-rs-avatar-tools');
  if (groupAvTools) groupAvTools.classList.toggle('hidden', !isGroup);
  const delAvBtn = $('btn-v6-group-avatar-del');
  if (delAvBtn) delAvBtn.classList.toggle('hidden', !isGroup || !roomAvatarUrl);

  // Render clickable member list with avatars + Main/Sub names
  const membersEl = $('v5-rs-members');
  const memberListEl = $('v6-rs-member-list');
  if (activeChat && Array.isArray(activeChat.members) && activeChat.members.length > 0 && memberListEl) {
    if (membersEl) {
      membersEl.textContent = `メンバー (${activeChat.members.length}人)`;
      membersEl.classList.remove('hidden');
    }
    memberListEl.innerHTML = '';
    memberListEl.classList.remove('hidden');

    const names = activeChat.memberNames && typeof activeChat.memberNames === 'object' ? activeChat.memberNames : {};
    const profiles = activeChat.memberProfiles && typeof activeChat.memberProfiles === 'object' ? activeChat.memberProfiles : {};

    activeChat.members.forEach((uid) => {
      const prof = profiles[uid] || {};
      const mainName = String(prof.mainName || names[uid] || (uid === myUid ? getMyDisplayName() : 'メンバー'));
      const subName = String(prof.subName || '');
      const avUrl = String(prof.avatarUrl || '');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v6-rs-member-chip';
      const avHtml = avUrl && isRemoteImageUrl(avUrl)
        ? `<img src="${escapeHtml(avUrl)}" alt="">`
        : escapeHtml(mainName.charAt(0) || '?');

      btn.innerHTML = `
        <span class="v6-rs-mem-av${avUrl ? ' has-img' : ''}">${avHtml}</span>
        <span class="v6-rs-mem-info">
          <span class="v6-rs-mem-main">${escapeHtml(mainName)}${uid === myUid ? ' (自分)' : ''}</span>
          ${subName ? `<span class="v6-rs-mem-sub">${escapeHtml(subName)}</span>` : ''}
        </span>
      `;
      btn.addEventListener('click', () => {
        closeRoomSettingsModal();
        window.__studyloopV6?.openUserProfile?.(uid, { fallbackName: mainName });
      });
      memberListEl.appendChild(btn);
    });
  } else {
    if (memberListEl) {
      memberListEl.innerHTML = '';
      memberListEl.classList.add('hidden');
    }
    if (membersEl) membersEl.classList.add('hidden');
  }

  $('v5-rs-group-section')?.classList.toggle('hidden', !isGroup);
  $('v5-rs-danger-section')?.classList.toggle('hidden', !isGroup);

  const vcBtn = $('btn-room-vc');
  const hasVc = Boolean(vcBtn && !vcBtn.classList.contains('hidden'));
  $('btn-v5-rs-vc')?.classList.toggle('hidden', !hasVc);

  const discordBtn = $('btn-room-discord');
  const rsDiscordBtn = $('btn-v5-rs-discord');
  if (rsDiscordBtn && discordBtn) {
    const label = (discordBtn.textContent || '').trim();
    rsDiscordBtn.textContent = label.includes('連携中')
      ? '🔗 Discord 連携中（設定を変更）'
      : '🔗 Discord 連携・VC設定';
  }

  modal.classList.remove('hidden');
}

function closeRoomSettingsModal() {
  $('v5-room-settings-modal')?.classList.add('hidden');
}

/* ==================== v5.1 Favorite Decks (Star) ==================== */
const FAV_DECKS_LOCAL_KEY = 'studyloop_v5_fav_decks_v1';

function loadLocalFavDecks() {
  try {
    const raw = localStorage.getItem(FAV_DECKS_LOCAL_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map((x) => String(x)) : []);
  } catch (_) {
    return new Set();
  }
}

function saveLocalFavDecks(setObj) {
  try {
    localStorage.setItem(FAV_DECKS_LOCAL_KEY, JSON.stringify(Array.from(setObj || [])));
  } catch (_) {}
}

async function persistFavDecks(uid) {
  const arr = Array.from(state.favDeckKeys);
  saveLocalFavDecks(state.favDeckKeys);
  if (uid) {
    try {
      await setDoc(doc(db, 'users', uid, 'sync', 'favDecks'), {
        updatedAt: Date.now(),
        ids: arr
      });
    } catch (_) {}
  }
}

function watchFavDecks(uid) {
  if (state.unsubFavDecks) {
    state.unsubFavDecks();
    state.unsubFavDecks = null;
  }
  state.favDeckKeys = loadLocalFavDecks();
  decorateHomeDeckCards();

  if (!uid) return;
  state.unsubFavDecks = onSnapshot(
    doc(db, 'users', uid, 'sync', 'favDecks'),
    (snap) => {
      if (snap.exists()) {
        const data = snap.data() || {};
        if (Array.isArray(data.ids)) {
          state.favDeckKeys = new Set(data.ids.map((x) => String(x)));
          saveLocalFavDecks(state.favDeckKeys);
          decorateHomeDeckCards();
        }
      }
    },
    () => {}
  );
}

function extractDeckCardKey(card) {
  if (!card) return '';
  const direct = card.dataset?.deckId || card.dataset?.id || card.getAttribute('data-deck-id') || card.getAttribute('data-id');
  if (direct) return `id:${direct}`;

  const titleEl = card.querySelector('.deck-title, .deck-name, h3, h4, strong');
  const titleText = (titleEl?.textContent || card.textContent || '').split('\n')[0].trim().slice(0, 80);
  if (titleText) return `title:${titleText}`;
  return '';
}

function findDeckActionSlot(card) {
  // Look for the card's top/right action container (where folder/move/menu buttons sit)
  const candidates = card.querySelectorAll('div, span');
  let best = null;
  let bestScore = -1;

  candidates.forEach((el) => {
    if (el === card || el.classList.contains('v5-deck-fav-btn')) return;
    if (el.querySelector('.v5-deck-fav-btn')) return;
    const btns = el.querySelectorAll('button, [role="button"]');
    const svgs = el.querySelectorAll('svg');
    if (btns.length === 0 && svgs.length === 0) return;
    // Exclude full-width wrappers or progress bars
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.width < card.clientWidth * 0.75) {
      let score = btns.length * 4 + svgs.length * 2;
      const cls = String(el.className || '');
      if (/head|top|right|action|tool|meta|badge|row|header/i.test(cls)) score += 5;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
  });

  if (best) return { container: best, insertBeforeEl: null };

  // Fallback: place before the first button inside card, or append to card
  const firstBtn = card.querySelector('button:not(.v5-deck-fav-btn)');
  if (firstBtn && firstBtn.parentElement) {
    return { container: firstBtn.parentElement, insertBeforeEl: firstBtn };
  }
  return { container: card, insertBeforeEl: null };
}

function decorateHomeDeckCards() {
  const list = $('home-deck-list');
  if (!list || state.decoratingDeckList) return;
  state.decoratingDeckList = true;
  try {
    const cards = Array.from(list.children).filter((el) => el.nodeType === 1);
    let visibleFavCount = 0;

    cards.forEach((card) => {
      const key = extractDeckCardKey(card);
      if (!key) return;
      const isFav = state.favDeckKeys.has(key);

      card.classList.toggle('v5-deck-is-fav', isFav);
      card.classList.toggle('v5-deck-filtered-out', state.favDeckFilterOnly && !isFav);
      if (isFav) visibleFavCount += 1;

      let btn = card.querySelector('.v5-deck-fav-btn');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'v5-deck-fav-btn';
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const k = btn.dataset.deckKey || '';
          if (!k) return;
          if (state.favDeckKeys.has(k)) {
            state.favDeckKeys.delete(k);
            showToast('単語帳のお気に入りを解除しました');
          } else {
            state.favDeckKeys.add(k);
            showToast('単語帳をお気に入りに追加しました ★');
          }
          decorateHomeDeckCards();
          await persistFavDecks(state.user?.uid || '');
        });
      }

      const { container, insertBeforeEl } = findDeckActionSlot(card);
      if (btn.parentElement !== container) {
        if (insertBeforeEl) {
          container.insertBefore(btn, insertBeforeEl);
        } else {
          container.appendChild(btn);
        }
      }

      btn.dataset.deckKey = key;
      btn.classList.toggle('is-fav', isFav);
      btn.textContent = isFav ? '★' : '☆';
      btn.setAttribute('aria-label', isFav ? 'お気に入り解除' : 'お気に入りに追加');
      btn.title = isFav ? 'お気に入り解除' : 'お気に入りに追加';
    });

    const emptyNotice = $('v5-fav-decks-empty');
    if (emptyNotice) {
      const showEmpty = state.favDeckFilterOnly && cards.length > 0 && visibleFavCount === 0;
      emptyNotice.classList.toggle('hidden', !showEmpty);
    }
  } finally {
    state.decoratingDeckList = false;
  }
}

function initV5Hub() {
  setupFocusAndBgmSplit();

  const tagsRow = $('v5-gif-tags-row');
  if (tagsRow) {
    tagsRow.innerHTML = '';
    const trendBtn = document.createElement('button');
    trendBtn.type = 'button';
    trendBtn.className = 'v5-gif-tag-chip active';
    trendBtn.textContent = '🔥 トレンド';
    trendBtn.addEventListener('click', () => {
      tagsRow.querySelectorAll('.v5-gif-tag-chip').forEach((b) => b.classList.remove('active'));
      trendBtn.classList.add('active');
      if ($('input-v5-gif-search')) $('input-v5-gif-search').value = '';
      runGifSearch('');
    });
    tagsRow.appendChild(trendBtn);

    QUICK_GIF_TAGS.forEach((tag) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v5-gif-tag-chip';
      btn.textContent = tag;
      btn.addEventListener('click', () => {
        tagsRow.querySelectorAll('.v5-gif-tag-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if ($('input-v5-gif-search')) $('input-v5-gif-search').value = tag;
        runGifSearch(tag);
      });
      tagsRow.appendChild(btn);
    });
  }

  const catSel = $('select-v5-file-cat');
  if (catSel && catSel.options.length === 0) {
    FILE_CATEGORIES.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      catSel.appendChild(opt);
    });
  }

  $('btn-v5-nav-home')?.addEventListener('click', () => closeChatPage());
  $('btn-v5-nav-chat')?.addEventListener('click', () => openChatPage());
  $('btn-v5-home-chat-cta')?.addEventListener('click', () => openChatPage());

  const viewMo = new MutationObserver(() => {
    updateBottomNavState();
    const roomVisible = Boolean($('social-room-panel') && !$('social-room-panel').classList.contains('hidden'));
    const socialOpen = Boolean($('social-modal') && !$('social-modal').classList.contains('hidden'));
    if (socialOpen && roomVisible) {
      // Only infer from DOM title when opened via legacy path (e.g. Friends tab DM) and not during direct sync
      if (!state.syncingLegacyClick && !state.activeChatId) {
        const matched = resolveChatByDomTitle();
        if (matched) setActiveChatId(matched.id);
      }
    } else if (!roomVisible) {
      toggleGifPicker(false);
    }
    const placeholder = $('v5-desktop-room-placeholder');
    if (placeholder) {
      const anyRightPanelOpen = ['social-room-panel', 'social-group-panel', 'social-collab-panel', 'social-collab-detail-panel']
        .some((id) => $(id) && !$(id).classList.contains('hidden'));
      placeholder.classList.toggle('hidden', anyRightPanelOpen);
    }
  });
  [
    $('view-home'), $('view-deck'), $('view-study'),
    $('social-modal'), $('social-room-panel'), $('social-room-title'),
    $('social-group-panel'), $('social-collab-panel'), $('social-collab-detail-panel')
  ].forEach((el) => {
    if (el) viewMo.observe(el, { attributes: true, childList: true, characterData: true, subtree: false });
  });
  window.addEventListener('resize', applyResponsiveChatLayout);

  // Detect group creation submit so new group chat auto-opens immediately on snapshot arrival
  $('btn-social-group-submit')?.addEventListener('click', () => {
    state.groupCreatePendingAt = Date.now();
  }, true);

  // Manual resync + automatic online & sleep-recovery resync
  $('btn-v6-resync')?.addEventListener('click', () => {
    resyncAllRealtimeStreams({ manual: true });
  });
  window.addEventListener('online', () => {
    resyncAllRealtimeStreams({ manual: false });
  });
  window.addEventListener('offline', () => {
    setSyncStatusUI('offline', 'オフライン');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      state.lastHiddenAt = Date.now();
    } else if (document.visibilityState === 'visible') {
      const awayMs = state.lastHiddenAt ? Date.now() - state.lastHiddenAt : 0;
      if (awayMs > 45000) {
        resyncAllRealtimeStreams({ manual: false });
      }
    }
  });

  // Legacy click fallback only if user somehow interacts with legacy list (ignored during direct sync)
  $('social-chats-list')?.addEventListener('click', (e) => {
    if (state.syncingLegacyClick) return;
    const item = e.target.closest('#social-chats-list > *');
    if (!item) return;
    const byAttrId = item.dataset?.chatId || item.dataset?.id || item.getAttribute('data-chat-id');
    if (byAttrId) {
      setActiveChatId(byAttrId);
      return;
    }
    const firstLine = (item.innerText || item.textContent || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    const byExact = state.chats.find((c) => {
      const t = getChatDisplayTitle(c);
      return firstLine === t || firstLine === `${t} (${(c.members || []).length})`;
    });
    if (byExact) setActiveChatId(byExact.id);
  }, true);

  // Friends tab DM open helper: clear activeChatId briefly when clicking a friend so viewMo picks up the newly opened DM
  $('social-friends-list')?.addEventListener('click', () => {
    if (!state.syncingLegacyClick) {
      state.activeChatId = '';
    }
  }, true);

  // Only run legacy GIF bubble upgrade when legacy message list is actually visible
  const msgList = $('social-messages-list');
  if (msgList) {
    new MutationObserver(() => {
      if (msgList.classList.contains('v6-orig-msgs-hidden')) return;
      upgradeGifBubblesInChat();
    }).observe(msgList, { childList: true, subtree: true });
  }

  const triggerOutgoingPush = () => {
    const txt = ($('social-chat-input')?.value || '').trim();
    if (!txt || !state.user) return;
    const chat = state.chats.find((c) => c.id === state.activeChatId) || resolveChatByDomTitle();
    if (!chat) return;
    const senderName = getMyDisplayName();
    sendPushToChatMembers({
      chat,
      senderUid: state.user.uid,
      senderName,
      text: txt
    });
  };
  $('btn-chat-send')?.addEventListener('click', triggerOutgoingPush, true);
  $('social-chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) triggerOutgoingPush();
  }, true);

  $('btn-v5-room-back-proxy')?.addEventListener('click', () => {
    $('btn-room-back')?.click();
    $('social-room-panel')?.classList.add('hidden');
    $('social-home-panels')?.classList.remove('hidden');
    updateBottomNavState();
  });
  $('btn-v5-room-settings')?.addEventListener('click', openRoomSettingsModal);
  $('btn-v5-room-settings-close')?.addEventListener('click', closeRoomSettingsModal);
  $('v5-room-settings-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v5-room-settings-modal')) closeRoomSettingsModal();
  });
  $('btn-v5-rs-notif')?.addEventListener('click', () => {
    closeRoomSettingsModal();
    $('btn-v5-notif-settings')?.click();
  });

  $('input-v6-group-avatar')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !state.activeChatId) return;
    showToast('グループアイコンをアップロード中...');
    try {
      const url = await uploadRawFileToCloudinary(file, { isGif: file.type === 'image/gif' });
      await updateDoc(doc(db, 'chats', state.activeChatId), {
        avatarUrl: url,
        updatedAt: serverTimestamp()
      });
      showToast('グループアイコンを変更しました');
      setTimeout(() => {
        if (!$('v5-room-settings-modal')?.classList.contains('hidden')) {
          openRoomSettingsModal();
        }
      }, 220);
    } catch (err) {
      await showAlert('アイコン設定エラー', err?.message || 'アップロードに失敗しました');
    }
  });

  $('btn-v6-group-avatar-del')?.addEventListener('click', async () => {
    if (!state.activeChatId) return;
    const ok = await showConfirm('アイコンを削除', 'グループアイコンを初期状態に戻しますか？');
    if (!ok) return;
    try {
      await updateDoc(doc(db, 'chats', state.activeChatId), {
        avatarUrl: '',
        updatedAt: serverTimestamp()
      });
      showToast('グループアイコンを削除しました');
      setTimeout(() => {
        if (!$('v5-room-settings-modal')?.classList.contains('hidden')) {
          openRoomSettingsModal();
        }
      }, 220);
    } catch (err) {
      showToast(err?.message || '削除に失敗しました');
    }
  });
  $('btn-v5-rs-collab')?.addEventListener('click', () => {
    closeRoomSettingsModal();
    $('btn-room-collab')?.click();
  });

  // Shared Files Folder controls
  $('btn-v5-new-folder')?.addEventListener('click', () => openFileFolderModal(null));
  $('btn-v5-ff-close')?.addEventListener('click', closeFileFolderModal);
  $('btn-v5-ff-cancel')?.addEventListener('click', closeFileFolderModal);
  $('v5-file-folder-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v5-file-folder-modal')) closeFileFolderModal();
  });
  $('input-v5-ff-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      $('btn-v5-ff-save')?.click();
    }
  });
  $('btn-v5-ff-save')?.addEventListener('click', async () => {
    if (!state.activeChatId || !state.user) {
      showToast('チャットルームを開き直してください');
      return;
    }
    const name = ($('input-v5-ff-name')?.value || '').trim();
    if (!name) {
      showToast('フォルダ名を入力してください');
      return;
    }
    const btn = $('btn-v5-ff-save');
    if (btn) btn.disabled = true;
    try {
      if (state.editingFolderId) {
        await renameRoomFileFolder(state.activeChatId, state.editingFolderId, name);
        showToast('フォルダ名を変更しました');
      } else {
        await createRoomFileFolder(state.activeChatId, name, state.user, getMyDisplayName());
        showToast(`フォルダ「${name}」を作成しました`);
      }
      closeFileFolderModal();
    } catch (err) {
      await showAlert('フォルダエラー', err?.message || 'Firestoreルールを確認してください');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('btn-v5-file-folder-back')?.addEventListener('click', () => {
    state.activeFileFolderId = '';
    renderFilesList();
  });
  $('btn-v5-file-folder-rename')?.addEventListener('click', () => {
    const fo = state.fileFolders.find((x) => x.id === state.activeFileFolderId);
    if (fo) openFileFolderModal(fo);
  });
  $('btn-v5-file-folder-del')?.addEventListener('click', async () => {
    const fo = state.fileFolders.find((x) => x.id === state.activeFileFolderId);
    if (!fo) return;
    const ok = await showConfirm('フォルダを削除', `フォルダ「${fo.name}」を削除しますか？（中のファイルは消えずルートへ戻ります）`);
    if (!ok) return;
    try {
      await deleteRoomFileFolder(state.activeChatId, fo.id);
      state.activeFileFolderId = '';
      renderFilesList();
      showToast('フォルダを削除しました');
    } catch (err) {
      showToast(err?.message || 'フォルダの削除に失敗しました');
    }
  });

  $('btn-v5-file-move')?.addEventListener('click', () => {
    const file = state.files.find((f) => f.id === state.activeFileId);
    if (file) openFileMoveModal(file);
  });
  $('btn-v5-fm-close')?.addEventListener('click', () => $('v5-file-move-modal')?.classList.add('hidden'));
  $('v5-file-move-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v5-file-move-modal')) $('v5-file-move-modal')?.classList.add('hidden');
  });
  $('btn-v5-rs-add-member')?.addEventListener('click', () => {
    closeRoomSettingsModal();
    $('btn-room-add-member')?.click();
  });
  $('btn-v5-rs-vc')?.addEventListener('click', () => {
    closeRoomSettingsModal();
    $('btn-room-vc')?.click();
  });
  $('btn-v5-rs-discord')?.addEventListener('click', () => {
    closeRoomSettingsModal();
    $('btn-room-discord')?.click();
  });
  $('btn-v5-rs-leave')?.addEventListener('click', () => {
    closeRoomSettingsModal();
    $('btn-room-leave-group')?.click();
  });

  // Favorite Decks filter & observer
  state.favDeckKeys = loadLocalFavDecks();
  $('btn-v5-deck-fav-filter')?.addEventListener('click', () => {
    state.favDeckFilterOnly = !state.favDeckFilterOnly;
    const btn = $('btn-v5-deck-fav-filter');
    if (btn) {
      btn.classList.toggle('active', state.favDeckFilterOnly);
      btn.setAttribute('aria-pressed', state.favDeckFilterOnly ? 'true' : 'false');
    }
    decorateHomeDeckCards();
  });
  const homeDeckList = $('home-deck-list');
  if (homeDeckList) {
    new MutationObserver(() => decorateHomeDeckCards()).observe(homeDeckList, { childList: true });
    decorateHomeDeckCards();
  }

  $('btn-v5-room-tab-talk')?.addEventListener('click', () => switchRoomTab('talk'));
  $('btn-v5-room-tab-files')?.addEventListener('click', () => switchRoomTab('files'));

  $('input-v5-files-search')?.addEventListener('input', () => renderFilesList());
  $('btn-v5-new-note')?.addEventListener('click', () => openFileEditor(null, 'note'));
    $('input-v5-quick-upload')?.addEventListener('change', async (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;
    if (!state.activeChatId || !state.user) {
      showToast('チャットルームを開き直してください');
      return;
    }

    const imgFiles = picked.filter((f) => String(f.type || '').startsWith('image/'));
    const docFiles = picked.filter((f) => !String(f.type || '').startsWith('image/'));
    const targetFolderId = state.activeFileFolderId || '';
    let uploadedCount = 0;

    try {
      // Upload each PDF / document / audio / zip as its own shared file card
      for (let i = 0; i < docFiles.length; i++) {
        const f = docFiles[i];
        if (f.size > MAX_ATTACHMENT_BYTES) {
          await showAlert('ファイルサイズ上限', `「${f.name}」は 15MB を超えています（${formatFileSize(f.size)}）。大容量ファイルは Google ドライブ等のリンクで共有してください。`);
          continue;
        }
        setQuickUploadProgress(true, `📤 「${f.name}」をアップロード中 (${i + 1}/${docFiles.length})`, 5);
        const att = await uploadRoomFileAttachment(state.activeChatId, f, state.user, (pct) => {
          setQuickUploadProgress(true, `📤 「${f.name}」をアップロード中 (${i + 1}/${docFiles.length})`, pct);
        });
        await createRoomFile(
          state.activeChatId,
          {
            kind: 'asset',
            title: stripFileExtension(f.name),
            category: 'プリント・資料',
            folderId: targetFolderId,
            linkUrl: '',
            body: '',
            images: [],
            attachments: [att]
          },
          state.user,
          getMyDisplayName()
        );
        uploadedCount += 1;
      }

      // Upload selected images via Cloudinary into one shared photo card
      if (imgFiles.length > 0) {
        const urls = [];
        for (let i = 0; i < imgFiles.length; i++) {
          const f = imgFiles[i];
          const pct = Math.round(((i) / imgFiles.length) * 100);
          setQuickUploadProgress(true, `📷 写真をアップロード中 (${i + 1}/${imgFiles.length})`, pct);
          const url = await uploadRawFileToCloudinary(f, { isGif: f.type === 'image/gif' });
          urls.push(url);
        }
        setQuickUploadProgress(true, '📷 共有ファイルを作成中...', 100);
        const defaultTitle = imgFiles.length === 1
          ? stripFileExtension(imgFiles[0].name)
          : `共有写真 (${imgFiles.length}枚)`;
        await createRoomFile(
          state.activeChatId,
          {
            kind: 'asset',
            title: defaultTitle,
            category: 'プリント・資料',
            folderId: targetFolderId,
            linkUrl: '',
            body: '',
            images: urls,
            attachments: []
          },
          state.user,
          getMyDisplayName()
        );
        uploadedCount += imgFiles.length;
      }

      if (uploadedCount > 0) {
        showToast(`${uploadedCount}件のファイルをアップロードしました！`);
      }
    } catch (err) {
      await showAlert('アップロードエラー', err?.message || 'アップロードに失敗しました（Firestoreルールを確認してください）');
    } finally {
      setQuickUploadProgress(false);
    }
  });

  $('input-v5-file-attach')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    if (!state.activeChatId || !state.user) {
      showToast('チャットルームを開き直してください');
      return;
    }

    const statusEl = $('v5-edit-upload-status');
    const setStatus = (msg) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.classList.toggle('hidden', !msg);
    };

    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (String(f.type || '').startsWith('image/')) {
          setStatus(`📷 「${f.name}」をアップロード中...`);
          const url = await uploadRawFileToCloudinary(f, { isGif: f.type === 'image/gif' });
          state.editingFileImages.push(url);
          renderEditImagesPreview();
        } else {
          setStatus(`📎 「${f.name}」をアップロード中... 0%`);
          const att = await uploadRoomFileAttachment(state.activeChatId, f, state.user, (pct) => {
            setStatus(`📎 「${f.name}」をアップロード中... ${pct}%`);
          });
          state.editingFileAttachments.push(att);
          renderEditAttachmentsPreview();
          const titleInp = $('input-v5-file-title');
          if (titleInp && !titleInp.value.trim()) {
            titleInp.value = stripFileExtension(f.name);
          }
        }
      }
      showToast(`${files.length}件のファイルを添付しました`);
    } catch (err) {
      await showAlert('添付エラー', err?.message || 'ファイルの添付に失敗しました');
    } finally {
      setStatus('');
    }
  });

  const closeDocPreviewModal = () => {
    cleanupActivePdfPreview();
    $('v5-doc-preview-modal')?.classList.add('hidden');
    if ($('v5-doc-preview-body')) $('v5-doc-preview-body').innerHTML = '';
  };
  $('btn-v5-doc-preview-close')?.addEventListener('click', closeDocPreviewModal);
  $('v5-doc-preview-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v5-doc-preview-modal')) closeDocPreviewModal();
  });
  const stepPdfZoom = (delta) => {
    if (!activePdfState.doc) return;
    const next = Math.max(0.6, Math.min(2.4, Math.round((activePdfState.zoom + delta) * 10) / 10));
    if (next === activePdfState.zoom) return;
    activePdfState.zoom = next;
    const seq = ++previewRenderSeq;
    renderPdfPagesToBody(activePdfState.doc, seq);
  };
  $('btn-v5-pdf-zoom-in')?.addEventListener('click', () => stepPdfZoom(0.25));
  $('btn-v5-pdf-zoom-out')?.addEventListener('click', () => stepPdfZoom(-0.25));
  $('btn-v5-doc-open-tab')?.addEventListener('click', () => {
    const entry = state.previewDocEntry;
    if (!entry?.url) return;
    window.open(entry.url, '_blank', 'noopener');
  });
  $('btn-v5-doc-download')?.addEventListener('click', () => {
    const entry = state.previewDocEntry;
    if (!entry?.url) return;
    const a = document.createElement('a');
    a.href = entry.url;
    a.download = entry.att?.name || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`「${entry.att?.name || 'ファイル'}」を保存しました`);
  });
  $('btn-v5-detail-back')?.addEventListener('click', () => {
    state.fileMode = 'list';
    renderFilesPanel();
  });
  $('btn-v5-file-edit')?.addEventListener('click', () => {
    const file = state.files.find((f) => f.id === state.activeFileId);
    if (file) openFileEditor(file, file.kind);
  });
  $('btn-v5-file-pin')?.addEventListener('click', async () => {
    const file = state.files.find((f) => f.id === state.activeFileId);
    if (!file || !state.activeChatId || !state.user) return;
    try {
      await updateRoomFile(state.activeChatId, file.id, { pinned: !file.pinned }, state.user, getMyDisplayName());
      showToast(!file.pinned ? '上部に固定しました' : '固定を解除しました');
    } catch (err) {
      showToast(err?.message || '更新に失敗しました');
    }
  });
  $('btn-v5-file-delete')?.addEventListener('click', async () => {
    const file = state.files.find((f) => f.id === state.activeFileId);
    if (!file || !state.activeChatId) return;
    const ok = await showConfirm('共有ファイルを削除', `「${file.title}」を削除しますか？（ルーム全員から消えます）`, {
      confirmLabel: '削除する',
      danger: true
    });
    if (!ok) return;
    try {
      await deleteRoomFile(state.activeChatId, file.id, file.attachments || []);
      state.activeFileId = '';
      state.fileMode = 'list';
      renderFilesPanel();
      showToast('共有ファイルを削除しました');
    } catch (err) {
      showToast(err?.message || '削除に失敗しました');
    }
  });

  const insertBodySnippet = (snippet) => {
    const ta = $('input-v5-file-body');
    if (!ta) return;
    const s = ta.selectionStart ?? ta.value.length;
    const e = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, s) + snippet + ta.value.slice(e);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = s + snippet.length;
  };
  $('btn-v5-fmt-check')?.addEventListener('click', () => insertBodySnippet('\n- [ ] '));
  $('btn-v5-fmt-head')?.addEventListener('click', () => insertBodySnippet('\n## '));
  $('btn-v5-fmt-cloze')?.addEventListener('click', () => insertBodySnippet('【】'));

  $('input-v5-file-photo')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    showToast('写真をアップロード中...');
    try {
      for (const f of files) {
        const url = await uploadRawFileToCloudinary(f, { isGif: f.type === 'image/gif' });
        state.editingFileImages.push(url);
      }
      renderEditImagesPreview();
      showToast(`写真 ${files.length}枚 を添付しました`);
    } catch (err) {
      await showAlert('写真アップロードエラー', err?.message || 'アップロードに失敗しました');
    } finally {
      e.target.value = '';
    }
  });

  $('btn-v5-edit-cancel')?.addEventListener('click', () => {
    state.fileMode = state.activeFileId ? 'view' : 'list';
    renderFilesPanel();
  });

  $('btn-v5-edit-save')?.addEventListener('click', async () => {
    if (!state.activeChatId || !state.user) {
      showToast('チャットルームを開き直してください');
      return;
    }
    const title = ($('input-v5-file-title')?.value || '').trim();
    const category = $('select-v5-file-cat')?.value || 'まとめ';
    const linkUrl = ($('input-v5-file-link')?.value || '').trim();
    const body = $('input-v5-file-body')?.value || '';
    if (!title && !body.trim() && !linkUrl && state.editingFileImages.length === 0 && state.editingFileAttachments.length === 0) {
      showToast('タイトルまたは内容を入力してください');
      return;
    }
    const saveBtn = $('btn-v5-edit-save');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const folderId = String($('select-v5-file-folder')?.value || '');
      const autoTitle = title
        || (state.editingFileAttachments[0] ? stripFileExtension(state.editingFileAttachments[0].name) : '無題のファイル');
      const payload = {
        kind: state.editingFileKind,
        title: autoTitle,
        category,
        folderId,
        linkUrl,
        body,
        images: state.editingFileImages,
        attachments: state.editingFileAttachments
      };
      if (state.activeFileId) {
        await updateRoomFile(state.activeChatId, state.activeFileId, payload, state.user, getMyDisplayName());
      } else {
        const created = await createRoomFile(state.activeChatId, payload, state.user, getMyDisplayName());
        state.activeFileId = created.id;
      }
      if (state.removedAttachmentIds.length > 0) {
        const toClean = [...state.removedAttachmentIds];
        state.removedAttachmentIds = [];
        Promise.allSettled(toClean.map((bid) => deleteRoomFileAttachmentBlob(state.activeChatId, bid)));
      }
      state.fileMode = 'view';
      renderFilesPanel();
      showToast('共有ファイルを保存しました');
    } catch (err) {
      await showAlert('保存エラー', err?.message || 'Firestoreルールが未更新の可能性があります');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  $('btn-v5-open-gif')?.addEventListener('click', () => toggleGifPicker());
  $('btn-v5-gif-close')?.addEventListener('click', () => toggleGifPicker(false));
  $('btn-v5-gif-tab-fav')?.addEventListener('click', () => switchGifTab('fav'));
  $('btn-v5-gif-tab-browse')?.addEventListener('click', () => switchGifTab('browse'));
  $('btn-v5-gif-tab-add')?.addEventListener('click', () => switchGifTab('add'));

  $('btn-v5-gif-search-go')?.addEventListener('click', () => {
    const q = ($('input-v5-gif-search')?.value || '').trim();
    if (state.gifTab === 'fav') renderGifPickerContent();
    else runGifSearch(q);
  });
  $('input-v5-gif-search')?.addEventListener('input', () => {
    if (state.gifTab === 'fav') renderGifPickerContent();
  });
  $('input-v5-gif-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      $('btn-v5-gif-search-go')?.click();
    }
  });

  $('input-v5-gif-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const status = $('v5-gif-add-status');
    if (status) status.textContent = 'Cloudinary へアップロード中...';
    try {
      const url = await uploadPersonalGifFile(file);
      if ($('input-v5-gif-url')) $('input-v5-gif-url').value = url;
      if ($('input-v5-gif-title') && !$('input-v5-gif-title').value) {
        $('input-v5-gif-title').value = file.name.replace(/\.[^.]+$/, '').slice(0, 30);
      }
      if (status) status.textContent = 'アップロード完了！下のボタンで保存・送信できます';
      showToast('GIFをアップロードしました');
    } catch (err) {
      if (status) status.textContent = err?.message || 'アップロード失敗';
      showToast(err?.message || 'アップロード失敗');
    } finally {
      e.target.value = '';
    }
  });

  const handleManualGifSave = async (alsoSend) => {
    const url = ($('input-v5-gif-url')?.value || '').trim();
    const title = ($('input-v5-gif-title')?.value || '').trim();
    if (!isRemoteImageUrl(url)) {
      showToast('有効な画像 / GIF の URL を入力するか、ファイルをアップロードしてください');
      return;
    }
    if (!isGifFavorited(url)) {
      const res = await togglePersonalGifFavorite(state.user?.uid, state.personalGifs, { url, title });
      state.personalGifs = res.list;
    }
    if ($('input-v5-gif-url')) $('input-v5-gif-url').value = '';
    if ($('input-v5-gif-title')) $('input-v5-gif-title').value = '';
    if ($('v5-gif-add-status')) $('v5-gif-add-status').textContent = '';

    if (alsoSend) {
      sendGifToActiveChat(url);
      showToast('マイGIFに保存して送信しました ★');
    } else {
      switchGifTab('fav');
      showToast('マイGIFに保存しました ★');
    }
  };

  $('btn-v5-gif-save-only')?.addEventListener('click', () => handleManualGifSave(false));
  $('btn-v5-gif-save-send')?.addEventListener('click', () => handleManualGifSave(true));

  const openNotifModal = async () => {
    await syncNotifSettingsModalUI();
    $('v5-notif-modal')?.classList.remove('hidden');
  };
  const closeNotifModal = () => $('v5-notif-modal')?.classList.add('hidden');

  $('btn-v5-notif-settings')?.addEventListener('click', openNotifModal);
  $('btn-v5-notif-close')?.addEventListener('click', closeNotifModal);
  $('v5-notif-modal')?.addEventListener('click', (e) => {
    if (e.target === $('v5-notif-modal')) closeNotifModal();
  });

  $('opt-v5-inapp-notif')?.addEventListener('change', (e) => {
    saveNotifPrefs({ inAppEnabled: e.target.checked });
  });
  $('opt-v5-notif-sound')?.addEventListener('change', (e) => {
    saveNotifPrefs({ soundEnabled: e.target.checked });
    if (e.target.checked) playNotifChime();
  });
  $('opt-v5-push-enabled')?.addEventListener('change', (e) => {
    saveNotifPrefs({ pushEnabled: e.target.checked });
  });

  $('btn-v5-push-register')?.addEventListener('click', async () => {
    const vapid = ($('input-v5-vapid-key')?.value || '').trim();
    const gas = ($('input-v5-gas-url')?.value || '').trim();
    saveNotifPrefs({ vapidKey: vapid });
    if (gas) saveGasOverrideUrl(gas);

    const btn = $('btn-v5-push-register');
    if (btn) btn.disabled = true;
    try {
      const uid = state.user?.uid || getCurrentUser()?.uid;
      const res = await registerFcmPushToken(uid);
      await syncNotifSettingsModalUI();
      if (res.mode === 'fcm-ready') {
        showToast('バックグラウンド・プッシュ通知を登録しました！');
      } else {
        showToast('ブラウザ通知を許可しました（VAPIDキーを入れると完全閉鎖時も届きます）', { duration: 4200 });
      }
    } catch (err) {
      await showAlert('通知設定エラー', err?.message || '通知の登録に失敗しました');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('btn-v5-notif-test')?.addEventListener('click', async () => {
    playNotifChime();
    showInAppChatBanner({
      chatId: state.activeChatId,
      title: 'テスト通知',
      body: 'StudyLoop チャット通知は正常に動作しています！'
    });
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      await showSystemNotification({
        title: 'StudyLoop テスト通知',
        body: 'システム通知の表示テストです',
        chatId: state.activeChatId
      });
    }
  });

  $('v5-chat-toast-open')?.addEventListener('click', () => {
    const cid = $('v5-chat-toast')?.dataset.chatId || '';
    $('v5-chat-toast')?.classList.add('hidden');
    if (cid) openChatRoomById(cid);
    else openChatPage();
  });
  $('v5-chat-toast-close')?.addEventListener('click', () => {
    $('v5-chat-toast')?.classList.add('hidden');
  });

  $('v5-lightbox')?.addEventListener('click', () => $('v5-lightbox')?.classList.add('hidden'));

  const params = new URLSearchParams(window.location.search);
  const openChatParam = params.get('openChat');
  if (openChatParam) {
    state.pendingDeepLinkChatId = openChatParam;
    try {
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);
    } catch (_) {}
  }

  window.addEventListener('studyloop:open-chat', (e) => {
    const cid = e.detail?.chatId || '';
    if (cid) openChatRoomById(cid);
    else openChatPage();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'OPEN_CHAT') {
        const cid = event.data.chatId || '';
        if (cid) openChatRoomById(cid);
        else openChatPage();
      }
    });
  }

  watchAuthState((user) => {
    state.user = user || null;
    if (state.unsubGifs) {
      state.unsubGifs();
      state.unsubGifs = null;
    }
    state.unsubGifs = watchPersonalGifs(user?.uid || '', (list) => {
      state.personalGifs = list;
      if (state.gifTab === 'fav') renderGifPickerContent();
      refreshMessageGifStarButtons();
    });
    startWatchingUserChats(user?.uid || '');
    watchFavDecks(user?.uid || '');

    if (user?.uid) {
      const prefs = loadNotifPrefs();
      if (prefs.pushEnabled && getActiveVapidKey() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        registerFcmPushToken(user.uid).catch(() => {});
      }
    }
  });

  updateBottomNavState();
  updateUnreadBadges();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initV5Hub);
} else {
  initV5Hub();
}

window.__studyloopV5 = {
  getState: () => state,
  getActiveChat: () => state.chats.find((c) => c.id === state.activeChatId) || resolveChatByDomTitle() || null,
  getActiveChatId: () => state.activeChatId || resolveChatByDomTitle()?.id || '',
  getChats: () => state.chats,
  getUser: () => state.user || getCurrentUser(),
  getMyDisplayName,
  getChatDisplayTitle,
  openLightbox,
  openChatRoomById,
  toggleGifPicker,
  isGifFavorited,
  togglePersonalGifFavorite: async (gifObj) => {
    const res = await togglePersonalGifFavorite(state.user?.uid, state.personalGifs, gifObj);
    state.personalGifs = res.list;
    if (state.gifTab === 'fav') renderGifPickerContent();
    return res;
  },
  sendPushToChatMembers,
  playNotifChime,
  showInAppChatBanner,
  openDirectChatRoom,
  navigateToServerHub,
  navigateToChannelRoom,
  navigateBackToChatList,
  applyResponsiveChatLayout,
  openRoomSettingsModal,
  getActiveRoomTab: () => state.activeRoomTab,
  resyncAllRealtimeStreams,
  openAttachmentPreview,
  triggerAttachmentDownload,
  switchRoomTab,
  getFileFolders: () => state.fileFolders || [],
  createRoomFileFolder: async (name) => {
    if (!state.activeChatId || !state.user) throw new Error('チャットが選択されていません');
    return createRoomFileFolder(state.activeChatId, name, state.user, getMyDisplayName());
  },
  findDmWithUser: (otherUid) => {
    const myUid = state.user?.uid || '';
    if (!otherUid || !myUid) return null;
    return state.chats.find((c) => c.type !== 'group' && Array.isArray(c.members) && c.members.includes(otherUid) && c.members.includes(myUid)) || null;
  },
  openDmWithUser: (otherUid) => {
    const myUid = state.user?.uid || '';
    if (!otherUid || !myUid) return false;
    const dm = state.chats.find((c) => c.type !== 'group' && Array.isArray(c.members) && c.members.includes(otherUid) && c.members.includes(myUid));
    if (dm) {
      openDirectChatRoom(dm.id);
      return true;
    }
    return false;
  },
  sendFriendRequestByCode: (friendCode) => {
    const clean = String(friendCode || '').trim().toUpperCase();
    const inp = $('social-add-code-input');
    const btn = $('btn-social-send-req');
    if (!clean || !inp || !btn) return false;
    inp.value = clean;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    btn.click();
    return true;
  }
};
