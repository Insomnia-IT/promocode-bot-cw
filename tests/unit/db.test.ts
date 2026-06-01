/**
 * @vitest-environment node
 * @see src/db.ts
 */
import { describe, expect, it, vi } from 'vitest';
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
      expect(d1.exec).toHaveBeenCalledTimes(8);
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

  describe('getTotalClaimed', () => {
    it('возвращает количество', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 5 });
      const db = createDb(d1);
      const result = await db.getTotalClaimed(123);
      expect(result).toBe(5);
    });

    it('возвращает 0 если нет записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getTotalClaimed(123);
      expect(result).toBe(0);
    });
  });

  describe('getClaimedByType', () => {
    it('возвращает количество для типа', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 3 });
      const db = createDb(d1);
      const result = await db.getClaimedByType(123, DiscountType.PERCENTAGE);
      expect(result).toBe(3);
    });

    it('возвращает 0 если first() вернул null', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getClaimedByType(123, DiscountType.PERCENTAGE);
      expect(result).toBe(0);
    });
  });

  describe('claimAndGetCode', () => {
    it('возвращает код и логирует выдачу', async () => {
      const d1 = mockD1Database();
      // Мок RETURNING — возвращает выданный код
      d1.prepare().first = vi.fn().mockResolvedValue({ code: 'TEST', id: 1, amount: 20, type: 0 });
      d1.prepare().run = vi.fn().mockResolvedValue(undefined);
      // Второй prepare (для log_code_usage) — другой statement
      const stmt2 = mockD1Statement();
      d1.prepare = vi
        .fn()
        .mockReturnValueOnce(d1.prepare()) // первый prepare: UPDATE ... RETURNING
        .mockReturnValue(stmt2); // второй prepare: INSERT log
      const db = createDb(d1);
      const result = await db.claimAndGetCode(DiscountType.PERCENTAGE, 123);
      expect(result).not.toBeNull();
      expect(result?.code).toBe('TEST');
    });

    it('возвращает null если нет свободных кодов', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.claimAndGetCode(DiscountType.PERCENTAGE, 123);
      expect(result).toBeNull();
    });
  });

  describe('archiveAndLoad', () => {
    it('выполняет archive + insert в одном batch', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      const rows = [{ code: 'C1', value: '20', type: DiscountType.PERCENTAGE, amount: 20 }];
      await db.archiveAndLoad(rows, 1, [DiscountType.FIRST_WAVE_PRICE]);
      expect(d1.batch).toHaveBeenCalled();
    });

    it('выбрасывает ошибку при batch result success: false', async () => {
      const d1 = mockD1Database();
      d1.batch = vi.fn().mockResolvedValue([{ success: false, meta: { changes: 0 } }]);
      const db = createDb(d1);
      const rows = [{ code: 'C1', value: '20', type: DiscountType.PERCENTAGE, amount: 20 }];
      await expect(db.archiveAndLoad(rows, 1, [DiscountType.FIRST_WAVE_PRICE])).rejects.toThrow(
        'Batch statement failed'
      );
    });
  });

  describe('getClaimStats', () => {
    it('возвращает массив строк статистики', async () => {
      const rows = [{ username: 'alice', user_id: 1, claim_count: 3, code_type: 'PERCENTAGE' }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getClaimStats();
      expect(result).toEqual(rows);
    });

    it('возвращает пустой массив при results: undefined', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getClaimStats();
      expect(result).toEqual([]);
    });
  });

  describe('getSummaryStats', () => {
    it('возвращает сводку', async () => {
      const rows = [{ title: 'PERCENTAGE', used: 10, free: 50 }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getSummaryStats();
      expect(result).toEqual(rows);
    });

    it('возвращает пустой массив при results: undefined', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getSummaryStats();
      expect(result).toEqual([]);
    });
  });

  describe('getTopUsers', () => {
    it('возвращает топ пользователей', async () => {
      const rows = [{ username: 'alice', count: 5 }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getTopUsers(DiscountType.PERCENTAGE, 7);
      expect(result).toEqual(rows);
      const bindArgs = (d1.prepare().bind as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(bindArgs).toEqual([DiscountType.PERCENTAGE, 7]);
    });

    it('возвращает пустой массив при results: undefined', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getTopUsers(DiscountType.PERCENTAGE, 7);
      expect(result).toEqual([]);
    });
  });

  describe('getTopClaimers', () => {
    it('возвращает топ пользователей', async () => {
      const rows = [
        { username: 'alice', user_id: 1, claims: 5 },
        { username: 'bob', user_id: 2, claims: 3 },
      ];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getTopClaimers(5);
      expect(result).toEqual(rows);
    });

    it('фильтрует по типу если передан', async () => {
      const rows = [{ username: 'alice', user_id: 1, claims: 3 }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getTopClaimers(3, DiscountType.PERCENTAGE);
      expect(result).toEqual(rows);
      const bindArgs = (d1.prepare().bind as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(bindArgs).toEqual([3, DiscountType.PERCENTAGE]);
    });

    it('возвращает пустой массив при results: undefined', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getTopClaimers(5);
      expect(result).toEqual([]);
    });
  });

  describe('getArchivedCount', () => {
    it('возвращает количество ARCHIVED кодов', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 7 });
      const db = createDb(d1);
      const result = await db.getArchivedCount();
      expect(result).toBe(7);
    });

    it('возвращает 0 при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getArchivedCount();
      expect(result).toBe(0);
    });
  });

  describe('getTotalClaims', () => {
    it('возвращает общее количество выдач', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 42 });
      const db = createDb(d1);
      const result = await db.getTotalClaims();
      expect(result).toBe(42);
    });

    it('возвращает 0 при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getTotalClaims();
      expect(result).toBe(0);
    });
  });

  describe('getTotalUniqueUsers', () => {
    it('возвращает количество уникальных пользователей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 15 });
      const db = createDb(d1);
      const result = await db.getTotalUniqueUsers();
      expect(result).toBe(15);
    });

    it('возвращает 0 при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getTotalUniqueUsers();
      expect(result).toBe(0);
    });
  });

  describe('getUniqueUsersLastHours', () => {
    it('возвращает количество уникальных пользователей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 7 });
      const db = createDb(d1);
      const result = await db.getUniqueUsersLastHours(24);
      expect(result).toBe(7);
    });

    it('возвращает 0 при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getUniqueUsersLastHours(24);
      expect(result).toBe(0);
    });

    it('использует 24 часа по умолчанию', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.getUniqueUsersLastHours();
      expect(d1.prepare).toHaveBeenCalled();
    });
  });

  describe('getClaimsLastHours', () => {
    it('возвращает количество выдач', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 42 });
      const db = createDb(d1);
      const result = await db.getClaimsLastHours(24);
      expect(result).toBe(42);
    });

    it('возвращает 0 при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getClaimsLastHours(24);
      expect(result).toBe(0);
    });

    it('использует 24 часа по умолчанию', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.getClaimsLastHours();
      expect(d1.prepare).toHaveBeenCalled();
    });
  });
});
