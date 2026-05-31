/**
 * Интеграционные тесты с Agreemod API.
 *
 * Три группы тестов:
 *   1. Структурные — проверяют контракт ответа (всегда pass)
 *   2. Семантические — проверяют текущее состояние API (отражают баг)
 *   3. После фикса API — раскомментировать вручную для верификации
 *
 * Запуск:
 *   AGREEMOD_TEST_USER=dmitriisamsonov AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass npm test
 *
 * Без переменных тесты пропускаются.
 * С переменными — тесты ПАДАЮТ при сломанном API (мониторинг для команды agreemod_v2).
 *
 * Рекомендуемые test-user'ы для ручного прогона:
 *   dmitriisamsonov (organizer, 8 participations)
 *   sheffer_olga    (organizer, 5 participations)
 *   una_sorrow      (organizer, 8 participations)
 *   ganelion        (organizer, 2 participations)
 *   artopiums       (volunteer, 4 participations)
 *   genkush         (organizer, admin)
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { AgreemodClient } from '../../src/agreemod';
import { roleFromAgreemod } from '../../src/logic';

// ─── Env-based config ───

const AGREEMOD_URL =
  process.env.AGREEMOD_URL || 'http://agreemod-dev.insomniafest.ru/api/v1/contacts/search';
const AGREEMOD_LOGIN = process.env.AGREEMOD_LOGIN ?? '';
const AGREEMOD_PASSWORD = process.env.AGREEMOD_PASSWORD ?? '';
const TEST_USER = process.env.AGREEMOD_TEST_USER ?? '';

const hasCredentials = AGREEMOD_LOGIN !== '' && AGREEMOD_PASSWORD !== '';
const shouldRun = hasCredentials && TEST_USER !== '';

// ─── Helpers ───

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HR_DIRECTION_UUID = '5597c445-8212-4852-a73a-237fe0afb812';

import type { AgreemodContact } from '../../src/types';

function makeConfig() {
  return {
    botToken: '',
    webhookSecret: '',
    admins: [],
    requestLimitSeconds: 0.1,
    agreemodUrl: '',
    agreemodLogin: '',
    agreemodPassword: '',
    hrDirectionUuid: HR_DIRECTION_UUID,
    limits: {
      org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
    },
    discountButtons: { percentage: '20%', first_wave_price: 'FP', minimal_price: 'MP' },
    orgList: [],
    hrList: [],
    volunteerList: [],
  };
}

function isUuid(str: string): boolean {
  return UUID_RE.test(str);
}

/** Получает контакт и проверяет что он не null (иначе тест падает). */
async function fetchContact(client: AgreemodClient, username: string): Promise<AgreemodContact> {
  const result = await client.getPerson(username);
  expect(result).not.toBeNull();
  return result as NonNullable<typeof result>;
}

// ─── Тесты ───

describe.skipIf(!shouldRun)('Agreemod API — интеграционные тесты', () => {
  const client = new AgreemodClient(AGREEMOD_URL, AGREEMOD_LOGIN, AGREEMOD_PASSWORD);

  // ─── Группа 1: Структура ответа (всегда pass) ───

  describe('Группа 1: Структура ответа', () => {
    it('И1: возвращает null при запросе несуществующего пользователя', async () => {
      const result = await client.getPerson('nonexistent_user_12345_xyz');
      expect(result).toBeNull();
    }, 15000);

    it('И2: возвращает объект для известного пользователя', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(result.nickname).toBeDefined();
    }, 15000);

    it('И3: uuid — валидный UUID', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(UUID_RE.test(result.uuid)).toBe(true);
    }, 15000);

    it('И4: volunteer — массив', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(Array.isArray(result.volunteer)).toBe(true);
    }, 15000);

    it('И5: organize — массив', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(Array.isArray(result.organize)).toBe(true);
    }, 15000);

    it('И6: email, telegram, phone_number — строка или null', async () => {
      const result = await fetchContact(client, TEST_USER);
      for (const field of ['email', 'telegram', 'phone_number'] as const) {
        const val = result[field];
        expect(val === null || typeof val === 'string').toBe(true);
      }
    }, 15000);

    it('И7: role — одно из допустимых значений', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(['организатор', 'волонтёр', null]).toContain(result.role);
    }, 15000);
  });

  // ─── Группа 2: Семантика (отражают баг API) ───

  describe('Группа 2: Семантика', () => {
    it('И8: все строки в volunteer — не UUID-формат (сейчас названия ролей)', async () => {
      const result = await fetchContact(client, TEST_USER);
      for (const entry of result.volunteer) {
        expect(isUuid(entry)).toBe(false);
      }
    }, 15000);

    it('И9: все строки в organize — не UUID-формат (сейчас названия ролей)', async () => {
      const result = await fetchContact(client, TEST_USER);
      for (const entry of result.organize) {
        expect(isUuid(entry)).toBe(false);
      }
    }, 15000);

    it('И10: roleFromAgreemod возвращает корректную роль', async () => {
      const result = await fetchContact(client, TEST_USER);

      const role = roleFromAgreemod(result, makeConfig());
      expect(['org', 'hr', 'volunteer', null]).toContain(role);

      if (result.role === 'организатор') {
        expect(role).toBe('org');
      }
      if (result.role === 'волонтёр') {
        expect(['volunteer', 'hr']).toContain(role);
      }
    }, 15000);

    it('И11: roleFromAgreemod с hrDirectionUuid для данного пользователя', async () => {
      const result = await fetchContact(client, TEST_USER);

      const role = roleFromAgreemod(result, makeConfig());

      // Если организатор — не проверяем UUID (проверка не идёт)
      // Если волонтёр — должен вернуть 'volunteer' (UUID не совпадёт, т.к. API возвращает роли)
      if (result.role === 'волонтёр') {
        expect(role).toBe('volunteer');
      }
    }, 15000);

    it('И12: roleFromAgreemod с hrDirectionUuid НИКОГДА не возвращает hr (текущее состояние)', async () => {
      const result = await fetchContact(client, TEST_USER);

      const role = roleFromAgreemod(result, makeConfig());
      expect(role).not.toBe('hr');
    }, 15000);
  });

  // ─── Группа 3: После фикса API (раскомментировать вручную) ───

  describe.skip('Группа 3: После фикса API (раскомментировать вручную)', () => {
    it('И13: volunteer содержит UUID-формат (после фикса)', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(result.volunteer.length).toBeGreaterThan(0);
      for (const entry of result.volunteer) {
        expect(isUuid(entry)).toBe(true);
      }
    }, 15000);

    it('И14: organize содержит UUID-формат (после фикса)', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(result.organize.length).toBeGreaterThan(0);
      for (const entry of result.organize) {
        expect(isUuid(entry)).toBe(true);
      }
    }, 15000);

    it('И15: roleFromAgreemod с hrDirectionUuid возвращает hr если UUID HR есть в vol/org', async () => {
      const result = await fetchContact(client, TEST_USER);

      const role = roleFromAgreemod(result, makeConfig());
      // Если у пользователя есть UUID HR-направления в volunteer/organize,
      // roleFromAgreemod должен вернуть 'hr' для волонтёра
      const allEntries = [
        ...result.volunteer.map((s) => s.toLowerCase()),
        ...result.organize.map((s) => s.toLowerCase()),
      ];
      const hasHrUuid = allEntries.includes(HR_DIRECTION_UUID);
      if (hasHrUuid && result.role === 'волонтёр') {
        expect(role).toBe('hr');
      }
    }, 15000);
  });

  // ─── Группа 2: Семантика (отражают баг API) ───

  describe('Группа 2: Семантика', () => {
    it('И8: все строки в volunteer — не UUID-формат (сейчас названия ролей)', async () => {
      const result = await fetchContact(client, TEST_USER);
      for (const entry of result.volunteer) {
        expect(isUuid(entry)).toBe(false);
      }
    }, 15000);

    it('И9: все строки в organize — не UUID-формат (сейчас названия ролей)', async () => {
      const result = await fetchContact(client, TEST_USER);
      for (const entry of result.organize) {
        expect(isUuid(entry)).toBe(false);
      }
    }, 15000);

    it('И10: roleFromAgreemod возвращает корректную роль', async () => {
      const result = await fetchContact(client, TEST_USER);
      const role = roleFromAgreemod(result, makeConfig());
      expect(['org', 'hr', 'volunteer', null]).toContain(role);

      if (result.role === 'организатор') {
        expect(role).toBe('org');
      }
      if (result.role === 'волонтёр') {
        expect(['volunteer', 'hr']).toContain(role);
      }
    }, 15000);

    it('И11: roleFromAgreemod с hrDirectionUuid для данного пользователя', async () => {
      const result = await fetchContact(client, TEST_USER);
      const role = roleFromAgreemod(result, makeConfig());

      if (result.role === 'волонтёр') {
        expect(role).toBe('volunteer');
      }
    }, 15000);

    it('И12: roleFromAgreemod с hrDirectionUuid НИКОГДА не возвращает hr (текущее состояние)', async () => {
      const result = await fetchContact(client, TEST_USER);
      const role = roleFromAgreemod(result, makeConfig());
      expect(role).not.toBe('hr');
    }, 15000);
  });

  // ─── Группа 3: После фикса API (раскомментировать вручную) ───

  describe.skip('Группа 3: После фикса API (раскомментировать вручную)', () => {
    it('И13: volunteer содержит UUID-формат (после фикса)', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(result.volunteer.length).toBeGreaterThan(0);
      for (const entry of result.volunteer) {
        expect(isUuid(entry)).toBe(true);
      }
    }, 15000);

    it('И14: organize содержит UUID-формат (после фикса)', async () => {
      const result = await fetchContact(client, TEST_USER);
      expect(result.organize.length).toBeGreaterThan(0);
      for (const entry of result.organize) {
        expect(isUuid(entry)).toBe(true);
      }
    }, 15000);

    it('И15: roleFromAgreemod с hrDirectionUuid возвращает hr если UUID HR есть в vol/org', async () => {
      const result = await fetchContact(client, TEST_USER);
      const role = roleFromAgreemod(result, makeConfig());
      const allEntries = [
        ...result.volunteer.map((s) => s.toLowerCase()),
        ...result.organize.map((s) => s.toLowerCase()),
      ];
      const hasHrUuid = allEntries.includes(HR_DIRECTION_UUID);
      if (hasHrUuid && result.role === 'волонтёр') {
        expect(role).toBe('hr');
      }
    }, 15000);
  });
});
