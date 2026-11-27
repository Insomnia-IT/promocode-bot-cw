/**
 * @vitest-environment node
 * @see src/db.ts
 */
import { describe, expect, it, vi } from 'vitest';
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
      // 5 schema + 3 extra indexes + 1 ALTER TABLE user + 1 ALTER retry
      expect(d1.exec).toHaveBeenCalledTimes(10);
    });

    /**
     * Регрессия: D1Database.exec() разбивает вход по переводам строк и
     * выполняет каждую строку как отдельный запрос. Многострочный
     * CREATE TABLE падал с SQLITE_ERROR "incomplete input", db.init()
     * бросал D1_EXEC_ERROR, и первый же апдейт от Telegram получал 500.
     */
    it('не передаёт в exec() многострочные запросы', async () => {
      const d1 = mockD1Database();
      // Эмуляция реального D1: строка с переводом строки → ошибка.
      d1.exec.mockImplementation(async (sql: string) => {
        if (sql.includes('\n')) {
          throw new Error(`D1_EXEC_ERROR: Error in line 1: ${sql.slice(0, 40)}: incomplete input`);
        }
      });

      const db = createDb(d1);
      await expect(db.init()).resolves.toBeUndefined();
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
      const result = await db.getClaimedByType(123, 'percent20');
      expect(result).toBe(3);
    });

    it('возвращает 0 если first() вернул null', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getClaimedByType(123, 'percent20');
      expect(result).toBe(0);
    });
  });

  describe('claimAndGetCode', () => {
    it('возвращает код и логирует выдачу', async () => {
      const d1 = mockD1Database();
      // Мок RETURNING — возвращает выданный код
      d1.prepare().first = vi
        .fn()
        .mockResolvedValue({ code: 'TEST', id: 1, amount: 20, type: 'percent20' });
      d1.prepare().run = vi.fn().mockResolvedValue(undefined);
      // Второй prepare (для log_code_usage) — другой statement
      const stmt2 = mockD1Statement();
      d1.prepare = vi
        .fn()
        .mockReturnValueOnce(d1.prepare()) // первый prepare: UPDATE ... RETURNING
        .mockReturnValue(stmt2); // второй prepare: INSERT log
      const db = createDb(d1);
      const result = await db.claimAndGetCode('percent20', 123);
      expect(result).not.toBeNull();
      expect(result?.code).toBe('TEST');
      expect(stmt2.run).toHaveBeenCalled();
      expect(stmt2.bind).toHaveBeenCalledWith(123, 1, 'percent20', expect.any(String));
    });

    it('возвращает null если нет свободных кодов', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.claimAndGetCode('percent20', 123);
      expect(result).toBeNull();
    });
  });

  describe('clearPendingCodes', () => {
    it('вызывает exec с DELETE', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.clearPendingCodes();
      expect(d1.exec).toHaveBeenCalledWith('DELETE FROM pending_code');
    });
  });

  describe('insertPendingCodes', () => {
    it('батчит вставку по 99 строк', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      const rows = Array.from({ length: 150 }, (_, i) => ({
        code: `C${i}`,
        amount: 100,
        rawValue: '100',
        isPercentage: false,
      }));
      await db.insertPendingCodes(rows);
      expect(d1.batch).toHaveBeenCalledTimes(2);
    });

    it('ничего не делает при пустом массиве', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      await db.insertPendingCodes([]);
      expect(d1.prepare).not.toHaveBeenCalled();
    });

    it('выбрасывает ошибку при batch result success: false', async () => {
      const d1 = mockD1Database();
      d1.batch = vi.fn().mockResolvedValue([{ success: false }]);
      const db = createDb(d1);
      await expect(
        db.insertPendingCodes([{ code: 'C1', amount: 100, rawValue: '100', isPercentage: false }])
      ).rejects.toThrow('Batch insert failed');
    });
  });

  describe('getPendingCodes', () => {
    it('возвращает массив PendingRow', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({
        results: [
          { code: 'C1', amount: 100, raw_value: '100', is_percentage: 0 },
          { code: 'C2', amount: 20, raw_value: '0.2', is_percentage: 1 },
        ],
      });
      const db = createDb(d1);
      const result = await db.getPendingCodes();
      expect(result).toHaveLength(2);
      expect(result[0]?.code).toBe('C1');
      expect(result[0]?.isPercentage).toBe(false);
      expect(result[1]?.isPercentage).toBe(true);
    });

    it('возвращает пустой массив при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getPendingCodes();
      expect(result).toEqual([]);
    });
  });

  describe('getPendingCount', () => {
    it('возвращает количество', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({ cnt: 5 });
      const db = createDb(d1);
      const result = await db.getPendingCount();
      expect(result).toBe(5);
    });

    it('возвращает 0 при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getPendingCount();
      expect(result).toBe(0);
    });
  });

  describe('getPendingMetadata', () => {
    it('возвращает metadata для однородных значений', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({
        cnt: 10,
        rvMin: '10200',
        rvMax: '10200',
        minPct: 0,
        maxPct: 0,
      });
      const db = createDb(d1);
      const result = await db.getPendingMetadata();
      expect(result).not.toBeNull();
      expect(result?.count).toBe(10);
      expect(result?.rawValue).toBe('10200');
      expect(result?.category).toBe('fixed');
    });

    it('возвращает category=percentage для однородных процентов', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({
        cnt: 10,
        rvMin: '0.2',
        rvMax: '0.2',
        minPct: 1,
        maxPct: 1,
      });
      const db = createDb(d1);
      const result = await db.getPendingMetadata();
      expect(result?.category).toBe('percentage');
    });

    it('возвращает null при отсутствии записей', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue(null);
      const db = createDb(d1);
      const result = await db.getPendingMetadata();
      expect(result).toBeNull();
    });

    it('возвращает rawValue=null для разнородных значений', async () => {
      const d1 = mockD1Database();
      d1.prepare().first = vi.fn().mockResolvedValue({
        cnt: 10,
        rvMin: '100',
        rvMax: '200',
        minPct: 0,
        maxPct: 1,
      });
      const db = createDb(d1);
      const result = await db.getPendingMetadata();
      expect(result?.rawValue).toBeNull();
      expect(result?.category).toBeNull();
    });
  });

  describe('confirmPendingCodes', () => {
    it('выполняет batch: update + insert + (archive) + delete', async () => {
      const d1 = mockD1Database();
      d1.batch = vi.fn().mockResolvedValue([
        { success: true, meta: { changes: 3 } }, // UPDATE
        { success: true, meta: { changes: 2 } }, // INSERT
        { success: true, meta: { changes: 3 } }, // ARCHIVE
        { success: true }, // DELETE
      ]);
      const db = createDb(d1);
      const result = await db.confirmPendingCodes('percent20', 1, true);
      expect(result.added).toBe(5);
      expect(result.archived).toBe(3);
      expect(d1.batch).toHaveBeenCalled();
      const calls = (d1.batch as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(calls).toHaveLength(4);
    });

    it('не архивирует если isFixed=false', async () => {
      const d1 = mockD1Database();
      d1.batch = vi.fn().mockResolvedValue([
        { success: true, meta: { changes: 3 } }, // UPDATE
        { success: true, meta: { changes: 2 } }, // INSERT
        { success: true }, // DELETE
      ]);
      const db = createDb(d1);
      const result = await db.confirmPendingCodes('percent20', 1, false);
      expect(result.archived).toBe(0);
      const calls = (d1.batch as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(calls).toHaveLength(3);
    });

    it('archive SQL исключает pending-коды', async () => {
      const d1 = mockD1Database();
      const captured: string[] = [];
      d1.prepare = vi.fn((sql: string) => {
        captured.push(sql);
        return { bind: vi.fn().mockReturnThis(), first: vi.fn(), run: vi.fn(), all: vi.fn() };
      });
      d1.batch = vi
        .fn()
        .mockResolvedValue([
          { success: true, meta: { changes: 3 } },
          { success: true, meta: { changes: 2 } },
          { success: true, meta: { changes: 0 } },
          { success: true },
        ]);
      const db = createDb(d1);
      await db.confirmPendingCodes('minimal_price', 1, true);
      const archiveSql = captured[2];
      expect(archiveSql).toContain('NOT IN (SELECT code FROM pending_code)');
    });

    it('выбрасывает ошибку при batch result success: false', async () => {
      const d1 = mockD1Database();
      d1.batch = vi.fn().mockResolvedValue([{ success: false, meta: { changes: 0 } }]);
      const db = createDb(d1);
      await expect(db.confirmPendingCodes('percent20', 1, false)).rejects.toThrow(
        'confirmPendingCodes batch failed'
      );
    });
  });

  describe('getClaimStats', () => {
    it('возвращает массив строк статистики', async () => {
      const rows = [{ username: 'alice', user_id: 1, claim_count: 3, code_type: 'percent20' }];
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
      const rows = [{ title: 'percent20', used: 10, free: 50 }];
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
      const result = await db.getTopUsers('percent20', 7);
      expect(result).toEqual(rows);
      const bindArgs = (d1.prepare().bind as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(bindArgs).toEqual(['percent20', 7]);
    });

    it('возвращает пустой массив при results: undefined', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getTopUsers('percent20', 7);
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
      const result = await db.getTopClaimers(3, 'percent20');
      expect(result).toEqual(rows);
      const bindArgs = (d1.prepare().bind as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(bindArgs).toEqual([3, 'percent20']);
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

  describe('archiveFixedTypes', () => {
    it('возвращает 0 при пустом массиве', async () => {
      const d1 = mockD1Database();
      const db = createDb(d1);
      const result = await db.archiveFixedTypes([]);
      expect(result).toBe(0);
    });

    it('архивирует коды указанных типов', async () => {
      const d1 = mockD1Database();
      d1.prepare = vi.fn(() => ({
        bind: vi.fn().mockReturnThis(),
        run: vi.fn().mockResolvedValue({ meta: { changes: 3 } }),
      }));
      const db = createDb(d1);
      const result = await db.archiveFixedTypes(['first_wave_price', 'minimal_price']);
      expect(result).toBe(6);
      expect(d1.prepare).toHaveBeenCalledTimes(2);
    });

    it('суммирует изменения из нескольких типов', async () => {
      const d1 = mockD1Database();
      d1.prepare().run = vi
        .fn()
        .mockResolvedValueOnce({ meta: { changes: 2 } })
        .mockResolvedValueOnce({ meta: { changes: 4 } });
      const db = createDb(d1);
      const result = await db.archiveFixedTypes(['percent20', 'first_wave_price']);
      expect(result).toBe(6);
    });
  });

  describe('getUsedTypeIds', () => {
    it('возвращает список typeId из log_code_usage', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({
        results: [{ code_type: 'percent20' }, { code_type: 'first_wave_price' }],
      });
      const db = createDb(d1);
      const result = await db.getUsedTypeIds();
      expect(result).toEqual(['percent20', 'first_wave_price']);
    });

    it('возвращает пустой массив при пустых results', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({ results: [] });
      const db = createDb(d1);
      const result = await db.getUsedTypeIds();
      expect(result).toEqual([]);
    });

    it('возвращает пустой массив при undefined results', async () => {
      const d1 = mockD1Database();
      d1.prepare().all = vi.fn().mockResolvedValue({});
      const db = createDb(d1);
      const result = await db.getUsedTypeIds();
      expect(result).toEqual([]);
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
