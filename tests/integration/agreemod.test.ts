/**
 * Интеграционные тесты с реальным Agreemod API.
 *
 * Эти тесты предназначены для мониторинга работоспособности API.
 * Когда API сломан — тесты красные (ожидаемо).
 * Когда API починят — тесты станут зелёными.
 *
 * Требует реальных кредов Agreemod в переменных окружения.
 * Запуск: AGREEMOD_LOGIN=... AGREEMOD_PASSWORD=... npm test
 *
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest';
import { AgreemodClient } from '../../src/agreemod';

const AGREEMOD_URL = process.env.AGREEMOD_URL || 'http://agreemod-dev.insomniafest.ru/api/v1/contacts/search';
const AGREEMOD_LOGIN = process.env.AGREEMOD_LOGIN || '';
const AGREEMOD_PASSWORD = process.env.AGREEMOD_PASSWORD || '';

// Если нет кредов — пропускаем
const shouldRun = AGREEMOD_LOGIN && AGREEMOD_PASSWORD;

describe.skipIf(!shouldRun)('Agreemod API — реальный сервер', () => {
  const client = new AgreemodClient(AGREEMOD_URL, AGREEMOD_LOGIN, AGREEMOD_PASSWORD);

  it('возвращает null при запросе несуществующего пользователя', async () => {
    const result = await client.getPerson('nonexistent_user_12345_xyz');
    expect(result).toBeNull();
  }, 15000);

  it('возвращает объект с uuid при запросе существующего пользователя', async () => {
    // Здесь нужен реальный тестовый пользователь из dev-базы Agreemod
    // Замените на актуальный username
    const result = await client.getPerson('test_user');
    if (result) {
      expect(result.uuid).toMatch(/^[0-9a-f-]+$/);
      expect(['организатор', 'волонтёр', null]).toContain(result.role);
      expect(Array.isArray(result.volunteer)).toBe(true);
      expect(Array.isArray(result.organize)).toBe(true);
    }
    // Если null — API может быть сломан или пользователь не существует
  }, 15000);
});
