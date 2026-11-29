const GEMINI_KEY_STORAGE = 'studyloop_gemini_api_key_v1';

export function loadGeminiApiKey() {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch (_) {
    return '';
  }
}

export function saveGeminiApiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    else localStorage.removeItem(GEMINI_KEY_STORAGE);
  } catch (_) {}
}

export function buildExternalPrompt(mode = 'csv', style = 'cloze') {
  const styleRule = style === 'vocab'
    ? '英単語や用語を「表面=単語・熟語」「裏面=【意味】」のシンプルな単語帳形式で作ってください。'
    : style === 'qa'
      ? '重要な知識を一問一答形式にし、答えの核心語句を【 】で囲んでください。'
      : '赤シート暗記に最適化し、答えの重要語句を【 】で囲んでください（1問に複数箇所あっても可）。数式は $...$ で記述してください。';

  if (mode === 'text') {
    return [
      '添付した画像・資料の内容から暗記カード（単語帳）を作成してください。',
      styleRule,
      '出力形式は必ず以下の1行1問のパイプ区切りテキストのみ（コードブロック内に記述）にしてください：',
      'カテゴリ | 問題(Q) | 【重要語句】を含む答え(A) | ヒント（不要なら空欄）',
      '※見出し行や余計な説明は書かず、問題データのみ出力してください。'
    ].join('\n');
  }

  return [
    '添付した画像・資料の内容から暗記カード（単語帳）用のUTF-8 CSVファイルを作成してください。',
    styleRule,
    '列構成：カテゴリ,問題(Q),答え(A),ヒント',
    '※ファイル出力できる環境では .csv ファイルとしてダウンロード可能にしてください。',
    '※ファイル出力できない場合は、そのままコピーできるCSVテキストをコードブロックで出力してください。'
  ].join('\n');
}

export async function generateCardsFromAttachments({ apiKey, attachments, style = 'cloze', extraNote = '' }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Gemini APIキーを入力して保存してください。');
  if (!attachments || attachments.length === 0) throw new Error('写真またはPDFを1件以上追加してください。');

  const styleGuide = style === 'vocab'
    ? '語句と意味のペア（答えの重要部分を【 】で囲む）'
    : style === 'qa'
      ? '一問一答（答えの核心語句を【 】で囲む）'
      : '赤シート暗記重視（答えの重要語句を【 】で囲む。数式は $...$ 形式）';

  const prompt = [
    '添付資料から学習用フラッシュカードを作成し、JSON配列のみで返してください。',
    `作成スタイル: ${styleGuide}`,
    extraNote ? `追加指示: ${extraNote}` : '',
    'JSONスキーマ: [{"category":"単元名","front":"問題文","back":"【重要語句】を含む解答","hint":"短いヒント"}]',
    'ルール: マークダウンや前置きは不要。純粋なJSON配列のみ出力すること。'
  ].filter(Boolean).join('\n');

  const parts = [{ text: prompt }];
  for (const att of attachments) {
    parts.push({
      inline_data: {
        mime_type: att.mimeType,
        data: att.base64
      }
    });
  }

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastError = null;
  for (const model of models) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.3
          }
        })
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || `Gemini APIエラー (${res.status})`);
      }
      const rawText = (json?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('')
        .trim();
      const cleaned = rawText.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const parsed = JSON.parse(cleaned);
      if (!Array.isArray(parsed)) throw new Error('生成結果の形式が不正です');
      return parsed
        .filter((c) => c && c.front && c.back)
        .map((c) => ({
          category: String(c.category || '一般').trim() || '一般',
          front: String(c.front || '').trim(),
          back: String(c.back || '').trim(),
          hint: String(c.hint || '').trim()
        }));
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('AI問題生成に失敗しました');
}
