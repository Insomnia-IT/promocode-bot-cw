/**
 * Интеграционные тесты с Agreemod API.
 *
 * Три группы:
 *   1. Структурные — проверяют контракт ответа (работают с любым пользователем)
 *   2. Пер-юзер — проверяют roleFromAgreemod для всех тестовых пользователей
 *   3. Формат vol/organize — проверяют что entries — строки (любого формата)
 *
 * Запуск:
 *   AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass npm test
 *
 * Для запуска нужны:
 *   - AGREEMOD_LOGIN / AGREEMOD_PASSWORD — env vars
 *   - tests/fixtures/test-users.json — файл с именами пользователей (см. example)
 *
 * Если одно из условий не выполнено — тесты пропускаются.
 *
 * @vitest-environment node
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgreemodClient } from '../../src/agreemod';
import { roleFromAgreemod } from '../../src/logic';
import type { AgreemodContact } from '../../src/types';

// ─── Config ───

const AGREEMOD_URL = process.env.AGREEMOD_URL ?? 'http://agreemod-dev.insomniafest.ru/api/v1';
const AGREEMOD_LOGIN = process.env.AGREEMOD_LOGIN ?? '';
const AGREEMOD_PASSWORD = process.env.AGREEMOD_PASSWORD ?? '';

// ─── Fixture ───

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FIXTURE_PATH = resolve(__dirname, '..', 'fixtures', 'test-users.json');

let TEST_USERS: string[] = [];
if (existsSync(FIXTURE_PATH)) {
  try {
    const raw = readFileSync(FIXTURE_PATH, 'utf-8');
    TEST_USERS = JSON.parse(raw);
  } catch {
    TEST_USERS = [];
  }
}

const hasCredentials = AGREEMOD_LOGIN !== '' && AGREEMOD_PASSWORD !== '';
const shouldRun = hasCredentials && TEST_USERS.length > 0;

// ─── Helpers ───

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HR_DIRECTION_UUID = '5597c445-8212-4852-a73a-237fe0afb812';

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

async function fetchContact(client: AgreemodClient, username: string): Promise<AgreemodContact> {
  const result = await client.getPerson(username);
  expect(result, `Пользователь ${username} не найден через API`).not.toBeNull();
  return result as NonNullable<typeof result>;
}

// ─── Тесты ───

describe.skipIf(!shouldRun)('Agreemod API — интеграционные тесты', () => {
  const client = new AgreemodClient(AGREEMOD_URL, AGREEMOD_LOGIN, AGREEMOD_PASSWORD);

  // ─── Группа 1: Структура ответа (всегда pass) ───

  describe('Группа 1: Структура ответа', () => {
    const testUser = TEST_USERS[0];

    it('И1: возвращает null при запросе несуществующего пользователя', async () => {
      const result = await client.getPerson('nonexistent_user_12345_xyz');
      expect(result).toBeNull();
    }, 15000);

    it('И2: возвращает объект для известного пользователя', async () => {
      const result = await fetchContact(client, testUser);
      expect(result.nickname).toBeDefined();
    }, 15000);

    it('И3: uuid — валидный UUID', async () => {
      const result = await fetchContact(client, testUser);
      expect(UUID_RE.test(result.uuid)).toBe(true);
    }, 15000);

    it('И4: volunteer — массив', async () => {
      const result = await fetchContact(client, testUser);
      expect(Array.isArray(result.volunteer)).toBe(true);
    }, 15000);

    it('И5: organize — массив', async () => {
      const result = await fetchContact(client, testUser);
      expect(Array.isArray(result.organize)).toBe(true);
    }, 15000);

    it('И6: email, telegram, phone_number — строка или null', async () => {
      const result = await fetchContact(client, testUser);
      for (const field of ['email', 'telegram', 'phone_number'] as const) {
        const val = result[field];
        expect(val === null || typeof val === 'string').toBe(true);
      }
    }, 15000);

    it('И7: role — одно из допустимых значений', async () => {
      const result = await fetchContact(client, testUser);
      expect(['организатор', 'волонтёр', null]).toContain(result.role);
    }, 15000);
  });

  // ─── Группа 2: Пер-юзер проверка roleFromAgreemod ───

  describe('Группа 2: roleFromAgreemod для всех пользователей', () => {
    for (const username of TEST_USERS) {
      it(`${username}: roleFromAgreemod маппинг корректен`, async () => {
        const result = await fetchContact(client, username);
        const role = roleFromAgreemod(result, makeConfig());

        if (result.role === 'организатор') {
          expect(role).toBe('org');
        } else if (result.role === 'волонтёр') {
          expect(['volunteer', 'hr']).toContain(role);
        } else {
          expect(role).toBeNull();
        }
      }, 15000);
    }
  });

  // ─── Группа 3: Формат volunteer/organize ───

  describe('Группа 3: volunteer/organize entries — строки (любой формат)', () => {
    const testUser = TEST_USERS[0];

    it('volunteer содержит строки', async () => {
      const result = await fetchContact(client, testUser);
      for (const entry of result.volunteer) {
        expect(typeof entry).toBe('string');
        expect(entry.length).toBeGreaterThan(0);
      }
    }, 15000);

    it('organize содержит строки', async () => {
      const result = await fetchContact(client, testUser);
      for (const entry of result.organize) {
        expect(typeof entry).toBe('string');
        expect(entry.length).toBeGreaterThan(0);
      }
    }, 15000);

    it('⏳ canary: если vol/org стали UUID — обнови код и тесты', async () => {
      const result = await fetchContact(client, testUser);
      const allEntries = [...result.volunteer, ...result.organize];
      const someAreUuid = allEntries.length > 0 && allEntries.every((e) => UUID_RE.test(e));

      if (someAreUuid) {
        console.warn(
          '⚠️  vol/org теперь содержат UUID — API починили! ' +
            'Обнови roleFromAgreemod и тесты для полноценной direction-based HR-детекции.'
        );
      }

      // Не падает — только предупреждает
      expect(true).toBe(true);
    }, 15000);
  });
});
