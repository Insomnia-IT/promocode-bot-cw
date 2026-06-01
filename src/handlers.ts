import { type Bot, type Context, InlineKeyboard } from 'grammy';
import type { AgreemodClient } from './agreemod';
import type { AppConfig } from './config';
import type { Database } from './db';
import {
  TYPE_MAP,
  authenticateUser,
  buildStatText,
  canClaim,
  getAvailableDiscountTypes,
  issueCode,
} from './logic';
import { buildMetricsText } from './logic';
import type { MetricsService } from './metrics';
import { TEXTS } from './texts';
import type { Person } from './types';
import { DiscountType } from './types';

/** Расширенный контекст grammY с полем person */
export interface CustomContext extends Context {
  person?: Person;
}

/** Маппинг строк callback_data → DiscountType */
const DISCOUNT_TYPE_BY_KEY: Record<string, DiscountType> = TYPE_MAP;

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
 * @param config — конфигурация приложения (лимиты, discountNames, admins)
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

    const username = ctx.from.username;
    const fullName =
      [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || username || '';

    const result = await authenticateUser(
      username ?? '',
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
    await db.upsertUser(person.userId, person.username, person.name);

    // Прокидываем person в контекст
    ctx.person = person;

    // Метрика: отслеживаем команду
    const command = ctx.message?.text?.split(' ')[0] ?? ctx.callbackQuery?.data ?? '';
    if (command) {
      metrics?.command(person.userId, person.role, command);
    }

    return next();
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
    await ctx.reply(TEXTS.help(person.name));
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
      keyboard.text(buttonText, `claim:${DiscountType[type]?.toLowerCase()}`).row();
    }

    await ctx.reply(TEXTS.chooseDiscountType, { reply_markup: keyboard });
  });

  // --- Обработка inline-кнопок (выбор типа скидки) ---
  bot.callbackQuery(/^claim:(.+)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;

    await ctx.answerCallbackQuery();

    const typeKey = ctx.match[1];
    if (!typeKey) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const discountType = DISCOUNT_TYPE_BY_KEY[typeKey];
    if (discountType === undefined || discountType === DiscountType.ARCHIVED) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const buttonText = config.discountNames[typeKey];
    if (!buttonText) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    await ctx.editMessageText(TEXTS.selectedDiscount(buttonText));

    // Админ имеет безлимит всегда
    const isAdmin = config.admins.includes(person.username.toLowerCase());
    const allowed = isAdmin || (await canClaim(person, discountType, config, db));

    if (!allowed) {
      metrics?.claim(person.userId, person.role, typeKey, 'limit_exceeded', person.username);
      await ctx.reply(TEXTS.limitExceeded);
      return;
    }

    const code = await issueCode(person, discountType, config, db);
    if (!code) {
      metrics?.claim(person.userId, person.role, typeKey, 'no_codes', person.username);
      await ctx.reply(TEXTS.noCodesLeft);
      return;
    }

    metrics?.claim(person.userId, person.role, typeKey, 'success', person.username);
    await ctx.reply(TEXTS.codeIssued(code));
  });

  // --- /stat — только админы ---
  bot.command('stat', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username.toLowerCase())) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const messages = await buildStatText(db);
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

    const text = await buildMetricsText(db);
    await ctx.reply(text, { parse_mode: 'MarkdownV2' });
  });

  // --- Обработка нераспознанных callback query (устаревшие кнопки) ---
  bot.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: TEXTS.staleCallback });
  });
}
