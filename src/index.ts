import { Bot, webhookCallback } from 'grammy';
import { AgreemodClient } from './agreemod';
import { MetricsApi } from './api';
import { loadConfig } from './config';
import { Database } from './db';
import { FileProcessor } from './file-processor';
import { registerHandlers } from './handlers';
import type { CustomContext } from './handlers';
import { authenticateUser } from './logic';
import type { ParseResult } from './logic';
import { MetricsService } from './metrics';
import { TEXTS } from './texts';

export { FileProcessor };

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

/**
 * Module-level кэш MetricsService.
 *
 * Обновляется на каждом запросе через setCtx(), чтобы handlers,
 * зарегистрированные один раз при первом запросе, использовали
 * актуальный ExecutionContext на последующих запросах.
 */
let cachedMetrics: MetricsService | null = null;

/**
 * Кэш grammY-обработчика на уровне модуля.
 *
 * Bot создаётся, handlers регистрируются и webhookCallback создаётся
 * только один раз — при первом запросе после холодного старта.
 * Это предотвращает CPU timeout на повторных запросах (бесплатный план:
 * 10ms CPU, grammY init часто превышает этот лимит).
 *
 * API-запросы и загрузки файлов не инициируют grammY вообще.
 */
let cachedBotHandler: ((request: Request) => Response | Promise<Response>) | null = null;

/**
 * Отправляет сообщение в Telegram через raw API (без grammY).
 * Используется внутри waitUntil для отправки ответов на загрузку файлов.
 */
async function sendTelegramMessage(
  chatId: number,
  text: string,
  botToken: string,
  replyMarkup?: Record<string, unknown>
): Promise<void> {
  const body: Record<string, unknown> = { chat_id: chatId, text };
  if (replyMarkup) body.reply_markup = replyMarkup;
  await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});
}

export default {
  /**
   * Обрабатывает HTTP-запросы (Telegram webhook + API дашборда).
   *
   * Порядок:
   * 1. Загрузка конфига + инициализация зависимостей
   * 2. API-запросы (/api/) — без grammY
   * 3. Инициализация схемы БД (однократно)
   * 4. Загрузка файлов — quick-ack (200 OK) + waitUntil + DO
   * 5. Telegram-команды — grammY (ленивая инициализация, кэш)
   */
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

      // MetricsService: обновляем ctx на каждом запросе, чтобы
      // закешированные handlers видели актуальный ExecutionContext
      if (!cachedMetrics) {
        cachedMetrics = new MetricsService(dbBinding, _ctx);
      } else {
        cachedMetrics.setCtx(_ctx);
      }
      const metrics = cachedMetrics as MetricsService;

      // API-эндпоинты для дашборда (после db — нужен для codesRemaining + dynamic types)
      const url = new URL(request.url);

      // Health-check endpoint (без зависимостей, всегда отвечает сразу)
      if (url.pathname === '/health') {
        return new Response(JSON.stringify({ status: 'ok', timestamp: Date.now() }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname.startsWith('/api/')) {
        const api = new MetricsApi(config, dbBinding);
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

      // Проверка webhook secret
      const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
      if (config.webhookSecret && secret !== config.webhookSecret) {
        return new Response('Forbidden', { status: 403 });
      }

      // Quick-ack: файлы акаем сразу (200), Telegram не ставит в retry-очередь.
      // Обработка файла — асинхронно, через Durable Object (который имеет 30s CPU).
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
          const chatId = (chat.id as number) ?? 0;

          // ⏳ сразу — админ видит что файл принят
          await sendTelegramMessage(chatId, '⏳ Обрабатываю файл...', config.botToken);

          _ctx.waitUntil(
            (async () => {
              try {
                const username = (from.username as string) ?? '';
                const fullName =
                  [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || username;
                const userId = (from.id as number) ?? 0;

                // Аутентификация (без grammY)
                const auth = await authenticateUser(
                  username,
                  fullName,
                  userId,
                  config,
                  agreemod,
                  metrics
                );
                if (!auth.person) {
                  await sendTelegramMessage(
                    chatId,
                    auth.errorText ?? TEXTS.notAllowed,
                    config.botToken
                  );
                  return;
                }
                if (!config.admins.includes(auth.person.username.toLowerCase())) {
                  await sendTelegramMessage(chatId, TEXTS.notAllowed, config.botToken);
                  return;
                }

                await db.upsertUser(
                  auth.person.userId,
                  auth.person.username,
                  auth.person.name,
                  auth.person.role
                );
                metrics?.command(userId, auth.person.role, ':file', auth.person.username);

                // Скачиваем файл через Telegram API (I/O)
                const fileResp = await fetch(
                  `https://api.telegram.org/bot${config.botToken}/getFile`,
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ file_id: doc.file_id as string }),
                  }
                ).then(
                  (r) => r.json() as Promise<{ ok: boolean; result?: { file_path?: string } }>
                );
                if (!fileResp.ok || !fileResp.result?.file_path) {
                  await sendTelegramMessage(
                    chatId,
                    '❌ Не удалось получить путь файла',
                    config.botToken
                  );
                  return;
                }
                const fileUrl = `https://api.telegram.org/file/bot${config.botToken}/${fileResp.result.file_path}`;
                const fileBody = await fetch(fileUrl);
                if (!fileBody.ok) {
                  await sendTelegramMessage(
                    chatId,
                    `❌ Ошибка скачивания: ${fileBody.status}`,
                    config.botToken
                  );
                  return;
                }
                const buffer = await fileBody.arrayBuffer();

                // Проверяем, нет ли уже pending-загрузки
                const existingPending = await db.getPendingCount();
                if (existingPending > 0) {
                  const meta = await db.getPendingMetadata();
                  const keyboard = {
                    inline_keyboard: config.discountTypes.map((dt) => [
                      { text: dt.discountName, callback_data: `confirm_type:${dt.id}` },
                    ]),
                  };
                  keyboard.inline_keyboard.push([
                    { text: '🚫 Отмена', callback_data: 'cancel_pending' },
                  ]);
                  await sendTelegramMessage(
                    chatId,
                    TEXTS.pendingBlocked(
                      meta?.count ?? existingPending,
                      meta?.rawValue ?? null,
                      meta?.category ?? null
                    ),
                    config.botToken,
                    keyboard
                  );
                  return;
                }

                // Отправляем буфер в DO для парсинга (DO имеет 30s CPU budget)
                const doId = env.FILE_PROCESSOR.idFromName('file-processor');
                const doStub = env.FILE_PROCESSOR.get(doId);
                const doResponse = await doStub.fetch('https://do/', {
                  method: 'POST',
                  body: buffer,
                  headers: {
                    'X-Mime-Type': (doc.mime_type as string) ?? '',
                    'X-File-Name': (doc.file_name as string) ?? '',
                  },
                });
                const parseResult: ParseResult = await doResponse.json();

                // Cохраняем в pending_code (I/O)
                await db.clearPendingCodes();
                await db.insertPendingCodes(parseResult.rows);

                // Отвечаем админу с предложением выбрать тип (I/O)
                const meta = await db.getPendingMetadata();
                const keyboard = {
                  inline_keyboard: config.discountTypes.map((dt) => [
                    { text: dt.discountName, callback_data: `confirm_type:${dt.id}` },
                  ]),
                };
                keyboard.inline_keyboard.push([
                  { text: '🚫 Отмена', callback_data: 'cancel_pending' },
                ]);
                const replyText = TEXTS.pendingTypeSelection(
                  meta?.count ?? parseResult.rows.length,
                  meta?.rawValue ?? null,
                  meta?.category ?? null
                );
                await sendTelegramMessage(chatId, replyText, config.botToken, keyboard);
              } catch (e) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                console.error(JSON.stringify({ event: 'quick_ack_error', error: errorMsg }));
                await sendTelegramMessage(chatId, `❌ Ошибка: ${errorMsg}`, config.botToken).catch(
                  () => {}
                );
              }
            })()
          );
          return new Response('OK');
        }
      }

      // Ленивая инициализация Bot + handlers + webhookCallback (кэшируется в модуле)
      if (!cachedBotHandler) {
        const bot = new Bot<CustomContext>(config.botToken);
        registerHandlers(bot, config, db, agreemod, metrics);
        cachedBotHandler = webhookCallback(bot, 'cloudflare-mod');
      }

      return Promise.resolve(cachedBotHandler(request)).catch((err: unknown) => {
        console.error(
          JSON.stringify({
            event: 'webhook_rejected',
            error: err instanceof Error ? err.message : String(err),
          })
        );
        return new Response('OK');
      });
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

  /**
   * Keep-warm: cron-триггер каждую минуту.
   *
   * Поддерживает изолят Worker "тёплым", чтобы избежать CPU timeout
   * на холодном старте (бесплатный план: 10ms CPU, grammY init часто
   * превышает этот лимит).
   *
   * Ping БД предотвращает закрытие D1-соединения и удерживает
   * module-level кэш (cachedBotHandler, dbInitialized) активным.
   */
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    try {
      if (env.DB) {
        await env.DB.prepare('SELECT 1').all();
      }
    } catch (e) {
      console.error(JSON.stringify({ event: 'keep_warm_error', error: String(e) }));
    }
  },
} satisfies ExportedHandler<Env>;
