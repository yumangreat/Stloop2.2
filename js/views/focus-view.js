import {
  createFocusEngine,
  NOISE_CHANNELS,
  NOISE_PRESETS,
  parseMusicEmbedUrl,
  loadEmbedBookmarks,
  saveEmbedBookmarks
} from '../focus-audio.js';
import { escapeHtml } from '../math-renderer.js';
import { showPrompt, showToast } from './modal.js';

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

export function createFocusView(ctx) {
  const engine = createFocusEngine();
  let activeTab = 'timer'; // 'timer' | 'audio' | 'music'
  let seeking = false;
  let activeEmbed = null; // parsed embed object when loaded
  let embedBookmarks = loadEmbedBookmarks();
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

  function renderEmbedBookmarks() {
    const wrap = $('embed-bookmarks-wrap');
    const list = $('embed-bookmark-list');
    if (!wrap || !list) return;

    wrap.classList.toggle('hidden', embedBookmarks.length === 0);
    list.innerHTML = '';

    embedBookmarks.forEach((bm, idx) => {
      const row = document.createElement('div');
      row.className = 'embed-bookmark-row' + (activeEmbed && activeEmbed.embedUrl === bm.embedUrl ? ' active' : '');
      row.innerHTML = `
        <div class="embed-bookmark-info">
          <span class="embed-service-tag ${escapeHtml(bm.service || '')}">${escapeHtml(bm.serviceLabel || 'BGM')}</span>
          <span class="embed-bookmark-title">${escapeHtml(bm.title || bm.defaultTitle || 'プレイリスト')}</span>
        </div>
        <button type="button" class="mini-link-btn danger-link btn-del-bm">削除</button>
      `;
      row.addEventListener('click', (e) => {
        if (e.target.closest('.btn-del-bm')) return;
        ctx.haptic(8);
        mountEmbedPlayer(bm, bm.openUrl || bm.embedUrl);
      });
      row.querySelector('.btn-del-bm')?.addEventListener('click', (e) => {
        e.stopPropagation();
        embedBookmarks.splice(idx, 1);
        saveEmbedBookmarks(embedBookmarks);
        renderEmbedBookmarks();
        showToast('保存リストから削除しました');
      });
      list.appendChild(row);
    });
  }

  function mountEmbedPlayer(parsed, rawUrl = '') {
    const card = $('embed-player-card');
    const wrap = $('embed-iframe-wrap');
    const badge = $('embed-service-badge');
    const openLink = $('link-embed-open-app');
    const clearBtn = $('btn-embed-clear');
    const inp = $('input-embed-url');
    if (!card || !wrap || !parsed) return;

    activeEmbed = { ...parsed };
    if (inp && rawUrl) inp.value = rawUrl;
    if (badge) {
      badge.textContent = parsed.serviceLabel || 'Music';
      badge.className = `embed-service-badge ${parsed.service || ''}`;
    }
    if (openLink) openLink.href = parsed.openUrl || parsed.embedUrl;

    wrap.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.src = parsed.embedUrl;
    iframe.style.width = '100%';
    iframe.style.height = `${Number(parsed.height) || 232}px`;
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
    clearBtn?.classList.remove('hidden');
    renderEmbedBookmarks();
    syncEmbedIndicator();
  }

  function clearEmbedPlayer() {
    activeEmbed = null;
    const wrap = $('embed-iframe-wrap');
    if (wrap) wrap.innerHTML = '';
    $('embed-player-card')?.classList.add('hidden');
    $('btn-embed-clear')?.classList.add('hidden');
    // If modal was minimized, fully hide it now
    const modal = $('focus-modal');
    if (modal?.classList.contains('is-minimized')) {
      modal.classList.remove('is-minimized');
      modal.classList.add('hidden');
    }
    renderEmbedBookmarks();
    syncEmbedIndicator();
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
    modal.classList.remove('hidden', 'is-minimized');
  }

  function close() {
    const modal = $('focus-modal');
    if (!modal) return;
    if (activeEmbed) {
      // Keep iframe mounted off-screen (avoid display:none) so Spotify/Apple Music/YouTube keeps playing while studying
      modal.classList.remove('hidden');
      modal.classList.add('is-minimized');
    } else {
      modal.classList.remove('is-minimized');
      modal.classList.add('hidden');
    }
  }

  function bindEvents() {
    buildNoiseMixerDOM();
    renderEmbedBookmarks();
    engine.subscribe(render);

    $('btn-open-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-study-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-focus-close')?.addEventListener('click', close);
    $('focus-modal')?.addEventListener('click', (e) => {
      if (e.target === $('focus-modal')) close();
    });

    $('btn-focus-tab-timer')?.addEventListener('click', () => switchTab('timer'));
    $('btn-focus-tab-audio')?.addEventListener('click', () => switchTab('audio'));
    $('btn-focus-tab-music')?.addEventListener('click', () => switchTab('music'));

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

    // Streaming Embed controls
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
      const name = await showPrompt('保存する名前', activeEmbed.title || activeEmbed.defaultTitle || '', {
        placeholder: '例：作業用Lo-Fi・お気に入りプレイリスト',
        confirmLabel: '保存'
      });
      if (!name || !name.trim()) return;
      const entry = {
        ...activeEmbed,
        title: name.trim()
      };
      embedBookmarks = [entry, ...embedBookmarks.filter((b) => b.embedUrl !== entry.embedUrl)];
      saveEmbedBookmarks(embedBookmarks);
      renderEmbedBookmarks();
      ctx.haptic(10);
      showToast(`「${entry.title}」をリストに保存しました`);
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
