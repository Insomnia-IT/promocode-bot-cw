/**
 * Интеграционные тесты с Agreemod API.
 *
 * Три группы:
 *   1. Структурные — проверяют контракт ответа (работают с любым пользователем)
 *   2. Per-user — проверяют authenticateUser pipeline для всех тестовых пользователей
 *   3. participations — проверяют формат и наличие direction_uuid
 *
 * Запуск:
 *   AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass npm test
 *
 * Для запуска нужны:
 *   - AGREEMOD_LOGIN / AGREEMOD_PASSWORD — env vars
 *   - tests/fixtures/test-users.json — файл с пользователями (см. example)
 *
 * Фикстура: массив объектов
 *   {"username": "...", "expectedRole": "org|hr|volunteer|null", "hardcodedGroups": ["org"|"hr"|"volunteer"]}
 *
 * Если одно из условий не выполнено — тесты пропускаются.
 *
 * @vitest-environment node
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgreemodClient } from '../../src/agreemod';
import type { AppConfig } from '../../src/config';
import { authenticateUser } from '../../src/logic';
import type { AgreemodContact } from '../../src/types';

// ─── Config ───

const AGREEMOD_URL = process.env.AGREEMOD_URL ?? 'http://agreemod-dev.insomniafest.ru/api/v1';
const AGREEMOD_LOGIN = process.env.AGREEMOD_LOGIN ?? '';
const AGREEMOD_PASSWORD = process.env.AGREEMOD_PASSWORD ?? '';

// ─── Fixture ───

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FIXTURE_PATH = resolve(__dirname, '..', 'fixtures', 'test-users.json');

interface TestUserFixture {
  username: string;
  expectedRole: 'org' | 'hr' | 'volunteer' | null;
  hardcodedGroups: ('org' | 'hr' | 'volunteer')[];
}

let TEST_USERS: TestUserFixture[] = [];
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

function makeConfig(user: TestUserFixture): AppConfig {
  return {
    botToken: '',
    webhookSecret: '',
    admins: [],
    requestLimitSeconds: 0.1,
    agreemodUrl: AGREEMOD_URL,
    agreemodLogin: '',
    agreemodPassword: '',
    hrDirectionUuid: HR_DIRECTION_UUID,
    currentYear: 2026,
    orgStatuses: ['организатор', 'бригадир', 'зам. руководителя'],
    volunteerStatuses: [
      'волонтёр',
      'волонтёр нефед. локации',
      'медик',
      'лектор',
      'лидер нефед. локации',
    ],
    limits: {
      org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
    },
    discountTypes: [
      { id: 'percent20', discountName: '20%', category: 'percentage' as const },
      { id: 'first_wave_price', discountName: 'FP', category: 'fixed' as const },
      { id: 'minimal_price', discountName: 'MP', category: 'fixed' as const },
    ],
    orgList: user.hardcodedGroups.includes('org') ? [user.username] : [],
    hrList: user.hardcodedGroups.includes('hr') ? [user.username] : [],
    volunteerList: user.hardcodedGroups.includes('volunteer') ? [user.username] : [],
  };
}

// ─── Тесты ───

describe.skipIf(!shouldRun)('Agreemod API — интеграционные тесты', () => {
  const client = new AgreemodClient(AGREEMOD_URL, AGREEMOD_LOGIN, AGREEMOD_PASSWORD);
  const firstUser = TEST_USERS[0];

  // ─── Группа 1: Структура ответа (всегда pass) ───

  describe('Группа 1: Структура ответа', () => {
    it('И1: возвращает null при запросе несуществующего пользователя', async () => {
      const result = await client.getPerson('nonexistent_user_12345_xyz');
      expect(result).toBeNull();
    }, 15000);

    it('И2: возвращает объект для известного пользователя', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      expect(result?.nickname).toBeDefined();
    }, 15000);

    it('И3: uuid — валидный UUID', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      expect(UUID_RE.test((result as AgreemodContact).uuid)).toBe(true);
    }, 15000);

    it('И4: volunteer — массив (строки)', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      expect(Array.isArray((result as AgreemodContact).volunteer)).toBe(true);
    }, 15000);

    it('И5: organize — массив (строки)', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      expect(Array.isArray((result as AgreemodContact).organize)).toBe(true);
    }, 15000);

    it('И6: email, telegram, phone_number — строка или null', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      for (const field of ['email', 'telegram', 'phone_number'] as const) {
        const val = (result as AgreemodContact)[field];
        expect(val === null || typeof val === 'string').toBe(true);
      }
    }, 15000);

    it('И7: role — одно из допустимых значений', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      expect(['организатор', 'волонтёр', null]).toContain((result as AgreemodContact).role);
    }, 15000);

    it('participations — массив', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      expect(Array.isArray((result as AgreemodContact).participations)).toBe(true);
    }, 15000);
  });

  // ─── Группа 2: Per-user authenticateUser pipeline ───

  describe('Группа 2: authenticateUser pipeline для всех пользователей', () => {
    for (const user of TEST_USERS) {
      it(`${user.username}: authenticateUser → ${user.expectedRole}`, async () => {
        const config = makeConfig(user);
        const result = await authenticateUser(user.username, 'Full Name', 1, config, client);

        if (user.expectedRole === null) {
          expect(result.person).toBeNull();
          expect(result.errorText).toBeDefined();
        } else {
          expect(result.person).not.toBeNull();
          expect((result.person as NonNullable<typeof result.person>).role).toBe(user.expectedRole);
        }
      }, 15000);
    }
  });

  // ─── Группа 3: participations — формат direction_uuid ───

  describe('Группа 3: participations — формат и роль', () => {
    it('participations[].year — число', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      for (const p of (result as AgreemodContact).participations) {
        expect(typeof p.year).toBe('number');
      }
    }, 15000);

    it('participations[].direction_uuid — валидный UUID (если есть)', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      for (const p of (result as AgreemodContact).participations) {
        if (p.direction_uuid) {
          expect(UUID_RE.test(p.direction_uuid)).toBe(true);
        }
      }
    }, 15000);

    it('participations[].role — непустая строка', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      for (const p of (result as AgreemodContact).participations) {
        expect(typeof p.role).toBe('string');
        expect(p.role.length).toBeGreaterThan(0);
      }
    }, 15000);

    it('А4: canary — participations-based HR-детекция', async () => {
      const result = await client.getPerson(firstUser.username);
      expect(result).not.toBeNull();
      const contact = result as AgreemodContact;
      const hasHrUuid = contact.participations.some(
        (p) => p.direction_uuid?.toLowerCase() === HR_DIRECTION_UUID.toLowerCase()
      );

      if (hasHrUuid) {
        console.warn('API вернул direction_uuid — direction-based HR-детекция возможна');
      } else {
        console.warn(
          'participations не содержат HR UUID — HR будет определяться через hardcoded-списки'
        );
      }

      expect(true).toBe(true);
    }, 15000);
  });
});
