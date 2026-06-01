/**
 * Dashboard frontend for Promocode Bot business metrics.
 * Fetches data from the Worker API (/api/metrics/*) and renders Chart.js visualizations.
 */

let currentPeriod = '7d';
let claimsChart = null;
let typeChart = null;

const API_BASE = '/api/metrics';

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function fmtNumber(n) {
  return n.toLocaleString();
}

function updateCards(summary) {
  document.getElementById('totalClaims').textContent = fmtNumber(summary.totalClaims);
  document.getElementById('uniqueUsers').textContent = fmtNumber(summary.uniqueUsers);
}

function renderClaimsChart(data) {
  const labels = data.map((p) => p.date);
  const ctx = document.getElementById('claimsChart').getContext('2d');

  if (claimsChart) claimsChart.destroy();

  claimsChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Percentage',
          data: data.map((p) => p.percentage),
          borderColor: '#58a6ff',
          backgroundColor: 'rgba(88, 166, 255, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        },
        {
          label: 'First Wave',
          data: data.map((p) => p.first_wave_price),
          borderColor: '#d29922',
          backgroundColor: 'rgba(210, 153, 34, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        },
        {
          label: 'Minimal',
          data: data.map((p) => p.minimal_price),
          borderColor: '#a371f7',
          backgroundColor: 'rgba(163, 113, 247, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        },
      ],
    },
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
  const totalPercentage = data.reduce((s, p) => s + p.percentage, 0);
  const totalFirstWave = data.reduce((s, p) => s + p.first_wave_price, 0);
  const totalMinimal = data.reduce((s, p) => s + p.minimal_price, 0);

  const ctx = document.getElementById('typeChart').getContext('2d');
  if (typeChart) typeChart.destroy();

  typeChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Percentage', 'First Wave Price', 'Minimal Price'],
      datasets: [
        {
          data: [totalPercentage, totalFirstWave, totalMinimal],
          backgroundColor: ['#58a6ff', '#d29922', '#a371f7'],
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

function renderTopUsers(response) {
  const tbody = document.getElementById('topUsersBody');
  tbody.innerHTML = '';

  if (response.top.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="4" style="color:#8b949e;text-align:center;padding:24px;">No data</td></tr>';
    return;
  }

  for (const u of response.top) {
    const tr = document.createElement('tr');
    const rankClass =
      u.rank === 1 ? 'gold' : u.rank === 2 ? 'silver' : u.rank === 3 ? 'bronze' : '';
    tr.innerHTML = `
      <td class="rank ${rankClass}">${u.rank}</td>
      <td>@${u.username || u.user_id}</td>
      <td>${fmtNumber(u.claims)}</td>
      <td>—</td>
    `;
    tbody.appendChild(tr);
  }
}

function renderByTypeLeaders(response) {
  const types = ['percentage', 'first_wave_price', 'minimal_price'];
  const ids = ['typePercentage', 'typeFirstWave', 'typeMinimal'];

  for (let i = 0; i < types.length; i++) {
    const box = document.getElementById(ids[i]);
    const leaders = response.by_type[types[i]] || [];
    let html = box.querySelector('h4').outerHTML;
    if (leaders.length === 0) {
      html += '<div class="leader" style="color:#484f58;">No data</div>';
    } else {
      for (const l of leaders) {
        html += `<div class="leader"><span class="name">@${l.username}</span> <span class="count">— ${fmtNumber(l.claims)} claims</span></div>`;
      }
    }
    box.innerHTML = html;
  }
}

function renderHealth(health) {
  document.getElementById('healthErrors').textContent = fmtNumber(
    health.agreemodErrors + health.spamTriggers + health.authFailures
  );
}

async function loadAll() {
  const errorEl = document.getElementById('error');
  errorEl.textContent = '';

  try {
    const [summary, timeseries, users, health] = await Promise.all([
      fetchJson(`${API_BASE}/summary?period=${currentPeriod}`),
      fetchJson(`${API_BASE}/timeseries?period=${currentPeriod}`),
      fetchJson(`${API_BASE}/users?limit=10&period=${currentPeriod}`),
      fetchJson(`${API_BASE}/health`),
    ]);

    updateCards(summary);
    renderClaimsChart(timeseries);
    renderTypeChart(timeseries);
    renderTopUsers(users);
    renderByTypeLeaders(users);
    renderHealth(health);
  } catch (e) {
    errorEl.textContent = `Error: ${e.message}`;
    console.error('Dashboard load error:', e);
  }
}

// Period switcher
for (const btn of document.querySelectorAll('.controls button[data-period]')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.controls button[data-period]')) {
      b.classList.remove('active');
    }
    btn.classList.add('active');
    currentPeriod = btn.dataset.period;
    loadData();
  });
}

// Initial load + auto-refresh
loadAll();
setInterval(loadAll, 30_000);
