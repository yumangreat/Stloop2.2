import { normalizeCard } from '../store.js';
import { escapeHtml } from '../math-renderer.js';
import { compressImageFile } from '../image-db.js';
import {
  loadGeminiApiKey,
  saveGeminiApiKey,
  buildExternalPrompt,
  generateCardsFromAttachments
} from '../ai-photo.js';
import { showAlert, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

export function createAiPhotoView(ctx) {
  let activeTab = 'direct';
  let activeStyle = 'cloze';
  let attachments = []; // [{ name, mimeType, base64, previewUrl, isPdf, size }]
  let drafts = [];      // [{ selected, category, front, back, hint }]

  function syncKeyUI() {
    const key = loadGeminiApiKey();
    const inp = $('ai-gemini-key-input');
    const status = $('ai-key-status');
    const clearBtn = $('btn-ai-clear-key');
    if (inp) inp.value = key ? '••••••••••••' : '';
    if (status) status.textContent = key ? 'APIキー保存済み（この端末のみ）' : '未設定';
    clearBtn?.classList.toggle('hidden', !key);
  }

  function switchTab(tab) {
    activeTab = tab === 'external' ? 'external' : 'direct';
    $('btn-ai-tab-direct')?.classList.toggle('active', activeTab === 'direct');
    $('btn-ai-tab-external')?.classList.toggle('active', activeTab === 'external');
    $('ai-panel-direct')?.classList.toggle('hidden', activeTab !== 'direct');
    $('ai-panel-external')?.classList.toggle('hidden', activeTab !== 'external');
  }

  function renderAttachments() {
    const meta = $('ai-attachment-meta');
    const summary = $('ai-attachment-summary');
    const list = $('ai-photo-preview-list');
    if (!list) return;

    list.innerHTML = '';
    const hasFiles = attachments.length > 0;
    meta?.classList.toggle('hidden', !hasFiles);
    list.classList.toggle('hidden', !hasFiles);
    if (!hasFiles) return;

    const totalKb = Math.round(attachments.reduce((s, a) => s + (a.size || 0), 0) / 1024);
    if (summary) summary.textContent = `${attachments.length}件添付中（約${totalKb}KB）`;

    attachments.forEach((att, idx) => {
      const box = document.createElement('div');
      box.className = att.isPdf ? 'ai-pdf-thumb' : 'ai-photo-thumb';
      if (att.isPdf) {
        box.innerHTML = `<span>PDF</span><small>${escapeHtml(att.name)}</small>`;
      } else {
        box.innerHTML = `<img src="${att.previewUrl}" alt="${escapeHtml(att.name)}">`;
      }
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ai-photo-remove';
      del.textContent = '×';
      del.addEventListener('click', () => {
        attachments.splice(idx, 1);
        renderAttachments();
      });
      box.appendChild(del);
      list.appendChild(box);
    });
  }

  function renderDrafts() {
    const sec = $('ai-draft-section');
    const list = $('ai-draft-list');
    const sum = $('ai-draft-summary');
    if (!sec || !list) return;

    sec.classList.toggle('hidden', drafts.length === 0);
    if (drafts.length === 0) return;

    const selCount = drafts.filter((d) => d.selected).length;
    if (sum) sum.textContent = `${selCount} / ${drafts.length} 問を選択中`;
    list.innerHTML = '';

    drafts.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'ai-draft-item' + (d.selected ? '' : ' is-unselected');
      row.innerHTML = `
        <div class="ai-draft-head">
          <label class="ai-draft-check-label">
            <input type="checkbox" class="ai-draft-chk" ${d.selected ? 'checked' : ''}>
          </label>
          <input type="text" class="ai-draft-cat-input" value="${escapeHtml(d.category)}">
        </div>
        <textarea class="ai-draft-textarea ai-draft-q" rows="2">${escapeHtml(d.front)}</textarea>
        <textarea class="ai-draft-textarea ai-draft-a" rows="2">${escapeHtml(d.back)}</textarea>
      `;
      row.querySelector('.ai-draft-chk')?.addEventListener('change', (e) => {
        d.selected = e.target.checked;
        row.classList.toggle('is-unselected', !d.selected);
        if (sum) sum.textContent = `${drafts.filter((x) => x.selected).length} / ${drafts.length} 問を選択中`;
      });
      row.querySelector('.ai-draft-cat-input')?.addEventListener('input', (e) => { d.category = e.target.value; });
      row.querySelector('.ai-draft-q')?.addEventListener('input', (e) => { d.front = e.target.value; });
      row.querySelector('.ai-draft-a')?.addEventListener('input', (e) => { d.back = e.target.value; });
      list.appendChild(row);
    });
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const f of files) {
      if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
        const b64 = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '');
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(f);
        });
        attachments.push({ name: f.name, mimeType: 'application/pdf', base64: b64, previewUrl: '', isPdf: true, size: f.size });
      } else if (f.type.startsWith('image/')) {
        const dataUrl = await compressImageFile(f, { maxDim: 1280, quality: 0.8 });
        const b64 = dataUrl.split(',')[1] || '';
        const mime = (dataUrl.match(/^data:(image\/[^;]+);/i) || [])[1] || 'image/jpeg';
        attachments.push({ name: f.name || 'image.jpg', mimeType: mime, base64: b64, previewUrl: dataUrl, isPdf: false, size: Math.round(b64.length * 0.75) });
      }
    }
    renderAttachments();
  }

  async function copyExternalPrompt(mode = 'csv') {
    const text = buildExternalPrompt(mode, activeStyle);
    try {
      await navigator.clipboard.writeText(text);
      showToast(mode === 'text' ? 'テキスト作成用プロンプトをコピーしました' : 'CSV作成用プロンプトをコピーしました');
    } catch (_) {
      await showAlert('プロンプトをコピーしてください', text);
    }
  }

  function close() {
    $('ai-photo-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    $('btn-open-ai-photo')?.addEventListener('click', () => {
      ctx.haptic(8);
      syncKeyUI();
      $('ai-photo-modal')?.classList.remove('hidden');
    });

    $('btn-ai-photo-close')?.addEventListener('click', close);
    $('ai-photo-modal')?.addEventListener('click', (e) => {
      if (e.target === $('ai-photo-modal')) close();
    });

    $('btn-ai-tab-direct')?.addEventListener('click', () => switchTab('direct'));
    $('btn-ai-tab-external')?.addEventListener('click', () => switchTab('external'));

    document.querySelectorAll('.ai-style-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeStyle = btn.dataset.aiStyle || 'cloze';
        document.querySelectorAll('.ai-style-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    $('btn-ai-save-key')?.addEventListener('click', () => {
      const val = ($('ai-gemini-key-input')?.value || '').trim();
      if (!val || val.startsWith('••')) {
        showToast('APIキーを入力してください');
        return;
      }
      saveGeminiApiKey(val);
      syncKeyUI();
      showToast('Gemini APIキーを保存しました');
    });

    $('btn-ai-clear-key')?.addEventListener('click', () => {
      saveGeminiApiKey('');
      syncKeyUI();
      showToast('APIキーを削除しました');
    });

    $('ai-camera-file-input')?.addEventListener('change', async (e) => {
      await addFiles(e.target.files);
      e.target.value = '';
    });

    $('ai-photo-file-input')?.addEventListener('change', async (e) => {
      await addFiles(e.target.files);
      e.target.value = '';
    });

    $('btn-ai-clear-files')?.addEventListener('click', () => {
      attachments = [];
      renderAttachments();
    });

    $('btn-ai-generate')?.addEventListener('click', async () => {
      const btn = $('btn-ai-generate');
      const apiKey = loadGeminiApiKey();
      if (!apiKey) {
        showToast('先にGemini APIキーを保存してください');
        return;
      }
      if (attachments.length === 0) {
        showToast('写真またはPDFを選んでください');
        return;
      }
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'AIで問題を作成中...';
      try {
        const cards = await generateCardsFromAttachments({
          apiKey,
          attachments,
          style: activeStyle,
          extraNote: ($('ai-extra-note')?.value || '').trim()
        });
        drafts = cards.map((c) => ({ ...c, selected: true }));
        renderDrafts();
        showToast(`${drafts.length}問の候補を作成しました`);
      } catch (err) {
        await showAlert('AI生成エラー', err.message || '問題生成に失敗しました');
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });

    $('btn-ai-select-all')?.addEventListener('click', () => {
      drafts.forEach((d) => { d.selected = true; });
      renderDrafts();
    });

    $('btn-ai-clear-all')?.addEventListener('click', () => {
      drafts.forEach((d) => { d.selected = false; });
      renderDrafts();
    });

    $('btn-ai-add-selected')?.addEventListener('click', () => {
      const picked = drafts.filter((d) => d.selected && d.front.trim() && d.back.trim());
      if (picked.length === 0) {
        showToast('追加する問題を選択してください');
        return;
      }
      const deck = ctx.getActiveDeck();
      if (!deck) return;
      picked.forEach((d) => deck.cards.push(normalizeCard(d)));
      ctx.save();
      drafts = [];
      attachments = [];
      renderAttachments();
      renderDrafts();
      close();
      ctx.refreshDeckAfterAiImport();
      showToast(`${picked.length}問を単語帳に追加しました`);
    });

    $('btn-ai-copy-csv-prompt')?.addEventListener('click', () => copyExternalPrompt('csv'));
    $('btn-ai-copy-text-prompt')?.addEventListener('click', () => copyExternalPrompt('text'));
  }

  return {
    bindEvents,
    close,
    copyExternalPrompt
  };
}
