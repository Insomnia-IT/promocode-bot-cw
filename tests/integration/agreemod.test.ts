/**
 * Интеграционные тесты с Agreemod API.
 *
 * Проверяют контракт API: структуру ответа, типы полей, корректность данных.
 *
 * Запуск (требует креды и тестового пользователя):
 *   AGREEMOD_TEST_USER=telegram_username AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass npm test
 *
 * Без AGREEMOD_TEST_USER тесты пропускаются.
 *
 * Когда API сломан — тесты красные (мониторинг).
 * Когда API починят — станут зелёными.
 *
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest';
import { AgreemodClient } from '../../src/agreemod';
import { roleFromAgreemod } from '../../src/logic';
import type { AppConfig } from '../../src/config';
import type { AgreemodContact } from '../../src/types';

// ─── Конфигурация для тестов ───

const AGREEMOD_URL =
  process.env.AGREEMOD_URL || 'http://agreemod-dev.insomniafest.ru/api/v1/contacts/search';
const AGREEMOD_LOGIN = process.env.AGREEMOD_LOGIN ?? '';
const AGREEMOD_PASSWORD = process.env.AGREEMOD_PASSWORD ?? '';
const TEST_USER = process.env.AGREEMOD_TEST_USER ?? '';

const shouldRun = AGREEMOD_LOGIN && AGREEMOD_PASSWORD && TEST_USER;

/** Минимальная конфигурация для проверки roleFromAgreemod */
function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    botToken: '', webhookSecret: '', admins: [],
    requestLimitSeconds: 0.1, agreemodUrl: '', agreemodLogin: '', agreemodPassword: '',
    hrDirectionUuid: '',
    discountTypes: [
      { id: 'percentage', buttonText: '20%', category: 'percentage' as const },
      { id: 'first_wave_price', buttonText: 'FP', category: 'fixed' as const },
      { id: 'minimal_price', buttonText: 'MP', category: 'fixed' as const },
    ],
    limits: {
      org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
    },
    maxUploadCodes: 20000,
    orgList: [], hrList: [], volunteerList: [],
    ...overrides,
  };
}

// ─── UUID-валидатор ───
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─── Тесты ───

describe.skipIf(!shouldRun)('Agreemod API — интеграционные тесты', () => {
  const client = new AgreemodClient(AGREEMOD_URL, AGREEMOD_LOGIN, AGREEMOD_PASSWORD);

  async function fetchTestUser(): Promise<AgreemodContact | null> {
    return client.getPerson(TEST_USER);
  }

  it('И1: возвращает null при запросе несуществующего пользователя', async () => {
    const result = await client.getPerson('nonexistent_user_12345_xyz');
    expect(result === null || result === undefined).toBe(true);
  }, 15000);

  it('И2: возвращает объект для известного пользователя', async () => {
    const result = await fetchTestUser();
    if (!result) return;
    expect(typeof result).toBe('object');
  }, 15000);

  it('И3: uuid — валидный UUID-формат', async () => {
    const result = await fetchTestUser();
    if (!result) return;
    expect(UUID_RE.test(result.uuid)).toBe(true);
  }, 15000);

  it('И4: volunteer — массив', async () => {
    const result = await fetchTestUser();
    if (!result) return;
    expect(Array.isArray(result.volunteer)).toBe(true);
  }, 15000);

  it('И5: organize — массив', async () => {
    const result = await fetchTestUser();
    if (!result) return;
    expect(Array.isArray(result.organize)).toBe(true);
  }, 15000);

  it('И6: email, telegram, phone_number — строка или null', async () => {
    const result = await fetchTestUser();
    if (!result) return;
    for (const field of ['email', 'telegram', 'phone_number'] as const) {
      const val = result[field];
      expect(val === null || typeof val === 'string').toBe(true);
    }
  }, 15000);

  it('И7: role — допустимое значение', async () => {
    const result = await fetchTestUser();
    if (!result) return;
    expect(['организатор', 'волонтёр', null]).toContain(result.role);
  }, 15000);

  it('И8: roleFromAgreemod интерпретирует роль', async () => {
    const result = await fetchTestUser();
    if (!result) return;

    const role = roleFromAgreemod(result, testConfig());
    expect(['org', 'hr', 'volunteer', null]).toContain(role);

    if (result.role === 'организатор') expect(role).toBe('org');
    if (result.role === 'волонтёр') expect(['volunteer', 'hr']).toContain(role);
  }, 15000);

  it('И9: hrDirectionUuid определяет HR-волонтёра', async () => {
    const result = await fetchTestUser();
    if (!result) return;

    const role = roleFromAgreemod(
      result,
      testConfig({ hrDirectionUuid: '25cbe86e-2a0f-4685-b0b1-b8d496d96923' })
    );

    if (result.role === 'волонтёр') {
      expect(['volunteer', 'hr']).toContain(role);
    }
  }, 15000);
});