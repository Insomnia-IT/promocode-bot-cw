import type { AgreemodContact } from './types';

/**
 * HTTP-клиент для Agreemod API.
 *
 * Выполняет запрос к /contacts/search для поиска пользователя
 * по Telegram @username.
 *
 * ВАЖНО: Agreemod API на момент написания сломан (баг person.notion_id).
 * Существует orphaned-коммит с исправлением, но он не вмёрджен.
 * Пока API не починен — бот полагается на hardcoded-списки.
 * Когда API заработает — бот автоматически начнёт его использовать.
 *
 * @see tests/integration/agreemod.test.ts — мониторинг состояния API
 */

/** Ответ Agreemod API при ошибке или пустом результате. */
export class AgreemodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgreemodError';
  }
}

/** Пользователь не найден в Agreemod. */
export class UserNotFoundError extends AgreemodError {
  constructor() {
    super('Пользователь не найден');
    this.name = 'UserNotFoundError';
  }
}

/**
 * Клиент Agreemod API.
 */
export class AgreemodClient {
  private baseUrl: string;
  private login: string;
  private password: string;

  constructor(baseUrl: string, login: string, password: string) {
    this.baseUrl = baseUrl;
    this.login = login;
    this.password = password;
  }

  /**
   * Ищет пользователя по Telegram @username.
   *
   * @param telegram — никнейм (без @)
   * @returns данные пользователя или null если не найден
   * @throws {AgreemodError} при ошибке сети или невалидном ответе
   */
  async getPerson(telegram: string): Promise<AgreemodContact | null> {
    const auth = btoa(`${this.login}:${this.password}`);

    let response: Response;
    try {
      response = await fetch(
        `${this.baseUrl}?telegram=${encodeURIComponent(telegram)}`,
        {
          headers: { Authorization: `Basic ${auth}` },
        }
      );
    } catch (e) {
      throw new AgreemodError(
        `Ошибка сети: ${e instanceof Error ? e.message : String(e)}`
      );
    }

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new AgreemodError(
        `Agreemod API вернул ${response.status}`
      );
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
      volunteer: Array.isArray(contact.volunteer) ? contact.volunteer as string[] : [],
      organize: Array.isArray(contact.organize) ? contact.organize as string[] : [],
    };
  }
}
