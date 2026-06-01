/**
 * @vitest-environment node
 * @see src/config.ts
 */
import { describe, it, expect } from 'vitest';
import { loadConfig, type AppPublicConfig } from '../../src/config';

const appConfig: AppPublicConfig = {
  requestLimitSeconds: 0.1,
  hrDirectionUuid: '',
  discountTypes: [
    { id: 'percentage', buttonText: '20%', category: 'percentage' },
    { id: 'first_wave_price', buttonText: 'FP', category: 'fixed' },
    { id: 'minimal_price', buttonText: 'MP', category: 'fixed' },
  ],
  limits: {
    org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
    hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
    volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
  },
  maxUploadCodes: 20000,
};

const hardcodedLists = { orgList: [], hrList: [], volunteerList: [] };

describe('loadConfig', () => {
  const baseEnv: Record<string, string> = {
    BOT_TOKEN: 'test-token',
    ADMINS: '@admin',
    WEBHOOK_SECRET: 'test-secret',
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

  it('выбрасывает ошибку при пустых discountTypes', () => {
    const cfg = { ...appConfig, discountTypes: [] };
    expect(() => loadConfig(baseEnv, cfg, hardcodedLists)).toThrow('discountTypes');
  });

  it('парсит ADMINS с запятыми и пробелами в пустой массив', () => {
    const env = { ...baseEnv, ADMINS: ' , , ' };
    const config = loadConfig(env, appConfig, hardcodedLists);
    expect(config.admins).toEqual([]);
  });

  it('обрабатывает отсутствие опциональных секретов', () => {
    const env = { BOT_TOKEN: 'test', ADMINS: '@admin' };
    const config = loadConfig(env, appConfig, hardcodedLists);
    expect(config.webhookSecret).toBe('');
    expect(config.agreemodUrl).toBe('');
    expect(config.agreemodLogin).toBe('');
    expect(config.agreemodPassword).toBe('');
  });
});