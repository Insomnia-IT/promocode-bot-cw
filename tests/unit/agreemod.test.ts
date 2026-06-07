/**
 * @vitest-environment node
 * @see src/agreemod.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgreemodClient, AgreemodError } from '../../src/agreemod';

// Мок глобального fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Мок btoa
vi.stubGlobal('btoa', (s: string) => Buffer.from(s).toString('base64'));

describe('AgreemodClient', () => {
  const client = new AgreemodClient('http://test/api/search', 'login', 'pass');

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('выбрасывает AgreemodError при HTTP 404 (неправильный URL)', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 404 });
    await expect(client.getPerson('user')).rejects.toThrow(AgreemodError);
  });

  it('выбрасывает AgreemodError при HTTP 500', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500 });
    await expect(client.getPerson('user')).rejects.toThrow(AgreemodError);
  });

  it('возвращает null при null-ответе', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(null) });
    const result = await client.getPerson('user');
    expect(result).toBeNull();
  });

  it('возвращает null при ответе без uuid', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve({ name: 'Test' }) });
    const result = await client.getPerson('user');
    expect(result).toBeNull();
  });

  it('парсит корректный ответ в AgreemodContact', async () => {
    const apiResponse = {
      uuid: '550e8400-e29b-41d4-a716-446655440000',
      nickname: 'test',
      lastname: '',
      name: 'Test User',
      telegram: null,
      email: null,
      second_email: null,
      phone_number: null,
      role: 'волонтёр',
      volunteer: ['HR_SERVICE'],
      organize: [],
      participations: [
        { year: 2025, direction_uuid: '5597c445-8212-4852-a73a-237fe0afb812', role: 'волонтёр' },
      ],
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    const result = await client.getPerson('user');
    expect(result).not.toBeNull();
    expect(result?.uuid).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(result?.role).toBe('волонтёр');
    expect(result?.volunteer).toEqual(['HR_SERVICE']);
    expect(result?.participations).toHaveLength(1);
    expect(result?.participations[0]?.direction_uuid).toBe('5597c445-8212-4852-a73a-237fe0afb812');
  });

  it('парсит пустой participations как []', async () => {
    const apiResponse = {
      uuid: '550e8400-e29b-41d4-a716-446655440000',
      nickname: 'test',
      lastname: '',
      name: 'Test User',
      telegram: null,
      email: null,
      second_email: null,
      phone_number: null,
      role: 'волонтёр',
      volunteer: [],
      organize: [],
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    const result = await client.getPerson('user');
    expect(result?.participations).toEqual([]);
  });

  it('выбрасывает AgreemodError при ошибке сети', async () => {
    mockFetch.mockRejectedValue(new Error('Network error'));
    await expect(client.getPerson('user')).rejects.toThrow(AgreemodError);
  });

  it('выбрасывает AgreemodError при невалидном JSON', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.reject(new Error('Invalid JSON')),
    });
    await expect(client.getPerson('user')).rejects.toThrow(AgreemodError);
  });

  it('выбрасывает AgreemodError при ответе-массиве', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    await expect(client.getPerson('user')).rejects.toThrow(AgreemodError);
  });

  it('выбрасывает AgreemodError при ответе-строке', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve('not an object') });
    await expect(client.getPerson('user')).rejects.toThrow(AgreemodError);
  });

  it('включает Basic Auth в заголовках', async () => {
    const apiResponse = {
      uuid: '550e8400-e29b-41d4-a716-446655440000',
      nickname: 'test',
      lastname: '',
      name: 'Test',
      telegram: null,
      email: null,
      second_email: null,
      phone_number: null,
      role: null,
      volunteer: [],
      organize: [],
      participations: [],
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    await client.getPerson('test_user');
    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[0]).toContain('test_user');
    expect(fetchCall[1]?.headers.Authorization).toBeDefined();
    expect(fetchCall[1]?.headers.Authorization).toContain('Basic');
  });

  it('передаёт year в URL если указан', async () => {
    const apiResponse = {
      uuid: '550e8400-e29b-41d4-a716-446655440000',
      nickname: 'test',
      lastname: '',
      name: 'Test',
      telegram: null,
      email: null,
      second_email: null,
      phone_number: null,
      role: null,
      volunteer: [],
      organize: [],
      participations: [],
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    await client.getPerson('test_user', 2026);
    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[0]).toContain('year=2026');
  });

  describe('checkConnection', () => {
    it('возвращает ok:true при HTTP 200', async () => {
      mockFetch.mockResolvedValue({ status: 200 });
      const result = await client.checkConnection();
      expect(result.ok).toBe(true);
      expect(result.status).toBe('Доступен');
    });

    it('возвращает ошибку авторизации при HTTP 401', async () => {
      mockFetch.mockResolvedValue({ status: 401 });
      const result = await client.checkConnection();
      expect(result.ok).toBe(false);
      expect(result.status).toBe('Ошибка авторизации');
    });

    it('возвращает недоступен при HTTP 500', async () => {
      mockFetch.mockResolvedValue({ status: 500 });
      const result = await client.checkConnection();
      expect(result.ok).toBe(false);
      expect(result.status).toContain('HTTP 500');
    });

    it('возвращает 504 Gateway Timeout при HTTP 504', async () => {
      mockFetch.mockResolvedValue({ status: 504 });
      const result = await client.checkConnection();
      expect(result.ok).toBe(false);
      expect(result.status).toBe('Недоступен: 504 Gateway Timeout (таймаут nginx)');
    });

    it('возвращает ошибку сети при reject', async () => {
      mockFetch.mockRejectedValue(new Error('Network timeout'));
      const result = await client.checkConnection();
      expect(result.ok).toBe(false);
      expect(result.status).toContain('Network timeout');
    });

    it('передаёт Basic Auth в заголовках и _healthcheck_ в URL', async () => {
      mockFetch.mockResolvedValue({ status: 200 });
      await client.checkConnection();
      const call = mockFetch.mock.calls[0];
      expect(call[0]).toContain('_healthcheck_');
      expect(call[1]?.headers?.Authorization).toContain('Basic');
    });

    it('возвращает таймаут при превышении 5 с', async () => {
      const timeoutError = new DOMException('The operation timed out', 'TimeoutError');
      mockFetch.mockRejectedValue(timeoutError);
      const result = await client.checkConnection();
      expect(result.ok).toBe(false);
      expect(result.status).toBe('Таймаут: сервер не ответил за 5 с');
    });
  });

  it('не добавляет year в URL если не указан', async () => {
    const apiResponse = {
      uuid: '550e8400-e29b-41d4-a716-446655440000',
      nickname: 'test',
      lastname: '',
      name: 'Test',
      telegram: null,
      email: null,
      second_email: null,
      phone_number: null,
      role: null,
      volunteer: [],
      organize: [],
      participations: [],
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    await client.getPerson('test_user');
    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[0]).not.toContain('year=');
  });
});
