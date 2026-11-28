/**
 * Чистая логика определения состояния webhook Telegram.
 *
 * Вынесена из index.ts для тестируемости (без I/O). Принимает уже собранные
 * сигналы и возвращает статус + диагностическую причину.
 *
 * Модель состояний (по возрастанию серьёзности):
 *   ok          — доставка работает;
 *   unknown     — данных нет (свежий бот без апдейтов, либо D1 недоступен);
 *   error       — ответ есть, но проблема (секрет, URL, pending, last_error);
 *   unreachable — связаться с Telegram API не удалось (обрабатывается вызывающим).
 */

/** Статус состояния Telegram. */
export type TelegramStatus = 'ok' | 'unknown' | 'error' | 'unreachable';

/** Сигналы для определения состояния (всё уже собрано вызывающим кодом). */
export interface TelegramSignals {
  /** Непустой ли WEBHOOK_SECRET. */
  secretConfigured: boolean;
  /** Совпадает ли фактический webhook с ожидаемым WORKER_PUBLIC_URL. */
  urlMatch: boolean;
  /** Число апдейтов в очереди доставки. */
  pending: number;
  /** Текст последней ошибки доставки ('' если нет). */
  lastError: string;
  /** Unix-время последней ошибки доставки (undefined если нет). */
  lastErrorDate?: number;
  /** Unix-время последнего обработанного апдейта (null если нет). */
  lastSuccessUnix: number | null;
}

/** Результат: статус + человекочитаемая причина. */
export interface TelegramState {
  status: TelegramStatus;
  reason: string;
}

/**
 * Определяет состояние webhook по фактам, без привязки ко времени.
 *
 * Приоритет (первое сработавшее):
 *  1) секрет не задан — уязвимость (пустой секрет отключает проверку);
 *  2) URL не совпадает — апдейты идут не на тот воркер;
 *  3) pending>0 — бэклог, доставка не проходит;
 *  4) ошибка новее последнего успеха (или успехов нет) — доставка падает сейчас;
 *  5) успех новее ошибки (или ошибки нет) — доставка восстановилась/идёт;
 *  6) нет ни ошибки, ни успеха — данных нет.
 *
 * @param s — собранные сигналы
 * @returns статус и причина
 */
export function evaluateTelegramState(s: TelegramSignals): TelegramState {
  if (!s.secretConfigured) return { status: 'error', reason: 'секрет не задан' };
  if (!s.urlMatch) return { status: 'error', reason: 'URL не совпадает' };
  if (s.pending > 0) return { status: 'error', reason: `в очереди: ${s.pending}` };

  if (s.lastError) {
    const errorIsNewer = s.lastSuccessUnix === null || (s.lastErrorDate ?? 0) >= s.lastSuccessUnix;
    if (errorIsNewer) return { status: 'error', reason: s.lastError };
  }

  if (s.lastSuccessUnix !== null) return { status: 'ok', reason: 'доставка идёт' };

  return { status: 'unknown', reason: s.lastError ? s.lastError : 'нет апдейтов' };
}
