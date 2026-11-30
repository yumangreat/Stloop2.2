import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  onSnapshot
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { db } from './firebase-sync.js';

export const FILE_CATEGORIES = ['テスト範囲', '授業ノート', 'まとめ', 'プリント・資料', 'リンク', '連絡'];

function getRoomFilesCol(chatId) {
  return collection(db, 'chats', chatId, 'files');
}

export function watchRoomFiles(chatId, onUpdate, onError) {
  if (!chatId) {
    onUpdate([]);
    return () => {};
  }
  const q = query(getRoomFilesCol(chatId), orderBy('updatedAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => {
      const files = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        files.push({
          id: d.id,
          kind: data.kind === 'asset' ? 'asset' : 'note',
          title: String(data.title || '無題のファイル'),
          category: String(data.category || 'まとめ'),
          body: String(data.body || ''),
          linkUrl: String(data.linkUrl || ''),
          images: Array.isArray(data.images) ? data.images.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) : [],
          pinned: Boolean(data.pinned),
          createdBy: String(data.createdBy || ''),
          createdByName: String(data.createdByName || 'メンバー'),
          updatedBy: String(data.updatedBy || ''),
          updatedByName: String(data.updatedByName || 'メンバー'),
          createdAt: Number(data.createdAt || 0),
          updatedAt: Number(data.updatedAt || 0)
        });
      });
      files.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      onUpdate(files);
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    }
  );
}

export async function createRoomFile(chatId, payload, user, displayName) {
  if (!chatId || !user?.uid) throw new Error('チャットまたはログイン情報がありません');
  const now = Date.now();
  const title = String(payload.title || '').trim() || '無題のファイル';
  const docData = {
    kind: payload.kind === 'asset' ? 'asset' : 'note',
    title: title.slice(0, 100),
    category: String(payload.category || 'まとめ').slice(0, 30),
    body: String(payload.body || '').slice(0, 30000),
    linkUrl: String(payload.linkUrl || '').trim().slice(0, 1000),
    images: Array.isArray(payload.images) ? payload.images.slice(0, 12) : [],
    pinned: Boolean(payload.pinned),
    createdBy: user.uid,
    createdByName: String(displayName || user.displayName || 'メンバー').slice(0, 40),
    updatedBy: user.uid,
    updatedByName: String(displayName || user.displayName || 'メンバー').slice(0, 40),
    createdAt: now,
    updatedAt: now
  };
  const ref = await addDoc(getRoomFilesCol(chatId), docData);
  return { id: ref.id, ...docData };
}

export async function updateRoomFile(chatId, fileId, patch, user, displayName) {
  if (!chatId || !fileId || !user?.uid) throw new Error('更新に必要な情報が不足しています');
  const clean = {
    updatedBy: user.uid,
    updatedByName: String(displayName || user.displayName || 'メンバー').slice(0, 40),
    updatedAt: Date.now()
  };
  if (typeof patch.title === 'string') clean.title = (patch.title.trim() || '無題のファイル').slice(0, 100);
  if (typeof patch.category === 'string') clean.category = patch.category.slice(0, 30);
  if (typeof patch.body === 'string') clean.body = patch.body.slice(0, 30000);
  if (typeof patch.linkUrl === 'string') clean.linkUrl = patch.linkUrl.trim().slice(0, 1000);
  if (Array.isArray(patch.images)) clean.images = patch.images.slice(0, 12);
  if (typeof patch.pinned === 'boolean') clean.pinned = patch.pinned;
  if (patch.kind === 'note' || patch.kind === 'asset') clean.kind = patch.kind;

  await updateDoc(doc(db, 'chats', chatId, 'files', fileId), clean);
}

export async function deleteRoomFile(chatId, fileId) {
  if (!chatId || !fileId) return;
  await deleteDoc(doc(db, 'chats', chatId, 'files', fileId));
}
