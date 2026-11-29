import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  query,
  where,
  orderBy,
  limitToLast,
  onSnapshot,
  writeBatch,
  increment
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db, formatFirebaseError } from './firebase-sync.js';
import { packDeckImagesForShare } from './media-utils.js';

const MAX_CHAT_DECK_BYTES = 750 * 1024;

export const RECOMMENDED_FIRESTORE_RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }

    match /profiles/{uid} {
      allow read: if request.auth != null;
      allow write: if request.auth != null && request.auth.uid == uid;
    }

    match /friendCodes/{code} {
      allow read: if request.auth != null;
      allow create: if request.auth != null && request.resource.data.uid == request.auth.uid;
      allow update, delete: if request.auth != null && resource.data.uid == request.auth.uid;
    }

    match /friendRequests/{reqId} {
      allow get: if request.auth != null && (
        resource == null ||
        resource.data.fromUid == request.auth.uid ||
        resource.data.toUid == request.auth.uid
      );
      allow list: if request.auth != null && (
        resource.data.fromUid == request.auth.uid ||
        resource.data.toUid == request.auth.uid
      );
      allow create: if request.auth != null && request.resource.data.fromUid == request.auth.uid;
      allow update, delete: if request.auth != null && (
        resource.data.fromUid == request.auth.uid ||
        resource.data.toUid == request.auth.uid
      );
    }

    match /friendships/{pairId} {
      allow get: if request.auth != null && (
        (resource == null && pairId.matches('.*' + request.auth.uid + '.*')) ||
        (resource != null && request.auth.uid in resource.data.members)
      );
      allow list: if request.auth != null && request.auth.uid in resource.data.members;
      allow create: if request.auth != null && request.auth.uid in request.resource.data.members;
      allow update, delete: if request.auth != null && request.auth.uid in resource.data.members;
    }

    match /chats/{chatId} {
      allow get: if request.auth != null && (
        (resource == null && chatId.matches('^dm_.*' + request.auth.uid + '.*$')) ||
        (resource != null && request.auth.uid in resource.data.members)
      );
      allow list: if request.auth != null && request.auth.uid in resource.data.members;
      allow create: if request.auth != null && request.auth.uid in request.resource.data.members;
      allow update, delete: if request.auth != null && request.auth.uid in resource.data.members;

      match /messages/{msgId} {
        allow read, create: if request.auth != null &&
          request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.members;
        allow update, delete: if request.auth != null &&
          resource.data.senderUid == request.auth.uid &&
          request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.members;
      }

      match /collabDecks/{deckId} {
        allow read, write: if request.auth != null &&
          request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.members;

        match /cards/{cardId} {
          allow read, write: if request.auth != null &&
            request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.members;
        }
      }
    }

    match /sharedBgm/{bgmId} {
      allow read: if request.auth != null;
      allow create: if request.auth != null && request.resource.data.addedByUid == request.auth.uid;
      allow update, delete: if request.auth != null && resource.data.addedByUid == request.auth.uid;
    }
  }
}`;

export function isPermissionError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || err || '');
  return code === 'permission-denied' || msg.includes('Missing or insufficient permissions');
}

function makePairId(uidA, uidB) {
  return [uidA, uidB].sort().join('_');
}

function generateFriendCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'SL-';
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function normalizeFriendCodeInput(raw) {
  const cleaned = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('SL-')) return cleaned;
  if (cleaned.startsWith('SL') && cleaned.length === 6) return `SL-${cleaned.slice(2)}`;
  if (cleaned.length === 4) return `SL-${cleaned}`;
  return cleaned;
}

export async function ensureUserProfile(user) {
  if (!user) return null;
  const profRef = doc(db, 'profiles', user.uid);
  const snap = await getDoc(profRef);
  if (snap.exists()) {
    const data = snap.data();
    return {
      uid: user.uid,
      friendCode: data.friendCode || '',
      displayName: data.displayName || user.displayName || 'ユーザー',
      updatedAt: Number(data.updatedAt || Date.now())
    };
  }

  let chosenCode = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateFriendCode();
    const codeRef = doc(db, 'friendCodes', candidate);
    const codeSnap = await getDoc(codeRef);
    if (!codeSnap.exists()) {
      await setDoc(codeRef, { uid: user.uid, createdAt: Date.now() });
      chosenCode = candidate;
      break;
    }
  }
  if (!chosenCode) {
    chosenCode = `SL-${user.uid.slice(0, 4).toUpperCase()}`;
    await setDoc(doc(db, 'friendCodes', chosenCode), { uid: user.uid, createdAt: Date.now() });
  }

  const profile = {
    uid: user.uid,
    friendCode: chosenCode,
    displayName: user.displayName || (user.email ? user.email.split('@')[0] : 'ユーザー'),
    updatedAt: Date.now()
  };
  await setDoc(profRef, profile);
  return profile;
}

export async function updateMyDisplayName(uid, newName, existingFriends = [], existingChats = []) {
  const trimmed = String(newName || '').trim().slice(0, 24);
  if (!trimmed) throw new Error('表示名を入力してください。');
  await updateDoc(doc(db, 'profiles', uid), {
    displayName: trimmed,
    updatedAt: Date.now()
  });

  // Propagate updated name to existing friendships and chats
  const jobs = [];
  (existingFriends || []).forEach((f) => {
    if (f && f.pairId) {
      jobs.push(
        updateDoc(doc(db, 'friendships', f.pairId), {
          [`memberInfo.${uid}.name`]: trimmed
        })
      );
    }
  });
  (existingChats || []).forEach((c) => {
    if (c && c.id) {
      jobs.push(
        updateDoc(doc(db, 'chats', c.id), {
          [`memberNames.${uid}`]: trimmed
        })
      );
    }
  });
  if (jobs.length > 0) {
    await Promise.allSettled(jobs);
  }
  return trimmed;
}

export async function sendFriendRequestByCode(myProfile, rawCode, existingFriends = [], existingIncoming = []) {
  const code = normalizeFriendCodeInput(rawCode);
  if (!code || code.length < 6) {
    throw new Error('フレンドIDを正しく入力してください（例: SL-4829）');
  }
  if (code === myProfile.friendCode) {
    throw new Error('自分自身のフレンドIDは追加できません。');
  }

  const codeSnap = await getDoc(doc(db, 'friendCodes', code));
  if (!codeSnap.exists()) {
    throw new Error(`フレンドID「${code}」が見つかりませんでした。`);
  }

  const targetUid = codeSnap.data().uid;
  if (!targetUid || targetUid === myProfile.uid) {
    throw new Error('対象のユーザーが見つかりませんでした。');
  }

  if ((existingFriends || []).some((f) => f.uid === targetUid)) {
    throw new Error('すでにフレンド登録されています。');
  }

  if ((existingIncoming || []).some((r) => r.fromUid === targetUid)) {
    throw new Error('相手からすでにフレンド申請が届いています。「届いたフレンド申請」から承認してください。');
  }

  // Server-side duplicate check (safe with updated get rule)
  const pairId = makePairId(myProfile.uid, targetUid);
  const friendSnap = await getDoc(doc(db, 'friendships', pairId));
  if (friendSnap.exists()) {
    throw new Error('すでにフレンド登録されています。');
  }

  const targetProfSnap = await getDoc(doc(db, 'profiles', targetUid));
  const targetData = targetProfSnap.exists() ? targetProfSnap.data() : {};
  const targetName = targetData.displayName || 'ユーザー';

  const reqId = `${myProfile.uid}_${targetUid}`;
  await setDoc(doc(db, 'friendRequests', reqId), {
    fromUid: myProfile.uid,
    fromName: myProfile.displayName,
    fromCode: myProfile.friendCode,
    toUid: targetUid,
    toName: targetName,
    toCode: code,
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now()
  });

  return { targetName, targetCode: code };
}

export function subscribeIncomingRequests(uid, onUpdate, onError) {
  const q = query(
    collection(db, 'friendRequests'),
    where('toUid', '==', uid)
  );
  return onSnapshot(q, (snap) => {
    const list = [];
    snap.forEach((d) => {
      const data = d.data();
      if (data.status === 'pending') {
        list.push({ id: d.id, ...data });
      }
    });
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    onUpdate(list);
  }, (err) => {
    if (onError) onError(err);
  });
}

export function subscribeOutgoingRequests(uid, onUpdate, onError) {
  const q = query(
    collection(db, 'friendRequests'),
    where('fromUid', '==', uid)
  );
  return onSnapshot(q, (snap) => {
    const list = [];
    snap.forEach((d) => {
      const data = d.data();
      if (data.status === 'pending') {
        list.push({ id: d.id, ...data });
      }
    });
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    onUpdate(list);
  }, (err) => {
    if (onError) onError(err);
  });
}

export async function acceptFriendRequest(myProfile, req) {
  const pairId = makePairId(myProfile.uid, req.fromUid);
  await setDoc(doc(db, 'friendships', pairId), {
    members: [myProfile.uid, req.fromUid].sort(),
    memberInfo: {
      [myProfile.uid]: { name: myProfile.displayName, code: myProfile.friendCode },
      [req.fromUid]: { name: req.fromName || 'ユーザー', code: req.fromCode || '' }
    },
    createdAt: Date.now()
  });
  await deleteDoc(doc(db, 'friendRequests', req.id));
}

export async function deleteFriendRequest(reqId) {
  await deleteDoc(doc(db, 'friendRequests', reqId));
}

export function subscribeFriends(uid, onUpdate, onError) {
  const q = query(
    collection(db, 'friendships'),
    where('members', 'array-contains', uid)
  );
  return onSnapshot(q, (snap) => {
    const friends = [];
    snap.forEach((d) => {
      const data = d.data();
      const otherUid = (data.members || []).find((m) => m !== uid);
      if (!otherUid) return;
      const info = (data.memberInfo && data.memberInfo[otherUid]) || {};
      friends.push({
        pairId: d.id,
        uid: otherUid,
        name: info.name || 'ユーザー',
        code: info.code || '',
        createdAt: Number(data.createdAt || 0)
      });
    });
    friends.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    onUpdate(friends);
  }, (err) => {
    if (onError) onError(err);
  });
}

export async function removeFriend(pairId) {
  await deleteDoc(doc(db, 'friendships', pairId));
}

export async function openOrCreateDmChat(myProfile, friend, existingChats = []) {
  const chatId = `dm_${makePairId(myProfile.uid, friend.uid)}`;
  const cached = (existingChats || []).find((c) => c.id === chatId);
  if (cached) return cached;

  const chatRef = doc(db, 'chats', chatId);
  const snap = await getDoc(chatRef);
  if (snap.exists()) {
    return { id: chatId, ...snap.data() };
  }

  const now = Date.now();
  const payload = {
    type: 'dm',
    name: '',
    members: [myProfile.uid, friend.uid].sort(),
    memberNames: {
      [myProfile.uid]: myProfile.displayName,
      [friend.uid]: friend.name || 'ユーザー'
    },
    lastMessage: '',
    lastMessageAt: now,
    lastMessageSenderUid: myProfile.uid,
    lastMessageSenderName: myProfile.displayName,
    lastReadAt: { [myProfile.uid]: now },
    createdBy: myProfile.uid,
    createdAt: now
  };
  await setDoc(chatRef, payload);
  return { id: chatId, ...payload };
}

export async function createGroupChat(myProfile, groupName, selectedFriends) {
  const title = String(groupName || '').trim().slice(0, 32);
  if (!title) throw new Error('グループ名を入力してください。');
  if (!Array.isArray(selectedFriends) || selectedFriends.length === 0) {
    throw new Error('メンバーを1人以上選択してください。');
  }

  const members = [myProfile.uid];
  const memberNames = { [myProfile.uid]: myProfile.displayName };
  selectedFriends.forEach((f) => {
    if (!members.includes(f.uid)) {
      members.push(f.uid);
      memberNames[f.uid] = f.name || 'ユーザー';
    }
  });

  const now = Date.now();
  const chatId = `grp_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const payload = {
    type: 'group',
    name: title,
    members,
    memberNames,
    lastMessage: `${myProfile.displayName} がグループを作成しました`,
    lastMessageAt: now,
    lastMessageSenderUid: myProfile.uid,
    lastMessageSenderName: myProfile.displayName,
    lastReadAt: { [myProfile.uid]: now },
    createdBy: myProfile.uid,
    createdAt: now
  };
  await setDoc(doc(db, 'chats', chatId), payload);
  return { id: chatId, ...payload };
}

export async function addMembersToGroup(chat, friendsToAdd) {
  const nextMembers = [...(chat.members || [])];
  const nextNames = { ...(chat.memberNames || {}) };
  let added = 0;
  friendsToAdd.forEach((f) => {
    if (!nextMembers.includes(f.uid)) {
      nextMembers.push(f.uid);
      nextNames[f.uid] = f.name || 'ユーザー';
      added += 1;
    }
  });
  if (added === 0) return;
  await updateDoc(doc(db, 'chats', chat.id), {
    members: nextMembers,
    memberNames: nextNames,
    lastMessage: `${added}人がグループに追加されました`,
    lastMessageAt: Date.now()
  });
}

export async function leaveGroupChat(chat, myUid, myName) {
  const nextMembers = (chat.members || []).filter((m) => m !== myUid);
  if (nextMembers.length === 0) {
    await deleteDoc(doc(db, 'chats', chat.id));
    return;
  }
  const nextNames = { ...(chat.memberNames || {}) };
  delete nextNames[myUid];
  await updateDoc(doc(db, 'chats', chat.id), {
    members: nextMembers,
    memberNames: nextNames,
    lastMessage: `${myName} が退出しました`,
    lastMessageAt: Date.now()
  });
}

export function subscribeMyChats(uid, onUpdate, onError) {
  const q = query(
    collection(db, 'chats'),
    where('members', 'array-contains', uid)
  );
  return onSnapshot(q, (snap) => {
    const chats = [];
    snap.forEach((d) => {
      chats.push({ id: d.id, ...d.data() });
    });
    chats.sort((a, b) => (b.lastMessageAt || b.createdAt || 0) - (a.lastMessageAt || a.createdAt || 0));
    onUpdate(chats);
  }, (err) => {
    if (onError) onError(err);
  });
}

export function subscribeChatMessages(chatId, onUpdate, onError) {
  const q = query(
    collection(db, 'chats', chatId, 'messages'),
    orderBy('createdAt', 'asc'),
    limitToLast(80)
  );
  return onSnapshot(q, (snap) => {
    const msgs = [];
    snap.forEach((d) => {
      msgs.push({ id: d.id, ...d.data() });
    });
    onUpdate(msgs);
  }, (err) => {
    if (onError) onError(err);
  });
}

export async function sendTextMessage(chatId, myProfile, rawText) {
  const text = String(rawText || '').trim();
  if (!text) return;
  const now = Date.now();
  const clipped = text.slice(0, 1000);
  await addDoc(collection(db, 'chats', chatId, 'messages'), {
    senderUid: myProfile.uid,
    senderName: myProfile.displayName,
    type: 'text',
    text: clipped,
    createdAt: now
  });
  await updateDoc(doc(db, 'chats', chatId), {
    lastMessage: clipped.slice(0, 60),
    lastMessageAt: now,
    lastMessageSenderUid: myProfile.uid,
    lastMessageSenderName: myProfile.displayName,
    [`lastReadAt.${myProfile.uid}`]: now
  });
}

export async function sendDecksMessage(chatId, myProfile, decksInput, allFolders = [], options = {}) {
  const deckList = (Array.isArray(decksInput) ? decksInput : [decksInput]).filter(Boolean);
  if (deckList.length === 0) throw new Error('送信する単語帳を選択してください。');

  const usedFolderIds = new Set(deckList.map((d) => d.folderId).filter(Boolean));
  const cleanFolders = (allFolders || [])
    .filter((f) => f && usedFolderIds.has(f.id))
    .map((f) => ({ id: f.id, name: f.name }));

  const { cleanDecks, sharedImages } = await packDeckImagesForShare(deckList, usedFolderIds, {
    maxTotalBytes: 1600 * 1024
  });

  const deckCount = cleanDecks.length;
  const totalCards = cleanDecks.reduce((sum, d) => sum + d.cards.length, 0);
  const displayTitle = deckCount === 1
    ? cleanDecks[0].title
    : `${cleanDecks[0].title} ほか${deckCount - 1}冊`;
  const previewNames = deckCount > 1
    ? cleanDecks.slice(0, 4).map((d) => d.title).join('・') + (deckCount > 4 ? '…' : '')
    : '';

  const hasSharedImages = Object.keys(sharedImages).length > 0;
  const payloadObj = deckCount === 1
    ? {
        title: cleanDecks[0].title,
        cards: cleanDecks[0].cards,
        ...(hasSharedImages ? { images: sharedImages } : {})
      }
    : {
        format: 'studyloop_chat_bundle_v1',
        folders: cleanFolders,
        decks: cleanDecks,
        ...(hasSharedImages ? { images: sharedImages } : {})
      };

  let payloadJson = JSON.stringify(payloadObj);
  let shareId = '';
  let shareUrl = '';
  const byteSize = new Blob([payloadJson]).size;

  if (byteSize > MAX_CHAT_DECK_BYTES) {
    if (typeof options.publishFallback === 'function') {
      const pub = await options.publishFallback(displayTitle);
      if (pub && pub.id) {
        shareId = pub.id;
        shareUrl = pub.url || '';
        payloadJson = '';
      }
    }
    if (!shareId) {
      throw new Error('単語帳の合計サイズが大きすぎます（上限 約750KB）。冊数を分けて送るか「URL共有」をご利用ください。');
    }
  }

  const now = Date.now();
  const msgDoc = {
    senderUid: myProfile.uid,
    senderName: myProfile.displayName,
    type: 'deck',
    text: deckCount === 1
      ? `単語帳「${displayTitle}」（${totalCards}問）を共有しました`
      : `単語帳 ${deckCount}冊「${displayTitle}」（計${totalCards}問）を共有しました`,
    deckTitle: displayTitle,
    deckCount,
    deckCardCount: totalCards,
    deckNamesPreview: previewNames,
    deckPayloadJson: payloadJson,
    createdAt: now
  };
  if (shareId) {
    msgDoc.shareId = shareId;
    msgDoc.shareUrl = shareUrl;
  }

  await addDoc(collection(db, 'chats', chatId, 'messages'), msgDoc);
  await updateDoc(doc(db, 'chats', chatId), {
    lastMessage: deckCount === 1
      ? `📘 単語帳: ${displayTitle} (${totalCards}問)`
      : `📘 単語帳${deckCount}冊: ${displayTitle} (${totalCards}問)`,
    lastMessageAt: now,
    lastMessageSenderUid: myProfile.uid,
    lastMessageSenderName: myProfile.displayName,
    [`lastReadAt.${myProfile.uid}`]: now
  });

  return { displayTitle, deckCount, totalCards, shareId, shareUrl };
}

export async function sendDeckMessage(chatId, myProfile, deck) {
  return sendDecksMessage(chatId, myProfile, [deck]);
}

export async function markChatAsRead(chatId, uid, timestamp = Date.now()) {
  if (!chatId || !uid) return;
  const ts = Math.max(1, Number(timestamp) || Date.now());
  await updateDoc(doc(db, 'chats', chatId), {
    [`lastReadAt.${uid}`]: ts
  });
}

export async function editChatMessage(chatId, msgId, rawText, isLatest = false) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('メッセージを入力してください。');
  const clipped = text.slice(0, 1000);
  const now = Date.now();
  await updateDoc(doc(db, 'chats', chatId, 'messages', msgId), {
    text: clipped,
    editedAt: now
  });
  if (isLatest) {
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessage: clipped.slice(0, 60)
    });
  }
}

export async function deleteChatMessage(chatId, msgId, fallbackLastMessage = null, isLatest = false) {
  await deleteDoc(doc(db, 'chats', chatId, 'messages', msgId));
  if (isLatest && fallbackLastMessage !== null) {
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessage: String(fallbackLastMessage).slice(0, 60)
    });
  }
}

export function formatSocialError(err) {
  if (isPermissionError(err)) {
    return 'Firestoreのルールがフレンド・チャット機能に対応していません。Firebaseコンソールで最新のルールを公開してください。';
  }
  return formatFirebaseError(err);
}

/* ==================== Group Collaborative Decks ==================== */
export function subscribeCollabDecks(chatId, onUpdate, onError) {
  const q = query(
    collection(db, 'chats', chatId, 'collabDecks'),
    orderBy('updatedAt', 'desc')
  );
  return onSnapshot(q, (snap) => {
    const list = [];
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    onUpdate(list);
  }, (err) => {
    if (onError) onError(err);
  });
}

export async function createCollabDeck(chatId, myProfile, rawTitle) {
  const title = String(rawTitle || '').trim().slice(0, 40);
  if (!title) throw new Error('共同単語帳のタイトルを入力してください。');
  const now = Date.now();
  const ref = await addDoc(collection(db, 'chats', chatId, 'collabDecks'), {
    title,
    cardCount: 0,
    createdBy: myProfile.uid,
    createdByName: myProfile.displayName,
    createdAt: now,
    updatedAt: now
  });
  return { id: ref.id, title, cardCount: 0, createdAt: now, updatedAt: now };
}

export async function deleteCollabDeck(chatId, deckId) {
  await deleteDoc(doc(db, 'chats', chatId, 'collabDecks', deckId));
}

export function subscribeCollabCards(chatId, deckId, onUpdate, onError) {
  const q = query(
    collection(db, 'chats', chatId, 'collabDecks', deckId, 'cards'),
    orderBy('createdAt', 'asc')
  );
  return onSnapshot(q, (snap) => {
    const list = [];
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    onUpdate(list);
  }, (err) => {
    if (onError) onError(err);
  });
}

export async function addCollabCard(chatId, deckId, myProfile, cardData) {
  const front = String(cardData.front || '').trim();
  const back = String(cardData.back || '').trim();
  if (!front || !back) throw new Error('表面（問題）と裏面（答え）を入力してください。');
  const now = Date.now();
  await addDoc(collection(db, 'chats', chatId, 'collabDecks', deckId, 'cards'), {
    category: String(cardData.category || '一般').trim() || '一般',
    front,
    back,
    hint: String(cardData.hint || '').trim(),
    authorUid: myProfile.uid,
    authorName: myProfile.displayName,
    createdAt: now,
    updatedAt: now
  });
  await updateDoc(doc(db, 'chats', chatId, 'collabDecks', deckId), {
    cardCount: increment(1),
    updatedAt: now
  });
}

export async function addCollabCardsBatch(chatId, deckId, myProfile, cards, existingCards = []) {
  const existingKeys = new Set(
    (existingCards || []).map((c) => `${String(c.front || '').trim()}|||${String(c.back || '').trim()}`)
  );
  const toAdd = [];
  for (const c of (cards || [])) {
    const front = String(c.front || '').trim();
    const back = String(c.back || '').trim();
    if (!front || !back) continue;
    const key = `${front}|||${back}`;
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    toAdd.push({
      category: String(c.category || '一般').trim() || '一般',
      front,
      back,
      hint: String(c.hint || '').trim()
    });
  }
  if (toAdd.length === 0) return 0;

  const baseNow = Date.now();
  const CHUNK = 400;
  for (let i = 0; i < toAdd.length; i += CHUNK) {
    const batch = writeBatch(db);
    const slice = toAdd.slice(i, i + CHUNK);
    slice.forEach((item, offset) => {
      const ref = doc(collection(db, 'chats', chatId, 'collabDecks', deckId, 'cards'));
      batch.set(ref, {
        ...item,
        authorUid: myProfile.uid,
        authorName: myProfile.displayName,
        createdAt: baseNow + i + offset,
        updatedAt: baseNow + i + offset
      });
    });
    await batch.commit();
  }

  await updateDoc(doc(db, 'chats', chatId, 'collabDecks', deckId), {
    cardCount: increment(toAdd.length),
    updatedAt: Date.now()
  });
  return toAdd.length;
}

export async function updateCollabCard(chatId, deckId, cardId, myProfile, cardData) {
  const front = String(cardData.front || '').trim();
  const back = String(cardData.back || '').trim();
  if (!front || !back) throw new Error('表面（問題）と裏面（答え）を入力してください。');
  const now = Date.now();
  await updateDoc(doc(db, 'chats', chatId, 'collabDecks', deckId, 'cards', cardId), {
    category: String(cardData.category || '一般').trim() || '一般',
    front,
    back,
    hint: String(cardData.hint || '').trim(),
    authorName: myProfile.displayName,
    updatedAt: now
  });
  await updateDoc(doc(db, 'chats', chatId, 'collabDecks', deckId), { updatedAt: now });
}

export async function deleteCollabCard(chatId, deckId, cardId) {
  const now = Date.now();
  await deleteDoc(doc(db, 'chats', chatId, 'collabDecks', deckId, 'cards', cardId));
  await updateDoc(doc(db, 'chats', chatId, 'collabDecks', deckId), {
    cardCount: increment(-1),
    updatedAt: now
  });
}

/* ==================== Discord Webhook & VC Integration ==================== */
const DISCORD_WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+(?:\?.*)?$/;
const DISCORD_VC_RE = /^(?:https:\/\/(?:(?:ptb|canary)\.)?(?:discord\.com|discordapp\.com|discord\.gg)\/|discord:\/\/)/i;

export function isValidDiscordWebhookUrl(url) {
  return DISCORD_WEBHOOK_RE.test(String(url || '').trim());
}

export function isValidDiscordVcUrl(url) {
  return DISCORD_VC_RE.test(String(url || '').trim());
}

export async function updateChatDiscordConfig(chatId, { webhookUrl = '', vcUrl = '' } = {}) {
  const cleanWebhook = String(webhookUrl || '').trim();
  const cleanVc = String(vcUrl || '').trim();

  if (cleanWebhook && !isValidDiscordWebhookUrl(cleanWebhook)) {
    throw new Error('Discord Webhook URL の形式が正しくありません（https://discord.com/api/webhooks/...）');
  }
  if (cleanVc && !isValidDiscordVcUrl(cleanVc)) {
    throw new Error('Discord VC リンクは discord.com / discord.gg / discord:// のURLを入力してください');
  }

  await updateDoc(doc(db, 'chats', chatId), {
    discordWebhookUrl: cleanWebhook,
    discordVcUrl: cleanVc
  });
  return { discordWebhookUrl: cleanWebhook, discordVcUrl: cleanVc };
}

export async function relayToDiscordWebhook(webhookUrl, { username = 'StudyLoop', content = '' } = {}) {
  const cleanUrl = String(webhookUrl || '').trim();
  const cleanContent = String(content || '').trim();
  if (!cleanUrl || !cleanContent || !isValidDiscordWebhookUrl(cleanUrl)) return false;

  const res = await fetch(cleanUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: String(username || 'StudyLoop').slice(0, 80),
      content: cleanContent.slice(0, 1900),
      allowed_mentions: { parse: [] }
    })
  });
  if (!res.ok) {
    throw new Error(`Discord転送エラー (HTTP ${res.status})`);
  }
  return true;
}
