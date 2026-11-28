const FOCUS_PREFS_KEY = 'studyloop_focus_prefs_v1';
const AUDIO_DB_NAME = 'StudyLoopAudioDB';
const AUDIO_DB_VERSION = 1;
const AUDIO_STORE = 'tracks';

let audioDbPromise = null;

function openAudioDb() {
  if (audioDbPromise) return audioDbPromise;
  audioDbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB not supported'));
      return;
    }
    const req = indexedDB.open(AUDIO_DB_NAME, AUDIO_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE)) {
        db.createObjectStore(AUDIO_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
  return audioDbPromise;
}

export async function listStoredTracks() {
  try {
    const db = await openAudioDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readonly');
      const req = tx.objectStore(AUDIO_STORE).getAll();
      req.onsuccess = () => {
        const list = (req.result || []).map((t) => ({
          id: t.id,
          name: t.name,
          mimeType: t.mimeType,
          size: t.size || 0,
          createdAt: t.createdAt || 0
        }));
        list.sort((a, b) => a.createdAt - b.createdAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return [];
  }
}

export async function saveAudioTrack(file) {
  const db = await openAudioDb();
  const id = `trk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const cleanName = String(file.name || '音声ファイル').replace(/\.[^.]+$/, '');
  const record = {
    id,
    name: cleanName,
    mimeType: file.type || 'audio/mpeg',
    size: file.size || 0,
    createdAt: Date.now(),
    blob: file
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, 'readwrite');
    tx.objectStore(AUDIO_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return {
    id: record.id,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    createdAt: record.createdAt
  };
}

export async function getAudioTrackBlob(id) {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, 'readonly');
    const req = tx.objectStore(AUDIO_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAudioTrack(id) {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, 'readwrite');
    tx.objectStore(AUDIO_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function loadFocusPrefs() {
  const defaults = {
    focusMin: 25,
    breakMin: 5,
    autoContinue: true,
    syncAudio: false,
    ambientType: 'off',
    ambientVol: 0.4,
    musicVol: 0.65,
    musicLoop: 'all',
    musicShuffle: false
  };
  try {
    const raw = localStorage.getItem(FOCUS_PREFS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw);
    return {
      focusMin: Math.max(1, Math.min(180, Number(p.focusMin) || 25)),
      breakMin: Math.max(1, Math.min(60, Number(p.breakMin) || 5)),
      autoContinue: p.autoContinue !== false,
      syncAudio: Boolean(p.syncAudio),
      ambientType: ['off', 'brown', 'pink', 'white', 'rain'].includes(p.ambientType) ? p.ambientType : 'off',
      ambientVol: Math.max(0, Math.min(1, Number(p.ambientVol ?? 0.4))),
      musicVol: Math.max(0, Math.min(1, Number(p.musicVol ?? 0.65))),
      musicLoop: p.musicLoop === 'one' ? 'one' : 'all',
      musicShuffle: Boolean(p.musicShuffle)
    };
  } catch (_) {
    return defaults;
  }
}

export function saveFocusPrefs(prefs) {
  try {
    localStorage.setItem(FOCUS_PREFS_KEY, JSON.stringify(prefs));
  } catch (_) {}
}

export function createFocusEngine({ onStateChange, onPhaseComplete, haptic }) {
  const prefs = loadFocusPrefs();

  let phase = 'focus';
  let remainingSec = prefs.focusMin * 60;
  let running = false;
  let targetEndTs = 0;
  let tickTimer = null;
  let completedSets = 0;

  let audioCtx = null;
  let ambientSource = null;
  let ambientGain = null;
  let ambientFilter = null;
  let ambientPlaying = false;
  let pausedByBreakAmbient = false;

  const musicEl = new Audio();
  musicEl.preload = 'auto';
  let tracks = [];
  let currentTrackIndex = -1;
  let currentObjectUrl = '';
  let musicPlaying = false;
  let pausedByBreakMusic = false;

  let isDucked = false;

  function ensureAudioCtx() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function applyVolumes() {
    const duckFactor = isDucked ? 0.2 : 1.0;
    if (ambientGain && audioCtx) {
      const target = ambientPlaying ? prefs.ambientVol * duckFactor * 0.65 : 0;
      try {
        ambientGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.06);
      } catch (_) {
        ambientGain.gain.value = target;
      }
    }
    musicEl.volume = Math.max(0, Math.min(1, prefs.musicVol * duckFactor));
  }

  function setDucked(flag) {
    isDucked = Boolean(flag);
    applyVolumes();
  }

  function buildNoiseBuffer(ctx, type) {
    const sampleRate = ctx.sampleRate || 44100;
    const length = sampleRate * 6;
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const out = buffer.getChannelData(ch);
      if (type === 'white') {
        for (let i = 0; i < length; i++) out[i] = (Math.random() * 2 - 1) * 0.22;
      } else if (type === 'pink') {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.048;
          b6 = white * 0.115926;
        }
      } else if (type === 'rain') {
        let b0 = 0, b1 = 0, b2 = 0, last = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.05;
          b1 = 0.985 * b1 + white * 0.12;
          b2 = 0.950 * b2 + white * 0.18;
          const drop = Math.random() > 0.9985 ? (Math.random() * 0.35) : 0;
          last = (last + 0.04 * white) / 1.04;
          out[i] = (b0 + b1 + b2) * 0.22 + last * 0.35 + drop * 0.25;
        }
      } else {
        let lastOut = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.02 * white) / 1.02;
          out[i] = lastOut * 2.6;
        }
      }

      const fade = Math.min(2200, Math.floor(length * 0.05));
      for (let i = 0; i < fade; i++) {
        const t = i / fade;
        out[i] = out[i] * t + out[length - fade + i] * (1 - t);
      }
    }
    return buffer;
  }

  function stopAmbientInternal() {
    if (ambientSource) {
      try { ambientSource.stop(); } catch (_) {}
      try { ambientSource.disconnect(); } catch (_) {}
      ambientSource = null;
    }
    if (ambientFilter) {
      try { ambientFilter.disconnect(); } catch (_) {}
      ambientFilter = null;
    }
    if (ambientGain) {
      try { ambientGain.disconnect(); } catch (_) {}
      ambientGain = null;
    }
    ambientPlaying = false;
  }

  function startAmbient(type) {
    stopAmbientInternal();
    prefs.ambientType = type;
    saveFocusPrefs(prefs);
    if (type === 'off') {
      emit();
      return;
    }
    const ctx = ensureAudioCtx();
    if (!ctx) {
      emit();
      return;
    }

    const src = ctx.createBufferSource();
    src.buffer = buildNoiseBuffer(ctx, type);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (type === 'brown') {
      filter.type = 'lowpass';
      filter.frequency.value = 520;
    } else if (type === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 0.55;
    } else if (type === 'white') {
      filter.type = 'lowpass';
      filter.frequency.value = 3400;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 1800;
    }

    const gain = ctx.createGain();
    gain.gain.value = 0.0001;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(0);

    ambientSource = src;
    ambientFilter = filter;
    ambientGain = gain;
    ambientPlaying = true;
    pausedByBreakAmbient = false;
    applyVolumes();
    emit();
  }

  function setAmbientVolume(val) {
    prefs.ambientVol = Math.max(0, Math.min(1, Number(val)));
    saveFocusPrefs(prefs);
    applyVolumes();
  }

  function playChime() {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const notes = phase === 'focus' ? [523.25, 659.25] : [659.25, 523.25];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.16);
        g.gain.setValueAtTime(0.0001, now + idx * 0.16);
        g.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.16 + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.42);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + idx * 0.16);
        osc.stop(now + idx * 0.16 + 0.45);
      });
    } catch (_) {}
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const track = tracks[currentTrackIndex];
    try {
      if (track) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.name,
          artist: 'StudyLoop BGM'
        });
      }
      navigator.mediaSession.playbackState = musicPlaying ? 'playing' : 'paused';
    } catch (_) {}
  }

  async function loadAndPlayTrack(idx) {
    if (tracks.length === 0) return;
    const safeIdx = ((idx % tracks.length) + tracks.length) % tracks.length;
    const meta = tracks[safeIdx];
    const rec = await getAudioTrackBlob(meta.id);
    if (!rec || !rec.blob) return;

    if (currentObjectUrl) {
      try { URL.revokeObjectURL(currentObjectUrl); } catch (_) {}
    }
    currentObjectUrl = URL.createObjectURL(rec.blob);
    currentTrackIndex = safeIdx;
    musicEl.src = currentObjectUrl;
    applyVolumes();
    try {
      await musicEl.play();
      musicPlaying = true;
      pausedByBreakMusic = false;
    } catch (_) {
      musicPlaying = false;
    }
    updateMediaSession();
    emit();
  }

  async function toggleMusicPlay() {
    if (tracks.length === 0) return;
    if (musicPlaying) {
      musicEl.pause();
      musicPlaying = false;
      pausedByBreakMusic = false;
      updateMediaSession();
      emit();
      return;
    }
    if (currentTrackIndex < 0 || !musicEl.src) {
      await loadAndPlayTrack(0);
    } else {
      applyVolumes();
      try {
        await musicEl.play();
        musicPlaying = true;
        pausedByBreakMusic = false;
      } catch (_) {
        musicPlaying = false;
      }
      updateMediaSession();
      emit();
    }
  }

  async function playNextTrack() {
    if (tracks.length === 0) return;
    if (prefs.musicShuffle && tracks.length > 1) {
      let next = currentTrackIndex;
      while (next === currentTrackIndex) {
        next = Math.floor(Math.random() * tracks.length);
      }
      await loadAndPlayTrack(next);
      return;
    }
    await loadAndPlayTrack(currentTrackIndex + 1);
  }

  async function playPrevTrack() {
    if (tracks.length === 0) return;
    if (musicEl.currentTime > 3) {
      musicEl.currentTime = 0;
      return;
    }
    await loadAndPlayTrack(currentTrackIndex - 1);
  }

  musicEl.addEventListener('ended', () => {
    if (prefs.musicLoop === 'one' && currentTrackIndex >= 0) {
      musicEl.currentTime = 0;
      musicEl.play().catch(() => {});
      return;
    }
    if (tracks.length > 0) {
      playNextTrack();
    } else {
      musicPlaying = false;
      emit();
    }
  });

  musicEl.addEventListener('pause', () => {
    if (musicPlaying && musicEl.paused && !musicEl.ended) {
      musicPlaying = false;
      updateMediaSession();
      emit();
    }
  });

  musicEl.addEventListener('play', () => {
    if (!musicPlaying) {
      musicPlaying = true;
      updateMediaSession();
      emit();
    }
  });

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', () => toggleMusicPlay());
      navigator.mediaSession.setActionHandler('pause', () => toggleMusicPlay());
      navigator.mediaSession.setActionHandler('nexttrack', () => playNextTrack());
      navigator.mediaSession.setActionHandler('previoustrack', () => playPrevTrack());
    } catch (_) {}
  }

  async function refreshTracks() {
    const prevId = tracks[currentTrackIndex]?.id || null;
    tracks = await listStoredTracks();
    if (prevId) {
      currentTrackIndex = tracks.findIndex((t) => t.id === prevId);
    } else if (tracks.length === 0) {
      currentTrackIndex = -1;
    }
    emit();
  }

  async function addTracksFromFiles(fileList) {
    const files = Array.from(fileList || []);
    let count = 0;
    for (const file of files) {
      if (!file) continue;
      await saveAudioTrack(file);
      count += 1;
    }
    await refreshTracks();
    return count;
  }

  async function removeTrack(id) {
    const idx = tracks.findIndex((t) => t.id === id);
    if (idx === currentTrackIndex) {
      musicEl.pause();
      musicPlaying = false;
      musicEl.removeAttribute('src');
      if (currentObjectUrl) {
        try { URL.revokeObjectURL(currentObjectUrl); } catch (_) {}
        currentObjectUrl = '';
      }
      currentTrackIndex = -1;
    }
    await deleteAudioTrack(id);
    await refreshTracks();
  }

  function setMusicVolume(val) {
    prefs.musicVol = Math.max(0, Math.min(1, Number(val)));
    saveFocusPrefs(prefs);
    applyVolumes();
  }

  function toggleMusicLoop() {
    prefs.musicLoop = prefs.musicLoop === 'one' ? 'all' : 'one';
    saveFocusPrefs(prefs);
    emit();
  }

  function toggleMusicShuffle() {
    prefs.musicShuffle = !prefs.musicShuffle;
    saveFocusPrefs(prefs);
    emit();
  }

  function syncAudioForPhase() {
    if (!prefs.syncAudio) return;
    if (phase === 'break') {
      if (ambientPlaying) {
        pausedByBreakAmbient = true;
        stopAmbientInternal();
      }
      if (musicPlaying) {
        pausedByBreakMusic = true;
        musicEl.pause();
        musicPlaying = false;
      }
    } else {
      if (pausedByBreakAmbient && prefs.ambientType !== 'off') {
        startAmbient(prefs.ambientType);
      }
      if (pausedByBreakMusic && tracks.length > 0) {
        toggleMusicPlay();
      }
    }
  }

  function stopTick() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function handlePhaseFinished() {
    const finishedPhase = phase;
    if (finishedPhase === 'focus') completedSets += 1;
    playChime();
    if (typeof haptic === 'function') haptic(35);

    phase = finishedPhase === 'focus' ? 'break' : 'focus';
    remainingSec = (phase === 'focus' ? prefs.focusMin : prefs.breakMin) * 60;

    if (prefs.autoContinue) {
      targetEndTs = Date.now() + remainingSec * 1000;
      running = true;
    } else {
      stopTick();
      running = false;
    }

    syncAudioForPhase();
    if (typeof onPhaseComplete === 'function') {
      onPhaseComplete(finishedPhase, phase, completedSets);
    }
    emit();
  }

  function startTimer() {
    if (running) return;
    ensureAudioCtx();
    running = true;
    targetEndTs = Date.now() + remainingSec * 1000;
    if (phase === 'focus' && prefs.syncAudio) {
      if (prefs.ambientType !== 'off' && !ambientPlaying) startAmbient(prefs.ambientType);
      if (pausedByBreakMusic && tracks.length > 0 && !musicPlaying) toggleMusicPlay();
    }
    stopTick();
    tickTimer = setInterval(() => {
      if (!running) return;
      const left = Math.max(0, Math.ceil((targetEndTs - Date.now()) / 1000));
      if (left !== remainingSec) {
        remainingSec = left;
        emit();
      }
      if (left <= 0) handlePhaseFinished();
    }, 300);
    emit();
  }

  function pauseTimer() {
    if (!running) return;
    remainingSec = Math.max(0, Math.ceil((targetEndTs - Date.now()) / 1000));
    running = false;
    stopTick();
    emit();
  }

  function resetTimer() {
    running = false;
    stopTick();
    remainingSec = (phase === 'focus' ? prefs.focusMin : prefs.breakMin) * 60;
    emit();
  }

  function skipPhase() {
    running = false;
    stopTick();
    phase = phase === 'focus' ? 'break' : 'focus';
    remainingSec = (phase === 'focus' ? prefs.focusMin : prefs.breakMin) * 60;
    syncAudioForPhase();
    emit();
  }

  function updateDurations(focusMin, breakMin) {
    const f = Math.max(1, Math.min(180, Math.round(Number(focusMin) || 25)));
    const b = Math.max(1, Math.min(60, Math.round(Number(breakMin) || 5)));
    prefs.focusMin = f;
    prefs.breakMin = b;
    saveFocusPrefs(prefs);
    if (!running) {
      remainingSec = (phase === 'focus' ? f : b) * 60;
    }
    emit();
  }

  function setOption(key, val) {
    prefs[key] = Boolean(val);
    saveFocusPrefs(prefs);
    emit();
  }

  function getState() {
    return {
      prefs: { ...prefs },
      phase,
      remainingSec,
      running,
      completedSets,
      ambientPlaying,
      tracks: [...tracks],
      currentTrackIndex,
      musicPlaying
    };
  }

  function emit() {
    if (typeof onStateChange === 'function') onStateChange(getState());
  }

  refreshTracks();

  return {
    getState,
    startTimer,
    pauseTimer,
    resetTimer,
    skipPhase,
    updateDurations,
    setOption,
    startAmbient,
    setAmbientVolume,
    refreshTracks,
    addTracksFromFiles,
    removeTrack,
    loadAndPlayTrack,
    toggleMusicPlay,
    playNextTrack,
    playPrevTrack,
    setMusicVolume,
    toggleMusicLoop,
    toggleMusicShuffle,
    setDucked
  };
}
