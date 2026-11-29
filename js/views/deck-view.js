import { ICONS } from '../icons.js';
import { renderContent, escapeHtml, DEFAULT_UNORDERED_DELIMITERS } from '../math-renderer.js';
import { normalizeCard, normalizeTestCount, normalizeRedsheetMode, cycleRedsheetMode } from '../store.js';
import {
  getFilteredCards,
  getValidSavedSession,
  hasMeaningfulProgress,
  savedMatchesSettings,
  clearAllSavedSessionsForDeck
} from '../study-engine.js';
import {
  parseImportText,
  generateDeckCsvText,
  generateSampleCsvText,
  generateFullBackupCsvText,
  generateFullBackupJsonText,
  generateDeckBackupJsonText,
  downloadTextFile
} from '../backup.js';
import {
  compressImageFile,
  saveImage,
  getImageUrl,
  deleteImage,
  exportImageMap
} from '../image-db.js';
import { renderStatsTab } from './stats-view.js';
import { showPrompt, showConfirm, showAlert, showToast, openLightbox } from './modal.js';

const $ = (id) => document.getElementById(id);
const CHUNK_SIZE = 50;

export function createDeckView(ctx) {
  let pendingNewImageDataUrl = '';
  let pendingNewBackImageDataUrl = '';
  let editingCardId = null;
  let editingImageRef = '';
  let editingImageChanged = false;
  let editingBackImageRef = '';
  let editingBackImageChanged = false;
  let editingOnSavedCallback = null;

  let sheetVisibleCount = CHUNK_SIZE;
  let manageVisibleCount = CHUNK_SIZE;
  let searchDebounceTimer = null;
  let bulkSelectMode = false;
  const selectedCardIds = new Set();
  const assistTargets = { new: null, edit: null };
  let qTimerCustomOpen = false;

  function open(deckId, initialTab = 'setup') {
    ctx.appData.activeDeckId = deckId;
    ctx.settings.category = 'ALL';
    bulkSelectMode = false;
    selectedCardIds.clear();
    ctx.save();

    $('view-home')?.classList.add('hidden');
    $('view-study')?.classList.add('hidden');
    $('view-deck')?.classList.remove('hidden');

    syncControlsFromSettings();
    refreshHeaderAndFilters();
    switchTab(initialTab);
  }

  function syncControlsFromSettings() {
    const s = ctx.settings;
    const isTest = s.studyType === 'test';
    const activeChipMode = isTest ? 'test' : s.mode;

    $('setup-test-block')?.classList.toggle('hidden', !isTest);
    $('row-opt-shuffle')?.classList.toggle('hidden', isTest);
    $('row-opt-test-timer')?.classList.toggle('hidden', !isTest);

    document.querySelectorAll('.mode-chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === activeChipMode);
    });
    if (!['flip', 'choice', 'input'].includes(s.format)) {
      s.format = 'flip';
      ctx.savePreferences();
    }
    document.querySelectorAll('.fmt-seg-btn[data-format]').forEach((b) => {
      b.classList.toggle('active', b.dataset.format === s.format);
    });
    const presets = ['10', '20', '50', 'ALL'];
    const normCount = normalizeTestCount(s.testCount);
    const isPreset = presets.includes(normCount);
    document.querySelectorAll('.test-count-btn').forEach((b) => {
      b.classList.toggle('active', isPreset && String(b.dataset.count) === normCount);
    });
    const customInput = $('input-test-custom-count');
    if (customInput) {
      if (!isPreset) {
        if (document.activeElement !== customInput) customInput.value = normCount;
        customInput.classList.add('active');
      } else {
        if (document.activeElement !== customInput) customInput.value = '';
        customInput.classList.remove('active');
      }
    }
    document.querySelectorAll('.test-grading-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.grading === s.testGrading);
    });

    const favEl = $('opt-filter-fav');
    if (favEl) favEl.checked = Boolean(s.filterFavorites);
    const wrongEl = $('opt-filter-wrong');
    if (wrongEl) wrongEl.checked = Boolean(s.filterWrong);
    const unstudiedEl = $('opt-filter-unstudied');
    if (unstudiedEl) unstudiedEl.checked = Boolean(s.filterUnstudied);
    const revEl = $('opt-reverse');
    if (revEl) revEl.checked = Boolean(s.reverse);
    const shufEl = $('opt-shuffle');
    if (shufEl) shufEl.checked = Boolean(s.shuffle);
    const redMode = normalizeRedsheetMode(s.redsheet);
    document.querySelectorAll('.redsheet-seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.redsheet === redMode);
    });
    const timerEl = $('opt-test-timer');
    if (timerEl) timerEl.checked = Boolean(s.testTimer);
    const qTimerNum = Math.max(0, Math.min(300, Math.round(Number(s.questionTimerSec || 0))));
    const qTimerPresets = [0, 5, 10];
    const isNonPresetCustom = !qTimerPresets.includes(qTimerNum) && qTimerNum > 0;
    if (isNonPresetCustom) qTimerCustomOpen = true;
    const isCustomActive = qTimerCustomOpen || isNonPresetCustom;

    document.querySelectorAll('.qtimer-seg-btn').forEach((b) => {
      if (b.dataset.qtimer === 'custom') {
        b.classList.toggle('active', isCustomActive);
      } else {
        b.classList.toggle('active', !isCustomActive && Number(b.dataset.qtimer) === qTimerNum);
      }
    });

    const qTimerRow = $('qtimer-custom-row');
    const qTimerCustom = $('input-qtimer-custom');
    if (qTimerRow) qTimerRow.classList.toggle('hidden', !isCustomActive);
    if (qTimerCustom && document.activeElement !== qTimerCustom) {
      qTimerCustom.value = isCustomActive && qTimerNum > 0 ? String(qTimerNum) : '';
    }

    const autoListenEl = $('opt-auto-listen');
    if (autoListenEl) autoListenEl.checked = Boolean(s.autoListen);
    const autoListenLoopEl = $('opt-auto-listen-loop');
    if (autoListenLoopEl) autoListenLoopEl.checked = s.autoListenLoop !== false;
    $('row-opt-auto-listen-loop')?.classList.toggle('hidden', !s.autoListen);

    syncUnorderedOptionUI();
  }

  function syncUnorderedOptionUI() {
    const enabled = ctx.appData.unorderedEnabled !== false;
    const optEl = $('opt-unordered');
    const editorEl = $('unordered-delim-editor');
    const inpEl = $('input-unordered-delimiters');
    if (optEl) optEl.checked = enabled;
    if (editorEl) editorEl.classList.toggle('hidden', !enabled);
    if (inpEl) inpEl.value = ctx.appData.unorderedDelimiters ?? DEFAULT_UNORDERED_DELIMITERS;
  }

  function refreshHeaderAndFilters() {
    const deck = ctx.getActiveDeck();
    if (!deck) return;
    $('current-deck-title').textContent = deck.title;

    const filterSel = $('category-filter');
    if (filterSel) {
      const cats = Array.from(new Set(deck.cards.map((c) => c.category || '一般')));
      if (ctx.settings.category !== 'ALL' && !cats.includes(ctx.settings.category)) {
        ctx.settings.category = 'ALL';
      }
      filterSel.innerHTML = `<option value="ALL">すべての単元（${deck.cards.length}問）</option>`;
      cats.forEach((cat) => {
        const count = deck.cards.filter((c) => (c.category || '一般') === cat).length;
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = `${cat}（${count}問）`;
        if (ctx.settings.category === cat) opt.selected = true;
        filterSel.appendChild(opt);
      });
    }

    updateExamCountdown();
    updateStartButton();
  }

  function updateStartButton() {
    const deck = ctx.getActiveDeck();
    const mainLabel = $('start-btn-main');
    const badgeEl = $('start-btn-badge');
    const startBtn = $('btn-start-study');
    const restartFreshBtn = $('btn-restart-fresh');
    if (!deck || !startBtn) return;

    const isTest = ctx.settings.studyType === 'test';
    startBtn.classList.remove('is-resume', 'is-test');

    if (isTest) {
      restartFreshBtn?.classList.add('hidden');
      const pool = getFilteredCards(deck, ctx.settings);
      const count = ctx.settings.testCount === 'ALL'
        ? pool.length
        : Math.min(pool.length, Number(ctx.settings.testCount) || 10);

      startBtn.classList.add('is-test');
      if (mainLabel) mainLabel.textContent = 'テストを開始';
      if (badgeEl) badgeEl.innerHTML = `<span id="start-target-count">${count}</span> 問`;
      startBtn.disabled = count === 0;
      startBtn.style.opacity = count === 0 ? '0.45' : '1';
      return;
    }

    // Memorize mode: only show "続きから再開" when saved session matches current settings!
    const saved = getValidSavedSession(ctx.appData, deck.id, ctx.settings.format);
    if (saved && hasMeaningfulProgress(saved) && savedMatchesSettings(saved, ctx.settings)) {
      const isRev = saved.phase === 'review' && saved.reviewQueue.length > 0;
      const cur = isRev
        ? Math.min(saved.reviewIndex + 1, saved.reviewQueue.length)
        : Math.min(saved.mainIndex + 1, saved.mainQueue.length);
      const total = isRev ? saved.reviewQueue.length : saved.mainQueue.length;

      if (mainLabel) mainLabel.textContent = '続きから再開';
      if (badgeEl) {
        badgeEl.innerHTML = isRev
          ? `復習 <span id="start-target-count">${cur}/${total}</span>`
          : `<span id="start-target-count">${cur}/${total}</span>`;
      }
      startBtn.classList.add('is-resume');
      startBtn.disabled = false;
      startBtn.style.opacity = '1';
      restartFreshBtn?.classList.remove('hidden');
      return;
    }

    if (mainLabel) mainLabel.textContent = '学習をスタート';
    const targets = getFilteredCards(deck, ctx.settings);
    if (badgeEl) badgeEl.innerHTML = `<span id="start-target-count">${targets.length}</span> 問`;
    restartFreshBtn?.classList.add('hidden');
    startBtn.disabled = targets.length === 0;
    startBtn.style.opacity = targets.length === 0 ? '0.45' : '1';
  }

  function updateExamCountdown() {
    const input = $('exam-date');
    const badge = $('exam-countdown');
    if (!input || !badge) return;
    input.value = ctx.appData.examDate || '';
    if (!ctx.appData.examDate) {
      badge.textContent = '未設定';
      return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(ctx.appData.examDate + 'T00:00:00');
    const diffDays = Math.ceil((target - today) / 86400000);
    const deck = ctx.getActiveDeck();
    const unmastered = deck ? deck.cards.filter((c) => c.correctCount === 0).length : 0;

    if (diffDays < 0) badge.textContent = '試験終了';
    else if (diffDays === 0) badge.textContent = '本日';
    else {
      const perDay = Math.ceil(unmastered / diffDays);
      badge.textContent = `あと${diffDays}日（1日${perDay}問）`;
    }
  }

  function switchTab(tabName) {
    document.querySelectorAll('.seg-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tabName}`);
    });
    if (tabName === 'setup') updateStartButton();
    if (tabName === 'sheet') {
      sheetVisibleCount = CHUNK_SIZE;
      renderSheetTab();
    }
    if (tabName === 'stats') {
      renderStatsTab(ctx.appData, ctx.getActiveDeck(), () => ctx.save());
    }
    if (tabName === 'manage') {
      manageVisibleCount = CHUNK_SIZE;
      renderManageTab();
    }
  }

  function renderSheetTab() {
    const container = $('sheet-list');
    const moreBtn = $('sheet-load-more');
    const deck = ctx.getActiveDeck();
    if (!container || !deck) return;

    container.innerHTML = '';
    const slice = deck.cards.slice(0, sheetVisibleCount);
    const frag = document.createDocumentFragment();
    const attachSheetThumb = (parent, ref, alt) => {
      if (!ref) return;
      const img = document.createElement('img');
      img.className = 'sheet-thumb hidden';
      img.alt = alt;
      img.addEventListener('click', () => {
        if (img.src) openLightbox(img.src);
      });
      parent.appendChild(img);
      getImageUrl(ref).then((src) => {
        if (!src) return;
        img.src = src;
        img.classList.remove('hidden');
      }).catch(() => {});
    };

    slice.forEach((card) => {
      const row = document.createElement('div');
      row.className = 'sheet-item';
      const qDiv = document.createElement('div');
      qDiv.className = 'sheet-q';
      const aDiv = document.createElement('div');
      aDiv.className = 'sheet-a';
      if (card.front) {
        const qt = document.createElement('div');
        renderContent(qt, card.front);
        qDiv.appendChild(qt);
      }
      attachSheetThumb(qDiv, card.image, '問題画像');
      if (card.back) {
        const at = document.createElement('div');
        renderContent(at, card.back);
        aDiv.appendChild(at);
      }
      attachSheetThumb(aDiv, card.backImage, '解答画像');
      row.appendChild(qDiv);
      row.appendChild(aDiv);
      frag.appendChild(row);
    });
    container.appendChild(frag);

    if (moreBtn) {
      const remaining = deck.cards.length - sheetVisibleCount;
      moreBtn.classList.toggle('hidden', remaining <= 0);
      if (remaining > 0) moreBtn.textContent = `さらに表示（残り ${remaining}問）`;
    }
  }

  function getManageMatchedCards(deck) {
    const query = ($('manage-search')?.value || '').trim().toLowerCase();
    return deck.cards.filter((card) => {
      if (!query) return true;
      return (
        card.front.toLowerCase().includes(query) ||
        card.back.toLowerCase().includes(query) ||
        card.category.toLowerCase().includes(query)
      );
    });
  }

  function updateBulkBarUI(deck) {
    const toggleBtn = $('btn-manage-bulk-toggle');
    const bar = $('manage-bulk-bar');
    const countLabel = $('manage-bulk-selected');
    const validIds = new Set((deck?.cards || []).map((c) => c.id));
    for (const id of Array.from(selectedCardIds)) {
      if (!validIds.has(id)) selectedCardIds.delete(id);
    }
    if (toggleBtn) {
      toggleBtn.textContent = bulkSelectMode ? '完了' : '選択';
      toggleBtn.classList.toggle('active', bulkSelectMode);
    }
    if (bar) bar.classList.toggle('hidden', !bulkSelectMode);
    const n = selectedCardIds.size;
    if (countLabel) countLabel.textContent = `${n}件選択`;
    ['btn-bulk-cat', 'btn-bulk-fav', 'btn-bulk-del'].forEach((id) => {
      const b = $(id);
      if (b) b.disabled = n === 0;
    });
  }

  function renderManageTab() {
    const list = $('manage-card-list');
    const moreBtn = $('manage-load-more');
    const countEl = $('manage-card-count');
    const deck = ctx.getActiveDeck();
    if (!list || !deck) return;

    const matched = getManageMatchedCards(deck);
    updateBulkBarUI(deck);

    if (countEl) countEl.textContent = `(${matched.length}問)`;
    list.innerHTML = '';

    const slice = matched.slice(0, manageVisibleCount);
    const frag = document.createDocumentFragment();

    slice.forEach((card) => {
      const isSelected = selectedCardIds.has(card.id);
      const item = document.createElement('div');
      item.className = 'manage-item' + (bulkSelectMode && isSelected ? ' is-selected' : '');

      if (bulkSelectMode) {
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'manage-bulk-chk';
        chk.checked = isSelected;
        chk.addEventListener('change', (e) => {
          if (e.target.checked) selectedCardIds.add(card.id);
          else selectedCardIds.delete(card.id);
          item.classList.toggle('is-selected', e.target.checked);
          updateBulkBarUI(deck);
        });
        item.appendChild(chk);
      }

      const info = document.createElement('div');
      info.className = 'manage-item-text';
      const starPrefix = card.pinned ? '<span class="manage-star-mark">★</span> ' : '';
      const imgBadge = (card.image || card.backImage) ? '<span class="manage-img-tag">写真</span> ' : '';
      const frontDisp = card.front ? escapeHtml(card.front) : '<span class="muted-small">(写真のみ)</span>';
      const backDisp = card.back ? escapeHtml(card.back) : '(写真のみ)';
      info.innerHTML = `${starPrefix}${imgBadge}<strong>[${escapeHtml(card.category)}]</strong> ${frontDisp}<br><span class="muted-small">${backDisp}</span>`;

      if (bulkSelectMode) {
        info.style.cursor = 'pointer';
        info.addEventListener('click', () => {
          const chk = item.querySelector('.manage-bulk-chk');
          if (!chk) return;
          chk.checked = !chk.checked;
          if (chk.checked) selectedCardIds.add(card.id);
          else selectedCardIds.delete(card.id);
          item.classList.toggle('is-selected', chk.checked);
          updateBulkBarUI(deck);
        });
      }

      item.appendChild(info);

      if (!bulkSelectMode) {
        const btns = document.createElement('div');
        btns.className = 'manage-item-btns';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'icon-btn small';
        editBtn.innerHTML = ICONS.edit;
        editBtn.title = '編集';
        editBtn.addEventListener('click', () => openEditModal(card));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'icon-btn small danger';
        delBtn.innerHTML = ICONS.trash;
        delBtn.title = '削除';
        delBtn.addEventListener('click', async () => {
          const ok = await showConfirm('カードを削除しますか？', card.front, { confirmLabel: '削除', danger: true });
          if (!ok) return;
          const idx = deck.cards.findIndex((c) => c.id === card.id);
          if (idx === -1) return;
          const [removed] = deck.cards.splice(idx, 1);
          ctx.save();
          refreshHeaderAndFilters();
          renderManageTab();
          showToast('カードを削除しました', {
            actionLabel: '元に戻す',
            duration: 4200,
            onAction: () => {
              deck.cards.splice(Math.min(idx, deck.cards.length), 0, removed);
              ctx.save();
              refreshHeaderAndFilters();
              renderManageTab();
            }
          });
        });

        btns.appendChild(editBtn);
        btns.appendChild(delBtn);
        item.appendChild(btns);
      }

      frag.appendChild(item);
    });

    list.appendChild(frag);

    if (moreBtn) {
      const remaining = matched.length - manageVisibleCount;
      moreBtn.classList.toggle('hidden', remaining <= 0);
      if (remaining > 0) moreBtn.textContent = `さらに表示（残り ${remaining}問）`;
    }
  }

  /* ==================== カード編集モーダル（画像編集対応） ==================== */
  function applyAssistToTextarea(ta, action, insertText = '') {
    if (!ta) return;
    ta.focus();
    const val = ta.value || '';
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : val.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : val.length;
    const selected = val.slice(start, end);

    let replacement = '';
    let nextCursor = start;
    if (action === 'cloze') {
      if (selected.length > 0) {
        replacement = `【${selected}】`;
        nextCursor = start + replacement.length;
      } else {
        replacement = '【】';
        nextCursor = start + 1;
      }
    } else {
      replacement = insertText;
      nextCursor = start + replacement.length;
    }

    ta.value = val.slice(0, start) + replacement + val.slice(end);
    try {
      ta.setSelectionRange(nextCursor, nextCursor);
    } catch (_) {}
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function hydrateEditThumb(ref, thumbEl, remBtnEl, copyBtnEl) {
    if (!thumbEl || !remBtnEl) return;
    if (ref) {
      const url = await getImageUrl(ref);
      if (url) {
        thumbEl.src = url;
        thumbEl.classList.remove('hidden');
        remBtnEl.classList.remove('hidden');
        copyBtnEl?.classList.remove('hidden');
        return;
      }
    }
    thumbEl.src = '';
    thumbEl.classList.add('hidden');
    remBtnEl.classList.add('hidden');
    copyBtnEl?.classList.add('hidden');
  }

  async function openEditModal(card, onSaved = null) {
    editingCardId = card.id;
    assistTargets.edit = $('edit-card-back');
    editingImageRef = card.image || '';
    editingImageChanged = false;
    editingBackImageRef = card.backImage || '';
    editingBackImageChanged = false;
    editingOnSavedCallback = onSaved;

    $('edit-card-cat').value = card.category || '';
    $('edit-card-front').value = card.front || '';
    $('edit-card-back').value = card.back || '';
    $('edit-card-hint').value = card.hint || '';

    await Promise.all([
      hydrateEditThumb(card.image, $('edit-card-image-preview'), $('btn-edit-remove-image'), $('btn-edit-copy-image')),
      hydrateEditThumb(card.backImage, $('edit-card-back-image-preview'), $('btn-edit-remove-back-image'), $('btn-edit-copy-back-image'))
    ]);

    $('edit-modal').classList.remove('hidden');
  }

  function closeEditModal() {
    editingCardId = null;
    editingImageRef = '';
    editingImageChanged = false;
    editingBackImageRef = '';
    editingBackImageChanged = false;
    editingOnSavedCallback = null;
    $('edit-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    $('btn-back-home')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      const targetFolderId = deck?.folderId && ctx.appData.folders.some((f) => f.id === deck.folderId)
        ? deck.folderId
        : null;
      ctx.showHomeView(targetFolderId);
    });

    $('btn-move-deck-folder')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (deck) ctx.openFolderMoveModal(deck.id);
    });

    $('btn-rename-deck')?.addEventListener('click', async () => {
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      const next = await showPrompt('単語帳の名前を変更', deck.title, { confirmLabel: '保存' });
      if (!next || !next.trim()) return;
      deck.title = next.trim();
      ctx.save();
      refreshHeaderAndFilters();
    });

    $('btn-delete-deck')?.addEventListener('click', async () => {
      if (ctx.appData.decks.length <= 1) {
        await showAlert('削除できません', '最後の単語帳は削除できません。');
        return;
      }
      const deck = ctx.getActiveDeck();
      const ok = await showConfirm(`「${deck.title}」を削除しますか？`, '登録されているカードと履歴が削除されます。', {
        confirmLabel: '削除',
        danger: true
      });
      if (!ok) return;
      const prevFolderId = deck.folderId && ctx.appData.folders.some((f) => f.id === deck.folderId) ? deck.folderId : null;
      // Clean up IDB images in deleted deck
      for (const c of deck.cards) {
        if (c.image) deleteImage(c.image);
        if (c.backImage) deleteImage(c.backImage);
      }
      clearAllSavedSessionsForDeck(ctx.appData, deck.id);
      ctx.appData.decks = ctx.appData.decks.filter((d) => d.id !== deck.id);
      ctx.appData.activeDeckId = ctx.appData.decks[0].id;
      ctx.save();
      ctx.showHomeView(prevFolderId);
      showToast('単語帳を削除しました');
    });

    document.querySelectorAll('.seg-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('category-filter')?.addEventListener('change', (e) => {
      ctx.settings.category = e.target.value;
      updateStartButton();
    });

    document.querySelectorAll('.mode-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        const target = btn.dataset.mode;
        if (target === 'test') {
          ctx.settings.studyType = 'test';
        } else {
          ctx.settings.studyType = 'memorize';
          ctx.settings.mode = target;
        }
        ctx.savePreferences();
        syncControlsFromSettings();
        updateStartButton();
      });
    });

    $('btn-share-deck')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (deck) ctx.openShareModal([deck.id]);
    });

    document.querySelectorAll('.test-count-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        ctx.settings.testCount = btn.dataset.count;
        const customInput = $('input-test-custom-count');
        if (customInput) customInput.value = '';
        ctx.savePreferences();
        syncControlsFromSettings();
        updateStartButton();
      });
    });

    $('input-test-custom-count')?.addEventListener('input', (e) => {
      const raw = e.target.value.replace(/[^0-9]/g, '');
      if (e.target.value !== raw) e.target.value = raw;
      if (!raw) {
        ctx.settings.testCount = 'ALL';
      } else {
        const n = Math.max(1, Math.min(9999, parseInt(raw, 10)));
        ctx.settings.testCount = String(n);
      }
      ctx.savePreferences();
      syncControlsFromSettings();
      updateStartButton();
    });

    document.querySelectorAll('.test-grading-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        ctx.settings.testGrading = btn.dataset.grading;
        ctx.savePreferences();
        syncControlsFromSettings();
      });
    });

    document.querySelectorAll('.fmt-seg-btn[data-format]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextFmt = btn.dataset.format;
        if (!['flip', 'choice', 'input'].includes(nextFmt)) return;
        ctx.haptic(8);
        ctx.settings.format = nextFmt;
        ctx.savePreferences();
        syncControlsFromSettings();
        updateStartButton();
      });
    });

    $('opt-filter-fav')?.addEventListener('change', (e) => {
      ctx.settings.filterFavorites = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
      updateStartButton();
    });

    $('opt-filter-wrong')?.addEventListener('change', (e) => {
      ctx.settings.filterWrong = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
      updateStartButton();
    });

    $('opt-filter-unstudied')?.addEventListener('change', (e) => {
      ctx.settings.filterUnstudied = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
      updateStartButton();
    });

    document.querySelectorAll('.qtimer-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        if (btn.dataset.qtimer === 'custom') {
          qTimerCustomOpen = true;
          syncControlsFromSettings();
          const customEl = $('input-qtimer-custom');
          if (customEl) {
            setTimeout(() => customEl.focus(), 20);
          }
          return;
        }
        qTimerCustomOpen = false;
        const sec = Math.max(0, Math.min(300, Math.round(Number(btn.dataset.qtimer || 0))));
        ctx.settings.questionTimerSec = sec;
        const customEl = $('input-qtimer-custom');
        if (customEl) customEl.value = '';
        ctx.savePreferences();
        syncControlsFromSettings();
      });
    });

    $('input-qtimer-custom')?.addEventListener('input', (e) => {
      qTimerCustomOpen = true;
      const raw = e.target.value.replace(/[^0-9]/g, '');
      if (e.target.value !== raw) e.target.value = raw;
      if (!raw) {
        ctx.settings.questionTimerSec = 0;
      } else {
        const sec = Math.min(300, parseInt(raw, 10) || 0);
        ctx.settings.questionTimerSec = sec;
        if (sec > 0 && String(sec) !== raw) e.target.value = String(sec);
      }
      ctx.savePreferences();
    });

    $('opt-auto-listen')?.addEventListener('change', (e) => {
      ctx.settings.autoListen = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
      syncControlsFromSettings();
    });

    $('opt-auto-listen-loop')?.addEventListener('change', (e) => {
      ctx.settings.autoListenLoop = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
    });

    $('opt-reverse')?.addEventListener('change', (e) => {
      ctx.settings.reverse = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
      updateStartButton();
    });

    $('opt-shuffle')?.addEventListener('change', (e) => {
      ctx.settings.shuffle = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
      updateStartButton();
    });

    document.querySelectorAll('.redsheet-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.settings.redsheet = normalizeRedsheetMode(btn.dataset.redsheet);
        ctx.savePreferences();
        ctx.haptic(8);
        ctx.applyThemeAndRedsheet();
      });
    });

    $('opt-test-timer')?.addEventListener('change', (e) => {
      ctx.settings.testTimer = e.target.checked;
      ctx.savePreferences();
      ctx.haptic(8);
    });

    $('opt-unordered')?.addEventListener('change', (e) => {
      ctx.appData.unorderedEnabled = e.target.checked;
      ctx.save();
      syncUnorderedOptionUI();
      ctx.haptic(8);
    });

    $('input-unordered-delimiters')?.addEventListener('input', (e) => {
      ctx.appData.unorderedDelimiters = e.target.value;
      ctx.save();
    });

    $('btn-reset-delimiters')?.addEventListener('click', () => {
      ctx.appData.unorderedDelimiters = DEFAULT_UNORDERED_DELIMITERS;
      ctx.save();
      syncUnorderedOptionUI();
      ctx.haptic(8);
    });

    $('exam-date')?.addEventListener('change', (e) => {
      ctx.appData.examDate = e.target.value;
      ctx.save();
      updateExamCountdown();
    });

    $('btn-start-study')?.addEventListener('click', () => {
      if (ctx.settings.studyType === 'test') {
        ctx.startTestSession();
      } else {
        ctx.startMemorizeSession(false);
      }
    });

    $('btn-restart-fresh')?.addEventListener('click', () => {
      ctx.startMemorizeSession(true);
    });

    $('btn-reset-progress')?.addEventListener('click', async () => {
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      const ok = await showConfirm('学習履歴をリセットしますか？', '正誤履歴・SRS・途中進捗が初期化されます。', {
        confirmLabel: 'リセット',
        danger: true
      });
      if (!ok) return;
      deck.cards.forEach((c) => {
        c.correctCount = 0;
        c.wrongCount = 0;
        c.srsLevel = 0;
        c.nextReview = 0;
      });
      clearAllSavedSessionsForDeck(ctx.appData, deck.id);
      ctx.save();
      refreshHeaderAndFilters();
      showToast('学習履歴をリセットしました');
    });

    // Sheet tab
    $('sheet-redsheet-toggle')?.addEventListener('click', () => {
      ctx.settings.redsheet = cycleRedsheetMode(ctx.settings.redsheet);
      ctx.savePreferences();
      ctx.haptic(8);
      ctx.applyThemeAndRedsheet();
    });
    $('sheet-list')?.addEventListener('click', (e) => {
      if (normalizeRedsheetMode(ctx.settings.redsheet) !== 'hide') return;
      const cloze = e.target.closest('.cloze-blank');
      if (cloze) {
        cloze.classList.toggle('revealed');
        ctx.haptic(8);
      }
    });
    $('btn-print-sheet')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (deck && sheetVisibleCount < deck.cards.length) {
        sheetVisibleCount = deck.cards.length;
        renderSheetTab();
      }
      window.print();
    });
    $('sheet-load-more')?.addEventListener('click', () => {
      sheetVisibleCount += CHUNK_SIZE;
      renderSheetTab();
    });

    // Manage tab: CSV / JSON
    $('btn-download-sample-csv')?.addEventListener('click', () => {
      downloadTextFile(generateSampleCsvText(), 'StudyLoop_sample.csv');
    });

    $('btn-export-csv')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      downloadTextFile(generateDeckCsvText(deck), `${deck.title}.csv`);
      showToast('CSVを書き出しました');
    });

    $('btn-export-all-csv')?.addEventListener('click', () => {
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadTextFile(generateFullBackupCsvText(ctx.appData), `StudyLoop_all_${dateStr}.csv`);
      showToast('全データCSVを書き出しました');
    });

    const appendBackImagesToMap = async (decks, imgMap) => {
      for (const d of decks || []) {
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
      return imgMap;
    };

    $('btn-export-deck-json')?.addEventListener('click', async () => {
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      const dateStr = new Date().toISOString().slice(0, 10);
      const safeTitle = String(deck.title || 'deck').replace(/[\\/:*?"<>|]/g, '_').trim() || 'deck';
      const imgMap = await appendBackImagesToMap([deck], await exportImageMap([deck]));
      downloadTextFile(
        generateDeckBackupJsonText(ctx.appData, [deck], imgMap),
        `${safeTitle}_${dateStr}.json`,
        'application/json;charset=utf-8'
      );
      showToast(`「${deck.title}」のJSONバックアップを保存しました`);
    });

    $('btn-export-json')?.addEventListener('click', async () => {
      const dateStr = new Date().toISOString().slice(0, 10);
      const imgMap = await appendBackImagesToMap(ctx.appData.decks, await exportImageMap(ctx.appData.decks));
      downloadTextFile(
        generateFullBackupJsonText(ctx.appData, imgMap),
        `StudyLoop_backup_${dateStr}.json`,
        'application/json;charset=utf-8'
      );
      showToast('全単語帳のJSONバックアップを保存しました');
    });

    $('import-csv-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await ctx.handleImportFile(file, 'deck');
      e.target.value = '';
    });

    // Bulk text import (inside AI / External AI modal)
    $('btn-import')?.addEventListener('click', async () => {
      const raw = $('import-text')?.value || '';
      const newCards = parseImportText(raw);
      if (newCards.length === 0) {
        await showAlert('読み込みエラー', '「カテゴリ | 問題 | 答え | ヒント」またはタブ区切りで入力してください。');
        return;
      }
      const deck = ctx.getActiveDeck();
      deck.cards.push(...newCards);
      ctx.save();
      $('import-text').value = '';
      $('ai-photo-modal')?.classList.add('hidden');
      refreshHeaderAndFilters();
      renderManageTab();
      showToast(`${newCards.length}問を追加しました`);
    });

    // Clipboard photo read / write helpers (OS clipboard + in-app fallback for mobile/PC)
    const dataUrlToImageFile = (dataUrl, filename = 'pasted.png') => {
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
    };

    const readImageFileFromClipboard = async () => {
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
          // Fall through to in-app clipboard
        }
      }
      if (window.__studyloopCopiedImageDataUrl) {
        return dataUrlToImageFile(window.__studyloopCopiedImageDataUrl, 'copied-card.png');
      }
      return null;
    };

    const copyImageSourceToClipboard = async (refOrDataUrl) => {
      if (!refOrDataUrl) {
        showToast('コピーできる写真がありません');
        return;
      }
      try {
        const srcUrl = refOrDataUrl.startsWith('data:image/')
          ? refOrDataUrl
          : await getImageUrl(refOrDataUrl);
        if (!srcUrl) {
          showToast('写真の読み込みに失敗しました');
          return;
        }
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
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
        if (pngBlob && navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof window.ClipboardItem === 'function') {
          try {
            await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
            ctx.haptic(10);
            showToast('写真をコピーしました（他のカードやアプリへ貼付できます）');
            return;
          } catch (_) {}
        }
        ctx.haptic(10);
        showToast('写真をコピーしました（「貼付」ボタンで別カードへ写せます）');
      } catch (_) {
        showToast('写真のコピーに失敗しました');
      }
    };

    const extractPastedImageFile = (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          return item.getAsFile();
        }
      }
      const files = Array.from(e.clipboardData?.files || []);
      const imgFile = files.find((f) => f.type && f.type.startsWith('image/'));
      if (imgFile) return imgFile;
      return null;
    };

    const bindImageDrop = (el, onFile) => {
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
    };

    // Single card add: Front (Q) & Back (A) photos + clipboard copy/paste + drag&drop
    const applyNewPhoto = async (file, side) => {
      if (!file) return;
      try {
        const dataUrl = await compressImageFile(file);
        const label = file.name || '貼り付け画像';
        if (side === 'back') {
          pendingNewBackImageDataUrl = dataUrl;
          const thumb = $('new-card-back-thumb');
          if (thumb) { thumb.src = dataUrl; thumb.classList.remove('hidden'); }
          if ($('new-card-back-image-preview')) $('new-card-back-image-preview').textContent = label;
          $('btn-copy-new-back-image')?.classList.remove('hidden');
          $('btn-clear-new-back-image')?.classList.remove('hidden');
        } else {
          pendingNewImageDataUrl = dataUrl;
          const thumb = $('new-card-front-thumb');
          if (thumb) { thumb.src = dataUrl; thumb.classList.remove('hidden'); }
          if ($('new-card-image-preview')) $('new-card-image-preview').textContent = label;
          $('btn-copy-new-front-image')?.classList.remove('hidden');
          $('btn-clear-new-image')?.classList.remove('hidden');
        }
      } catch (_) {
        showToast('画像の読み込みに失敗しました');
      }
    };

    const resetNewPhoto = (side) => {
      if (side === 'back') {
        pendingNewBackImageDataUrl = '';
        const thumb = $('new-card-back-thumb');
        if (thumb) { thumb.src = ''; thumb.classList.add('hidden'); }
        if ($('new-card-back-image-preview')) $('new-card-back-image-preview').textContent = '画像なし';
        $('btn-copy-new-back-image')?.classList.add('hidden');
        $('btn-clear-new-back-image')?.classList.add('hidden');
      } else {
        pendingNewImageDataUrl = '';
        const thumb = $('new-card-front-thumb');
        if (thumb) { thumb.src = ''; thumb.classList.add('hidden'); }
        if ($('new-card-image-preview')) $('new-card-image-preview').textContent = '画像なし';
        $('btn-copy-new-front-image')?.classList.add('hidden');
        $('btn-clear-new-image')?.classList.add('hidden');
      }
    };

    $('new-card-image')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (file) await applyNewPhoto(file, 'front');
      e.target.value = '';
    });
    $('btn-clear-new-image')?.addEventListener('click', () => resetNewPhoto('front'));
    $('btn-copy-new-front-image')?.addEventListener('click', () => copyImageSourceToClipboard(pendingNewImageDataUrl));
    $('btn-paste-new-front-image')?.addEventListener('click', async () => {
      const imgFile = await readImageFileFromClipboard();
      if (!imgFile) {
        showToast('クリップボードに写真がありません（スクショや画像をコピーしてから押してください）');
        return;
      }
      ctx.haptic(10);
      await applyNewPhoto(imgFile, 'front');
      showToast('問題(Q)に写真を貼り付けました');
    });

    $('new-card-back-image')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (file) await applyNewPhoto(file, 'back');
      e.target.value = '';
    });
    $('btn-clear-new-back-image')?.addEventListener('click', () => resetNewPhoto('back'));
    $('btn-copy-new-back-image')?.addEventListener('click', () => copyImageSourceToClipboard(pendingNewBackImageDataUrl));
    $('btn-paste-new-back-image')?.addEventListener('click', async () => {
      const imgFile = await readImageFileFromClipboard();
      if (!imgFile) {
        showToast('クリップボードに写真がありません（スクショや画像をコピーしてから押してください）');
        return;
      }
      ctx.haptic(10);
      await applyNewPhoto(imgFile, 'back');
      showToast('答え(A)に写真を貼り付けました');
    });

    $('new-card-front')?.addEventListener('paste', async (e) => {
      const imgFile = extractPastedImageFile(e);
      if (!imgFile) return;
      e.preventDefault();
      await applyNewPhoto(imgFile, 'front');
      showToast('問題(Q)に写真を貼り付けました');
    });
    $('new-card-back')?.addEventListener('paste', async (e) => {
      const imgFile = extractPastedImageFile(e);
      if (!imgFile) return;
      e.preventDefault();
      await applyNewPhoto(imgFile, 'back');
      showToast('答え(A)に写真を貼り付けました');
    });
    bindImageDrop($('new-card-front'), async (f) => {
      await applyNewPhoto(f, 'front');
      showToast('問題(Q)に写真を添付しました');
    });
    bindImageDrop($('new-card-back'), async (f) => {
      await applyNewPhoto(f, 'back');
      showToast('答え(A)に写真を添付しました');
    });

    // Card input assist bars (【 】 / ・ / →)
    [$('new-card-front'), $('new-card-back')].forEach((el) => {
      el?.addEventListener('focus', () => { assistTargets.new = el; });
    });
    [$('edit-card-front'), $('edit-card-back')].forEach((el) => {
      el?.addEventListener('focus', () => { assistTargets.edit = el; });
    });
    document.querySelectorAll('.input-assist-bar').forEach((bar) => {
      const scope = bar.dataset.assistScope === 'edit' ? 'edit' : 'new';
      const fallbackId = scope === 'edit' ? 'edit-card-back' : 'new-card-back';
      bar.querySelectorAll('.assist-key-btn').forEach((btn) => {
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', () => {
          const target = assistTargets[scope] || $(fallbackId);
          ctx.haptic(6);
          applyAssistToTextarea(target, btn.dataset.assistAction, btn.dataset.assistText || '');
        });
      });
    });

    $('btn-add-single')?.addEventListener('click', async () => {
      const front = ($('new-card-front')?.value || '').trim();
      const back = ($('new-card-back')?.value || '').trim();
      if ((!front && !pendingNewImageDataUrl) || (!back && !pendingNewBackImageDataUrl)) {
        showToast('表面と裏面に文字または写真を入力してください');
        return;
      }
      const deck = ctx.getActiveDeck();
      const imageRef = pendingNewImageDataUrl ? await saveImage(pendingNewImageDataUrl) : '';
      const backImageRef = pendingNewBackImageDataUrl ? await saveImage(pendingNewBackImageDataUrl) : '';
      deck.cards.push(normalizeCard({
        category: $('new-card-cat')?.value || '一般',
        front,
        back,
        hint: $('new-card-hint')?.value || '',
        image: imageRef,
        backImage: backImageRef
      }));
      ctx.save();
      $('new-card-front').value = '';
      $('new-card-back').value = '';
      $('new-card-hint').value = '';
      resetNewPhoto('front');
      resetNewPhoto('back');
      refreshHeaderAndFilters();
      renderManageTab();
      showToast('カードを追加しました');
    });

    $('manage-search')?.addEventListener('input', () => {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        manageVisibleCount = CHUNK_SIZE;
        renderManageTab();
      }, 150);
    });

    $('manage-load-more')?.addEventListener('click', () => {
      manageVisibleCount += CHUNK_SIZE;
      renderManageTab();
    });

    $('btn-manage-bulk-toggle')?.addEventListener('click', () => {
      bulkSelectMode = !bulkSelectMode;
      if (!bulkSelectMode) selectedCardIds.clear();
      ctx.haptic(8);
      renderManageTab();
    });

    $('btn-bulk-select-all')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      const matched = getManageMatchedCards(deck);
      const allSelected = matched.length > 0 && matched.every((c) => selectedCardIds.has(c.id));
      if (allSelected) matched.forEach((c) => selectedCardIds.delete(c.id));
      else matched.forEach((c) => selectedCardIds.add(c.id));
      renderManageTab();
    });

    $('btn-bulk-cat')?.addEventListener('click', async () => {
      const deck = ctx.getActiveDeck();
      if (!deck || selectedCardIds.size === 0) return;
      const nextCat = await showPrompt('カテゴリを一括変更', '', { placeholder: '例：第2章・英文法', confirmLabel: '変更' });
      if (!nextCat || !nextCat.trim()) return;
      const cleanCat = nextCat.trim();
      let cnt = 0;
      deck.cards.forEach((c) => {
        if (selectedCardIds.has(c.id)) {
          c.category = cleanCat;
          cnt += 1;
        }
      });
      ctx.save();
      refreshHeaderAndFilters();
      renderManageTab();
      ctx.haptic(10);
      showToast(`${cnt}問のカテゴリを「${cleanCat}」に変更しました`);
    });

    $('btn-bulk-fav')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (!deck || selectedCardIds.size === 0) return;
      const targets = deck.cards.filter((c) => selectedCardIds.has(c.id));
      const shouldPin = targets.some((c) => !c.pinned);
      targets.forEach((c) => { c.pinned = shouldPin; });
      ctx.save();
      refreshHeaderAndFilters();
      renderManageTab();
      ctx.haptic(10);
      showToast(shouldPin ? `${targets.length}問を★お気に入りに登録しました` : `${targets.length}問の★お気に入りを解除しました`);
    });

    $('btn-bulk-del')?.addEventListener('click', async () => {
      const deck = ctx.getActiveDeck();
      if (!deck || selectedCardIds.size === 0) return;
      const cnt = selectedCardIds.size;
      const ok = await showConfirm(`${cnt}問を削除しますか？`, '選択中のカードをこの単語帳から削除します。', {
        confirmLabel: '削除',
        danger: true
      });
      if (!ok) return;
      const removedEntries = [];
      deck.cards.forEach((c, idx) => {
        if (selectedCardIds.has(c.id)) removedEntries.push({ idx, card: c });
      });
      deck.cards = deck.cards.filter((c) => !selectedCardIds.has(c.id));
      selectedCardIds.clear();
      ctx.save();
      refreshHeaderAndFilters();
      renderManageTab();
      showToast(`${removedEntries.length}問を削除しました`, {
        actionLabel: '元に戻す',
        duration: 4500,
        onAction: () => {
          removedEntries.forEach(({ idx, card }) => {
            deck.cards.splice(Math.min(idx, deck.cards.length), 0, card);
          });
          ctx.save();
          refreshHeaderAndFilters();
          renderManageTab();
        }
      });
    });

    // Edit modal events (Front Q + Back A photos + copy/paste + drag&drop)
    const applyEditPhoto = async (file, side) => {
      if (!file) return;
      try {
        const dataUrl = await compressImageFile(file);
        if (side === 'back') {
          editingBackImageRef = dataUrl;
          editingBackImageChanged = true;
          const thumb = $('edit-card-back-image-preview');
          if (thumb) { thumb.src = dataUrl; thumb.classList.remove('hidden'); }
          $('btn-edit-copy-back-image')?.classList.remove('hidden');
          $('btn-edit-remove-back-image')?.classList.remove('hidden');
        } else {
          editingImageRef = dataUrl;
          editingImageChanged = true;
          const thumb = $('edit-card-image-preview');
          if (thumb) { thumb.src = dataUrl; thumb.classList.remove('hidden'); }
          $('btn-edit-copy-image')?.classList.remove('hidden');
          $('btn-edit-remove-image')?.classList.remove('hidden');
        }
      } catch (_) {
        showToast('画像の読み込みに失敗しました');
      }
    };

    $('edit-card-image')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (file) await applyEditPhoto(file, 'front');
      e.target.value = '';
    });

    $('btn-edit-copy-image')?.addEventListener('click', () => copyImageSourceToClipboard(editingImageRef));
    $('btn-edit-paste-image')?.addEventListener('click', async () => {
      const imgFile = await readImageFileFromClipboard();
      if (!imgFile) {
        showToast('クリップボードに写真がありません（スクショや画像をコピーしてから押してください）');
        return;
      }
      ctx.haptic(10);
      await applyEditPhoto(imgFile, 'front');
      showToast('問題(Q)に写真を貼り付けました');
    });

    $('btn-edit-remove-image')?.addEventListener('click', () => {
      editingImageRef = '';
      editingImageChanged = true;
      $('edit-card-image-preview').src = '';
      $('edit-card-image-preview').classList.add('hidden');
      $('btn-edit-copy-image')?.classList.add('hidden');
      $('btn-edit-remove-image').classList.add('hidden');
    });

    $('edit-card-back-image')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (file) await applyEditPhoto(file, 'back');
      e.target.value = '';
    });

    $('btn-edit-copy-back-image')?.addEventListener('click', () => copyImageSourceToClipboard(editingBackImageRef));
    $('btn-edit-paste-back-image')?.addEventListener('click', async () => {
      const imgFile = await readImageFileFromClipboard();
      if (!imgFile) {
        showToast('クリップボードに写真がありません（スクショや画像をコピーしてから押してください）');
        return;
      }
      ctx.haptic(10);
      await applyEditPhoto(imgFile, 'back');
      showToast('答え(A)に写真を貼り付けました');
    });

    $('btn-edit-remove-back-image')?.addEventListener('click', () => {
      editingBackImageRef = '';
      editingBackImageChanged = true;
      $('edit-card-back-image-preview').src = '';
      $('edit-card-back-image-preview').classList.add('hidden');
      $('btn-edit-copy-back-image')?.classList.add('hidden');
      $('btn-edit-remove-back-image').classList.add('hidden');
    });

    $('edit-card-front')?.addEventListener('paste', async (e) => {
      const imgFile = extractPastedImageFile(e);
      if (!imgFile) return;
      e.preventDefault();
      await applyEditPhoto(imgFile, 'front');
      showToast('問題(Q)に写真を貼り付けました');
    });

    $('edit-card-back')?.addEventListener('paste', async (e) => {
      const imgFile = extractPastedImageFile(e);
      if (!imgFile) return;
      e.preventDefault();
      await applyEditPhoto(imgFile, 'back');
      showToast('答え(A)に写真を貼り付けました');
    });

    bindImageDrop($('edit-card-front'), async (f) => {
      await applyEditPhoto(f, 'front');
      showToast('問題(Q)に写真を添付しました');
    });
    bindImageDrop($('edit-card-back'), async (f) => {
      await applyEditPhoto(f, 'back');
      showToast('答え(A)に写真を添付しました');
    });

    // Allow Ctrl+V anywhere while edit modal is open
    document.addEventListener('paste', async (e) => {
      const editModal = $('edit-modal');
      if (!editModal || editModal.classList.contains('hidden')) return;
      if (e.target === $('edit-card-front') || e.target === $('edit-card-back')) return;
      const imgFile = extractPastedImageFile(e);
      if (!imgFile) return;
      e.preventDefault();
      const side = assistTargets.edit === $('edit-card-back') ? 'back' : 'front';
      await applyEditPhoto(imgFile, side);
      showToast(side === 'back' ? '答え(A)に写真を貼り付けました' : '問題(Q)に写真を貼り付けました');
    });

    $('btn-edit-cancel')?.addEventListener('click', closeEditModal);
    $('edit-modal')?.addEventListener('click', (e) => {
      if (e.target === $('edit-modal')) closeEditModal();
    });

    $('btn-edit-save')?.addEventListener('click', async () => {
      const deck = ctx.getActiveDeck();
      const card = deck?.cards.find((c) => c.id === editingCardId);
      if (!card) return;
      const nextFront = $('edit-card-front').value.trim();
      const nextBack = $('edit-card-back').value.trim();
      const hasFrontPhoto = editingImageChanged ? Boolean(editingImageRef) : Boolean(card.image);
      const hasBackPhoto = editingBackImageChanged ? Boolean(editingBackImageRef) : Boolean(card.backImage);
      if ((!nextFront && !hasFrontPhoto) || (!nextBack && !hasBackPhoto)) {
        showToast('表面と裏面に文字または写真が必要です');
        return;
      }
      card.category = $('edit-card-cat').value.trim() || '一般';
      card.front = nextFront;
      card.back = nextBack;
      card.hint = $('edit-card-hint').value.trim();

      if (editingImageChanged) {
        const oldRef = card.image;
        card.image = editingImageRef ? await saveImage(editingImageRef) : '';
        if (oldRef && oldRef !== card.image) deleteImage(oldRef);
      }
      if (editingBackImageChanged) {
        const oldBackRef = card.backImage;
        card.backImage = editingBackImageRef ? await saveImage(editingBackImageRef) : '';
        if (oldBackRef && oldBackRef !== card.backImage) deleteImage(oldBackRef);
      }

      const cb = editingOnSavedCallback;
      ctx.save();
      closeEditModal();
      refreshHeaderAndFilters();
      if (!$('panel-manage').classList.contains('hidden')) renderManageTab();
      if ($('panel-sheet')?.classList.contains('active')) renderSheetTab();
      if (typeof cb === 'function') cb(card);
      showToast('カードを保存しました');
    });
  }

  return {
    open,
    switchTab,
    syncControlsFromSettings,
    refreshHeaderAndFilters,
    updateStartButton,
    renderManageTab,
    openEditModal,
    closeEditModal,
    bindEvents
  };
}
