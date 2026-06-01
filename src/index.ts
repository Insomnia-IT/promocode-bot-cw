import { Bot, webhookCallback } from 'grammy';
import { AgreemodClient } from './agreemod';
import { MetricsApi } from './api';
import { loadConfig } from './config';
import { Database } from './db';
import { processFileUpload, registerHandlers } from './handlers';
import { authenticateUser } from './logic';
import { MetricsService } from './metrics';

/**
 * Точка входа Cloudflare Worker.
 *
 * Инициализирует бота, базу данных, конфигурацию,
 * загружает hardcoded-списки из .txt файлов (вшиваются в бандл при сборке)
 * и настраивает webhook.
 *
 * API-эндпоинты для дашборда:
 *   GET /api/metrics/summary    — сводка
 *   GET /api/metrics/timeseries — claims по дням
 *   GET /api/metrics/users      — топ пользователей
 *   GET /api/metrics/health     — здоровье бота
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

      const metrics = new MetricsService(env.ANALYTICS);

      const dbBinding = env.DB;
      if (!dbBinding) throw new Error('DB binding not configured');
      const db = new Database(dbBinding);

      // API-эндпоинты для дашборда (после db — нужен для codesRemaining + dynamic types)
      const url = new URL(request.url);
      if (url.pathname.startsWith('/api/')) {
        const api = new MetricsApi(config, metrics, dbBinding);
        return api.handle(request);
      }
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

      registerHandlers(bot, config, db, agreemod, metrics);

      // Проверка webhook secret
      const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
      if (secret !== config.webhookSecret) {
        return new Response('Forbidden', { status: 403 });
      }

      // Quick-ack: файлы акаем сразу (200), Telegram не ставит в retry-очередь.
      // Обработка файла — асинхронно, без grammY, через raw Telegram API.
      const peek = (await request
        .clone()
        .json()
        .catch(() => null)) as Record<string, unknown> | null;
      if (peek?.message && typeof peek.message === 'object') {
        const msg = peek.message as Record<string, unknown>;
        if (msg.document) {
          const doc = msg.document as Record<string, unknown>;
          const chat = (msg.chat as Record<string, unknown>) ?? {};
          const from = (msg.from as Record<string, unknown>) ?? {};
          _ctx.waitUntil(
            (async () => {
              // Аутентификация (без grammY)
              const username = (from.username as string) ?? '';
              const fullName =
                [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || username;
              const userId = (from.id as number) ?? 0;
              const auth = await authenticateUser(
                username,
                fullName,
                userId,
                config,
                agreemod,
                metrics
              );
              if (!auth.person || !config.admins.includes(auth.person.username)) return;

              await db.upsertUser(auth.person.userId, auth.person.username, auth.person.name);
              metrics?.command(userId, auth.person.role, ':file');

              await processFileUpload(
                doc.file_id as string,
                (doc.mime_type as string) ?? '',
                (doc.file_name as string) ?? '',
                (chat.id as number) ?? userId,
                config.botToken,
                auth.person,
                config,
                db,
                metrics
              );
            })()
          );
          return new Response('OK');
        }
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
