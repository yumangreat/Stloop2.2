import { escapeHtml } from '../math-renderer.js';
import { getStudyStreak, getTodayStudyCount } from '../store.js';

const $ = (id) => document.getElementById(id);

export function renderStatsTab(appData, deck, onSave) {
  const kpiWrap = $('stats-container');
  const catWrap = $('category-stats-container');
  const detailWrap = $('stats-detail-container');
  if (!kpiWrap || !catWrap || !detailWrap || !deck) return;

  const cards = deck.cards || [];
  const total = cards.length;
  const mastered = cards.filter((c) => c.correctCount > 0 && c.correctCount >= c.wrongCount).length;
  const weak = cards.filter((c) => c.wrongCount > c.correctCount || c.pinned).length;
  const masteredPct = total > 0 ? Math.round((mastered / total) * 100) : 0;
  const streak = getStudyStreak(appData);
  const todayCount = getTodayStudyCount(appData);

  kpiWrap.innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">定着率</div>
      <div class="kpi-val">${masteredPct}%</div>
      <div class="kpi-sub">${mastered} / ${total} 問</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">連続学習</div>
      <div class="kpi-val">${streak}日</div>
      <div class="kpi-sub">今日 ${todayCount}問</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">苦手・★ピン</div>
      <div class="kpi-val">${weak}問</div>
      <div class="kpi-sub">優先復習対象</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">総カード数</div>
      <div class="kpi-val">${total}問</div>
      <div class="kpi-sub">${deck.title ? escapeHtml(deck.title) : ''}</div>
    </div>
  `;

  // Category breakdown
  const byCat = new Map();
  cards.forEach((c) => {
    const cat = c.category || '一般';
    if (!byCat.has(cat)) byCat.set(cat, { total: 0, mastered: 0 });
    const entry = byCat.get(cat);
    entry.total += 1;
    if (c.correctCount > 0 && c.correctCount >= c.wrongCount) entry.mastered += 1;
  });

  if (byCat.size === 0) {
    catWrap.innerHTML = '<div class="stats-empty-msg">カードを追加すると単元別の成績が表示されます</div>';
  } else {
    let html = '<div class="group-heading">単元別の定着率</div><div class="cat-stat-list">';
    byCat.forEach((v, cat) => {
      const pct = v.total > 0 ? Math.round((v.mastered / v.total) * 100) : 0;
      html += `
        <div class="cat-stat-card">
          <div class="cat-stat-head">
            <span>${escapeHtml(cat)}</span>
            <span class="muted-small">${pct}%（${v.mastered}/${v.total}）</span>
          </div>
          <div class="cat-stat-bar"><div class="cat-stat-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    });
    html += '</div>';
    catWrap.innerHTML = html;
  }

  // Target exam date editor
  detailWrap.innerHTML = `
    <div class="exam-date-box">
      <div>
        <div style="font-size:0.86rem;font-weight:800;">目標試験日</div>
        <div class="muted-small">1日あたりの目安問題数を表示します</div>
      </div>
      <input type="date" id="stats-exam-date-input" class="clean-input" style="width:auto;" value="${escapeHtml(appData.examDate || '')}">
    </div>
  `;

  $('stats-exam-date-input')?.addEventListener('change', (e) => {
    appData.examDate = e.target.value || '';
    if (typeof onSave === 'function') onSave();
  });
}
