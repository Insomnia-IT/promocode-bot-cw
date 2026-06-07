/**
 * Загружает и валидирует конфигурацию приложения.
 *
 * Секреты (BOT_TOKEN, WEBHOOK_SECRET, AGREEMOD_*) приходят из env через .vars-файлы (--secrets-file при деплое).
 * Публичная конфигурация — из app.config.ts (вшивается в бандл при сборке).
 * Hardcoded-списки — из .txt файлов (вшиваются в бандл при сборке).
 */

/**
 * Конфигурация одного типа скидки.
 */
export interface DiscountTypeConfig {
  /** Уникальный строковый идентификатор (percent20, first_wave_price, minimal_price) */
  id: string;
  /** Текст кнопки выбора типа */
  discountName: string;
  /** Категория: percentage (не архивируется) или fixed (архивируется при загрузке и /archive) */
  category: 'percentage' | 'fixed';
}

/**
 * Публичная конфигурация приложения (из app.config.ts).
 */
export interface AppPublicConfig {
  /** true — аутентификация через Agreemod API; false — только hardcoded-списки */
  useAgreemod: boolean;
  requestLimitSeconds: number;
  hrDirectionUuid: string;
  currentYear: number;
  /** ISO-дата начала работы бота — нижняя граница для Analytics Engine запросов */
  metricsStartDate: string;
  /** Список статусов в Agreemod, которые бот считает организаторами */
  orgStatuses: string[];
  /** Список статусов в Agreemod, которые бот считает волонтёрами */
  volunteerStatuses: string[];
  limits: Record<string, { total: number } & Record<string, number>>;
  discountTypes: DiscountTypeConfig[];
}

/**
 * Загруженный и провалидированный конфиг приложения.
 */
export interface AppConfig extends AppPublicConfig {
  botToken: string;
  webhookSecret: string;
  admins: string[];
  agreemodUrl: string;
  agreemodLogin: string;
  agreemodPassword: string;
  /** Cloudflare Account ID для Analytics Engine SQL API */
  cfAccountId: string;
  /** API Token с правом Analytics Read для запросов к Analytics Engine */
  cfAnalyticsToken: string;
  /** Имя датасета Analytics Engine для SQL-запросов в /api/metrics */
  analyticsDataset: string;
  /** Hardcoded-списки никнеймов (уже распарсенные) */
  orgList: string[];
  hrList: string[];
  volunteerList: string[];
}

/**
 * Все обязательные секреты.
 */
const REQUIRED_SECRETS = ['BOT_TOKEN', 'ADMINS'] as const;

/**
 * Загружает конфигурацию из секретов env и публичного appConfig.
 * Выбрасывает ошибку при старте если какая-то переменная отсутствует или некорректна.
 */
export function loadConfig(
  env: Record<string, string | undefined>,
  appConfig: AppPublicConfig,
  hardcodedLists: { orgList: string[]; hrList: string[]; volunteerList: string[] }
): AppConfig {
  for (const key of REQUIRED_SECRETS) {
    if (!env[key]) {
      throw new Error(`Отсутствует обязательный секрет: ${key}`);
    }
  }

  // ADMINS: запятая-список никнеймов (с @ или без)
  const adminsStr = env.ADMINS ?? '';
  const admins = adminsStr
    .split(',')
    .map((s) => s.trim().replace(/^@/, '').toLowerCase())
    .filter((s) => s.length > 0);

  // Валидация discountTypes
  if (!appConfig.discountTypes || appConfig.discountTypes.length === 0) {
    throw new Error('discountTypes не может быть пустым');
  }

  const seenIds = new Set<string>();
  for (const dt of appConfig.discountTypes) {
    if (!dt.id || seenIds.has(dt.id)) {
      throw new Error(`Дублирующийся или пустой id в discountTypes: "${dt.id}"`);
    }
    seenIds.add(dt.id);
    if (dt.category !== 'percentage' && dt.category !== 'fixed') {
      throw new Error(
        `Некорректная категория "${dt.category}" для типа "${dt.id}". Допустимы: percentage, fixed`
      );
    }
  }

  // Валидация orgStatuses
  if (!appConfig.orgStatuses || appConfig.orgStatuses.length === 0) {
    throw new Error('orgStatuses не может быть пустым');
  }
  for (const s of appConfig.orgStatuses) {
    if (!s || s.trim().length === 0) {
      throw new Error('orgStatuses содержит пустую строку');
    }
  }

  // Валидация volunteerStatuses
  if (!appConfig.volunteerStatuses || appConfig.volunteerStatuses.length === 0) {
    throw new Error('volunteerStatuses не может быть пустым');
  }
  for (const s of appConfig.volunteerStatuses) {
    if (!s || s.trim().length === 0) {
      throw new Error('volunteerStatuses содержит пустую строку');
    }
  }

  // Проверка пересечения orgStatuses и volunteerStatuses
  const orgLower = appConfig.orgStatuses.map((s) => s.toLowerCase());
  const volLower = appConfig.volunteerStatuses.map((s) => s.toLowerCase());
  const overlap = orgLower.filter((s) => volLower.includes(s));
  if (overlap.length > 0) {
    throw new Error(
      `Статус(ы) "${overlap.join(', ')}" указаны одновременно в orgStatuses и volunteerStatuses`
    );
  }

  // Валидация лимитов: каждый id из discountTypes должен быть в limits всех ролей
  for (const [roleName, limits] of Object.entries(appConfig.limits)) {
    if (typeof limits.total !== 'number') {
      throw new Error(`В limits.${roleName} отсутствует поле total`);
    }
    for (const dt of appConfig.discountTypes) {
      if (typeof limits[dt.id] !== 'number') {
        throw new Error(`В limits.${roleName} отсутствует поле "${dt.id}" для типа скидки`);
      }
    }
    for (const [key, val] of Object.entries(limits)) {
      if (typeof val !== 'number' || !Number.isInteger(val) || val < -1) {
        throw new Error(
          `Некорректный лимит ${roleName}.${key}: ${val}. Допустимы -1, 0, или положительное целое.`
        );
      }
    }
  }

  return {
    ...appConfig,
    botToken: env.BOT_TOKEN ?? '',
    webhookSecret: env.WEBHOOK_SECRET ?? '',
    admins,
    agreemodUrl: env.AGREEMOD_URL ?? '',
    agreemodLogin: env.AGREEMOD_LOGIN ?? '',
    agreemodPassword: env.AGREEMOD_PASSWORD ?? '',
    cfAccountId: env.CF_ACCOUNT_ID ?? '',
    cfAnalyticsToken: env.CF_ANALYTICS_TOKEN ?? '',
    analyticsDataset: env.ANALYTICS_DATASET ?? 'promocode_bot_metrics',
    orgList: hardcodedLists.orgList,
    hrList: hardcodedLists.hrList,
    volunteerList: hardcodedLists.volunteerList,
  };
}
