import type { MetricEvent } from './metrics';

/**
 * Справочник типов скидок.
 */
export enum DiscountType {
  ARCHIVED = -1,
  PERCENTAGE = 0,
  FIRST_WAVE_PRICE = 1,
  MINIMAL_PRICE = 2,
}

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
 * Одна строка промокода из файла загрузки.
 */
export interface DiscountRow {
  code: string;
  value: string;
  /** Нормализованный тип из файла (percentage, first_wave_price, minimal_price) */
  type: DiscountType;
  /** Сумма скидки в целых единицах */
  amount: number;
}

/**
 * Строка статистики по пользователю (для /stat).
 */
export interface UserStatRow {
  username: string;
  user_id: number;
  claim_count: number;
  code_type: string;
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
 * Ответ Agreemod API (контракт /contacts/search).
 *
 * Поля volunteer и organize — массивы строк.
 * На текущий момент API возвращает названия ролей (баг agreemod_v2).
 * После фикса API эти поля будут содержать UUID направлений из participation_direction.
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
}

/**
 * Событие бизнес-метрики (для записи в Analytics Engine).
 */
export interface MetricEventData {
  event: MetricEvent;
  userId?: number;
  role?: string;
  detail?: string;
  result?: string;
  value?: number;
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
  errors: number;
}

export interface TimeseriesPoint {
  date: string;
  percentage: number;
  first_wave_price: number;
  minimal_price: number;
}

export interface TopClaimersResponse {
  period: string;
  total_users: number;
  top: { user_id: number; username: string; claims: number; rank: number }[];
  by_type: Record<string, { username: string; claims: number }[]>;
}

export interface HealthResponse {
  agreemodErrors: number;
  spamTriggers: number;
  authFailures: number;
}
