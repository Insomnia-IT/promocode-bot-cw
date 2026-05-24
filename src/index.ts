import { Bot, webhookCallback } from 'grammy';
import { loadConfig } from './config';
import { Database } from './db';
import { AgreemodClient } from './agreemod';
import { registerHandlers } from './handlers';

/**
 * Точка входа Cloudflare Worker.
 *
 * Инициализирует бота, базу данных, конфигурацию,
 * загружает hardcoded-списки и настраивает webhook.
 */

export default {
  async fetch(
    request: Request,
    env: Record<string, string | undefined>,
    ctx: ExecutionContext
  ): Promise<Response> {
    // Инициализация (ленивая, выполняется раз в жизни Worker)
    const config = loadConfig(env);

    const db = new Database(env.DB as unknown as D1Database);
    await db.init();

    const agreemod = new AgreemodClient(
      config.agreemodUrl,
      config.agreemodLogin,
      config.agreemodPassword
    );

    const bot = new Bot(config.botToken);

    registerHandlers(bot, config, db, agreemod);

    // Проверка webhook secret
    const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (secret !== config.webhookSecret) {
      return new Response('Forbidden', { status: 403 });
    }

    const handleUpdate = webhookCallback(bot, 'cloudflare-mod');

    return handleUpdate(request);
  },
};
