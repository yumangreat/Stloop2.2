import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  query,
  where,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db } from './firebase-sync.js';

export const FILE_CATEGORIES = [
  'テスト範囲',
  'まとめ',
  'プリント・資料',
  '過去問',
  'メモ',
  'その他'
];

function toMs(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

export function watchRoomFiles(chatId, onUpdate, onError) {
  if (!chatId) return () => {};
  return onSnapshot(
    collection(db, 'chats', chatId, 'files'),
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        list.push({
          id: d.id,
          kind: data.kind === 'asset' ? 'asset' : 'note',
          title: String(data.title || '無題のファイル'),
          category: String(data.category || 'まとめ'),
          folderId: String(data.folderId || ''),
          linkUrl: String(data.linkUrl || ''),
          body: String(data.body || ''),
          images: Array.isArray(data.images) ? data.images.filter((u) => typeof u === 'string' && u) : [],
          pinned: Boolean(data.pinned),
          createdAt: toMs(data.createdAt) || Number(data.createdAtMs || 0),
          updatedAt: toMs(data.updatedAt) || Number(data.updatedAtMs || 0) || toMs(data.createdAt) || 0,
          createdBy: String(data.createdBy || ''),
          updatedBy: String(data.updatedBy || ''),
          updatedByName: String(data.updatedByName || 'メンバー')
        });
      });
      list.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function createRoomFile(chatId, payload, user, userName) {
  if (!chatId) throw new Error('チャットが選択されていません');
  const now = Date.now();
  const docData = {
    kind: payload?.kind === 'asset' ? 'asset' : 'note',
    title: String(payload?.title || '無題のファイル').trim() || '無題のファイル',
    category: String(payload?.category || 'まとめ'),
    folderId: String(payload?.folderId || ''),
    linkUrl: String(payload?.linkUrl || '').trim(),
    body: String(payload?.body || ''),
    images: Array.isArray(payload?.images) ? payload.images : [],
    pinned: Boolean(payload?.pinned),
    createdAt: serverTimestamp(),
    createdAtMs: now,
    updatedAt: serverTimestamp(),
    updatedAtMs: now,
    createdBy: String(user?.uid || ''),
    updatedBy: String(user?.uid || ''),
    updatedByName: String(userName || user?.displayName || 'メンバー')
  };
  const ref = await addDoc(collection(db, 'chats', chatId, 'files'), docData);
  return { id: ref.id, ...docData };
}

export async function updateRoomFile(chatId, fileId, patch, user, userName) {
  if (!chatId || !fileId) throw new Error('対象ファイルが見つかりません');
  const updateObj = {
    updatedAt: serverTimestamp(),
    updatedAtMs: Date.now(),
    updatedBy: String(user?.uid || ''),
    updatedByName: String(userName || user?.displayName || 'メンバー')
  };
  if (patch.kind !== undefined) updateObj.kind = patch.kind === 'asset' ? 'asset' : 'note';
  if (patch.title !== undefined) updateObj.title = String(patch.title || '無題のファイル').trim() || '無題のファイル';
  if (patch.category !== undefined) updateObj.category = String(patch.category || 'まとめ');
  if (patch.folderId !== undefined) updateObj.folderId = String(patch.folderId || '');
  if (patch.linkUrl !== undefined) updateObj.linkUrl = String(patch.linkUrl || '').trim();
  if (patch.body !== undefined) updateObj.body = String(patch.body || '');
  if (patch.images !== undefined) updateObj.images = Array.isArray(patch.images) ? patch.images : [];
  if (patch.pinned !== undefined) updateObj.pinned = Boolean(patch.pinned);

  await updateDoc(doc(db, 'chats', chatId, 'files', fileId), updateObj);
}

export async function deleteRoomFile(chatId, fileId) {
  if (!chatId || !fileId) return;
  await deleteDoc(doc(db, 'chats', chatId, 'files', fileId));
}

/* ==================== Shared File Folders ==================== */
export function watchRoomFileFolders(chatId, onUpdate, onError) {
  if (!chatId) return () => {};
  return onSnapshot(
    collection(db, 'chats', chatId, 'fileFolders'),
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        list.push({
          id: d.id,
          name: String(data.name || 'フォルダ'),
          createdAt: toMs(data.createdAt) || Number(data.createdAtMs || 0),
          createdBy: String(data.createdBy || ''),
          createdByName: String(data.createdByName || 'メンバー')
        });
      });
      list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      if (typeof onUpdate === 'function') onUpdate(list);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function createRoomFileFolder(chatId, name, user, userName) {
  const clean = String(name || '').trim().slice(0, 36);
  if (!chatId || !clean) throw new Error('フォルダ名を入力してください');
  const now = Date.now();
  const ref = await addDoc(collection(db, 'chats', chatId, 'fileFolders'), {
    name: clean,
    createdAt: serverTimestamp(),
    createdAtMs: now,
    createdBy: String(user?.uid || ''),
    createdByName: String(userName || user?.displayName || 'メンバー')
  });
  return { id: ref.id, name: clean };
}

export async function renameRoomFileFolder(chatId, folderId, newName) {
  const clean = String(newName || '').trim().slice(0, 36);
  if (!chatId || !folderId || !clean) throw new Error('フォルダ名を入力してください');
  await updateDoc(doc(db, 'chats', chatId, 'fileFolders', folderId), {
    name: clean,
    updatedAtMs: Date.now()
  });
}

export async function deleteRoomFileFolder(chatId, folderId) {
  if (!chatId || !folderId) return;
  // Move files inside this folder back to root so none are orphaned
  try {
    const q = query(collection(db, 'chats', chatId, 'files'), where('folderId', '==', folderId));
    const snap = await getDocs(q);
    await Promise.allSettled(
      snap.docs.map((d) => updateDoc(d.ref, { folderId: '' }))
    );
  } catch (_) {}
  await deleteDoc(doc(db, 'chats', chatId, 'fileFolders', folderId));
}
