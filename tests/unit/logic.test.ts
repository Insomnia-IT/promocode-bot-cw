/**
 * @vitest-environment node
 * @see src/logic.ts — roleFromAgreemod, roleFromHardcoded, parseCsv
 */
import { describe, it, expect } from 'vitest';
import { roleFromAgreemod, roleFromHardcoded, parseCsv } from '../../src/logic';
import { DiscountType } from '../../src/types';

describe('roleFromAgreemod', () => {
  it('возвращает org для организатора', () => {
    expect(roleFromAgreemod({
      uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
      email: null, second_email: null, phone_number: null,
      role: 'организатор', volunteer: [], organize: [],
    })).toBe('org');
  });

  it('возвращает volunteer для волонтёра без HR_SERVICE', () => {
    expect(roleFromAgreemod({
      uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
      email: null, second_email: null, phone_number: null,
      role: 'волонтёр', volunteer: ['OTHER_DIRECTION'], organize: [],
    })).toBe('volunteer');
  });

  it('возвращает hr для волонтёра с HR_SERVICE', () => {
    expect(roleFromAgreemod({
      uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
      email: null, second_email: null, phone_number: null,
      role: 'волонтёр', volunteer: ['HR_SERVICE'], organize: [],
    })).toBe('hr');
  });

  it('возвращает hr если HR_SERVICE в organize', () => {
    expect(roleFromAgreemod({
      uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
      email: null, second_email: null, phone_number: null,
      role: 'волонтёр', volunteer: [], organize: ['HR_SERVICE'],
    })).toBe('hr');
  });

  it('возвращает null при неизвестной роли', () => {
    expect(roleFromAgreemod({
      uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
      email: null, second_email: null, phone_number: null,
      role: 'неизвестно', volunteer: [], organize: [],
    })).toBeNull();
  });

  it('возвращает null при role = null', () => {
    expect(roleFromAgreemod({
      uuid: 'test', nickname: 'test', lastname: '', name: '', telegram: null,
      email: null, second_email: null, phone_number: null,
      role: null, volunteer: [], organize: [],
    })).toBeNull();
  });
});

describe('roleFromHardcoded', () => {
  const orgList = ['alice'];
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
    expect(result).toHaveLength(2);
    expect(result[0]!.code).toBe('HKFWGUFXX');
    expect(result[0]!.amount).toBe(800);
    expect(result[0]!.type).toBe(DiscountType.FIRST_WAVE_PRICE);
    expect(result[1]!.code).toBe('SLKFGHXXX');
    expect(result[1]!.amount).toBe(20);
    expect(result[1]!.type).toBe(DiscountType.PERCENTAGE);
  });

  it('пропускает заголовок', () => {
    const csv = 'code,value,type\nCODE1,100,minimal_price';
    const result = parseCsv(csv);
    expect(result).toHaveLength(1);
    expect(result[0]!.code).toBe('CODE1');
  });

  it('пропускает строки с недостаточным количеством колонок', () => {
    const csv = 'CODE1,800\nCODE2,20,percentage';
    const result = parseCsv(csv);
    expect(result).toHaveLength(1);
    expect(result[0]!.code).toBe('CODE2');
  });
});
