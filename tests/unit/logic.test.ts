/**
 * @vitest-environment node
 * @see src/logic.ts — roleFromAgreemod, roleFromHardcoded, parseCsv, detectPercentage
 */
import { describe, expect, it } from 'vitest';
import { detectPercentage, parseCsv, roleFromAgreemod, roleFromHardcoded } from '../../src/logic';
import { mockConfig } from '../helpers';

/** Минимальная мок-конфигурация для тестов roleFromAgreemod */

describe('roleFromAgreemod', () => {
  const contact = (role: string | null, volunteer: string[] = [], organize: string[] = []) => ({
    uuid: 'test',
    nickname: 'test',
    lastname: '',
    name: '',
    telegram: null,
    email: null,
    second_email: null,
    phone_number: null,
    role,
    volunteer,
    organize,
  });

  it('возвращает org для организатора', () => {
    expect(roleFromAgreemod(contact('организатор'), mockConfig())).toBe('org');
  });

  it('возвращает volunteer для волонтёра без hr-признаков', () => {
    expect(roleFromAgreemod(contact('волонтёр', ['OTHER_DIRECTION']), mockConfig())).toBe(
      'volunteer'
    );
  });

  it('возвращает hr по UUID направления', () => {
    expect(
      roleFromAgreemod(
        contact('волонтёр', ['5597c445-8212-4852-a73a-237fe0afb812']),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('hr');
  });

  it('возвращает volunteer если UUID направления не совпадает', () => {
    expect(roleFromAgreemod(contact('волонтёр', ['OTHER_DIRECTION']), mockConfig())).toBe(
      'volunteer'
    );
  });

  it('возвращает volunteer если hrDirectionUuid пуст', () => {
    expect(roleFromAgreemod(contact('волонтёр', ['HR_SERVICE']), mockConfig())).toBe('volunteer');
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

// ============================================================================
// detectPercentage
// ============================================================================

describe('detectPercentage', () => {
  it('% mark → true', () => {
    expect(detectPercentage('20%')).toBe(true);
    expect(detectPercentage('15%')).toBe(true);
  });

  it('₽ / руб → false', () => {
    expect(detectPercentage('800₽')).toBe(false);
    expect(detectPercentage('500 руб')).toBe(false);
  });

  it('≤1 → true', () => {
    expect(detectPercentage('0.2')).toBe(true);
    expect(detectPercentage('1')).toBe(true);
    expect(detectPercentage('0.5')).toBe(true);
  });

  it('≤100 → true (third level)', () => {
    expect(detectPercentage('20')).toBe(true);
    expect(detectPercentage('50')).toBe(true);
    expect(detectPercentage('100')).toBe(true);
  });

  it('>100 without markers → false', () => {
    expect(detectPercentage('200')).toBe(false);
    expect(detectPercentage('800')).toBe(false);
    expect(detectPercentage('10200')).toBe(false);
  });

  it('empty → false', () => {
    expect(detectPercentage('')).toBe(false);
  });

  it('non-numeric without markers → false', () => {
    expect(detectPercentage('abc')).toBe(false);
  });
});

// ============================================================================
// parseCsv (ticketscloud: 2 columns)
// ============================================================================

describe('parseCsv', () => {
  it('парсит валидный CSV (ticketscloud)', async () => {
    const csv = 'HKFWGUFXX,800\nSLKFGHXXX,20';
    const result = await parseCsv(csv);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.code).toBe('HKFWGUFXX');
    expect(result.rows[0]?.amount).toBe(800);
    expect(result.rows[0]?.isPercentage).toBe(false);
    expect(result.rows[0]?.rawValue).toBe('800');
    expect(result.rows[1]?.code).toBe('SLKFGHXXX');
    expect(result.rows[1]?.amount).toBe(20);
    expect(result.rows[1]?.isPercentage).toBe(true);
    expect(result.rows[1]?.rawValue).toBe('20');
  });

  it('пропускает заголовок', async () => {
    const csv = 'code,amount\nCODE1,100';
    const result = await parseCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE1');
  });

  it('пропускает строки с недостаточным количеством колонок', async () => {
    const csv = 'CODE1\nCODE2,20';
    const result = await parseCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE2');
  });

  it('пропускает строку с невалидным значением скидки', async () => {
    const csv = 'CODE1,abc';
    const result = await parseCsv(csv);
    expect(result.rows).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toContain('невалидное значение');
  });

  it('пропускает строки с пустыми полями', async () => {
    const csv = ',\nCODE1,20';
    const result = await parseCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE1');
  });

  it('возвращает пустой результат для пустого CSV', async () => {
    const result = await parseCsv('');
    expect(result.rows).toEqual([]);
  });
});
