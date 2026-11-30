/**
 * @vitest-environment node
 * @see src/config.ts
 */
import { describe, expect, it } from 'vitest';
import { type AppPublicConfig, loadConfig } from '../../src/config';

const appConfig: AppPublicConfig = {
  requestLimitSeconds: 0.1,
  hrDirectionUuid: '',
  currentYear: 2026,
  orgStatuses: ['организатор', 'бригадир', 'зам. руководителя'],
  volunteerStatuses: [
    'волонтёр',
    'волонтёр нефед. локации',
    'медик',
    'лектор',
    'лидер нефед. локации',
  ],
  discountTypes: [
    { id: 'percent20', discountName: '20%', category: 'percentage' },
    { id: 'first_wave_price', discountName: 'Цена первой волны', category: 'fixed' },
    { id: 'minimal_price', discountName: 'Минимальная цена', category: 'fixed' },
  ],
  limits: {
    org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
    hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
    volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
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

  it('выбрасывает ошибку если discountTypes пуст', () => {
    expect(() => loadConfig(baseEnv, { ...appConfig, discountTypes: [] }, hardcodedLists)).toThrow(
      'discountTypes'
    );
  });

  it('выбрасывает ошибку при дублирующемся id в discountTypes', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          discountTypes: [
            { id: 'percent20', discountName: '20%', category: 'percentage' },
            { id: 'percent20', discountName: '20% again', category: 'fixed' },
          ],
        },
        hardcodedLists
      )
    ).toThrow('Дублирующийся');
  });

  it('выбрасывает ошибку при отсутствии поля типа в limits', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          limits: {
            org: { total: -1 },
            hr: { total: -1 },
            volunteer: { total: 5 },
          },
        },
        hardcodedLists
      )
    ).toThrow('отсутствует');
  });

  it('выбрасывает ошибку при некорректной категории', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          discountTypes: [
            { id: 'percent20', discountName: '20%', category: 'invalid' as 'percentage' },
          ],
        },
        hardcodedLists
      )
    ).toThrow('категория');
  });

  it('выбрасывает ошибку при отсутствии total в limits', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          limits: {
            org: { percent20: -1, first_wave_price: -1, minimal_price: -1 } as Record<
              string,
              number
            >,
            hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
            volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
          },
        },
        hardcodedLists
      )
    ).toThrow('отсутствует поле total');
  });

  it('выбрасывает ошибку при нецелом значении лимита', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          limits: {
            org: { total: 1.5, percent20: -1, first_wave_price: -1, minimal_price: -1 },
            hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
            volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
          },
        },
        hardcodedLists
      )
    ).toThrow('Некорректный лимит');
  });

  it('выбрасывает ошибку при значении лимита меньше -1', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          limits: {
            org: { total: -2, percent20: -1, first_wave_price: -1, minimal_price: -1 },
            hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
            volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
          },
        },
        hardcodedLists
      )
    ).toThrow('Некорректный лимит');
  });

  // ─── Валидация orgStatuses / volunteerStatuses ───

  it('выбрасывает ошибку при пустом orgStatuses', () => {
    expect(() => loadConfig(baseEnv, { ...appConfig, orgStatuses: [] }, hardcodedLists)).toThrow(
      'orgStatuses'
    );
  });

  it('выбрасывает ошибку при пустом volunteerStatuses', () => {
    expect(() =>
      loadConfig(baseEnv, { ...appConfig, volunteerStatuses: [] }, hardcodedLists)
    ).toThrow('volunteerStatuses');
  });

  it('выбрасывает ошибку при пустой строке в orgStatuses', () => {
    expect(() =>
      loadConfig(baseEnv, { ...appConfig, orgStatuses: ['организатор', ''] }, hardcodedLists)
    ).toThrow('orgStatuses');
  });

  it('выбрасывает ошибку при пустой строке в volunteerStatuses', () => {
    expect(() =>
      loadConfig(baseEnv, { ...appConfig, volunteerStatuses: [''] }, hardcodedLists)
    ).toThrow('volunteerStatuses');
  });

  it('выбрасывает ошибку при пересечении orgStatuses и volunteerStatuses', () => {
    expect(() =>
      loadConfig(
        baseEnv,
        {
          ...appConfig,
          orgStatuses: ['организатор', 'волонтёр'],
          volunteerStatuses: ['волонтёр'],
        },
        hardcodedLists
      )
    ).toThrow('одновременно');
  });
});
