/**
 * Durable Object для обработки файлов промокодов.
 *
 * Получает сырой буфер файла, парсит XLSX/CSV (CPU-тяжёлая работа,
 * не укладывается в 10ms free plan) и возвращает ParseResult.
 *
 * DO имеет собственный CPU budget 30s — этого достаточно для
 * import('xlsx') + XLSX.read() + sheet_to_json().
 *
 * Вызывается из index.ts внутри waitUntil.
 * Всё I/O (Telegram API, D1, sendMessage) остаётся в вызывающем коде.
 */

import type { ParseResult } from './logic';

export class FileProcessor implements DurableObject {
  async fetch(request: Request): Promise<Response> {
    const mimeType = request.headers.get('X-Mime-Type') ?? '';
    const fileName = request.headers.get('X-File-Name') ?? '';

    const isCsv = mimeType === 'text/csv' || fileName.endsWith('.csv');
    const isXlsx =
      mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      mimeType === 'application/vnd.ms-excel' ||
      fileName.endsWith('.xlsx') ||
      fileName.endsWith('.xls');

    if (!isCsv && !isXlsx) {
      return Response.json({ rows: [], skipped: ['Неподдерживаемый формат'] });
    }

    console.log(JSON.stringify({ event: 'do_parse_start', mimeType, fileName }));

    const buffer = await request.arrayBuffer();

    const validTypeIdsHeader = request.headers.get('X-Valid-Type-Ids') ?? '';
    const validTypeIds = new Set(validTypeIdsHeader.split(',').filter(Boolean));

    let parseResult: ParseResult;
    if (isCsv) {
      const text = new TextDecoder().decode(buffer);
      const { parseCsv } = await import('./logic');
      parseResult = await parseCsv(text, validTypeIds);
    } else {
      const { parseXlsx } = await import('./logic');
      parseResult = await parseXlsx(buffer, validTypeIds);
    }

    console.log(
      JSON.stringify({
        event: 'do_parse_done',
        rows: parseResult.rows.length,
        skipped: parseResult.skipped.length,
      })
    );

    return Response.json(parseResult);
  }
}
