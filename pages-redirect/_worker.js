/**
 * Cloudflare Pages redirect worker для старого дашборда.
 *
 * Старый Pages-проект insomnia-giver-bot-dashboard (insomnia-giver-bot-dashboard.pages.dev)
 * после cutover на Workers static assets (AD-009) отдаёт 301 на новый адрес,
 * сохраняя path и query, чтобы не ломать закладки.
 *
 * Деплой: npx wrangler pages deploy pages-redirect --project-name insomnia-giver-bot-dashboard
 */

const TARGET = 'https://insomnia-giver-bot-dashboard.genkush.workers.dev';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = TARGET + url.pathname + url.search;
    return Response.redirect(target, 301);
  },
};
