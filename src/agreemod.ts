import type { AgreemodContact, ParticipationShort } from './types';

/**
 * HTTP-клиент для Agreemod API.
 *
 * Выполняет запрос к /contacts/search для поиска пользователя
 * по Telegram @username.
 *
 * Контракт: GET /api/v1/contacts/search?telegram={username},
 * HTTP Basic Auth, JSON-ответ.
 * Возвращает объект AgreemodContact или null (пользователь не найден).
 *
 * @see tests/integration/agreemod.test.ts — мониторинг состояния API
 */

/** Результат проверки соединения с Agreemod API. */
export interface AgreemodHealth {
  ok: boolean;
  /** Человекочитаемый статус: 'Доступен', 'Ошибка авторизации',
   * 'Недоступен: HTTP ...', 'Недоступен: 504 Gateway Timeout ...',
   * 'Таймаут: сервер не ответил за 5 с' */
  status: string;
}

/** Ответ Agreemod API при ошибке или пустом результате. */
export class AgreemodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgreemodError';
  }
}

/**
 * Клиент Agreemod API.
 *
 * @param baseUrl — базовый URL сервера (без эндпоинта),
 *   например https://agreemod-dev.insomniafest.ru/api/v1/
 * @param login — HTTP Basic Auth логин
 * @param password — HTTP Basic Auth пароль
 */
export class AgreemodClient {
  private baseUrl: string;
  private login: string;
  private password: string;

  constructor(baseUrl: string, login: string, password: string) {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    this.login = login;
    this.password = password;
  }

  /**
   * Ищет пользователя по Telegram @username.
   *
   * @param telegram — никнейм (без @)
   * @param year — опциональный год участия для фильтрации
   * @returns данные пользователя или null если не найден
   * @throws {AgreemodError} при ошибке сети или невалидном ответе
   */
  async getPerson(telegram: string, year?: number): Promise<AgreemodContact | null> {
    const auth = btoa(`${this.login}:${this.password}`);

    const url = new URL('contacts/search', this.baseUrl);
    url.searchParams.set('telegram', telegram);
    if (year !== undefined) url.searchParams.set('year', String(year));

    const response = await fetch(url.toString(), {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(5000),
    }).catch((e) => {
      throw new AgreemodError(`Ошибка сети: ${e instanceof Error ? e.message : String(e)}`);
    });

    if (!response.ok) {
      throw new AgreemodError(`Agreemod API вернул ${response.status}`);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new AgreemodError('Невалидный JSON в ответе Agreemod API');
    }

    if (body === null || body === undefined) {
      return null;
    }

    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new AgreemodError('Неожиданный формат ответа Agreemod API');
    }

    const contact = body as Record<string, unknown>;

    if (!contact.uuid || typeof contact.uuid !== 'string') {
      return null;
    }

    const rawParts = contact.participations;
    const participations: ParticipationShort[] = Array.isArray(rawParts)
      ? (rawParts as ParticipationShort[])
      : [];

    return {
      uuid: contact.uuid as string,
      nickname: (contact.nickname as string) ?? '',
      lastname: (contact.lastname as string) ?? '',
      name: (contact.name as string) ?? '',
      telegram: (contact.telegram as string | null) ?? null,
      email: (contact.email as string | null) ?? null,
      second_email: (contact.second_email as string | null) ?? null,
      phone_number: (contact.phone_number as string | null) ?? null,
      role: (contact.role as string | null) ?? null,
      volunteer: Array.isArray(contact.volunteer) ? (contact.volunteer as string[]) : [],
      organize: Array.isArray(contact.organize) ? (contact.organize as string[]) : [],
      participations,
    };
  }

  /**
   * Проверяет доступность Agreemod API.
   *
   * Выполняет запрос к contacts/search с заведомо несуществующим
   * telegram-username. API возвращает 200 с null body (пользователь не найден),
   * что подтверждает работоспособность и связки auth, и самого эндпоинта.
   *
   * @returns AgreemodHealth с ok и человекочитаемым статусом
   */
  async checkConnection(): Promise<AgreemodHealth> {
    const auth = btoa(`${this.login}:${this.password}`);

    const url = new URL('contacts/search', this.baseUrl);
    url.searchParams.set('telegram', '_healthcheck_');

    try {
      const response = await fetch(url.toString(), {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(5000),
      });

      if (response.status === 200) {
        return { ok: true, status: 'Доступен' };
      }
      if (response.status === 401) {
        return { ok: false, status: 'Ошибка авторизации' };
      }
      if (response.status === 504) {
        return { ok: false, status: 'Недоступен: 504 Gateway Timeout (таймаут nginx)' };
      }

      return { ok: false, status: `Недоступен: HTTP ${response.status}` };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'TimeoutError') {
        return { ok: false, status: 'Таймаут: сервер не ответил за 5 с' };
      }
      return {
        ok: false,
        status: `Недоступен: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }
}
