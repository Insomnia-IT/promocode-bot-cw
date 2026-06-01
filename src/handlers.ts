import { type Bot, type Context, InlineKeyboard } from 'grammy';
import type { AgreemodClient } from './agreemod';
import type { AppConfig, DiscountTypeConfig } from './config';
import type { Database } from './db';
import {
  authenticateUser,
  buildStatText,
  canClaim,
  getAvailableDiscountTypes,
  issueCode,
  parseTicketscloud,
  formatStatsTable,
} from './logic';
import { TEXTS } from './texts';
import type { Person } from './types';

/** Извлекает Person из grammY-контекста (установлен в auth middleware) */
function getPerson(ctx: Context): Person | undefined {
  return (ctx as unknown as { person: Person }).person;
}

/**
 * Anti-spam: in-memory Map (сбрасывается при холодном старте Worker).
 *
 * SAFETY: окно 0.5с безопасно для module-level Map, потому что два запроса от
 * одного пользователя с таким интервалом всегда попадают в один изолят Worker.
 * Cloudflare не убивает и не пересоздаёт изоляты быстрее чем за секунды.
 *
 * Назначение: защита от случайного двойного нажатия кнопок, не от DDoS.
 * Очистка записей старше 10 секунд предотвращает утечку памяти.
 */
const lastRequestTime = new Map<number, number>();

/** In-memory Set известных user_id — upsertUser только при первом запросе */
const knownUsers = new Set<number>();

/**
 * Определяет тип скидки из caption или имени файла.
 *
 * Первое слово caption (или фрагмент filename) → поиск по buttonText.
 * Регистронезависимый. Caption имеет приоритет над filename.
 *
 * @param caption — подпись к файлу (может быть undefined)
 * @param fileName — имя файла (может быть undefined)
 * @param discountTypes — список типов скидок из конфига
 * @returns id типа скидки или null если не найден
 */
export function extractType(
  caption: string | undefined,
  fileName: string | undefined,
  discountTypes: DiscountTypeConfig[]
): string | null {
  const firstWord = ((caption || '').split(/\s+/)[0] ?? '').toLowerCase();
  for (const dt of discountTypes) {
    if (dt.buttonText.toLowerCase() === firstWord) return dt.id;
  }

  const fname = (fileName || '').toLowerCase();
  for (const dt of discountTypes) {
    if (fname.includes(dt.buttonText.toLowerCase())) return dt.id;
  }

  return null;
}

/**
 * Проверяет MIME-тип и возвращает 'csv' | 'xlsx' или null.
 *
 * Определяет формат по mime_type или расширению файла.
 *
 * @param doc — объект документа Telegram (mime_type, file_name)
 * @returns 'csv' | 'xlsx' или null если формат не поддерживается
 */
export function detectUploadMime(
  doc: { mime_type?: string; file_name?: string }
): 'csv' | 'xlsx' | null {
  const mime = doc.mime_type ?? '';
  const name = doc.file_name ?? '';

  if (mime === 'text/csv' || name.endsWith('.csv')) return 'csv';
  if (
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mime === 'application/vnd.ms-excel' ||
    name.endsWith('.xlsx') ||
    name.endsWith('.xls')
  )
    return 'xlsx';

  return null;
}

/**
 * Собирает и регистрирует все обработчики команд и сообщений на bot.
 */
export function registerHandlers(
  bot: Bot,
  config: AppConfig,
  db: Database,
  agreemod: AgreemodClient
): void {
  // --- Антиспам-обёртка ---
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) return next();

    const now = Date.now();
    for (const [id, time] of lastRequestTime) {
      if (now - time > 10000) lastRequestTime.delete(id);
    }

    const last = lastRequestTime.get(userId);
    if (last && now - last < config.requestLimitSeconds * 1000) {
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

    const result = await authenticateUser(username ?? '', fullName, ctx.from.id, config, agreemod);

    if (result.errorText) {
      await ctx.reply(result.errorText);
      return;
    }

    const person = result.person as Person;

    if (!knownUsers.has(person.userId)) {
      await db.upsertUser(person.userId, person.username, person.name);
      knownUsers.add(person.userId);
    }

    (ctx as unknown as { person: Person }).person = person;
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
    for (const dt of available) {
      keyboard.text(dt.buttonText, `claim:${dt.id}`).row();
    }

    await ctx.reply(TEXTS.chooseDiscountType, { reply_markup: keyboard });
  });

  // --- Обработка inline-кнопок /claim ---
  bot.callbackQuery(/^claim:(.+)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;

    await ctx.answerCallbackQuery();

    const typeId = ctx.match[1];
    if (!typeId) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const typeConfig = config.discountTypes.find((t) => t.id === typeId);
    if (!typeConfig) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    await ctx.editMessageText(TEXTS.selectedDiscount(typeConfig.buttonText));

    const isAdmin = config.admins.includes(person.username);
    const allowed = isAdmin || (await canClaim(person, typeId, config, db));

    if (!allowed) {
      await ctx.reply(TEXTS.limitExceeded);
      return;
    }

    const code = await issueCode(person, typeId, db);
    if (!code) {
      await ctx.reply(TEXTS.noCodesLeft);
      return;
    }

    await ctx.reply(TEXTS.codeIssued(code));
  });

  // ─── Stateless upload: админ загружает файл, тип определяется из caption/filename ───

  bot.on(':file', async (ctx, next) => {
    const person = getPerson(ctx);
    if (!person?.username || !config.admins.includes(person.username)) return next();

    const doc = ctx.message?.document;
    if (!doc) return next();

    const mime = detectUploadMime(doc);
    if (!mime) return next();

    try {
      const file = await ctx.api.getFile(doc.file_id);
      if (!file.file_path) {
        await ctx.reply(TEXTS.fileError('Не удалось получить путь файла'));
        return;
      }
      const fileUrl = `https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`;
      const response = await fetch(fileUrl);
      if (!response.ok) {
        await ctx.reply(TEXTS.fileDownloadError(response.status));
        return;
      }

      const buffer =
        mime === 'csv' ? await response.text().then((t) => new TextEncoder().encode(t).buffer) : await response.arrayBuffer();

      const parseResult = await parseTicketscloud(buffer as ArrayBuffer, mime, config.maxUploadCodes);

      const caption = ctx.message?.caption;
      const typeId = extractType(caption, doc.file_name, config.discountTypes);
      if (!typeId) {
        const types = config.discountTypes.map((t) => t.buttonText).join(', ');
        await ctx.reply(TEXTS.uploadMissingType(types));
        return;
      }

      const typeConfig = config.discountTypes.find((t) => t.id === typeId);
      if (!typeConfig) {
        await ctx.reply(TEXTS.unknownDiscountType);
        return;
      }

      let archivedCount = 0;
      if (typeConfig.category === 'fixed') {
        const stats = await db.getTypeStats(config.discountTypes.map((t) => t.id));
        const existing = stats.find((s) => s.type_id === typeId);
        if (existing && existing.free > 0) {
          await db.archiveUnusedCodes(typeId);
          archivedCount = existing.free;
        }
      }

      await db.loadPromocodes(parseResult.rows, person.userId, typeId);

      const resultMsg = archivedCount > 0
        ? `Загружено: ${parseResult.rows.length}. Архивировано: ${archivedCount}.`
        : `Загружено: ${parseResult.rows.length}.`;

      await ctx.reply(resultMsg);
    } catch (e) {
      await ctx.reply(TEXTS.fileError(e instanceof Error ? e.message : String(e)));
    }
  });

  // ─── /archive — только админы ───

  bot.command('archive', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username)) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const match = ctx.match?.trim();
    if (match) {
      const typeConfig = config.discountTypes.find(
        (t) => t.id === match || t.buttonText.toLowerCase() === match.toLowerCase()
      );
      if (!typeConfig) {
        const types = config.discountTypes.map((t) => `  • /archive ${t.id} — ${t.buttonText}`).join('\n');
        await ctx.reply(`Неизвестный тип. Доступные:\n${types}`);
        return;
      }

      const stats = await db.getTypeStats([typeConfig.id]);
      const selected = stats.find((s) => s.type_id === typeConfig.id);
      const unusedCount = selected?.free ?? 0;

      if (unusedCount === 0) {
        await ctx.reply(`Нет неиспользованных кодов типа "${typeConfig.buttonText}".`);
        return;
      }

      await db.archiveUnusedCodes(typeConfig.id);
      await ctx.reply(TEXTS.archiveComplete(typeConfig.buttonText, unusedCount));
      return;
    }

    const typeIds = config.discountTypes.map((t) => t.id);
    const stats = await db.getTypeStats(typeIds);
    const table = formatStatsTable(
      stats.map((s) => ({
        type_id: s.type_id,
        buttonText: config.discountTypes.find((t) => t.id === s.type_id)?.buttonText ?? s.type_id,
        total: s.total,
        free: s.free,
        used: s.used,
      }))
    );

    const keyboard = new InlineKeyboard();
    for (const type of config.discountTypes.filter((t) => t.category === 'fixed')) {
      keyboard.text(type.buttonText, `archive_type:${type.id}`).row();
    }

    await ctx.reply(`${table}\n\nВыберите тип для архивации (или /archive <id>):`, {
      reply_markup: keyboard,
      parse_mode: 'MarkdownV2',
    });
  });

  bot.callbackQuery(/^archive_type:(.+)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.answerCallbackQuery();

    const typeId = ctx.match[1] as string;
    const typeConfig = config.discountTypes.find((t) => t.id === typeId);
    if (!typeConfig) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    const stats = await db.getTypeStats([typeId]);
    const selected = stats.find((s) => s.type_id === typeId);
    const unusedCount = selected?.free ?? 0;

    if (unusedCount === 0) {
      await ctx.editMessageText(`Нет неиспользованных кодов типа "${typeConfig.buttonText}".`);
      return;
    }

    await db.archiveUnusedCodes(typeId);
    await ctx.editMessageText(TEXTS.archiveComplete(typeConfig.buttonText, unusedCount));
  });

  // --- /stat — только админы ---
  bot.command('stat', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username)) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const messages = await buildStatText(db, config);
    for (const text of messages) {
      await ctx.reply(`\`\`\`\n${text}\n\`\`\``, { parse_mode: 'MarkdownV2' });
    }
  });

  // --- Обработка нераспознанных callback query (устаревшие кнопки) ---
  bot.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: TEXTS.staleCallback });
  });
}