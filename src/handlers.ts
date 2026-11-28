import { type Bot, type Context, InlineKeyboard, InputFile } from 'grammy';
import type { AgreemodClient } from './agreemod';
import type { AppConfig } from './config';
import type { Database } from './db';
import {
  authenticateUser,
  buildConfigText,
  buildMetricsText,
  buildStatCsv,
  buildStatText,
  canClaim,
  getAvailableDiscountTypes,
  issueCode,
} from './logic';
import { MetricEvent, type MetricsService } from './metrics';
import { TEXTS } from './texts';
import type { Person } from './types';

/** Расширенный контекст grammY с полем person */
export interface CustomContext extends Context {
  person?: Person;
}

/** Извлекает Person из grammY-контекста (установлен в auth middleware) */
function getPerson(ctx: CustomContext): Person | undefined {
  return ctx.person;
}

/**
 * Anti-spam: in-memory Map (сбрасывается при холодном старте Worker).
 *
 * SAFETY: окно 0.5с безопасно для module-level Map, потому что два запроса от
 * одного пользователя с таким интервалом всегда попадают в один изолят Worker.
 * Cloudflare не убивает и не пересоздаёт изоляты быстрее чем за секунды.
 *
 * Назначение: защита от случайного двойного нажатия кнопок, не от DDoS.
 * Очистка записей старше 10 секунд: ленивая — каждые N запросов,
 * чтобы избежать O(n) на каждый запрос при 10k+ пользователях.
 */
const lastRequestTime = new Map<number, number>();
let antiSpamCleanupCounter = 0;

/**
 * Собирает и регистрирует все обработчики команд и сообщений на bot.
 *
 * @param bot — экземпляр grammY Bot с типом CustomContext
 * @param config — конфигурация приложения (лимиты, discountTypes, admins)
 * @param db — экземпляр Database для D1-запросов
 * @param agreemod — клиент Agreemod API для аутентификации
 * @param metrics — опциональный сервис метрик (Analytics Engine)
 */
export function registerHandlers(
  bot: Bot<CustomContext>,
  config: AppConfig,
  db: Database,
  agreemod: AgreemodClient,
  metrics?: MetricsService
): void {
  // --- Антиспам-обёртка ---
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) return next();

    // Callback-запросы (кнопки) идемпотентны — не блокируем антиспамом
    if (ctx.callbackQuery) return next();

    const now = Date.now();
    // Ленивая очистка записей старше 10 секунд (каждые 100 запросов)
    antiSpamCleanupCounter++;
    if (antiSpamCleanupCounter % 100 === 0) {
      const cutoff = now - 10_000;
      for (const [id, time] of lastRequestTime) {
        if (time < cutoff) lastRequestTime.delete(id);
      }
    }

    const last = lastRequestTime.get(userId);
    if (last && now - last < config.requestLimitSeconds * 1000) {
      metrics?.spam(userId);
      await ctx.reply(TEXTS.doNotSpam);
      return;
    }
    lastRequestTime.set(userId, now);
    return next();
  });

  // --- Middleware: аутентификация и логирование ---
  bot.use(async (ctx, next) => {
    if (!ctx.from) return;

    const username = ctx.from.username?.toLowerCase() ?? '';
    const fullName =
      [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || username || '';

    const result = await authenticateUser(
      username,
      fullName,
      ctx.from.id,
      config,
      agreemod,
      metrics
    );

    if (result.errorText) {
      await ctx.reply(result.errorText);
      return;
    }

    // Сохраняем/обновляем пользователя в БД
    const person = result.person as Person;
    await db.upsertUser(person.userId, person.username, person.name, person.role);

    // Прокидываем person в контекст
    ctx.person = person;

    // Метрика: отслеживаем команду
    const command = ctx.message?.text?.split(' ')[0] ?? ctx.callbackQuery?.data ?? '';
    if (command) {
      metrics?.command(person.userId, person.role, command, person.username);
    }

    return next();
  });

  // --- Клавиатура для выбора типа из pending ---
  function buildPendingKeyboard(cfg: AppConfig): InlineKeyboard {
    const kb = new InlineKeyboard();
    for (const dt of cfg.discountTypes) {
      kb.text(dt.discountName, `confirm_type:${dt.id}`).row();
    }
    kb.text('🚫 Отмена', 'cancel_pending');
    return kb;
  }

  // --- confirm_type:X — подтверждение типа скидки для pending-набора ---
  // Должен быть ДО pending guard, чтобы не блокироваться
  bot.callbackQuery(/^confirm_type:(.+)/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.answerCallbackQuery({ text: TEXTS.notAllowed });
      return;
    }

    await ctx.answerCallbackQuery().catch(() => {});

    const typeId = ctx.match[1];
    if (!typeId) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const dt = config.discountTypes.find((t) => t.id === typeId);
    if (!dt) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const pendingCount = await db.getPendingCount();
    if (pendingCount === 0) {
      await ctx.editMessageText('Нет ожидающих загрузки промокодов.');
      return;
    }

    const isFixed = dt.category === 'fixed';
    const { added, archived } = await db.confirmPendingCodes(typeId, person.userId, isFixed);

    await ctx.editMessageText(TEXTS.codesAdded(added, dt.discountName, archived));
  });

  // --- cancel_pending — отмена pending-загрузки ---
  // Должен быть ДО pending guard, чтобы не блокироваться
  bot.callbackQuery('cancel_pending', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.answerCallbackQuery({ text: TEXTS.notAllowed });
      return;
    }

    await ctx.answerCallbackQuery().catch(() => {});
    await db.clearPendingCodes();
    await ctx.editMessageText(TEXTS.uploadCancelled);
  });

  // --- Pending guard: блокирует ВСЕ команды, пока есть pending-загрузка ---
  // Должен быть после confirm_type/cancel_pending callbacks, но до всех команд
  // Пропускает confirm_type и cancel_pending (их callback data не блокируется)
  bot.use(async (ctx, next) => {
    const person = getPerson(ctx);
    if (!person) return next();
    if (!config.admins.includes(person.username.toLowerCase())) return next();

    const pendingCount = await db.getPendingCount();
    if (pendingCount === 0) return next();

    const meta = await db.getPendingMetadata();
    if (!meta) return next();

    // Пропускаем confirm_type и cancel_pending — их обрабатывают callback handlers выше
    if (ctx.callbackQuery?.data) {
      if (
        ctx.callbackQuery.data.startsWith('confirm_type:') ||
        ctx.callbackQuery.data === 'cancel_pending'
      ) {
        return next();
      }
      // Остальные callback data — блокируем без сообщения
      return ctx.answerCallbackQuery();
    }

    // Блокируем команды — отправляем клавиатуру выбора типа
    await ctx.reply(TEXTS.pendingBlocked(meta.count, meta.rawValue, meta.category), {
      reply_markup: buildPendingKeyboard(config),
    });
  });

  // --- /start ---
  bot.command('start', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.reply(TEXTS.start(person.name));
  });

  // --- /help ---
  bot.command('help', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    const isAdmin = config.admins.includes(person.username.toLowerCase());
    await ctx.reply(TEXTS.help(person.name, isAdmin));
  });

  // --- /claim ---
  bot.command('claim', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;

    const available = getAvailableDiscountTypes(person, config);

    if (available.length === 0) {
      await ctx.reply(TEXTS.noAvailableTypes);
      return;
    }

    const keyboard = new InlineKeyboard();
    for (const { type, buttonText } of available) {
      keyboard.text(buttonText, `claim:${type}`).row();
    }

    await ctx.reply(TEXTS.chooseDiscountType, { reply_markup: keyboard });
  });

  // --- /showconfig — только админы ---
  bot.command('showconfig', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    await ctx.reply(
      await buildConfigText(config, agreemod, metrics, person.userId, person.username)
    );
  });

  // --- /archive — только админы ---
  bot.command('archive', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const fixedIds = config.discountTypes
      .filter((dt) => dt.category === 'fixed')
      .map((dt) => dt.id);

    if (fixedIds.length === 0) {
      await ctx.reply(TEXTS.archiveNothing);
      return;
    }

    const count = await db.archiveFixedTypes(fixedIds);
    if (count === 0) {
      await ctx.reply(TEXTS.archiveNothing);
      return;
    }

    await ctx.reply(TEXTS.archiveComplete(count));
  });

  // --- Обработка inline-кнопок (выбор типа скидки) ---
  bot.callbackQuery(/^claim:(.+)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;

    await ctx.answerCallbackQuery();

    const typeId = ctx.match[1];
    if (!typeId) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const dt = config.discountTypes.find((t) => t.id === typeId);
    if (!dt) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    await ctx.editMessageText(TEXTS.selectedDiscount(dt.discountName));

    // Админ имеет безлимит всегда
    const isAdmin = config.admins.includes(person.username.toLowerCase());
    const allowed = isAdmin || (await canClaim(person, typeId, config, db));

    if (!allowed) {
      metrics?.claim(person.userId, person.role, typeId, 'limit_exceeded', person.username);
      await ctx.reply(TEXTS.limitExceeded);
      return;
    }

    const code = await issueCode(person, typeId, config, db);
    if (!code) {
      metrics?.claim(person.userId, person.role, typeId, 'no_codes', person.username);
      await ctx.reply(TEXTS.noCodesLeft);
      return;
    }

    metrics?.claim(person.userId, person.role, typeId, 'success', person.username);
    await ctx.reply(TEXTS.codeIssued(code));
  });

  // --- /stat — только админы: выгрузка статистики выдачи в CSV ---
  bot.command('stat', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const stats = await db.getClaimStats();
    if (stats.length === 0) {
      await ctx.reply(TEXTS.statCsvEmpty);
      return;
    }

    const csv = buildStatCsv(stats, config);
    const date = new Date().toISOString().slice(0, 10);
    const file = new InputFile(Buffer.from(csv, 'utf8'), `promocode_usage-${date}.csv`);
    await ctx.replyWithDocument(file);
  });

  // --- /stat_text — только админы: текстовая статистика ---
  bot.command('stat_text', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const messages = await buildStatText(db, config);
    for (const text of messages) {
      await ctx.reply(`\`\`\`\n${text}\n\`\`\``, { parse_mode: 'MarkdownV2' });
    }
  });

  // --- /metrics — только админы ---
  bot.command('metrics', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const text = await buildMetricsText(db, config);
    await ctx.reply(text, { parse_mode: 'MarkdownV2' });
  });

  // --- Обработка нераспознанных callback query (устаревшие кнопки) ---
  bot.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: TEXTS.staleCallback }).catch(() => {});
  });

  // --- Глобальный перехватчик ошибок grammY (предотвращает unhandled rejection) ---
  bot.catch((err) => {
    console.error(
      JSON.stringify({
        event: 'grammy_error',
        error: err.message,
        stack: err.stack,
      })
    );

    const ctx = err.ctx;
    if (ctx.from) {
      const userId = ctx.from.id;
      const username = ctx.from.username ?? String(ctx.from.id);
      const role = (ctx as CustomContext).person?.role ?? '';
      const detail = ctx.message?.text?.split(' ')[0] ?? ctx.callbackQuery?.data ?? 'unknown';
      metrics?.track(MetricEvent.SYSTEM_ERROR, { userId, username, role, detail, result: 'error' });

      ctx.reply(TEXTS.systemError).catch(() => {});
    }
  });
}
