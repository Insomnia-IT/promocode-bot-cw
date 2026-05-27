/**
 * @vitest-environment node
 * @see src/logic.ts — roleFromAgreemod, roleFromHardcoded
 */
import { describe, it, expect } from 'vitest';
import { mockConfig } from '../helpers';
import { roleFromAgreemod, roleFromHardcoded } from '../../src/logic';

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
    expect(roleFromAgreemod(contact('волонтёр', ['OTHER_DIRECTION']), mockConfig())).toBe('volunteer');
  });

  it('возвращает hr по UUID направления (v1)', () => {
    expect(
      roleFromAgreemod(
        contact('волонтёр', ['25cbe86e-2a0f-4685-b0b1-b8d496d96923']),
        mockConfig({ hrDirectionUuid: '25cbe86e-2a0f-4685-b0b1-b8d496d96923' })
      )
    ).toBe('hr');
  });

  it('возвращает volunteer если hrDirectionUuid не задан', () => {
    expect(
      roleFromAgreemod(contact('волонтёр', ['HR_SERVICE']), mockConfig())
    ).toBe('volunteer');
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