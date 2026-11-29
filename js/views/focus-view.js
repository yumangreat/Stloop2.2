import { createFocusEngine } from '../focus-audio.js';
import { escapeHtml } from '../math-renderer.js';
import { showToast } from './modal.js';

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
  let activeTab = 'timer';
  let seeking = false;

  function switchTab(tab) {
    activeTab = tab === 'audio' ? 'audio' : 'timer';
    $('btn-focus-tab-timer')?.classList.toggle('active', activeTab === 'timer');
    $('btn-focus-tab-audio')?.classList.toggle('active', activeTab === 'audio');
    $('focus-panel-timer')?.classList.toggle('hidden', activeTab !== 'timer');
    $('focus-panel-audio')?.classList.toggle('hidden', activeTab !== 'audio');
  }

  function render(st) {
    const timeStr = formatMMSS(st.remainingSec);
    const isBreak = st.phase === 'break';
    const audioActive = st.ambientPlaying || st.musicPlaying;

    $('focus-active-dot')?.classList.toggle('hidden', !(st.running || audioActive));

    const studyPill = $('btn-study-focus');
    const studyLabel = $('study-focus-label');
    if (studyPill && studyLabel) {
      studyPill.classList.toggle('is-running', st.running);
      studyPill.classList.toggle('is-break', st.running && isBreak);
      studyPill.classList.toggle('is-audio', !st.running && audioActive);
      studyLabel.textContent = st.running ? timeStr : (audioActive ? '♪' : '集中');
    }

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

    document.querySelectorAll('.ambient-chip-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.ambient === st.ambientType);
    });
    const ambVol = $('input-ambient-vol');
    if (ambVol) ambVol.value = String(st.prefs.ambientVol);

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
    if (mVol) mVol.value = String(st.prefs.musicVol);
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
    $('focus-modal')?.classList.remove('hidden');
  }

  function close() {
    $('focus-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    engine.subscribe(render);

    $('btn-open-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-study-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-focus-close')?.addEventListener('click', close);
    $('focus-modal')?.addEventListener('click', (e) => {
      if (e.target === $('focus-modal')) close();
    });

    $('btn-focus-tab-timer')?.addEventListener('click', () => switchTab('timer'));
    $('btn-focus-tab-audio')?.addEventListener('click', () => switchTab('audio'));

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

    document.querySelectorAll('.ambient-chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        engine.setAmbient(btn.dataset.ambient || 'off');
      });
    });

    $('input-ambient-vol')?.addEventListener('input', (e) => engine.setAmbientVolume(e.target.value));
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
      showToast('音楽ファイルはこの端末内に保存されています');
    });
  }

  return {
    bindEvents,
    open,
    close
  };
}
