import { escapeHtml } from '../math-renderer.js';
import { createFocusEngine } from '../focus-audio.js';
import { setSpeechDuckHandler } from '../speech.js';
import { showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

function formatMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

export function createFocusView(ctx) {
  let activeTab = 'timer';

  const engine = createFocusEngine({
    haptic: ctx.haptic,
    onStateChange: (st) => render(st),
    onPhaseComplete: (finishedPhase) => {
      showToast(finishedPhase === 'focus' ? '集中タイム終了！休憩に入りましょう' : '休憩終了！次の集中タイムを始めましょう');
    }
  });

  setSpeechDuckHandler((speaking) => engine.setDucked(speaking));

  function switchTab(tab) {
    activeTab = tab;
    $('btn-focus-tab-timer')?.classList.toggle('active', tab === 'timer');
    $('btn-focus-tab-audio')?.classList.toggle('active', tab === 'audio');
    $('focus-panel-timer')?.classList.toggle('hidden', tab !== 'timer');
    $('focus-panel-audio')?.classList.toggle('hidden', tab !== 'audio');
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
      btn.classList.toggle('active', Number(btn.dataset.focus) === st.prefs.focusMin && Number(btn.dataset.break) === st.prefs.breakMin);
    });

    if ($('opt-focus-auto')) $('opt-focus-auto').checked = Boolean(st.prefs.autoContinue);
    if ($('opt-focus-sync-audio')) $('opt-focus-sync-audio').checked = Boolean(st.prefs.syncAudio);

    document.querySelectorAll('.ambient-chip-btn').forEach((btn) => {
      const t = btn.dataset.ambient;
      const isOn = (t === 'off' && !st.ambientPlaying) || (st.ambientPlaying && st.prefs.ambientType === t);
      btn.classList.toggle('active', isOn);
    });
    if ($('input-ambient-vol')) $('input-ambient-vol').value = String(Math.round(st.prefs.ambientVol * 100));

    const nowPlaying = $('focus-music-now');
    const playBtn = $('btn-music-play');
    const loopBtn = $('btn-music-loop');
    const shufBtn = $('btn-music-shuffle');
    const curTrack = st.tracks[st.currentTrackIndex];
    if (nowPlaying) {
      nowPlaying.textContent = curTrack
        ? `${st.musicPlaying ? '▶ ' : ''}${curTrack.name}`
        : (st.tracks.length > 0 ? '曲を選択または再生' : '音楽ファイル未登録');
    }
    if (playBtn) {
      playBtn.textContent = st.musicPlaying ? '一時停止' : '再生';
      playBtn.disabled = st.tracks.length === 0;
    }
    if (loopBtn) {
      loopBtn.textContent = st.prefs.musicLoop === 'one' ? '1曲リピート' : '全曲リピート';
      loopBtn.classList.toggle('active', st.prefs.musicLoop === 'one');
    }
    if (shufBtn) shufBtn.classList.toggle('active', Boolean(st.prefs.musicShuffle));
    if ($('input-music-vol')) $('input-music-vol').value = String(Math.round(st.prefs.musicVol * 100));

    const listEl = $('focus-track-list');
    if (listEl) {
      listEl.innerHTML = '';
      st.tracks.forEach((trk, idx) => {
        const row = document.createElement('div');
        row.className = 'focus-track-row' + (idx === st.currentTrackIndex ? ' active' : '');
        row.innerHTML = `
          <button type="button" class="focus-track-play-btn">${idx === st.currentTrackIndex && st.musicPlaying ? '▶ ' : ''}${escapeHtml(trk.name)}</button>
          <button type="button" class="mini-link-btn danger-link focus-track-del" aria-label="削除">×</button>
        `;
        row.querySelector('.focus-track-play-btn')?.addEventListener('click', () => engine.loadAndPlayTrack(idx));
        row.querySelector('.focus-track-del')?.addEventListener('click', async () => {
          await engine.removeTrack(trk.id);
          showToast('曲を削除しました');
        });
        listEl.appendChild(row);
      });
    }
  }

  function open(tab = activeTab) {
    switchTab(tab);
    render(engine.getState());
    $('focus-modal')?.classList.remove('hidden');
  }

  function close() {
    $('focus-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    $('btn-open-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-study-focus')?.addEventListener('click', () => { ctx.haptic(8); open(); });
    $('btn-focus-close')?.addEventListener('click', close);
    $('focus-modal')?.addEventListener('click', (e) => { if (e.target === $('focus-modal')) close(); });

    $('btn-focus-tab-timer')?.addEventListener('click', () => switchTab('timer'));
    $('btn-focus-tab-audio')?.addEventListener('click', () => switchTab('audio'));

    $('btn-focus-toggle')?.addEventListener('click', () => {
      ctx.haptic(10);
      if (engine.getState().running) engine.pauseTimer();
      else engine.startTimer();
    });
    $('btn-focus-reset')?.addEventListener('click', () => { ctx.haptic(8); engine.resetTimer(); });
    $('btn-focus-skip')?.addEventListener('click', () => { ctx.haptic(8); engine.skipPhase(); });

    document.querySelectorAll('.focus-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.haptic(8);
        engine.updateDurations(Number(btn.dataset.focus), Number(btn.dataset.break));
      });
    });

    const applyCustomMin = () => {
      engine.updateDurations(Number($('input-focus-min')?.value || 25), Number($('input-break-min')?.value || 5));
    };
    $('input-focus-min')?.addEventListener('change', applyCustomMin);
    $('input-break-min')?.addEventListener('change', applyCustomMin);

    $('opt-focus-auto')?.addEventListener('change', (e) => engine.setOption('autoContinue', e.target.checked));
    $('opt-focus-sync-audio')?.addEventListener('change', (e) => engine.setOption('syncAudio', e.target.checked));

    document.querySelectorAll('.ambient-chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => { ctx.haptic(8); engine.startAmbient(btn.dataset.ambient || 'off'); });
    });
    $('input-ambient-vol')?.addEventListener('input', (e) => engine.setAmbientVolume(Number(e.target.value) / 100));

    $('focus-music-file-input')?.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      const count = await engine.addTracksFromFiles(files);
      e.target.value = '';
      if (count > 0) {
        ctx.haptic(10);
        showToast(`${count}曲を追加しました`);
      }
    });
    $('btn-music-play')?.addEventListener('click', () => { ctx.haptic(8); engine.toggleMusicPlay(); });
    $('btn-music-prev')?.addEventListener('click', () => { ctx.haptic(8); engine.playPrevTrack(); });
    $('btn-music-next')?.addEventListener('click', () => { ctx.haptic(8); engine.playNextTrack(); });
    $('btn-music-loop')?.addEventListener('click', () => { ctx.haptic(8); engine.toggleMusicLoop(); });
    $('btn-music-shuffle')?.addEventListener('click', () => { ctx.haptic(8); engine.toggleMusicShuffle(); });
    $('input-music-vol')?.addEventListener('input', (e) => engine.setMusicVolume(Number(e.target.value) / 100));

    render(engine.getState());
  }

  return { open, close, bindEvents };
}
