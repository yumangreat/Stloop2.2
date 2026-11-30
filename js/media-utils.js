import { exportImageMap, getImageUrl, saveImage } from './image-db.js';

/**
 * Compresses an IndexedDB image ref or data URL into a lightweight JPEG data URL
 * suitable for chat deck bundles and GAS shared URLs.
 */
export async function compressImageRefForShare(ref, { maxDim = 720, quality = 0.65 } = {}) {
  if (!ref || typeof ref !== 'string') return '';
  try {
    const srcUrl = ref.startsWith('data:image/') ? ref : await getImageUrl(ref);
    if (!srcUrl) return '';
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      if (/^https?:\/\//i.test(srcUrl)) el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = srcUrl;
    });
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
    return canvas.toDataURL('image/jpeg', quality);
  } catch (_) {
    return '';
  }
}

/**
 * Packs clean decks + compressed Q/A images within a byte budget for chat/share payloads.
 */
export async function packDeckImagesForShare(
  deckList,
  usedFolderIds = new Set(),
  { maxTotalBytes = 1500 * 1024, maxDim = 720, quality = 0.65 } = {}
) {
  const sharedImages = {};
  const refToKey = new Map();
  let imgSeq = 0;
  let totalImgBytes = 0;

  const packRef = async (ref) => {
    if (!ref) return '';
    if (/^https?:\/\//i.test(ref)) return ref;
    if (refToKey.has(ref)) return refToKey.get(ref);
    if (totalImgBytes >= maxTotalBytes) return '';
    const dataUrl = await compressImageRefForShare(ref, { maxDim, quality });
    if (!dataUrl || totalImgBytes + dataUrl.length > maxTotalBytes) return '';
    const key = `img_${++imgSeq}`;
    sharedImages[key] = dataUrl;
    refToKey.set(ref, key);
    totalImgBytes += dataUrl.length;
    return key;
  };

  const cleanDecks = [];
  for (const d of (deckList || [])) {
    const cleanCards = [];
    for (const c of (d.cards || [])) {
      const imgKey = await packRef(c.image || '');
      const backImgKey = await packRef(c.backImage || '');
      const cardObj = {
        category: c.category || '一般',
        front: c.front || '',
        back: c.back || '',
        hint: c.hint || ''
      };
      if (imgKey) cardObj.image = imgKey;
      if (backImgKey) cardObj.backImage = backImgKey;
      cleanCards.push(cardObj);
    }
    cleanDecks.push({
      title: String(d.title || '共有単語帳').trim() || '共有単語帳',
      folderId: d.folderId && usedFolderIds.has(d.folderId) ? d.folderId : '',
      cards: cleanCards
    });
  }

  return { cleanDecks, sharedImages };
}

/**
 * Attaches compressed Q/A photos from sourceDecks onto a buildSharePayload() object.
 */
export async function attachCompressedImagesToPayload(
  payload,
  sourceDecks,
  { maxTotalBytes = 1500 * 1024, maxDim = 720, quality = 0.65 } = {}
) {
  const byId = new Map((sourceDecks || []).map((d) => [d.id, d]));
  const sharedImages = {};
  const refToKey = new Map();
  let imgSeq = 0;
  let totalImgBytes = 0;

  const packRef = async (ref) => {
    if (!ref) return '';
    if (/^https?:\/\//i.test(ref)) return ref;
    if (refToKey.has(ref)) return refToKey.get(ref);
    if (totalImgBytes >= maxTotalBytes) return '';
    const dataUrl = await compressImageRefForShare(ref, { maxDim, quality });
    if (!dataUrl || totalImgBytes + dataUrl.length > maxTotalBytes) return '';
    const key = `img_${++imgSeq}`;
    sharedImages[key] = dataUrl;
    refToKey.set(ref, key);
    totalImgBytes += dataUrl.length;
    return key;
  };

  for (const pDeck of (payload?.decks || [])) {
    const srcDeck = byId.get(pDeck.id);
    if (!srcDeck) continue;
    for (let i = 0; i < (pDeck.cards || []).length; i++) {
      const srcCard = srcDeck.cards?.[i];
      if (!srcCard) continue;
      if (srcCard.image) {
        const k = await packRef(srcCard.image);
        if (k) pDeck.cards[i].image = k;
      }
      if (srcCard.backImage) {
        const k = await packRef(srcCard.backImage);
        if (k) pDeck.cards[i].backImage = k;
      }
    }
  }
  if (Object.keys(sharedImages).length > 0) {
    payload.images = sharedImages;
  }
  return payload;
}

/**
 * Saves incoming shared image map entries into local IndexedDB and returns key -> localRef map.
 */
export async function restoreIncomingShareImages(rawImages) {
  const map = new Map();
  if (!rawImages || typeof rawImages !== 'object') return map;
  for (const [k, dataUrl] of Object.entries(rawImages)) {
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
      try {
        const localRef = await saveImage(dataUrl);
        map.set(k, localRef);
      } catch (_) {}
    }
  }
  return map;
}

export async function resolveIncomingImageRef(val, keyMap) {
  if (!val || typeof val !== 'string') return '';
  if (/^https?:\/\//i.test(val)) return val;
  if (keyMap && keyMap.has(val)) return keyMap.get(val);
  if (val.startsWith('data:image/')) {
    try {
      return await saveImage(val);
    } catch (_) {
      return '';
    }
  }
  return '';
}

/**
 * Collects full-resolution data URLs for BOTH card.image (Q) and card.backImage (A)
 * across the specified decks for JSON backup export.
 */
export async function collectFullBackupImageMap(decks) {
  const imgMap = await exportImageMap(decks || []);
  for (const d of (decks || [])) {
    for (const c of (d.cards || [])) {
      const refs = [c.image, c.backImage].filter(Boolean);
      for (const ref of refs) {
        if (imgMap[ref]) continue;
        try {
          const url = ref.startsWith('data:image/') ? ref : await getImageUrl(ref);
          if (!url) continue;
          if (url.startsWith('data:image/')) {
            imgMap[ref] = url;
          } else {
            const blob = await fetch(url).then((r) => r.blob());
            const dataUrl = await new Promise((resolve, reject) => {
              const fr = new FileReader();
              fr.onload = () => resolve(String(fr.result || ''));
              fr.onerror = () => reject(fr.error);
              fr.readAsDataURL(blob);
            });
            if (dataUrl.startsWith('data:image/')) imgMap[ref] = dataUrl;
          }
        } catch (_) {}
      }
    }
  }
  return imgMap;
}

/* ==================== Clipboard & Drag-Drop Photo Helpers ==================== */
export function dataUrlToImageFile(dataUrl, filename = 'pasted.png') {
  try {
    const [head, b64] = String(dataUrl || '').split(',');
    if (!b64) return null;
    const mimeMatch = head.match(/data:(image\/[a-zA-Z0-9.+-]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], filename, { type: mime });
  } catch (_) {
    return null;
  }
}

export async function readImageFileFromClipboard() {
  if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = (item.types || []).find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = imgType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
          return new File([blob], `clipboard.${ext}`, { type: imgType });
        }
      }
      for (const item of items) {
        if ((item.types || []).includes('text/html')) {
          const htmlBlob = await item.getType('text/html');
          const htmlText = await htmlBlob.text();
          const m = htmlText.match(/src=["'](data:image\/[^"']+)["']/i);
          if (m) {
            const f = dataUrlToImageFile(m[1], 'clipboard.png');
            if (f) return f;
          }
        }
      }
    } catch (_) {
      // Fallback to in-app clipboard below
    }
  }
  if (window.__studyloopCopiedImageDataUrl) {
    return dataUrlToImageFile(window.__studyloopCopiedImageDataUrl, 'copied-card.png');
  }
  return null;
}

export async function copyImageSourceToClipboard(refOrDataUrl) {
  if (!refOrDataUrl) return { ok: false, mode: 'empty' };
  try {
    const srcUrl = refOrDataUrl.startsWith('data:image/')
      ? refOrDataUrl
      : await getImageUrl(refOrDataUrl);
    if (!srcUrl) return { ok: false, mode: 'error' };

    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      if (/^https?:\/\//i.test(srcUrl)) el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load error'));
      el.src = srcUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width || 1;
    canvas.height = img.naturalHeight || img.height || 1;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const pngDataUrl = canvas.toDataURL('image/png');
    window.__studyloopCopiedImageDataUrl = pngDataUrl;

    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (
      pngBlob &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof window.ClipboardItem === 'function'
    ) {
      try {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
        return { ok: true, mode: 'os' };
      } catch (_) {}
    }
    return { ok: true, mode: 'inapp' };
  } catch (_) {
    return { ok: false, mode: 'error' };
  }
}

export function extractPastedImageFile(e) {
  const items = Array.from(e.clipboardData?.items || []);
  for (const item of items) {
    if (item.type && item.type.startsWith('image/')) {
      return item.getAsFile();
    }
  }
  const files = Array.from(e.clipboardData?.files || []);
  return files.find((f) => f.type && f.type.startsWith('image/')) || null;
}

export function bindImageDrop(el, onFile) {
  if (!el) return;
  el.addEventListener('dragover', (e) => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
      el.classList.add('is-photo-dragover');
    }
  });
  el.addEventListener('dragleave', () => el.classList.remove('is-photo-dragover'));
  el.addEventListener('drop', async (e) => {
    el.classList.remove('is-photo-dragover');
    const files = Array.from(e.dataTransfer?.files || []);
    const imgFile = files.find((f) => f.type && f.type.startsWith('image/'));
    if (!imgFile) return;
    e.preventDefault();
    await onFile(imgFile);
  });
}

/* ==================== Deck Content Fingerprint (supports photo-only cards) ==================== */
export function buildDeckFingerprint(deck) {
  const cards = (deck?.cards || []).filter((c) => c && ((c.front || c.image) && (c.back || c.backImage)));
  if (cards.length === 0) return '';
  return cards
    .map((c) => {
      const f = String(c.front || '').trim();
      const b = String(c.back || '').trim();
      const imgTag = c.image ? '[IMG]' : '';
      const bImgTag = c.backImage ? '[BIMG]' : '';
      return `${f}${imgTag}|||${b}${bImgTag}`;
    })
    .sort()
    .join('\n');
}
