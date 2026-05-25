/**
 * @vitest-environment node
 * @see src/logic.ts — roleFromAgreemod, roleFromHardcoded, parseCsv
 */
import { describe, it, expect } from 'vitest';
import { roleFromAgreemod, roleFromHardcoded, parseCsv } from '../../src/logic';
import { DiscountType } from '../../src/types';
import type { AppConfig } from '../../src/config';

/** Минимальная мок-конфигурация для тестов roleFromAgreemod */
function mockConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    botToken: '', webhookSecret: '', admins: [],
    requestLimitSeconds: 0.1, agreemodUrl: 'http://test', agreemodLogin: '', agreemodPassword: '',
    hrRoleNames: [], hrDirectionUuid: '',
    limits: {
      org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
    },
    discountButtons: { percentage: '20%', first_wave_price: 'FP', minimal_price: 'MP' },
    orgList: [], hrList: [], volunteerList: [],
    ...overrides,
  };
}

describe('roleFromAgreemod', () => {
  const contact = (role: string | null, volunteer: string[] = [], organize: string[] = []) => ({
    uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
    email: null, second_email: null, phone_number: null,
    role, volunteer, organize,
  });

  it('возвращает org для организатора', () => {
    expect(roleFromAgreemod(contact('организатор'), mockConfig())).toBe('org');
  });

  it('возвращает volunteer для волонтёра без hr-признаков', () => {
    expect(roleFromAgreemod(
      contact('волонтёр', ['OTHER_DIRECTION']),
      mockConfig()
    )).toBe('volunteer');
  });

  it('возвращает hr по названию роли (v2)', () => {
    expect(roleFromAgreemod(
      contact('волонтёр', ['hr-волонтёр']),
      mockConfig({ hrRoleNames: ['hr-волонтёр'] })
    )).toBe('hr');
  });

  it('возвращает hr по UUID направления (v1)', () => {
    expect(roleFromAgreemod(
      contact('волонтёр', ['25cbe86e-2a0f-4685-b0b1-b8d496d96923']),
      mockConfig({ hrDirectionUuid: '25cbe86e-2a0f-4685-b0b1-b8d496d96923' })
    )).toBe('hr');
  });

  it('возвращает volunteer если hrRoleNames и hrDirectionUuid не заданы', () => {
    expect(roleFromAgreemod(
      contact('волонтёр', ['HR_SERVICE']),
      mockConfig()
    )).toBe('volunteer');
  });

  it('возвращает null при неизвестной роли', () => {
    expect(roleFromAgreemod(contact('неизвестно'), mockConfig())).toBeNull();
  });

  it('возвращает null при role = null', () => {
    expect(roleFromAgreemod(contact(null), mockConfig())).toBeNull();
  });
});

describe('roleFromHardcoded', () => {
  const orgList = ['alice', 'diana'];
  const hrList = ['bob', 'diana'];
  const volList = ['charlie'];

  it('возвращает org если в org-списке', () => {
    expect(roleFromHardcoded('alice', orgList, hrList, volList)).toBe('org');
  });

  it('возвращает hr если только в hr-списке', () => {
    expect(roleFromHardcoded('bob', orgList, hrList, volList)).toBe('hr');
  });

  it('возвращает volunteer если только в volunteer-списке', () => {
    expect(roleFromHardcoded('charlie', orgList, hrList, volList)).toBe('volunteer');
  });

  it('приоритет org > hr (diana в обоих списках)', () => {
    expect(roleFromHardcoded('diana', orgList, hrList, volList)).toBe('org');
  });

  it('возвращает null если нигде нет', () => {
    expect(roleFromHardcoded('eve', orgList, hrList, volList)).toBeNull();
  });

  it('игнорирует регистр', () => {
    expect(roleFromHardcoded('ALICE', orgList, hrList, volList)).toBe('org');
  });
});

describe('parseCsv', () => {
  it('парсит валидный CSV', () => {
    const csv = 'HKFWGUFXX,800,first_wave_price\nSLKFGHXXX,20,percentage';
    const result = parseCsv(csv);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]!.code).toBe('HKFWGUFXX');
    expect(result.rows[0]!.amount).toBe(800);
    expect(result.rows[0]!.type).toBe(DiscountType.FIRST_WAVE_PRICE);
    expect(result.rows[1]!.code).toBe('SLKFGHXXX');
    expect(result.rows[1]!.amount).toBe(20);
    expect(result.rows[1]!.type).toBe(DiscountType.PERCENTAGE);
  });

  it('пропускает заголовок', () => {
    const csv = 'code,value,type\nCODE1,100,minimal_price';
    const result = parseCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.code).toBe('CODE1');
  });

  it('пропускает строки с недостаточным количеством колонок', () => {
    const csv = 'CODE1,800\nCODE2,20,percentage';
    const result = parseCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.code).toBe('CODE2');
  });
});
