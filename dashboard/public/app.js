/**
 * Dashboard frontend for Insomnia Promocode Bot business metrics.
 * Fetches data from the Worker API (/api/metrics/*) and renders Chart.js visualizations.
 *
 * Динамическая поддержка любого количества типов промокодов:
 * все секции (карточки, графики, топы) рендерятся из availableTypes.
 * Названия типов берутся из API (typeLabels).
 */

let currentPeriod = new URLSearchParams(location.search).get('period') || 'all';
let claimsChart = null;
let typeChart = null;
let typeLabels = {};
let errorView = 'grouped';
let errorGroupsCache = null;
let errorFilters = {};
let errorUserInteracting = false;
let errorLogCollapsed = false;
let flatPageSize = 50;
let currentTheme = localStorage.getItem('dashboard-theme') || 'system';

function applyTheme(theme) {
  currentTheme = theme;
  localStorage.setItem('dashboard-theme', theme);
  if (theme === 'system') {
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
  for (const btn of document.querySelectorAll('.theme-btn')) {
    btn.classList.toggle('active', btn.dataset.theme === theme);
  }
}

function getChartTheme() {
  const s = getComputedStyle(document.documentElement);
  return {
    tickColor: s.getPropertyValue('--chart-tick').trim(),
    gridColor: s.getPropertyValue('--chart-grid').trim(),
    legendColor: s.getPropertyValue('--text-secondary').trim(),
  };
}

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
  return `<span style="display:inline-flex;justify-content:space-between;width:100%;align-items:baseline"><span>${fmtNumber(val)}</span><span style="opacity:0.4;font-size:0.5em">всего ${fmtNumber(allTime)}</span></span>`;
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

function periodLabelShort(period) {
  switch (period) {
    case '24h':
      return 'за 24ч';
    case '7d':
      return 'за 7 дней';
    case '30d':
      return 'за 30 дней';
    case 'all':
      return 'за всё время';
    default:
      return `за ${period}`;
  }
}

function typeLabel(type, labels) {
  if (labels?.[type]) return labels[type];
  return type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function typeBadge(name) {
  return `<span class="type-badge">\u00AB${name}\u00BB</span>`;
}

const FILTER_TYPE_LABELS = {
  auth: 'Аутентификация',
  claim: 'Выдача',
  system_error: 'Системная ошибка',
};

const FILTER_RESULT_LABELS = {
  error: 'Ошибка',
  not_found: 'Не найден',
  denied: 'Отказ',
  no_username: 'Нет username',
  no_codes: 'Нет кодов',
  limit_exceeded: 'Лимит',
};

/**
 * Возвращает массив допустимых event_type для указанного result,
 * или null если все типы возможны.
 */
function getValidTypes(result) {
  const map = {
    error: ['auth', 'system_error'],
    not_found: ['auth'],
    denied: ['auth'],
    no_username: ['auth'],
    no_codes: ['claim'],
    limit_exceeded: ['claim'],
  };
  return result ? map[result] || null : null;
}

/**
 * Возвращает массив допустимых result для указанного event_type,
 * или null если все результаты возможны.
 */
function getValidResults(type) {
  const map = {
    auth: ['error', 'not_found', 'denied', 'no_username'],
    claim: ['no_codes', 'limit_exceeded'],
    system_error: ['error'],
  };
  return type ? map[type] || null : null;
}

function buildFilterContext(filters) {
  const parts = [];
  if (filters.type) parts.push(FILTER_TYPE_LABELS[filters.type] || filters.type);
  if (filters.result) parts.push(FILTER_RESULT_LABELS[filters.result] || filters.result);
  if (filters.detail) parts.push(filters.detail);
  return parts.join(' → ');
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

function gaugeBar(remaining, total, height = 6) {
  const pct = total > 0 ? (remaining / total) * 100 : 0;
  return `<div class="gauge-bar" title="${pct.toFixed(0)}% осталось"><div class="gauge-track" style="height:${height}px"><div class="gauge-fill" style="width:${pct}%"></div></div></div>`;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Когда true, safeFetch добавляет nocache=1 — воркер обходит кэш и читает D1.
// Ставится кнопкой «↻ Обновить» на один цикл loadAll.
let forceNoCache = false;

async function safeFetch(url) {
  try {
    const effectiveUrl = forceNoCache ? `${url}${url.includes('?') ? '&' : '?'}nocache=1` : url;
    return await fetchJson(effectiveUrl);
  } catch (e) {
    console.error(`API error: ${url}`, e);
    return null;
  }
}

function updateCards(summary) {
  const container = document.getElementById('cardsContainer');

  const totalAll = summary.codesTotal?.total || 0;
  const claimed = summary.totalClaimsAllTime || 0;
  const remaining = summary.codesRemaining.total || 0;

  let html = `<div class="card" style="aspect-ratio:3/2">
    <div class="label">Всего в базе промокодов</div>
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <span><span style="color:var(--text-heading);font-weight:700;font-size:28px">${fmtNumber(remaining)}</span> <span style="color:var(--text-secondary);font-size:14px">осталось</span></span>
      <span><span style="color:var(--text-secondary);font-size:14px">выдано </span><span style="color:var(--text-heading);font-weight:700;font-size:28px">${fmtNumber(claimed)}</span><span style="color:var(--text-secondary);font-size:14px"> из </span><span style="color:var(--text-heading);font-weight:700;font-size:28px">${fmtNumber(totalAll)}</span></span>
    </div>
    ${gaugeBar(remaining, totalAll, 8)}`;

  if (summary.availableTypes && summary.availableTypes.length > 0) {
    html += '<div class="mini-cards">';
    for (const type of summary.availableTypes) {
      const label = typeLabel(type, summary.typeLabels);
      const claimedType = summary.claimsByTypeAllTime?.[type] || 0;
      const remainingType = summary.codesRemaining.byType[type] || 0;
      const typeTotal = summary.codesTotal?.byType[type] || 0;
      html += `<div class="mini-card">
        <div class="label">${TICKET} ${typeBadge(label)}</div>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <span><span style="color:var(--text-heading);font-weight:700;font-size:20px">${fmtNumber(remainingType)}</span> <span style="color:var(--text-secondary);font-size:12px">осталось</span></span>
          <span><span style="color:var(--text-secondary);font-size:12px">выдано </span><span style="color:var(--text-heading);font-weight:700;font-size:20px">${fmtNumber(claimedType)}</span><span style="color:var(--text-secondary);font-size:12px"> из </span><span style="color:var(--text-heading);font-weight:700;font-size:20px">${fmtNumber(typeTotal)}</span></span>
        </div>
        ${gaugeBar(remainingType, typeTotal)}
      </div>`;
    }
    html += '</div>';
  }
  html += '</div>';

  // Карточки 2 и 3 — в общей колонке: на широком экране их суммарная высота
  // равна карточке «всего в базе» (flex), на узком — display:contents в CSS
  // распускает их в общий поток, и обе переезжают под первую карточку.
  html += '<div id="cardColMiddle">';
  html += '<div class="card">';
  html += '<div class="label">Всего архивированных промокодов</div>';
  html += `<div style="display:flex;justify-content:flex-end"><div class="value purple">${fmtNumber(summary.archived || 0)}</div></div>`;
  if (summary.fixedTypes && summary.fixedTypes.length > 0) {
    html +=
      '<div style="margin-top:8px;border-top:1px solid var(--border-light);padding-top:6px;font-size:11px">';
    for (const type of summary.fixedTypes) {
      const label = typeLabel(type, summary.typeLabels);
      const count = summary.archived_by_type?.[type] || 0;
      html += `<div style="display:flex;justify-content:space-between;padding:1px 0"><span>${label}</span><span>${fmtNumber(count)}</span></div>`;
    }
    html += '</div>';
  }
  html += '</div>';

  // Карточка «лимиты по ролям» (из конфига бота, summary.limits)
  html += renderLimitsCard(summary);
  html += '</div>';

  container.innerHTML = html;
}

/** Порядок ролей в карточке лимитов. */
const ROLE_ORDER = ['org', 'hr', 'volunteer'];
const ROLE_LABELS = { org: 'org', hr: 'HR', volunteer: 'вол.' };

/** Форматирует значение лимита: -1 → ∞, 0 → 0, N → N. */
function fmtLimit(val) {
  if (val === -1) return '∞';
  return String(val);
}

/**
 * Карточка «Лимиты по ролям»: таблица role × (total + типы скидок).
 * Отсутствующая роль в limits означает «нет доступа» — показываем прочерк.
 * Внизу — легенда: какие статусы считаются org/volunteer (из конфига бота).
 */
function renderLimitsCard(summary) {
  const limits = summary.limits || {};
  const roles = ROLE_ORDER.filter((role) => limits[role]);
  let html = `<div class="card" style="display:flex;flex-direction:column">
    <div class="label">Лимиты по ролям</div>`;

  if (roles.length === 0) {
    html += '<div style="color:#6e7681;font-size:12px">Конфигурация недоступна</div>';
    return `${html}</div>`;
  }

  const types = summary.availableTypes || [];
  const rows = ['total', ...types];

  // Колонки: подписи — auto (переносятся), значения — фиксированные 34px.
  // Таблица выровнена по центру карточки, не растягивается на всю ширину.
  html += `<div style="display:grid;grid-template-columns:auto repeat(${roles.length}, 34px);gap:2px 10px;font-size:11px;margin-top:6px;width:fit-content;margin-left:auto;margin-right:auto">`;

  // Заголовок: пустая ячейка + роли
  html += '<span></span>';
  for (const role of roles) {
    html += `<span style="text-align:right;color:var(--text-secondary)">${ROLE_LABELS[role]}</span>`;
  }

  for (const key of rows) {
    const label = key === 'total' ? 'всего' : typeLabel(key, summary.typeLabels);
    html += `<span>${label}</span>`;
    for (const role of roles) {
      const val = limits[role][key];
      const text = val === undefined ? '—' : fmtLimit(val);
      html += `<span style="text-align:right">${text}</span>`;
    }
  }
  html += '</div>';

  // Легенда статусов (мелко, внизу карточки)
  const orgStatuses = summary.statuses?.org || [];
  const volStatuses = summary.statuses?.volunteer || [];
  if (orgStatuses.length > 0 || volStatuses.length > 0) {
    html +=
      '<div style="margin-top:auto;padding-top:8px;font-size:10px;color:var(--text-secondary);line-height:1.4">';
    if (orgStatuses.length > 0) {
      html += `<div><b>org:</b> ${orgStatuses.join(', ')}</div>`;
    }
    if (volStatuses.length > 0) {
      html += `<div><b>волонтёры:</b> ${volStatuses.join(', ')}</div>`;
    }
    html += '</div>';
  }

  html += '</div>';
  return html;
}

function updateFilteredTotal(summary) {
  const container = document.getElementById('filteredTotalContainer');
  const periodInLabel = currentPeriod === 'all' ? 'за всё время' : periodLabel(currentPeriod);

  let html = `<div class="card"><div class="label">Выдано промокодов ${periodInLabel}</div><div class="value blue">${fmtAllTime(summary.totalClaims, summary.totalClaimsAllTime)}</div>`;
  if (summary.availableTypes) {
    const cells = [];
    for (const type of summary.availableTypes) {
      const label = typeLabel(type, summary.typeLabels);
      const claimed = summary.claimsByType[type] || 0;
      const claimedAll = summary.claimsByTypeAllTime?.[type] || 0;
      cells.push(`<span style="text-align:right;white-space:nowrap">${label}:</span>`);
      cells.push(`<span>${fmtNumber(claimed)}</span>`);
      if (currentPeriod !== 'all') {
        cells.push(
          `<span style="text-align:right;white-space:nowrap;opacity:0.4">всего ${fmtNumber(claimedAll)}</span>`
        );
      } else {
        cells.push('<span></span>');
      }
    }
    html += `<div style="margin-top:8px;border-top:1px solid var(--border-light);padding-top:6px;font-size:11px"><div style="display:grid;grid-template-columns:auto auto 1fr;gap:2px 8px">${cells.join('')}</div></div>`;
  }
  html += '</div>';

  container.innerHTML = html;
}

function updateFilteredStats(summary) {
  const container = document.getElementById('filteredStatsContainer');
  const periodInLabel = currentPeriod === 'all' ? 'за всё время' : periodLabel(currentPeriod);
  const roleLabels = { org: 'организаторы', hr: 'HR', volunteer: 'волонтёры' };
  const roleOrder = ['org', 'hr', 'volunteer'];

  let html = `<div class="card"><div class="label">Уникальных пользователей ${periodInLabel}</div><div class="value green">${fmtAllTime(summary.uniqueUsers, summary.uniqueUsersAllTime)}</div>`;
  if (summary.uniqueUsersByRole) {
    const cells = [];
    for (const role of roleOrder) {
      const count = summary.uniqueUsersByRole?.[role] || 0;
      const countAll = summary.uniqueUsersByRoleAllTime?.[role] || 0;
      const label = roleLabels[role] || role;
      cells.push(`<span style="text-align:right;white-space:nowrap">${label}:</span>`);
      cells.push(`<span>${fmtNumber(count)}</span>`);
      if (currentPeriod !== 'all') {
        cells.push(
          `<span style="text-align:right;white-space:nowrap;opacity:0.4">всего ${fmtNumber(countAll)}</span>`
        );
      } else {
        cells.push('<span></span>');
      }
    }
    html += `<div style="margin-top:8px;border-top:1px solid var(--border-light);padding-top:6px;font-size:11px"><div style="display:grid;grid-template-columns:auto auto 1fr;gap:2px 8px">${cells.join('')}</div></div>`;
  }
  html += '</div>';
  container.innerHTML = html;
}

function renderClaimsChart(data, period) {
  const { types, points, granularity } = data;
  if (!types || types.length === 0) {
    if (claimsChart) {
      claimsChart.destroy();
      claimsChart = null;
    }
    return;
  }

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

  const ct = getChartTheme();

  if (claimsChart) {
    claimsChart.data.labels = labels;
    claimsChart.data.datasets = datasets;
    claimsChart.options.scales.x.ticks.color = ct.tickColor;
    claimsChart.options.scales.x.grid.color = ct.gridColor;
    claimsChart.options.scales.y.ticks.color = ct.tickColor;
    claimsChart.options.scales.y.grid.color = ct.gridColor;
    claimsChart.options.plugins.legend.position = 'right';
    claimsChart.options.plugins.legend.labels.color = ct.legendColor;
    claimsChart.update('none');
    return;
  }

  claimsChart = new Chart(ctx, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: 0 },
      plugins: {
        legend: {
          position: 'right',
          labels: { color: ct.legendColor, boxWidth: 10, padding: 8, font: { size: 10 } },
        },
      },
      scales: {
        x: {
          ticks: { color: ct.tickColor, maxTicksLimit: window.innerWidth < 600 ? 5 : 10 },
          grid: { color: ct.gridColor },
        },
        y: {
          beginAtZero: true,
          ticks: { color: ct.tickColor, precision: 0 },
          grid: { color: ct.gridColor },
        },
      },
    },
  });
}

function renderTypeChart(data) {
  const { types, points } = data;
  if (!types || types.length === 0) {
    if (typeChart) {
      typeChart.destroy();
      typeChart = null;
    }
    return;
  }

  const totals = types.map((type) => points.reduce((s, p) => s + (p[type] || 0), 0));

  const ctx = document.getElementById('typeChart').getContext('2d');

  const datasets = [
    {
      data: totals,
      backgroundColor: types.map((_, i) => CHART_COLORS[i % CHART_COLORS.length].border),
      borderWidth: 0,
    },
  ];
  const labels = types.map((t) => typeLabel(t, typeLabels));

  const ct = getChartTheme();

  if (typeChart) {
    typeChart.data.labels = labels;
    typeChart.data.datasets = datasets;
    typeChart.options.plugins.legend.position = 'right';
    typeChart.options.plugins.legend.labels.color = ct.legendColor;
    typeChart.update('none');
    return;
  }

  typeChart = new Chart(ctx, {
    type: 'doughnut',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: 0 },
      plugins: {
        legend: {
          position: 'right',
          labels: { color: ct.legendColor, boxWidth: 10, padding: 8, font: { size: 10 } },
        },
      },
    },
  });
}

function getTopTypeCount(userId, topType, byType) {
  if (!topType || !byType[topType]) return 0;
  const entry = byType[topType].find((l) => l.userId === userId);
  return entry ? entry.claims : 0;
}

function renderTopUsers(response, summary, containerEl) {
  const existingGlobal = containerEl.querySelector('.type-box--global');
  if (existingGlobal) existingGlobal.remove();

  if (response.top.length === 0) return;

  const labels = summary?.typeLabels;
  const period = response.period || currentPeriod;
  let html = `<div class="type-box type-box--global"><h4>🏆 ТОП-5 · ${periodLabelShort(period)}</h4><table><thead><tr><th>Пользователь</th><th>Выдано</th><th>Любимый тип</th></tr></thead><tbody>`;

  for (const u of response.top) {
    let typeText = '\u2014';
    if (u.topType) {
      const name = typeLabel(u.topType, labels);
      const count = getTopTypeCount(u.user_id, u.topType, response.by_type);
      typeText = count > 0 ? `${typeBadge(name)} (${count})` : typeBadge(name);
    }
    html += '<tr>';
    html += `<td>@${u.username || u.user_id}</td>`;
    html += `<td>${fmtNumber(u.claims)}</td>`;
    html += `<td>${typeText}</td></tr>`;
  }

  html += '</tbody></table></div>';
  containerEl.insertAdjacentHTML('afterbegin', html);
}

function renderByTypeLeaders(response, summary, containerEl) {
  const globalTop = containerEl.querySelector('.type-box--global');

  const nonGlobal = containerEl.querySelectorAll('.type-box:not(.type-box--global)');
  for (const el of nonGlobal) el.remove();

  const types = summary?.availableTypes || [];
  if (types.length === 0) {
    if (!globalTop) {
      containerEl.innerHTML =
        '<div style="color:#6e7681;text-align:center;padding:24px;">Нет данных</div>';
    }
    return;
  }

  const period = response.period || currentPeriod;
  for (const type of types) {
    const leaders = response.by_type?.[type] || [];
    const label = typeLabel(type, summary?.typeLabels);
    let html = `<div class="type-box"><h4>${TICKET} ${typeBadge(label)} · топ-10 ${periodLabelShort(period)}</h4>`;
    if (leaders.length === 0) {
      html += '<div class="leader" style="color:var(--empty-color)">Нет данных</div>';
    } else {
      for (const l of leaders) {
        html += `<div class="leader"><span>@${l.username}</span> <span class="count">\u2014 ${fmtNumber(l.claims)}</span></div>`;
      }
    }
    html += '</div>';
    containerEl.insertAdjacentHTML('beforeend', html);
  }
}

function renderErrorGroups(groups, total) {
  const container = document.getElementById('errorLogContent');
  const countEl = document.getElementById('errorCount');
  const controlsEl = document.getElementById('errorLogControls');

  countEl.textContent = total;

  if (groups.length === 0) {
    controlsEl.innerHTML = '';
    container.innerHTML = '<div class="empty">За выбранный период ошибок нет</div>';
    return;
  }

  controlsEl.innerHTML = `<div class="error-tabs">
    <button class="error-tab active" data-view="grouped">Сводка</button>
    <button class="error-tab" data-view="flat">Лог</button>
  </div>`;
  for (const btn of controlsEl.querySelectorAll('.error-tab')) {
    btn.addEventListener('click', () => {
      errorView = btn.dataset.view;
      if (errorView === 'flat') errorFilters = {};
      renderCurrentErrorView();
    });
  }

  let html =
    '<table><thead><tr><th>Описание</th><th>Кол-во</th><th>Первый</th><th>Последний</th></tr></thead><tbody>';
  for (const g of groups) {
    const rowColor =
      g.result === 'error'
        ? '#f85149'
        : g.result === 'denied' || g.result === 'not_found'
          ? '#d29922'
          : '#8b949e';
    const firstTime = g.first_seen ? new Date(g.first_seen).toLocaleString('ru-RU') : '\u2014';
    const lastTime = g.last_seen ? new Date(g.last_seen).toLocaleString('ru-RU') : '\u2014';
    html += `<tr class="error-group-row" data-type="${g.event_type}" data-result="${g.result}" data-detail="${g.detail}" tabindex="0" role="button" style="cursor:pointer">
      <td style="color:${rowColor}">${errorDescription(g)}</td>
      <td>${g.count}</td>
      <td style="color:#8b949e">${firstTime}</td>
      <td style="color:#8b949e">${lastTime}</td>
    </tr>`;
  }
  html += '</tbody></table>';
  container.innerHTML = html;

  for (const row of container.querySelectorAll('.error-group-row')) {
    row.addEventListener('click', () => {
      showErrorFlat(row.dataset.type, row.dataset.result, row.dataset.detail);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        showErrorFlat(row.dataset.type, row.dataset.result, row.dataset.detail);
      }
    });
  }
}

function renderErrorFlatList(errors, filters) {
  const container = document.getElementById('errorLogContent');
  const countEl = document.getElementById('errorCount');
  const controlsEl = document.getElementById('errorLogControls');

  countEl.textContent = errors.length;

  const isFiltered = filters.type || filters.result || filters.detail;
  const backLabel = isFiltered ? '← Назад к сводке' : '← Вся сводка';

  const allTypeOptions = [
    { label: 'Все типы', value: '' },
    { label: 'Аутентификация', value: 'auth' },
    { label: 'Выдача', value: 'claim' },
    { label: 'Системная ошибка', value: 'system_error' },
  ];
  const allResultOptions = [
    { label: 'Все результаты', value: '' },
    { label: 'Ошибка', value: 'error' },
    { label: 'Отказ', value: 'denied' },
    { label: 'Не найден', value: 'not_found' },
    { label: 'Нет username', value: 'no_username' },
    { label: 'Нет кодов', value: 'no_codes' },
    { label: 'Лимит', value: 'limit_exceeded' },
  ];

  const validTypes = getValidTypes(filters.result);
  const typeOptions = validTypes
    ? allTypeOptions.filter((o) => !o.value || validTypes.includes(o.value))
    : allTypeOptions;

  const validResults = getValidResults(filters.type);
  const resultOptions = validResults
    ? allResultOptions.filter((o) => !o.value || validResults.includes(o.value))
    : allResultOptions;

  let ctrlHtml = '<div class="error-tabs">';
  ctrlHtml += '<button class="error-tab" data-view="grouped">Сводка</button>';
  ctrlHtml += '<button class="error-tab active" data-view="flat">Лог</button>';
  ctrlHtml += '</div>';
  ctrlHtml += `<button class="error-back" id="backToSummaryBtn">${backLabel}</button>`;
  if (!filters.detail) {
    ctrlHtml += '<div class="error-filters">';
    ctrlHtml += '<select id="filterType">';
    for (const o of typeOptions) {
      ctrlHtml += `<option value="${o.value}"${filters.type === o.value ? ' selected' : ''}>${o.label}</option>`;
    }
    ctrlHtml += '</select>';
    ctrlHtml += '<select id="filterResult">';
    for (const o of resultOptions) {
      ctrlHtml += `<option value="${o.value}"${filters.result === o.value ? ' selected' : ''}>${o.label}</option>`;
    }
    ctrlHtml += '</select>';
    ctrlHtml += '</div>';
  }
  controlsEl.innerHTML = ctrlHtml;

  for (const btn of controlsEl.querySelectorAll('.error-tab')) {
    btn.addEventListener('click', () => {
      errorView = btn.dataset.view;
      if (errorView === 'flat') errorFilters = {};
      renderCurrentErrorView();
    });
  }

  controlsEl.querySelector('#backToSummaryBtn').addEventListener('click', () => {
    errorView = 'grouped';
    errorFilters = {};
    renderCurrentErrorView();
  });

  if (!filters.detail) {
    function bindFilter(id, key) {
      const el = controlsEl.querySelector(id);
      if (el) {
        el.addEventListener('change', () => {
          errorFilters[key] = el.value;
          applyFlatFilters();
        });
      }
    }
    bindFilter('#filterType', 'type');
    bindFilter('#filterResult', 'result');
  }

  if (errors.length === 0) {
    container.innerHTML = '<div class="empty">За выбранный период ошибок нет</div>';
    return;
  }

  const filterContext = buildFilterContext(filters);
  let html = '';
  if (filterContext) {
    html += `<div class="error-filter-context">🔍 ${filterContext} · ${errors.length} зап.</div>`;
  }
  if (errors.length >= 200) {
    html += '<div class="error-hint">Показаны последние 200 записей</div>';
  }
  html += `<table><thead><tr><th>Время (${userTz})</th><th>Тип</th><th>Описание</th><th>Пользователь</th></tr></thead><tbody>`;
  for (const e of errors) {
    const time = new Date(e.timestamp).toLocaleString('ru-RU');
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
      <td style="color:#8b949e">${time}</td>
      <td>${typeLabel}</td>
      <td style="color:${descColor}">${errorDescription(e)}</td>
      <td>${username ? `@${username}` : `ID: ${userId}`}</td>
    </tr>`;
  }
  html += '</tbody></table>';

  if (errors.length >= flatPageSize) {
    html += `<button id="loadMoreBtn" class="error-load-more">Показать ещё 50</button>`;
  }

  const savedScroll = container.scrollTop;
  container.innerHTML = html;
  container.scrollTop = savedScroll;

  const loadMoreBtn = container.querySelector('#loadMoreBtn');
  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', async () => {
      flatPageSize += 50;
      await showErrorFlat(
        errorFilters.type || '',
        errorFilters.result || '',
        errorFilters.detail || ''
      );
    });
  }
}

function renderCurrentErrorView() {
  if (errorView === 'grouped') {
    if (errorGroupsCache) {
      renderErrorGroups(errorGroupsCache.groups || [], errorGroupsCache.total || 0);
    }
  } else {
    showErrorFlat(errorFilters.type || '', errorFilters.result || '', errorFilters.detail || '');
  }
}

async function showErrorFlat(type, result, detail) {
  errorView = 'flat';
  errorFilters = { type, result, detail };
  errorUserInteracting = true;
  setTimeout(() => {
    errorUserInteracting = false;
  }, 5000);

  const params = new URLSearchParams({ period: currentPeriod, limit: String(flatPageSize) });
  if (type) params.set('type', type);
  if (result) params.set('result', result);
  if (detail) params.set('detail', detail);

  const data = await safeFetch(`${API_BASE}/errors?${params}`);
  if (data) renderErrorFlatList(data.errors || [], errorFilters);
}

async function applyFlatFilters() {
  await showErrorFlat(errorFilters.type, errorFilters.result, errorFilters.detail);
}

/**
 * Единый рендер плашки статуса (4 уровня серьёзности).
 * status: 'ok' | 'unknown' | 'error' | 'unreachable'.
 */
function renderPill(el, label, status, value, sub) {
  if (!el) return;
  const map = {
    ok: { cls: 'green', icon: '🟢' },
    unknown: { cls: 'unknown', icon: '⚪' },
    error: { cls: 'red', icon: '🔴' },
    unreachable: { cls: 'unreachable', icon: '⛔' },
  };
  const m = map[status] || map.unknown;
  el.className = `status-pill ${m.cls}`;
  el.innerHTML = `<span class="pill-label">${label}</span><span class="pill-value">${m.icon} ${value}</span>${sub ? `<span class="pill-sub">${sub}</span>` : ''}`;
}

function renderWorkerStatus(health) {
  const el = document.getElementById('workerStatus');
  if (!el) return;
  if (!health || health.status === 'unreachable' || !health.workerOk) {
    const sub = health?.workerError ? String(health.workerError) : 'нет отклика';
    renderPill(el, 'Worker', 'unreachable', 'недоступен', sub);
    return;
  }
  renderPill(el, 'Worker', 'ok', 'отвечает', '');
}

function renderTelegramStatus(health) {
  const el = document.getElementById('telegramStatus');
  if (!el) return;
  const tg = health?.telegram;
  if (!tg) {
    renderPill(el, 'Telegram', 'unknown', 'нет данных', '');
    return;
  }
  const status = tg.status || 'unknown';
  const value =
    status === 'ok'
      ? 'OK'
      : status === 'unreachable'
        ? 'нет связи'
        : status === 'error'
          ? 'проблема'
          : 'нет данных';
  renderPill(el, 'Telegram', status, value, tg.reason || '');
}

function renderConfigStatus(health) {
  const el = document.getElementById('configStatus');
  if (!el) return;
  const cfg = health?.config;
  if (!cfg) {
    renderPill(el, 'Конфигурация', 'unknown', 'нет данных', '');
    return;
  }
  const lists = cfg.lists || {};
  const sub = `org ${lists.org ?? 0} · hr ${lists.hr ?? 0} · vol ${lists.volunteer ?? 0}`;
  renderPill(el, 'Конфигурация', 'ok', `${cfg.mode} · ${cfg.currentYear}`, sub);
}

/** Подробный текстовый статус сервера над журналом ошибок. */
function renderServerStatus(health) {
  const el = document.getElementById('serverStatusBody');
  if (!el) return;
  const tg = health?.telegram;
  const cfg = health?.config;
  // Agreemod-статус приходит отдельным полем из /health/config (health-диагностика).
  const cfgHealth = health?.configHealth;

  const lines = [];
  lines.push(
    `<div class="srv-row"><b>Worker:</b> ${health?.workerOk ? 'отвечает' : 'недоступен'}${health?.workerStatus ? ` (HTTP ${health.workerStatus})` : ''}</div>`
  );
  if (cfg) {
    // Agreemod URL — из health-диагностики (/health/config), статус — оттуда же.
    const agreemodUrl = cfgHealth?.agreemodUrl || '';
    const agreemodLine =
      cfg.mode === 'Agreemod' && agreemodUrl
        ? `${cfgHealth?.agreemodStatus || '—'} (${agreemodUrl})`
        : cfgHealth?.agreemodStatus || '—';
    lines.push(
      `<div class="srv-row"><b>Конфигурация:</b> ${cfg.mode}, Agreemod ${agreemodLine}, год ${cfg.currentYear}, списки org ${cfg.lists?.org ?? 0} / hr ${cfg.lists?.hr ?? 0} / vol ${cfg.lists?.volunteer ?? 0}</div>`
    );
  }
  if (tg) {
    const errNote = tg.lastError
      ? `${tg.lastError}${tg.lastErrorAgeMin != null ? `, ${tg.lastErrorAgeMin} мин назад` : ''}`
      : 'нет';
    lines.push(
      `<div class="srv-row"><b>Telegram:</b> webhook ${tg.actualUrl || '—'}; pending ${tg.pending ?? '—'}; секрет ${tg.secretConfigured ? 'задан' : 'НЕ задан'}; последняя ошибка: ${errNote}</div>`
    );
  }
  el.innerHTML = lines.join('');
}

async function loadAll() {
  const errorEl = document.getElementById('error');
  errorEl.textContent = '';
  document.body.classList.add('loading');

  try {
    const summary = await safeFetch(`${API_BASE}/summary?period=${currentPeriod}`);
    const timeseries = await safeFetch(`${API_BASE}/timeseries?period=${currentPeriod}`);
    const users = await safeFetch(`${API_BASE}/users?limit=5&period=${currentPeriod}`);
    const usersAllTime = await safeFetch(`${API_BASE}/users?limit=5&period=all`);
    const health = await safeFetch(`${API_BASE}/health`);
    const errorsResp = await safeFetch(`${API_BASE}/errors?period=${currentPeriod}&grouped=1`);

    if (!summary && !timeseries && !users && !health && !errorsResp) {
      errorEl.textContent = 'Ошибка: все API недоступны';
      document.body.classList.remove('loading');
      return;
    }

    typeLabels = summary?.typeLabels || {};

    const badge = document.getElementById('errorBadge');
    if (badge) {
      const n = health ? health.systemErrors : null;
      badge.innerHTML =
        n != null
          ? `<a href="#error-log" style="color:inherit;text-decoration:none;display:block">
       <div class="badge-label">Критические ошибки за 24h</div>
       <div class="badge-value">${fmtNumber(n)}</div>
     </a>`
          : '';
      badge.classList.toggle('has-errors', n != null && n > 0);
    }

    // Section 1: unfiltered (all-time)
    if (summary) {
      updateCards(summary);
    }
    if (usersAllTime && summary) {
      renderTopUsers(usersAllTime, summary, document.getElementById('leadersContainer'));
      renderByTypeLeaders(usersAllTime, summary, document.getElementById('leadersContainer'));
    }

    // Section 2: filtered
    if (summary) updateFilteredTotal(summary);

    if (timeseries) {
      renderClaimsChart(timeseries, currentPeriod);
      renderTypeChart(timeseries);
    }

    if (summary) updateFilteredStats(summary);

    if (users && summary) {
      renderTopUsers(users, summary, document.getElementById('filteredLeadersContainer'));
      renderByTypeLeaders(users, summary, document.getElementById('filteredLeadersContainer'));
    }

    const filteredHeading = document.getElementById('filteredLeadersHeading');
    if (filteredHeading)
      filteredHeading.textContent = `🏆 Топ пользователей · ${periodLabelShort(currentPeriod)}`;

    renderWorkerStatus(health);
    renderTelegramStatus(health);
    renderConfigStatus(health);
    renderServerStatus(health);

    errorGroupsCache = errorsResp;
    if (!errorUserInteracting) {
      if (errorView === 'grouped') {
        renderErrorGroups(errorGroupsCache?.groups || [], errorGroupsCache?.total || 0);
      } else {
        try {
          await showErrorFlat(
            errorFilters.type || '',
            errorFilters.result || '',
            errorFilters.detail || ''
          );
        } catch (e) {
          console.error('Error re-rendering flat log:', e);
        }
      }
    }

    const subEl = document.getElementById('pageSubtitle');
    if (subEl) subEl.textContent = `Метрики · ${periodLabel(currentPeriod)}`;

    const fresh = document.getElementById('dataFreshness');
    if (fresh) {
      fresh.textContent = new Date().toLocaleString('ru-RU');
    }

    document.title = 'Бессонница: метрики промокодов';
  } finally {
    forceNoCache = false;
    document.body.classList.remove('loading');
  }
}

document.getElementById('errorLogHeader').addEventListener('click', () => {
  errorLogCollapsed = !errorLogCollapsed;
  document.getElementById('errorLogHeader').classList.toggle('collapsed', errorLogCollapsed);
  document.getElementById('errorLogBody').classList.toggle('collapsed', errorLogCollapsed);
});

// Подробный статус сервера — сворачиваемый, по умолчанию свёрнут.
let serverStatusCollapsed = true;
document.getElementById('serverStatusHeader').addEventListener('click', () => {
  serverStatusCollapsed = !serverStatusCollapsed;
  document
    .getElementById('serverStatusHeader')
    .classList.toggle('collapsed', serverStatusCollapsed);
  document.getElementById('serverStatusBody').classList.toggle('collapsed', serverStatusCollapsed);
});

document.addEventListener('click', (e) => {
  if (e.target.id === 'scrollTopBtn') {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

window.addEventListener('scroll', () => {
  const btn = document.getElementById('scrollTopBtn');
  if (!btn) return;
  btn.classList.toggle('visible', window.scrollY > 300);
});

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (currentTheme === 'system') applyTheme('system');
});

for (const btn of document.querySelectorAll('.theme-btn')) {
  btn.addEventListener('click', () => {
    applyTheme(btn.dataset.theme);
    if (claimsChart) {
      claimsChart.destroy();
      claimsChart = null;
    }
    if (typeChart) {
      typeChart.destroy();
      typeChart = null;
    }
    loadAll();
  });
}

applyTheme(currentTheme);

for (const btn of document.querySelectorAll('#periodControls button[data-period]')) {
  if (btn.dataset.period === currentPeriod) btn.classList.add('active');
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('#periodControls button[data-period]')) {
      b.classList.remove('active');
    }
    btn.classList.add('active');
    currentPeriod = btn.dataset.period;
    history.replaceState(null, '', `?period=${currentPeriod}`);
    errorView = 'grouped';
    errorFilters = {};
    loadAll();
  });
}

const refreshBtn = document.getElementById('refreshBtn');
if (refreshBtn) {
  refreshBtn.addEventListener('click', () => {
    forceNoCache = true;
    loadAll();
  });
}

loadAll();

setInterval(() => {
  const fresh = document.getElementById('dataFreshness');
  if (!fresh) return;
  fresh.textContent = new Date().toLocaleString('ru-RU');
}, 10_000);

// Автообновление раз в час: ответы кэшируются на стороне воркера (15 мин),
// а частый опрос жёг лимит D1 free tier (5M rows read/сутки).
const REFRESH_MS = 3_600_000;

async function scheduleNext() {
  await loadAll();
  setTimeout(scheduleNext, REFRESH_MS);
}
setTimeout(scheduleNext, REFRESH_MS);
