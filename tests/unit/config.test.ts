/**
 * @vitest-environment node
 * @see src/config.ts
 */
import { describe, expect, it } from 'vitest';
import { type AppPublicConfig, loadConfig } from '../../src/config';

const appConfig: AppPublicConfig = {
  requestLimitSeconds: 0.1,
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
    env.BOT_TOKEN = undefined;
    expect(() => loadConfig(env, appConfig, hardcodedLists)).toThrow('BOT_TOKEN');
  });

  it('парсит ADMINS из запятой-списка', () => {
    const env = { ...baseEnv, ADMINS: '@admin1,admin2,@admin3' };
    const config = loadConfig(env, appConfig, hardcodedLists);
    expect(config.admins).toEqual(['admin1', 'admin2', 'admin3']);
  });

  it('выбрасывает ошибку при пустом ADMINS', () => {
    const env = { ...baseEnv, ADMINS: '' };
    expect(() => loadConfig(env, appConfig, hardcodedLists)).toThrow('ADMINS');
  });

  it('устанавливает пустые дефолты для опциональных полей', () => {
    const env: Record<string, string> = { BOT_TOKEN: 'token', ADMINS: '@admin' };
    const config = loadConfig(env, appConfig, hardcodedLists);
    expect(config.webhookSecret).toBe('');
    expect(config.agreemodUrl).toBe('');
    expect(config.agreemodLogin).toBe('');
    expect(config.agreemodPassword).toBe('');
    expect(config.orgList).toEqual([]);
    expect(config.hrList).toEqual([]);
    expect(config.volunteerList).toEqual([]);
  });
});
