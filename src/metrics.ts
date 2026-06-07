/**
 * Сервис для записи бизнес-метрик в Cloudflare Analytics Engine.
 *
 * Все вызовы fire-and-forget (неблокирующие) — не требуют await,
 * не добавляют latency к ответу пользователя.
 *
 * Схема dataset promocode_bot_metrics:
 *   index1: username  — Telegram username (ключ семплирования per-user); если не задан — user_id
 *   blob1:  event_type  — категория события
 *   blob2:  role        — роль пользователя
 *   blob3:  detail      — специфика события (discount_type / auth_source / command / file_type)
 *   blob4:  result      — исход (success / fail / denied / not_found / error / limit_exceeded / no_codes)
 *   blob5:  user_id     — Telegram user_id
 *   double1: count      — всегда 1
 *   double2: value      — дополнительное числовое значение (loaded_count, skipped_count, processing_ms)
 */

export enum MetricEvent {
  CLAIM = 'claim',
  AUTH = 'auth',
  FILE_UPLOAD = 'file_upload',
  COMMAND = 'command',
  SPAM = 'spam',
  TIMING = 'timing',
  SYSTEM_ERROR = 'system_error',
}

/**
 * Данные для записи метрики в Analytics Engine.
 *
 * Все поля опциональны — записываются только переданные.
 */
/**
 * Данные для записи метрики в Analytics Engine.
 * Все поля опциональны — записываются только переданные.
 */
export interface MetricData {
  userId?: number;
  role?: string;
  detail?: string;
  result?: string;
  username?: string;
  value?: number;
}

/**
 * Сервис для записи бизнес-метрик в Cloudflare Analytics Engine.
 *
 * Все вызовы fire-and-forget (неблокирующие) — не требуют await,
 * не добавляют latency к ответу пользователя.
 *
 * Типы событий (event_type → blob1):
 *   claim         — выдача промокода (blob3: discount_type, blob4: result)
 *   auth          — аутентификация (blob3: auth_source, blob4: result)
 *   file_upload   — загрузка файла (blob3: file_type, blob4: result)
 *   command       — команда бота (blob3: command_name)
 *   spam          — срабатывание антиспама
 *   timing        — профилирование (blob3: step_name, double2: elapsed_ms)
 *   system_error  — необработанная ошибка grammY (blob4: result)
 *
 * Схема data point:
 *   index1: username    — Telegram username (ключ семплирования per-user); если не задан — user_id
 *   blob1:  event_type    — категория события
 *   blob2:  role          — роль пользователя
 *   blob3:  detail        — специфика события (discount_type / auth_source / command / file_type / step)
 *   blob4:  result        — исход (success / fail / denied / not_found / error / limit_exceeded / no_codes)
 *   blob5:  user_id       — Telegram user_id
 *   double1: count        — всегда 1
 *   double2: value        — дополнительное числовое значение (loaded_count, processing_ms)
 */
export class MetricsService {
  private binding: AnalyticsEngineDataset;
  private enabled: boolean;

  constructor(binding: AnalyticsEngineDataset | undefined, enabled = true) {
    this.binding = binding as AnalyticsEngineDataset;
    this.enabled = enabled && !!binding;
  }

  track(event: MetricEvent, data: MetricData = {}): void {
    if (!this.enabled) return;

    this.binding.writeDataPoint({
      indexes: [data.username || String(data.userId ?? 0)],
      blobs: [event, data.role ?? '', data.detail ?? '', data.result ?? '', String(data.userId ?? 0)],
      doubles: [1, data.value ?? 0],
    });
  }

  claim(
    userId: number,
    role: string,
    discountType: string,
    result: string,
    username?: string
  ): void {
    this.track(MetricEvent.CLAIM, { userId, role, detail: discountType, result, username });
  }

  auth(userId: number, authSource: string, result: string, role?: string, username?: string): void {
    this.track(MetricEvent.AUTH, { userId, role, detail: authSource, result, username });
  }

  fileUpload(userId: number, fileType: string, result: string, loadedCount?: number): void {
    this.track(MetricEvent.FILE_UPLOAD, {
      userId,
      role: 'admin',
      detail: fileType,
      result,
      value: loadedCount,
    });
  }

  /**
   * Записывает временную метку для профилирования.
   *
   * @param step — название шага (xlsx_parse, db_batch, etc.)
   * @param elapsedMs — прошедшее время в мс (0 для старта)
   */
  timing(step: string, elapsedMs = 0): void {
    if (!this.enabled) return;
    this.binding.writeDataPoint({
      indexes: ['0'],
      blobs: ['timing', 'file_processing', step, '', ''],
      doubles: [1, elapsedMs],
    });
  }

  command(userId: number, role: string, commandName: string, username?: string): void {
    this.track(MetricEvent.COMMAND, { userId, role, detail: commandName, result: '', username });
  }

  spam(userId: number): void {
    this.track(MetricEvent.SPAM, { userId });
  }
}
