// High-quality automatic voice selection + JP/EN mixed-language reader + custom rate

let stateChangeCallback = null;
let currentSide = null;
let speechRunId = 0;
let cachedVoices = [];
let activeUtteranceRef = null; // Prevent GC on Safari/iOS while speaking
let pendingSegmentTimer = null;

export function normalizeSpeechRate(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(Math.max(0.5, Math.min(2.5, n)) * 100) / 100;
}

function refreshVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    const list = window.speechSynthesis.getVoices() || [];
    if (list.length > 0) cachedVoices = list;
  } catch (_) {}
  return cachedVoices;
}

function scoreJapaneseVoice(v) {
  const lang = String(v.lang || '').toLowerCase();
  const name = String(v.name || '');
  const lower = name.toLowerCase();
  if (!lang.startsWith('ja') && !lower.includes('japan') && !lower.includes('kyoko') && !lower.includes('otoya') && !lower.includes('nanami') && !lower.includes('keita')) {
    return -1000;
  }

  let score = 20;
  if (lang === 'ja-jp' || lang === 'ja_jp') score += 10;

  // Microsoft Edge Neural / Online Natural voices (highest clarity)
  if (lower.includes('natural')) score += 120;
  if (lower.includes('nanami')) score += 45;
  if (lower.includes('keita')) score += 38;
  if (lower.includes('online')) score += 25;

  // Apple iOS / macOS high-quality voices
  if (lower.includes('premium')) score += 110;
  if (lower.includes('enhanced')) score += 95;
  if (lower.includes('siri')) score += 85;
  if (lower.includes('kyoko')) score += 62;
  if (lower.includes('otoya')) score += 55;
  if (lower.includes('o-ren') || lower.includes('hattori')) score += 52;

  // Google Chrome / Android voices
  if (lower.includes('google') && (lower.includes('日本') || lang.startsWith('ja'))) score += 82;
  if (lower.includes('network')) score += 30;

  // Windows SAPI fallback voices
  if (lower.includes('haruka') || lower.includes('ayumi')) score += 42;
  if (lower.includes('ichiro') || lower.includes('sayaka')) score += 36;

  // Deprioritize robotic / compact engines
  if (lower.includes('espeak') || lower.includes('eloquence')) score -= 80;
  if (lower.includes('compact')) score -= 18;
  if (v.default) score += 4;
  return score;
}

function scoreEnglishVoice(v) {
  const lang = String(v.lang || '').toLowerCase();
  const name = String(v.name || '');
  const lower = name.toLowerCase();
  if (!lang.startsWith('en')) return -1000;

  let score = 20;
  if (lang === 'en-us' || lang === 'en_us') score += 16;
  else if (lang === 'en-gb' || lang === 'en_gb') score += 12;
  else if (lang === 'en-au' || lang === 'en_au') score += 8;

  // Microsoft Edge Natural voices
  if (lower.includes('natural')) score += 120;
  if (lower.includes('aria') || lower.includes('jenny') || lower.includes('ava') || lower.includes('andrew')) score += 38;
  if (lower.includes('guy') || lower.includes('sonia') || lower.includes('libby')) score += 32;
  if (lower.includes('online')) score += 25;

  // Apple Premium / Enhanced / Siri voices
  if (lower.includes('premium')) score += 110;
  if (lower.includes('enhanced')) score += 95;
  if (lower.includes('siri')) score += 85;
  if (lower.includes('samantha') || lower.includes('alex') || lower.includes('allison') || lower.includes('daniel') || lower.includes('karen')) score += 60;

  // Google Chrome / Android voices
  if (lower.includes('google us english')) score += 86;
  else if (lower.includes('google uk english')) score += 82;
  else if (lower.includes('google')) score += 72;
  if (lower.includes('network')) score += 28;

  // Deprioritize novelty / robotic voices
  if (/(espeak|eloquence|albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox)/i.test(lower)) {
    score -= 120;
  }
  if (lower.includes('compact')) score -= 18;
  if (v.default) score += 4;
  return score;
}

function pickBestVoice(langType) {
  const voices = refreshVoices();
  if (voices.length === 0) return null;
  const scorer = langType === 'en' ? scoreEnglishVoice : scoreJapaneseVoice;
  let best = null;
  let bestScore = -999;
  for (const v of voices) {
    const s = scorer(v);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  return bestScore > -500 ? best : null;
}

function convertMathForSpeech(expr) {
  let s = String(expr || '');
  // Simple fractions: \frac{a}{b} -> b分のa
  s = s.replace(/\\d?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '$2分の$1');
  s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, 'ルート$1');
  s = s.replace(/\\times|\\cdot/g, ' かける ');
  s = s.replace(/\\div/g, ' わる ');
  s = s.replace(/\\pm/g, ' プラスマイナス ');
  s = s.replace(/\\mp/g, ' マイナスプラス ');
  s = s.replace(/\\neq|\\ne(?![a-zA-Z])/g, ' ノットイコール ');
  s = s.replace(/\\leq|\\le(?![a-zA-Z])/g, ' 以下 ');
  s = s.replace(/\\geq|\\ge(?![a-zA-Z])/g, ' 以上 ');
  s = s.replace(/\\approx/g, ' およそ ');
  s = s.replace(/\\infty/g, ' 無限大 ');
  s = s.replace(/\\pi(?![a-zA-Z])/g, ' パイ ');
  s = s.replace(/\\theta(?![a-zA-Z])/g, ' シータ ');
  s = s.replace(/\\alpha(?![a-zA-Z])/g, ' アルファ ');
  s = s.replace(/\\beta(?![a-zA-Z])/g, ' ベータ ');
  s = s.replace(/\\gamma(?![a-zA-Z])/g, ' ガンマ ');
  s = s.replace(/\\Delta(?![a-zA-Z])/g, ' デルタ ');
  s = s.replace(/\\omega(?![a-zA-Z])/g, ' オメガ ');
  s = s.replace(/\\Omega(?![a-zA-Z])/g, ' オーム ');
  s = s.replace(/\\mu(?![a-zA-Z])/g, ' マイクロ ');
  s = s.replace(/\\sin(?![a-zA-Z])/g, ' サイン ');
  s = s.replace(/\\cos(?![a-zA-Z])/g, ' コサイン ');
  s = s.replace(/\\tan(?![a-zA-Z])/g, ' タンジェント ');
  s = s.replace(/\\log(?![a-zA-Z])/g, ' ログ ');
  s = s.replace(/\^\s*\{?2\}?/g, 'の2乗');
  s = s.replace(/\^\s*\{?3\}?/g, 'の3乗');
  s = s.replace(/\\[a-zA-Z]+/g, ' ');
  s = s.replace(/[{}^_]/g, ' ');
  return s;
}

function cleanTextForSpeech(rawText) {
  let s = String(rawText || '');
  if (!s.trim()) return '';

  // Remove URLs and markdown wrappers
  s = s.replace(/https?:\/\/\S+/g, ' ');
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/[`*_~]/g, '');

  // Convert display & inline LaTeX math into speakable phrases
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, inner) => ` ${convertMathForSpeech(inner)} `);
  s = s.replace(/\$([^$\n]+?)\$/g, (_, inner) => ` ${convertMathForSpeech(inner)} `);

  // Strip redsheet cloze brackets while keeping inner words
  s = s.replace(/[【】]/g, '');

  // Turn arrows, middle dots, bullets, and line breaks into natural pauses
  s = s.replace(/[→⇒➔➜➡]/g, '、');
  s = s.replace(/[←⇐]/g, '、');
  s = s.replace(/[・•●○■□◆◇★☆※]/g, '、');
  s = s.replace(/\r?\n+/g, '。');

  // Replace slash used as separator (e.g. "A / B") with pause, keeping dates/fractions intact
  s = s.replace(/\s+\/\s+/g, '、');

  // Remove noisy symbol runs and collapse spaces/commas
  s = s.replace(/[「」『』\[\]（）()]/g, ' ');
  s = s.replace(/[、,]{2,}/g, '、');
  s = s.replace(/[。]{2,}/g, '。');
  s = s.replace(/\s+/g, ' ').trim();

  // If only punctuation remains, treat as empty
  if (!/[A-Za-z0-9\u3040-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF]/.test(s)) {
    return '';
  }
  return s;
}

function buildLanguageSegments(cleanedText) {
  const hasJapanese = /[\u3040-\u30FF\u4E00-\u9FFF]/.test(cleanedText);
  const hasLatin = /[A-Za-z]/.test(cleanedText);

  if (!hasJapanese && hasLatin) {
    return [{ lang: 'en', text: cleanedText }];
  }
  if (!hasLatin) {
    return [{ lang: 'ja', text: cleanedText }];
  }

  // Split mixed Japanese + English sentences so genuine English words/phrases use an English voice,
  // while short 1-2 letter math/science symbols (x, r, pH, CO2) stay smoothly in Japanese.
  const segments = [];
  const enPhraseRegex = /[A-Za-z]{2,}(?:[\s'’-][A-Za-z0-9.,?!'’-]+)*/g;
  let lastIndex = 0;
  let m;

  while ((m = enPhraseRegex.exec(cleanedText)) !== null) {
    const chunk = m[0].trim();
    const letterCount = (chunk.match(/[A-Za-z]/g) || []).length;
    const isAllCapsAcronym = /^[A-Z0-9\s-]+$/.test(chunk) && letterCount <= 4;
    const shouldUseEn = (letterCount >= 3 && !isAllCapsAcronym) || chunk.includes(' ');

    if (!shouldUseEn) continue;

    if (m.index > lastIndex) {
      const jpPart = cleanedText.slice(lastIndex, m.index).trim();
      if (jpPart && /[A-Za-z0-9\u3040-\u30FF\u4E00-\u9FFF]/.test(jpPart)) {
        segments.push({ lang: 'ja', text: jpPart });
      }
    }
    segments.push({ lang: 'en', text: chunk });
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < cleanedText.length) {
    const tail = cleanedText.slice(lastIndex).trim();
    if (tail && /[A-Za-z0-9\u3040-\u30FF\u4E00-\u9FFF]/.test(tail)) {
      segments.push({ lang: 'ja', text: tail });
    }
  }

  if (segments.length === 0) {
    return [{ lang: 'ja', text: cleanedText }];
  }

  // Merge adjacent segments with the same language
  const merged = [];
  for (const seg of segments) {
    if (merged.length > 0 && merged[merged.length - 1].lang === seg.lang) {
      merged[merged.length - 1].text += ` ${seg.text}`;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function notifyState(side) {
  currentSide = side;
  if (typeof stateChangeCallback === 'function') {
    try {
      stateChangeCallback(side);
    } catch (_) {}
  }
}

export function initSpeech(onStateChange) {
  stateChangeCallback = typeof onStateChange === 'function' ? onStateChange : null;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    refreshVoices();
    try {
      window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
    } catch (_) {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
    }
  }
}

export function stopSpeech() {
  speechRunId += 1;
  if (pendingSegmentTimer) {
    clearTimeout(pendingSegmentTimer);
    pendingSegmentTimer = null;
  }
  activeUtteranceRef = null;
  let didCancel = false;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending || currentSide !== null) {
        synth.cancel();
        didCancel = true;
      }
    } catch (_) {}
  }
  if (currentSide !== null) {
    notifyState(null);
  }
  return didCancel;
}

export function speakText(side, rawText, onUnsupported = null, options = {}) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
    if (typeof onUnsupported === 'function') onUnsupported();
    return false;
  }

  // Optional toggle-off when user taps the currently speaking side button again
  if (options && options.toggle && currentSide === side) {
    stopSpeech();
    return false;
  }

  const wasSpeaking = stopSpeech();

  const cleaned = cleanTextForSpeech(rawText);
  if (!cleaned) {
    if (typeof onUnsupported === 'function' && options?.notifyEmpty) onUnsupported();
    return false;
  }

  const rate = normalizeSpeechRate(options?.rate ?? 1);
  const segments = buildLanguageSegments(cleaned);
  const runId = ++speechRunId;

  const speakSegmentAt = (index) => {
    if (runId !== speechRunId) return;
    if (index >= segments.length) {
      activeUtteranceRef = null;
      notifyState(null);
      return;
    }

    const seg = segments[index];
    const utter = new SpeechSynthesisUtterance(seg.text);
    const voice = pickBestVoice(seg.lang);
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang || (seg.lang === 'en' ? 'en-US' : 'ja-JP');
    } else {
      utter.lang = seg.lang === 'en' ? 'en-US' : 'ja-JP';
    }
    utter.rate = rate;
    utter.pitch = 1.0;
    utter.volume = 1.0;

    let finished = false;
    const handleDone = () => {
      if (finished || runId !== speechRunId) return;
      finished = true;
      if (index + 1 < segments.length) {
        pendingSegmentTimer = setTimeout(() => {
          pendingSegmentTimer = null;
          speakSegmentAt(index + 1);
        }, 45);
      } else {
        activeUtteranceRef = null;
        notifyState(null);
      }
    };

    utter.onstart = () => {
      if (runId !== speechRunId) return;
      if (currentSide !== side) notifyState(side);
    };
    utter.onend = handleDone;
    utter.onerror = handleDone;

    activeUtteranceRef = utter;
    try {
      // On first segment, signal active immediately after queue accepted so UI & auto-listen stay responsive
      window.speechSynthesis.speak(utter);
      if (index === 0 && currentSide !== side) {
        notifyState(side);
      }
    } catch (_) {
      activeUtteranceRef = null;
      notifyState(null);
      if (typeof onUnsupported === 'function') onUnsupported();
    }
  };

  if (wasSpeaking) {
    // Brief yield after cancel() prevents Chrome/Safari from cancelling the newly queued utterance
    pendingSegmentTimer = setTimeout(() => {
      pendingSegmentTimer = null;
      speakSegmentAt(0);
    }, 35);
  } else {
    speakSegmentAt(0);
  }
  return true;
}
