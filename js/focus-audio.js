const FOCUS_PREFS_KEY = 'studyloop_focus_prefs_v2';
const EMBED_BOOKMARKS_KEY = 'studyloop_music_embeds_v1';
const MUSIC_DB_NAME = 'studyloop_music_v1';
const MUSIC_STORE = 'tracks';

export const NOISE_CHANNELS = [
  { id: 'brown', label: 'ブラウン', desc: '重低音・深い集中' },
  { id: 'pink', label: 'ピンク', desc: 'やわらかな風・滝' },
  { id: 'white', label: 'ホワイト', desc: '周囲の雑音を遮断' },
  { id: 'rain', label: '雨音', desc: 'しとしと降る雨' },
  { id: 'fire', label: '焚き火', desc: 'ゆらぎ＋パチパチ音' },
  { id: 'cafe', label: 'カフェ風', desc: '落ち着いた室内環境' }
];

export const NOISE_PRESETS = {
  deep: { label: '深い集中', mix: { brown: 60, pink: 25, white: 0, rain: 0, fire: 0, cafe: 0 } },
  rainStudy: { label: '雨の書斎', mix: { brown: 30, pink: 0, white: 0, rain: 55, fire: 25, cafe: 0 } },
  cafeRain: { label: 'カフェ雨', mix: { brown: 15, pink: 0, white: 0, rain: 35, fire: 0, cafe: 48 } },
  library: { label: '図書館', mix: { brown: 10, pink: 30, white: 14, rain: 0, fire: 0, cafe: 16 } },
  campfire: { label: '焚き火', mix: { brown: 25, pink: 10, white: 0, rain: 0, fire: 70, cafe: 0 } }
};

function defaultNoiseMix() {
  return { brown: 0, pink: 0, white: 0, rain: 0, fire: 0, cafe: 0 };
}

function normalizeNoiseMix(raw) {
  const out = defaultNoiseMix();
  if (raw && typeof raw === 'object') {
    for (const ch of NOISE_CHANNELS) {
      const n = Math.round(Number(raw[ch.id] || 0));
      out[ch.id] = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
    }
  }
  return out;
}

function loadFocusPrefs() {
  try {
    const raw = localStorage.getItem(FOCUS_PREFS_KEY) || localStorage.getItem('studyloop_focus_prefs_v1');
    if (raw) {
      const p = JSON.parse(raw);
      return {
        focusMin: Math.max(1, Math.min(180, Number(p.focusMin) || 25)),
        breakMin: Math.max(1, Math.min(60, Number(p.breakMin) || 5)),
        autoNext: p.autoNext !== false,
        syncAudio: Boolean(p.syncAudio),
        ambientVol: Math.max(0, Math.min(100, Number(p.ambientVol ?? 60))),
        noiseMix: normalizeNoiseMix(p.noiseMix),
        customNoiseMix: p.customNoiseMix ? normalizeNoiseMix(p.customNoiseMix) : null,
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
    ambientVol: 60,
    noiseMix: defaultNoiseMix(),
    customNoiseMix: null,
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

export function loadEmbedBookmarks() {
  try {
    const raw = localStorage.getItem(EMBED_BOOKMARKS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((b) => b && b.embedUrl) : [];
  } catch (_) {
    return [];
  }
}

export function saveEmbedBookmarks(list) {
  try {
    localStorage.setItem(EMBED_BOOKMARKS_KEY, JSON.stringify((list || []).slice(0, 40)));
  } catch (_) {}
}

/**
 * Parses Spotify / Apple Music / YouTube / YouTube Music URLs into safe embed configurations.
 */
export function parseMusicEmbedUrl(rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) return null;

  // Support Spotify URI like spotify:playlist:37i9dQZF1DX...
  const spUri = input.match(/^spotify:(track|album|playlist|episode|show|artist):([a-zA-Z0-9]+)$/i);
  if (spUri) {
    const type = spUri[1].toLowerCase();
    const id = spUri[2];
    const compact = type === 'track' || type === 'episode';
    return {
      service: 'spotify',
      serviceLabel: 'Spotify',
      embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator`,
      openUrl: `https://open.spotify.com/${type}/${id}`,
      height: compact ? 152 : 352,
      defaultTitle: `Spotify (${type})`
    };
  }

  let url;
  try {
    url = new URL(input.startsWith('http') ? input : `https://${input}`);
  } catch (_) {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  // 1. Spotify Web URL (handles /intl-ja/playlist/... and /embed/...)
  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const filtered = parts.filter((p) => !/^intl-[a-z-]+$/i.test(p) && p !== 'embed');
    const type = (filtered[0] || '').toLowerCase();
    const id = filtered[1] || '';
    if (['track', 'album', 'playlist', 'episode', 'show', 'artist'].includes(type) && id) {
      const compact = type === 'track' || type === 'episode';
      return {
        service: 'spotify',
        serviceLabel: 'Spotify',
        embedUrl: `https://open.spotify.com/embed/${type}/${encodeURIComponent(id)}?utm_source=generator`,
        openUrl: `https://open.spotify.com/${type}/${encodeURIComponent(id)}`,
        height: compact ? 152 : 352,
        defaultTitle: `Spotify (${type})`
      };
    }
    return null;
  }

  // 2. Apple Music URL (music.apple.com -> embed.music.apple.com)
  if (host === 'music.apple.com' || host === 'embed.music.apple.com') {
    const cleanPath = url.pathname || '/';
    const search = url.search || '';
    const isSingleSong = url.searchParams.has('i') || cleanPath.includes('/song/');
    return {
      service: 'apple',
      serviceLabel: 'Apple Music',
      embedUrl: `https://embed.music.apple.com${cleanPath}${search}`,
      openUrl: `https://music.apple.com${cleanPath}${search}`,
      height: isSingleSong ? 175 : 390,
      defaultTitle: 'Apple Music'
    };
  }

  // 3. YouTube / YouTube Music / youtu.be
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be' ||
    host === 'youtube-nocookie.com'
  ) {
    let videoId = '';
    const listId = url.searchParams.get('list') || '';
    if (host === 'youtu.be') {
      videoId = url.pathname.split('/').filter(Boolean)[0] || '';
    } else if (url.pathname.startsWith('/embed/')) {
      videoId = url.pathname.split('/')[2] || '';
    } else if (url.pathname.startsWith('/shorts/') || url.pathname.startsWith('/live/')) {
      videoId = url.pathname.split('/')[2] || '';
    } else {
      videoId = url.searchParams.get('v') || '';
    }

    const isYtMusic = host === 'music.youtube.com';
    const label = isYtMusic ? 'YouTube Music' : 'YouTube';

    if (videoId && videoId !== 'videoseries') {
      const q = listId ? `?list=${encodeURIComponent(listId)}&rel=0` : '?rel=0';
      return {
        service: 'youtube',
        serviceLabel: label,
        embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}${q}`,
        openUrl: input,
        height: 220,
        defaultTitle: label
      };
    }
    if (listId) {
      return {
        service: 'youtube',
        serviceLabel: label,
        embedUrl: `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(listId)}&rel=0`,
        openUrl: input,
        height: 230,
        defaultTitle: `${label} プレイリスト`
      };
    }
    return null;
  }

  return null;
}

/**
 * Configures iOS 17+ Safari Audio Session to 'playback' so background audio & mute-switch bypass work.
 */
function ensurePlaybackAudioSession() {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch (_) {}
}

/**
 * Detects iOS / iPadOS (including iPad desktop-mode UA) where HTMLAudioElement.volume is read-only.
 */
function isAppleMobileAudio() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iP(hone|ad|od)/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/**
 * Synchronously synthesizes a seamless 6-minute (360s) stereo 16-bit PCM WAV Blob URL
 * by generating one warmed-up 12-second equal-power crossfaded stereo PCM unit (~1 MB)
 * and repeating that exact Uint8Array reference 30 times inside a single WAV Blob.
 *
 * Result:
 * - Zero 5-6s browser <audio loop> gaps (360s continuous PCM stream!)
 * - ~1 MB JS heap allocation, ~25 ms build time
 * - Full iOS / iPadOS background & lock-screen playback support
 */
function buildSeamlessMixedWavUrl(noiseMix, masterVol) {
  const sampleRate = 22050;
  const warmupSec = 1.0;
  const unitSec = 12.0;
  const fadeSec = 1.0;
  const repeats = 30; // 12s * 30 = 360 seconds (6 minutes continuous)

  const warmupFrames = Math.floor(sampleRate * warmupSec);
  const unitFrames = Math.floor(sampleRate * unitSec);
  const fadeFrames = Math.floor(sampleRate * fadeSec);
  const recordFrames = unitFrames + fadeFrames;
  const totalSimFrames = warmupFrames + recordFrames;

  const master = Math.max(0, Math.min(1, (Number(masterVol) || 0) / 100));
  const wBrown = (Number(noiseMix.brown) || 0) / 100;
  const wPink = (Number(noiseMix.pink) || 0) / 100;
  const wWhite = (Number(noiseMix.white) || 0) / 100;
  const wRain = (Number(noiseMix.rain) || 0) / 100;
  const wFire = (Number(noiseMix.fire) || 0) / 100;
  const wCafe = (Number(noiseMix.cafe) || 0) / 100;

  const leftRaw = new Float32Array(recordFrames);
  const rightRaw = new Float32Array(recordFrames);

  // Per-channel filter states (stereo L/R independent for wide, natural soundstage)
  let brL = 0, brR = 0;
  let pkL0 = 0, pkL1 = 0, pkL2 = 0, pkL3 = 0, pkL4 = 0, pkL5 = 0, pkL6 = 0;
  let pkR0 = 0, pkR1 = 0, pkR2 = 0, pkR3 = 0, pkR4 = 0, pkR5 = 0, pkR6 = 0;
  let rainLpL = 0, rainLpR = 0, rainHpL = 0, rainHpR = 0;
  let fireLpL = 0, fireLpR = 0, crackleEnvL = 0, crackleEnvR = 0;
  let cafeLpL = 0, cafeLpR = 0, cafeHpL = 0, cafeHpR = 0;

  // Use integer cycles over unitSec (12.0s) so slow modulation envelopes are 100% phase-continuous
  const invSr = 1 / sampleRate;
  const twoPi = Math.PI * 2;
  const fRain = 3 / unitSec;     // 0.25 Hz
  const fFire1 = 8 / unitSec;    // 0.667 Hz
  const fFire2 = 3 / unitSec;    // 0.25 Hz
  const fCafe1 = 5 / unitSec;    // 0.417 Hz
  const fCafe2 = 2 / unitSec;    // 0.167 Hz
  const fCafe3 = 4 / unitSec;    // 0.333 Hz

  for (let idx = 0; idx < totalSimFrames; idx++) {
    const recIdx = idx - warmupFrames;
    const t = recIdx * invSr;
    const nL = Math.random() * 2 - 1;
    const nR = Math.random() * 2 - 1;
    let outL = 0;
    let outR = 0;

    if (wBrown > 0) {
      brL = (brL + 0.024 * nL) / 1.024;
      brR = (brR + 0.024 * nR) / 1.024;
      const monoBr = (brL + brR) * 0.35;
      outL += (brL * 0.65 + monoBr) * 2.9 * wBrown;
      outR += (brR * 0.65 + monoBr) * 2.9 * wBrown;
    }

    if (wPink > 0) {
      pkL0 = 0.99886 * pkL0 + nL * 0.0555179;
      pkL1 = 0.99332 * pkL1 + nL * 0.0750759;
      pkL2 = 0.96900 * pkL2 + nL * 0.1538520;
      pkL3 = 0.86650 * pkL3 + nL * 0.3104856;
      pkL4 = 0.55000 * pkL4 + nL * 0.5329522;
      pkL5 = -0.7616 * pkL5 - nL * 0.0168980;
      const pL = (pkL0 + pkL1 + pkL2 + pkL3 + pkL4 + pkL5 + pkL6 + nL * 0.5362) * 0.052;
      pkL6 = nL * 0.115926;

      pkR0 = 0.99886 * pkR0 + nR * 0.0555179;
      pkR1 = 0.99332 * pkR1 + nR * 0.0750759;
      pkR2 = 0.96900 * pkR2 + nR * 0.1538520;
      pkR3 = 0.86650 * pkR3 + nR * 0.3104856;
      pkR4 = 0.55000 * pkR4 + nR * 0.5329522;
      pkR5 = -0.7616 * pkR5 - nR * 0.0168980;
      const pR = (pkR0 + pkR1 + pkR2 + pkR3 + pkR4 + pkR5 + pkR6 + nR * 0.5362) * 0.052;
      pkR6 = nR * 0.115926;

      outL += pL * wPink;
      outR += pR * wPink;
    }

    if (wWhite > 0) {
      outL += nL * 0.19 * wWhite;
      outR += nR * 0.19 * wWhite;
    }

    if (wRain > 0) {
      rainLpL += 0.28 * (nL - rainLpL);
      rainHpL += 0.03 * (rainLpL - rainHpL);
      rainLpR += 0.28 * (nR - rainLpR);
      rainHpR += 0.03 * (rainLpR - rainHpR);
      const rainMod = 0.88 + 0.12 * Math.sin(twoPi * fRain * t);
      let dropL = 0, dropR = 0;
      if (Math.random() < 0.0016) dropL = (Math.random() * 2 - 1) * 0.45;
      if (Math.random() < 0.0016) dropR = (Math.random() * 2 - 1) * 0.45;
      outL += ((rainLpL - rainHpL) * 0.62 * rainMod + dropL) * wRain;
      outR += ((rainLpR - rainHpR) * 0.62 * rainMod + dropR) * wRain;
    }

    if (wFire > 0) {
      fireLpL += 0.018 * (nL - fireLpL);
      fireLpR += 0.018 * (nR - fireLpR);
      const flicker = 0.78 + 0.22 * Math.sin(twoPi * fFire1 * t + 0.4 * Math.sin(twoPi * fFire2 * t));
      if (Math.random() < 0.00055) crackleEnvL = 0.55 + Math.random() * 0.45;
      if (Math.random() < 0.00055) crackleEnvR = 0.55 + Math.random() * 0.45;
      const crkL = crackleEnvL > 0.002 ? nL * crackleEnvL * 0.72 : 0;
      const crkR = crackleEnvR > 0.002 ? nR * crackleEnvR * 0.72 : 0;
      crackleEnvL *= 0.945;
      crackleEnvR *= 0.945;
      outL += (fireLpL * 3.1 * flicker + crkL) * wFire;
      outR += (fireLpR * 3.1 * flicker + crkR) * wFire;
    }

    if (wCafe > 0) {
      cafeLpL += 0.11 * (nL - cafeLpL);
      cafeHpL += 0.014 * (cafeLpL - cafeHpL);
      cafeLpR += 0.11 * (nR - cafeLpR);
      cafeHpR += 0.014 * (cafeLpR - cafeHpR);
      const swellL = 0.75 + 0.25 * Math.sin(twoPi * fCafe1 * t) * Math.cos(twoPi * fCafe2 * t);
      const swellR = 0.75 + 0.25 * Math.cos(twoPi * fCafe3 * t) * Math.sin(twoPi * fCafe2 * t);
      outL += (cafeLpL - cafeHpL) * 0.95 * swellL * wCafe;
      outR += (cafeLpR - cafeHpR) * 0.95 * swellR * wCafe;
    }

    if (recIdx >= 0) {
      leftRaw[recIdx] = outL;
      rightRaw[recIdx] = outR;
    }
  }

  // Build one 12-second equal-power crossfaded stereo 16-bit PCM chunk
  const numChannels = 2;
  const bitsPerSample = 16;
  const bytesPerFrame = numChannels * (bitsPerSample / 8);
  const unitBytes = unitFrames * bytesPerFrame;
  const totalDataBytes = unitBytes * repeats;

  const pcmBuf = new ArrayBuffer(unitBytes);
  const pcmView = new DataView(pcmBuf);
  const gainScale = master * 0.85;
  let ptr = 0;

  for (let i = 0; i < unitFrames; i++) {
    let sL = leftRaw[i];
    let sR = rightRaw[i];
    if (i < fadeFrames) {
      const p = i / fadeFrames;
      const wHead = Math.sin(p * Math.PI * 0.5);
      const wTail = Math.cos(p * Math.PI * 0.5);
      sL = sL * wHead + leftRaw[unitFrames + i] * wTail;
      sR = sR * wHead + rightRaw[unitFrames + i] * wTail;
    }
    const clampedL = Math.tanh(sL * gainScale);
    const clampedR = Math.tanh(sR * gainScale);
    pcmView.setInt16(ptr, Math.round(clampedL * 32767), true);
    pcmView.setInt16(ptr + 2, Math.round(clampedR * 32767), true);
    ptr += 4;
  }

  // Build 44-byte RIFF/WAVE header covering all `repeats` contiguous copies
  const headerBuf = new ArrayBuffer(44);
  const headerView = new DataView(headerBuf);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) headerView.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  headerView.setUint32(4, 36 + totalDataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  headerView.setUint32(16, 16, true);
  headerView.setUint16(20, 1, true); // PCM
  headerView.setUint16(22, numChannels, true);
  headerView.setUint32(24, sampleRate, true);
  headerView.setUint32(28, sampleRate * bytesPerFrame, true);
  headerView.setUint16(32, bytesPerFrame, true);
  headerView.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  headerView.setUint32(40, totalDataBytes, true);

  const pcmChunk = new Uint8Array(pcmBuf);
  const parts = [new Uint8Array(headerBuf)];
  for (let r = 0; r < repeats; r++) {
    parts.push(pcmChunk);
  }

  const blob = new Blob(parts, { type: 'audio/wav' });
  return URL.createObjectURL(blob);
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
    ambientPlaying: false,
    tracks: [], // [{ id, name, size, blob }]
    currentTrackIndex: -1,
    musicPlaying: false,
    musicCurrentTime: 0,
    musicDuration: 0,
    syncStatus: ''
  };

  let timerId = null;
  let bellCtx = null;

  // Native <audio> element for iOS/iPadOS background-capable mixed noise playback
  const ambientEl = document.createElement('audio');
  ambientEl.loop = true;
  ambientEl.preload = 'auto';
  ambientEl.setAttribute('playsinline', '');
  ambientEl.setAttribute('webkit-playsinline', '');
  const appleMobileAudio = isAppleMobileAudio();
  let ambientBlobUrl = '';
  let rebuildNoiseTimer = null;
  let isSwappingAmbientSrc = false;

  // Native <audio> element for local music tracks
  const audioEl = document.createElement('audio');
  audioEl.preload = 'metadata';
  audioEl.setAttribute('playsinline', '');
  audioEl.setAttribute('webkit-playsinline', '');
  let currentObjectUrl = '';

  const emit = () => {
    listeners.forEach((fn) => {
      try { fn(state); } catch (_) {}
    });
  };

  const hasActiveNoiseChannels = () =>
    NOISE_CHANNELS.some((ch) => Number(prefs.noiseMix[ch.id] || 0) > 0);

  const getNoiseSummaryText = () => {
    const active = NOISE_CHANNELS
      .filter((ch) => Number(prefs.noiseMix[ch.id] || 0) > 0)
      .map((ch) => `${ch.label}${prefs.noiseMix[ch.id]}%`);
    return active.length > 0 ? active.join(' + ') : 'スライダーかプリセットで調合';
  };

  const updateMediaSession = () => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const ms = navigator.mediaSession;
      const nowTrack = state.currentTrackIndex >= 0 ? state.tracks[state.currentTrackIndex] : null;
      if (state.musicPlaying && nowTrack) {
        ms.metadata = new MediaMetadata({
          title: nowTrack.name || 'StudyLoop 音楽',
          artist: state.ambientPlaying ? `StudyLoop (+環境音)` : 'StudyLoop',
          album: 'StudyLoop 集中BGM'
        });
        ms.playbackState = 'playing';
      } else if (state.ambientPlaying) {
        ms.metadata = new MediaMetadata({
          title: '環境音ミックス',
          artist: getNoiseSummaryText(),
          album: 'StudyLoop 集中ノイズ'
        });
        ms.playbackState = 'playing';
      } else {
        ms.playbackState = 'paused';
      }
    } catch (_) {}
  };

  const bindMediaSessionActions = () => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const safeSet = (action, handler) => {
      try { ms.setActionHandler(action, handler); } catch (_) {}
    };
    safeSet('play', () => {
      ensurePlaybackAudioSession();
      if (state.tracks.length > 0 && state.currentTrackIndex >= 0 && audioEl.paused && !state.ambientPlaying) {
        audioEl.play().catch(() => {});
      } else if (hasActiveNoiseChannels() && !state.ambientPlaying) {
        playAmbientNow(true);
      } else if (state.tracks.length > 0 && state.currentTrackIndex >= 0) {
        audioEl.play().catch(() => {});
      }
    });
    safeSet('pause', () => {
      if (state.musicPlaying) audioEl.pause();
      if (state.ambientPlaying) pauseAmbient();
    });
    safeSet('previoustrack', () => {
      if (state.tracks.length > 0) api.prevTrack();
    });
    safeSet('nexttrack', () => {
      if (state.tracks.length > 0) api.nextTrack();
    });
    safeSet('seekto', (details) => {
      if (details && typeof details.seekTime === 'number' && Number.isFinite(audioEl.duration)) {
        audioEl.currentTime = Math.max(0, Math.min(audioEl.duration, details.seekTime));
      }
    });
  };
  bindMediaSessionActions();

  const playBell = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = bellCtx || new Ctx();
      bellCtx = ctx;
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

  /* ---- Multi-Noise Stereo WAV Engine ---- */
  const pauseAmbient = () => {
    clearTimeout(rebuildNoiseTimer);
    rebuildNoiseTimer = null;
    try { ambientEl.pause(); } catch (_) {}
    state.ambientPlaying = false;
    updateMediaSession();
    emit();
  };

  const refreshAmbientWavSource = (shouldPlay) => {
    if (!hasActiveNoiseChannels() || prefs.ambientVol <= 0) {
      pauseAmbient();
      return;
    }
    ensurePlaybackAudioSession();
    const prevUrl = ambientBlobUrl;
    // On iOS/iPadOS element.volume is read-only (1.0), so bake masterVol into WAV;
    // on Desktop/Android bake at 100% and adjust ambientEl.volume live without rebuilding!
    const bakedVol = appleMobileAudio ? prefs.ambientVol : 100;
    const nextUrl = buildSeamlessMixedWavUrl(prefs.noiseMix, bakedVol);
    ambientBlobUrl = nextUrl;

    isSwappingAmbientSrc = true;
    ambientEl.src = nextUrl;
    ambientEl.volume = appleMobileAudio ? 1.0 : Math.max(0, Math.min(1, prefs.ambientVol / 100));
    if (shouldPlay) {
      const p = ambientEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          isSwappingAmbientSrc = false;
          state.ambientPlaying = true;
          updateMediaSession();
          emit();
        }).catch(() => {
          isSwappingAmbientSrc = false;
          state.ambientPlaying = false;
          updateMediaSession();
          emit();
        });
      } else {
        isSwappingAmbientSrc = false;
      }
    } else {
      isSwappingAmbientSrc = false;
    }
    if (prevUrl) {
      setTimeout(() => {
        try { URL.revokeObjectURL(prevUrl); } catch (_) {}
      }, 600);
    }
  };

  const playAmbientNow = (fallbackToDeep = false) => {
    if (!hasActiveNoiseChannels()) {
      if (!fallbackToDeep) return false;
      prefs.noiseMix = normalizeNoiseMix(NOISE_PRESETS.deep.mix);
      saveFocusPrefs(prefs);
    }
    if (prefs.ambientVol <= 0) {
      prefs.ambientVol = 60;
      saveFocusPrefs(prefs);
    }
    state.ambientPlaying = true;
    refreshAmbientWavSource(true);
    updateMediaSession();
    emit();
    return true;
  };

  const scheduleAmbientRebuild = (autoStartIfStopped = false) => {
    clearTimeout(rebuildNoiseTimer);
    if (!hasActiveNoiseChannels() || prefs.ambientVol <= 0) {
      pauseAmbient();
      return;
    }
    const wantPlay = state.ambientPlaying || autoStartIfStopped;
    if (!wantPlay) {
      emit();
      return;
    }
    // Short debounce while dragging slider so synthesis stays silky smooth
    rebuildNoiseTimer = setTimeout(() => {
      rebuildNoiseTimer = null;
      refreshAmbientWavSource(true);
    }, 150);
  };

  ambientEl.addEventListener('play', () => {
    state.ambientPlaying = true;
    updateMediaSession();
    emit();
  });
  ambientEl.addEventListener('pause', () => {
    // Ignore transient pause during src hot-swap
    if (!isSwappingAmbientSrc && !rebuildNoiseTimer && ambientEl.paused) {
      state.ambientPlaying = false;
      updateMediaSession();
      emit();
    }
  });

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
        if (state.ambientPlaying) pauseAmbient();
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
      updateMediaSession();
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
      ensurePlaybackAudioSession();
      audioEl.play().catch(() => {});
    }
    updateMediaSession();
    emit();
  };

  const nextTrackInternal = (autoplay = true) => {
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

  audioEl.addEventListener('play', () => {
    state.musicPlaying = true;
    updateMediaSession();
    emit();
  });
  audioEl.addEventListener('pause', () => {
    state.musicPlaying = false;
    updateMediaSession();
    emit();
  });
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
      nextTrackInternal(true);
    } else {
      state.musicPlaying = false;
      updateMediaSession();
      emit();
    }
  });

  // Hydrate saved local music tracks from IndexedDB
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

  const api = {
    getState: () => state,
    getNoiseSummaryText,
    hasActiveNoiseChannels,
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
    toggleAmbientPlay() {
      if (state.ambientPlaying) {
        pauseAmbient();
      } else {
        playAmbientNow(true);
      }
    },
    setNoiseChannel(channelId, val) {
      if (!(channelId in prefs.noiseMix)) return;
      const v = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
      const wasEmpty = !hasActiveNoiseChannels();
      prefs.noiseMix[channelId] = v;
      saveFocusPrefs(prefs);
      if (wasEmpty && v > 0) {
        // Immediate start inside gesture so iOS unlocks audio immediately
        playAmbientNow(false);
      } else {
        scheduleAmbientRebuild(v > 0 && state.ambientPlaying);
        emit();
      }
    },
    applyNoisePreset(presetKey) {
      if (presetKey === 'custom') {
        if (!prefs.customNoiseMix) return false;
        prefs.noiseMix = normalizeNoiseMix(prefs.customNoiseMix);
      } else if (NOISE_PRESETS[presetKey]) {
        prefs.noiseMix = normalizeNoiseMix(NOISE_PRESETS[presetKey].mix);
      } else {
        return false;
      }
      saveFocusPrefs(prefs);
      playAmbientNow(false);
      return true;
    },
    saveCustomNoisePreset() {
      if (!hasActiveNoiseChannels()) return false;
      prefs.customNoiseMix = normalizeNoiseMix(prefs.noiseMix);
      saveFocusPrefs(prefs);
      emit();
      return true;
    },
    resetNoiseMixer() {
      prefs.noiseMix = defaultNoiseMix();
      saveFocusPrefs(prefs);
      pauseAmbient();
    },
    setAmbientVolume(v) {
      prefs.ambientVol = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
      saveFocusPrefs(prefs);
      if (prefs.ambientVol <= 0) {
        pauseAmbient();
      } else if (state.ambientPlaying) {
        if (appleMobileAudio) {
          scheduleAmbientRebuild(false);
        } else {
          ambientEl.volume = Math.max(0, Math.min(1, prefs.ambientVol / 100));
        }
        emit();
      } else {
        emit();
      }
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
      ensurePlaybackAudioSession();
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
      nextTrackInternal(true);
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
        updateMediaSession();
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

  return api;
}
