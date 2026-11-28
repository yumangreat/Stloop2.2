import { escapeHtml } from '../math-renderer.js';
import { normalizeCard } from '../store.js';
import {
  MAX_AI_REQUEST_BYTES,
  loadGeminiApiKey,
  saveGeminiApiKey,
  buildExternalAiPrompt,
  prepareAttachmentForAi,
  estimateAttachmentsPayloadBytes,
  generateCardsFromPhotos
} from '../ai-photo.js';
import { showAlert, showPrompt, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

function formatSizeMb(bytes) {
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

export function createAiPhotoView(ctx) {
  let activeTab = 'direct'; // 'direct' | 'external'
  let styleMode = 'cloze';  // 'cloze' | 'qa' | 'vocab'
  let selectedFiles = [];   // [{ kind: 'image'|'pdf', name, mimeType, base64, byteSize, previewUrl }]
  let draftCards = [];      // [{ category, front, back, hint, selected }]
  let isGenerating = false;

  function switchTab(tab) {
    activeTab = tab;
    $('btn-ai-tab-direct')?.classList.toggle('active', tab === 'direct');
    $('btn-ai-tab-external')?.classList.toggle('active', tab === 'external');
    $('ai-panel-direct')?.classList.toggle('hidden', tab !== 'direct');
    $('ai-panel-external')?.classList.toggle('hidden', tab !== 'external');
  }

  function syncStyleButtons() {
    document.querySelectorAll('.ai-style-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aiStyle === styleMode);
    });
  }

  function renderKeyState() {
    const key = loadGeminiApiKey();
    const input = $('ai-gemini-key-input');
    const status = $('ai-key-status');
    const clearBtn = $('btn-ai-clear-key');
    if (input && document.activeElement !== input) {
      input.value = key;
    }
    if (status) {
      status.textContent = key ? 'APIキー保存済み（この端末のみ）' : '未設定（Google AI Studio で無料取得できます）';
      status.classList.toggle('is-set', Boolean(key));
    }
    clearBtn?.classList.toggle('hidden', !key);
  }

  function renderAttachments() {
    const list = $('ai-photo-preview-list');
    const meta = $('ai-attachment-meta');
    const summary = $('ai-attachment-summary');
    if (!list) return;

    list.innerHTML = '';
    if (selectedFiles.length === 0) {
      list.classList.add('hidden');
      meta?.classList.add('hidden');
      return;
    }

    list.classList.remove('hidden');
    meta?.classList.remove('hidden');

    const payloadBytes = estimateAttachmentsPayloadBytes(selectedFiles);
    const isNearLimit = payloadBytes > MAX_AI_REQUEST_BYTES;
    if (summary) {
      summary.textContent = isNearLimit
        ? `${selectedFiles.length}件（送信サイズ ${formatSizeMb(payloadBytes)}・20MB超過の恐れ）`
        : `${selectedFiles.length}件選択中（送信サイズ ${formatSizeMb(payloadBytes)}）`;
      summary.classList.toggle('ai-size-warn', isNearLimit);
    }

    selectedFiles.forEach((item, idx) => {
      const chip = document.createElement('div');
      if (item.kind === 'pdf') {
        chip.className = 'ai-photo-thumb ai-pdf-thumb';
        chip.title = item.name;
        chip.innerHTML = `
          <span class="ai-pdf-badge">PDF</span>
          <span class="ai-pdf-name">${escapeHtml(item.name)}</span>
          <button type="button" class="ai-photo-remove" aria-label="削除">×</button>
        `;
      } else {
        chip.className = 'ai-photo-thumb';
        chip.innerHTML = `
          <img src="${item.previewUrl}" alt="${escapeHtml(item.name)}">
          <button type="button" class="ai-photo-remove" aria-label="削除">×</button>
        `;
      }
      chip.querySelector('.ai-photo-remove')?.addEventListener('click', () => {
        selectedFiles.splice(idx, 1);
        renderAttachments();
      });
      list.appendChild(chip);
    });
  }

  async function handleFilesAdded(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    let addedCount = 0;
    for (const file of files) {
      try {
        const item = await prepareAttachmentForAi(file, { currentCount: selectedFiles.length });
        selectedFiles.push(item);
        addedCount += 1;
      } catch (err) {
        showToast(err.message || 'ファイルの読み込みに失敗しました');
      }
    }
    if (addedCount > 0) {
      ctx.haptic(8);
    }
    renderAttachments();
  }

  function renderDraftCards() {
    const section = $('ai-draft-section');
    const list = $('ai-draft-list');
    const addBtn = $('btn-ai-add-selected');
    const summaryEl = $('ai-draft-summary');
    if (!section || !list) return;

    if (draftCards.length === 0) {
      section.classList.add('hidden');
      return;
    }
    section.classList.remove('hidden');
    list.innerHTML = '';

    const selectedCount = draftCards.filter((c) => c.selected).length;
    if (summaryEl) summaryEl.textContent = `${selectedCount} / ${draftCards.length} 問を選択中`;
    if (addBtn) {
      addBtn.disabled = selectedCount === 0;
      addBtn.textContent = `選択した ${selectedCount}問 を単語帳に追加`;
    }

    draftCards.forEach((draft, idx) => {
      const row = document.createElement('div');
      row.className = 'ai-draft-item' + (draft.selected ? '' : ' is-unselected');
      row.innerHTML = `
        <div class="ai-draft-head">
          <label class="ai-draft-check-label">
            <input type="checkbox" class="ai-draft-chk" ${draft.selected ? 'checked' : ''}>
            <span class="ai-draft-num">#${idx + 1}</span>
          </label>
          <input type="text" class="ai-draft-cat-input" value="${escapeHtml(draft.category)}" placeholder="カテゴリ">
        </div>
        <textarea class="ai-draft-textarea ai-draft-front" rows="2" placeholder="問題（表面）">${escapeHtml(draft.front)}</textarea>
        <textarea class="ai-draft-textarea ai-draft-back" rows="2" placeholder="答え（裏面）">${escapeHtml(draft.back)}</textarea>
        <input type="text" class="ai-draft-hint-input" value="${escapeHtml(draft.hint)}" placeholder="ヒント（任意）">
      `;

      row.querySelector('.ai-draft-chk')?.addEventListener('change', (e) => {
        draft.selected = e.target.checked;
        row.classList.toggle('is-unselected', !draft.selected);
        const cnt = draftCards.filter((c) => c.selected).length;
        if (summaryEl) summaryEl.textContent = `${cnt} / ${draftCards.length} 問を選択中`;
        if (addBtn) {
          addBtn.disabled = cnt === 0;
          addBtn.textContent = `選択した ${cnt}問 を単語帳に追加`;
        }
      });
      row.querySelector('.ai-draft-cat-input')?.addEventListener('input', (e) => {
        draft.category = e.target.value;
      });
      row.querySelector('.ai-draft-front')?.addEventListener('input', (e) => {
        draft.front = e.target.value;
      });
      row.querySelector('.ai-draft-back')?.addEventListener('input', (e) => {
        draft.back = e.target.value;
      });
      row.querySelector('.ai-draft-hint-input')?.addEventListener('input', (e) => {
        draft.hint = e.target.value;
      });
      list.appendChild(row);
    });
  }

  async function copyExternalPrompt(mode) {
    const promptText = buildExternalAiPrompt({
      mode,
      style: styleMode,
      unorderedEnabled: ctx.appData.unorderedEnabled !== false,
      unorderedDelimiters: ctx.appData.unorderedDelimiters
    });
    const label = mode === 'csv' ? 'CSV作成用プロンプト' : 'テキスト作成用プロンプト';
    try {
      await navigator.clipboard.writeText(promptText);
      showToast(`${label}をコピーしました`);
    } catch (_) {
      await showPrompt(`${label}（コピーしてください）`, promptText, { confirmLabel: '閉じる' });
    }
  }

  function open(initialTab = 'direct') {
    switchTab(initialTab);
    syncStyleButtons();
    renderKeyState();
    renderAttachments();
    renderDraftCards();
    $('ai-photo-modal')?.classList.remove('hidden');
  }

  function close() {
    $('ai-photo-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    $('btn-open-ai-photo')?.addEventListener('click', () => {
      ctx.haptic(8);
      open('direct');
    });
    $('btn-ai-photo-close')?.addEventListener('click', close);
    $('ai-photo-modal')?.addEventListener('click', (e) => {
      if (e.target === $('ai-photo-modal')) close();
    });

    $('btn-ai-tab-direct')?.addEventListener('click', () => switchTab('direct'));
    $('btn-ai-tab-external')?.addEventListener('click', () => switchTab('external'));

    document.querySelectorAll('.ai-style-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        styleMode = btn.dataset.aiStyle || 'cloze';
        syncStyleButtons();
      });
    });

    $('btn-ai-save-key')?.addEventListener('click', () => {
      const val = ($('ai-gemini-key-input')?.value || '').trim();
      if (!val) {
        showToast('APIキーを入力してください');
        return;
      }
      saveGeminiApiKey(val);
      renderKeyState();
      ctx.haptic(10);
      showToast('APIキーをこの端末に保存しました');
    });

    $('btn-ai-clear-key')?.addEventListener('click', () => {
      saveGeminiApiKey('');
      const inp = $('ai-gemini-key-input');
      if (inp) inp.value = '';
      renderKeyState();
      showToast('APIキーを削除しました');
    });

    $('ai-camera-file-input')?.addEventListener('change', async (e) => {
      const files = e.target.files;
      await handleFilesAdded(files);
      e.target.value = '';
    });

    $('ai-photo-file-input')?.addEventListener('change', async (e) => {
      const files = e.target.files;
      await handleFilesAdded(files);
      e.target.value = '';
    });

    $('btn-ai-clear-files')?.addEventListener('click', () => {
      selectedFiles = [];
      renderAttachments();
    });

    $('btn-ai-generate')?.addEventListener('click', async () => {
      if (isGenerating) return;
      const inputVal = ($('ai-gemini-key-input')?.value || '').trim();
      const apiKey = inputVal || loadGeminiApiKey();
      if (!apiKey) {
        await showAlert('APIキーが必要です', 'Google AI Studio で取得した無料の Gemini API キーを入力するか、「外部AIで作成（キー不要）」タブをご利用ください。');
        return;
      }
      if (inputVal && inputVal !== loadGeminiApiKey()) {
        saveGeminiApiKey(inputVal);
        renderKeyState();
      }
      if (selectedFiles.length === 0) {
        showToast('まずは写真またはPDFを選択してください');
        return;
      }

      isGenerating = true;
      const btn = $('btn-ai-generate');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'AIが資料を解析中...';
      }

      try {
        const extraNote = ($('ai-extra-note')?.value || '').trim();
        const { cards } = await generateCardsFromPhotos({
          apiKey,
          photos: selectedFiles,
          style: styleMode,
          extraNote,
          unorderedEnabled: ctx.appData.unorderedEnabled !== false,
          unorderedDelimiters: ctx.appData.unorderedDelimiters
        });
        draftCards = cards;
        renderDraftCards();
        ctx.haptic(14);
        showToast(`${cards.length}問の候補を作成しました`);
      } catch (err) {
        await showAlert('AI生成エラー', err.message || '生成に失敗しました');
      } finally {
        isGenerating = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'AIで問題を生成';
        }
      }
    });

    $('btn-ai-select-all')?.addEventListener('click', () => {
      draftCards.forEach((c) => { c.selected = true; });
      renderDraftCards();
    });

    $('btn-ai-clear-all')?.addEventListener('click', () => {
      draftCards.forEach((c) => { c.selected = false; });
      renderDraftCards();
    });

    $('btn-ai-add-selected')?.addEventListener('click', () => {
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      const chosen = draftCards
        .filter((c) => c.selected && c.front.trim() && c.back.trim())
        .map((c) => normalizeCard({
          category: c.category || '一般',
          front: c.front,
          back: c.back,
          hint: c.hint
        }));
      if (chosen.length === 0) {
        showToast('追加する問題を選択してください');
        return;
      }
      deck.cards.push(...chosen);
      ctx.save();
      ctx.refreshDeckAfterAiImport();
      selectedFiles = [];
      draftCards = [];
      renderAttachments();
      renderDraftCards();
      close();
      ctx.haptic(14);
      showToast(`${chosen.length}問を単語帳に追加しました`);
    });

    $('btn-ai-copy-csv-prompt')?.addEventListener('click', () => copyExternalPrompt('csv'));
    $('btn-ai-copy-text-prompt')?.addEventListener('click', () => copyExternalPrompt('text'));
  }

  return {
    open,
    close,
    copyExternalPrompt,
    bindEvents
  };
}
