import { escapeHtml } from '../math-renderer.js';
import { uid, normalizeCard } from '../store.js';
import {
  attachCompressedImagesToPayload,
  restoreIncomingShareImages,
  resolveIncomingImageRef,
  collectFullBackupImageMap,
  buildDeckFingerprint
} from '../media-utils.js';
import {
  loadSharePrefs,
  saveSharePrefs,
  loadMyShares,
  upsertMyShare,
  removeMyShare,
  buildShareUrl,
  buildSharePayload,
  pingGas,
  publishShare,
  fetchShareById,
  searchPublicShares,
  deleteShare
} from '../share-service.js';
import { downloadTextFile, generateDeckBackupJsonText } from '../backup.js';
import { showAlert, showConfirm, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

function formatDateShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${d.getFullYear()}/${m}/${day}`;
}

export function createShareView(ctx) {
  const shareSelectedIds = new Set();
  let shareVisibility = 'unlisted'; // 'unlisted' | 'public'
  let shareModalTab = 'create';     // 'create' | 'manage'
  let updatingShareEntry = null;    // { id, editKey, ... } when updating an existing share
  let gasRequiresPasscode = false;

  // Incoming share preview state
  let incomingShare = null;         // { id, title, author, updatedAt, payload }
  const incomingSelectedIndexes = new Set();

  let searchDebounce = null;
  let publicSearchItems = [];
  const publicSelectedIds = new Set();
  let publicBulkImporting = false;

  /* ==================== 共有モーダル ==================== */
  function openShareModal(initialDeckIds = null) {
    shareModalTab = 'create';
    updatingShareEntry = null;
    shareSelectedIds.clear();

    const allDecks = ctx.appData.decks || [];
    if (Array.isArray(initialDeckIds) && initialDeckIds.length > 0) {
      initialDeckIds.forEach((id) => shareSelectedIds.add(id));
    } else if (allDecks.length > 0) {
      allDecks.forEach((d) => shareSelectedIds.add(d.id));
    }

    const prefs = loadSharePrefs();
    const authorInput = $('share-author-input');
    if (authorInput) authorInput.value = prefs.author || '';
    const passInput = $('share-passcode-input');
    if (passInput) passInput.value = prefs.passcode || '';

    shareVisibility = 'unlisted';
    syncVisibilityButtons();
    $('share-result-box')?.classList.add('hidden');
    $('share-update-banner')?.classList.add('hidden');
    $('share-modal')?.classList.remove('hidden');

    switchShareTab('create');
    renderShareDeckList();
    autoFillShareTitle();

    // Check if GAS requires passcode in background
    pingGas().then((info) => {
      gasRequiresPasscode = Boolean(info.requiresPasscode);
      $('share-passcode-wrap')?.classList.toggle('hidden', !gasRequiresPasscode);
    }).catch(() => {
      $('share-passcode-wrap')?.classList.add('hidden');
    });
  }

  function closeShareModal() {
    updatingShareEntry = null;
    $('share-modal')?.classList.add('hidden');
  }

  function switchShareTab(tab) {
    shareModalTab = tab;
    $('btn-share-tab-create')?.classList.toggle('active', tab === 'create');
    $('btn-share-tab-manage')?.classList.toggle('active', tab === 'manage');
    $('share-panel-create')?.classList.toggle('hidden', tab !== 'create');
    $('share-panel-manage')?.classList.toggle('hidden', tab !== 'manage');
    if (tab === 'manage') renderMySharesList();
  }

  function syncVisibilityButtons() {
    document.querySelectorAll('.share-vis-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.visibility === shareVisibility);
    });
  }

  function autoFillShareTitle() {
    const input = $('share-title-input');
    if (!input) return;
    if (updatingShareEntry) {
      input.value = updatingShareEntry.title || '';
      return;
    }
    const decks = (ctx.appData.decks || []).filter((d) => shareSelectedIds.has(d.id));
    if (decks.length === 1) {
      input.value = decks[0].title;
    } else if (decks.length > 1) {
      input.value = `${decks[0].title} ほか${decks.length - 1}冊`;
    } else {
      input.value = '';
    }
  }

  function updateShareSelectionSummary() {
    const decks = (ctx.appData.decks || []).filter((d) => shareSelectedIds.has(d.id));
    const totalCards = decks.reduce((s, d) => s + (d.cards?.length || 0), 0);
    const el = $('share-selected-summary');
    if (el) el.textContent = `${decks.length}冊（${totalCards}問）選択中`;

    const pubBtn = $('btn-publish-share');
    if (pubBtn) {
      pubBtn.disabled = decks.length === 0;
      pubBtn.style.opacity = decks.length === 0 ? '0.45' : '1';
      pubBtn.textContent = updatingShareEntry ? '同じURLで上書き更新' : '短縮URLを発行';
    }
  }

  function createDeckCheckRow(deck) {
    const label = document.createElement('label');
    label.className = 'share-check-row';

    const left = document.createElement('span');
    left.className = 'share-check-left';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = shareSelectedIds.has(deck.id);
    cb.addEventListener('change', () => {
      if (cb.checked) shareSelectedIds.add(deck.id);
      else shareSelectedIds.delete(deck.id);
      renderShareDeckList();
      if (!updatingShareEntry) autoFillShareTitle();
    });

    const title = document.createElement('span');
    title.className = 'share-check-title';
    title.textContent = deck.title;

    left.appendChild(cb);
    left.appendChild(title);

    const count = document.createElement('span');
    count.className = 'share-check-count';
    count.textContent = `${deck.cards.length}問`;

    label.appendChild(left);
    label.appendChild(count);
    return label;
  }

  function renderShareDeckList() {
    const container = $('share-deck-list');
    if (!container) return;
    container.innerHTML = '';

    const folders = ctx.appData.folders || [];
    const folderIds = new Set(folders.map((f) => f.id));

    folders.forEach((folder) => {
      const children = ctx.appData.decks.filter((d) => d.folderId === folder.id);
      if (children.length === 0) return;

      const group = document.createElement('div');
      group.className = 'share-folder-group';

      const head = document.createElement('label');
      head.className = 'share-folder-head';

      const headLeft = document.createElement('span');
      headLeft.className = 'share-check-left';

      const folderCb = document.createElement('input');
      folderCb.type = 'checkbox';
      const checkedCount = children.filter((d) => shareSelectedIds.has(d.id)).length;
      folderCb.checked = checkedCount === children.length;
      folderCb.indeterminate = checkedCount > 0 && checkedCount < children.length;
      folderCb.addEventListener('change', () => {
        children.forEach((d) => {
          if (folderCb.checked) shareSelectedIds.add(d.id);
          else shareSelectedIds.delete(d.id);
        });
        renderShareDeckList();
        if (!updatingShareEntry) autoFillShareTitle();
      });

      const fname = document.createElement('span');
      fname.className = 'share-check-title';
      fname.textContent = folder.name;

      headLeft.appendChild(folderCb);
      headLeft.appendChild(fname);

      const fcount = document.createElement('span');
      fcount.className = 'share-check-count';
      fcount.textContent = `${children.length}冊`;

      head.appendChild(headLeft);
      head.appendChild(fcount);

      const childWrap = document.createElement('div');
      childWrap.className = 'share-folder-children';
      children.forEach((deck) => childWrap.appendChild(createDeckCheckRow(deck)));

      group.appendChild(head);
      group.appendChild(childWrap);
      container.appendChild(group);
    });

    const rootDecks = ctx.appData.decks.filter((d) => !d.folderId || !folderIds.has(d.folderId));
    rootDecks.forEach((deck) => container.appendChild(createDeckCheckRow(deck)));

    updateShareSelectionSummary();
  }

  function renderMySharesList() {
    const listEl = $('my-shares-list');
    if (!listEl) return;
    const items = loadMyShares();
    listEl.innerHTML = '';

    if (items.length === 0) {
      listEl.innerHTML = '<div class="cloud-status-msg">この端末から発行した共有URLはありません</div>';
      return;
    }

    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'cloud-item-card';

      const visLabel = item.visibility === 'public' ? '検索に公開' : 'URL限定';
      card.innerHTML = `
        <div class="cloud-item-top">
          <div class="cloud-item-title">${escapeHtml(item.title || '共有単語帳')}</div>
          <span class="vis-pill ${item.visibility === 'public' ? 'public' : ''}">${visLabel}</span>
        </div>
        <div class="cloud-item-meta">
          <span>${item.deckCount || 1}冊 / ${item.cardCount || 0}問</span>
          <span>${formatDateShort(item.updatedAt)}</span>
        </div>
      `;

      const actions = document.createElement('div');
      actions.className = 'cloud-item-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'mini-link-btn';
      copyBtn.textContent = 'URLコピー';
      copyBtn.addEventListener('click', () => copyUrlWithToast(buildShareUrl(item.id)));

      const updateBtn = document.createElement('button');
      updateBtn.type = 'button';
      updateBtn.className = 'mini-link-btn';
      updateBtn.textContent = '上書き更新';
      updateBtn.addEventListener('click', () => {
        updatingShareEntry = item;
        shareVisibility = item.visibility === 'public' ? 'public' : 'unlisted';
        syncVisibilityButtons();
        shareSelectedIds.clear();
        const existingDeckIds = new Set(ctx.appData.decks.map((d) => d.id));
        (item.deckIds || []).forEach((id) => {
          if (existingDeckIds.has(id)) shareSelectedIds.add(id);
        });
        if (shareSelectedIds.size === 0 && ctx.appData.decks.length > 0) {
          shareSelectedIds.add(ctx.appData.decks[0].id);
        }
        const banner = $('share-update-banner');
        if (banner) {
          banner.classList.remove('hidden');
          $('share-update-label').textContent = `上書き対象：${item.title}`;
        }
        $('share-result-box')?.classList.add('hidden');
        switchShareTab('create');
        renderShareDeckList();
        autoFillShareTitle();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-link-btn danger-link';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', async () => {
        const ok = await showConfirm('共有を削除しますか？', `「${item.title}」の共有URLと検索表示が無効になります。`, {
          confirmLabel: '削除',
          danger: true
        });
        if (!ok) return;
        delBtn.disabled = true;
        try {
          await deleteShare(item.id, item.editKey);
          removeMyShare(item.id);
          renderMySharesList();
          showToast('共有を削除しました');
        } catch (err) {
          delBtn.disabled = false;
          // If already deleted remotely, let user remove local record
          const removeLocal = await showConfirm('削除エラー', `${err.message}\nこの端末の履歴から消去しますか？`, {
            confirmLabel: '履歴から消去',
            danger: true
          });
          if (removeLocal) {
            removeMyShare(item.id);
            renderMySharesList();
          }
        }
      });

      actions.appendChild(copyBtn);
      actions.appendChild(updateBtn);
      actions.appendChild(delBtn);
      card.appendChild(actions);
      listEl.appendChild(card);
    });
  }

  async function copyUrlWithToast(url) {
    try {
      await navigator.clipboard.writeText(url);
      showToast('共有URLをコピーしました');
    } catch (_) {
      const inp = $('share-result-url');
      if (inp) {
        inp.focus();
        inp.select();
      }
      showToast('URLを選択してコピーしてください');
    }
  }

  async function handlePublish() {
    const selectedIds = Array.from(shareSelectedIds);
    if (selectedIds.length === 0) return;

    const payload = buildSharePayload(ctx.appData, selectedIds);
    const totalCards = payload.decks.reduce((s, d) => s + d.cards.length, 0);
    if (totalCards === 0) {
      showToast('カードが1問以上ある単語帳を選んでください');
      return;
    }

    const title = ($('share-title-input')?.value || '').trim() || payload.decks[0].title;
    const author = ($('share-author-input')?.value || '').trim();
    const passcode = ($('share-passcode-input')?.value || '').trim();

    saveSharePrefs({ ...loadSharePrefs(), author, passcode });

    const btn = $('btn-publish-share');
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '発行中...';

    try {
      await attachCompressedImagesToPayload(payload, ctx.appData.decks);

      const res = await publishShare({
        payload,
        title,
        author,
        visibility: shareVisibility,
        passcode,
        existingId: updatingShareEntry?.id || '',
        existingEditKey: updatingShareEntry?.editKey || ''
      });

      const shareUrl = buildShareUrl(res.id);
      upsertMyShare({
        id: res.id,
        editKey: res.editKey,
        title,
        visibility: shareVisibility,
        deckIds: selectedIds,
        deckCount: payload.decks.length,
        cardCount: totalCards,
        updatedAt: new Date().toISOString()
      });

      $('share-result-url').value = shareUrl;
      $('share-result-box')?.classList.remove('hidden');
      showToast(res.updated ? '同じURLで最新版に更新しました' : '短縮URLを発行しました');
      copyUrlWithToast(shareUrl);
    } catch (err) {
      await showAlert('共有エラー', err.message || '共有URLの発行に失敗しました');
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
      updateShareSelectionSummary();
    }
  }

  async function handleExportSelectedShareJson() {
    const selectedIds = Array.from(shareSelectedIds);
    if (selectedIds.length === 0) {
      showToast('書き出す単語帳を選択してください');
      return;
    }
    const idSet = new Set(selectedIds);
    const targetDecks = (ctx.appData.decks || []).filter((d) => idSet.has(d.id));
    if (targetDecks.length === 0) return;

    const imgMap = await collectFullBackupImageMap(targetDecks);
    const cleanDecks = targetDecks.map((d) => ({
      id: d.id,
      folderId: d.folderId || '',
      title: d.title,
      cards: (d.cards || []).map((c) => ({
        category: c.category || '一般',
        front: c.front || '',
        back: c.back || '',
        hint: c.hint || '',
        image: c.image || '',
        backImage: c.backImage || ''
      }))
    }));
    const title = ($('share-title-input')?.value || targetDecks[0]?.title || 'share').replace(/[\\/:*?"<>|]/g, '_');
    downloadTextFile(
      generateDeckBackupJsonText(ctx.appData, cleanDecks, imgMap),
      `${title}.json`,
      'application/json;charset=utf-8'
    );
    showToast('写真込みの共有用JSONを保存しました');
  }

  /* ==================== 横断検索モーダル（マイ単語帳 / 公開単語帳） ==================== */
  let searchTab = 'local';
  let localSearchLimit = 60;

  function switchSearchTab(tab) {
    searchTab = tab === 'public' ? 'public' : 'local';
    $('btn-search-tab-local')?.classList.toggle('active', searchTab === 'local');
    $('btn-search-tab-public')?.classList.toggle('active', searchTab === 'public');
    $('search-panel-local')?.classList.toggle('hidden', searchTab !== 'local');
    $('search-panel-public')?.classList.toggle('hidden', searchTab !== 'public');

    if (searchTab === 'local') {
      runLocalSearch($('local-search-input')?.value || '');
      setTimeout(() => $('local-search-input')?.focus(), 40);
    } else {
      runPublicSearch($('public-search-input')?.value || '');
      setTimeout(() => $('public-search-input')?.focus(), 40);
    }
  }

  function runLocalSearch(rawQuery = '') {
    const listEl = $('local-search-list');
    const metaEl = $('local-search-meta');
    if (!listEl) return;

    const query = String(rawQuery || '').trim().toLowerCase();
    const tokens = query.split(/[\s　]+/).filter(Boolean);
    listEl.innerHTML = '';

    if (tokens.length === 0) {
      if (metaEl) metaEl.textContent = '';
      listEl.innerHTML = '<div class="cloud-status-msg">キーワードを入力すると、すべてのマイ単語帳から横断検索できます</div>';
      return;
    }

    const hits = [];
    (ctx.appData.decks || []).forEach((deck) => {
      const deckTitleLower = (deck.title || '').toLowerCase();
      (deck.cards || []).forEach((card) => {
        const hay = `${deckTitleLower}
${card.category || ''}
${card.front || ''}
${card.back || ''}
${card.hint || ''}`.toLowerCase();
        if (tokens.every((tk) => hay.includes(tk))) {
          hits.push({ deck, card });
        }
      });
    });

    if (metaEl) metaEl.textContent = hits.length > 0 ? `${hits.length}件ヒット` : '0件';

    if (hits.length === 0) {
      listEl.innerHTML = '<div class="cloud-status-msg">一致するカードが見つかりませんでした</div>';
      return;
    }

    const slice = hits.slice(0, localSearchLimit);
    const frag = document.createDocumentFragment();
    slice.forEach(({ deck, card }) => {
      const row = document.createElement('div');
      row.className = 'local-search-item';
      row.innerHTML = `
        <div class="local-search-top">
          <span class="local-search-deck">${escapeHtml(deck.title)}</span>
          <span class="local-search-cat">${escapeHtml(card.category || '一般')}</span>
        </div>
        <div class="local-search-q">${escapeHtml(card.front)}</div>
        <div class="local-search-a">${escapeHtml(card.back)}</div>
        <div class="local-search-actions">
          <button type="button" class="mini-link-btn btn-ls-deck">単語帳を開く</button>
          <button type="button" class="mini-link-btn btn-ls-edit">カードを編集</button>
        </div>
      `;
      row.querySelector('.btn-ls-deck')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeSearchModal();
        ctx.openDeckView(deck.id, 'setup');
      });
      row.querySelector('.btn-ls-edit')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeSearchModal();
        ctx.openDeckView(deck.id, 'manage');
        ctx.openCardEditModal(card);
      });
      row.addEventListener('click', () => {
        closeSearchModal();
        ctx.openDeckView(deck.id, 'manage');
        ctx.openCardEditModal(card);
      });
      frag.appendChild(row);
    });
    listEl.appendChild(frag);

    if (hits.length > localSearchLimit) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'outline-full-btn';
      moreBtn.textContent = `さらに表示（残り ${hits.length - localSearchLimit}件）`;
      moreBtn.addEventListener('click', () => {
        localSearchLimit += 60;
        runLocalSearch(rawQuery);
      });
      listEl.appendChild(moreBtn);
    }
  }

  function openSearchModal(initialTab = 'local') {
    localSearchLimit = 60;
    $('search-modal')?.classList.remove('hidden');
    switchSearchTab(initialTab);
  }

  function closeSearchModal() {
    $('search-modal')?.classList.add('hidden');
  }

  async function importPayloadDecks(payload, selectedIndexes = null, { skipExactDuplicates = false } = {}) {
    const allDecks = Array.isArray(payload?.decks) ? payload.decks : [];
    const targetDecks = selectedIndexes
      ? allDecks.filter((_, idx) => selectedIndexes.has(idx))
      : allDecks;

    const imgKeyToLocalRef = await restoreIncomingShareImages(payload?.images);
    const resolveIncomingImg = (val) => resolveIncomingImageRef(val, imgKeyToLocalRef);

    const existingFingerprints = new Set(
      skipExactDuplicates ? (ctx.appData.decks || []).map(buildDeckFingerprint) : []
    );

    const folderIdMap = new Map();
    const usedFolderIds = new Set(targetDecks.map((d) => d.folderId).filter(Boolean));
    (payload?.folders || []).forEach((f) => {
      if (!usedFolderIds.has(f.id)) return;
      const existing = (ctx.appData.folders || []).find((ef) => ef.name === f.name);
      if (existing) {
        folderIdMap.set(f.id, existing.id);
      } else {
        const nf = { id: uid('folder'), name: f.name };
        ctx.appData.folders.push(nf);
        folderIdMap.set(f.id, nf.id);
      }
    });

    const createdDecks = [];
    let skippedCount = 0;

    for (const d of targetDecks) {
      const normalizedCards = [];
      for (const c of (d.cards || [])) {
        if (!c) continue;
        const imgRef = await resolveIncomingImg(c.image);
        const backImgRef = await resolveIncomingImg(c.backImage);
        if ((!c.front && !imgRef) || (!c.back && !backImgRef)) continue;
        normalizedCards.push(normalizeCard({
          category: c.category || '一般',
          front: c.front || '',
          back: c.back || '',
          hint: c.hint || '',
          image: imgRef,
          backImage: backImgRef
        }));
      }
      const candidate = {
        id: uid('deck'),
        folderId: d.folderId ? (folderIdMap.get(d.folderId) || '') : '',
        title: String(d.title || '共有単語帳').trim(),
        cards: normalizedCards
      };
      if (skipExactDuplicates) {
        const fp = buildDeckFingerprint(candidate);
        if (fp && existingFingerprints.has(fp)) {
          skippedCount += 1;
          continue;
        }
        if (fp) existingFingerprints.add(fp);
      }
      ctx.appData.decks.push(candidate);
      createdDecks.push(candidate);
    }

    return { createdDecks, skippedCount };
  }

  function updatePublicSelectionUI() {
    const toolbar = $('public-select-toolbar');
    const summaryEl = $('public-selected-summary');
    const footer = $('public-bulk-footer');
    const importBtn = $('btn-public-bulk-import');

    const visibleIds = new Set(publicSearchItems.map((it) => it.id));
    for (const id of Array.from(publicSelectedIds)) {
      if (!visibleIds.has(id)) publicSelectedIds.delete(id);
    }

    const selectedItems = publicSearchItems.filter((it) => publicSelectedIds.has(it.id));
    const count = selectedItems.length;
    const totalDecks = selectedItems.reduce((s, it) => s + (Number(it.deckCount) || 1), 0);
    const totalCards = selectedItems.reduce((s, it) => s + (Number(it.cardCount) || 0), 0);

    const topBtn = $('btn-public-bulk-import-top');
    if (toolbar) toolbar.classList.toggle('hidden', publicSearchItems.length === 0);
    if (summaryEl) summaryEl.textContent = `${count}件選択中`;
    if (footer) footer.classList.toggle('hidden', count === 0);
    if (topBtn) {
      topBtn.classList.toggle('hidden', count === 0);
      if (!publicBulkImporting) {
        topBtn.disabled = count === 0;
        topBtn.textContent = `${count}件を取り込む`;
      }
    }
    if (importBtn && !publicBulkImporting) {
      importBtn.disabled = count === 0;
      importBtn.textContent = `選択した ${count}件（${totalDecks}冊 / ${totalCards}問）をまとめて取り込む`;
    }
  }

  async function handlePublicBulkImport() {
    if (publicBulkImporting || publicSelectedIds.size === 0) return;
    const ids = publicSearchItems
      .filter((it) => publicSelectedIds.has(it.id))
      .map((it) => it.id);
    if (ids.length === 0) return;

    const btn = $('btn-public-bulk-import');
    const topBtn = $('btn-public-bulk-import-top');
    publicBulkImporting = true;
    if (btn) btn.disabled = true;
    if (topBtn) { topBtn.disabled = true; topBtn.textContent = '取込中...'; }

    let totalCreated = 0;
    let totalSkipped = 0;
    let failCount = 0;

    try {
      for (let i = 0; i < ids.length; i++) {
        if (btn) btn.textContent = `取り込み中 (${i + 1}/${ids.length})...`;
        try {
          const res = await fetchShareById(ids[i]);
          if (res && res.payload && Array.isArray(res.payload.decks)) {
            const { createdDecks, skippedCount } = await importPayloadDecks(res.payload, null, { skipExactDuplicates: true });
            totalCreated += createdDecks.length;
            totalSkipped += skippedCount;
          }
        } catch (err) {
          console.warn('Bulk public import error:', ids[i], err);
          failCount += 1;
        }
      }

      if (totalCreated > 0) {
        ctx.save();
        ctx.showHomeView(null);
      }
      publicSelectedIds.clear();
      closeSearchModal();

      const parts = [];
      if (totalCreated > 0) parts.push(`${totalCreated}冊を取り込みました`);
      if (totalSkipped > 0) parts.push(`重複${totalSkipped}冊スキップ`);
      if (failCount > 0) parts.push(`取得失敗${failCount}件`);
      showToast(parts.length > 0 ? parts.join('（') + (parts.length > 1 ? '）' : '') : '新しく取り込める単語帳はありませんでした');
    } finally {
      publicBulkImporting = false;
      updatePublicSelectionUI();
    }
  }

  async function runPublicSearch(query = '') {
    const listEl = $('public-search-list');
    if (!listEl) return;
    listEl.innerHTML = '<div class="cloud-status-msg">読み込み中...</div>';
    $('public-select-toolbar')?.classList.add('hidden');
    $('public-bulk-footer')?.classList.add('hidden');

    try {
      const items = await searchPublicShares(query, 30);
      publicSearchItems = items;
      listEl.innerHTML = '';
      if (items.length === 0) {
        publicSelectedIds.clear();
        updatePublicSelectionUI();
        listEl.innerHTML = `<div class="cloud-status-msg">${query ? '一致する公開単語帳が見つかりませんでした' : 'まだ公開されている単語帳はありません'}</div>`;
        return;
      }

      items.forEach((item) => {
        const isChecked = publicSelectedIds.has(item.id);
        const card = document.createElement('div');
        card.className = 'cloud-item-card public-pick-card' + (isChecked ? ' is-selected' : '');

        const metaParts = [`${item.deckCount}冊 / ${item.cardCount}問`];
        if (item.author) metaParts.push(`by ${item.author}`);
        if (item.updatedAt) metaParts.push(formatDateShort(item.updatedAt));

        card.innerHTML = `
          <div class="cloud-item-top public-pick-top">
            <input type="checkbox" class="public-pick-chk" ${isChecked ? 'checked' : ''} aria-label="選択">
            <div class="cloud-item-title">${escapeHtml(item.title)}</div>
          </div>
          <div class="cloud-item-meta">${metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>
          ${item.categories ? `<div class="cloud-item-cats">${escapeHtml(item.categories)}</div>` : ''}
        `;

        const chk = card.querySelector('.public-pick-chk');
        const togglePick = (nextState) => {
          const checked = typeof nextState === 'boolean' ? nextState : !publicSelectedIds.has(item.id);
          if (checked) publicSelectedIds.add(item.id);
          else publicSelectedIds.delete(item.id);
          if (chk) chk.checked = checked;
          card.classList.toggle('is-selected', checked);
          updatePublicSelectionUI();
        };

        chk?.addEventListener('click', (e) => e.stopPropagation());
        chk?.addEventListener('change', (e) => {
          ctx.haptic(6);
          togglePick(e.target.checked);
        });
        card.addEventListener('click', () => {
          ctx.haptic(6);
          togglePick();
        });

        const actions = document.createElement('div');
        actions.className = 'cloud-item-actions';

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'mini-link-btn';
        openBtn.textContent = '内容を見る';
        openBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeSearchModal();
          openIncomingShare(item.id, false);
        });

        actions.appendChild(openBtn);
        card.appendChild(actions);
        listEl.appendChild(card);
      });

      updatePublicSelectionUI();
    } catch (err) {
      publicSearchItems = [];
      publicSelectedIds.clear();
      updatePublicSelectionUI();
      listEl.innerHTML = `<div class="cloud-status-msg">${escapeHtml(err.message || '検索に失敗しました')}</div>`;
    }
  }

  /* ==================== 共有受取プレビューモーダル ==================== */
  async function openIncomingShare(shareId, cleanUrlParam = true) {
    if (!shareId) return;
    if (cleanUrlParam) {
      try {
        const u = new URL(window.location.href);
        u.searchParams.delete('share');
        window.history.replaceState({}, '', u.pathname + u.search + u.hash);
      } catch (_) {}
    }

    const modal = $('import-share-modal');
    const listEl = $('import-share-deck-list');
    const titleEl = $('import-share-title');
    const metaEl = $('import-share-meta');
    const confirmBtn = $('btn-confirm-import-share');

    incomingShare = null;
    incomingSelectedIndexes.clear();

    if (titleEl) titleEl.textContent = '共有データを読み込み中...';
    if (metaEl) metaEl.textContent = '';
    if (listEl) listEl.innerHTML = '<div class="cloud-status-msg">読み込み中...</div>';
    if (confirmBtn) confirmBtn.disabled = true;
    modal?.classList.remove('hidden');

    try {
      const res = await fetchShareById(shareId);
      const payload = res.payload;
      if (!payload || !Array.isArray(payload.decks) || payload.decks.length === 0) {
        throw new Error('取り込める単語帳がありません');
      }

      incomingShare = res;
      payload.decks.forEach((_, idx) => incomingSelectedIndexes.add(idx));

      if (titleEl) titleEl.textContent = res.title || payload.decks[0].title;
      const metaParts = [];
      if (res.author) metaParts.push(`作成者: ${res.author}`);
      if (res.updatedAt) metaParts.push(`更新: ${formatDateShort(res.updatedAt)}`);
      if (metaEl) metaEl.textContent = metaParts.join(' / ');

      renderIncomingDeckList();
    } catch (err) {
      closeImportShareModal();
      await showAlert('共有リンクを開けませんでした', err.message || 'URLが無効か削除されています');
    }
  }

  function closeImportShareModal() {
    incomingShare = null;
    $('import-share-modal')?.classList.add('hidden');
  }

  function renderIncomingDeckList() {
    const listEl = $('import-share-deck-list');
    const confirmBtn = $('btn-confirm-import-share');
    if (!listEl || !incomingShare) return;

    const decks = incomingShare.payload.decks || [];
    const folderNameById = new Map((incomingShare.payload.folders || []).map((f) => [f.id, f.name]));
    listEl.innerHTML = '';

    decks.forEach((deck, idx) => {
      const label = document.createElement('label');
      label.className = 'share-check-row';

      const left = document.createElement('span');
      left.className = 'share-check-left';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = incomingSelectedIndexes.has(idx);
      cb.addEventListener('change', () => {
        if (cb.checked) incomingSelectedIndexes.add(idx);
        else incomingSelectedIndexes.delete(idx);
        updateIncomingButton();
      });

      const fName = deck.folderId ? folderNameById.get(deck.folderId) : '';
      const title = document.createElement('span');
      title.className = 'share-check-title';
      title.textContent = fName ? `[${fName}] ${deck.title}` : deck.title;

      left.appendChild(cb);
      left.appendChild(title);

      const count = document.createElement('span');
      count.className = 'share-check-count';
      count.textContent = `${(deck.cards || []).length}問`;

      label.appendChild(left);
      label.appendChild(count);
      listEl.appendChild(label);
    });

    updateIncomingButton();
    if (confirmBtn) confirmBtn.disabled = incomingSelectedIndexes.size === 0;
  }

  function updateIncomingButton() {
    const btn = $('btn-confirm-import-share');
    if (!btn || !incomingShare) return;
    const decks = incomingShare.payload.decks || [];
    let count = 0;
    let cards = 0;
    incomingSelectedIndexes.forEach((idx) => {
      const d = decks[idx];
      if (d) {
        count += 1;
        cards += (d.cards || []).length;
      }
    });
    btn.disabled = count === 0;
    btn.style.opacity = count === 0 ? '0.45' : '1';
    btn.textContent = count > 0 ? `${count}冊（${cards}問）を取り込む` : '単語帳を選択してください';
  }

  async function confirmIncomingImport() {
    if (!incomingShare || incomingSelectedIndexes.size === 0) return;
    const { createdDecks } = await importPayloadDecks(incomingShare.payload, incomingSelectedIndexes, { skipExactDuplicates: false });

    ctx.save();
    closeImportShareModal();

    if (createdDecks.length === 1) {
      ctx.openDeckView(createdDecks[0].id, 'setup');
      showToast(`「${createdDecks[0].title}」を取り込みました`);
    } else {
      ctx.showHomeView(null);
      showToast(`${createdDecks.length}冊の単語帳を取り込みました`);
    }
  }

  function bindEvents() {
    $('btn-open-share')?.addEventListener('click', () => openShareModal(null));
    $('btn-share-close')?.addEventListener('click', closeShareModal);
    $('share-modal')?.addEventListener('click', (e) => {
      if (e.target === $('share-modal')) closeShareModal();
    });

    $('btn-share-tab-create')?.addEventListener('click', () => switchShareTab('create'));
    $('btn-share-tab-manage')?.addEventListener('click', () => switchShareTab('manage'));

    $('btn-share-select-all')?.addEventListener('click', () => {
      ctx.appData.decks.forEach((d) => shareSelectedIds.add(d.id));
      renderShareDeckList();
      if (!updatingShareEntry) autoFillShareTitle();
    });

    $('btn-share-clear-all')?.addEventListener('click', () => {
      shareSelectedIds.clear();
      renderShareDeckList();
      if (!updatingShareEntry) autoFillShareTitle();
    });

    document.querySelectorAll('.share-vis-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        shareVisibility = btn.dataset.visibility;
        syncVisibilityButtons();
      });
    });

    $('btn-share-cancel-update')?.addEventListener('click', () => {
      updatingShareEntry = null;
      $('share-update-banner')?.classList.add('hidden');
      autoFillShareTitle();
      updateShareSelectionSummary();
    });

    $('btn-publish-share')?.addEventListener('click', handlePublish);
    $('btn-copy-share-url')?.addEventListener('click', () => {
      const url = $('share-result-url')?.value;
      if (url) copyUrlWithToast(url);
    });
    $('btn-share-export-json')?.addEventListener('click', handleExportSelectedShareJson);

    // Search modal (Local + Public)
    $('btn-open-search')?.addEventListener('click', () => openSearchModal('local'));
    $('btn-search-close')?.addEventListener('click', closeSearchModal);
    $('search-modal')?.addEventListener('click', (e) => {
      if (e.target === $('search-modal')) closeSearchModal();
    });
    $('btn-search-tab-local')?.addEventListener('click', () => switchSearchTab('local'));
    $('btn-search-tab-public')?.addEventListener('click', () => switchSearchTab('public'));
    $('local-search-input')?.addEventListener('input', (e) => {
      localSearchLimit = 60;
      runLocalSearch(e.target.value);
    });

    $('btn-public-search-go')?.addEventListener('click', () => {
      runPublicSearch($('public-search-input')?.value || '');
    });

    $('btn-public-select-all')?.addEventListener('click', () => {
      publicSearchItems.forEach((it) => publicSelectedIds.add(it.id));
      document.querySelectorAll('#public-search-list .public-pick-card').forEach((el) => {
        el.classList.add('is-selected');
        const cb = el.querySelector('.public-pick-chk');
        if (cb) cb.checked = true;
      });
      ctx.haptic(8);
      updatePublicSelectionUI();
    });

    $('btn-public-clear-all')?.addEventListener('click', () => {
      publicSelectedIds.clear();
      document.querySelectorAll('#public-search-list .public-pick-card').forEach((el) => {
        el.classList.remove('is-selected');
        const cb = el.querySelector('.public-pick-chk');
        if (cb) cb.checked = false;
      });
      updatePublicSelectionUI();
    });

    $('btn-public-bulk-import')?.addEventListener('click', handlePublicBulkImport);
    $('btn-public-bulk-import-top')?.addEventListener('click', handlePublicBulkImport);

    $('public-search-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runPublicSearch(e.target.value);
      }
    });

    $('public-search-input')?.addEventListener('input', (e) => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => runPublicSearch(e.target.value), 420);
    });

    // Import preview modal
    $('btn-import-share-close')?.addEventListener('click', closeImportShareModal);
    $('btn-cancel-import-share')?.addEventListener('click', closeImportShareModal);
    $('import-share-modal')?.addEventListener('click', (e) => {
      if (e.target === $('import-share-modal')) closeImportShareModal();
    });
    $('btn-confirm-import-share')?.addEventListener('click', confirmIncomingImport);
  }

  return {
    openShareModal,
    closeShareModal,
    openSearchModal,
    closeSearchModal,
    openIncomingShare,
    closeImportShareModal,
    bindEvents
  };
}
