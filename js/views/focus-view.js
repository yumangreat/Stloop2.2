import {
  createFocusEngine,
  NOISE_CHANNELS,
  NOISE_PRESETS,
  parseMusicEmbedUrl,
  loadEmbedBookmarks,
  saveEmbedBookmarks
} from '../focus-audio.js';
import {
  loadYoutubeApiKey,
  saveYoutubeApiKey,
  getGasRelayEndpoint,
  getYoutubeCacheStats,
  clearYoutubeSearchCache,
  getYoutubeDirectSearchUrl,
  searchYoutubeHybrid,
  watchBgmAuth,
  getBgmCurrentUser,
  subscribeSharedBgm,
  addSharedBgmItem,
  deleteSharedBgmItem
} from '../youtube-bgm-service.js';
import { RECOMMENDED_FIRESTORE_RULES, isPermissionError } from '../social-service.js';
import { escapeHtml } from '../math-renderer.js';
import { showAlert, showConfirm, showPrompt, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

function formatMMSS(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function formatTrackTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function normalizeCompareEmbedUrl(url) {
  return String(url || '').replace(/[?&]autoplay=1/g, '').trim();
}

export function createFocusView(ctx) {
  const engine = createFocusEngine();
  let activeTab = 'timer'; // 'timer' | 'audio' | 'music'
  let activeMusicSubTab = 'search'; // 'search' | 'library' | 'local'
  let seeking = false;
  let activeEmbed = null;
  let embedBookmarks = loadEmbedBookmarks();
  let ytResults = [];
  let ytSearching = false;
  let sharedBgmItems = [];
  let sharedBgmUnsub = null;
  let sharedBgmPermissionDenied = false;
  let bgmUser = null;

  const mixerSliders = new Map();
  const mixerValEls = new Map();
  const mixerRowEls = new Map();

  function switchTab(tab) {
    activeTab = ['timer', 'audio', 'music'].includes(tab) ? tab : 'timer';
    $('btn-focus-tab-timer')?.classList.toggle('active', activeTab === 'timer');
    $('btn-focus-tab-audio')?.classList.toggle('active', activeTab === 'audio');
    $('btn-focus-tab-music')?.classList.toggle('active', activeTab === 'music');
    $('focus-panel-timer')?.classList.toggle('hidden', activeTab !== 'timer');
    $('focus-panel-audio')?.classList.toggle('hidden', activeTab !== 'audio');
    $('focus-panel-music')?.classList.toggle('hidden', activeTab !== 'music');
  }

  function switchMusicSubTab(sub) {
    activeMusicSubTab = ['search', 'library', 'local'].includes(sub) ? sub : 'search';
    $('btn-music-sub-search')?.classList.toggle('active', activeMusicSubTab === 'search');
    $('btn-music-sub-library')?.classList.toggle('active', activeMusicSubTab === 'library');
    $('btn-music-sub-local')?.classList.toggle('active', activeMusicSubTab === 'local');
    $('music-subpanel-search')?.classList.toggle('hidden', activeMusicSubTab !== 'search');
    $('music-subpanel-library')?.classList.toggle('hidden', activeMusicSubTab !== 'library');
    $('music-subpanel-local')?.classList.toggle('hidden', activeMusicSubTab !== 'local');
  }

  function buildNoiseMixerDOM() {
    const list = $('noise-mixer-list');
    if (!list) return;
    list.innerHTML = '';
    mixerSliders.clear();
    mixerValEls.clear();
    mixerRowEls.clear();

    NOISE_CHANNELS.forEach((ch) => {
      const row = document.createElement('div');
      row.className = 'noise-ch-row';
      row.innerHTML = `
        <div class="noise-ch-head">
          <div class="noise-ch-titles">
            <span class="noise-ch-name">${escapeHtml(ch.label)}</span>
            <span class="noise-ch-desc">${escapeHtml(ch.desc)}</span>
          </div>
          <span class="noise-pct-val" data-ch-val="${ch.id}">0%</span>
        </div>
        <input type="range" class="focus-vol-slider noise-ch-slider" data-ch-id="${ch.id}" min="0" max="100" value="0" aria-label="${escapeHtml(ch.label)}の音量">
      `;
      const slider = row.querySelector('.noise-ch-slider');
      const valEl = row.querySelector('[data-ch-val]');

      slider?.addEventListener('input', (e) => {
        const v = Number(e.target.value) || 0;
        if (valEl) valEl.textContent = `${v}%`;
        row.classList.toggle('is-active', v > 0);
        engine.setNoiseChannel(ch.id, v);
      });

      mixerSliders.set(ch.id, slider);
      mixerValEls.set(ch.id, valEl);
      mixerRowEls.set(ch.id, row);
      list.appendChild(row);
    });
  }

  function syncEmbedIndicator() {
    const st = engine.getState();
    const audioActive = st.ambientPlaying || st.musicPlaying || Boolean(activeEmbed);
    $('focus-active-dot')?.classList.toggle('hidden', !(st.running || audioActive));

    const studyPill = $('btn-study-focus');
    const studyLabel = $('study-focus-label');
    if (studyPill && studyLabel && !st.running) {
      studyPill.classList.toggle('is-audio', audioActive);
      studyLabel.textContent = audioActive ? '♪' : '集中';
    }
  }

  function syncYoutubeApiUI() {
    const personalKey = loadYoutubeApiKey();
    const hasGas = Boolean(getGasRelayEndpoint());
    const cacheStats = getYoutubeCacheStats();

    const keyInp = $('input-yt-api-key');
    const clearBtn = $('btn-yt-clear-key');
    const keyStatus = $('yt-key-status');
    const summaryBadge = $('yt-api-summary-badge');

    if (keyInp) keyInp.value = personalKey ? '••••••••••••' : '';
    clearBtn?.classList.toggle('hidden', !personalKey);

    if (keyStatus) {
      if (personalKey && hasGas) keyStatus.textContent = `個人キー優先＋GAS共有枠（キャッシュ ${cacheStats.count}件）`;
      else if (personalKey) keyStatus.textContent = `個人APIキー使用中（キャッシュ ${cacheStats.count}件）`;
      else if (hasGas) keyStatus.textContent = `GAS共有枠モード（キャッシュ ${cacheStats.count}件）`;
      else keyStatus.textContent = 'API未設定（個人キー登録で検索可）';
    }
    if (summaryBadge) {
      summaryBadge.textContent = personalKey ? '個人キー設定済' : (hasGas ? 'GAS共有枠' : '未設定');
    }
  }

  function saveItemToPersonalBookmarks(item, customTitle = '') {
    if (!item) return;
    const cleanUrl = normalizeCompareEmbedUrl(item.cleanEmbedUrl || item.embedUrl);
    const entry = {
      service: item.service || 'youtube',
      serviceLabel: item.serviceLabel || 'YouTube',
      embedUrl: cleanUrl,
      openUrl: item.openUrl || cleanUrl,
      height: Number(item.height) || 220,
      thumbnail: item.thumbnail || '',
      channelTitle: item.channelTitle || '',
      title: String(customTitle || item.title || item.defaultTitle || 'BGM').trim()
    };
    embedBookmarks = [
      entry,
      ...embedBookmarks.filter((b) => normalizeCompareEmbedUrl(b.embedUrl) !== cleanUrl)
    ];
    saveEmbedBookmarks(embedBookmarks);
    renderLibraryLists();
    ctx.haptic(10);
    showToast(`「${entry.title}」をマイ保存に追加しました`);
  }

  async function shareItemToLibrary(item, customTitle = '') {
    if (!item) return;
    const user = getBgmCurrentUser();
    if (!user) {
      showToast('共有BGM図書館へ追加するにはホーム右上のクラウド同期からGoogleログインしてください');
      return;
    }
    const cleanUrl = normalizeCompareEmbedUrl(item.cleanEmbedUrl || item.embedUrl);
    if (sharedBgmItems.some((s) => normalizeCompareEmbedUrl(s.embedUrl) === cleanUrl)) {
      showToast('この曲はすでに共有BGM図書館に登録されています');
      return;
    }
    const titleToUse = customTitle || item.title || item.defaultTitle || 'BGM';
    try {
      await addSharedBgmItem({ ...item, title: titleToUse, cleanEmbedUrl: cleanUrl });
      ctx.haptic(12);
      showToast(`「${titleToUse}」を共有BGM図書館に追加しました`);
    } catch (err) {
      if (isPermissionError(err)) {
        sharedBgmPermissionDenied = true;
        renderLibraryLists();
        showToast('Firestoreルールに sharedBgm を追加してください（BGM図書館タブからコピーできます）');
      } else {
        await showAlert('共有エラー', err.message || '共有BGMへの追加に失敗しました');
      }
    }
  }

  function mountEmbedPlayer(parsed, rawUrl = '') {
    const card = $('embed-player-card');
    const wrap = $('embed-iframe-wrap');
    const badge = $('embed-service-badge');
    const nowTitle = $('embed-now-title');
    const openLink = $('link-embed-open-app');
    const inp = $('input-embed-url');
    if (!card || !wrap || !parsed) return;

    activeEmbed = { ...parsed };
    if (inp && rawUrl) inp.value = rawUrl;
    if (badge) {
      badge.textContent = parsed.serviceLabel || 'Music';
      badge.className = `embed-service-badge ${parsed.service || ''}`;
    }
    if (nowTitle) {
      nowTitle.textContent = parsed.title || parsed.defaultTitle || '';
    }
    if (openLink) openLink.href = parsed.openUrl || parsed.embedUrl;

    wrap.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.src = parsed.embedUrl;
    iframe.style.width = '100%';
    iframe.style.height = `${Number(parsed.height) || 220}px`;
    iframe.style.border = '0';
    iframe.style.borderRadius = '12px';
    iframe.loading = 'eager';
    iframe.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
    iframe.setAttribute('allowfullscreen', '');
    if (parsed.service === 'apple') {
      iframe.setAttribute('sandbox', 'allow-forms allow-popups allow-same-origin allow-scripts allow-storage-access-by-user-activation allow-top-navigation-by-user-activation');
    }
    wrap.appendChild(iframe);

    card.classList.remove('hidden');
    renderLibraryLists();
    renderYoutubeResults();
    syncEmbedIndicator();
  }

  function clearEmbedPlayer() {
    activeEmbed = null;
    const wrap = $('embed-iframe-wrap');
    if (wrap) wrap.innerHTML = '';
    $('embed-player-card')?.classList.add('hidden');
    const modal = $('focus-modal');
    if (modal?.classList.contains('is-minimized')) {
      modal.classList.remove('is-minimized');
      modal.classList.add('hidden');
    }
    renderLibraryLists();
    renderYoutubeResults();
    syncEmbedIndicator();
  }

  function renderYoutubeResults() {
    const list = $('yt-search-results');
    if (!list) return;
    list.innerHTML = '';

    if (ytSearching) {
      list.innerHTML = '<div class="cloud-status-msg">YouTubeを検索中...</div>';
      return;
    }

    if (ytResults.length === 0) return;

    const activeNorm = activeEmbed ? normalizeCompareEmbedUrl(activeEmbed.embedUrl) : '';

    ytResults.forEach((item) => {
      const isPlaying = activeNorm && normalizeCompareEmbedUrl(item.cleanEmbedUrl) === activeNorm;
      const card = document.createElement('div');
      card.className = 'yt-result-card' + (isPlaying ? ' is-playing' : '');
      card.innerHTML = `
        <img class="yt-result-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy">
        <div class="yt-result-body">
          <div class="yt-result-title">${escapeHtml(item.title)}</div>
          <div class="yt-result-chan">${escapeHtml(item.channelTitle || 'YouTube')}</div>
          <div class="yt-result-actions">
            <button type="button" class="mini-link-btn primary-pill btn-yt-play">${isPlaying ? '再生中' : '▶ 再生'}</button>
            <button type="button" class="mini-link-btn btn-yt-bm" title="マイ保存に追加">★ 保存</button>
            <button type="button" class="mini-link-btn btn-yt-share" title="みんなの共有BGM図書館へ追加">共有</button>
          </div>
        </div>
      `;

      const playHandler = () => {
        ctx.haptic(10);
        mountEmbedPlayer(item, item.openUrl);
      };
      card.querySelector('.yt-result-thumb')?.addEventListener('click', playHandler);
      card.querySelector('.btn-yt-play')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playHandler();
      });
      card.querySelector('.btn-yt-bm')?.addEventListener('click', (e) => {
        e.stopPropagation();
        saveItemToPersonalBookmarks(item);
      });
      card.querySelector('.btn-yt-share')?.addEventListener('click', (e) => {
        e.stopPropagation();
        shareItemToLibrary(item);
      });

      list.appendChild(card);
    });
  }

  function renderLibraryLists() {
    const filterTokens = String($('input-bgm-filter')?.value || '')
      .trim()
      .toLowerCase()
      .split(/[\s　]+/)
      .filter(Boolean);

    const matchesFilter = (item) => {
      if (filterTokens.length === 0) return true;
      const hay = `${item.title || ''} ${item.channelTitle || ''} ${item.serviceLabel || ''} ${item.addedByName || ''}`.toLowerCase();
      return filterTokens.every((tk) => hay.includes(tk));
    };

    const activeNorm = activeEmbed ? normalizeCompareEmbedUrl(activeEmbed.embedUrl) : '';

    // 1. Shared BGM Library (Firestore)
    const sharedList = $('bgm-shared-list');
    const sharedNotice = $('bgm-shared-notice');
    const sharedNoticeText = $('bgm-shared-notice-text');
    const copyRulesBtn = $('btn-bgm-copy-rules');
    const sharedCount = $('bgm-shared-count');

    if (sharedList) {
      sharedList.innerHTML = '';
      if (!bgmUser) {
        if (sharedCount) sharedCount.textContent = '';
        if (sharedNotice && sharedNoticeText) {
          sharedNotice.classList.remove('hidden');
          sharedNoticeText.textContent = 'Googleログイン（クラウド同期）すると、友達と共有BGM図書館を使えます。';
          copyRulesBtn?.classList.add('hidden');
        }
      } else if (sharedBgmPermissionDenied) {
        if (sharedCount) sharedCount.textContent = '';
        if (sharedNotice && sharedNoticeText) {
          sharedNotice.classList.remove('hidden');
          sharedNoticeText.textContent = '共有BGM図書館を使うには Firebase Console の Firestore ルールを更新してください。';
          copyRulesBtn?.classList.remove('hidden');
        }
      } else {
        sharedNotice?.classList.add('hidden');
        const filtered = sharedBgmItems.filter(matchesFilter);
        if (sharedCount) sharedCount.textContent = `${filtered.length}曲`;
        if (filtered.length === 0) {
          sharedList.innerHTML = `<div class="muted-small" style="text-align:center;padding:12px 6px;">${
            sharedBgmItems.length === 0
              ? 'まだ共有BGMがありません。YouTube検索やURL読み込みから「共有BGMに追加」でみんなと共有できます。'
              : '一致する共有BGMがありません'
          }</div>`;
        } else {
          filtered.forEach((item) => {
            const isPlaying = activeNorm && normalizeCompareEmbedUrl(item.embedUrl) === activeNorm;
            const isMine = bgmUser && item.addedByUid === bgmUser.uid;
            const row = document.createElement('div');
            row.className = 'bgm-lib-row' + (isPlaying ? ' active' : '');
            row.innerHTML = `
              ${item.thumbnail ? `<img class="bgm-lib-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy">` : ''}
              <div class="bgm-lib-info">
                <div class="bgm-lib-title-line">
                  <span class="embed-service-tag ${escapeHtml(item.service || '')}">${escapeHtml(item.serviceLabel || 'BGM')}</span>
                  <span class="embed-bookmark-title">${escapeHtml(item.title || '共有BGM')}</span>
                </div>
                <div class="bgm-lib-sub">${escapeHtml(item.channelTitle ? `${item.channelTitle} ・ ` : '')}by ${escapeHtml(item.addedByName || 'メンバー')}</div>
              </div>
              <div class="bgm-lib-btns">
                <button type="button" class="mini-link-btn btn-lib-bm" title="マイ保存にコピー">★</button>
                ${isMine ? '<button type="button" class="mini-link-btn danger-link btn-lib-del">削除</button>' : ''}
              </div>
            `;
            row.addEventListener('click', (e) => {
              if (e.target.closest('button')) return;
              ctx.haptic(8);
              const playUrl = item.service === 'youtube' && !item.embedUrl.includes('autoplay=1')
                ? `${item.embedUrl}${item.embedUrl.includes('?') ? '&' : '?'}autoplay=1`
                : item.embedUrl;
              mountEmbedPlayer({ ...item, embedUrl: playUrl, cleanEmbedUrl: item.embedUrl }, item.openUrl);
            });
            row.querySelector('.btn-lib-bm')?.addEventListener('click', (e) => {
              e.stopPropagation();
              saveItemToPersonalBookmarks(item);
            });
            row.querySelector('.btn-lib-del')?.addEventListener('click', async (e) => {
              e.stopPropagation();
              const ok = await showConfirm('共有BGMを削除しますか？', item.title, { confirmLabel: '削除', danger: true });
              if (!ok) return;
              try {
                await deleteSharedBgmItem(item.id);
                showToast('共有BGMから削除しました');
              } catch (err) {
                await showAlert('削除エラー', err.message || '削除に失敗しました');
              }
            });
            sharedList.appendChild(row);
          });
        }
      }
    }

    // 2. Personal Local Bookmarks
    const localList = $('embed-bookmark-list');
    const localCount = $('bgm-local-count');
    if (localList) {
      localList.innerHTML = '';
      const filteredLocal = embedBookmarks.filter(matchesFilter);
      if (localCount) localCount.textContent = `${filteredLocal.length}曲`;
      if (filteredLocal.length === 0) {
        localList.innerHTML = `<div class="muted-small" style="text-align:center;padding:10px 6px;">${
          embedBookmarks.length === 0
            ? '保存した曲はまだありません（API消費ゼロでいつでも再生できます）'
            : '一致するマイ保存がありません'
        }</div>`;
      } else {
        filteredLocal.forEach((bm) => {
          const isPlaying = activeNorm && normalizeCompareEmbedUrl(bm.embedUrl) === activeNorm;
          const row = document.createElement('div');
          row.className = 'embed-bookmark-row' + (isPlaying ? ' active' : '');
          row.innerHTML = `
            <div class="embed-bookmark-info">
              <span class="embed-service-tag ${escapeHtml(bm.service || '')}">${escapeHtml(bm.serviceLabel || 'BGM')}</span>
              <span class="embed-bookmark-title">${escapeHtml(bm.title || bm.defaultTitle || 'プレイリスト')}</span>
            </div>
            <div class="bgm-lib-btns">
              <button type="button" class="mini-link-btn btn-bm-share" title="共有BGM図書館へ共有">共有</button>
              <button type="button" class="mini-link-btn danger-link btn-del-bm">削除</button>
            </div>
          `;
          row.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            ctx.haptic(8);
            const playUrl = bm.service === 'youtube' && !bm.embedUrl.includes('autoplay=1')
              ? `${bm.embedUrl}${bm.embedUrl.includes('?') ? '&' : '?'}autoplay=1`
              : bm.embedUrl;
            mountEmbedPlayer({ ...bm, embedUrl: playUrl, cleanEmbedUrl: bm.embedUrl }, bm.openUrl || bm.embedUrl);
          });
          row.querySelector('.btn-bm-share')?.addEventListener('click', (e) => {
            e.stopPropagation();
            shareItemToLibrary(bm);
          });
          row.querySelector('.btn-del-bm')?.addEventListener('click', (e) => {
            e.stopPropagation();
            embedBookmarks = embedBookmarks.filter((x) => x !== bm);
            saveEmbedBookmarks(embedBookmarks);
            renderLibraryLists();
            showToast('マイ保存から削除しました');
          });
          localList.appendChild(row);
        });
      }
    }
  }

  function startSharedBgmSubscription() {
    if (sharedBgmUnsub) {
      sharedBgmUnsub();
      sharedBgmUnsub = null;
    }
    sharedBgmPermissionDenied = false;
    if (!bgmUser) {
      sharedBgmItems = [];
      renderLibraryLists();
      return;
    }
    sharedBgmUnsub = subscribeSharedBgm(
      (items) => {
        sharedBgmPermissionDenied = false;
        sharedBgmItems = items;
        renderLibraryLists();
      },
      (err) => {
        if (isPermissionError(err)) {
          sharedBgmPermissionDenied = true;
          renderLibraryLists();
        }
      }
    );
  }

  async function runYoutubeSearch() {
    const raw = ($('input-yt-search')?.value || '').trim();
    const statusEl = $('yt-search-status');
    const directLink = $('link-yt-direct-search');
    if (directLink) directLink.href = getYoutubeDirectSearchUrl(raw);

    if (!raw) {
      showToast('検索キーワードまたはURLを入力してください');
      return;
    }

    // If the user pasted a direct Spotify / Apple Music / YouTube URL, load immediately with 0 API calls!
    const directParsed = parseMusicEmbedUrl(raw);
    if (directParsed) {
      ctx.haptic(10);
      mountEmbedPlayer(directParsed, raw);
      showToast(`${directParsed.serviceLabel} のURLを直接読み込みました（API消費ゼロ）`);
      return;
    }

    if (ytSearching) return;
    ytSearching = true;
    const btn = $('btn-yt-search');
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = '検索中...';
    renderYoutubeResults();

    try {
      const res = await searchYoutubeHybrid(raw, { maxResults: 25 });
      ytResults = res.items || [];
      const srcLabel = res.source === 'local_cache'
        ? '端末キャッシュから表示（API消費ゼロ）'
        : res.source === 'gas_cache'
          ? 'GAS共有キャッシュから表示（API消費ゼロ）'
          : res.source === 'personal'
            ? '個人APIキーで取得'
            : 'GAS共有枠で取得（キャッシュ保存済み）';

      if (statusEl) {
        statusEl.textContent = ytResults.length > 0
          ? `${ytResults.length}件ヒット ・ ${srcLabel}`
          : `一致する埋め込み可能な動画が見つかりませんでした（${srcLabel}）`;
      }
      syncYoutubeApiUI();
    } catch (err) {
      ytResults = [];
      if (statusEl) {
        if (err.code === 'QUOTA_EXCEEDED') {
          statusEl.textContent = '本日の検索上限に達しました。個人APIキーを登録するか「YouTubeで開く」からURLを貼ってください。';
        } else if (err.code === 'GAS_NOT_CONFIGURED' || err.code === 'NO_API_CONFIG') {
          statusEl.textContent = '下の「検索API設定」でYouTube APIキーを登録するか、GASに検索機能を追加するとここで検索できます。';
        } else {
          statusEl.textContent = err.message || '検索に失敗しました。「YouTubeで開く」からURLを直接貼ることもできます。';
        }
      }
    } finally {
      ytSearching = false;
      if (btn) btn.disabled = false;
      renderYoutubeResults();
    }
  }

  function matchesPreset(mix, target) {
    if (!mix || !target) return false;
    return NOISE_CHANNELS.every((ch) => Number(mix[ch.id] || 0) === Number(target[ch.id] || 0));
  }

  function render(st) {
    const timeStr = formatMMSS(st.remainingSec);
    const isBreak = st.phase === 'break';
    const audioActive = st.ambientPlaying || st.musicPlaying || Boolean(activeEmbed);

    $('focus-active-dot')?.classList.toggle('hidden', !(st.running || audioActive));

    const studyPill = $('btn-study-focus');
    const studyLabel = $('study-focus-label');
    if (studyPill && studyLabel) {
      studyPill.classList.toggle('is-running', st.running);
      studyPill.classList.toggle('is-break', st.running && isBreak);
      studyPill.classList.toggle('is-audio', !st.running && audioActive);
      studyLabel.textContent = st.running ? timeStr : (audioActive ? '♪' : '集中');
    }

    // Timer Tab
    const clockEl = $('focus-clock-display');
    const phaseEl = $('focus-phase-pill');
    const setsEl = $('focus-sets-label');
    const toggleBtn = $('btn-focus-toggle');
    if (clockEl) clockEl.textContent = timeStr;
    if (phaseEl) {
      phaseEl.textContent = isBreak ? '休憩' : '集中';
      phaseEl.classList.toggle('is-break', isBreak);
    }
    if (setsEl) setsEl.textContent = st.completedSets > 0 ? `完了 ${st.completedSets}セット` : '';
    if (toggleBtn) toggleBtn.textContent = st.running ? '一時停止' : 'スタート';

    const fInp = $('input-focus-min');
    const bInp = $('input-break-min');
    if (fInp && document.activeElement !== fInp) fInp.value = String(st.prefs.focusMin);
    if (bInp && document.activeElement !== bInp) bInp.value = String(st.prefs.breakMin);

    document.querySelectorAll('.focus-preset-btn').forEach((btn) => {
      const match = Number(btn.dataset.focus) === st.prefs.focusMin && Number(btn.dataset.break) === st.prefs.breakMin;
      btn.classList.toggle('active', match);
    });

    const autoOpt = $('opt-focus-auto');
    if (autoOpt) autoOpt.checked = st.prefs.autoNext !== false;
    const syncAudioOpt = $('opt-focus-sync-audio');
    if (syncAudioOpt) syncAudioOpt.checked = Boolean(st.prefs.syncAudio);

    // Noise Mixer Tab
    const statusBadge = $('noise-status-badge');
    const summaryEl = $('noise-active-summary');
    const noisePlayBtn = $('btn-noise-play-toggle');
    if (statusBadge) {
      statusBadge.textContent = st.ambientPlaying ? '再生中' : '停止中';
      statusBadge.classList.toggle('is-playing', st.ambientPlaying);
    }
    if (summaryEl) summaryEl.textContent = engine.getNoiseSummaryText();
    if (noisePlayBtn) noisePlayBtn.textContent = st.ambientPlaying ? '停止' : '再生';

    const ambVol = $('input-ambient-vol');
    if (ambVol && document.activeElement !== ambVol) ambVol.value = String(st.prefs.ambientVol);
    if ($('ambient-master-val')) $('ambient-master-val').textContent = `${st.prefs.ambientVol}%`;

    NOISE_CHANNELS.forEach((ch) => {
      const val = Number(st.prefs.noiseMix?.[ch.id] || 0);
      const sl = mixerSliders.get(ch.id);
      const vl = mixerValEls.get(ch.id);
      const row = mixerRowEls.get(ch.id);
      if (sl && document.activeElement !== sl) sl.value = String(val);
      if (vl) vl.textContent = `${val}%`;
      row?.classList.toggle('is-active', val > 0);
    });

    const customBtn = $('btn-noise-load-custom');
    if (customBtn) customBtn.disabled = !st.prefs.customNoiseMix;

    document.querySelectorAll('.noise-preset-btn').forEach((btn) => {
      const key = btn.dataset.noisePreset;
      const targetMix = key === 'custom' ? st.prefs.customNoiseMix : NOISE_PRESETS[key]?.mix;
      btn.classList.toggle('active', Boolean(targetMix) && matchesPreset(st.prefs.noiseMix, targetMix));
    });

    // Local Music Tab
    const hasTracks = st.tracks.length > 0;
    const nowTrack = hasTracks && st.currentTrackIndex >= 0 ? st.tracks[st.currentTrackIndex] : null;
    const nowEl = $('focus-music-now');
    if (nowEl) nowEl.textContent = nowTrack ? nowTrack.name : '音楽ファイル未登録';

    const playBtn = $('btn-music-play');
    if (playBtn) {
      playBtn.disabled = !hasTracks;
      playBtn.textContent = st.musicPlaying ? '一時停止' : '再生';
    }
    const seek = $('input-music-seek');
    if (seek) {
      seek.disabled = !hasTracks || st.musicDuration <= 0;
      if (!seeking && st.musicDuration > 0) {
        seek.value = String(Math.round((st.musicCurrentTime / st.musicDuration) * 1000));
      } else if (!hasTracks) {
        seek.value = '0';
      }
    }
    if ($('focus-music-cur')) $('focus-music-cur').textContent = formatTrackTime(st.musicCurrentTime);
    if ($('focus-music-dur')) $('focus-music-dur').textContent = formatTrackTime(st.musicDuration);

    const loopBtn = $('btn-music-loop');
    if (loopBtn) {
      loopBtn.classList.toggle('active', st.prefs.loopMode !== 'off');
      loopBtn.textContent = st.prefs.loopMode === 'one' ? '1曲リピート' : (st.prefs.loopMode === 'all' ? '全曲リピート' : 'リピートOFF');
    }
    $('btn-music-shuffle')?.classList.toggle('active', Boolean(st.prefs.shuffle));

    const mVol = $('input-music-vol');
    if (mVol && document.activeElement !== mVol) mVol.value = String(st.prefs.musicVol);
    if ($('focus-playlist-summary')) {
      $('focus-playlist-summary').textContent = hasTracks ? `${st.tracks.length}曲登録済み` : '';
    }
    if ($('focus-music-sync-status')) {
      $('focus-music-sync-status').textContent = st.syncStatus || '';
    }

    const listEl = $('focus-track-list');
    if (listEl) {
      listEl.innerHTML = '';
      st.tracks.forEach((trk, idx) => {
        const row = document.createElement('div');
        row.className = 'focus-track-item' + (idx === st.currentTrackIndex ? ' active' : '');
        row.innerHTML = `
          <span class="focus-track-name">${idx === st.currentTrackIndex && st.musicPlaying ? '♪ ' : ''}${escapeHtml(trk.name)}</span>
          <button type="button" class="mini-link-btn danger-link btn-del-trk">削除</button>
        `;
        row.addEventListener('click', (e) => {
          if (e.target.closest('.btn-del-trk')) return;
          engine.selectTrack(idx);
        });
        row.querySelector('.btn-del-trk')?.addEventListener('click', (e) => {
          e.stopPropagation();
          engine.removeTrack(idx);
        });
        listEl.appendChild(row);
      });
    }
  }

  function open() {
    const modal = $('focus-modal');
    if (!modal) return;
    syncYoutubeApiUI();
    renderLibraryLists();
    modal.classList.remove('hidden', 'is-minimized');
  }

  function close() {
    const modal = $('focus-modal');
    if (!modal) return;
    if (activeEmbed) {
      modal.classList.remove('hidden');
      modal.classList.add('is-minimized');
    } else {
      modal.classList.remove('is-minimized');
      modal.classList.add('hidden');
    }
  }

  function bindEvents() {
    buildNoiseMixerDOM();
    syncYoutubeApiUI();
    renderLibraryLists();
    engine.subscribe(render);

    watchBgmAuth((user) => {
      bgmUser = user || null;
      startSharedBgmSubscription();
    });

    $('btn-open-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-study-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-focus-close')?.addEventListener('click', close);
    $('focus-modal')?.addEventListener('click', (e) => {
      if (e.target === $('focus-modal')) close();
    });

    $('btn-focus-tab-timer')?.addEventListener('click', () => switchTab('timer'));
    $('btn-focus-tab-audio')?.addEventListener('click', () => switchTab('audio'));
    $('btn-focus-tab-music')?.addEventListener('click', () => switchTab('music'));

    $('btn-music-sub-search')?.addEventListener('click', () => switchMusicSubTab('search'));
    $('btn-music-sub-library')?.addEventListener('click', () => {
      switchMusicSubTab('library');
      renderLibraryLists();
    });
    $('btn-music-sub-local')?.addEventListener('click', () => switchMusicSubTab('local'));

    // Timer controls
    $('btn-focus-toggle')?.addEventListener('click', () => { ctx.haptic(10); engine.toggleTimer(); });
    $('btn-focus-reset')?.addEventListener('click', () => { ctx.haptic(8); engine.resetTimer(); });
    $('btn-focus-skip')?.addEventListener('click', () => { ctx.haptic(8); engine.skipPhase(); });

    document.querySelectorAll('.focus-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        engine.setDurations(Number(btn.dataset.focus), Number(btn.dataset.break));
      });
    });

    const onCustomTimeChange = () => {
      engine.setDurations($('input-focus-min')?.value, $('input-break-min')?.value);
    };
    $('input-focus-min')?.addEventListener('change', onCustomTimeChange);
    $('input-break-min')?.addEventListener('change', onCustomTimeChange);

    $('opt-focus-auto')?.addEventListener('change', (e) => engine.setOption('autoNext', e.target.checked));
    $('opt-focus-sync-audio')?.addEventListener('change', (e) => engine.setOption('syncAudio', e.target.checked));

    // Noise Mixer controls
    $('btn-noise-play-toggle')?.addEventListener('click', () => {
      ctx.haptic(10);
      engine.toggleAmbientPlay();
    });
    $('btn-noise-reset')?.addEventListener('click', () => {
      ctx.haptic(8);
      engine.resetNoiseMixer();
      showToast('すべてのノイズをOFFにしました');
    });
    $('input-ambient-vol')?.addEventListener('input', (e) => {
      const v = Number(e.target.value) || 0;
      if ($('ambient-master-val')) $('ambient-master-val').textContent = `${v}%`;
      engine.setAmbientVolume(v);
    });

    document.querySelectorAll('.noise-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.noisePreset;
        if (!key) return;
        ctx.haptic(10);
        const ok = engine.applyNoisePreset(key);
        if (!ok && key === 'custom') {
          showToast('先に「今の配分を保存」でマイ調合を登録してください');
        }
      });
    });

    $('btn-noise-save-custom')?.addEventListener('click', () => {
      ctx.haptic(10);
      if (engine.saveCustomNoisePreset()) {
        showToast('現在のノイズ配分を「マイ調合」に保存しました');
      } else {
        showToast('1つ以上のノイズを上げてから保存してください');
      }
    });

    // Hybrid YouTube Search controls
    $('btn-yt-search')?.addEventListener('click', runYoutubeSearch);
    $('input-yt-search')?.addEventListener('input', (e) => {
      const link = $('link-yt-direct-search');
      if (link) link.href = getYoutubeDirectSearchUrl(e.target.value);
    });
    $('input-yt-search')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runYoutubeSearch();
      }
    });

    $('btn-yt-save-key')?.addEventListener('click', () => {
      const val = ($('input-yt-api-key')?.value || '').trim();
      if (!val || val.startsWith('••')) {
        showToast('YouTube APIキーを入力してください');
        return;
      }
      saveYoutubeApiKey(val);
      syncYoutubeApiUI();
      ctx.haptic(10);
      showToast('個人YouTube APIキーを保存しました');
    });

    $('btn-yt-clear-key')?.addEventListener('click', () => {
      saveYoutubeApiKey('');
      syncYoutubeApiUI();
      showToast('個人YouTube APIキーを削除しました');
    });

    $('btn-yt-clear-cache')?.addEventListener('click', () => {
      clearYoutubeSearchCache();
      syncYoutubeApiUI();
      showToast('この端末の検索キャッシュを消去しました');
    });

    // Embed Player & Library controls
    const handleLoadEmbed = () => {
      const raw = ($('input-embed-url')?.value || '').trim();
      const parsed = parseMusicEmbedUrl(raw);
      if (!parsed) {
        showToast('Spotify / Apple Music / YouTube の共有URLを入力してください');
        return;
      }
      ctx.haptic(10);
      mountEmbedPlayer(parsed, raw);
      showToast(`${parsed.serviceLabel} を読み込みました`);
    };

    $('btn-embed-load')?.addEventListener('click', handleLoadEmbed);
    $('input-embed-url')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleLoadEmbed();
      }
    });
    $('btn-embed-clear')?.addEventListener('click', () => {
      ctx.haptic(8);
      clearEmbedPlayer();
      showToast('埋め込みプレイヤーを閉じました');
    });
    $('btn-embed-save-bookmark')?.addEventListener('click', async () => {
      if (!activeEmbed) return;
      const name = await showPrompt('マイ保存の名前', activeEmbed.title || activeEmbed.defaultTitle || '', {
        placeholder: '例：作業用Lo-Fi・お気に入りプレイリスト',
        confirmLabel: '保存'
      });
      if (!name || !name.trim()) return;
      saveItemToPersonalBookmarks(activeEmbed, name.trim());
    });
    $('btn-embed-share-library')?.addEventListener('click', async () => {
      if (!activeEmbed) return;
      const name = await showPrompt('共有BGM図書館での表示名', activeEmbed.title || activeEmbed.defaultTitle || '', {
        placeholder: '例：集中できる雨音Lo-Fi',
        confirmLabel: 'みんなに共有'
      });
      if (!name || !name.trim()) return;
      await shareItemToLibrary(activeEmbed, name.trim());
    });

    $('input-bgm-filter')?.addEventListener('input', () => renderLibraryLists());

    $('btn-bgm-copy-rules')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(RECOMMENDED_FIRESTORE_RULES);
        showToast('最新のFirestoreルールをコピーしました');
      } catch (_) {
        await showPrompt('Firestoreルールをコピーしてください', RECOMMENDED_FIRESTORE_RULES, { confirmLabel: '閉じる' });
      }
    });

    // Local Music controls
    $('input-music-vol')?.addEventListener('input', (e) => engine.setMusicVolume(e.target.value));
    $('btn-music-play')?.addEventListener('click', () => engine.toggleMusicPlay());
    $('btn-music-prev')?.addEventListener('click', () => engine.prevTrack());
    $('btn-music-next')?.addEventListener('click', () => engine.nextTrack());
    $('btn-music-loop')?.addEventListener('click', () => engine.cycleLoopMode());
    $('btn-music-shuffle')?.addEventListener('click', () => engine.toggleShuffle());

    $('input-music-seek')?.addEventListener('pointerdown', () => { seeking = true; });
    $('input-music-seek')?.addEventListener('pointerup', () => { seeking = false; });
    $('input-music-seek')?.addEventListener('input', (e) => {
      engine.seekRatio(Number(e.target.value) / 1000);
    });

    $('focus-music-file-input')?.addEventListener('change', async (e) => {
      const added = await engine.addMusicFiles(e.target.files);
      if (added > 0) showToast(`${added}曲を追加しました`);
      e.target.value = '';
    });

    $('btn-music-sync')?.addEventListener('click', () => {
      showToast('手持ちの音楽はこの端末内（オフライン対応）に保存されています');
    });
  }

  return {
    bindEvents,
    open,
    close
  };
}
