export const DEFAULT_UNORDERED_DELIMITERS = '・、,／/';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderMathIfReady(el, displayDefault = false) {
  if (!el || typeof window === 'undefined' || typeof window.renderMathInElement !== 'function') return;
  try {
    window.renderMathInElement(el, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '$', right: '$', display: displayDefault },
        { left: '\\(', right: '\\)', display: false },
        { left: '\\[', right: '\\]', display: true }
      ],
      throwOnError: false,
      strict: false
    });
  } catch (_) {}
}

export function renderContent(el, rawText) {
  if (!el) return;
  const text = String(rawText ?? '');
  if (!text) {
    el.innerHTML = '';
    return;
  }

  let html = '';
  const regex = /【([^【】]+)】/g;
  let last = 0;
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) {
      html += escapeHtml(text.slice(last, m.index));
    }
    html += `<span class="cloze-blank">${escapeHtml(m[1])}</span>`;
    last = m.index + m[0].length;
  }
  if (last < text.length) {
    html += escapeHtml(text.slice(last));
  }
  el.innerHTML = html.replace(/\r?\n/g, '<br>');
  renderMathIfReady(el, false);
}

export function extractClozeTargets(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) return [];
  const matches = [];
  const regex = /【([^【】]+)】/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const val = m[1].trim();
    if (val) matches.push(val);
  }
  if (matches.length > 0) return matches;
  return [text];
}

export function extractClozeStructure(rawText, unorderedEnabled = true, delimiters = DEFAULT_UNORDERED_DELIMITERS) {
  const text = String(rawText ?? '').trim();
  if (!text) return { targets: [], groups: [], groupIndexBySlot: [] };

  const spans = [];
  const regex = /【([^【】]+)】/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const val = m[1].trim();
    if (val) {
      spans.push({ text: val, start: m.index, end: m.index + m[0].length });
    }
  }

  if (spans.length === 0) {
    return {
      targets: [text],
      groups: [{ indices: [0] }],
      groupIndexBySlot: [0]
    };
  }

  const targets = spans.map((s) => s.text);
  const groups = [];
  const groupIndexBySlot = new Array(targets.length).fill(0);

  const delimChars = String(delimiters || DEFAULT_UNORDERED_DELIMITERS);
  const isOnlyDelims = (between) => {
    const trimmed = between.trim();
    if (!trimmed) return false;
    for (const ch of trimmed) {
      if (/\s/.test(ch)) continue;
      if (!delimChars.includes(ch)) return false;
    }
    return true;
  };

  for (let i = 0; i < spans.length; i++) {
    const prev = i > 0 ? spans[i - 1] : null;
    const canJoin = unorderedEnabled && prev && isOnlyDelims(text.slice(prev.end, spans[i].start));
    if (canJoin && groups.length > 0) {
      const gIdx = groups.length - 1;
      groups[gIdx].indices.push(i);
      groupIndexBySlot[i] = gIdx;
    } else {
      const gIdx = groups.length;
      groups.push({ indices: [i] });
      groupIndexBySlot[i] = gIdx;
    }
  }

  return { targets, groups, groupIndexBySlot };
}
