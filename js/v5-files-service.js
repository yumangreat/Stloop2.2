import {
  collection,
  doc,
  addDoc,
  setDoc,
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

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB per file
const CHUNK_RAW_BYTES = 450 * 1024; // ~600 KB base64 per Firestore doc (safe under 1 MiB limit)

const downloadedBlobCache = new Map(); // cacheKey -> { blob, url }

function toMs(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

export function formatFileSize(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function getAttachmentMetaIcon(name = '', mimeType = '') {
  const lower = String(name || '').toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('pdf') || lower.endsWith('.pdf')) return { icon: '📕', badge: 'PDF', kind: 'pdf' };
  if (lower.endsWith('.doc') || lower.endsWith('.docx') || mime.includes('word')) return { icon: '📘', badge: 'Word', kind: 'doc' };
  if (lower.endsWith('.xls') || lower.endsWith('.xlsx') || lower.endsWith('.csv') || mime.includes('sheet') || mime.includes('excel')) return { icon: '📗', badge: '表計算', kind: 'sheet' };
  if (lower.endsWith('.ppt') || lower.endsWith('.pptx') || mime.includes('presentation')) return { icon: '📙', badge: 'スライド', kind: 'slide' };
  if (lower.endsWith('.zip') || lower.endsWith('.rar') || lower.endsWith('.7z') || mime.includes('zip')) return { icon: '🗜', badge: 'ZIP', kind: 'zip' };
  if (mime.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|aac)$/i.test(lower)) return { icon: '🎵', badge: '音声', kind: 'audio' };
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(lower)) return { icon: '🖼', badge: '画像', kind: 'image' };
  if (mime.startsWith('text/') || /\.(txt|md|json|js|py|c|cpp|h|html|css)$/i.test(lower)) return { icon: '📄', badge: 'テキスト', kind: 'text' };
  return { icon: '📎', badge: 'ファイル', kind: 'other' };
}

function uint8ToBase64(bytes) {
  let binary = '';
  const sliceSize = 0x8000;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const sub = bytes.subarray(i, i + sliceSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function normalizeAttachments(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((a) => a && typeof a === 'object' && a.id && a.name)
    .map((a) => ({
      id: String(a.id),
      name: String(a.name),
      mimeType: String(a.mimeType || 'application/octet-stream'),
      size: Number(a.size || 0),
      chunkCount: Math.max(1, Number(a.chunkCount || 1)),
      createdAt: Number(a.createdAt || 0),
      keepBlobOnDelete: Boolean(a.keepBlobOnDelete)
    }));
}

export async function uploadRoomFileAttachment(chatId, file, user, onProgress) {
  if (!chatId) throw new Error('チャットが選択されていません');
  if (!file) throw new Error('ファイルが選択されていません');
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`ファイルサイズが大きすぎます（上限 15MB / 選択: ${formatFileSize(file.size)}）。大容量ファイルは Google ドライブ等のリンクを貼ってください。`);
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const totalChunks = Math.max(1, Math.ceil(bytes.length / CHUNK_RAW_BYTES));
  const blobId = `blob_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const mimeType = String(file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'));

  await setDoc(doc(db, 'chats', chatId, 'fileBlobs', blobId), {
    name: String(file.name || 'file'),
    mimeType,
    size: bytes.length,
    chunkCount: totalChunks,
    createdBy: String(user?.uid || ''),
    createdAt: serverTimestamp(),
    createdAtMs: Date.now()
  });

  let completed = 0;
  const batchSize = 4;
  for (let start = 0; start < totalChunks; start += batchSize) {
    const jobs = [];
    for (let i = start; i < Math.min(totalChunks, start + batchSize); i++) {
      const slice = bytes.subarray(i * CHUNK_RAW_BYTES, Math.min(bytes.length, (i + 1) * CHUNK_RAW_BYTES));
      const b64 = uint8ToBase64(slice);
      jobs.push(
        setDoc(doc(db, 'chats', chatId, 'fileBlobs', blobId, 'chunks', String(i).padStart(4, '0')), {
          index: i,
          data: b64
        }).then(() => {
          completed += 1;
          if (typeof onProgress === 'function') {
            onProgress(Math.round((completed / totalChunks) * 100));
          }
        })
      );
    }
    await Promise.all(jobs);
  }

  // Prime local cache immediately so the uploader can open it with 0 extra reads
  try {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    downloadedBlobCache.set(`${chatId}:${blobId}`, { blob, url });
  } catch (_) {}

  return {
    id: blobId,
    name: String(file.name || 'file'),
    mimeType,
    size: bytes.length,
    chunkCount: totalChunks,
    createdAt: Date.now()
  };
}

export async function downloadRoomFileAttachment(chatId, att) {
  if (!chatId || !att?.id) throw new Error('添付ファイル情報が見つかりません');
  const cacheKey = `${chatId}:${att.id}`;
  if (downloadedBlobCache.has(cacheKey)) {
    return downloadedBlobCache.get(cacheKey);
  }

  const snap = await getDocs(collection(db, 'chats', chatId, 'fileBlobs', att.id, 'chunks'));
  if (snap.empty) {
    throw new Error('ファイルデータが見つかりませんでした（削除済みの可能性があります）');
  }

  const chunks = [];
  snap.forEach((d) => {
    const data = d.data() || {};
    chunks.push({ index: Number(data.index ?? 0), data: String(data.data || '') });
  });
  chunks.sort((a, b) => a.index - b.index);

  const decodedParts = chunks.map((c) => base64ToUint8(c.data));
  const totalLen = decodedParts.reduce((acc, p) => acc + p.length, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of decodedParts) {
    merged.set(part, offset);
    offset += part.length;
  }

  const mime = String(att.mimeType || (String(att.name || '').toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'));
  const blob = new Blob([merged], { type: mime });
  const url = URL.createObjectURL(blob);
  const entry = { blob, url };
  downloadedBlobCache.set(cacheKey, entry);
  return entry;
}

export async function deleteRoomFileAttachmentBlob(chatId, blobId) {
  if (!chatId || !blobId) return;
  const cacheKey = `${chatId}:${blobId}`;
  const cached = downloadedBlobCache.get(cacheKey);
  if (cached?.url) {
    try { URL.revokeObjectURL(cached.url); } catch (_) {}
  }
  downloadedBlobCache.delete(cacheKey);
  try {
    const snap = await getDocs(collection(db, 'chats', chatId, 'fileBlobs', blobId, 'chunks'));
    await Promise.allSettled(snap.docs.map((d) => deleteDoc(d.ref)));
    await deleteDoc(doc(db, 'chats', chatId, 'fileBlobs', blobId));
  } catch (_) {}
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
          attachments: normalizeAttachments(data.attachments),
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
    attachments: normalizeAttachments(payload?.attachments),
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
  if (patch.attachments !== undefined) updateObj.attachments = normalizeAttachments(patch.attachments);
  if (patch.pinned !== undefined) updateObj.pinned = Boolean(patch.pinned);

  await updateDoc(doc(db, 'chats', chatId, 'files', fileId), updateObj);
}

export async function deleteRoomFile(chatId, fileId, attachments = []) {
  if (!chatId || !fileId) return;
  if (Array.isArray(attachments) && attachments.length > 0) {
    const deletable = attachments.filter((a) => a?.id && !a.keepBlobOnDelete);
    if (deletable.length > 0) {
      await Promise.allSettled(deletable.map((a) => deleteRoomFileAttachmentBlob(chatId, a.id)));
    }
  }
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
  try {
    const q = query(collection(db, 'chats', chatId, 'files'), where('folderId', '==', folderId));
    const snap = await getDocs(q);
    await Promise.allSettled(
      snap.docs.map((d) => updateDoc(d.ref, { folderId: '' }))
    );
  } catch (_) {}
  await deleteDoc(doc(db, 'chats', chatId, 'fileFolders', folderId));
}
