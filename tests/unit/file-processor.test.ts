/**
 * @vitest-environment node
 * @see src/file-processor.ts
 */
import { describe, expect, it, vi } from 'vitest';
import { FileProcessor } from '../../src/file-processor';

vi.mock('../../src/logic', () => ({
  parseCsv: vi.fn().mockResolvedValue({ rows: [{ code: 'CSV', amount: 100 }], skipped: [] }),
  parseXlsx: vi.fn().mockResolvedValue({ rows: [{ code: 'XLSX', amount: 200 }], skipped: [] }),
}));

function makeRequest(mimeType: string, fileName: string, body?: ArrayBuffer): Request {
  const headers: Record<string, string> = {};
  if (mimeType) headers['X-Mime-Type'] = mimeType;
  if (fileName) headers['X-File-Name'] = fileName;
  return new Request('http://fake', {
    method: 'POST',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body ?? new ArrayBuffer(0),
  });
}

describe('FileProcessor', () => {
  it('отклоняет неподдерживаемый MIME-тип', async () => {
    const doObj = new FileProcessor();
    const req = makeRequest('application/pdf', 'test.pdf');
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([]);
    expect(data.skipped).toContain('Неподдерживаемый формат');
  });

  it('отклоняет неподдерживаемое расширение', async () => {
    const doObj = new FileProcessor();
    const req = makeRequest('', 'test.xyz');
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([]);
    expect(data.skipped).toContain('Неподдерживаемый формат');
  });

  it('вызывает parseCsv для CSV-файла с text/csv', async () => {
    const doObj = new FileProcessor();
    const { parseCsv } = await import('../../src/logic');
    const csvBody = new TextEncoder().encode('code,amount\nTEST,100').buffer;
    const req = makeRequest('text/csv', 'codes.csv', csvBody);
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([{ code: 'CSV', amount: 100 }]);
    expect(parseCsv).toHaveBeenCalled();
  });

  it('вызывает parseCsv для CSV через расширение .csv', async () => {
    const doObj = new FileProcessor();
    const { parseCsv } = await import('../../src/logic');
    const csvBody = new TextEncoder().encode('code,amount\nTEST,100').buffer;
    const req = makeRequest('', 'codes.csv', csvBody);
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([{ code: 'CSV', amount: 100 }]);
    expect(parseCsv).toHaveBeenCalled();
  });

  it('вызывает parseXlsx для XLSX через расширение .xlsx', async () => {
    const doObj = new FileProcessor();
    const { parseXlsx } = await import('../../src/logic');
    const req = makeRequest(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'codes.xlsx'
    );
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([{ code: 'XLSX', amount: 200 }]);
    expect(parseXlsx).toHaveBeenCalled();
  });

  it('вызывает parseXlsx для .xls расширения', async () => {
    const doObj = new FileProcessor();
    const { parseXlsx } = await import('../../src/logic');
    const req = makeRequest('application/vnd.ms-excel', 'codes.xls');
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([{ code: 'XLSX', amount: 200 }]);
    expect(parseXlsx).toHaveBeenCalled();
  });

  it('возвращает пустые массивы для пустого файла', async () => {
    const doObj = new FileProcessor();
    const { parseCsv } = await import('../../src/logic');
    (parseCsv as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      rows: [],
      skipped: [],
    });
    const req = makeRequest('text/csv', 'empty.csv');
    const res = await doObj.fetch(req);
    const data = await res.json<{ rows: unknown[]; skipped: string[] }>();
    expect(data.rows).toEqual([]);
    expect(data.skipped).toEqual([]);
  });
});
