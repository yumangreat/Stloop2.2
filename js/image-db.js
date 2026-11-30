const DB_NAME = 'studyloop_images_v1';
const STORE_NAME = 'images';
const IDB_PREFIX = 'idb:';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function compressImageFile(file, { maxDim = 1280, quality = 0.82 } = {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('File read failed'));
    reader.onload = () => {
      const src = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error('Image decode failed'));
      img.onload = () => {
        let w = img.naturalWidth || img.width || 1;
        let h = img.naturalHeight || img.height || 1;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const mime = file?.type === 'image/png' && w * h < 450000 ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(mime, quality));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

export async function saveImage(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return '';
  if (dataUrl.startsWith(IDB_PREFIX) || /^https?:\/\//i.test(dataUrl)) return dataUrl;
  const key = `${IDB_PREFIX}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(dataUrl, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return key;
  } catch (_) {
    // Fallback to inline data URL if IDB blocked (e.g., private browsing)
    return dataUrl;
  }
}

export async function getImageUrl(ref) {
  if (!ref || typeof ref !== 'string') return '';
  if (!ref.startsWith(IDB_PREFIX)) return ref;
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ref);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : '');
      req.onerror = () => resolve('');
    });
  } catch (_) {
    return '';
  }
}

export async function deleteImage(ref) {
  if (!ref || typeof ref !== 'string' || !ref.startsWith(IDB_PREFIX)) return;
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(ref);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {}
}

export async function exportImageMap(decks) {
  const map = {};
  for (const d of (decks || [])) {
    for (const c of (d.cards || [])) {
      for (const ref of [c.image, c.backImage]) {
        if (!ref || map[ref]) continue;
        const url = await getImageUrl(ref);
        if (url && url.startsWith('data:image/')) {
          map[ref] = url;
        }
      }
    }
  }
  return map;
}

export async function migrateInlineImages(appData, onMigrated = null) {
  let changed = false;
  for (const d of (appData?.decks || [])) {
    for (const c of (d.cards || [])) {
      if (c.image && c.image.startsWith('data:image/')) {
        const ref = await saveImage(c.image);
        if (ref && ref !== c.image) {
          c.image = ref;
          changed = true;
        }
      }
      if (c.backImage && c.backImage.startsWith('data:image/')) {
        const ref = await saveImage(c.backImage);
        if (ref && ref !== c.backImage) {
          c.backImage = ref;
          changed = true;
        }
      }
    }
  }
  if (changed && typeof onMigrated === 'function') onMigrated();
}
