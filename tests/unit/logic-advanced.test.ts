/**
 * @vitest-environment node
 * @see src/logic.ts — canClaim, authenticateUser, issueCode, parseTicketscloud,
 *                       getAvailableDiscountTypes, parseAmount, buildStatText
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockConfig, mockDb, mockPerson } from '../helpers';
import {
  canClaim,
  authenticateUser,
  issueCode,
  parseTicketscloud,
  loadPromocodes,
  getAvailableDiscountTypes,
  parseAmount,
  buildStatText,
  formatStatsTable,
} from '../../src/logic';
import type { AgreemodClient } from '../../src/agreemod';
import { AgreemodError } from '../../src/agreemod';

// ============================================================================
// canClaim
// ============================================================================

describe('canClaim', () => {
  const typeId = 'percentage';
  const person = mockPerson('volunteer');
  const db = mockDb();
  const cfg = mockConfig();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('отклоняет если limits[typeId] === 0', async () => {
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: 5, percentage: 0, first_wave_price: 0, minimal_price: 0 } },
    });
    expect(await canClaim(person, typeId, cfg, db)).toBe(false);
  });

  it('пропускает если limits[typeId] === -1', async () => {
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 } },
    });
    expect(await canClaim(person, typeId, cfg, db)).toBe(true);
  });

  it('отклоняет если исчерпан общий лимит', async () => {
    const d = mockDb({ getTotalClaimed: vi.fn().mockResolvedValue(5) });
    expect(await canClaim(person, typeId, cfg, d)).toBe(false);
  });

  it('отклоняет если исчерпан лимит на тип', async () => {
    const d = mockDb({ getTotalClaimed: vi.fn().mockResolvedValue(1), getClaimedByType: vi.fn().mockResolvedValue(3) });
    expect(await canClaim(person, typeId, cfg, d)).toBe(false);
  });

  it('пропускает для org с безлимитом', async () => {
    expect(await canClaim(mockPerson('org'), 'first_wave_price', cfg, db)).toBe(true);
  });
});

// ============================================================================
// getAvailableDiscountTypes
// ============================================================================

describe('getAvailableDiscountTypes', () => {
  it('возвращает типы с ненулевым лимитом для volunteer', () => {
    const result = getAvailableDiscountTypes(mockPerson('volunteer'), mockConfig());
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('percentage');
  });

  it('возвращает все типы для org', () => {
    expect(getAvailableDiscountTypes(mockPerson('org'), mockConfig())).toHaveLength(3);
  });

  it('возвращает пустой массив если все лимиты 0', () => {
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: 0, percentage: 0, first_wave_price: 0, minimal_price: 0 } },
    });
    expect(getAvailableDiscountTypes(mockPerson('volunteer'), cfg)).toHaveLength(0);
  });
});

// ============================================================================
// parseTicketscloud
// ============================================================================

describe('parseTicketscloud', () => {
  it('парсит sample.xlsx с фиксированными кодами', async () => {
    const fs = await import('node:fs');
    const buffer = fs.readFileSync('tests/promocodes-fixed.xlsx').buffer as ArrayBuffer;
    const result = await parseTicketscloud(buffer, 'xlsx', 20000);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows[0].code).toBe('abyrvalg');
    expect(result.rows[0].amount).toBe(10200);
  });

  it('парсит sample.xlsx с процентными кодами', async () => {
    const fs = await import('node:fs');
    const buffer = fs.readFileSync('tests/promocodes-percent.xlsx').buffer as ArrayBuffer;
    const result = await parseTicketscloud(buffer, 'xlsx', 20000);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows[0]).toBeDefined();
    expect(result.rows[0].amount).toBe(20); // 0.2 * 100
  });

  it('выбрасывает ошибку при превышении лимита', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Код', 'Скидка'], ['C1', 100]]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    await expect(parseTicketscloud(buf.buffer, 'xlsx', 0)).rejects.toThrow('Слишком много кодов');
  });

  it('возвращает пустой результат для файла без данных', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Код', 'Скидка']]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTicketscloud(buf.buffer, 'xlsx', 20000);
    expect(result.rows).toHaveLength(0);
  });
});

// ============================================================================
// parseAmount
// ============================================================================

describe('parseAmount', () => {
  it('возвращает 800 для строки "800"', () => { expect(parseAmount('800')).toBe(800); });
  it('возвращает 20 для строки "0.2"', () => { expect(parseAmount('0.2')).toBe(20); });
  it('возвращает 50 для строки "0.5"', () => { expect(parseAmount('0.5')).toBe(50); });
  it('возвращает null для "abc"', () => { expect(parseAmount('abc')).toBeNull(); });
});

// ============================================================================
// formatStatsTable
// ============================================================================

describe('formatStatsTable', () => {
  it('форматирует таблицу статистики', () => {
    const result = formatStatsTable([
      { type_id: 'percentage', buttonText: '20%', total: 100, free: 45, used: 55 },
    ]);
    expect(result).toContain('20%');
    expect(result).toContain('100');
    expect(result).toContain('45');
    expect(result).toContain('55');
  });
});