const $ = (id) => document.getElementById(id);

const UNCATEGORIZED_KEY = '__UNCATEGORIZED__';
const UNCATEGORIZED_LABEL = '未分類';

const sheetState = {
  storeModPromise: null,
  lastDeckSignature: '',
  selectedCat: 'ALL',
  categories: [],      // [{ key, label, count }]
  currentCards: [],
  applyingFilter: false,
  expandingMore: false
};

function getStoreModule() {
  if (!sheetState.storeModPromise) {
    sheetState.storeModPromise = import('./store.js').catch(() => null);
  }
  return sheetState.storeModPromise;
}

function normalizeCatKey(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === UNCATEGORIZED_LABEL) return UNCATEGORIZED_KEY;
  return s;
}

function getCardCategoryRaw(card) {
  if (!card || typeof card !== 'object') return '';
  return String(
    card.category
    ?? card.cat
    ?? card.unit
    ?? card.chapter
    ?? card.section
    ?? ''
  ).trim();
}

function isDeckLike(obj) {
  return Boolean(
    obj
    && typeof obj === 'object'
    && Array.isArray(obj.cards)
    && (typeof obj.title === 'string' || typeof obj.name === 'string' || typeof obj.id === 'string')
  );
}

function extractDecksAndActiveId(root) {
  if (!root || typeof root !== 'object') return { decks: [], activeId: '' };
  if (Array.isArray(root)) {
    const decks = root.filter(isDeckLike);
    return { decks, activeId: '' };
  }
  if (isDeckLike(root)) {
    return { decks: [root], activeId: String(root.id || '') };
  }
  const activeId = String(
    root.currentDeckId
    || root.activeDeckId
    || root.selectedDeckId
    || root.deckId
    || ''
  );
  if (Array.isArray(root.decks)) {
    const decks = root.decks.filter(isDeckLike);
    if (decks.length > 0) return { decks, activeId };
  }
  for (const k of ['state', 'data', 'store', 'appState']) {
    if (root[k] && typeof root[k] === 'object') {
      const sub = extractDecksAndActiveId(root[k]);
      if (sub.decks.length > 0) {
        return { decks: sub.decks, activeId: sub.activeId || activeId };
      }
    }
  }
  return { decks: [], activeId };
}

function getCategoryFilterOptionValues() {
  const sel = $('category-filter');
  if (!sel) return [];
  return Array.from(sel.options || [])
    .map((o) => String(o.value || '').trim())
    .filter((v) => v && v !== 'ALL');
}

function pickMatchingDeck(decks, activeId) {
  if (!Array.isArray(decks) || decks.length === 0) return null;
  const domTitle = ($('current-deck-title')?.textContent || '').trim();
  const filterOpts = getCategoryFilterOptionValues();

  // 1. Direct activeId match (verify title when available)
  if (activeId) {
    const byId = decks.find((d) => String(d.id || '') === activeId);
    if (byId) {
      const t = String(byId.title || byId.name || '').trim();
      if (!domTitle || !t || t === domTitle) return byId;
    }
  }

  // 2. Match by current deck title
  const byTitle = domTitle
    ? decks.filter((d) => String(d.title || d.name || '').trim() === domTitle)
    : [];

  if (byTitle.length === 1) return byTitle[0];

  const pool = byTitle.length > 1 ? byTitle : decks;

  // 3. Score candidates against #category-filter options
  if (filterOpts.length > 0) {
    const optSet = new Set(filterOpts);
    let best = null;
    let bestScore = -1;
    pool.forEach((d) => {
      const cats = new Set((d.cards || []).map((c) => getCardCategoryRaw(c)).filter(Boolean));
      let overlap = 0;
      optSet.forEach((v) => { if (cats.has(v)) overlap += 1; });
      const score = overlap * 100 - Math.abs(cats.size - optSet.size);
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    });
    if (best && bestScore > 0) return best;
  }

  return byTitle[0] || null;
}

async function resolveCurrentDeck() {
  const mod = await getStoreModule();
  if (mod) {
    // Try direct getter functions first
    for (const fnName of ['getCurrentDeck', 'getActiveDeck', 'getSelectedDeck']) {
      if (typeof mod[fnName] === 'function') {
        try {
          const d = mod[fnName]();
          if (isDeckLike(d)) return d;
        } catch (_) {}
      }
    }

    let foundDecks = [];
    let foundActiveId = '';

    for (const fnName of ['getState', 'loadState', 'getStore', 'getDecks', 'loadDecks']) {
      if (typeof mod[fnName] === 'function') {
        try {
          const res = mod[fnName]();
          const ex = extractDecksAndActiveId(res);
          if (ex.decks.length > 0) {
            foundDecks = ex.decks;
            foundActiveId = ex.activeId || foundActiveId;
            break;
          }
        } catch (_) {}
      }
    }

    if (foundDecks.length === 0) {
      for (const key of Object.keys(mod)) {
        const val = mod[key];
        if (!val) continue;
        if (typeof val === 'object') {
          const ex = extractDecksAndActiveId(val);
          if (ex.decks.length > 0) {
            foundDecks = ex.decks;
            foundActiveId = ex.activeId || foundActiveId;
            break;
          }
        } else if (typeof val === 'function' && val.length === 0 && /deck|state|store/i.test(key)) {
          try {
            const ex = extractDecksAndActiveId(val());
            if (ex.decks.length > 0) {
              foundDecks = ex.decks;
              foundActiveId = ex.activeId || foundActiveId;
              break;
            }
          } catch (_) {}
        }
      }
    }

    if (foundDecks.length > 0) {
      const matched = pickMatchingDeck(foundDecks, foundActiveId);
      if (matched) return matched;
    }
  }

  // Fallback: scan localStorage for saved StudyLoop decks JSON
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.push(k);
    }
    keys.sort((a, b) => {
      const pa = /studyloop|deck|flash|card/i.test(a) ? 0 : 1;
      const pb = /studyloop|deck|flash|card/i.test(b) ? 0 : 1;
      return pa - pb;
    });
    for (const k of keys) {
      const raw = localStorage.getItem(k);
      if (!raw || raw.length < 20 || (raw[0] !== '{' && raw[0] !== '[')) continue;
      if (!raw.includes('"cards"')) continue;
      try {
        const parsed = JSON.parse(raw);
        const ex = extractDecksAndActiveId(parsed);
        if (ex.decks.length > 0) {
          const matched = pickMatchingDeck(ex.decks, ex.activeId);
          if (matched) return matched;
        }
      } catch (_) {}
    }
  } catch (_) {}

  return null;
}

function buildCategoriesFromCards(cards) {
  const counts = new Map();
  const order = [];

  (cards || []).forEach((c) => {
    const key = normalizeCatKey(getCardCategoryRaw(c));
    if (!counts.has(key)) {
      counts.set(key, 0);
      order.push(key);
    }
    counts.set(key, counts.get(key) + 1);
  });

  // Put named categories first (preserving deck order) and uncategorized at the end
  const named = order.filter((k) => k !== UNCATEGORIZED_KEY);
  const hasUncat = counts.has(UNCATEGORIZED_KEY);
  const finalOrder = hasUncat ? [...named, UNCATEGORIZED_KEY] : named;

  // Also include any category option from #category-filter if cards weren't readable
  if (finalOrder.length === 0) {
    const opts = getCategoryFilterOptionValues();
    return opts.map((v) => ({
      key: normalizeCatKey(v),
      label: v === UNCATEGORIZED_KEY ? UNCATEGORIZED_LABEL : v,
      count: null
    }));
  }

  return finalOrder.map((key) => ({
    key,
    label: key === UNCATEGORIZED_KEY ? UNCATEGORIZED_LABEL : key,
    count: counts.get(key) || 0
  }));
}

function getSheetCardElements() {
  const list = $('sheet-list');
  if (!list) return [];
  let children = Array.from(list.children).filter((el) => !el.classList.contains('v6-sheet-filter-empty'));
  // Handle case where cards are wrapped in a single inner list container
  if (
    children.length === 1
    && sheetState.currentCards.length > 1
    && children[0].children.length > 1
  ) {
    children = Array.from(children[0].children).filter((el) => !el.classList.contains('v6-sheet-filter-empty'));
  }
  return children;
}

function expandAllSheetCards() {
  if (sheetState.expandingMore) return;
  const loadMoreBtn = $('sheet-load-more');
  if (!loadMoreBtn || loadMoreBtn.classList.contains('hidden')) return;

  sheetState.expandingMore = true;
  try {
    let guard = 0;
    let prevCount = getSheetCardElements().length;
    while (guard < 40 && !loadMoreBtn.classList.contains('hidden')) {
      loadMoreBtn.click();
      const nextCount = getSheetCardElements().length;
      if (nextCount <= prevCount) break;
      prevCount = nextCount;
      guard += 1;
    }
  } finally {
    sheetState.expandingMore = false;
  }
}

function cleanTextForMatch(s) {
  return String(s || '')
    .replace(/【|】/g, '')
    .replace(/\$+/g, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 36);
}

function resolveElementCategoryKey(el, idx, cardById, cards) {
  // 1. Direct DOM attribute if present
  const attrCat = el.dataset?.category || el.dataset?.cat || el.getAttribute('data-category') || el.getAttribute('data-cat');
  if (attrCat !== null && attrCat !== undefined && attrCat !== '') {
    return normalizeCatKey(attrCat);
  }

  // 2. Card ID attribute match
  const cardId = el.dataset?.cardId || el.dataset?.id || el.getAttribute('data-card-id') || el.getAttribute('data-id');
  if (cardId && cardById.has(String(cardId))) {
    return normalizeCatKey(getCardCategoryRaw(cardById.get(String(cardId))));
  }

  // 3. Direct positional match against deck.cards (exact for StudyLoop sheet order)
  if (idx >= 0 && idx < cards.length) {
    return normalizeCatKey(getCardCategoryRaw(cards[idx]));
  }

  // 4. Text fallback if index out of bounds
  const elTxt = cleanTextForMatch(el.textContent);
  if (elTxt) {
    const matched = cards.find((c) => {
      const f = cleanTextForMatch(c.front ?? c.q ?? c.question ?? '');
      return f && elTxt.includes(f);
    });
    if (matched) return normalizeCatKey(getCardCategoryRaw(matched));
  }

  return UNCATEGORIZED_KEY;
}

function updatePrintUnitHeader(visibleCount) {
  const el = $('v6-sheet-print-unit');
  if (!el) return;
  if (sheetState.selectedCat === 'ALL') {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  const catObj = sheetState.categories.find((c) => c.key === sheetState.selectedCat);
  const label = catObj ? catObj.label : sheetState.selectedCat;
  el.textContent = `単元：${label}（${visibleCount}問）`;
  el.classList.remove('hidden');
}

function applySheetCategoryFilter() {
  const list = $('sheet-list');
  if (!list || sheetState.applyingFilter) return;

  const selected = sheetState.selectedCat || 'ALL';
  if (selected !== 'ALL') {
    expandAllSheetCards();
  }

  sheetState.applyingFilter = true;
  try {
    const loadMoreBtn = $('sheet-load-more');
    const cardEls = getSheetCardElements();
    const cards = sheetState.currentCards || [];

    // Remove previous empty notice if any
    list.querySelector('.v6-sheet-filter-empty')?.remove();

    if (selected === 'ALL') {
      cardEls.forEach((el) => el.classList.remove('v6-sheet-cat-hidden'));
      loadMoreBtn?.classList.remove('v6-sheet-loadmore-hidden');
      updatePrintUnitHeader(cards.length || cardEls.length);
      return;
    }

    const cardById = new Map();
    cards.forEach((c) => {
      if (c && c.id !== undefined && c.id !== null) {
        cardById.set(String(c.id), c);
      }
    });

    let visibleCount = 0;
    cardEls.forEach((el, idx) => {
      const key = resolveElementCategoryKey(el, idx, cardById, cards);
      const match = key === selected;
      el.classList.toggle('v6-sheet-cat-hidden', !match);
      if (match) visibleCount += 1;
    });

    if (loadMoreBtn) {
      loadMoreBtn.classList.add('v6-sheet-loadmore-hidden');
    }

    if (cardEls.length > 0 && visibleCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'v6-sheet-filter-empty';
      empty.textContent = 'この単元のカードはありません';
      list.appendChild(empty);
    }

    updatePrintUnitHeader(visibleCount);
  } finally {
    sheetState.applyingFilter = false;
  }
}

function renderSheetCategoryBar() {
  const bar = $('v6-sheet-cat-bar');
  const chipsWrap = $('v6-sheet-cat-chips');
  const selectEl = $('v6-sheet-cat-select');
  if (!bar || !chipsWrap) return;

  const cats = sheetState.categories || [];
  const totalCount = sheetState.currentCards.length;

  // Hide bar if deck has no cards or only uncategorized cards (nothing to filter)
  const hasNamedCat = cats.some((c) => c.key !== UNCATEGORIZED_KEY);
  const shouldShow = totalCount > 0 && hasNamedCat && cats.length >= 1;

  bar.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) {
    if (sheetState.selectedCat !== 'ALL') {
      sheetState.selectedCat = 'ALL';
      applySheetCategoryFilter();
    }
    return;
  }

  // Ensure selectedCat still exists
  if (sheetState.selectedCat !== 'ALL' && !cats.some((c) => c.key === sheetState.selectedCat)) {
    sheetState.selectedCat = 'ALL';
  }

  // Show compact dropdown alongside chips when there are 5+ units for quick jumping
  if (selectEl) {
    const showSelect = cats.length >= 5;
    selectEl.classList.toggle('hidden', !showSelect);
    selectEl.innerHTML = '';

    const allOpt = document.createElement('option');
    allOpt.value = 'ALL';
    allOpt.textContent = `すべて (${totalCount})`;
    selectEl.appendChild(allOpt);

    cats.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.key;
      opt.textContent = c.count !== null ? `${c.label} (${c.count})` : c.label;
      selectEl.appendChild(opt);
    });
    selectEl.value = sheetState.selectedCat;
  }

  // Render horizontal scrollable unit chips
  chipsWrap.innerHTML = '';
  const items = [
    { key: 'ALL', label: 'すべて', count: totalCount },
    ...cats
  ];

  items.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = sheetState.selectedCat === item.key;
    btn.className = 'v6-sheet-cat-chip' + (isActive ? ' active' : '');
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    btn.dataset.catKey = item.key;

    const lbl = document.createElement('span');
    lbl.className = 'v6-scc-lbl';
    lbl.textContent = item.label;
    btn.appendChild(lbl);

    if (item.count !== null && item.count !== undefined) {
      const cnt = document.createElement('span');
      cnt.className = 'v6-scc-cnt';
      cnt.textContent = String(item.count);
      btn.appendChild(cnt);
    }

    btn.addEventListener('click', () => {
      const next = (item.key !== 'ALL' && sheetState.selectedCat === item.key) ? 'ALL' : item.key;
      selectSheetCategory(next, { scrollChip: false });
    });

    chipsWrap.appendChild(btn);
  });
}

function selectSheetCategory(catKey, { scrollChip = true } = {}) {
  sheetState.selectedCat = String(catKey || 'ALL');
  renderSheetCategoryBar();
  applySheetCategoryFilter();

  if (scrollChip) {
    const activeChip = $('v6-sheet-cat-chips')?.querySelector('.v6-sheet-cat-chip.active');
    activeChip?.scrollIntoView?.({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
}

let refreshTimer = null;
function scheduleSheetFilterRefresh({ resetIfDeckChanged = true } = {}) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refreshSheetFilterState({ resetIfDeckChanged });
  }, 40);
}

async function refreshSheetFilterState({ resetIfDeckChanged = true } = {}) {
  const viewDeck = $('view-deck');
  if (!viewDeck || viewDeck.classList.contains('hidden')) return;

  const deck = await resolveCurrentDeck();
  const cards = Array.isArray(deck?.cards) ? deck.cards : [];
  const deckSig = deck
    ? `${deck.id || ''}:${deck.title || deck.name || ''}`
    : ($('current-deck-title')?.textContent || '').trim();

  if (resetIfDeckChanged && deckSig && deckSig !== sheetState.lastDeckSignature) {
    sheetState.lastDeckSignature = deckSig;
    sheetState.selectedCat = 'ALL';
  }

  sheetState.currentCards = cards;
  sheetState.categories = buildCategoriesFromCards(cards);
  renderSheetCategoryBar();
  applySheetCategoryFilter();
}

function initSheetUnitFilter() {
  const selectEl = $('v6-sheet-cat-select');
  selectEl?.addEventListener('change', (e) => {
    selectSheetCategory(e.target.value || 'ALL', { scrollChip: true });
  });

  // Re-apply filter immediately when #sheet-list is re-rendered (e.g. Red Sheet toggle or tab switch)
  const sheetList = $('sheet-list');
  if (sheetList) {
    new MutationObserver(() => {
      if (sheetState.applyingFilter || sheetState.expandingMore) return;
      scheduleSheetFilterRefresh({ resetIfDeckChanged: false });
    }).observe(sheetList, { childList: true });
  }

  // Refresh when deck changes, categories change, or user opens 一覧 tab
  const viewDeck = $('view-deck');
  if (viewDeck) {
    new MutationObserver(() => {
      if (!viewDeck.classList.contains('hidden')) {
        scheduleSheetFilterRefresh({ resetIfDeckChanged: true });
      }
    }).observe(viewDeck, { attributes: true, attributeFilter: ['class'] });
  }

  const deckTitle = $('current-deck-title');
  if (deckTitle) {
    new MutationObserver(() => {
      scheduleSheetFilterRefresh({ resetIfDeckChanged: true });
    }).observe(deckTitle, { childList: true, characterData: true, subtree: true });
  }

  const catFilter = $('category-filter');
  if (catFilter) {
    new MutationObserver(() => {
      scheduleSheetFilterRefresh({ resetIfDeckChanged: false });
    }).observe(catFilter, { childList: true });
  }

  const panelSheet = $('panel-sheet');
  if (panelSheet) {
    new MutationObserver(() => {
      if (panelSheet.classList.contains('active')) {
        scheduleSheetFilterRefresh({ resetIfDeckChanged: false });
      }
    }).observe(panelSheet, { attributes: true, attributeFilter: ['class'] });
  }

  document.querySelector('[data-tab="sheet"]')?.addEventListener('click', () => {
    scheduleSheetFilterRefresh({ resetIfDeckChanged: false });
  });

  // Initial check in case deck is already open
  scheduleSheetFilterRefresh({ resetIfDeckChanged: true });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSheetUnitFilter);
} else {
  initSheetUnitFilter();
}
