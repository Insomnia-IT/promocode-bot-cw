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
 * Конфигурация лимитов для одной роли.
 * -1 = безлимит, 0 = нет доступа, положительное число = лимит.
 */
export interface LimitConfig {
  total: number;
  percentage: number;
  first_wave_price: number;
  minimal_price: number;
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
 * Запись в таблице code.
 */
export interface CodeRecord {
  id: number;
  code: string;
  amount: number;
  type: DiscountType;
  year: number;
  created_by: number | null;
  create_dt: string;
  used_by: number | null;
  used_dt: string | null;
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
 * UUID направления HR_SERVICE в базе Agreemod.
 */
export const HR_SERVICE_DIRECTION = 'HR_SERVICE';
