import { Bot, webhookCallback } from 'grammy';
import { AgreemodClient } from './agreemod';
import { loadConfig } from './config';
import type { AppConfig } from './config';
import { Database } from './db';
import { FileProcessor } from './file-processor';
import { registerHandlers } from './handlers';
import type { CustomContext } from './handlers';
import { authenticateUser } from './logic';
import type { ParseResult } from './logic';
import { MetricsService } from './metrics';
import { evaluateTelegramState } from './telegram-health';
import { TEXTS } from './texts';

export { FileProcessor };

/**
 * Точка входа Cloudflare Worker.
 *
 * Инициализирует бота, базу данных, конфигурацию,
 * загружает hardcoded-списки из .txt файлов (вшиваются в бандл при сборке)
 * и настраивает webhook.
 *
 * Health-эндпоинты (без зависимостей, отвечают сразу):
 *   GET /health          — статус воркера
 *   GET /health/telegram — состояние webhook Telegram (кэш 5 мин)
 *   GET /health/config   — публичная конфигурация бота (кэш 5 мин)
 *   GET /api/config      — бизнес-конфиг для дашборда (типы, лимиты; без кэша)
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
 * Кэш health-эндпоинтов на уровне изолята (TTL 5 мин).
 *
 * /health/telegram и /health/config дёргаются дашбордом, а крон раз в минуту
 * греет изолят. Кэш не даёт бить в Telegram getWebhookInfo и Agreemod
 * чаще раза в 5 минут. Хранит значение + время следующего обновления.
 */
const HEALTH_TTL_MS = 5 * 60 * 1000;
let telegramHealthCache: { at: number; data: unknown } | null = null;
let configHealthCache: { at: number; data: unknown } | null = null;

/** Возвращает JSON-ответ с заголовком Content-Type. */
function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Состояние webhook Telegram (кэш 5 мин на изоляте).
 *
 * Сверяет фактический webhook (getWebhookInfo): отдаёт actualUrl, pending и
 * последнюю ошибку. secretConfigured закрывает слепое пятно: пустой WEBHOOK_SECRET
 * отключает проверку секрета в fetch, и такой бот уязвим — это должно быть видно
 * явно. Собственный URL воркер не хранит и не сверяет (AD-017): «webhook смотрит
 * не туда» проявляется как отсутствие свежих апдейтов (lastSuccess стареет).
 */
async function getTelegramHealth(config: AppConfig, db: Database): Promise<unknown> {
  const now = Date.now();
  if (telegramHealthCache && now - telegramHealthCache.at < HEALTH_TTL_MS) {
    return telegramHealthCache.data;
  }

  const result: Record<string, unknown> = {
    status: 'unknown',
    reason: '',
    actualUrl: '',
    pending: null,
    lastError: '',
    lastErrorAgeMin: null,
    lastSuccess: null,
    secretConfigured: !!config.webhookSecret,
  };

  if (!config.botToken) {
    result.reason = 'BOT_TOKEN не задан';
    telegramHealthCache = { at: now, data: result };
    return result;
  }

  let lastErrorDate: number | undefined;
  try {
    const resp = await fetch(`https://api.telegram.org/bot${config.botToken}/getWebhookInfo`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = (await resp.json()) as {
      ok: boolean;
      result?: {
        url?: string;
        pending_update_count?: number;
        last_error_message?: string;
        last_error_date?: number;
      };
    };
    const info = body.result ?? {};
    const actualUrl = info.url ?? '';
    const pending = info.pending_update_count ?? 0;
    const lastError = info.last_error_message ?? '';
    lastErrorDate = info.last_error_date;
    const lastErrorAgeMin =
      lastErrorDate && lastError ? Math.round((now / 1000 - lastErrorDate) / 60) : null;

    result.actualUrl = actualUrl;
    result.pending = pending;
    result.lastError = lastError;
    result.lastErrorAgeMin = lastErrorAgeMin;
  } catch (e) {
    // Воркер не смог связаться с Telegram API — это не «состояние webhook»,
    // а недоступность самого эндпоинта.Помечаем unreachable.
    result.status = 'unreachable';
    result.reason = e instanceof Error ? e.message : String(e);
    telegramHealthCache = { at: now, data: result };
    return result;
  }

  // Последний реально обработанный апдейт (любая запись в log_event).
  // Факт: если успех новее last_error_date — доставка восстановилась.
  let lastSuccess: string | null = null;
  let lastSuccessUnix: number | null = null;
  lastSuccess = await db.getLastEventDate();
  if (lastSuccess) {
    // created_dt теперь в ISO (с 'Z'); старые записи могли быть "YYYY-MM-DD HH:MM:SS".
    // Парсим оба формата, не добавляя 'Z' к уже ISO-строке (иначе "...ZZ" → NaN).
    const iso = lastSuccess.includes('T') ? lastSuccess : `${lastSuccess.replace(' ', 'T')}Z`;
    const parsed = Date.parse(iso);
    lastSuccessUnix = Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
  }
  result.lastSuccess = lastSuccess;

  const secretConfigured = !!config.webhookSecret;
  const pending = Number(result.pending ?? 0);
  const lastError = String(result.lastError ?? '');
  const ageMin = result.lastErrorAgeMin;

  const state = evaluateTelegramState({
    secretConfigured,
    pending,
    lastError,
    lastErrorDate,
    lastSuccessUnix,
  });
  // lastErrorAgeMin добавляем к причине для error-состояний с ошибкой.
  let reason = state.reason;
  if (state.status === 'error' && lastError && ageMin != null && reason === lastError) {
    reason = `${lastError}, ${ageMin} мин назад`;
  }
  result.status = state.status;
  result.reason = reason;

  telegramHealthCache = { at: now, data: result };
  return result;
}

/**
 * Публичная бизнес-конфигурация (без секретов и без сетевых проб).
 *
 * Единый источник для двух потребителей:
 * - GET /api/config — данные для дашборда (типы, лимиты, режим);
 * - /health/config — health-плашка (статус + Agreemod-проба).
 */
function buildPublicConfig(config: AppConfig) {
  return {
    mode: config.useAgreemod ? 'Agreemod' : 'Hardcoded',
    currentYear: config.currentYear,
    discountTypes: config.discountTypes,
    limits: config.limits,
    statuses: {
      org: config.orgStatuses,
      volunteer: config.volunteerStatuses,
    },
    lists: {
      org: config.orgList.length,
      hr: config.hrList.length,
      volunteer: config.volunteerList.length,
    },
  };
}

/**
 * Публичная конфигурация бота для дашборда (кэш 5 мин).
 *
 * Безопасное подмножество /showconfig: режим, Agreemod URL и статус,
 * текущий год, размеры hardcoded-списков (числами). Без секретов и метрик.
 */
async function getConfigHealth(config: AppConfig): Promise<unknown> {
  const now = Date.now();
  if (configHealthCache && now - configHealthCache.at < HEALTH_TTL_MS) {
    return configHealthCache.data;
  }

  let agreemodStatus = '—';
  if (config.agreemodUrl) {
    const agreemod = new AgreemodClient(
      config.agreemodUrl,
      config.agreemodLogin,
      config.agreemodPassword
    );
    try {
      const health = await agreemod.checkConnection();
      agreemodStatus = health.status;
    } catch (e) {
      agreemodStatus = e instanceof Error ? e.message : String(e);
    }
  }

  const result = {
    status: 'ok',
    ...buildPublicConfig(config),
    agreemodUrl: config.agreemodUrl || '',
    agreemodStatus,
  };

  configHealthCache = { at: now, data: result };
  return result;
}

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
   * 3. Загрузка файлов — quick-ack (200 OK) + waitUntil + DO
   * 4. Telegram-команды — grammY (ленивая инициализация, кэш)
   *
   * Схема БД не инициализируется в рантайме — она описана в миграциях
   * (migrations/*.sql) и применяется при деплое (ADR AD-013).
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

      // Health-эндпоинты (без зависимостей, отвечают сразу)
      const url = new URL(request.url);

      if (url.pathname === '/health') {
        return new Response(JSON.stringify({ status: 'ok', timestamp: Date.now() }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === '/health/telegram') {
        return jsonResponse(await getTelegramHealth(config, db));
      }

      if (url.pathname === '/health/config') {
        return jsonResponse(await getConfigHealth(config));
      }

      // Публичный бизнес-конфиг для дашборда (без секретов, без Agreemod-пробы).
      if (url.pathname === '/api/config') {
        return jsonResponse(buildPublicConfig(config));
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
   * module-level кэш (cachedBotHandler) активным.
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
