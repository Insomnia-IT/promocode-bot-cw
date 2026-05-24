/**
 * @vitest-environment node
 * @see src/config.ts
 */
import { describe, it, expect } from 'vitest';
import { loadConfig, type AppPublicConfig } from '../../src/config';

const appConfig: AppPublicConfig = {
  requestLimitSeconds: 0.1,
  hrRoleNames: [],
  hrDirectionUuid: '',
  limits: {
    org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
    hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
    volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
  },
  discountButtons: {
    percentage: '20%',
    first_wave_price: 'Цена первой волны',
    minimal_price: 'Минимальная цена',
  },
};

const hardcodedLists = { orgList: [], hrList: [], volunteerList: [] };

describe('loadConfig', () => {
  const baseEnv: Record<string, string> = {
    BOT_TOKEN: 'test-token',
    WEBHOOK_SECRET: 'test-secret',
    ADMINS: '@admin',
    AGREEMOD_URL: 'http://test/api/contacts/search',
    AGREEMOD_LOGIN: 'login',
    AGREEMOD_PASSWORD: 'pass',
  };

  it('загружает корректный конфиг без ошибок', () => {
    const config = loadConfig(baseEnv, appConfig, hardcodedLists);
    expect(config.botToken).toBe('test-token');
    expect(config.admins).toEqual(['admin']);
    expect(config.limits.volunteer.total).toBe(5);
  });

  it('выбрасывает ошибку при отсутствии обязательного секрета', () => {
    const env = { ...baseEnv };
    delete env.BOT_TOKEN;
    expect(() => loadConfig(env, appConfig, hardcodedLists)).toThrow('BOT_TOKEN');
  });

  it('парсит ADMINS из запятой-списка', () => {
    const env = { ...baseEnv, ADMINS: '@admin1,admin2,@admin3' };
    const config = loadConfig(env, appConfig, hardcodedLists);
    expect(config.admins).toEqual(['admin1', 'admin2', 'admin3']);
  });

  it('возвращает пустой admins для пустой строки', () => {
    const env = { ...baseEnv, ADMINS: '' };
    const config = loadConfig(env, appConfig, hardcodedLists);
    expect(config.admins).toEqual([]);
  });
});
