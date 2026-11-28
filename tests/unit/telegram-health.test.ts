/**
 * Тесты чистой логики состояния Telegram (src/telegram-health.ts).
 *
 * Проверяют предикат по фактам, без привязки ко времени: устаревшая ошибка
 * при живом трафике = ok; свежая/непокрытая ошибка = error; нет данных =
 * unknown; активные проблемы (секрет/URL/pending) = error.
 */
import { describe, expect, it } from 'vitest';
import { evaluateTelegramState } from '../../src/telegram-health';

const base = {
  secretConfigured: true,
  urlMatch: true,
  pending: 0,
  lastError: '',
  lastErrorDate: undefined,
  lastSuccessUnix: null,
};

describe('evaluateTelegramState', () => {
  it('пустой секрет → error', () => {
    const r = evaluateTelegramState({ ...base, secretConfigured: false });
    expect(r.status).toBe('error');
    expect(r.reason).toContain('секрет');
  });

  it('URL не совпадает → error', () => {
    const r = evaluateTelegramState({ ...base, urlMatch: false });
    expect(r.status).toBe('error');
    expect(r.reason).toContain('URL');
  });

  it('pending>0 → error (бэклог)', () => {
    const r = evaluateTelegramState({ ...base, pending: 3 });
    expect(r.status).toBe('error');
    expect(r.reason).toContain('3');
  });

  it('ошибка новее успеха → error', () => {
    const r = evaluateTelegramState({
      ...base,
      lastError: '403 Forbidden',
      lastErrorDate: 2000,
      lastSuccessUnix: 1000,
    });
    expect(r.status).toBe('error');
    expect(r.reason).toContain('403');
  });

  it('ошибка есть, успехов нет → error', () => {
    const r = evaluateTelegramState({
      ...base,
      lastError: '500 Internal Server Error',
      lastErrorDate: 2000,
      lastSuccessUnix: null,
    });
    expect(r.status).toBe('error');
  });

  it('успех новее ошибки → ok (доставка восстановилась)', () => {
    const r = evaluateTelegramState({
      ...base,
      lastError: '403 Forbidden',
      lastErrorDate: 1000,
      lastSuccessUnix: 2000,
    });
    expect(r.status).toBe('ok');
    expect(r.reason).toBe('доставка идёт');
  });

  it('нет ошибки, есть успех → ok', () => {
    const r = evaluateTelegramState({ ...base, lastSuccessUnix: 2000 });
    expect(r.status).toBe('ok');
  });

  it('нет ни ошибки, ни успеха → unknown', () => {
    const r = evaluateTelegramState({ ...base });
    expect(r.status).toBe('unknown');
    expect(r.reason).toBe('нет апдейтов');
  });
});
