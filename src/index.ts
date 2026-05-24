import { Bot, webhookCallback } from 'grammy';
import { loadConfig } from './config';
import { Database } from './db';
import { AgreemodClient } from './agreemod';
import { parseHardcodedList } from './logic';
import { registerHandlers } from './handlers';

/**
 * Точка входа Cloudflare Worker.
 *
 * Инициализирует бота, базу данных, конфигурацию,
 * загружает hardcoded-списки и настраивает webhook.
 */

/** Загрузка текстового файла из KV или локального бандла */
async function loadHardcodedFile(
  filename: string,
  env: Record<string, string | undefined>
): Promise<string[]> {
  // При деплое через wrangler текстовые файлы можно вшить в бандл
  // или хранить в KV. Здесь — поиск в переменных окружения.
  const key = filename.replace('.txt', '').toUpperCase() + '_LIST';
  const content = env[key];
  if (content) {
    return parseHardcodedList(content);
  }
  console.warn(`Hardcoded файл ${filename} не найден в переменных окружения.`);
  return [];
}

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

    const orgList = await loadHardcodedFile('hardcoded_org.txt', env);
    const hrList = await loadHardcodedFile('hardcoded_hr.txt', env);
    const volunteerList = await loadHardcodedFile('hardcoded_volunteer.txt', env);

    const bot = new Bot(config.botToken);

    registerHandlers(bot, config, db, agreemod, orgList, hrList, volunteerList);

    // Проверка webhook secret
    const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (secret !== config.webhookSecret) {
      return new Response('Forbidden', { status: 403 });
    }

    const handleUpdate = webhookCallback(bot, 'cloudflare-mod');

    return handleUpdate(request);
  },
};
