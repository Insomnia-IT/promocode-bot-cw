/**
 * @vitest-environment node
 * @see src/logic.ts — roleFromAgreemod, roleFromHardcoded, parseCsv, detectPercentage
 */
import { describe, expect, it } from 'vitest';
import {
  buildConfigText,
  detectPercentage,
  parseCsv,
  roleFromAgreemod,
  roleFromHardcoded,
} from '../../src/logic';
import { mockConfig } from '../helpers';

/** Минимальная мок-конфигурация для тестов roleFromAgreemod */

describe('roleFromAgreemod', () => {
  const makeContact = (
    participations: { role: string; direction_uuid?: string; year?: number }[]
  ) => ({
    uuid: 'test',
    nickname: 'test',
    lastname: '',
    name: '',
    telegram: null,
    email: null,
    second_email: null,
    phone_number: null,
    role: null,
    volunteer: [],
    organize: [],
    participations: participations.map((p) => ({
      year: p.year ?? 2026,
      direction_uuid: p.direction_uuid ?? '',
      role: p.role,
    })),
  });

  it('возвращает null при пустых participations', () => {
    expect(roleFromAgreemod(makeContact([]), mockConfig())).toBeNull();
  });

  it('возвращает org для участия с ролью "организатор"', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'организатор' }]), mockConfig())).toBe('org');
  });

  it('возвращает org для участия с ролью "бригадир"', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'бригадир' }]), mockConfig())).toBe('org');
  });

  it('возвращает org для участия с ролью "зам. руководителя"', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'зам. руководителя' }]), mockConfig())).toBe(
      'org'
    );
  });

  it('возвращает volunteer для участия с ролью "лидер нефед. локации"', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'лидер нефед. локации' }]), mockConfig())).toBe(
      'volunteer'
    );
  });

  it('возвращает volunteer для участия с ролью "медик"', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'медик' }]), mockConfig())).toBe('volunteer');
  });

  it('возвращает hr для волонтёра с совпадающим hrDirectionUuid', () => {
    expect(
      roleFromAgreemod(
        makeContact([{ role: 'волонтёр', direction_uuid: '5597c445-8212-4852-a73a-237fe0afb812' }]),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('hr');
  });

  it('возвращает volunteer для волонтёра с другим direction_uuid', () => {
    expect(
      roleFromAgreemod(
        makeContact([{ role: 'волонтёр', direction_uuid: 'OTHER_DIRECTION' }]),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('volunteer');
  });

  it('возвращает volunteer для волонтёра если hrDirectionUuid пуст', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'волонтёр' }]), mockConfig())).toBe('volunteer');
  });

  it('возвращает null для неизвестной роли', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'свои (плюсодин)' }]), mockConfig())).toBeNull();
  });

  it('возвращает hr если HR-участие идёт после обычного волонтёрского (регрессия)', () => {
    expect(
      roleFromAgreemod(
        makeContact([
          { role: 'волонтёр', direction_uuid: 'OTHER_DIRECTION' },
          { role: 'волонтёр', direction_uuid: '5597c445-8212-4852-a73a-237fe0afb812' },
        ]),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('hr');
  });

  it('возвращает hr если HR-участие последнее среди трёх волонтёрских', () => {
    expect(
      roleFromAgreemod(
        makeContact([
          { role: 'волонтёр', direction_uuid: 'DIR_A' },
          { role: 'волонтёр', direction_uuid: 'DIR_B' },
          { role: 'волонтёр', direction_uuid: '5597c445-8212-4852-a73a-237fe0afb812' },
        ]),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('hr');
  });

  it('возвращает volunteer если все волонтёрские участия без HR-направления', () => {
    expect(
      roleFromAgreemod(
        makeContact([
          { role: 'волонтёр', direction_uuid: 'DIR_A' },
          { role: 'волонтёр', direction_uuid: 'DIR_B' },
        ]),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('volunteer');
  });

  it('возвращает org если org-участие идёт после волонтёрского с HR', () => {
    expect(
      roleFromAgreemod(
        makeContact([
          { role: 'волонтёр', direction_uuid: '5597c445-8212-4852-a73a-237fe0afb812' },
          { role: 'организатор' },
        ]),
        mockConfig({ hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812' })
      )
    ).toBe('org');
  });

  it('org приоритетнее volunteer при смешанных участиях', () => {
    expect(
      roleFromAgreemod(
        makeContact([{ role: 'волонтёр', direction_uuid: 'OTHER' }, { role: 'организатор' }]),
        mockConfig()
      )
    ).toBe('org');
  });

  it('возвращает null если participations только за другой год', () => {
    expect(
      roleFromAgreemod(makeContact([{ role: 'волонтёр', year: 2025 }]), mockConfig())
    ).toBeNull();
  });

  it('игнорирует регистр статусов', () => {
    expect(roleFromAgreemod(makeContact([{ role: 'Организатор' }]), mockConfig())).toBe('org');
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

// ============================================================================
// buildConfigText
// ============================================================================

describe('buildConfigText', () => {
  it('содержит текущий год', async () => {
    const cfg = mockConfig({ currentYear: 2026 });
    const text = await buildConfigText(cfg);
    expect(text).toContain('2026');
  });

  it('содержит orgStatuses как список с bullet', async () => {
    const cfg = mockConfig({
      orgStatuses: ['организатор', 'бригадир'],
      volunteerStatuses: ['волонтёр'],
    });
    const text = await buildConfigText(cfg);
    expect(text).toContain('Организаторы (orgStatuses)');
    expect(text).toContain('• организатор');
    expect(text).toContain('• бригадир');
    expect(text).not.toMatch(/организатор, бригадир/);
  });

  it('содержит volunteerStatuses как список с bullet', async () => {
    const cfg = mockConfig({
      orgStatuses: ['организатор'],
      volunteerStatuses: ['волонтёр', 'медик'],
    });
    const text = await buildConfigText(cfg);
    expect(text).toContain('Волонтёры (volunteerStatuses)');
    expect(text).toContain('• волонтёр');
    expect(text).toContain('• медик');
    expect(text).not.toMatch(/волонтёр, медик/);
  });

  it('содержит типы скидок с категорией', async () => {
    const cfg = mockConfig();
    const text = await buildConfigText(cfg);
    expect(text).toContain('20%');
    expect(text).toContain('percentage');
    expect(text).toContain('Цена первой волны');
    expect(text).toContain('fixed');
  });

  it('содержит лимиты в виде списка по ролям', async () => {
    const cfg = mockConfig();
    const text = await buildConfigText(cfg);
    expect(text).toContain('Лимиты (limits)');
    expect(text).toContain('org:');
    expect(text).toContain('  • total: ∞');
    expect(text).toContain('  • 20%: ∞');
    expect(text).toContain('  • Цена первой волны: ∞');
    expect(text).toContain('  • Минимальная цена: ∞');
    expect(text).toContain('hr:');
    expect(text).toContain('volunteer:');
    expect(text).toContain('  • total: 5');
    expect(text).toContain('  • 20%: 3');
    expect(text).toContain('∞=безлимит');
    expect(text).toContain('0=нет доступа');
  });

  it('показывает предупреждение если Agreemod URL не задан', async () => {
    const cfg = mockConfig({ useAgreemod: true, agreemodUrl: '' });
    const text = await buildConfigText(cfg);
    expect(text).toContain('⚠️ не настроен');
    expect(text).toContain('(пусто)');
  });
});
