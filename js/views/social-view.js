import { escapeHtml } from '../math-renderer.js';
import { uid, normalizeCard } from '../store.js';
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
  sendDeckMessage,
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
    pendingChats.clear();
    activeChatId = null;
  }

  function updateHeaderBadge() {
    const dot = $('social-badge-dot');
    if (!dot) return;
    const hasNotif = Boolean(activeUser && incomingReqs.length > 0);
    dot.classList.toggle('hidden', !hasNotif);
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
      chats = merged;

      renderChatsList();
      if (activeChatId && !chats.some((c) => c.id === activeChatId) && !pendingChats.has(activeChatId)) {
        closeChatRoom();
      } else if (activeChatId) {
        renderChatRoomHeader();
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
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'social-chat-row';
      item.innerHTML = `
        <div class="social-avatar ${isGroup ? 'group' : ''}">${isGroup ? 'G' : escapeHtml(title.slice(0, 1).toUpperCase())}</div>
        <div class="social-chat-info">
          <div class="social-chat-top">
            <span class="social-chat-name">${escapeHtml(title)}${isGroup ? ` <small>(${memberCount})</small>` : ''}</span>
            <span class="social-chat-time">${escapeHtml(formatChatTime(chat.lastMessageAt || chat.createdAt))}</span>
          </div>
          <div class="social-chat-last">${escapeHtml(chat.lastMessage || 'メッセージはまだありません')}</div>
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
    activeChatId = chatId;
    messages = [];
    $('social-deck-picker')?.classList.add('hidden');
    renderModalView();

    unsubMessages = subscribeChatMessages(chatId, (list) => {
      messages = list;
      renderMessages();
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
    activeChatId = null;
    messages = [];
    $('social-deck-picker')?.classList.add('hidden');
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
    $('btn-room-collab')?.classList.toggle('hidden', !isGroup);
    $('btn-room-add-member')?.classList.toggle('hidden', !isGroup);
    $('btn-room-leave-group')?.classList.toggle('hidden', !isGroup);
  }

  function importDeckFromMessage(msg) {
    try {
      const parsed = JSON.parse(msg.deckPayloadJson || '{}');
      const cards = Array.isArray(parsed.cards) ? parsed.cards.map(normalizeCard) : [];
      if (cards.length === 0) {
        showToast('取り込めるカードがありません');
        return;
      }
      const newDeck = {
        id: uid('deck'),
        folderId: '',
        title: String(parsed.title || msg.deckTitle || '共有単語帳').trim(),
        cards
      };
      ctx.appData.decks.push(newDeck);
      ctx.save();
      ctx.refreshHomeView();
      ctx.haptic(14);
      showToast(`「${newDeck.title}」（${cards.length}問）を取り込みました`);
    } catch (_) {
      showToast('単語帳データの読み込みに失敗しました');
    }
  }

  function renderMessages() {
    const list = $('social-messages-list');
    if (!list) return;
    list.innerHTML = '';

    if (messages.length === 0) {
      list.innerHTML = '<div class="social-empty">最初のメッセージを送ってみましょう</div>';
      return;
    }

    const chat = chats.find((c) => c.id === activeChatId);
    const isGroup = chat?.type === 'group';

    messages.forEach((msg) => {
      const isMine = msg.senderUid === myProfile?.uid;
      const wrap = document.createElement('div');
      wrap.className = 'chat-msg-wrap ' + (isMine ? 'mine' : 'theirs');

      let bodyHtml = '';
      if (msg.type === 'deck' && msg.deckPayloadJson) {
        bodyHtml = `
          <div class="chat-deck-card">
            <div class="chat-deck-title">📘 ${escapeHtml(msg.deckTitle || '単語帳')}</div>
            <div class="chat-deck-meta">${Number(msg.deckCardCount || 0)}問</div>
            <button type="button" class="chat-deck-import-btn">マイ単語帳に取り込む</button>
          </div>
        `;
      } else {
        bodyHtml = `<div class="chat-bubble">${escapeHtml(msg.text || '')}</div>`;
      }

      wrap.innerHTML = `
        ${!isMine && isGroup ? `<div class="chat-sender-name">${escapeHtml(msg.senderName || 'ユーザー')}</div>` : ''}
        ${bodyHtml}
        <div class="chat-msg-time">${escapeHtml(formatChatTime(msg.createdAt))}</div>
      `;

      wrap.querySelector('.chat-deck-import-btn')?.addEventListener('click', () => {
        importDeckFromMessage(msg);
      });

      list.appendChild(wrap);
    });

    list.scrollTop = list.scrollHeight;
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

  function openDeckPicker() {
    const picker = $('social-deck-picker');
    const list = $('social-deck-picker-list');
    if (!picker || !list) return;
    list.innerHTML = '';

    (ctx.appData.decks || []).forEach((deck) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'social-deck-pick-btn';
      btn.innerHTML = `
        <span>${escapeHtml(deck.title)}</span>
        <span class="muted-small">${deck.cards.length}問</span>
      `;
      btn.addEventListener('click', async () => {
        if (!activeChatId || !myProfile) return;
        picker.classList.add('hidden');
        try {
          await sendDeckMessage(activeChatId, myProfile, deck);
          ctx.haptic(10);
          showToast(`「${deck.title}」を送信しました`);
        } catch (err) {
          await showAlert('送信エラー', formatSocialError(err));
        }
      });
      list.appendChild(btn);
    });
    picker.classList.toggle('hidden');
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

    $('btn-chat-share-deck')?.addEventListener('click', openDeckPicker);
    $('btn-close-deck-picker')?.addEventListener('click', () => {
      $('social-deck-picker')?.classList.add('hidden');
    });

    const handleSend = async () => {
      if (!activeChatId || !myProfile) return;
      const inp = $('social-chat-input');
      const text = (inp?.value || '').trim();
      if (!text) return;
      inp.value = '';
      try {
        await sendTextMessage(activeChatId, myProfile, text);
      } catch (err) {
        inp.value = text;
        await showAlert('送信エラー', formatSocialError(err));
      }
    };

    $('btn-chat-send')?.addEventListener('click', handleSend);
    $('social-chat-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        handleSend();
      }
    });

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
