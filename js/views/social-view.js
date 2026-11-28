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

  let groupMode = 'create'; // 'create' | 'add'

  function clearSubscriptions() {
    if (unsubIncoming) { unsubIncoming(); unsubIncoming = null; }
    if (unsubOutgoing) { unsubOutgoing(); unsubOutgoing = null; }
    if (unsubFriends) { unsubFriends(); unsubFriends = null; }
    if (unsubChats) { unsubChats(); unsubChats = null; }
    if (unsubMessages) { unsubMessages(); unsubMessages = null; }
    incomingReqs = [];
    outgoingReqs = [];
    friends = [];
    chats = [];
    messages = [];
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
    $('social-home-panels')?.classList.toggle('hidden', inRoom);
    $('social-room-panel')?.classList.toggle('hidden', !inRoom);
    $('social-group-panel')?.classList.add('hidden');

    if (!inRoom) {
      $('btn-social-tab-chats')?.classList.toggle('active', activeTab === 'chats');
      $('btn-social-tab-friends')?.classList.toggle('active', activeTab === 'friends');
      $('social-panel-chats')?.classList.toggle('hidden', activeTab !== 'chats');
      $('social-panel-friends')?.classList.toggle('hidden', activeTab !== 'friends');
      renderChatsList();
      renderFriendsPanel();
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

  function closeChatRoom() {
    if (unsubMessages) { unsubMessages(); unsubMessages = null; }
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
