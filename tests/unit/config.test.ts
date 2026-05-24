/**
 * @vitest-environment node
 * @see src/config.ts
 */
import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../src/config';

describe('loadConfig', () => {
  const baseEnv: Record<string, string> = {
    BOT_TOKEN: 'test-token',
    WEBHOOK_SECRET: 'test-secret',
    ADMINS: '["@admin"]',
    CURRENT_YEAR: '2026',
    REQUEST_LIMIT_SECONDS: '0.1',
    AGREEMOD_URL: 'http://test/api/contacts/search',
    AGREEMOD_LOGIN: 'login',
    AGREEMOD_PASSWORD: 'pass',
    LIMITS_ORG: '{"total": -1, "percentage": -1, "first_wave_price": -1, "minimal_price": -1}',
    LIMITS_HR: '{"total": -1, "percentage": -1, "first_wave_price": 0, "minimal_price": 0}',
    LIMITS_VOLUNTEER: '{"total": 5, "percentage": 3, "first_wave_price": 0, "minimal_price": 0}',
    DISCOUNT_PERCENTAGE_BUTTON: '20%',
    DISCOUNT_FIRST_WAVE_PRICE_BUTTON: 'Цена первой волны',
    DISCOUNT_MINIMAL_PRICE_BUTTON: 'Минимальная цена',
    HARDCODED_ORG_LIST: '',
    HARDCODED_HR_LIST: '',
    HARDCODED_VOLUNTEER_LIST: '',
    HR_ROLE_NAMES: '',
    HR_DIRECTION_UUID: '',
  };

  it('загружает корректный конфиг без ошибок', () => {
    const config = loadConfig(baseEnv);
    expect(config.botToken).toBe('test-token');
    expect(config.admins).toEqual(['@admin']);
    expect(config.currentYear).toBe(2026);
  });

  it('выбрасывает ошибку при отсутствии обязательной переменной', () => {
    const env = { ...baseEnv };
    delete env.BOT_TOKEN;
    expect(() => loadConfig(env)).toThrow('BOT_TOKEN');
  });

  it('выбрасывает ошибку при невалидном JSON в лимитах', () => {
    const env = { ...baseEnv, LIMITS_VOLUNTEER: 'not-json' };
    expect(() => loadConfig(env)).toThrow('невалидный JSON');
  });

  it('выбрасывает ошибку при отсутствии поля в лимитах', () => {
    const env = { ...baseEnv, LIMITS_VOLUNTEER: '{"total": 5}' };
    expect(() => loadConfig(env)).toThrow('percentage');
  });

  it('выбрасывает ошибку при невалидном CURRENT_YEAR', () => {
    const env = { ...baseEnv, CURRENT_YEAR: 'abc' };
    expect(() => loadConfig(env)).toThrow('CURRENT_YEAR');
  });

  it('выбрасывает ошибку при невалидном ADMINS', () => {
    const env = { ...baseEnv, ADMINS: 'not-json' };
    expect(() => loadConfig(env)).toThrow('ADMINS');
  });
});
