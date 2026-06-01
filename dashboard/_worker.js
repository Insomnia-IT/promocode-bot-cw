/**
 * Pages Functions proxy for Insomnia Promocode Bot dashboard.
 *
 * Проксирует запросы /api/metrics/* на Worker с метриками,
 * статические файлы (index.html, app.js) отдаёт через env.ASSETS.
 *
 * API_BASE задаётся в переменной окружения Pages Dashboard.
 * Не хардкодить URL Worker в этом файле.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/metrics')) {
      const apiBase = env.API_BASE;
      if (!apiBase) {
        return new Response('API_BASE not configured', { status: 500 });
      }
      const target = new URL(url.pathname + url.search, apiBase);
      return fetch(target, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      });
    }

    return env.ASSETS.fetch(request);
  },
};
