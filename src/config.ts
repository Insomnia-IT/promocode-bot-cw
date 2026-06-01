/**
 * Загружает и валидирует конфигурацию приложения.
 *
 * Секреты (BOT_TOKEN, WEBHOOK_SECRET, AGREEMOD_*) приходят из env через .vars-файлы (--secrets-file при деплое).
 * Публичная конфигурация — из app.config.ts (вшивается в бандл при сборке).
 * Hardcoded-списки — из .txt файлов (вшиваются в бандл при сборке).
 */

/**
 * Публичная конфигурация приложения (из app.config.ts).
 */
export interface AppPublicConfig {
  requestLimitSeconds: number;
  hrDirectionUuid: string;
  limits: {
    org: { total: number; percentage: number; first_wave_price: number; minimal_price: number };
    hr: { total: number; percentage: number; first_wave_price: number; minimal_price: number };
    volunteer: {
      total: number;
      percentage: number;
      first_wave_price: number;
      minimal_price: number;
    };
  };
  discountNames: Record<string, string>;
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

  // Валидация лимитов: только -1, 0, или положительное целое
  for (const [roleName, limits] of Object.entries(appConfig.limits)) {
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
    orgList: hardcodedLists.orgList,
    hrList: hardcodedLists.hrList,
    volunteerList: hardcodedLists.volunteerList,
  };
}
