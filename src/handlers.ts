import { type Bot, type Context, InlineKeyboard } from 'grammy';
import type { AgreemodClient } from './agreemod';
import type { AppConfig } from './config';
import type { Database } from './db';
import {
  type ParseResult,
  TYPE_MAP,
  authenticateUser,
  buildStatText,
  canClaim,
  getAvailableDiscountTypes,
  issueCode,
  loadPromocodes,
  parseCsv,
  parseXlsx,
} from './logic';
import { buildMetricsText } from './logic';
import type { MetricsService } from './metrics';
import { TEXTS } from './texts';
import type { Person } from './types';
import { DiscountType } from './types';

/** Маппинг строк callback_data → DiscountType */
const DISCOUNT_TYPE_BY_KEY: Record<string, DiscountType> = TYPE_MAP;

/** Извлекает Person из grammY-контекста (установлен в auth middleware) */
function getPerson(ctx: Context): Person | undefined {
  return (ctx as unknown as { person: Person }).person;
}

/**
 * Обрабатывает загрузку файла без grammY (вызывается из index.ts после quick-ack).
 *
 * Использует raw Telegram API, чтобы не превышать 10ms CPU.
 */
export async function processFileUpload(
  fileId: string,
  mimeType: string,
  fileName: string,
  chatId: number,
  botToken: string,
  person: Person,
  config: AppConfig,
  db: Database,
  metrics?: MetricsService
): Promise<void> {
  console.log(
    JSON.stringify({
      event: 'processFileUpload_start',
      fileId,
      fileName,
      mimeType,
      userId: person.userId,
    })
  );
  const isCsv = mimeType === 'text/csv' || fileName.endsWith('.csv');
  const isXlsx =
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mimeType === 'application/vnd.ms-excel' ||
    fileName.endsWith('.xlsx') ||
    fileName.endsWith('.xls');

  if (!isCsv && !isXlsx) {
    console.log(
      JSON.stringify({
        event: 'processFileUpload_skip',
        reason: 'unsupported_format',
        mimeType,
        fileName,
      })
    );
    return;
  }

  const reply = (text: string) =>
    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    }).catch(() => {});

  try {
    const fileResp = await fetch(`https://api.telegram.org/bot${botToken}/getFile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
    }).then((r) => r.json() as Promise<{ ok: boolean; result?: { file_path?: string } }>);

    if (!fileResp.ok || !fileResp.result?.file_path) {
      await reply(TEXTS.fileError('Не удалось получить путь файла'));
      return;
    }

    const fileUrl = `https://api.telegram.org/file/bot${botToken}/${fileResp.result.file_path}`;
    const response = await fetch(fileUrl);

    if (!response.ok) {
      await reply(TEXTS.fileDownloadError(response.status));
      return;
    }

    let parseResult: ParseResult;

    if (isCsv) {
      const text = await response.text();
      parseResult = await parseCsv(text);
    } else {
      const buffer = await response.arrayBuffer();
      parseResult = await parseXlsx(buffer);
    }

    const result = await loadPromocodes(parseResult, person.userId, config, db);

    if (result.success) {
      const details = result.skipped.length > 0 ? result.skipped.join('\n') : undefined;
      metrics?.fileUpload(person.userId, isCsv ? 'csv' : 'xlsx', 'success', result.loaded);
      await reply(TEXTS.fileSuccess(result.loaded, result.skipped.length, details));
    } else {
      metrics?.fileUpload(person.userId, isCsv ? 'csv' : 'xlsx', 'fail');
      await reply(TEXTS.fileFail);
    }
    console.log(
      JSON.stringify({
        event: 'processFileUpload_done',
        fileId,
        loaded: result.loaded,
        failed: result.skipped.length,
      })
    );
  } catch (e) {
    console.log(
      JSON.stringify({
        event: 'processFileUpload_error',
        fileId,
        error: e instanceof Error ? e.message : String(e),
      })
    );
    await reply(TEXTS.fileError(e instanceof Error ? e.message : String(e)));
  }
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

/**
 * Собирает и регистрирует все обработчики команд и сообщений на bot.
 */
export function registerHandlers(
  bot: Bot,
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
    // Очистка записей старше 10 секунд (предотвращает утечку памяти)
    for (const [id, time] of lastRequestTime) {
      if (now - time > 10_000) lastRequestTime.delete(id);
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

    // Прокидываем person в сессию
    (ctx as unknown as { person: Person }).person = person;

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
    const isAdmin = config.admins.includes(person.username);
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

  // --- Загрузка файлов (CSV/XLSX) — только админы ---
  bot.on(':file', async (ctx, next) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username)) return next();

    const doc = ctx.message?.document;
    if (!doc) return next();

    const mime = doc.mime_type ?? '';
    const fileName = doc.file_name ?? '';

    let isCsv = false;
    let isXlsx = false;

    if (mime === 'text/csv' || fileName.endsWith('.csv')) {
      isCsv = true;
    } else if (
      mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      mime === 'application/vnd.ms-excel' ||
      fileName.endsWith('.xlsx') ||
      fileName.endsWith('.xls')
    ) {
      isXlsx = true;
    }

    if (!isCsv && !isXlsx) return next();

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

      let parseResult: ParseResult;

      if (isCsv) {
        const text = await response.text();
        parseResult = await parseCsv(text);
      } else {
        const buffer = await response.arrayBuffer();
        parseResult = await parseXlsx(buffer);
      }

      const result = await loadPromocodes(parseResult, person.userId, config, db);

      if (result.success) {
        const details = result.skipped.length > 0 ? result.skipped.join('\n') : undefined;
        metrics?.fileUpload(person.userId, isCsv ? 'csv' : 'xlsx', 'success', result.loaded);
        await ctx.reply(TEXTS.fileSuccess(result.loaded, result.skipped.length, details));
      } else {
        metrics?.fileUpload(person.userId, isCsv ? 'csv' : 'xlsx', 'fail');
        await ctx.reply(TEXTS.fileFail);
      }
    } catch (e) {
      await ctx.reply(TEXTS.fileError(e instanceof Error ? e.message : String(e)));
    }
  });

  // --- /stat — только админы ---
  bot.command('stat', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username)) {
      await ctx.reply(TEXTS.notAllowed);
      return;
    }

    const messages = await buildStatText(db);
    for (const text of messages) {
      await ctx.reply(`\`\`\`\n${text}\n\`\`\``);
    }
  });

  // --- /metrics — только админы ---
  bot.command('metrics', async (ctx) => {
    const person = getPerson(ctx);
    if (!person) return;
    if (!config.admins.includes(person.username)) {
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
