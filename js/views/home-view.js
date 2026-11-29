import { ICONS } from '../icons.js';
import { escapeHtml } from '../math-renderer.js';
import { uid } from '../store.js';
import { getFilteredCards, clearAllSavedSessionsForDeck } from '../study-engine.js';
import {
  downloadTextFile,
  generateFullBackupCsvText,
  generateFullBackupJsonText
} from '../backup.js';
import { exportImageMap, getImageUrl } from '../image-db.js';
import { showPrompt, showConfirm, showChoiceDialog, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

export function createHomeView(ctx) {
  let movingDeckId = null;
  let draggingDeckId = null;
  const dedupeSelectedIds = new Set();
  const folderTestCfg = {
    folderId: null,
    count: '20',
    format: 'flip',
    grading: 'instant',
    filterFavorites: false,
    filterWrong: false,
    filterUnstudied: false,
    timer: false
  };
  let suppressCardClickUntil = 0;

  // Touch drag state
  let touchDrag = null;

  function getFolderById(folderId) {
    if (!folderId) return null;
    return (ctx.appData.folders || []).find((f) => f.id === folderId) || null;
  }

  function moveDeckToFolder(deckId, targetFolderId) {
    const deck = ctx.appData.decks.find((d) => d.id === deckId);
    if (!deck) return false;
    const normalizedTarget = targetFolderId && getFolderById(targetFolderId) ? targetFolderId : '';
    const currentFid = deck.folderId && getFolderById(deck.folderId) ? deck.folderId : '';
    if (currentFid === normalizedTarget) return false;

    deck.folderId = normalizedTarget;
    ctx.save();
    ctx.haptic(14);
    render();
    if (normalizedTarget) {
      const folder = getFolderById(normalizedTarget);
      showToast(`「${deck.title}」を「${folder?.name || 'フォルダ'}」へ移動しました`);
    } else {
      showToast(`「${deck.title}」をマイ単語帳トップへ移動しました`);
    }
    return true;
  }

  function clearAllDropHighlights() {
    document.querySelectorAll('.drop-target-hover').forEach((el) => el.classList.remove('drop-target-hover'));
    $('view-home')?.classList.remove('drag-active');
    document.querySelectorAll('.deck-card.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  }

  function cleanupTouchDrag() {
    if (!touchDrag) return;
    clearTimeout(touchDrag.timer);
    if (touchDrag.ghost && touchDrag.ghost.parentNode) {
      touchDrag.ghost.parentNode.removeChild(touchDrag.ghost);
    }
    clearAllDropHighlights();
    touchDrag = null;
  }

  function findDropTargetAtPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    const folderEl = el.closest('.folder-card[data-folder-id]');
    if (folderEl) {
      return { el: folderEl, folderId: folderEl.dataset.folderId };
    }
    const navBar = el.closest('#folder-nav-bar');
    if (navBar && !navBar.classList.contains('hidden')) {
      return { el: navBar, folderId: '' };
    }
    return null;
  }

  function startTouchDrag(cardEl, deck, clientX, clientY) {
    if (!touchDrag) return;
    touchDrag.active = true;
    draggingDeckId = deck.id;
    ctx.haptic(18);

    cardEl.classList.add('is-dragging');
    $('view-home')?.classList.add('drag-active');

    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.textContent = deck.title;
    ghost.style.left = `${clientX}px`;
    ghost.style.top = `${clientY}px`;
    document.body.appendChild(ghost);
    touchDrag.ghost = ghost;
  }

  function bindTouchDragEvents(cardEl, deck) {
    const handle = cardEl.querySelector('.deck-drag-handle');

    const onStart = (e, immediate) => {
      if (e.touches.length !== 1) return;
      if (!immediate && e.target.closest('button')) return;
      const t = e.touches[0];
      cleanupTouchDrag();
      touchDrag = {
        deck,
        cardEl,
        startX: t.clientX,
        startY: t.clientY,
        active: false,
        ghost: null,
        timer: null,
        lastTarget: null
      };

      if (immediate) {
        startTouchDrag(cardEl, deck, t.clientX, t.clientY);
      } else {
        touchDrag.timer = setTimeout(() => {
          if (touchDrag && !touchDrag.active) {
            startTouchDrag(cardEl, deck, touchDrag.startX, touchDrag.startY);
          }
        }, 350);
      }
    };

    handle?.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      onStart(e, true);
    }, { passive: true });

    cardEl.addEventListener('touchstart', (e) => {
      if (e.target.closest('.deck-drag-handle')) return;
      onStart(e, false);
    }, { passive: true });

    cardEl.addEventListener('touchmove', (e) => {
      if (!touchDrag || e.touches.length !== 1) return;
      const t = e.touches[0];
      if (!touchDrag.active) {
        if (Math.hypot(t.clientX - touchDrag.startX, t.clientY - touchDrag.startY) > 10) {
          cleanupTouchDrag();
        }
        return;
      }
      e.preventDefault();
      if (touchDrag.ghost) {
        touchDrag.ghost.style.left = `${t.clientX}px`;
        touchDrag.ghost.style.top = `${t.clientY}px`;
      }
      document.querySelectorAll('.drop-target-hover').forEach((el) => el.classList.remove('drop-target-hover'));
      const hit = findDropTargetAtPoint(t.clientX, t.clientY);
      touchDrag.lastTarget = hit;
      if (hit) hit.el.classList.add('drop-target-hover');
    }, { passive: false });

    const onEnd = () => {
      if (!touchDrag) return;
      const wasActive = touchDrag.active;
      const target = touchDrag.lastTarget;
      const did = touchDrag.deck.id;
      cleanupTouchDrag();
      draggingDeckId = null;
      if (wasActive) {
        suppressCardClickUntil = Date.now() + 350;
        if (target) {
          moveDeckToFolder(did, target.folderId);
        }
      }
    };

    cardEl.addEventListener('touchend', onEnd);
    cardEl.addEventListener('touchcancel', onEnd);
  }

  function createDeckCardElement(deck, canDrag = false) {
    const total = deck.cards.length;
    const mastered = deck.cards.filter((c) => c.correctCount > 0 && c.correctCount >= c.wrongCount).length;
    const weak = deck.cards.filter((c) => c.wrongCount > c.correctCount || c.pinned).length;
    const pct = total > 0 ? Math.round((mastered / total) * 100) : 0;

    const cardEl = document.createElement('div');
    cardEl.className = 'deck-card' + (canDrag ? ' draggable-enabled' : '');
    cardEl.setAttribute('draggable', canDrag ? 'true' : 'false');
    cardEl.dataset.deckId = deck.id;
    cardEl.innerHTML = `
      <div class="deck-card-top">
        <div class="deck-card-title-wrap">
          ${canDrag ? '<span class="deck-drag-handle" title="ドラッグしてフォルダ移動" aria-hidden="true">⋮⋮</span>' : ''}
          <div class="deck-card-title">${escapeHtml(deck.title)}</div>
        </div>
        <div class="deck-card-right-tools">
          <span class="deck-card-count">${total}問</span>
          <button type="button" class="deck-tool-btn deck-move-btn" title="フォルダ移動" aria-label="フォルダ移動">${ICONS.folder}</button>
          <button type="button" class="deck-play-btn" title="すぐ学習" aria-label="すぐ学習">${ICONS.play}</button>
        </div>
      </div>
      <div class="progress-slim">
        <div class="progress-slim-fill" style="width: ${pct}%;"></div>
      </div>
      <div class="deck-card-footer">
        <span>定着 ${pct}%（${mastered}/${total}）</span>
        <span>苦手・★ ${weak}</span>
      </div>
    `;

    if (canDrag) {
      // Desktop HTML5 Drag & Drop
      cardEl.addEventListener('dragstart', (e) => {
        draggingDeckId = deck.id;
        cardEl.classList.add('is-dragging');
        $('view-home')?.classList.add('drag-active');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', deck.id);
        }
      });

      cardEl.addEventListener('dragend', () => {
        draggingDeckId = null;
        clearAllDropHighlights();
        suppressCardClickUntil = Date.now() + 200;
      });

      cardEl.addEventListener('contextmenu', (e) => {
        if (touchDrag && (touchDrag.active || touchDrag.timer)) {
          e.preventDefault();
        }
      });

      // Touch Drag & Drop (handle immediate or card long-press)
      bindTouchDragEvents(cardEl, deck);
    }

    cardEl.querySelector('.deck-move-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.haptic(10);
      openFolderMoveModal(deck.id);
    });

    cardEl.querySelector('.deck-play-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.haptic(12);
      if (deck.cards.length === 0) {
        ctx.openDeckView(deck.id, 'manage');
        showToast('まずはカードを追加してください');
        return;
      }
      ctx.quickStartDeck(deck.id);
    });

    cardEl.addEventListener('click', () => {
      if (Date.now() < suppressCardClickUntil) return;
      ctx.haptic(8);
      ctx.openDeckView(deck.id);
    });

    return cardEl;
  }

  function render() {
    const folderList = $('home-folder-list');
    const deckList = $('home-deck-list');
    const heroEl = $('home-hero');
    const folderNav = $('folder-nav-bar');
    const newFolderBtn = $('btn-new-folder');
    const createRow = $('home-create-row');
    if (!folderList || !deckList) return;
    updateDedupeBadge();

    folderList.innerHTML = '';
    deckList.innerHTML = '';

    const activeFolder = getFolderById(ctx.state.currentFolderId);

    if (activeFolder) {
      heroEl?.classList.add('hidden');
      folderNav?.classList.remove('hidden');
      folderList.classList.add('hidden');
      newFolderBtn?.classList.add('hidden');
      createRow?.classList.add('single');
      $('current-folder-title').textContent = activeFolder.name;

      const decksInFolder = ctx.appData.decks.filter((d) => d.folderId === activeFolder.id);
      const totalFolderCards = decksInFolder.reduce((s, d) => s + d.cards.length, 0);
      const crossBtn = $('btn-folder-cross-test');
      if (crossBtn) {
        crossBtn.classList.toggle('hidden', totalFolderCards === 0);
        const cntSpan = $('folder-cross-test-count');
        if (cntSpan) cntSpan.textContent = `${totalFolderCards}問`;
      }
      if (decksInFolder.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-folder-box';
        empty.textContent = 'このフォルダにはまだ単語帳がありません';
        deckList.appendChild(empty);
      } else {
        decksInFolder.forEach((deck) => deckList.appendChild(createDeckCardElement(deck, true)));
      }
    } else {
      heroEl?.classList.remove('hidden');
      folderNav?.classList.add('hidden');
      $('btn-folder-cross-test')?.classList.add('hidden');
      newFolderBtn?.classList.remove('hidden');
      createRow?.classList.remove('single');

      const folders = ctx.appData.folders || [];
      if (folders.length > 0) {
        folderList.classList.remove('hidden');
        folders.forEach((folder) => {
          const childDecks = ctx.appData.decks.filter((d) => d.folderId === folder.id);
          const totalCards = childDecks.reduce((sum, d) => sum + d.cards.length, 0);

          const fEl = document.createElement('div');
          fEl.className = 'folder-card';
          fEl.dataset.folderId = folder.id;
          fEl.innerHTML = `
            <div class="folder-card-left">
              <div class="folder-icon-box">${ICONS.folder}</div>
              <div class="folder-card-info">
                <div class="folder-card-title">${escapeHtml(folder.name)}</div>
                <div class="folder-card-meta">${totalCards}問</div>
              </div>
            </div>
            <div class="folder-card-right">
              <span class="folder-deck-badge">${childDecks.length}冊</span>
              ${ICONS.chevronRight}
            </div>
          `;

          // Drop target for PC Drag & Drop
          fEl.addEventListener('dragover', (e) => {
            if (!draggingDeckId) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            fEl.classList.add('drop-target-hover');
          });
          fEl.addEventListener('dragleave', (e) => {
            if (!fEl.contains(e.relatedTarget)) {
              fEl.classList.remove('drop-target-hover');
            }
          });
          fEl.addEventListener('drop', (e) => {
            e.preventDefault();
            const did = draggingDeckId || e.dataTransfer?.getData('text/plain');
            clearAllDropHighlights();
            draggingDeckId = null;
            if (did) moveDeckToFolder(did, folder.id);
          });

          fEl.addEventListener('click', () => {
            ctx.haptic(8);
            show(folder.id);
          });
          folderList.appendChild(fEl);
        });
      } else {
        folderList.classList.add('hidden');
      }

      const rootDecks = ctx.appData.decks.filter((d) => !d.folderId || !getFolderById(d.folderId));
      rootDecks.forEach((deck) => deckList.appendChild(createDeckCardElement(deck, folders.length > 0)));
    }
  }

  function show(folderId = ctx.state.currentFolderId) {
    ctx.state.currentFolderId = folderId && getFolderById(folderId) ? folderId : null;
    $('view-study')?.classList.add('hidden');
    $('view-deck')?.classList.add('hidden');
    $('view-home')?.classList.remove('hidden');
    render();
  }

  function openFolderMoveModal(deckId) {
    const deck = ctx.appData.decks.find((d) => d.id === deckId);
    if (!deck) return;
    movingDeckId = deck.id;
    $('move-modal-deck-name').textContent = `対象：${deck.title}`;
    renderFolderMoveChoices(deck);
    $('folder-move-modal').classList.remove('hidden');
  }

  function closeFolderMoveModal() {
    movingDeckId = null;
    $('folder-move-modal')?.classList.add('hidden');
  }

  function renderFolderMoveChoices(deck) {
    const list = $('folder-move-list');
    if (!list) return;
    list.innerHTML = '';

    const currentFid = deck.folderId && getFolderById(deck.folderId) ? deck.folderId : '';

    const addRow = (fid, label, isSelected) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-choice-item' + (isSelected ? ' active' : '');
      btn.innerHTML = `<span>${escapeHtml(label)}</span><span>${isSelected ? ICONS.check : ''}</span>`;
      btn.addEventListener('click', () => {
        deck.folderId = fid;
        ctx.save();
        ctx.haptic(10);
        closeFolderMoveModal();
        if (!$('view-home').classList.contains('hidden')) render();
        showToast('フォルダを移動しました');
      });
      list.appendChild(btn);
    };

    addRow('', 'フォルダなし（トップ一覧）', currentFid === '');
    (ctx.appData.folders || []).forEach((f) => {
      addRow(f.id, f.name, currentFid === f.id);
    });
  }

  /* ==================== 重複単語帳の検出・削除 ==================== */
  function getDeckCardFingerprint(deck) {
    const cards = (deck?.cards || []).filter((c) => c && c.front && c.back);
    if (cards.length === 0) return '';
    return cards
      .map((c) => `${String(c.front).trim()}|||${String(c.back).trim()}`)
      .sort()
      .join('\n');
  }

  function getDeckStudyCount(deck) {
    return (deck?.cards || []).reduce(
      (sum, c) => sum + Number(c.correctCount || 0) + Number(c.wrongCount || 0),
      0
    );
  }

  function getDeckKeepScore(deck) {
    const studied = getDeckStudyCount(deck);
    const pins = (deck?.cards || []).filter((c) => c.pinned).length;
    return studied * 10000 + pins * 500 + (deck?.cards?.length || 0) * 10 + (deck?.folderId ? 1 : 0);
  }

  function findDuplicateDeckGroups() {
    const decks = ctx.appData.decks || [];
    if (decks.length < 2) return [];

    const n = decks.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const fps = decks.map(getDeckCardFingerprint);
    const normTitles = decks.map((d) => String(d.title || '').trim().toLowerCase());

    const byFp = new Map();
    const byTitle = new Map();
    for (let i = 0; i < n; i++) {
      if (fps[i]) {
        if (byFp.has(fps[i])) union(i, byFp.get(fps[i]));
        else byFp.set(fps[i], i);
      }
      if (normTitles[i]) {
        if (byTitle.has(normTitles[i])) union(i, byTitle.get(normTitles[i]));
        else byTitle.set(normTitles[i], i);
      }
    }

    const clusters = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (!clusters.has(r)) clusters.set(r, []);
      clusters.get(r).push({ deck: decks[i], index: i, fp: fps[i], normTitle: normTitles[i] });
    }

    const groups = [];
    clusters.forEach((items) => {
      if (items.length < 2) return;
      items.sort((a, b) => {
        const diff = getDeckKeepScore(b.deck) - getDeckKeepScore(a.deck);
        return diff !== 0 ? diff : a.index - b.index;
      });
      const keep = items[0];
      const dupes = items.slice(1).map((it) => {
        const isExact = (it.fp !== '' && it.fp === keep.fp)
          || (it.deck.cards.length === 0 && keep.deck.cards.length === 0 && it.normTitle === keep.normTitle);
        return { ...it, isExact };
      });
      groups.push({ keep, dupes });
    });

    return groups;
  }

  function updateDedupeBadge() {
    const btn = $('btn-home-dedupe');
    const badge = $('home-dedupe-badge');
    if (!btn || !badge) return;
    const groups = findDuplicateDeckGroups();
    const totalDupes = groups.reduce((s, g) => s + g.dupes.length, 0);
    badge.textContent = `${totalDupes}件`;
    badge.classList.toggle('hidden', totalDupes === 0);
    btn.classList.toggle('has-dupes', totalDupes > 0);
  }

  function updateDedupeDeleteButton() {
    const delBtn = $('btn-dedupe-delete');
    if (!delBtn) return;
    const cnt = dedupeSelectedIds.size;
    delBtn.disabled = cnt === 0;
    delBtn.textContent = cnt > 0 ? `選択した ${cnt}冊を削除` : '削除する単語帳を選択';
  }

  function renderDedupeModal() {
    const listEl = $('dedupe-group-list');
    const summaryEl = $('dedupe-summary');
    if (!listEl) return;

    const groups = findDuplicateDeckGroups();
    const validDupeIds = new Set();
    groups.forEach((g) => g.dupes.forEach((d) => validDupeIds.add(d.deck.id)));
    for (const id of Array.from(dedupeSelectedIds)) {
      if (!validDupeIds.has(id)) dedupeSelectedIds.delete(id);
    }

    const exactCount = groups.reduce((s, g) => s + g.dupes.filter((d) => d.isExact).length, 0);
    const totalCount = groups.reduce((s, g) => s + g.dupes.length, 0);

    if (summaryEl) {
      summaryEl.textContent = totalCount > 0
        ? `${groups.length}グループ（計${totalCount}冊の重複候補 / 完全一致 ${exactCount}冊を自動選択）`
        : '重複している単語帳はありません';
    }

    listEl.innerHTML = '';
    if (groups.length === 0) {
      listEl.innerHTML = '<div class="cloud-status-msg">重複している単語帳はありません</div>';
      updateDedupeDeleteButton();
      return;
    }

    const formatDeckMeta = (deck) => {
      const parts = [`${deck.cards.length}問`];
      const studied = getDeckStudyCount(deck);
      if (studied > 0) parts.push(`学習${studied}回`);
      if (deck.folderId) {
        const f = getFolderById(deck.folderId);
        if (f) parts.push(`📁 ${f.name}`);
      }
      return parts.join('・');
    };

    groups.forEach((g) => {
      const box = document.createElement('div');
      box.className = 'dedupe-group-card';

      const keepRow = document.createElement('div');
      keepRow.className = 'dedupe-row is-keep';
      keepRow.innerHTML = `
        <span class="dedupe-tag keep">残す</span>
        <div class="dedupe-row-info">
          <div class="dedupe-row-title">${escapeHtml(g.keep.deck.title)}</div>
          <div class="dedupe-row-meta">${escapeHtml(formatDeckMeta(g.keep.deck))}</div>
        </div>
      `;
      box.appendChild(keepRow);

      g.dupes.forEach((d) => {
        const checked = dedupeSelectedIds.has(d.deck.id);
        const row = document.createElement('label');
        row.className = 'dedupe-row is-dupe' + (checked ? ' is-checked' : '');
        row.innerHTML = `
          <input type="checkbox" class="dedupe-chk" ${checked ? 'checked' : ''}>
          <div class="dedupe-row-info">
            <div class="dedupe-row-title">${escapeHtml(d.deck.title)}</div>
            <div class="dedupe-row-meta">${escapeHtml(formatDeckMeta(d.deck))}</div>
          </div>
          <span class="dedupe-tag ${d.isExact ? 'exact' : 'title'}">${d.isExact ? '完全一致' : '同名・内容違い'}</span>
        `;
        const cb = row.querySelector('.dedupe-chk');
        cb?.addEventListener('change', (e) => {
          if (e.target.checked) dedupeSelectedIds.add(d.deck.id);
          else dedupeSelectedIds.delete(d.deck.id);
          row.classList.toggle('is-checked', e.target.checked);
          ctx.haptic(6);
          updateDedupeDeleteButton();
        });
        box.appendChild(row);
      });

      listEl.appendChild(box);
    });

    updateDedupeDeleteButton();
  }

  function openDedupeModal() {
    const groups = findDuplicateDeckGroups();
    if (groups.length === 0) {
      showToast('重複している単語帳はありません');
      return;
    }
    dedupeSelectedIds.clear();
    groups.forEach((g) => {
      g.dupes.forEach((d) => {
        if (d.isExact) dedupeSelectedIds.add(d.deck.id);
      });
    });
    renderDedupeModal();
    $('dedupe-modal')?.classList.remove('hidden');
  }

  function closeDedupeModal() {
    $('dedupe-modal')?.classList.add('hidden');
  }

  function executeDedupeDelete() {
    if (dedupeSelectedIds.size === 0) return;
    const removedEntries = [];
    const prevActiveId = ctx.appData.activeDeckId;

    (ctx.appData.decks || []).forEach((d, idx) => {
      if (dedupeSelectedIds.has(d.id)) {
        removedEntries.push({ idx, deck: d });
      }
    });
    if (removedEntries.length === 0) return;

    const removeSet = new Set(removedEntries.map((r) => r.deck.id));
    ctx.appData.decks = ctx.appData.decks.filter((d) => !removeSet.has(d.id));
    removedEntries.forEach(({ deck }) => clearAllSavedSessionsForDeck(ctx.appData, deck.id));

    if (removeSet.has(ctx.appData.activeDeckId) && ctx.appData.decks.length > 0) {
      ctx.appData.activeDeckId = ctx.appData.decks[0].id;
    }

    dedupeSelectedIds.clear();
    ctx.save();
    closeDedupeModal();
    render();
    ctx.haptic(14);

    showToast(`${removedEntries.length}冊の重複単語帳を削除しました`, {
      actionLabel: '元に戻す',
      duration: 5000,
      onAction: () => {
        removedEntries.forEach(({ idx, deck }) => {
          ctx.appData.decks.splice(Math.min(idx, ctx.appData.decks.length), 0, deck);
        });
        if (prevActiveId && ctx.appData.decks.some((d) => d.id === prevActiveId)) {
          ctx.appData.activeDeckId = prevActiveId;
        }
        ctx.save();
        render();
      }
    });
  }

  function buildFolderVirtualDeck(folderId) {
    const folder = getFolderById(folderId);
    if (!folder) return null;
    const childDecks = ctx.appData.decks.filter((d) => d.folderId === folder.id);
    const allCards = [];
    childDecks.forEach((d) => {
      (d.cards || []).forEach((c) => allCards.push(c));
    });
    return {
      id: `__folder_${folder.id}`,
      folderId: folder.id,
      title: `${folder.name}（横断テスト）`,
      cards: allCards
    };
  }

  function syncFolderTestModalUI() {
    const vDeck = buildFolderVirtualDeck(folderTestCfg.folderId);
    const presets = ['10', '20', '50', 'ALL'];
    const isPreset = presets.includes(String(folderTestCfg.count));

    document.querySelectorAll('.ft-count-btn').forEach((b) => {
      b.classList.toggle('active', isPreset && b.dataset.ftCount === String(folderTestCfg.count));
    });
    const customInp = $('input-ft-custom-count');
    if (customInp && document.activeElement !== customInp) {
      customInp.value = isPreset ? '' : String(folderTestCfg.count);
    }
    document.querySelectorAll('.ft-fmt-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.ftFmt === folderTestCfg.format);
    });
    document.querySelectorAll('.ft-grading-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.ftGrading === folderTestCfg.grading);
    });
    if ($('opt-ft-fav')) $('opt-ft-fav').checked = Boolean(folderTestCfg.filterFavorites);
    if ($('opt-ft-wrong')) $('opt-ft-wrong').checked = Boolean(folderTestCfg.filterWrong);
    if ($('opt-ft-unstudied')) $('opt-ft-unstudied').checked = Boolean(folderTestCfg.filterUnstudied);
    if ($('opt-ft-timer')) $('opt-ft-timer').checked = Boolean(folderTestCfg.timer);

    const pool = vDeck
      ? getFilteredCards(vDeck, {
          category: 'ALL',
          studyType: 'test',
          filterFavorites: folderTestCfg.filterFavorites,
          filterWrong: folderTestCfg.filterWrong,
          filterUnstudied: folderTestCfg.filterUnstudied
        })
      : [];
    const targetCount = folderTestCfg.count === 'ALL'
      ? pool.length
      : Math.min(pool.length, Number(folderTestCfg.count) || 20);

    const startBtn = $('btn-ft-start');
    if (startBtn) {
      startBtn.textContent = targetCount > 0 ? `横断テストを開始（${targetCount}問）` : '該当する問題がありません';
      startBtn.disabled = targetCount === 0;
    }
  }

  function openFolderTestModal() {
    const folder = getFolderById(ctx.state.currentFolderId);
    if (!folder) return;
    folderTestCfg.folderId = folder.id;
    const titleEl = $('ft-modal-title');
    if (titleEl) titleEl.textContent = `${folder.name}：横断テスト`;
    syncFolderTestModalUI();
    $('folder-test-modal')?.classList.remove('hidden');
  }

  function closeFolderTestModal() {
    $('folder-test-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    // Allow dropping onto #folder-nav-bar to move deck out of current folder
    const folderNav = $('folder-nav-bar');
    if (folderNav) {
      folderNav.addEventListener('dragover', (e) => {
        if (!draggingDeckId || !ctx.state.currentFolderId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        folderNav.classList.add('drop-target-hover');
      });
      folderNav.addEventListener('dragleave', (e) => {
        if (!folderNav.contains(e.relatedTarget)) {
          folderNav.classList.remove('drop-target-hover');
        }
      });
      folderNav.addEventListener('drop', (e) => {
        e.preventDefault();
        const did = draggingDeckId || e.dataTransfer?.getData('text/plain');
        clearAllDropHighlights();
        draggingDeckId = null;
        if (did) moveDeckToFolder(did, '');
      });
    }

    $('btn-new-deck')?.addEventListener('click', async () => {
      const title = await showPrompt('新しい単語帳の名前', '', { placeholder: '例：英単語・数学公式', confirmLabel: '作成' });
      if (!title || !title.trim()) return;
      const newDeck = {
        id: uid('deck'),
        folderId: ctx.state.currentFolderId || '',
        title: title.trim(),
        cards: []
      };
      ctx.appData.decks.push(newDeck);
      ctx.save();
      ctx.openDeckView(newDeck.id, 'manage');
    });

    $('btn-new-folder')?.addEventListener('click', async () => {
      const name = await showPrompt('新しいフォルダの名前', '', { placeholder: '例：定期テスト・英語', confirmLabel: '作成' });
      if (!name || !name.trim()) return;
      const newFolder = { id: uid('folder'), name: name.trim() };
      ctx.appData.folders.push(newFolder);
      ctx.save();
      ctx.haptic(10);
      show(newFolder.id);
    });

    $('btn-folder-back')?.addEventListener('click', () => {
      ctx.haptic(8);
      show(null);
    });

    $('btn-rename-folder')?.addEventListener('click', async () => {
      const folder = getFolderById(ctx.state.currentFolderId);
      if (!folder) return;
      const next = await showPrompt('フォルダ名を変更', folder.name, { confirmLabel: '保存' });
      if (!next || !next.trim()) return;
      folder.name = next.trim();
      ctx.save();
      render();
    });

    $('btn-delete-folder')?.addEventListener('click', async () => {
      const folder = getFolderById(ctx.state.currentFolderId);
      if (!folder) return;
      const ok = await showConfirm(
        `フォルダ「${folder.name}」を削除`,
        '中の単語帳は削除されず、トップ一覧に戻ります。',
        { confirmLabel: '削除', danger: true }
      );
      if (!ok) return;
      ctx.appData.decks.forEach((d) => {
        if (d.folderId === folder.id) d.folderId = '';
      });
      ctx.appData.folders = ctx.appData.folders.filter((f) => f.id !== folder.id);
      ctx.save();
      show(null);
      showToast('フォルダを削除しました');
    });

    $('btn-move-create-folder')?.addEventListener('click', async () => {
      const deck = ctx.appData.decks.find((d) => d.id === movingDeckId);
      if (!deck) return;
      const name = await showPrompt('新しいフォルダの名前', '', { confirmLabel: '作成して移動' });
      if (!name || !name.trim()) return;
      const newFolder = { id: uid('folder'), name: name.trim() };
      ctx.appData.folders.push(newFolder);
      deck.folderId = newFolder.id;
      ctx.save();
      ctx.haptic(10);
      closeFolderMoveModal();
      if (!$('view-home').classList.contains('hidden')) render();
      showToast(`「${newFolder.name}」へ移動しました`);
    });

    $('btn-move-cancel')?.addEventListener('click', closeFolderMoveModal);
    $('folder-move-modal')?.addEventListener('click', (e) => {
      if (e.target === $('folder-move-modal')) closeFolderMoveModal();
    });

    $('btn-home-export')?.addEventListener('click', async () => {
      const choice = await showChoiceDialog(
        'バックアップ形式を選択',
        'JSONは画像・ロック設定・学習ログまで完全保存します。',
        [
          { label: 'JSON 完全バックアップ（推奨）', value: 'json', variant: 'primary' },
          { label: 'CSV 全データ（Excel編集向け）', value: 'csv' }
        ]
      );
      const dateStr = new Date().toISOString().slice(0, 10);
      if (choice === 'json') {
        const imgMap = await exportImageMap(ctx.appData.decks);
        for (const d of ctx.appData.decks || []) {
          for (const c of d.cards || []) {
            if (!c.backImage || imgMap[c.backImage]) continue;
            try {
              const url = await getImageUrl(c.backImage);
              if (!url) continue;
              if (url.startsWith('data:image/')) {
                imgMap[c.backImage] = url;
              } else {
                const blob = await fetch(url).then((r) => r.blob());
                const dataUrl = await new Promise((resolve, reject) => {
                  const fr = new FileReader();
                  fr.onload = () => resolve(String(fr.result || ''));
                  fr.onerror = () => reject(fr.error);
                  fr.readAsDataURL(blob);
                });
                if (dataUrl.startsWith('data:image/')) imgMap[c.backImage] = dataUrl;
              }
            } catch (_) {}
          }
        }
        const json = generateFullBackupJsonText(ctx.appData, imgMap);
        downloadTextFile(json, `StudyLoop_backup_${dateStr}.json`, 'application/json;charset=utf-8');
        showToast('JSONバックアップを保存しました');
      } else if (choice === 'csv') {
        const csv = generateFullBackupCsvText(ctx.appData);
        downloadTextFile(csv, `StudyLoop_backup_${dateStr}.csv`);
        showToast('CSVバックアップを保存しました');
      }
    });

    $('home-import-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await ctx.handleImportFile(file, 'home');
      e.target.value = '';
    });
    $('btn-folder-cross-test')?.addEventListener('click', () => { ctx.haptic(10); openFolderTestModal(); });
    $('btn-ft-close')?.addEventListener('click', closeFolderTestModal);
    $('folder-test-modal')?.addEventListener('click', (e) => { if (e.target === $('folder-test-modal')) closeFolderTestModal(); });
    document.querySelectorAll('.ft-count-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        folderTestCfg.count = btn.dataset.ftCount;
        if ($('input-ft-custom-count')) $('input-ft-custom-count').value = '';
        syncFolderTestModalUI();
      });
    });
    $('input-ft-custom-count')?.addEventListener('input', (e) => {
      const raw = e.target.value.replace(/[^0-9]/g, '');
      if (e.target.value !== raw) e.target.value = raw;
      folderTestCfg.count = raw ? String(Math.max(1, Math.min(9999, parseInt(raw, 10)))) : 'ALL';
      syncFolderTestModalUI();
    });
    document.querySelectorAll('.ft-fmt-btn').forEach((btn) => {
      btn.addEventListener('click', () => { ctx.haptic(8); folderTestCfg.format = btn.dataset.ftFmt; syncFolderTestModalUI(); });
    });
    document.querySelectorAll('.ft-grading-btn').forEach((btn) => {
      btn.addEventListener('click', () => { ctx.haptic(8); folderTestCfg.grading = btn.dataset.ftGrading; syncFolderTestModalUI(); });
    });
    $('opt-ft-fav')?.addEventListener('change', (e) => { folderTestCfg.filterFavorites = e.target.checked; syncFolderTestModalUI(); });
    $('opt-ft-wrong')?.addEventListener('change', (e) => { folderTestCfg.filterWrong = e.target.checked; syncFolderTestModalUI(); });
    $('opt-ft-unstudied')?.addEventListener('change', (e) => { folderTestCfg.filterUnstudied = e.target.checked; syncFolderTestModalUI(); });
    $('opt-ft-timer')?.addEventListener('change', (e) => { folderTestCfg.timer = e.target.checked; });
    $('btn-ft-start')?.addEventListener('click', () => {
      const vDeck = buildFolderVirtualDeck(folderTestCfg.folderId);
      if (!vDeck || vDeck.cards.length === 0) return;
      closeFolderTestModal();
      ctx.startFolderTest(vDeck, {
        format: folderTestCfg.format,
        testCount: folderTestCfg.count,
        testGrading: folderTestCfg.grading,
        filterFavorites: folderTestCfg.filterFavorites,
        filterWrong: folderTestCfg.filterWrong,
        filterUnstudied: folderTestCfg.filterUnstudied,
        testTimer: folderTestCfg.timer
      });
    });

    $('btn-home-dedupe')?.addEventListener('click', () => {
      ctx.haptic(8);
      openDedupeModal();
    });
    $('btn-dedupe-close')?.addEventListener('click', closeDedupeModal);
    $('btn-dedupe-cancel')?.addEventListener('click', closeDedupeModal);
    $('dedupe-modal')?.addEventListener('click', (e) => {
      if (e.target === $('dedupe-modal')) closeDedupeModal();
    });
    $('btn-dedupe-delete')?.addEventListener('click', executeDedupeDelete);
  }

  return {
    show,
    render,
    openFolderMoveModal,
    closeFolderMoveModal,
    closeFolderTestModal,
    closeDedupeModal,
    bindEvents
  };
}
