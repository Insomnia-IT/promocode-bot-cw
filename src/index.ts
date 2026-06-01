import { Bot, GrammyError, HttpError, webhookCallback } from 'grammy';
import { AgreemodClient } from './agreemod';
import { loadConfig } from './config';
import { Database } from './db';
import { registerHandlers } from './handlers';

/**
 * Точка входа Cloudflare Worker.
 *
 * Инициализирует бота, базу данных, конфигурацию,
 * загружает hardcoded-списки из .txt файлов (вшиваются в бандл при сборке)
 * и настраивает webhook.
 */

import hrListRaw from '../hardcoded/hardcoded_hr.txt' with { type: 'text' };
// Hardcoded-списки никнеймов — вшиваются в JS-бандл wrangler/esbuild при сборке.
// Файлы .txt находятся в .gitignore (чувствительные данные).
// Перед деплоем скопируйте .txt.template → .txt и заполните никнеймами.
import orgListRaw from '../hardcoded/hardcoded_org.txt' with { type: 'text' };
import volunteerListRaw from '../hardcoded/hardcoded_volunteer.txt' with { type: 'text' };

// Публичная конфигурация приложения (лимиты, кнопки, настройки)
import appConfigJson from '../app.config';

/** Парсит многострочный raw-текст никнеймов в массив */
function parseHardcodedList(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim().replace(/^@/, ''))
    .filter((line) => line.length > 0)
    .map((line) => line.toLowerCase());
}

/** Флаг: схема БД уже инициализирована для текущего изолята */
let dbInitialized = false;

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    try {
      const config = loadConfig(
        env as unknown as Record<string, string | undefined>,
        appConfigJson,
        {
          orgList: parseHardcodedList(orgListRaw),
          hrList: parseHardcodedList(hrListRaw),
          volunteerList: parseHardcodedList(volunteerListRaw),
        }
      );

      const dbBinding = env.DB;
      if (!dbBinding) throw new Error('DB binding not configured');
      const db = new Database(dbBinding);
      if (!dbInitialized) {
        await db.init();
        dbInitialized = true;
      }

      const agreemod = new AgreemodClient(
        config.agreemodUrl,
        config.agreemodLogin,
        config.agreemodPassword
      );

      const bot = new Bot(config.botToken);

      registerHandlers(bot, config, db, agreemod);

      bot.catch((err) => {
        const e = err.error;
        const userId = err.ctx?.from?.id;
        const username = err.ctx?.from?.username;

        if (e instanceof GrammyError) {
          if (e.error_code === 403) {
            console.warn(
              JSON.stringify({
                event: 'bot_blocked',
                userId,
                username,
                method: e.method,
                description: e.description,
              })
            );
            return;
          }

          console.error(
            JSON.stringify({
              event: 'telegram_api_error',
              userId,
              username,
              code: e.error_code,
              method: e.method,
              description: e.description,
            })
          );
          return;
        }

        if (e instanceof HttpError) {
          console.error(
            JSON.stringify({
              event: 'telegram_http_error',
              userId,
              username,
              error: String(e.error),
            })
          );
          return;
        }

        console.error(
          JSON.stringify({
            event: 'unhandled_middleware_error',
            userId,
            username,
            error: e instanceof Error ? e.message : String(e),
          })
        );
      });

      const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
      if (secret !== config.webhookSecret) {
        return new Response('Forbidden', { status: 403 });
      }

      const handleUpdate = webhookCallback(bot, 'cloudflare-mod');

      return handleUpdate(request);
    } catch (e) {
      console.error(
        JSON.stringify({
          event: 'unhandled_error',
          error: e instanceof Error ? e.message : String(e),
        })
      );
      return new Response(JSON.stringify({ error: 'Internal server error' }), { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;


