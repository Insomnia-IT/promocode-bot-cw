/**
 * Загружает и валидирует конфигурацию приложения.
 *
 * Секреты (BOT_TOKEN, WEBHOOK_SECRET, AGREEMOD_*) приходят из env через .vars-файлы (--secrets-file при деплое).
 * Публичная конфигурация — из app.config.ts (вшивается в бандл при сборке).
 * Hardcoded-списки — из .txt файлов (вшиваются в бандл при сборке).
 */

/**
 * Настройка одного вида скидки.
 */
export interface DiscountTypeConfig {
  /** Строковый идентификатор (percentage, first_wave_price, minimal_price, …) */
  id: string;
  /** Текст на кнопке в /claim и диалоге загрузки */
  buttonText: string;
  /** Группа: percentage (не архивируется) или fixed (архивируется по запросу) */
  category: 'percentage' | 'fixed';
}

/**
 * Лимиты для одной роли. Индексная сигнатура для доступа по строковому typeId.
 */
export type RoleLimits = {
  total: number;
  percentage: number;
  first_wave_price: number;
  minimal_price: number;
} & Record<string, number>;

/**
 * Публичная конфигурация приложения (из app.config.ts).
 */
export interface AppPublicConfig {
  requestLimitSeconds: number;
  hrDirectionUuid: string;
  discountTypes: DiscountTypeConfig[];
  limits: {
    org: RoleLimits;
    hr: RoleLimits;
    volunteer: RoleLimits;
  };
  maxUploadCodes: number;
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

  if (!appConfig.discountTypes || appConfig.discountTypes.length === 0) {
    throw new Error('discountTypes не может быть пустым');
  }

  // ADMINS: запятая-список никнеймов (с @ или без)
  const adminsStr = env.ADMINS ?? '';
  const admins = adminsStr
    .split(',')
    .map((s) => s.trim().replace(/^@/, '').toLowerCase())
    .filter((s) => s.length > 0);

  return {
    ...appConfig,
    botToken: env.BOT_TOKEN ?? '',
    webhookSecret: env.WEBHOOK_SECRET ?? '',
    admins,
    agreemodUrl: env.AGREEMOD_URL ?? '',
    agreemodLogin: env.AGREEMOD_LOGIN ?? '',
    agreemodPassword: env.AGREEMOD_PASSWORD ?? '',
    orgList: hardcodedLists.orgList,
    hrList: hardcodedLists.hrList,
    volunteerList: hardcodedLists.volunteerList,
  };
}
