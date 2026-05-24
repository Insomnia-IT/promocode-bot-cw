/**
 * @vitest-environment node
 * @see src/db.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { Database } from '../../src/db';
import { DiscountType } from '../../src/types';

function mockD1Statement(returnValue: unknown = undefined) {
  const stmt = {
    bind: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue(returnValue),
    run: vi.fn().mockResolvedValue(undefined),
    all: vi.fn().mockResolvedValue({ results: returnValue ?? [] }),
  };
  return stmt;
}

function mockD1Database(overrides: Partial<ReturnType<typeof mockD1Statement>> = {}) {
  const stmt = mockD1Statement();
  Object.assign(stmt, overrides);
  return {
    prepare: vi.fn().mockReturnValue(stmt),
    exec: vi.fn().mockResolvedValue(undefined),
    batch: vi.fn().mockResolvedValue([]),
  };
}

function createDb(d1: ReturnType<typeof mockD1Database>) {
  return new Database(d1 as unknown as D1Database);
}

describe('Database', () => {
  describe('init', () => {
    it('выполняет все стейтменты схемы через exec()', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.init();
      // 9 стейтментов (5 CREATE + 4 INSERT)
      expect(d1.exec).toHaveBeenCalledTimes(9);
    });
  });

  describe('upsertUser', () => {
    it('вызывает prepare → bind → run', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.upsertUser(123, 'test', 'Test User');
      expect(d1.prepare).toHaveBeenCalled();
      expect(d1.prepare().bind).toHaveBeenCalled();
      expect(d1.prepare().run).toHaveBeenCalled();
    });
  });

  describe('logActivity', () => {
    it('записывает сообщение в лог', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.logActivity(123, '/start');
      expect(d1.prepare).toHaveBeenCalled();
      expect(d1.prepare().bind).toHaveBeenCalled();
    });
  });

  describe('getTotalClaimed', () => {
    it('возвращает количество', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 5 });
      const db = createDb(d1);
      const result = await db.getTotalClaimed(123, 2026);
      expect(result).toBe(5);
    });

    it('возвращает 0 если нет записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getTotalClaimed(123, 2026);
      expect(result).toBe(0);
    });
  });

  describe('getClaimedByType', () => {
    it('возвращает количество для типа', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 3 });
      const db = createDb(d1);
      const result = await db.getClaimedByType(123, DiscountType.PERCENTAGE, 2026);
      expect(result).toBe(3);
    });
  });

  describe('getFreeCode', () => {
    it('возвращает код если есть свободный', async () => {
      const mockCode = { id: 1, code: 'TEST', amount: 20, type: 0, year: 2026, created_by: null, create_dt: '', used_by: null, used_dt: null };
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(mockCode);
      const db = createDb(d1);
      const result = await db.getFreeCode(DiscountType.PERCENTAGE, 2026);
      expect(result).toEqual(mockCode);
    });

    it('возвращает null если нет свободных', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getFreeCode(DiscountType.PERCENTAGE, 2026);
      expect(result).toBeNull();
    });
  });

  describe('claimCode', () => {
    it('выполняет UPDATE и INSERT в batch', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.claimCode(1, 123, DiscountType.PERCENTAGE, 2026);
      expect(d1.batch).toHaveBeenCalled();
    });
  });

  describe('archiveUnusedCodes', () => {
    it('обновляет type на ARCHIVED для неиспользованных кодов указанного типа', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.archiveUnusedCodes(DiscountType.FIRST_WAVE_PRICE);
      expect(d1.prepare).toHaveBeenCalled();
      expect(d1.prepare().bind).toHaveBeenCalledWith(DiscountType.ARCHIVED, DiscountType.FIRST_WAVE_PRICE);
    });
  });

  describe('getClaimStats', () => {
    it('возвращает массив строк статистики', async () => {
      const rows = [{ username: 'alice', user_id: 1, claim_count: 3, code_type: 'PERCENTAGE' }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getClaimStats(2026);
      expect(result).toEqual(rows);
    });
  });

  describe('getSummaryStats', () => {
    it('возвращает сводку', async () => {
      const rows = [{ title: 'PERCENTAGE', used: 10, free: 50 }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getSummaryStats(2026);
      expect(result).toEqual(rows);
    });
  });

  describe('getTopUsers', () => {
    it('возвращает топ пользователей', async () => {
      const rows = [{ username: 'alice', count: 5 }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getTopUsers(DiscountType.PERCENTAGE, 2026, 7);
      expect(result).toEqual(rows);
      // Проверка что bind вызван с лимитом 7
      const bindArgs = (d1.prepare().bind as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(bindArgs).toEqual([DiscountType.PERCENTAGE, 2026, 7]);
    });
  });

  describe('loadPromocodes', () => {
    it('загружает промокоды батчем', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      const rows = [
        { code: 'C1', value: '20', type: DiscountType.PERCENTAGE, amount: 20 },
        { code: 'C2', value: '800', type: DiscountType.FIRST_WAVE_PRICE, amount: 800 },
      ];
      await db.loadPromocodes(rows, 1, 2026);
      expect(d1.batch).toHaveBeenCalled();
    });
  });
});
