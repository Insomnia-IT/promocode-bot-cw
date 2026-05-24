import type { LimitConfig } from './types';

/**
 * Загружает и валидирует конфигурацию из переменных окружения Worker.
 * Выбрасывает ошибку при старте если конфиг неполный или некорректен.
 */

/**
 * Все обязательные переменные окружения.
 */
const REQUIRED_VARS = [
  'BOT_TOKEN',
  'WEBHOOK_SECRET',
  'ADMINS',
  'CURRENT_YEAR',
  'REQUEST_LIMIT_SECONDS',
  'AGREEMOD_URL',
  'AGREEMOD_LOGIN',
  'AGREEMOD_PASSWORD',
  'LIMITS_ORG',
  'LIMITS_HR',
  'LIMITS_VOLUNTEER',
  'DISCOUNT_PERCENTAGE_BUTTON',
  'DISCOUNT_FIRST_WAVE_PRICE_BUTTON',
  'DISCOUNT_MINIMAL_PRICE_BUTTON',
] as const;

/**
 * Разбирает JSON-строку лимитов и валидирует, что все поля на месте.
 */
function parseLimits(raw: string, roleName: string): LimitConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`LIMITS_${roleName.toUpperCase()}: невалидный JSON`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`LIMITS_${roleName.toUpperCase()}: должен быть объектом`);
  }

  const obj = parsed as Record<string, unknown>;
  const keys: (keyof LimitConfig)[] = ['total', 'percentage', 'first_wave_price', 'minimal_price'];

  for (const key of keys) {
    if (typeof obj[key] !== 'number') {
      throw new Error(
        `LIMITS_${roleName.toUpperCase()}.${key}: отсутствует или не число`
      );
    }
  }

  return obj as unknown as LimitConfig;
}

/**
 * Загруженный и провалидированный конфиг приложения.
 */
export interface AppConfig {
  botToken: string;
  webhookSecret: string;
  admins: string[];
  currentYear: number;
  requestLimitSeconds: number;
  agreemodUrl: string;
  agreemodLogin: string;
  agreemodPassword: string;
  /** v2: названия ролей HR-волонтёра (из participation_role.name), через запятую */
  hrRoleNames: string[];
  /** v1: UUID направления HR_SERVICE (опционально, для обратной совместимости) */
  hrDirectionUuid: string;
  limits: Record<string, LimitConfig>;
  discountButtons: Record<string, string>;
  /** Hardcoded-списки никнеймов (уже распарсенные) */
  orgList: string[];
  hrList: string[];
  volunteerList: string[];
}

/**
 * Загружает конфигурацию из env (wrangler vars).
 * Выбрасывает ошибку если какая-то переменная отсутствует или некорректна.
 */
export function loadConfig(
  env: Record<string, string | undefined>,
  hardcodedLists?: { orgList: string[]; hrList: string[]; volunteerList: string[] }
): AppConfig {
  for (const key of REQUIRED_VARS) {
    if (env[key] === undefined) {
      throw new Error(`Отсутствует обязательная переменная окружения: ${key}`);
    }
  }

  let admins: string[];
  try {
    const raw = JSON.parse(env.ADMINS!);
    if (!Array.isArray(raw) || !raw.every((a: unknown) => typeof a === 'string')) {
      throw new Error('ADMINS должен быть JSON-массивом строк');
    }
    admins = raw.map((a: string) => a.replace(/^@/, ''));
  } catch {
    throw new Error('ADMINS: невалидный JSON');
  }

  const currentYear = parseInt(env.CURRENT_YEAR!, 10);
  if (isNaN(currentYear) || currentYear < 2000 || currentYear > 2100) {
    throw new Error('CURRENT_YEAR: должно быть числом 2000-2100');
  }

  const requestLimitSeconds = parseFloat(env.REQUEST_LIMIT_SECONDS!);
  if (isNaN(requestLimitSeconds) || requestLimitSeconds < 0) {
    throw new Error('REQUEST_LIMIT_SECONDS: должно быть неотрицательным числом');
  }

  const limits: Record<string, LimitConfig> = {
    org: parseLimits(env.LIMITS_ORG!, 'org'),
    hr: parseLimits(env.LIMITS_HR!, 'hr'),
    volunteer: parseLimits(env.LIMITS_VOLUNTEER!, 'volunteer'),
  };

  const discountButtons: Record<string, string> = {
    percentage: env.DISCOUNT_PERCENTAGE_BUTTON!,
    first_wave_price: env.DISCOUNT_FIRST_WAVE_PRICE_BUTTON!,
    minimal_price: env.DISCOUNT_MINIMAL_PRICE_BUTTON!,
  };

  const hrRoleNames = (env.HR_ROLE_NAMES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const hrDirectionUuid = (env.HR_DIRECTION_UUID ?? '').trim();

  const orgList = hardcodedLists?.orgList ?? [];
  const hrList = hardcodedLists?.hrList ?? [];
  const volunteerList = hardcodedLists?.volunteerList ?? [];

  return {
    botToken: env.BOT_TOKEN!,
    webhookSecret: env.WEBHOOK_SECRET!,
    admins,
    currentYear,
    requestLimitSeconds,
    agreemodUrl: env.AGREEMOD_URL!,
    agreemodLogin: env.AGREEMOD_LOGIN!,
    agreemodPassword: env.AGREEMOD_PASSWORD!,
    hrRoleNames,
    hrDirectionUuid,
    limits,
    discountButtons,
    orgList,
    hrList,
    volunteerList,
  };
}

/**
 * Парсит многострочную строку никнеймов в массив.
 * Убирает @ в начале, приводит к нижнему регистру.
 */
function parseNicknameList(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim().replace(/^@/, ''))
    .filter((line) => line.length > 0)
    .map((line) => line.toLowerCase());
}
