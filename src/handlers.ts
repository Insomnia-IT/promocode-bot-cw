import { type Bot, type Context, InlineKeyboard } from 'grammy';
import type { AgreemodClient } from './agreemod';
import type { AppConfig } from './config';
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

/** Проверяет MIME-тип и возвращает 'csv' | 'xlsx' или null */
function detectUploadMime(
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

  // ─── Диалог загрузки (трёхшаговый) ───

  // Шаг 1: Админ отправляет файл
  bot.on(':file', async (ctx, next) => {
    const person = getPerson(ctx);
    if (!person?.username || !config.admins.includes(person.username)) return next();

    const doc = ctx.message?.document;
    if (!doc) return next();

    const mime = detectUploadMime(doc);
    if (!mime) return next();

    try {
      // Проверить незавершённую загрузку
      const existing = await db.getUploadState(person.userId);
      if (existing) {
        const keyboard = new InlineKeyboard()
          .text('Продолжить', 'upload_resume')
          .row()
          .text('Отменить и начать новую', 'upload_cancel');
        await ctx.reply(TEXTS.uploadExisting(existing.created_dt), { reply_markup: keyboard });
        return;
      }

      // Скачать файл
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

      // Сохранить в upload_state
      await db.setUploadState(person.userId, {
        step: 'choose_type',
        codes: JSON.stringify(parseResult.rows),
        mime,
        type_id: null,
      });

      // Кнопки выбора типа (те же что в /claim)
      const available = getAvailableDiscountTypes(person, config);
      const keyboard = new InlineKeyboard();
      for (const dt of available) {
        keyboard.text(dt.buttonText, `upload_type:${dt.id}`).row();
      }

      await ctx.reply(TEXTS.uploadChooseType(parseResult.rows.length), { reply_markup: keyboard });
    } catch (e) {
      await ctx.reply(TEXTS.fileError(e instanceof Error ? e.message : String(e)));
    }
  });

  // Обработчики callback'ов диалога загрузки
  bot.callbackQuery(/^upload_resume$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.answerCallbackQuery();

    const state = await db.getUploadState(person.userId);
    if (!state) {
      await ctx.editMessageText('Загрузка не найдена.');
      return;
    }

    const available = getAvailableDiscountTypes(person, config);
    const keyboard = new InlineKeyboard();
    for (const dt of available) {
      keyboard.text(dt.buttonText, `upload_type:${dt.id}`).row();
    }

    const codes = JSON.parse(state.codes) as { code: string; amount: number }[];
    await ctx.editMessageText(TEXTS.uploadChooseType(codes.length), { reply_markup: keyboard });
  });

  bot.callbackQuery(/^upload_cancel$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.answerCallbackQuery();

    await db.deleteUploadState(person.userId);
    await ctx.editMessageText(TEXTS.uploadCancelled);
  });

  // Шаг 2: Выбор типа (callback)
  bot.callbackQuery(/^upload_type:(.+)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.answerCallbackQuery();

    const typeId = ctx.match[1] as string;
    const state = await db.getUploadState(person.userId);
    if (!state || state.step !== 'choose_type') {
      await ctx.editMessageText(TEXTS.staleCallback);
      return;
    }

    const typeConfig = config.discountTypes.find((t) => t.id === typeId);
    if (!typeConfig) {
      await ctx.editMessageText(TEXTS.unknownDiscountType);
      return;
    }

    // Обновить состояние
    await db.setUploadState(person.userId, {
      ...state,
      step: 'confirm_execute',
      type_id: typeId,
    });

    // Статистика по всем типам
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

    // Количество неиспользованных кодов выбранного типа
    const selectedStats = stats.find((s) => s.type_id === typeId);
    const unusedCount = selectedStats?.free ?? 0;

    // Сводка
    const codes = JSON.parse(state.codes) as { code: string; amount: number }[];
    const needsArchive = typeConfig.category === 'fixed' && unusedCount > 0;

    const keyboard = new InlineKeyboard()
      .text('Подтвердить', 'upload_confirm:yes')
      .text('Отмена', 'upload_confirm:no');

    const summaryLines = [
      table,
      '',
      TEXTS.uploadConfirm(
        typeConfig.buttonText,
        codes.length,
        needsArchive ? unusedCount : 0
      ),
    ];

    await ctx.editMessageText(summaryLines.join('\n'), {
      reply_markup: keyboard,
      parse_mode: 'MarkdownV2',
    });
  });

  // Шаг 3: Подтверждение (callback)
  bot.callbackQuery(/^upload_confirm:(yes|no)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.answerCallbackQuery();

    const state = await db.getUploadState(person.userId);
    if (!state || state.step !== 'confirm_execute' || !state.type_id) {
      await ctx.editMessageText(TEXTS.staleCallback);
      return;
    }

    if (ctx.match[1] === 'no') {
      await db.deleteUploadState(person.userId);
      await ctx.editMessageText(TEXTS.uploadCancelled);
      return;
    }

    const codes = JSON.parse(state.codes) as { code: string; amount: number }[];
    const typedCodes = codes.map((c) => ({ code: c.code, amount: c.amount }));

    const typeConfig = config.discountTypes.find((t) => t.id === state.type_id);
    let archivedCount = 0;

    if (typeConfig?.category === 'fixed') {
      const typeIds = config.discountTypes.map((t) => t.id);
      const stats = await db.getTypeStats(typeIds);
      const selectedStats = stats.find((s) => s.type_id === state.type_id);
      if (selectedStats && selectedStats.free > 0) {
        await db.archiveUnusedCodes(state.type_id);
        archivedCount = selectedStats.free;
      }
    }

    await db.loadPromocodes(typedCodes, person.userId, state.type_id);
    await db.deleteUploadState(person.userId);

    await ctx.editMessageText(
      TEXTS.uploadComplete(typedCodes.length, archivedCount)
    );
  });

  // ─── /archive — только админы ───

  bot.command('archive', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username)) {
      await ctx.reply(TEXTS.notAllowed);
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
    for (const type of config.discountTypes) {
      keyboard.text(type.buttonText, `archive_type:${type.id}`).row();
    }
    keyboard.text('Отмена', 'archive_cancel');

    await ctx.reply(`${table}\n\nВыберите тип для архивации:`, {
      reply_markup: keyboard,
      parse_mode: 'MarkdownV2',
    });
  });

  // --- /archive — callback'и ---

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
    
    const typeIds = config.discountTypes.map((t) => t.id);
    const stats = await db.getTypeStats(typeIds);
    const selected = stats.find((s) => s.type_id === typeId);
    const unusedCount = selected?.free ?? 0;

    if (unusedCount === 0) {
      await ctx.editMessageText(
        `Нет неиспользованных кодов типа "${typeConfig.buttonText}".`
      );
      return;
    }

    const keyboard = new InlineKeyboard()
      .text('Да, архивировать', `archive_exec:${typeId}`)
      .text('Отмена', 'archive_cancel');

    await ctx.editMessageText(
      `${TEXTS.archiveConfirm(typeConfig.buttonText, unusedCount)}`,
      { reply_markup: keyboard }
    );
  });

  bot.callbackQuery('archive_cancel', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText('Архивация отменена.');
  });

  bot.callbackQuery(/^archive_exec:(.+)$/, async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    await ctx.answerCallbackQuery();

    const typeId = ctx.match[1] as string;
    const typeConfig = config.discountTypes.find((t) => t.id === typeId);

    const typeIds = config.discountTypes.map((t) => t.id);
    const stats = await db.getTypeStats(typeIds);
    const selected = stats.find((s) => s.type_id === typeId);
    const unusedCount = selected?.free ?? 0;

    if (unusedCount > 0) {
      await db.archiveUnusedCodes(typeId);
    }

    await ctx.editMessageText(
      TEXTS.archiveComplete(
        typeConfig?.buttonText ?? typeId,
        unusedCount
      )
    );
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