/**
 * Роль пользователя в системе промокодов.
 * Определяется один раз при аутентификации.
 */
export type Role = 'org' | 'hr' | 'volunteer';

/**
 * Пользователь бота после аутентификации.
 */
export interface Person {
  /** Telegram user_id */
  userId: number;
  /** Telegram @username */
  username: string;
  /** Имя для приветствия (first_name + last_name или из API) */
  name: string;
  /** Роль */
  role: Role;
}

/**
 * Одна строка промокода из файла ticketscloud (2 колонки: code, amount).
 */
export interface PendingRow {
  code: string;
  amount: number;
  /** Оригинальное значение amount (строка из файла: "0.2", "20%", "10200") */
  rawValue: string;
  /** true если категория вероятно 'percentage' */
  isPercentage: boolean;
}

/**
 * Метаданные для pending-загрузки (агрегат из pending_code).
 */
export interface PendingMetadata {
  count: number;
  /** Общее значение rawValue (NULL если не одинаковое) */
  rawValue: string | null;
  /** Предполагаемая категория */
  category: 'percentage' | 'fixed' | null;
}

/**
 * Строка статистики по пользователю (для /stat).
 */
export interface UserStatRow {
  username: string;
  user_id: number;
  claim_count: number;
  code_type: string;
  role: string;
}

/**
 * Строка сводной статистики (для /stat).
 */
export interface SummaryStatRow {
  title: string;
  used: number;
  free: number;
}

/**
 * Краткое представление участия человека в направлении (из Agreemod API).
 */
export interface ParticipationShort {
  year: number;
  direction_uuid: string;
  role: string;
}

/**
 * Ответ Agreemod API (контракт /contacts/search).
 *
 * Поля volunteer и organize — массивы строк (названия ролей).
 * Поле participations — массив участий: year, direction_uuid, role.
 */
export interface AgreemodContact {
  uuid: string;
  nickname: string;
  lastname: string;
  name: string;
  telegram: string | null;
  email: string | null;
  second_email: string | null;
  phone_number: string | null;
  role: string | null;
  volunteer: string[];
  organize: string[];
  participations: ParticipationShort[];
}

/**
 * Топ-пользователь (из D1 или Analytics Engine).
 */
export interface TopClaimer {
  username: string;
  user_id: number;
  claims: number;
}

/**
 * Ответ API метрик (для дашборда).
 */
export interface MetricsSummaryResponse {
  period: string;
  totalClaims: number;
  uniqueUsers: number;
}

/**
 * Точка временного ряда — дата и значения по типам скидок.
 */
export interface TimeseriesPoint {
  date: string;
  [key: string]: number | string;
}

/**
 * Ответ эндпоинта /api/metrics/users.
 * Содержит топ пользователей (общий и по типам) за выбранный период и за всё время.
 */
export interface TopClaimersResponse {
  period: string;
  total_users: number;
  top: {
    user_id: number;
    username: string;
    claims: number;
    topType: string;
    rank: number;
    claimsAllTime: number;
  }[];
  by_type: Record<
    string,
    { userId: number; username: string; claims: number; claimsAllTime: number }[]
  >;
}

/**
 * Ответ эндпоинта /api/metrics/health.
 * Содержит количество системных ошибок и срабатываний антиспама за последние 24 часа.
 */
export interface HealthResponse {
  systemErrors: number;
  spamTriggers: number;
}
