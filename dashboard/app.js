/**
 * Dashboard frontend for Insomnia Promocode Bot business metrics.
 * Fetches data from the Worker API (/api/metrics/*) and renders Chart.js visualizations.
 *
 * Динамическая поддержка любого количества типов промокодов:
 * все секции (карточки, графики, топы) рендерятся из availableTypes.
 * Названия типов берутся из API (typeLabels).
 */

let currentPeriod = 'all';
let claimsChart = null;
let typeChart = null;
let typeLabels = {};

const API_BASE = '/api/metrics';

const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

const CHART_COLORS = [
  { border: '#58a6ff', bg: 'rgba(88, 166, 255, 0.15)' },
  { border: '#d29922', bg: 'rgba(210, 153, 34, 0.15)' },
  { border: '#a371f7', bg: 'rgba(163, 113, 247, 0.15)' },
  { border: '#3fb950', bg: 'rgba(63, 185, 80, 0.15)' },
  { border: '#f85149', bg: 'rgba(248, 81, 73, 0.15)' },
  { border: '#79c0ff', bg: 'rgba(121, 192, 255, 0.15)' },
];

const TICKET = '\uD83C\uDFAB';

function fmtNumber(n) {
  return n.toLocaleString();
}

function fmtAllTime(val, allTime) {
  if (currentPeriod === 'all' || allTime === undefined || allTime === null) return fmtNumber(val);
  return `${fmtNumber(val)} (всего ${fmtNumber(allTime)})`;
}

function periodLabel(period) {
  switch (period) {
    case '24h':
      return 'за последние 24ч';
    case '7d':
      return 'за последние 7 дней';
    case '30d':
      return 'за последние 30 дней';
    case 'all':
      return 'за всё время';
    default:
      return `за период ${period}`;
  }
}

function typeLabel(type, labels) {
  if (labels?.[type]) return labels[type];
  return type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function typeBadge(name) {
  return `<span class="type-badge">\u00AB${name}\u00BB</span>`;
}

function errorDescription(e) {
  const t = e.event_type || '';
  const r = e.result || '';
  const d = e.detail || '';
  if (t === 'auth') {
    if (r === 'no_username') return 'Нет @username в Telegram';
    if (r === 'denied') {
      if (d === 'agreemod_no_participation') return 'Нет участий за текущий год';
      if (d === 'agreemod') return 'Есть участие, но роль не распознана';
    }
    if (r === 'not_found') {
      if (d === 'agreemod') return 'Не найден в Agreemod';
      if (d === 'hardcoded') return 'Не найден в hardcoded-списках';
    }
    if (r === 'error') {
      if (d === 'agreemod') return 'Ошибка Agreemod API';
      if (d === 'hardcoded') return 'Hardcoded-списки пусты';
    }
  }
  if (t === 'claim') {
    const n = typeLabel(d, typeLabels);
    if (r === 'limit_exceeded') return `Лимит исчерпан: \u00AB${n}\u00BB`;
    if (r === 'no_codes') return `Нет свободных: \u00AB${n}\u00BB`;
  }
  if (t === 'system_error' && r === 'error') return `Необработанная ошибка: ${d}`;
  return `${r}: ${d}`;
}

function gaugeHtml(claimed, remaining, claimedAllTime) {
  const total = claimed + remaining;
  const pct = total > 0 ? (remaining / total) * 100 : 0;
  return `<div class="gauge-bar"><div class="gauge-track"><div class="gauge-fill" style="width:${pct}%"></div></div><div class="gauge-text">${fmtAllTime(claimed, claimedAllTime)} выдано / ${fmtNumber(remaining)} осталось</div></div>`;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function createCard(label, value, colorClass) {
  return `<div class="card"><div class="label">${label}</div><div class="value ${colorClass}">${value}</div></div>`;
}

function updateCards(summary, healthVal) {
  const cardsContainer = document.getElementById('cardsContainer');
  const typeCardsContainer = document.getElementById('typeCardsContainer');

  cardsContainer.innerHTML =
    createCard(
      'Всего выдано',
      fmtAllTime(summary.totalClaims, summary.totalClaimsAllTime),
      'blue'
    ) +
    createCard(
      'Уникальных пользователей',
      fmtAllTime(summary.uniqueUsers, summary.uniqueUsersAllTime),
      'green'
    ) +
    createCard('Осталось кодов', fmtNumber(summary.codesRemaining.total), 'yellow') +
    createCard('Архивировано', fmtNumber(summary.archived), 'purple') +
    createCard('Ошибки (24ч)', healthVal || '\u2014', 'red');

  typeCardsContainer.innerHTML = '';
  if (summary.availableTypes && summary.availableTypes.length > 0) {
    for (const type of summary.availableTypes) {
      const label = typeLabel(type, summary.typeLabels);
      const claimed = summary.claimsByType[type] || 0;
      const claimedAllTime = summary.claimsByTypeAllTime?.[type] || 0;
      const remaining = summary.codesRemaining.byType[type] || 0;
      typeCardsContainer.innerHTML += `<div class="card"><div class="label">${TICKET} ${typeBadge(label)}</div>${gaugeHtml(claimed, remaining, claimedAllTime)}</div>`;
    }
  }
}

function renderClaimsChart(data, period) {
  const { types, points, granularity } = data;
  if (!types || types.length === 0) return;

  const isHourly = granularity === 'hour' || period === '24h';
  const labels = points.map((p) => {
    if (granularity === 'hour' && p.date) {
      return new Date(`${p.date.replace(' ', 'T')}:00:00Z`).toLocaleString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return p.label || p.date;
  });
  const ctx = document.getElementById('claimsChart').getContext('2d');

  const titleEl = document.getElementById('claimsChartTitle');
  if (titleEl) {
    titleEl.textContent = isHourly
      ? `\uD83D\uDCC8 Выдачи по часам (${userTz})`
      : '\uD83D\uDCC8 Выдачи по дням';
  }

  if (claimsChart) claimsChart.destroy();

  const datasets = types.map((type, i) => {
    const color = CHART_COLORS[i % CHART_COLORS.length];
    return {
      label: typeLabel(type, typeLabels),
      data: points.map((p) => p[type] || 0),
      borderColor: color.border,
      backgroundColor: color.bg,
      fill: true,
      tension: 0.3,
      pointRadius: 3,
    };
  });

  claimsChart = new Chart(ctx, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#8b949e', boxWidth: 12, padding: 12 } },
      },
      scales: {
        x: { ticks: { color: '#8b949e', maxTicksLimit: 10 }, grid: { color: '#21262d' } },
        y: {
          beginAtZero: true,
          ticks: { color: '#8b949e', precision: 0 },
          grid: { color: '#21262d' },
        },
      },
    },
  });
}

function renderTypeChart(data) {
  const { types, points } = data;
  if (!types || types.length === 0) return;

  const totals = types.map((type) => points.reduce((s, p) => s + (p[type] || 0), 0));

  const ctx = document.getElementById('typeChart').getContext('2d');
  if (typeChart) typeChart.destroy();

  typeChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: types.map((t) => typeLabel(t, typeLabels)),
      datasets: [
        {
          data: totals,
          backgroundColor: types.map((_, i) => CHART_COLORS[i % CHART_COLORS.length].border),
          borderWidth: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#8b949e', boxWidth: 12, padding: 12 } },
      },
    },
  });
}

function getTopTypeCount(userId, topType, byType) {
  if (!topType || !byType[topType]) return 0;
  const entry = byType[topType].find((l) => l.userId === userId);
  return entry ? entry.claims : 0;
}

function renderTopUsers(response, summary) {
  const tbody = document.getElementById('topUsersBody');
  tbody.innerHTML = '';

  if (response.top.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="4" style="color:#8b949e;text-align:center;padding:24px;">Нет данных</td></tr>';
    return;
  }

  const labels = summary?.typeLabels;

  for (const u of response.top) {
    const tr = document.createElement('tr');
    const rankClass =
      u.rank === 1 ? 'gold' : u.rank === 2 ? 'silver' : u.rank === 3 ? 'bronze' : '';
    let typeText = '\u2014';
    if (u.topType) {
      const name = typeLabel(u.topType, labels);
      const count = getTopTypeCount(u.user_id, u.topType, response.by_type);
      typeText = count > 0 ? `${typeBadge(name)} (${count})` : typeBadge(name);
    }
    tr.innerHTML = `
      <td class="rank ${rankClass}">${u.rank}</td>
      <td>@${u.username || u.user_id}</td>
      <td>${fmtAllTime(u.claims, u.claimsAllTime)}</td>
      <td>${typeText}</td>
    `;
    tbody.appendChild(tr);
  }
}

function renderByTypeLeaders(response, summary) {
  const container = document.getElementById('leadersContainer');
  container.innerHTML = '';

  const types = summary?.availableTypes || [];
  if (types.length === 0) {
    container.innerHTML =
      '<div style="color:#484f58;text-align:center;padding:24px;">Нет данных</div>';
    return;
  }

  for (const type of types) {
    const leaders = response.by_type?.[type] || [];
    const label = typeLabel(type, summary?.typeLabels);
    let html = `<div class="type-box"><h4>${TICKET} ${typeBadge(label)}</h4>`;
    if (leaders.length === 0) {
      html += '<div class="leader" style="color:#484f58;">Нет данных</div>';
    } else {
      for (const l of leaders) {
        const allTimeText =
          currentPeriod !== 'all' && l.claimsAllTime
            ? ` ${periodLabel(currentPeriod)} (всего ${fmtNumber(l.claimsAllTime)})`
            : '';
        html += `<div class="leader"><span>@${l.username}</span> <span class="count">\u2014 ${fmtNumber(l.claims)}${allTimeText} выдано</span></div>`;
      }
    }
    html += '</div>';
    container.innerHTML += html;
  }
}

function renderErrorLog(response) {
  const container = document.getElementById('errorLogContent');
  const countEl = document.getElementById('errorCount');
  const errors = response.errors || [];

  countEl.textContent = errors.length;

  if (errors.length === 0) {
    container.innerHTML = '<div class="empty">За последние 72 часа ошибок нет</div>';
    return;
  }

  let html = `<table><thead><tr><th>Время (${userTz})</th><th>Тип</th><th>Описание</th><th>Пользователь</th></tr></thead><tbody>`;
  for (const e of errors) {
    const time = new Date(`${e.timestamp}Z`).toLocaleString('ru-RU');
    const type = e.event_type || '';
    const result = e.result || '';
    const userId = e.user_id || '';
    const username = e.username || '';

    const descColor =
      result === 'error'
        ? '#f85149'
        : result === 'denied' || result === 'not_found'
          ? '#d29922'
          : '#8b949e';

    const typeLabel =
      type === 'auth'
        ? 'Аутентификация'
        : type === 'claim'
          ? 'Выдача'
          : type === 'system_error'
            ? 'Системная ошибка'
            : type;

    html += `<tr>
      <td style="white-space:nowrap;color:#8b949e">${time}</td>
      <td>${typeLabel}</td>
      <td style="color:${descColor}">${errorDescription(e)}</td>
      <td>${username ? `@${username}` : `ID: ${userId}`}</td>
    </tr>`;
  }
  html += '</tbody></table>';
  container.innerHTML = html;
}

async function loadAll() {
  const errorEl = document.getElementById('error');
  errorEl.textContent = '';
  document.body.classList.add('loading');

  try {
    const [summary, timeseries, users, health, errors] = await Promise.all([
      fetchJson(`${API_BASE}/summary?period=${currentPeriod}`),
      fetchJson(`${API_BASE}/timeseries?period=${currentPeriod}`),
      fetchJson(`${API_BASE}/users?limit=15&period=${currentPeriod}`),
      fetchJson(`${API_BASE}/health`),
      fetchJson(`${API_BASE}/errors?period=${currentPeriod}`),
    ]);

    typeLabels = summary.typeLabels || {};
    const healthVal = fmtNumber(health.systemErrors);
    updateCards(summary, healthVal);
    renderErrorLog(errors);
    renderClaimsChart(timeseries, currentPeriod);
    renderTypeChart(timeseries);
    renderTopUsers(users, summary);
    renderByTypeLeaders(users, summary);

    const titleEl = document.getElementById('topUsersTitle');
    if (titleEl) titleEl.textContent = `🏆 Топ пользователей ${periodLabel(currentPeriod)}`;

    const leadersNote = document.getElementById('leadersPeriodNote');
    if (leadersNote) leadersNote.textContent = `Топ по категориям ${periodLabel(currentPeriod)}`;

    const subEl = document.getElementById('pageSubtitle');
    if (subEl) subEl.textContent = `Бизнес-метрики · ${periodLabel(currentPeriod)}`;
  } catch (e) {
    errorEl.textContent = `Ошибка: ${e.message}`;
    console.error('Dashboard load error:', e);
  } finally {
    document.body.classList.remove('loading');
  }
}

for (const btn of document.querySelectorAll('.controls button[data-period]')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.controls button[data-period]')) {
      b.classList.remove('active');
    }
    btn.classList.add('active');
    currentPeriod = btn.dataset.period;
    loadAll();
  });
}

loadAll();
setInterval(loadAll, 30_000);
