import { DEFAULT_UNORDERED_DELIMITERS } from './math-renderer.js';

const GEMINI_KEY_STORAGE = 'studyloop_gemini_api_key_v1';
const FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const EXCLUDED_MODEL_RE = /embedding|imagen|veo|tts|audio|live|robotics|aqa|computer-use|deep-research|learnlm|gemma|gemini-1\.|gemini-2\.0/i;

export const MAX_AI_REQUEST_BYTES = 19.5 * 1024 * 1024; // Safety margin under Gemini 20MB inline limit

const cachedModelsByKey = new Map();

export function loadGeminiApiKey() {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch (_) {
    return '';
  }
}

export function saveGeminiApiKey(key) {
  try {
    const trimmed = String(key || '').trim();
    if (!trimmed) localStorage.removeItem(GEMINI_KEY_STORAGE);
    else localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
  } catch (_) {}
}

export function getStyleInstruction(style) {
  if (style === 'qa') {
    return '一問一答形式で、簡潔な質問（表面）と明確な答え（裏面）にしてください。答えの核心語句は【 】で囲んでください。';
  }
  if (style === 'vocab') {
    return '単語帳形式で、表面に単語・用語（必要に応じて品詞や例文）、裏面に【意味・訳】を入れてください。';
  }
  return '赤シートでの暗記に最適なように、重要語句・公式・年号・キーワードを【 】で囲んで穴埋めできるようにしてください。';
}

export function buildExternalAiPrompt({
  mode = 'csv',
  style = 'cloze',
  unorderedEnabled = true,
  unorderedDelimiters = DEFAULT_UNORDERED_DELIMITERS
} = {}) {
  const rawDelims = typeof unorderedDelimiters === 'string' && unorderedDelimiters.trim()
    ? unorderedDelimiters.trim()
    : DEFAULT_UNORDERED_DELIMITERS;
  const delimTokens = rawDelims.split(/[\s　]+/).filter(Boolean);
  const sampleDelim = delimTokens[0] || '・';

  const unorderedRule = unorderedEnabled && delimTokens.length > 0
    ? `\n・順不同（入れ替え可）にしたい並列語句は、【語句A】${sampleDelim}【語句B】のように区切り文字（${delimTokens.join(' ')}）だけでつないでください。`
    : '';

  const styleRule = getStyleInstruction(style);

  if (mode === 'csv') {
    return [
      '添付した画像・PDF・資料の内容から、暗記アプリ「StudyLoop」でそのまま読み込めるテスト対策用のCSVファイルを作成してください。',
      '',
      '【作成ルール】',
      `・${styleRule}`,
      '・赤シートで隠す重要語句や公式は必ず【 】で囲んでください。' + unorderedRule,
      '・数式や化学式はLaTeX形式（インラインは $...$ 、ブロックは $$...$$ ）で記述してください。',
      '・1行目は必ずヘッダー行：カテゴリ,問題(Q),答え(A),ヒント',
      '・カンマや改行を含むセルは必ずダブルクォーテーション " " で囲んでください。',
      '・文字化け防止のため UTF-8（BOM付き）の .csv ファイルとしてダウンロード出力してください。',
      '',
      '※もしファイル出力ができない環境の場合は、同じ内容をCSV形式のコードブロックのみで出力してください（前後の説明不要）。'
    ].join('\n');
  }

  return [
    'この内容からテスト対策用の単語カードを作成してください。',
    `・${styleRule}`,
    '・赤シートで隠す重要語句や公式は【 】で囲んでください。' + unorderedRule,
    '・数式や化学式はLaTeX形式（インラインは $...$ 、ディスプレイは $$...$$ ）で記述してください。',
    '・出力は以下の形式で、1行1問のコードブロックのみ出力してください（前後の説明不要）。',
    '',
    'カテゴリ名 | 問題文（表面） | 【重要語句や数式】を含む答え（裏面） | ヒント'
  ].join('\n');
}

export function compressPhotoForAi(file, maxSide = 1600, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('画像ファイルとして読み込めませんでした'));
      img.onload = () => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxSide || h > maxSide) {
          if (w >= h) {
            h = Math.round((h * maxSide) / w);
            w = maxSide;
          } else {
            w = Math.round((w * maxSide) / h);
            h = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx2d = canvas.getContext('2d');
        ctx2d.fillStyle = '#ffffff';
        ctx2d.fillRect(0, 0, w, h);
        ctx2d.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.split(',')[1] || '';
        resolve({
          kind: 'image',
          name: file.name || 'photo.jpg',
          mimeType: 'image/jpeg',
          base64,
          byteSize: Math.ceil((base64.length * 3) / 4),
          previewUrl: dataUrl
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function readPdfForAi(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 14 * 1024 * 1024) {
      reject(new Error(`「${file.name}」が大きすぎます（PDFは1ファイル約14MBまで対応）`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('PDFファイルの読み込みに失敗しました'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.split(',')[1] || '';
      if (!base64) {
        reject(new Error('PDFデータが空です'));
        return;
      }
      resolve({
        kind: 'pdf',
        name: file.name || 'document.pdf',
        mimeType: 'application/pdf',
        base64,
        byteSize: file.size || Math.ceil((base64.length * 3) / 4),
        previewUrl: ''
      });
    };
    reader.readAsDataURL(file);
  });
}

export async function prepareAttachmentForAi(file, { currentCount = 0 } = {}) {
  const name = String(file?.name || '');
  const type = String(file?.type || '').toLowerCase();
  const isPdf = type === 'application/pdf' || /\.pdf$/i.test(name);
  const isImage = type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(name);

  if (isPdf) {
    return readPdfForAi(file);
  }
  if (isImage) {
    let maxSide = 1600;
    let quality = 0.85;
    if (currentCount >= 12) {
      maxSide = 1100;
      quality = 0.72;
    } else if (currentCount >= 6) {
      maxSide = 1300;
      quality = 0.78;
    }
    return compressPhotoForAi(file, maxSide, quality);
  }
  throw new Error(`「${name || '選択ファイル'}」は未対応の形式です（画像またはPDFを選択してください）`);
}

export function estimateAttachmentsPayloadBytes(items) {
  return (items || []).reduce((sum, item) => sum + (item?.base64?.length || 0), 0);
}

function parseAiCardsJson(rawText) {
  let text = String(rawText || '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();

  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(text.slice(start, end + 1));
    }
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.cards) ? parsed.cards : []);

  return list
    .filter((item) => item && (item.front || item.q) && (item.back || item.a))
    .map((item) => ({
      category: String(item.category || '一般').trim() || '一般',
      front: String(item.front || item.q || '').trim(),
      back: String(item.back || item.a || '').trim(),
      hint: String(item.hint || '').trim(),
      selected: true
    }));
}

function scoreGeminiModel(id) {
  const lower = id.toLowerCase();
  const verMatch = lower.match(/gemini-(\d+)(?:\.(\d+))?/);
  const major = verMatch ? Number(verMatch[1]) : 0;
  const minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
  const isFlash = lower.includes('flash');
  const isLite = lower.includes('lite');
  const isPreview = /preview|exp|-\d{2}-\d{2}|-\d{3}$/.test(lower);

  let score = major * 1000 + minor * 100;
  if (isFlash && !isLite) score += 50;
  else if (isFlash && isLite) score += 30;
  else if (lower.includes('pro')) score += 10;
  if (!isPreview) score += 15;
  return score;
}

async function resolveCandidateModels(apiKey) {
  if (cachedModelsByKey.has(apiKey)) {
    return cachedModelsByKey.get(apiKey);
  }

  let discovered = [];
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`
    );
    if (res.ok) {
      const json = await res.json().catch(() => ({}));
      const rawModels = Array.isArray(json.models) ? json.models : [];
      discovered = rawModels
        .filter((m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          typeof m.name === 'string' &&
          /^models\/gemini-/i.test(m.name) &&
          !EXCLUDED_MODEL_RE.test(m.name)
        )
        .map((m) => m.name.replace(/^models\//, ''))
        .sort((a, b) => scoreGeminiModel(b) - scoreGeminiModel(a));
    }
  } catch (_) {}

  const merged = Array.from(new Set([...discovered, ...FALLBACK_MODELS])).slice(0, 6);
  if (discovered.length > 0) {
    cachedModelsByKey.set(apiKey, merged);
  }
  return merged;
}

export async function generateCardsFromPhotos({
  apiKey,
  photos,
  style = 'cloze',
  extraNote = '',
  unorderedEnabled = true,
  unorderedDelimiters = DEFAULT_UNORDERED_DELIMITERS
}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Gemini APIキーを入力してください。');
  if (!Array.isArray(photos) || photos.length === 0) {
    throw new Error('写真またはPDFを1つ以上選択してください。');
  }

  const rawDelims = typeof unorderedDelimiters === 'string' && unorderedDelimiters.trim()
    ? unorderedDelimiters.trim()
    : DEFAULT_UNORDERED_DELIMITERS;
  const delimTokens = rawDelims.split(/[\s　]+/).filter(Boolean);
  const sampleDelim = delimTokens[0] || '・';
  const unorderedRule = unorderedEnabled && delimTokens.length > 0
    ? `順不同にしたい並列語句は【語句A】${sampleDelim}【語句B】のように区切り文字だけでつないでください。`
    : '';

  const systemInstruction = [
    'あなたは優秀な学習教材作成アシスタントです。添付された写真やPDF資料（プリント・教科書・ノート等）から暗記カードを作成してください。',
    getStyleInstruction(style),
    '重要語句や公式は必ず【 】で囲んでください。' + unorderedRule,
    '数式や化学式はKaTeX対応のLaTeX形式（インラインは $...$ 、ブロックは $$...$$ ）で記述してください。',
    extraNote ? `追加の要望: ${extraNote}` : '',
    '出力は必ず次のJSON配列のみを返してください：[{"category":"単元名","front":"問題文","back":"【重要語句】を含む答え","hint":"ヒント（不要なら空文字）"}]'
  ].filter(Boolean).join('\n');

  const parts = [{ text: systemInstruction }];
  photos.forEach((p) => {
    parts.push({
      inline_data: {
        mime_type: p.mimeType || 'image/jpeg',
        data: p.base64
      }
    });
  });

  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.3,
      responseMimeType: 'application/json'
    }
  };

  const payloadStr = JSON.stringify(body);
  if (new Blob([payloadStr]).size > MAX_AI_REQUEST_BYTES) {
    throw new Error('添付データの合計サイズが上限（約20MB）を超えています。枚数を減らすか、何回かに分けて送信してください。');
  }

  const candidateModels = await resolveCandidateModels(key);
  let lastErr = null;
  let sawQuotaErr = false;

  for (const model of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadStr
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const apiMsg = json?.error?.message || `HTTP ${res.status}`;
        const lowerMsg = apiMsg.toLowerCase();
        if ((res.status === 400 || res.status === 403) && lowerMsg.includes('api key')) {
          throw new Error('APIキーが無効です。Google AI Studio のキーを確認してください。');
        }
        if (res.status === 413 || lowerMsg.includes('request payload size exceeds')) {
          throw new Error('送信サイズが上限（約20MB）を超えました。ファイルを減らすか分割してお試しください。');
        }
        const isModelUnavailable =
          res.status === 404 ||
          lowerMsg.includes('no longer available') ||
          lowerMsg.includes('not found') ||
          lowerMsg.includes('deprecated') ||
          lowerMsg.includes('not supported');

        if (res.status === 429) {
          sawQuotaErr = true;
          lastErr = new Error('無料枠の利用上限に達しました。少し時間をおいて再試行してください。');
          continue;
        }
        if (isModelUnavailable || res.status === 503) {
          lastErr = new Error(apiMsg);
          continue;
        }
        throw new Error(`AI生成エラー: ${apiMsg}`);
      }

      const text = json?.candidates?.[0]?.content?.parts?.map((pt) => pt.text || '').join('') || '';
      const cards = parseAiCardsJson(text);
      if (cards.length === 0) {
        throw new Error('資料から問題を作成できませんでした。文字が鮮明な写真やPDFでお試しください。');
      }
      return { cards, model };
    } catch (err) {
      lastErr = err;
      if (
        err.message &&
        (err.message.includes('APIキーが無効') ||
          err.message.includes('資料から問題') ||
          err.message.includes('上限（約20MB）'))
      ) {
        throw err;
      }
    }
  }

  if (sawQuotaErr) {
    throw new Error('無料枠の利用上限に達しました。少し時間をおいて再試行してください。');
  }
  throw lastErr || new Error('AI生成に失敗しました。通信環境とAPIキーを確認してください。');
}
