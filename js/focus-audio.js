const FOCUS_PREFS_KEY = 'studyloop_focus_prefs_v1';
const MUSIC_DB_NAME = 'studyloop_music_v1';
const MUSIC_STORE = 'tracks';

function loadFocusPrefs() {
  try {
    const raw = localStorage.getItem(FOCUS_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        focusMin: Math.max(1, Math.min(180, Number(p.focusMin) || 25)),
        breakMin: Math.max(1, Math.min(60, Number(p.breakMin) || 5)),
        autoNext: p.autoNext !== false,
        syncAudio: Boolean(p.syncAudio),
        ambientVol: Math.max(0, Math.min(100, Number(p.ambientVol ?? 40))),
        musicVol: Math.max(0, Math.min(100, Number(p.musicVol ?? 65))),
        loopMode: ['all', 'one', 'off'].includes(p.loopMode) ? p.loopMode : 'all',
        shuffle: Boolean(p.shuffle)
      };
    }
  } catch (_) {}
  return {
    focusMin: 25,
    breakMin: 5,
    autoNext: true,
    syncAudio: false,
    ambientVol: 40,
    musicVol: 65,
    loopMode: 'all',
    shuffle: false
  };
}

function saveFocusPrefs(prefs) {
  try {
    localStorage.setItem(FOCUS_PREFS_KEY, JSON.stringify(prefs));
  } catch (_) {}
}

let musicDbPromise = null;
function openMusicDb() {
  if (musicDbPromise) return musicDbPromise;
  musicDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(MUSIC_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MUSIC_STORE)) {
        db.createObjectStore(MUSIC_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return musicDbPromise;
}

export function createFocusEngine() {
  const prefs = loadFocusPrefs();
  const listeners = new Set();

  const state = {
    prefs,
    phase: 'focus', // 'focus' | 'break'
    running: false,
    remainingSec: prefs.focusMin * 60,
    completedSets: 0,
    ambientType: 'off',
    ambientPlaying: false,
    tracks: [], // [{ id, name, size, blob }]
    currentTrackIndex: -1,
    musicPlaying: false,
    musicCurrentTime: 0,
    musicDuration: 0,
    syncStatus: ''
  };

  let timerId = null;
  let audioCtx = null;
  let ambientNode = null;
  let ambientGain = null;

  const audioEl = new Audio();
  audioEl.preload = 'metadata';
  let currentObjectUrl = '';

  const emit = () => {
    listeners.forEach((fn) => {
      try { fn(state); } catch (_) {}
    });
  };

  const playBell = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = audioCtx || new Ctx();
      audioCtx = ctx;
      if (ctx.state === 'suspended') ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.62);
    } catch (_) {}
  };

  /* ---- Ambient Noise (Web Audio) ---- */
  const stopAmbient = () => {
    try { ambientNode?.stop?.(); } catch (_) {}
    try { ambientNode?.disconnect?.(); } catch (_) {}
    try { ambientGain?.disconnect?.(); } catch (_) {}
    ambientNode = null;
    ambientGain = null;
    state.ambientPlaying = false;
  };

  const startAmbient = (type) => {
    stopAmbient();
    state.ambientType = type;
    if (type === 'off') {
      emit();
      return;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = audioCtx || new Ctx();
      audioCtx = ctx;
      if (ctx.state === 'suspended') ctx.resume();

      const bufferSize = ctx.sampleRate * 3;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);

      if (type === 'white') {
        for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * 0.25;
      } else if (type === 'pink') {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < bufferSize; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520;
          b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.05;
          b6 = w * 0.115926;
        }
      } else {
        // Brown noise (and gentle filtered rain)
        let lastOut = 0;
        for (let i = 0; i < bufferSize; i++) {
          const w = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.02 * w) / 1.02;
          data[i] = lastOut * (type === 'rain' ? 2.4 : 3.2);
        }
      }

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const gain = ctx.createGain();
      gain.gain.value = (prefs.ambientVol / 100) * 0.7;

      if (type === 'rain') {
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 950;
        filter.Q.value = 0.65;
        src.connect(filter);
        filter.connect(gain);
      } else {
        src.connect(gain);
      }

      gain.connect(ctx.destination);
      src.start();
      ambientNode = src;
      ambientGain = gain;
      state.ambientPlaying = true;
    } catch (_) {
      state.ambientPlaying = false;
    }
    emit();
  };

  /* ---- Pomodoro Timer ---- */
  const stopTimerInterval = () => {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    state.running = false;
  };

  const switchPhase = (autoStart) => {
    if (state.phase === 'focus') {
      state.completedSets += 1;
      state.phase = 'break';
      state.remainingSec = prefs.breakMin * 60;
      if (prefs.syncAudio) {
        if (state.musicPlaying) audioEl.pause();
        if (state.ambientPlaying) stopAmbient();
      }
    } else {
      state.phase = 'focus';
      state.remainingSec = prefs.focusMin * 60;
    }
    if (!autoStart) stopTimerInterval();
    emit();
  };

  const startTimer = () => {
    if (state.running) return;
    state.running = true;
    timerId = setInterval(() => {
      state.remainingSec -= 1;
      if (state.remainingSec <= 0) {
        playBell();
        switchPhase(prefs.autoNext);
      } else {
        emit();
      }
    }, 1000);
    emit();
  };

  /* ---- Local Music Playlist ---- */
  const loadTrackAt = (index, autoplay = false) => {
    if (state.tracks.length === 0) {
      state.currentTrackIndex = -1;
      state.musicPlaying = false;
      state.musicCurrentTime = 0;
      state.musicDuration = 0;
      emit();
      return;
    }
    const idx = ((index % state.tracks.length) + state.tracks.length) % state.tracks.length;
    state.currentTrackIndex = idx;
    const track = state.tracks[idx];
    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = '';
    }
    currentObjectUrl = URL.createObjectURL(track.blob);
    audioEl.src = currentObjectUrl;
    audioEl.volume = prefs.musicVol / 100;
    state.musicCurrentTime = 0;
    state.musicDuration = 0;
    if (autoplay) {
      audioEl.play().catch(() => {});
    }
    emit();
  };

  const nextTrack = (autoplay = true) => {
    if (state.tracks.length === 0) return;
    if (prefs.shuffle && state.tracks.length > 1) {
      let nextIdx = state.currentTrackIndex;
      while (nextIdx === state.currentTrackIndex) {
        nextIdx = Math.floor(Math.random() * state.tracks.length);
      }
      loadTrackAt(nextIdx, autoplay);
      return;
    }
    loadTrackAt(state.currentTrackIndex + 1, autoplay);
  };

  audioEl.addEventListener('play', () => { state.musicPlaying = true; emit(); });
  audioEl.addEventListener('pause', () => { state.musicPlaying = false; emit(); });
  audioEl.addEventListener('loadedmetadata', () => {
    state.musicDuration = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    emit();
  });
  audioEl.addEventListener('timeupdate', () => {
    state.musicCurrentTime = audioEl.currentTime || 0;
    if (Number.isFinite(audioEl.duration)) state.musicDuration = audioEl.duration;
    emit();
  });
  audioEl.addEventListener('ended', () => {
    if (prefs.loopMode === 'one') {
      audioEl.currentTime = 0;
      audioEl.play().catch(() => {});
    } else if (prefs.loopMode === 'all' || state.currentTrackIndex + 1 < state.tracks.length) {
      nextTrack(true);
    } else {
      state.musicPlaying = false;
      emit();
    }
  });

  // Hydrate saved tracks from IndexedDB
  openMusicDb()
    .then((db) => new Promise((resolve) => {
      const tx = db.transaction(MUSIC_STORE, 'readonly');
      const req = tx.objectStore(MUSIC_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    }))
    .then((rows) => {
      state.tracks = rows;
      if (rows.length > 0 && state.currentTrackIndex === -1) {
        loadTrackAt(0, false);
      } else {
        emit();
      }
    })
    .catch(() => {});

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => listeners.delete(fn);
    },
    toggleTimer() {
      if (state.running) {
        stopTimerInterval();
        emit();
      } else {
        startTimer();
      }
    },
    resetTimer() {
      stopTimerInterval();
      state.remainingSec = (state.phase === 'break' ? prefs.breakMin : prefs.focusMin) * 60;
      emit();
    },
    skipPhase() {
      switchPhase(state.running);
    },
    setDurations(focusMin, breakMin) {
      prefs.focusMin = Math.max(1, Math.min(180, Math.round(Number(focusMin) || 25)));
      prefs.breakMin = Math.max(1, Math.min(60, Math.round(Number(breakMin) || 5)));
      saveFocusPrefs(prefs);
      if (!state.running) {
        state.remainingSec = (state.phase === 'break' ? prefs.breakMin : prefs.focusMin) * 60;
      }
      emit();
    },
    setOption(key, val) {
      prefs[key] = val;
      saveFocusPrefs(prefs);
      emit();
    },
    setAmbient(type) {
      startAmbient(type);
    },
    setAmbientVolume(v) {
      prefs.ambientVol = Math.max(0, Math.min(100, Number(v) || 0));
      saveFocusPrefs(prefs);
      if (ambientGain) ambientGain.gain.value = (prefs.ambientVol / 100) * 0.7;
      emit();
    },
    setMusicVolume(v) {
      prefs.musicVol = Math.max(0, Math.min(100, Number(v) || 0));
      saveFocusPrefs(prefs);
      audioEl.volume = prefs.musicVol / 100;
      emit();
    },
    toggleMusicPlay() {
      if (state.tracks.length === 0) return;
      if (state.currentTrackIndex < 0) {
        loadTrackAt(0, true);
        return;
      }
      if (audioEl.paused) audioEl.play().catch(() => {});
      else audioEl.pause();
    },
    prevTrack() {
      if (state.tracks.length === 0) return;
      if (audioEl.currentTime > 3) {
        audioEl.currentTime = 0;
        return;
      }
      loadTrackAt(state.currentTrackIndex - 1, true);
    },
    nextTrack() {
      nextTrack(true);
    },
    selectTrack(idx) {
      loadTrackAt(idx, true);
    },
    seekRatio(ratio) {
      if (!Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
      audioEl.currentTime = Math.max(0, Math.min(audioEl.duration, audioEl.duration * ratio));
      state.musicCurrentTime = audioEl.currentTime;
      emit();
    },
    cycleLoopMode() {
      prefs.loopMode = prefs.loopMode === 'all' ? 'one' : (prefs.loopMode === 'one' ? 'off' : 'all');
      saveFocusPrefs(prefs);
      emit();
    },
    toggleShuffle() {
      prefs.shuffle = !prefs.shuffle;
      saveFocusPrefs(prefs);
      emit();
    },
    async addMusicFiles(fileList) {
      const files = Array.from(fileList || []).filter((f) => f && f.type.startsWith('audio/'));
      if (files.length === 0) return 0;
      const db = await openMusicDb().catch(() => null);
      let added = 0;
      for (const f of files) {
        const entry = {
          id: `trk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          name: f.name.replace(/\.[^.]+$/, ''),
          size: f.size,
          blob: f
        };
        state.tracks.push(entry);
        added += 1;
        if (db) {
          await new Promise((resolve) => {
            const tx = db.transaction(MUSIC_STORE, 'readwrite');
            tx.objectStore(MUSIC_STORE).put(entry);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        }
      }
      if (state.currentTrackIndex === -1 && state.tracks.length > 0) {
        loadTrackAt(0, false);
      } else {
        emit();
      }
      return added;
    },
    async removeTrack(idx) {
      const target = state.tracks[idx];
      if (!target) return;
      state.tracks.splice(idx, 1);
      const db = await openMusicDb().catch(() => null);
      if (db) {
        await new Promise((resolve) => {
          const tx = db.transaction(MUSIC_STORE, 'readwrite');
          tx.objectStore(MUSIC_STORE).delete(target.id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      }
      if (state.tracks.length === 0) {
        audioEl.pause();
        state.currentTrackIndex = -1;
        state.musicPlaying = false;
        emit();
      } else if (idx === state.currentTrackIndex) {
        loadTrackAt(Math.min(idx, state.tracks.length - 1), state.musicPlaying);
      } else if (idx < state.currentTrackIndex) {
        state.currentTrackIndex -= 1;
        emit();
      } else {
        emit();
      }
    }
  };
}
