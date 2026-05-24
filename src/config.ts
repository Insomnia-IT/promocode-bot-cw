/**
 * Загружает и валидирует конфигурацию приложения.
 *
 * Секреты (BOT_TOKEN, WEBHOOK_SECRET, AGREEMOD_*) приходят из env (wrangler secret put).
 * Публичная конфигурация — из app.config.json (вшивается в бандл при сборке).
 * Hardcoded-списки — из .txt файлов (вшиваются в бандл при сборке).
 */

/**
 * Публичная конфигурация приложения (из app.config.json).
 */
export interface AppPublicConfig {
  requestLimitSeconds: number;
  hrRoleNames: string[];
  hrDirectionUuid: string;
  limits: {
    org:       { total: number; percentage: number; first_wave_price: number; minimal_price: number };
    hr:        { total: number; percentage: number; first_wave_price: number; minimal_price: number };
    volunteer: { total: number; percentage: number; first_wave_price: number; minimal_price: number };
  };
  discountButtons: Record<string, string>;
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
const REQUIRED_SECRETS = [
  'BOT_TOKEN',
  'WEBHOOK_SECRET',
  'AGREEMOD_URL',
  'AGREEMOD_LOGIN',
  'AGREEMOD_PASSWORD',
] as const;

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
  const admins = (env.ADMINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/^@/, ''))
    .filter((s) => s.length > 0);

  return {
    ...appConfig,
    botToken: env.BOT_TOKEN!,
    webhookSecret: env.WEBHOOK_SECRET!,
    admins,
    agreemodUrl: env.AGREEMOD_URL!,
    agreemodLogin: env.AGREEMOD_LOGIN!,
    agreemodPassword: env.AGREEMOD_PASSWORD!,
    orgList: hardcodedLists.orgList,
    hrList: hardcodedLists.hrList,
    volunteerList: hardcodedLists.volunteerList,
  };
}
