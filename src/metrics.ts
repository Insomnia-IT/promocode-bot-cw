/**
 * Сервис для записи бизнес-метрик в D1 (log_event).
 *
 * Все вызовы fire-and-forget (неблокирующие) — обёрнуты в ctx.waitUntil(),
 * не добавляют latency к ответу пользователя.
 */

export enum MetricEvent {
  CLAIM = 'claim',
  AUTH = 'auth',
  FILE_UPLOAD = 'file_upload',
  COMMAND = 'command',
  SPAM = 'spam',
  SYSTEM_ERROR = 'system_error',
}

/**
 * Данные для записи метрики в D1.
 * Все поля опциональны — записываются только переданные.
 */
export interface MetricData {
  userId?: number;
  role?: string;
  detail?: string;
  result?: string;
  username?: string;
}

/**
 * Сервис для записи бизнес-метрик в D1 (log_event).
 *
 * Все вызовы fire-and-forget через ctx.waitUntil().
 *
 * Типы событий:
 *   claim         — выдача промокода (detail: discount_type, result: исход)
 *   auth          — аутентификация (detail: source, result: исход)
 *   file_upload   — загрузка файла (detail: file_type, result: исход)
 *   command       — команда бота (detail: command_name)
 *   spam          — срабатывание антиспама
 *   system_error  — необработанная ошибка (result: 'error')
 */
export class MetricsService {
  private db: D1Database;
  private ctx: ExecutionContext;
  private enabled: boolean;

  constructor(db: D1Database, ctx: ExecutionContext, enabled = true) {
    this.db = db;
    this.ctx = ctx;
    this.enabled = enabled;
  }

  setCtx(ctx: ExecutionContext): void {
    this.ctx = ctx;
  }

  track(event: MetricEvent, data: MetricData = {}): void {
    if (!this.enabled || !this.db || !this.ctx) return;

    this.ctx.waitUntil(
      this.db
        .prepare(
          `INSERT INTO log_event (user_id, event_type, role, detail, result, username, created_dt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))`
        )
        .bind(
          data.userId ?? null,
          event,
          data.role ?? '',
          data.detail ?? '',
          data.result ?? '',
          data.username ?? ''
        )
        .run()
    );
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

  fileUpload(userId: number, fileType: string, result: string): void {
    this.track(MetricEvent.FILE_UPLOAD, {
      userId,
      role: 'admin',
      detail: fileType,
      result,
    });
  }

  command(userId: number, role: string, commandName: string, username?: string): void {
    this.track(MetricEvent.COMMAND, { userId, role, detail: commandName, result: '', username });
  }

  spam(userId: number): void {
    this.track(MetricEvent.SPAM, { userId });
  }
}
