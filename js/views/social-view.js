import { escapeHtml } from '../math-renderer.js';
import {
  loadSharePrefs,
  upsertMyShare,
  buildShareUrl,
  buildSharePayload,
  publishShare,
  fetchShareById
} from '../share-service.js';
import { uid, normalizeCard } from '../store.js';
import {
  attachCompressedImagesToPayload,
  restoreIncomingShareImages,
  resolveIncomingImageRef
} from '../media-utils.js';
import {
  watchAuthState,
  signInWithGoogle
} from '../firebase-sync.js';
import {
  RECOMMENDED_FIRESTORE_RULES,
  isPermissionError,
  ensureUserProfile,
  updateMyDisplayName,
  sendFriendRequestByCode,
  subscribeIncomingRequests,
  subscribeOutgoingRequests,
  acceptFriendRequest,
  deleteFriendRequest,
  subscribeFriends,
  removeFriend,
  openOrCreateDmChat,
  createGroupChat,
  addMembersToGroup,
  leaveGroupChat,
  subscribeMyChats,
  subscribeChatMessages,
  sendTextMessage,
  sendDecksMessage,
  markChatAsRead,
  editChatMessage,
  deleteChatMessage,
  updateChatDiscordConfig,
  relayToDiscordWebhook,
  isValidDiscordVcUrl,
  subscribeCollabDecks,
  createCollabDeck,
  deleteCollabDeck,
  subscribeCollabCards,
  addCollabCard,
  addCollabCardsBatch,
  updateCollabCard,
  deleteCollabCard,
  formatSocialError
} from '../social-service.js';
import { showAlert, showConfirm, showPrompt, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);
const CHAT_NOTIF_PREF_KEY = 'studyloop_chat_notif_v1';

function loadChatNotifEnabled() {
  try {
    const val = localStorage.getItem(CHAT_NOTIF_PREF_KEY);
    return val === null ? true : val === '1';
  } catch (_) {
    return true;
  }
}

function saveChatNotifEnabled(flag) {
  try {
    localStorage.setItem(CHAT_NOTIF_PREF_KEY, flag ? '1' : '0');
  } catch (_) {}
}

function formatChatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function createSocialView(ctx) {
  let activeUser = null;
  let myProfile = null;
  let activeTab = 'chats'; // 'chats' | 'friends'
  let activeChatId = null;
  let permissionBlocked = false;

  let incomingReqs = [];
  let outgoingReqs = [];
  let friends = [];
  let chats = [];
  let messages = [];
  const pendingChats = new Map();

  let unsubIncoming = null;
  let unsubOutgoing = null;
  let unsubFriends = null;
  let unsubChats = null;
  let unsubMessages = null;
  let unsubCollabDecks = null;
  let unsubCollabCards = null;

  let groupMode = 'create'; // 'create' | 'add'
  let collabMode = false;
  let activeCollabDeckId = null;
  let collabDecks = [];
  let collabCards = [];
  let editingCollabCardId = null;
  let selectedMessageId = null;
  let editingMessageId = null;
  const deckPickerSelectedIds = new Set();
  let sendingDecksInProgress = false;
  let notifEnabled = loadChatNotifEnabled();
  let chatsInitialized = false;
  let reqsInitialized = false;
  const knownChatTimestamps = new Map();
  const knownReqIds = new Set();
  const localReadGuard = new Map();

  function isSocialModalOpen() {
    const modal = $('social-modal');
    return Boolean(modal && !modal.classList.contains('hidden'));
  }

  function isChatUnread(chat) {
    if (!myProfile || !chat) return false;
    const lastAt = Number(chat.lastMessageAt || 0);
    if (!lastAt || !chat.lastMessage) return false;
    if (!chat.lastMessageSenderUid || chat.lastMessageSenderUid === myProfile.uid) return false;
    const myRead = Math.max(
      Number(chat.lastReadAt?.[myProfile.uid] || 0),
      Number(localReadGuard.get(chat.id) || 0)
    );
    return lastAt > myRead;
  }

  function renderNotifButton() {
    const btn = $('btn-social-notif');
    if (!btn) return;
    btn.textContent = notifEnabled ? '通知ON' : '通知OFF';
    btn.classList.toggle('primary-pill', notifEnabled);
  }

  function sendBrowserNotification(title, body, chatId = '') {
    if (!notifEnabled) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const opts = {
      body,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: chatId ? `studyloop_chat_${chatId}` : 'studyloop_social',
      data: { chatId }
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration()
        .then((reg) => {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(title, opts);
          }
          const n = new Notification(title, opts);
          n.onclick = () => {
            window.focus();
            open();
            if (chatId) openChatRoom(chatId);
          };
          return null;
        })
        .catch(() => {
          try {
            const n = new Notification(title, opts);
            n.onclick = () => {
              window.focus();
              open();
              if (chatId) openChatRoom(chatId);
            };
          } catch (_) {}
        });
    } else {
      try {
        const n = new Notification(title, opts);
        n.onclick = () => {
          window.focus();
          open();
          if (chatId) openChatRoom(chatId);
        };
      } catch (_) {}
    }
  }

  function notifyIncomingMessage(chat) {
    if (!notifEnabled || !chat) return;
    const roomVisible =
      isSocialModalOpen() &&
      !collabMode &&
      activeChatId === chat.id &&
      document.visibilityState === 'visible';
    if (roomVisible) return;

    const chatTitle = getChatTitle(chat);
    const sender = chat.lastMessageSenderName || chatTitle;
    const title = chat.type === 'group' ? `${chatTitle}（${sender}）` : sender;
    const body = String(chat.lastMessage || '新しいメッセージ');

    if (document.visibilityState === 'visible') {
      ctx.haptic(18);
      showToast(`${title}: ${body.slice(0, 36)}`, {
        actionLabel: '開く',
        duration: 4200,
        onAction: () => {
          open();
          openChatRoom(chat.id);
        }
      });
    }
    if (document.visibilityState !== 'visible' || !isSocialModalOpen()) {
      sendBrowserNotification(title, body, chat.id);
    }
  }

  function maybeMarkActiveChatRead() {
    if (!isSocialModalOpen() || !activeChatId || collabMode || !myProfile) return;
    if (document.visibilityState === 'hidden') return;
    const chat = chats.find((c) => c.id === activeChatId);
    if (!chat) return;

    const latestMsgTs = messages.length > 0 ? Number(messages[messages.length - 1].createdAt || 0) : 0;
    const targetTs = Math.max(Number(chat.lastMessageAt || 0), latestMsgTs);
    if (targetTs <= 0) return;

    const currentRead = Math.max(
      Number(chat.lastReadAt?.[myProfile.uid] || 0),
      Number(localReadGuard.get(activeChatId) || 0)
    );
    if (targetTs <= currentRead) return;

    localReadGuard.set(activeChatId, targetTs);
    updateHeaderBadge();
    markChatAsRead(activeChatId, myProfile.uid, targetTs).catch(() => {});
  }

  function cancelMessageEdit() {
    editingMessageId = null;
    $('social-edit-banner')?.classList.add('hidden');
    const sendBtn = $('btn-chat-send');
    if (sendBtn) sendBtn.textContent = '送信';
    const inp = $('social-chat-input');
    if (inp) {
      inp.value = '';
      inp.placeholder = 'メッセージを入力...';
    }
  }

  function startMessageEdit(msg) {
    if (!msg || msg.type !== 'text') return;
    editingMessageId = msg.id;
    selectedMessageId = null;
    $('social-edit-banner')?.classList.remove('hidden');
    const sendBtn = $('btn-chat-send');
    if (sendBtn) sendBtn.textContent = '保存';
    const inp = $('social-chat-input');
    if (inp) {
      inp.value = msg.text || '';
      inp.placeholder = '編集後のメッセージを入力...';
      inp.focus();
      try {
        inp.setSelectionRange(inp.value.length, inp.value.length);
      } catch (_) {}
    }
    renderMessages(false);
  }

  function clearSubscriptions() {
    if (unsubIncoming) { unsubIncoming(); unsubIncoming = null; }
    if (unsubOutgoing) { unsubOutgoing(); unsubOutgoing = null; }
    if (unsubFriends) { unsubFriends(); unsubFriends = null; }
    if (unsubChats) { unsubChats(); unsubChats = null; }
    if (unsubMessages) { unsubMessages(); unsubMessages = null; }
    if (unsubCollabDecks) { unsubCollabDecks(); unsubCollabDecks = null; }
    if (unsubCollabCards) { unsubCollabCards(); unsubCollabCards = null; }
    incomingReqs = [];
    outgoingReqs = [];
    friends = [];
    chats = [];
    messages = [];
    collabDecks = [];
    collabCards = [];
    collabMode = false;
    activeCollabDeckId = null;
    editingCollabCardId = null;
    selectedMessageId = null;
    editingMessageId = null;
    chatsInitialized = false;
    reqsInitialized = false;
    knownChatTimestamps.clear();
    knownReqIds.clear();
    localReadGuard.clear();
    pendingChats.clear();
    activeChatId = null;
  }

  function updateHeaderBadge() {
    const unreadChats = activeUser && myProfile ? chats.filter((c) => isChatUnread(c)).length : 0;
    const dot = $('social-badge-dot');
    if (dot) {
      const hasNotif = Boolean(activeUser && (incomingReqs.length > 0 || unreadChats > 0));
      dot.classList.toggle('hidden', !hasNotif);
    }
    const chatsBadge = $('social-chats-badge');
    if (chatsBadge) {
      chatsBadge.textContent = String(unreadChats);
      chatsBadge.classList.toggle('hidden', unreadChats === 0);
    }
    const reqBadge = $('social-req-badge');
    if (reqBadge) {
      reqBadge.textContent = String(incomingReqs.length);
      reqBadge.classList.toggle('hidden', incomingReqs.length === 0);
    }
  }

  function handleSubError(err) {
    console.warn('Social Firestore error:', err);
    if (isPermissionError(err)) {
      permissionBlocked = true;
      renderModalView();
    }
  }

  async function initForUser(user) {
    clearSubscriptions();
    activeUser = user || null;
    myProfile = null;
    permissionBlocked = false;

    if (!activeUser) {
      updateHeaderBadge();
      renderModalView();
      return;
    }

    try {
      myProfile = await ensureUserProfile(activeUser);
    } catch (err) {
      handleSubError(err);
      renderModalView();
      return;
    }

    unsubIncoming = subscribeIncomingRequests(activeUser.uid, (list) => {
      if (reqsInitialized && notifEnabled) {
        list.forEach((req) => {
          if (!knownReqIds.has(req.id)) {
            const label = `${req.fromName || 'ユーザー'} さんからフレンド申請が届きました`;
            if (document.visibilityState === 'visible') {
              showToast(label, {
                actionLabel: '見る',
                duration: 4200,
                onAction: () => {
                  activeTab = 'friends';
                  closeChatRoom();
                  open();
                }
              });
            }
            if (document.visibilityState !== 'visible' || !isSocialModalOpen()) {
              sendBrowserNotification('StudyLoop フレンド申請', label, '');
            }
          }
        });
      }
      knownReqIds.clear();
      list.forEach((req) => knownReqIds.add(req.id));
      reqsInitialized = true;

      incomingReqs = list;
      updateHeaderBadge();
      renderFriendsPanel();
    }, handleSubError);

    unsubOutgoing = subscribeOutgoingRequests(activeUser.uid, (list) => {
      outgoingReqs = list;
      renderFriendsPanel();
    }, handleSubError);

    unsubFriends = subscribeFriends(activeUser.uid, (list) => {
      friends = list;
      renderFriendsPanel();
    }, handleSubError);

    unsubChats = subscribeMyChats(activeUser.uid, (list) => {
      const serverIds = new Set(list.map((c) => c.id));
      for (const pid of pendingChats.keys()) {
        if (serverIds.has(pid)) pendingChats.delete(pid);
      }
      const merged = [...list];
      for (const pChat of pendingChats.values()) {
        if (!serverIds.has(pChat.id)) merged.push(pChat);
      }
      merged.sort((a, b) => (b.lastMessageAt || b.createdAt || 0) - (a.lastMessageAt || a.createdAt || 0));

      if (chatsInitialized && myProfile) {
        merged.forEach((chat) => {
          const prevTs = knownChatTimestamps.get(chat.id) || 0;
          const nextTs = Number(chat.lastMessageAt || 0);
          if (
            nextTs > prevTs &&
            chat.lastMessage &&
            chat.lastMessageSenderUid &&
            chat.lastMessageSenderUid !== myProfile.uid
          ) {
            notifyIncomingMessage(chat);
          }
        });
      }
      merged.forEach((chat) => {
        knownChatTimestamps.set(chat.id, Number(chat.lastMessageAt || chat.createdAt || 0));
      });
      chatsInitialized = true;

      chats = merged;
      updateHeaderBadge();
      renderChatsList();
      if (activeChatId && !chats.some((c) => c.id === activeChatId) && !pendingChats.has(activeChatId)) {
        closeChatRoom();
      } else if (activeChatId) {
        renderChatRoomHeader();
        if (!collabMode) {
          renderMessages(false);
          maybeMarkActiveChatRead();
        }
      }
    }, handleSubError);

    renderModalView();
  }

  function getChatTitle(chat) {
    if (!chat) return 'チャット';
    if (chat.type === 'group') return chat.name || 'グループ';
    const otherUid = (chat.members || []).find((m) => m !== myProfile?.uid);
    if (otherUid && chat.memberNames && chat.memberNames[otherUid]) {
      return chat.memberNames[otherUid];
    }
    const f = friends.find((x) => x.uid === otherUid);
    return f ? f.name : 'ダイレクトチャット';
  }

  function renderModalView() {
    const loggedIn = Boolean(activeUser);
    $('social-login-section')?.classList.toggle('hidden', loggedIn);
    $('social-rules-warning')?.classList.toggle('hidden', !loggedIn || !permissionBlocked);
    $('social-main-section')?.classList.toggle('hidden', !loggedIn || permissionBlocked);

    if (!loggedIn || permissionBlocked) return;

    if (myProfile) {
      const nameEl = $('social-my-name');
      const codeEl = $('social-my-code');
      if (nameEl) nameEl.textContent = myProfile.displayName || 'ユーザー';
      if (codeEl) codeEl.textContent = myProfile.friendCode || '---';
    }
    renderNotifButton();

    const inRoom = Boolean(activeChatId);
    const inCollabList = inRoom && collabMode && !activeCollabDeckId;
    const inCollabDetail = inRoom && collabMode && Boolean(activeCollabDeckId);

    $('social-home-panels')?.classList.toggle('hidden', inRoom);
    $('social-room-panel')?.classList.toggle('hidden', !inRoom || collabMode);
    $('social-group-panel')?.classList.add('hidden');
    $('social-collab-panel')?.classList.toggle('hidden', !inCollabList);
    $('social-collab-detail-panel')?.classList.toggle('hidden', !inCollabDetail);

    if (!inRoom) {
      $('btn-social-tab-chats')?.classList.toggle('active', activeTab === 'chats');
      $('btn-social-tab-friends')?.classList.toggle('active', activeTab === 'friends');
      $('social-panel-chats')?.classList.toggle('hidden', activeTab !== 'chats');
      $('social-panel-friends')?.classList.toggle('hidden', activeTab !== 'friends');
      renderChatsList();
      renderFriendsPanel();
    } else if (inCollabDetail) {
      renderCollabDetail();
    } else if (inCollabList) {
      renderCollabList();
    } else {
      renderChatRoomHeader();
      renderMessages();
    }
  }

  function renderChatsList() {
    const list = $('social-chats-list');
    if (!list) return;
    list.innerHTML = '';

    if (chats.length === 0) {
      list.innerHTML = '<div class="social-empty">まだチャットがありません。フレンドを追加して会話を始めましょう。</div>';
      return;
    }

    chats.forEach((chat) => {
      const title = getChatTitle(chat);
      const isGroup = chat.type === 'group';
      const memberCount = (chat.members || []).length;
      const unread = isChatUnread(chat);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'social-chat-row' + (unread ? ' is-unread' : '');
      item.innerHTML = `
        <div class="social-avatar ${isGroup ? 'group' : ''}">${isGroup ? 'G' : escapeHtml(title.slice(0, 1).toUpperCase())}</div>
        <div class="social-chat-info">
          <div class="social-chat-top">
            <span class="social-chat-name">${escapeHtml(title)}${isGroup ? ` <small>(${memberCount})</small>` : ''}</span>
            <span class="social-chat-time">${escapeHtml(formatChatTime(chat.lastMessageAt || chat.createdAt))}</span>
          </div>
          <div class="social-chat-bottom">
            <div class="social-chat-last">${escapeHtml(chat.lastMessage || 'メッセージはまだありません')}</div>
            ${unread ? '<span class="social-unread-dot" aria-label="未読"></span>' : ''}
          </div>
        </div>
      `;
      item.addEventListener('click', () => openChatRoom(chat.id));
      list.appendChild(item);
    });
  }

  function renderFriendsPanel() {
    const inBox = $('social-incoming-box');
    const inList = $('social-incoming-list');
    if (inBox && inList) {
      inList.innerHTML = '';
      inBox.classList.toggle('hidden', incomingReqs.length === 0);
      incomingReqs.forEach((req) => {
        const row = document.createElement('div');
        row.className = 'social-person-row';
        row.innerHTML = `
          <div class="social-person-info">
            <div class="social-person-name">${escapeHtml(req.fromName || 'ユーザー')}</div>
            <div class="social-person-sub">${escapeHtml(req.fromCode || '')} から申請</div>
          </div>
          <div class="social-person-actions">
            <button type="button" class="mini-link-btn primary-pill btn-accept">承認</button>
            <button type="button" class="mini-link-btn danger-link btn-reject">拒否</button>
          </div>
        `;
        row.querySelector('.btn-accept')?.addEventListener('click', async () => {
          try {
            await acceptFriendRequest(myProfile, req);
            ctx.haptic(12);
            showToast(`${req.fromName || 'ユーザー'} さんとフレンドになりました`);
          } catch (err) {
            await showAlert('エラー', formatSocialError(err));
          }
        });
        row.querySelector('.btn-reject')?.addEventListener('click', async () => {
          try {
            await deleteFriendRequest(req.id);
            showToast('申請を拒否しました');
          } catch (err) {
            await showAlert('エラー', formatSocialError(err));
          }
        });
        inList.appendChild(row);
      });
    }

    const outBox = $('social-outgoing-box');
    const outList = $('social-outgoing-list');
    if (outBox && outList) {
      outList.innerHTML = '';
      outBox.classList.toggle('hidden', outgoingReqs.length === 0);
      outgoingReqs.forEach((req) => {
        const row = document.createElement('div');
        row.className = 'social-person-row';
        row.innerHTML = `
          <div class="social-person-info">
            <div class="social-person-name">${escapeHtml(req.toName || 'ユーザー')}</div>
            <div class="social-person-sub">${escapeHtml(req.toCode || '')} へ承認待ち</div>
          </div>
          <div class="social-person-actions">
            <button type="button" class="mini-link-btn danger-link btn-cancel-req">取消</button>
          </div>
        `;
        row.querySelector('.btn-cancel-req')?.addEventListener('click', async () => {
          try {
            await deleteFriendRequest(req.id);
            showToast('申請を取り消しました');
          } catch (err) {
            await showAlert('エラー', formatSocialError(err));
          }
        });
        outList.appendChild(row);
      });
    }

    const fList = $('social-friends-list');
    if (fList) {
      fList.innerHTML = '';
      if (friends.length === 0) {
        fList.innerHTML = '<div class="social-empty">フレンドがまだいません。相手のフレンドIDを入力して申請しましょう。</div>';
        return;
      }
      friends.forEach((f) => {
        const row = document.createElement('div');
        row.className = 'social-person-row';
        row.innerHTML = `
          <div class="social-person-info">
            <div class="social-person-name">${escapeHtml(f.name)}</div>
            <div class="social-person-sub">${escapeHtml(f.code || '')}</div>
          </div>
          <div class="social-person-actions">
            <button type="button" class="mini-link-btn btn-open-dm">チャット</button>
            <button type="button" class="mini-link-btn danger-link btn-del-friend">解除</button>
          </div>
        `;
        row.querySelector('.btn-open-dm')?.addEventListener('click', async () => {
          try {
            const chatObj = await openOrCreateDmChat(myProfile, f, chats);
            if (!chats.some((c) => c.id === chatObj.id)) {
              pendingChats.set(chatObj.id, chatObj);
              chats = [chatObj, ...chats];
            }
            openChatRoom(chatObj.id);
          } catch (err) {
            await showAlert('エラー', formatSocialError(err));
          }
        });
        row.querySelector('.btn-del-friend')?.addEventListener('click', async () => {
          const ok = await showConfirm('フレンド解除', `${f.name} さんをフレンドから外しますか？`, {
            confirmLabel: '解除',
            danger: true
          });
          if (!ok) return;
          try {
            await removeFriend(f.pairId);
            showToast('フレンドを解除しました');
          } catch (err) {
            await showAlert('エラー', formatSocialError(err));
          }
        });
        fList.appendChild(row);
      });
    }
  }

  function openChatRoom(chatId) {
    if (unsubMessages) { unsubMessages(); unsubMessages = null; }
    closeCollabMode();
    cancelMessageEdit();
    selectedMessageId = null;
    activeChatId = chatId;
    messages = [];
    $('social-deck-picker')?.classList.add('hidden');
    $('social-discord-panel')?.classList.add('hidden');
    renderModalView();
    maybeMarkActiveChatRead();

    let prevCount = 0;
    unsubMessages = subscribeChatMessages(chatId, (list) => {
      const grew = list.length > prevCount;
      prevCount = list.length;
      messages = list;
      if (editingMessageId && !messages.some((m) => m.id === editingMessageId)) {
        cancelMessageEdit();
      }
      renderMessages(grew);
      maybeMarkActiveChatRead();
    }, handleSubError);
  }

  function closeCollabMode() {
    if (unsubCollabDecks) { unsubCollabDecks(); unsubCollabDecks = null; }
    if (unsubCollabCards) { unsubCollabCards(); unsubCollabCards = null; }
    collabMode = false;
    activeCollabDeckId = null;
    editingCollabCardId = null;
    collabDecks = [];
    collabCards = [];
    $('collab-add-form')?.classList.add('hidden');
    $('collab-local-picker')?.classList.add('hidden');
  }

  function closeChatRoom() {
    if (unsubMessages) { unsubMessages(); unsubMessages = null; }
    closeCollabMode();
    cancelMessageEdit();
    selectedMessageId = null;
    activeChatId = null;
    messages = [];
    $('social-deck-picker')?.classList.add('hidden');
    $('social-discord-panel')?.classList.add('hidden');
    renderModalView();
  }

  function renderChatRoomHeader() {
    const chat = chats.find((c) => c.id === activeChatId);
    const titleEl = $('social-room-title');
    const subEl = $('social-room-sub');
    const isGroup = chat?.type === 'group';

    if (titleEl) titleEl.textContent = getChatTitle(chat);
    if (subEl) {
      if (isGroup) {
        const names = Object.values(chat.memberNames || {});
        subEl.textContent = `${(chat.members || []).length}人: ${names.join('・')}`;
        subEl.classList.remove('hidden');
      } else {
        subEl.classList.add('hidden');
      }
    }

    const hasVc = Boolean(chat?.discordVcUrl && isValidDiscordVcUrl(chat.discordVcUrl));
    const hasLinked = Boolean(chat?.discordWebhookUrl || hasVc);

    $('btn-room-vc')?.classList.toggle('hidden', !hasVc);
    const discBtn = $('btn-room-discord');
    if (discBtn) {
      discBtn.classList.toggle('discord-linked', hasLinked);
      discBtn.textContent = hasLinked ? '連携中' : '連携';
    }
    $('social-room-subbar')?.classList.toggle('hidden', !isGroup);
  }

  async function importDecksListIntoApp(rawDecks, rawFolders = [], rawImages = null) {
    const imgKeyToLocalRef = await restoreIncomingShareImages(rawImages);
    const resolveIncomingImg = (val) => resolveIncomingImageRef(val, imgKeyToLocalRef);

    const folderIdMap = new Map();
    const usedFolderIds = new Set((rawDecks || []).map((d) => d.folderId).filter(Boolean));
    (rawFolders || []).forEach((f) => {
      if (!f || !usedFolderIds.has(f.id)) return;
      const existing = (ctx.appData.folders || []).find((ef) => ef.name === f.name);
      if (existing) {
        folderIdMap.set(f.id, existing.id);
      } else {
        const nf = { id: uid('folder'), name: f.name };
        ctx.appData.folders.push(nf);
        folderIdMap.set(f.id, nf.id);
      }
    });

    const created = [];
    for (const d of (rawDecks || [])) {
      const cards = [];
      for (const c of (Array.isArray(d.cards) ? d.cards : [])) {
        if (!c) continue;
        const imgRef = await resolveIncomingImg(c.image);
        const backImgRef = await resolveIncomingImg(c.backImage);
        if ((!c.front && !imgRef) || (!c.back && !backImgRef)) continue;
        cards.push(normalizeCard({
          category: c.category || '一般',
          front: c.front || '',
          back: c.back || '',
          hint: c.hint || '',
          image: imgRef,
          backImage: backImgRef
        }));
      }
      if (cards.length === 0) continue;
      const newDeck = {
        id: uid('deck'),
        folderId: d.folderId ? (folderIdMap.get(d.folderId) || '') : '',
        title: String(d.title || '共有単語帳').trim() || '共有単語帳',
        cards
      };
      ctx.appData.decks.push(newDeck);
      created.push(newDeck);
    }
    return created;
  }

  async function importDeckFromMessage(msg) {
    try {
      let created = [];
      if (msg.deckPayloadJson) {
        const parsed = JSON.parse(msg.deckPayloadJson);
        if (Array.isArray(parsed.decks) && parsed.decks.length > 0) {
          created = await importDecksListIntoApp(parsed.decks, parsed.folders || [], parsed.images || null);
        } else if (Array.isArray(parsed.cards)) {
          created = await importDecksListIntoApp([{ title: parsed.title || msg.deckTitle, cards: parsed.cards }], [], parsed.images || null);
        }
      } else if (msg.shareId) {
        showToast('共有単語帳を取得中...');
        const res = await fetchShareById(msg.shareId);
        if (res?.payload && Array.isArray(res.payload.decks)) {
          created = await importDecksListIntoApp(res.payload.decks, res.payload.folders || [], res.payload.images || null);
        }
      }

      if (created.length === 0) {
        showToast('取り込めるカードがありません');
        return;
      }
      const totalCards = created.reduce((s, d) => s + d.cards.length, 0);
      ctx.save();
      ctx.refreshHomeView();
      ctx.haptic(14);
      if (created.length === 1) {
        showToast(`「${created[0].title}」（${totalCards}問）を取り込みました`);
      } else {
        showToast(`${created.length}冊（計${totalCards}問）を取り込みました`);
      }
    } catch (err) {
      showToast(err?.message || '単語帳データの読み込みに失敗しました');
    }
  }

  function getMessagePreviewText(msg) {
    if (!msg) return '';
    if (msg.type === 'deck') {
      const cnt = Number(msg.deckCount || 1);
      return cnt > 1
        ? `📘 単語帳${cnt}冊: ${msg.deckTitle || '単語帳'} (${Number(msg.deckCardCount || 0)}問)`
        : `📘 単語帳: ${msg.deckTitle || '単語帳'} (${Number(msg.deckCardCount || 0)}問)`;
    }
    return String(msg.text || '').slice(0, 60);
  }

  async function handleDeleteMessage(msg) {
    if (!activeChatId || !msg) return;
    const preview = getMessagePreviewText(msg);
    const ok = await showConfirm('メッセージを削除しますか？', preview, {
      confirmLabel: '削除',
      danger: true
    });
    if (!ok) return;

    const isLatest = messages.length > 0 && messages[messages.length - 1].id === msg.id;
    const prevMsg = isLatest && messages.length >= 2 ? messages[messages.length - 2] : null;
    const fallbackLast = isLatest ? (prevMsg ? getMessagePreviewText(prevMsg) : '') : null;

    try {
      await deleteChatMessage(activeChatId, msg.id, fallbackLast, isLatest);
      if (editingMessageId === msg.id) cancelMessageEdit();
      if (selectedMessageId === msg.id) selectedMessageId = null;
      ctx.haptic(10);
      showToast('メッセージを削除しました');
    } catch (err) {
      await showAlert('削除エラー', formatSocialError(err));
    }
  }

  function renderMessages(forceScrollBottom = true) {
    const list = $('social-messages-list');
    if (!list) return;

    const prevScrollTop = list.scrollTop;
    const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 64;

    list.innerHTML = '';

    if (messages.length === 0) {
      list.innerHTML = '<div class="social-empty">最初のメッセージを送ってみましょう</div>';
      return;
    }

    const chat = chats.find((c) => c.id === activeChatId);
    const isGroup = chat?.type === 'group';
    const otherMembers = (chat?.members || []).filter((uid) => uid !== myProfile?.uid);
    const readMap = chat?.lastReadAt || {};

    messages.forEach((msg) => {
      const isMine = msg.senderUid === myProfile?.uid;
      const isSelected = isMine && selectedMessageId === msg.id;
      const wrap = document.createElement('div');
      wrap.className = 'chat-msg-wrap ' + (isMine ? 'mine' : 'theirs') + (isSelected ? ' is-selected' : '');

      let bodyHtml = '';
      if (msg.type === 'deck' && (msg.deckPayloadJson || msg.shareId)) {
        const dCount = Number(msg.deckCount || 1);
        const cCount = Number(msg.deckCardCount || 0);
        const metaText = dCount > 1 ? `${dCount}冊 / 計${cCount}問` : `${cCount}問`;
        const namesLine = dCount > 1 && msg.deckNamesPreview
          ? `<div class="chat-deck-names">${escapeHtml(msg.deckNamesPreview)}</div>`
          : '';
        const btnLabel = dCount > 1 ? `${dCount}冊をまとめて取り込む` : 'マイ単語帳に取り込む';
        bodyHtml = `
          <div class="chat-deck-card">
            <div class="chat-deck-title">📘 ${escapeHtml(msg.deckTitle || '単語帳')}</div>
            <div class="chat-deck-meta">${metaText}</div>
            ${namesLine}
            <button type="button" class="chat-deck-import-btn">${btnLabel}</button>
          </div>
        `;
      } else {
        bodyHtml = `<div class="chat-bubble">${escapeHtml(msg.text || '')}</div>`;
      }

      let readHtml = '';
      if (isMine && otherMembers.length > 0) {
        const msgTs = Number(msg.createdAt || 0);
        const readCount = otherMembers.filter((uid) => Number(readMap[uid] || 0) >= msgTs).length;
        if (readCount > 0) {
          readHtml = `<span class="chat-read-label">${isGroup ? `既読 ${readCount}` : '既読'}</span>`;
        }
      }
      const editedHtml = msg.editedAt ? '<span class="chat-edited-label">編集済み</span>' : '';
      const timeHtml = `<span>${escapeHtml(formatChatTime(msg.createdAt))}</span>`;
      const metaHtml = isMine
        ? `${readHtml}${editedHtml}${timeHtml}`
        : `${timeHtml}${editedHtml}`;

      const actionsHtml = isSelected
        ? `<div class="chat-msg-actions">
            ${msg.type === 'text' ? '<button type="button" class="chat-msg-act-btn btn-msg-edit">編集</button>' : ''}
            <button type="button" class="chat-msg-act-btn danger btn-msg-del">削除</button>
          </div>`
        : '';

      wrap.innerHTML = `
        ${!isMine && isGroup ? `<div class="chat-sender-name">${escapeHtml(msg.senderName || 'ユーザー')}</div>` : ''}
        <div class="chat-msg-body">${bodyHtml}</div>
        <div class="chat-msg-meta">${metaHtml}</div>
        ${actionsHtml}
      `;

      wrap.querySelector('.chat-deck-import-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        importDeckFromMessage(msg);
      });

      if (isMine) {
        wrap.querySelector('.chat-msg-body')?.addEventListener('click', (e) => {
          e.stopPropagation();
          selectedMessageId = selectedMessageId === msg.id ? null : msg.id;
          ctx.haptic(6);
          renderMessages(false);
        });
        wrap.querySelector('.btn-msg-edit')?.addEventListener('click', (e) => {
          e.stopPropagation();
          startMessageEdit(msg);
        });
        wrap.querySelector('.btn-msg-del')?.addEventListener('click', (e) => {
          e.stopPropagation();
          handleDeleteMessage(msg);
        });
      }

      list.appendChild(wrap);
    });

    if (forceScrollBottom || wasNearBottom) {
      list.scrollTop = list.scrollHeight;
    } else {
      list.scrollTop = prevScrollTop;
    }
  }

  function openGroupPanel(mode) {
    groupMode = mode;
    const chat = chats.find((c) => c.id === activeChatId);
    const existingSet = new Set(mode === 'add' && chat ? (chat.members || []) : []);
    const candidates = friends.filter((f) => !existingSet.has(f.uid));

    $('social-home-panels')?.classList.add('hidden');
    $('social-room-panel')?.classList.add('hidden');
    $('social-group-panel')?.classList.remove('hidden');

    const titleEl = $('social-group-panel-title');
    const nameWrap = $('social-group-name-wrap');
    const submitBtn = $('btn-social-group-submit');
    if (titleEl) titleEl.textContent = mode === 'add' ? 'グループにメンバー追加' : '新しいグループチャット';
    nameWrap?.classList.toggle('hidden', mode === 'add');
    if ($('social-group-name-input')) $('social-group-name-input').value = '';
    if (submitBtn) submitBtn.textContent = mode === 'add' ? '選択したフレンドを追加' : 'グループを作成';

    const list = $('social-group-friend-picker');
    if (!list) return;
    list.innerHTML = '';
    if (candidates.length === 0) {
      list.innerHTML = '<div class="social-empty">追加できるフレンドがいません。先にフレンド登録してください。</div>';
      return;
    }

    candidates.forEach((f) => {
      const label = document.createElement('label');
      label.className = 'social-pick-row';
      label.innerHTML = `
        <input type="checkbox" class="social-group-chk" value="${escapeHtml(f.uid)}">
        <span>${escapeHtml(f.name)} <small class="muted-small">${escapeHtml(f.code || '')}</small></span>
      `;
      list.appendChild(label);
    });
  }

  function updateDeckPickerUI() {
    const allDecks = ctx.appData.decks || [];
    const validIds = new Set(allDecks.map((d) => d.id));
    for (const id of Array.from(deckPickerSelectedIds)) {
      if (!validIds.has(id)) deckPickerSelectedIds.delete(id);
    }

    const picked = allDecks.filter((d) => deckPickerSelectedIds.has(d.id));
    const totalCards = picked.reduce((s, d) => s + (d.cards?.length || 0), 0);
    const summaryEl = $('social-deck-picker-summary');
    const selectAllBtn = $('btn-deck-picker-select-all');
    const sendBtn = $('btn-chat-send-selected-decks');

    if (summaryEl) {
      summaryEl.textContent = picked.length > 0
        ? `${picked.length}冊選択中（計${totalCards}問）`
        : '送る単語帳を選択（複数可）';
    }
    if (selectAllBtn) {
      const allSelected = allDecks.length > 0 && allDecks.every((d) => deckPickerSelectedIds.has(d.id));
      selectAllBtn.textContent = allSelected ? '全解除' : '全選択';
    }
    if (sendBtn && !sendingDecksInProgress) {
      sendBtn.disabled = picked.length === 0;
      sendBtn.textContent = picked.length > 0
        ? (picked.length === 1
          ? `「${picked[0].title}」を送信（${totalCards}問）`
          : `選択した ${picked.length}冊（計${totalCards}問）をまとめて送信`)
        : '単語帳を選択してください';
    }
  }

  function renderDeckPickerList() {
    const list = $('social-deck-picker-list');
    if (!list) return;
    list.innerHTML = '';

    const folderNameById = new Map((ctx.appData.folders || []).map((f) => [f.id, f.name]));
    const allDecks = ctx.appData.decks || [];
    if (allDecks.length === 0) {
      list.innerHTML = '<div class="muted-small" style="padding: 8px; text-align: center;">送信できる単語帳がありません</div>';
      updateDeckPickerUI();
      return;
    }

    allDecks.forEach((deck) => {
      const isChecked = deckPickerSelectedIds.has(deck.id);
      const fName = deck.folderId ? folderNameById.get(deck.folderId) : '';
      const label = document.createElement('label');
      label.className = 'social-deck-pick-row' + (isChecked ? ' is-selected' : '');
      label.innerHTML = `
        <span class="social-deck-pick-left">
          <input type="checkbox" class="social-deck-pick-chk" ${isChecked ? 'checked' : ''}>
          <span class="social-deck-pick-title">${fName ? `<small class="muted-small">[${escapeHtml(fName)}]</small> ` : ''}${escapeHtml(deck.title)}</span>
        </span>
        <span class="muted-small" style="flex-shrink: 0;">${deck.cards.length}問</span>
      `;
      const cb = label.querySelector('.social-deck-pick-chk');
      cb?.addEventListener('change', (e) => {
        if (e.target.checked) deckPickerSelectedIds.add(deck.id);
        else deckPickerSelectedIds.delete(deck.id);
        label.classList.toggle('is-selected', e.target.checked);
        ctx.haptic(6);
        updateDeckPickerUI();
      });
      list.appendChild(label);
    });

    updateDeckPickerUI();
  }

  function openDeckPicker() {
    const picker = $('social-deck-picker');
    if (!picker) return;
    const willOpen = picker.classList.contains('hidden');
    if (willOpen) {
      $('social-discord-panel')?.classList.add('hidden');
      deckPickerSelectedIds.clear();
      renderDeckPickerList();
    }
    picker.classList.toggle('hidden', !willOpen);
  }

  async function publishBundleShareForChat(selectedDecks, title) {
    const sharePrefs = loadSharePrefs();
    const payload = await attachCompressedImagesToPayload(
      buildSharePayload(ctx.appData, selectedDecks.map((d) => d.id)),
      selectedDecks
    );
    const totalCards = selectedDecks.reduce((s, d) => s + (d.cards?.length || 0), 0);
    const pub = await publishShare({
      payload,
      title: title || selectedDecks[0]?.title || '共有単語帳',
      author: myProfile?.displayName || sharePrefs.author || '',
      visibility: 'unlisted',
      passcode: sharePrefs.passcode || ''
    });
    const url = buildShareUrl(pub.id);
    upsertMyShare({
      id: pub.id,
      editKey: pub.editKey,
      title: title || selectedDecks[0]?.title || '共有単語帳',
      author: myProfile?.displayName || sharePrefs.author || '',
      visibility: 'unlisted',
      deckCount: selectedDecks.length,
      cardCount: totalCards,
      updatedAt: pub.updatedAt || new Date().toISOString()
    });
    return { id: pub.id, url };
  }

  async function sendSelectedDecksToChat() {
    if (!activeChatId || !myProfile || sendingDecksInProgress) return;
    const selectedDecks = (ctx.appData.decks || []).filter((d) => deckPickerSelectedIds.has(d.id));
    if (selectedDecks.length === 0) return;

    const sendBtn = $('btn-chat-send-selected-decks');
    sendingDecksInProgress = true;
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.textContent = '送信中...';
    }

    let publishedShare = null;
    try {
      const result = await sendDecksMessage(
        activeChatId,
        myProfile,
        selectedDecks,
        ctx.appData.folders || [],
        {
          publishFallback: async (title) => {
            publishedShare = await publishBundleShareForChat(selectedDecks, title);
            return publishedShare;
          }
        }
      );

      $('social-deck-picker')?.classList.add('hidden');
      deckPickerSelectedIds.clear();
      ctx.haptic(12);

      const activeChat = chats.find((c) => c.id === activeChatId);
      const sentLabel = result.deckCount === 1
        ? `「${result.displayTitle}」`
        : `${result.deckCount}冊（計${result.totalCards}問）`;

      if (activeChat?.discordWebhookUrl) {
        showToast(`${sentLabel}を送信しました（Discordへ共有URL転送中...）`);
        const webhookUrl = activeChat.discordWebhookUrl;
        const senderLabel = `${myProfile.displayName} (StudyLoop)`;
        const baseMsg = result.deckCount === 1
          ? `📘 単語帳「${result.displayTitle}」（${result.totalCards}問）を StudyLoop で共有しました`
          : `📘 単語帳「${result.displayTitle}」（${result.deckCount}冊 / 計${result.totalCards}問）を StudyLoop で共有しました`;
        const decksSnapshot = [...selectedDecks];
        const existingShare = publishedShare;
        (async () => {
          try {
            const shareInfo = existingShare || await publishBundleShareForChat(decksSnapshot, result.displayTitle);
            await relayToDiscordWebhook(webhookUrl, {
              username: senderLabel,
              content: `${baseMsg}\n🔗 取り込みURL: ${shareInfo.url}`
            });
            showToast('Discordへ共有URL付きで転送しました');
          } catch (pubErr) {
            console.warn('Discord share URL publish failed, falling back to plain relay:', pubErr);
            await relayToDiscordWebhook(webhookUrl, {
              username: senderLabel,
              content: baseMsg
            }).catch((e) => console.warn('Discord relay skipped:', e));
          }
        })();
      } else {
        showToast(`${sentLabel}を送信しました`);
      }
    } catch (err) {
      await showAlert('送信エラー', formatSocialError(err));
    } finally {
      sendingDecksInProgress = false;
      updateDeckPickerUI();
    }
  }

  /* ==================== Group Collaborative Decks ==================== */
  function openCollabList() {
    if (!activeChatId) return;
    if (unsubCollabCards) { unsubCollabCards(); unsubCollabCards = null; }
    collabMode = true;
    activeCollabDeckId = null;
    editingCollabCardId = null;
    collabCards = [];
    if (!unsubCollabDecks) {
      unsubCollabDecks = subscribeCollabDecks(activeChatId, (list) => {
        collabDecks = list;
        if (activeCollabDeckId && !collabDecks.some((d) => d.id === activeCollabDeckId)) {
          activeCollabDeckId = null;
          if (unsubCollabCards) { unsubCollabCards(); unsubCollabCards = null; }
        }
        renderModalView();
      }, handleSubError);
    }
    renderModalView();
  }

  function openCollabDetail(deckId) {
    if (!activeChatId || !deckId) return;
    if (unsubCollabCards) { unsubCollabCards(); unsubCollabCards = null; }
    activeCollabDeckId = deckId;
    editingCollabCardId = null;
    collabCards = [];
    $('collab-add-form')?.classList.add('hidden');
    $('collab-local-picker')?.classList.add('hidden');
    renderModalView();

    unsubCollabCards = subscribeCollabCards(activeChatId, deckId, (list) => {
      collabCards = list;
      renderCollabDetail();
    }, handleSubError);
  }

  function renderCollabList() {
    const listEl = $('social-collab-deck-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    if (collabDecks.length === 0) {
      listEl.innerHTML = '<div class="social-empty">まだ共同単語帳がありません。「＋ 新規作成」でグループ共有の単語帳を作れます。</div>';
      return;
    }

    collabDecks.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'social-person-row collab-deck-row';
      row.innerHTML = `
        <div class="social-person-info" style="flex: 1; cursor: pointer;">
          <div class="social-person-name">${escapeHtml(d.title || '共同単語帳')}</div>
          <div class="social-person-sub">${Math.max(0, Number(d.cardCount || 0))}問・作成: ${escapeHtml(d.createdByName || 'メンバー')}</div>
        </div>
        <div class="social-person-actions">
          <button type="button" class="mini-link-btn btn-open-collab">開く</button>
          <button type="button" class="mini-link-btn danger-link btn-del-collab">削除</button>
        </div>
      `;
      row.querySelector('.social-person-info')?.addEventListener('click', () => openCollabDetail(d.id));
      row.querySelector('.btn-open-collab')?.addEventListener('click', () => openCollabDetail(d.id));
      row.querySelector('.btn-del-collab')?.addEventListener('click', async () => {
        const ok = await showConfirm('共同単語帳を削除', `「${d.title}」を削除しますか？`, { confirmLabel: '削除', danger: true });
        if (!ok) return;
        try {
          await deleteCollabDeck(activeChatId, d.id);
          showToast('共同単語帳を削除しました');
        } catch (err) {
          await showAlert('エラー', formatSocialError(err));
        }
      });
      listEl.appendChild(row);
    });
  }

  function openCollabCardForm(card = null) {
    const form = $('collab-add-form');
    if (!form) return;
    editingCollabCardId = card ? card.id : null;
    if ($('collab-card-cat')) $('collab-card-cat').value = card ? (card.category || '') : '';
    if ($('collab-card-front')) $('collab-card-front').value = card ? (card.front || '') : '';
    if ($('collab-card-back')) $('collab-card-back').value = card ? (card.back || '') : '';
    if ($('collab-card-hint')) $('collab-card-hint').value = card ? (card.hint || '') : '';
    const saveBtn = $('btn-collab-card-save');
    if (saveBtn) saveBtn.textContent = card ? '更新する' : '追加する';
    $('collab-local-picker')?.classList.add('hidden');
    form.classList.remove('hidden');
  }

  function renderCollabDetail() {
    const deck = collabDecks.find((d) => d.id === activeCollabDeckId);
    const titleEl = $('collab-detail-title');
    const countEl = $('collab-detail-count');
    const listEl = $('collab-cards-list');
    if (titleEl) titleEl.textContent = deck?.title || '共同単語帳';
    if (countEl) countEl.textContent = `${collabCards.length}問`;
    if (!listEl) return;

    listEl.innerHTML = '';
    if (collabCards.length === 0) {
      listEl.innerHTML = '<div class="social-empty">カードがまだありません。「＋ 1問追加」または「マイ単語帳から追加」で問題を集めましょう。</div>';
      return;
    }

    collabCards.forEach((card) => {
      const item = document.createElement('div');
      item.className = 'collab-card-item';
      item.innerHTML = `
        <div class="collab-card-body">
          <div class="collab-card-meta">
            <span>[${escapeHtml(card.category || '一般')}]</span>
            <span>by ${escapeHtml(card.authorName || 'メンバー')}</span>
          </div>
          <div class="collab-card-q">${escapeHtml(card.front || '')}</div>
          <div class="collab-card-a">${escapeHtml(card.back || '')}</div>
        </div>
        <div class="collab-card-btns">
          <button type="button" class="mini-link-btn btn-cc-edit">編集</button>
          <button type="button" class="mini-link-btn danger-link btn-cc-del">削除</button>
        </div>
      `;
      item.querySelector('.btn-cc-edit')?.addEventListener('click', () => openCollabCardForm(card));
      item.querySelector('.btn-cc-del')?.addEventListener('click', async () => {
        const ok = await showConfirm('カードを削除', card.front, { confirmLabel: '削除', danger: true });
        if (!ok) return;
        try {
          await deleteCollabCard(activeChatId, activeCollabDeckId, card.id);
        } catch (err) {
          await showAlert('エラー', formatSocialError(err));
        }
      });
      listEl.appendChild(item);
    });
  }

  function toggleCollabLocalPicker() {
    const picker = $('collab-local-picker');
    const list = $('collab-local-picker-list');
    if (!picker || !list) return;
    $('collab-add-form')?.classList.add('hidden');
    if (!picker.classList.contains('hidden')) {
      picker.classList.add('hidden');
      return;
    }
    list.innerHTML = '';
    const decks = ctx.appData.decks || [];
    if (decks.length === 0) {
      list.innerHTML = '<div class="social-empty">追加元のマイ単語帳がありません</div>';
    } else {
      decks.forEach((d) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'social-deck-pick-btn';
        btn.innerHTML = `<span>${escapeHtml(d.title)}</span><span class="muted-small">${d.cards.length}問</span>`;
        btn.addEventListener('click', async () => {
          if (!activeChatId || !activeCollabDeckId || !myProfile) return;
          picker.classList.add('hidden');
          try {
            const added = await addCollabCardsBatch(activeChatId, activeCollabDeckId, myProfile, d.cards, collabCards);
            ctx.haptic(12);
            showToast(added > 0 ? `${added}問を共同単語帳に追加しました` : '追加できる新しい問題がありませんでした（重複スキップ）');
          } catch (err) {
            await showAlert('エラー', formatSocialError(err));
          }
        });
        list.appendChild(btn);
      });
    }
    picker.classList.remove('hidden');
  }

  function syncCollabDeckToLocal() {
    const deckMeta = collabDecks.find((d) => d.id === activeCollabDeckId);
    if (!deckMeta || collabCards.length === 0) {
      showToast('取り込めるカードがありません');
      return;
    }
    const sourceKey = `${activeChatId}_${activeCollabDeckId}`;
    const existing = (ctx.appData.decks || []).find((d) => d.collabSourceKey === sourceKey);

    if (existing) {
      const existingMap = new Map(existing.cards.map((c) => [c.collabCardId || `${c.front}|||${c.back}`, c]));
      let added = 0;
      let updated = 0;
      collabCards.forEach((cc) => {
        const matched = existingMap.get(cc.id) || existingMap.get(`${cc.front}|||${cc.back}`);
        if (matched) {
          matched.category = cc.category || '一般';
          matched.front = cc.front || '';
          matched.back = cc.back || '';
          matched.hint = cc.hint || '';
          matched.collabCardId = cc.id;
          updated += 1;
        } else {
          const nc = normalizeCard({ category: cc.category, front: cc.front, back: cc.back, hint: cc.hint });
          nc.collabCardId = cc.id;
          existing.cards.push(nc);
          added += 1;
        }
      });
      existing.title = deckMeta.title || existing.title;
      ctx.save();
      ctx.refreshHomeView();
      ctx.haptic(14);
      showToast(`「${existing.title}」を更新しました（+${added}問 / 同期${updated}問）`);
      return;
    }

    const newDeck = {
      id: uid('deck'),
      folderId: '',
      collabSourceKey: sourceKey,
      title: deckMeta.title || '共同単語帳',
      cards: collabCards.map((cc) => {
        const nc = normalizeCard({ category: cc.category, front: cc.front, back: cc.back, hint: cc.hint });
        nc.collabCardId = cc.id;
        return nc;
      })
    };
    ctx.appData.decks.push(newDeck);
    ctx.save();
    ctx.refreshHomeView();
    ctx.haptic(14);
    showToast(`「${newDeck.title}」（${newDeck.cards.length}問）をマイ単語帳に取り込みました`);
  }

  function open() {
    renderModalView();
    $('social-modal')?.classList.remove('hidden');
    maybeMarkActiveChatRead();
  }

  function close() {
    $('social-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    $('btn-open-social')?.addEventListener('click', () => {
      ctx.haptic(8);
      open();
    });
    $('btn-social-close')?.addEventListener('click', close);
    $('social-modal')?.addEventListener('click', (e) => {
      if (e.target === $('social-modal')) close();
    });

    $('btn-social-google-login')?.addEventListener('click', async () => {
      try {
        await signInWithGoogle();
      } catch (err) {
        await showAlert('ログインエラー', err.message || 'Googleログインに失敗しました');
      }
    });

    $('btn-social-copy-rules')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(RECOMMENDED_FIRESTORE_RULES);
        showToast('Firestoreルールをコピーしました');
      } catch (_) {
        await showPrompt('Firestoreルールをコピーしてください', RECOMMENDED_FIRESTORE_RULES, { confirmLabel: '閉じる' });
      }
    });

    $('btn-social-retry-rules')?.addEventListener('click', () => {
      if (activeUser) initForUser(activeUser);
    });

    $('btn-social-copy-code')?.addEventListener('click', async () => {
      if (!myProfile?.friendCode) return;
      try {
        await navigator.clipboard.writeText(myProfile.friendCode);
        showToast(`フレンドID（${myProfile.friendCode}）をコピーしました`);
      } catch (_) {
        showToast(myProfile.friendCode);
      }
    });

    $('btn-social-edit-name')?.addEventListener('click', async () => {
      if (!myProfile) return;
      const next = await showPrompt('表示名を変更', myProfile.displayName, { confirmLabel: '保存' });
      if (!next || !next.trim()) return;
      try {
        const updated = await updateMyDisplayName(myProfile.uid, next, friends, chats);
        myProfile.displayName = updated;
        renderModalView();
        showToast('表示名を変更しました');
      } catch (err) {
        await showAlert('エラー', formatSocialError(err));
      }
    });

    $('btn-social-tab-chats')?.addEventListener('click', () => {
      activeTab = 'chats';
      renderModalView();
    });
    $('btn-social-tab-friends')?.addEventListener('click', () => {
      activeTab = 'friends';
      renderModalView();
    });

    $('btn-social-send-req')?.addEventListener('click', async () => {
      if (!myProfile) return;
      const inp = $('social-add-code-input');
      const val = (inp?.value || '').trim();
      if (!val) {
        showToast('フレンドIDを入力してください');
        return;
      }
      try {
        const res = await sendFriendRequestByCode(myProfile, val, friends, incomingReqs);
        if (inp) inp.value = '';
        ctx.haptic(12);
        showToast(`${res.targetName} さんへフレンド申請を送りました`);
      } catch (err) {
        await showAlert('申請エラー', formatSocialError(err));
      }
    });

    $('btn-social-new-group')?.addEventListener('click', () => openGroupPanel('create'));
    $('btn-room-add-member')?.addEventListener('click', () => openGroupPanel('add'));

    $('btn-social-group-back')?.addEventListener('click', () => {
      $('social-group-panel')?.classList.add('hidden');
      renderModalView();
    });

    $('btn-social-group-submit')?.addEventListener('click', async () => {
      if (!myProfile) return;
      const checkedUids = Array.from(document.querySelectorAll('.social-group-chk:checked')).map((el) => el.value);
      const picked = friends.filter((f) => checkedUids.includes(f.uid));
      if (picked.length === 0) {
        showToast('フレンドを1人以上選択してください');
        return;
      }

      try {
        if (groupMode === 'add') {
          const chat = chats.find((c) => c.id === activeChatId);
          if (!chat) return;
          await addMembersToGroup(chat, picked);
          $('social-group-panel')?.classList.add('hidden');
          renderModalView();
          showToast('メンバーを追加しました');
        } else {
          const name = ($('social-group-name-input')?.value || '').trim();
          const chatObj = await createGroupChat(myProfile, name, picked);
          pendingChats.set(chatObj.id, chatObj);
          chats = [chatObj, ...chats.filter((c) => c.id !== chatObj.id)];
          $('social-group-panel')?.classList.add('hidden');
          openChatRoom(chatObj.id);
          showToast('グループを作成しました');
        }
      } catch (err) {
        await showAlert('エラー', formatSocialError(err));
      }
    });

    $('btn-room-back')?.addEventListener('click', closeChatRoom);

    $('btn-room-leave-group')?.addEventListener('click', async () => {
      const chat = chats.find((c) => c.id === activeChatId);
      if (!chat || !myProfile) return;
      const ok = await showConfirm('グループ退出', `「${chat.name}」から退出しますか？`, {
        confirmLabel: '退出',
        danger: true
      });
      if (!ok) return;
      try {
        pendingChats.delete(chat.id);
        await leaveGroupChat(chat, myProfile.uid, myProfile.displayName);
        closeChatRoom();
        showToast('グループから退出しました');
      } catch (err) {
        await showAlert('エラー', formatSocialError(err));
      }
    });

    // Discord VC & Webhook panel events
    $('btn-room-vc')?.addEventListener('click', () => {
      const chat = chats.find((c) => c.id === activeChatId);
      const url = chat?.discordVcUrl || '';
      if (!url || !isValidDiscordVcUrl(url)) {
        showToast('VCリンクが未設定です');
        return;
      }
      ctx.haptic(10);
      window.open(url, '_blank', 'noopener,noreferrer');
    });

    $('btn-room-discord')?.addEventListener('click', () => {
      const panel = $('social-discord-panel');
      if (!panel) return;
      const willOpen = panel.classList.contains('hidden');
      if (willOpen) {
        const chat = chats.find((c) => c.id === activeChatId);
        if ($('input-discord-webhook')) $('input-discord-webhook').value = chat?.discordWebhookUrl || '';
        if ($('input-discord-vc')) $('input-discord-vc').value = chat?.discordVcUrl || '';
        $('social-deck-picker')?.classList.add('hidden');
      }
      panel.classList.toggle('hidden', !willOpen);
      ctx.haptic(8);
    });

    $('btn-discord-close')?.addEventListener('click', () => {
      $('social-discord-panel')?.classList.add('hidden');
    });

    $('btn-discord-save')?.addEventListener('click', async () => {
      if (!activeChatId) return;
      const webhookUrl = ($('input-discord-webhook')?.value || '').trim();
      const vcUrl = ($('input-discord-vc')?.value || '').trim();
      try {
        await updateChatDiscordConfig(activeChatId, { webhookUrl, vcUrl });
        $('social-discord-panel')?.classList.add('hidden');
        ctx.haptic(10);
        showToast(webhookUrl || vcUrl ? 'Discord連携を保存しました' : 'Discord連携を解除しました');
      } catch (err) {
        await showAlert('設定エラー', formatSocialError(err));
      }
    });

    $('btn-discord-test')?.addEventListener('click', async () => {
      const webhookUrl = ($('input-discord-webhook')?.value || '').trim();
      if (!webhookUrl) {
        showToast('先に Webhook URL を入力してください');
        return;
      }
      try {
        const chat = chats.find((c) => c.id === activeChatId);
        await relayToDiscordWebhook(webhookUrl, {
          username: `${myProfile?.displayName || 'StudyLoop'} (StudyLoop)`,
          content: `✅ StudyLoop「${getChatTitle(chat)}」とのDiscord連携テスト成功`
        });
        ctx.haptic(12);
        showToast('Discordへテスト送信しました');
      } catch (err) {
        await showAlert('テスト送信失敗', err.message || 'Webhook URLを確認してください');
      }
    });

    $('btn-chat-share-deck')?.addEventListener('click', openDeckPicker);
    $('btn-close-deck-picker')?.addEventListener('click', () => {
      $('social-deck-picker')?.classList.add('hidden');
    });
    $('btn-deck-picker-select-all')?.addEventListener('click', () => {
      const allDecks = ctx.appData.decks || [];
      const allSelected = allDecks.length > 0 && allDecks.every((d) => deckPickerSelectedIds.has(d.id));
      if (allSelected) deckPickerSelectedIds.clear();
      else allDecks.forEach((d) => deckPickerSelectedIds.add(d.id));
      ctx.haptic(8);
      renderDeckPickerList();
    });
    $('btn-chat-send-selected-decks')?.addEventListener('click', sendSelectedDecksToChat);

    $('btn-social-notif')?.addEventListener('click', async () => {
      ctx.haptic(8);
      if (notifEnabled) {
        notifEnabled = false;
        saveChatNotifEnabled(false);
        renderNotifButton();
        showToast('チャット通知をOFFにしました');
        return;
      }
      notifEnabled = true;
      saveChatNotifEnabled(true);
      renderNotifButton();
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try {
          const perm = await Notification.requestPermission();
          if (perm === 'granted') {
            showToast('チャット通知をONにしました（バックグラウンド通知有効）');
            return;
          }
        } catch (_) {}
      }
      if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
        showToast('アプリ内通知をONにしました（ブラウザ通知は端末設定でブロック中）');
      } else {
        showToast('チャット通知をONにしました');
      }
    });

    $('social-messages-list')?.addEventListener('click', () => {
      if (selectedMessageId) {
        selectedMessageId = null;
        renderMessages(false);
      }
    });

    $('btn-chat-cancel-edit')?.addEventListener('click', cancelMessageEdit);

    const handleSend = async () => {
      if (!activeChatId || !myProfile) return;
      const inp = $('social-chat-input');
      const text = (inp?.value || '').trim();
      if (!text) return;

      if (editingMessageId) {
        const targetId = editingMessageId;
        const isLatest = messages.length > 0 && messages[messages.length - 1].id === targetId;
        try {
          await editChatMessage(activeChatId, targetId, text, isLatest);
          cancelMessageEdit();
          ctx.haptic(10);
          showToast('メッセージを編集しました');
        } catch (err) {
          await showAlert('編集エラー', formatSocialError(err));
        }
        return;
      }

      inp.value = '';
      try {
        await sendTextMessage(activeChatId, myProfile, text);
        const activeChat = chats.find((c) => c.id === activeChatId);
        if (activeChat?.discordWebhookUrl) {
          relayToDiscordWebhook(activeChat.discordWebhookUrl, {
            username: `${myProfile.displayName} (StudyLoop)`,
            content: text
          }).catch((e) => console.warn('Discord relay skipped:', e));
        }
      } catch (err) {
        inp.value = text;
        await showAlert('送信エラー', formatSocialError(err));
      }
    };

    $('btn-chat-send')?.addEventListener('click', handleSend);
    $('social-chat-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && editingMessageId) {
        e.preventDefault();
        cancelMessageEdit();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        handleSend();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        maybeMarkActiveChatRead();
      }
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data;
        if (data && data.type === 'OPEN_CHAT') {
          open();
          if (data.chatId && chats.some((c) => c.id === data.chatId)) {
            openChatRoom(data.chatId);
          }
        }
      });
    }

    // Group Collaborative Decks events
    $('btn-room-collab')?.addEventListener('click', () => { ctx.haptic(8); openCollabList(); });
    $('btn-collab-back-room')?.addEventListener('click', () => {
      closeCollabMode();
      renderModalView();
    });
    $('btn-collab-new-deck')?.addEventListener('click', async () => {
      if (!activeChatId || !myProfile) return;
      const title = await showPrompt('共同単語帳の名前', '', { placeholder: '例：期末テスト英語', confirmLabel: '作成' });
      if (!title || !title.trim()) return;
      try {
        const created = await createCollabDeck(activeChatId, myProfile, title);
        ctx.haptic(10);
        openCollabDetail(created.id);
      } catch (err) {
        await showAlert('エラー', formatSocialError(err));
      }
    });
    $('btn-collab-detail-back')?.addEventListener('click', () => openCollabList());
    $('btn-collab-toggle-add')?.addEventListener('click', () => {
      const form = $('collab-add-form');
      if (form && !form.classList.contains('hidden') && !editingCollabCardId) {
        form.classList.add('hidden');
      } else {
        openCollabCardForm(null);
      }
    });
    $('btn-collab-card-cancel')?.addEventListener('click', () => {
      editingCollabCardId = null;
      $('collab-add-form')?.classList.add('hidden');
    });
    $('btn-collab-card-save')?.addEventListener('click', async () => {
      if (!activeChatId || !activeCollabDeckId || !myProfile) return;
      const data = {
        category: $('collab-card-cat')?.value || '一般',
        front: $('collab-card-front')?.value || '',
        back: $('collab-card-back')?.value || '',
        hint: $('collab-card-hint')?.value || ''
      };
      try {
        if (editingCollabCardId) {
          await updateCollabCard(activeChatId, activeCollabDeckId, editingCollabCardId, myProfile, data);
          showToast('カードを更新しました');
        } else {
          await addCollabCard(activeChatId, activeCollabDeckId, myProfile, data);
          showToast('カードを追加しました');
        }
        editingCollabCardId = null;
        $('collab-add-form')?.classList.add('hidden');
        ctx.haptic(10);
      } catch (err) {
        await showAlert('エラー', formatSocialError(err));
      }
    });
    $('btn-collab-from-local')?.addEventListener('click', toggleCollabLocalPicker);
    $('btn-collab-close-picker')?.addEventListener('click', () => $('collab-local-picker')?.classList.add('hidden'));
    $('btn-collab-sync-local')?.addEventListener('click', syncCollabDeckToLocal);

    watchAuthState((user) => {
      initForUser(user);
    });
  }

  return {
    open,
    close,
    bindEvents
  };
}
