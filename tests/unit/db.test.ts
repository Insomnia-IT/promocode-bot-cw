/**
 * @vitest-environment node
 * @see src/db.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { Database } from '../../src/db';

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
      expect(d1.exec).toHaveBeenCalledTimes(4);
    });
  });

  describe('upsertUser', () => {
    it('вызывает prepare → bind → run', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.upsertUser(123, 'test', 'Test User');
      expect(d1.prepare).toHaveBeenCalled();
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
  });

  describe('claimAndGetCode', () => {
    it('возвращает null если нет свободных', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.claimAndGetCode('percentage', 123);
      expect(result).toBeNull();
    });

    it('возвращает код при успешной выдаче', async () => {
      const d1 = mockD1Database();
      const stmt1 = d1.prepare();
      stmt1.first = vi.fn().mockResolvedValue({ code: 'TEST', id: 1 });
      d1.prepare = vi.fn().mockReturnValueOnce(stmt1).mockReturnValue(d1.prepare());
      const db = createDb(d1);
      const result = await db.claimAndGetCode('percentage', 123);
      expect(result?.code).toBe('TEST');
    });
  });

  describe('archiveUnusedCodes', () => {
    it('вызывает UPDATE с типом archived', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.archiveUnusedCodes('first_wave_price');
      expect(d1.prepare).toHaveBeenCalled();
      expect(d1.prepare().bind).toHaveBeenCalledWith('archived', 'first_wave_price');
    });
  });

  describe('loadPromocodes', () => {
    it('загружает промокоды батчем с typeId', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      const rows = [{ code: 'C1', amount: 20 }, { code: 'C2', amount: 800 }];
      await db.loadPromocodes(rows, 1, 'first_wave_price');
      expect(d1.batch).toHaveBeenCalled();
    });
  });

  describe('getClaimStats', () => {
    it('возвращает статистику по пользователям', async () => {
      const rows = [{ username: 'alice', user_id: 1, claim_count: 3, code_type: 'percentage' }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getClaimStats();
      expect(result).toEqual(rows);
    });
  });

  describe('getTypeStats', () => {
    it('возвращает статистику по типам в порядке конфига', async () => {
      const rows = [
        { type_id: 'percentage', total: 100, free: 50, used: 50 },
        { type_id: 'first_wave_price', total: 30, free: 12, used: 18 },
      ];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getTypeStats(['percentage', 'first_wave_price', 'minimal_price']);
      expect(result).toHaveLength(3);
      expect(result[0].free).toBe(50);
      expect(result[2].total).toBe(0); // minimal_price не в ответе БД → 0
    });
  });

  describe('logActivity', () => {
    it('вызывает prepare → bind → run', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.logActivity(123, 'test message');
      expect(d1.prepare).toHaveBeenCalled();
      expect(d1.prepare().bind).toHaveBeenCalledWith(123, 'test message', expect.any(String));
    });
  });

  describe('getClaimedByType', () => {
    it('возвращает количество', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 3 });
      const db = createDb(d1);
      const result = await db.getClaimedByType(123, 'percentage');
      expect(result).toBe(3);
    });

    it('возвращает 0 если записей нет', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getClaimedByType(123, 'percentage');
      expect(result).toBe(0);
    });
  });

  describe('getTopUsers', () => {
    it('возвращает топ пользователей', async () => {
      const rows = [{ username: 'alice', count: 5 }, { username: 'bob', count: 3 }];
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: rows });
      const db = createDb(d1);
      const result = await db.getTopUsers('percentage', 7);
      expect(result).toEqual(rows);
    });

    it('возвращает пустой массив если данных нет', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: [] });
      const db = createDb(d1);
      const result = await db.getTopUsers('percentage', 7);
      expect(result).toEqual([]);
    });
  });
});