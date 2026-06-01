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
 * Строка сводной статистики (для /stat и таблицы загрузки).
 */
export interface SummaryStatRow {
  /** Идентификатор типа скидки */
  type_id: string;
  /** Текст кнопки (из конфига) */
  buttonText: string;
  /** Всего кодов этого типа */
  total: number;
  /** Свободных (неиспользованных) */
  free: number;
  /** Использованных */
  used: number;
}

/**
 * Запись в таблице upload_state (диалог загрузки).
 */
export interface UploadState {
  user_id: number;
  /** Текущий шаг диалога */
  step: 'choose_type' | 'confirm_execute';
  /** JSON-строка с массивом [{code, amount}, ...] */
  codes: string;
  /** MIME-тип загруженного файла */
  mime: string;
  /** Выбранный тип скидки (null на шаге choose_type) */
  type_id: string | null;
  /** Timestamp создания */
  created_dt: string;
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
