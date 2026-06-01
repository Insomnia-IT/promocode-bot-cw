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

  it('возвращает null при HTTP 404', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 404 });
    const result = await client.getPerson('user');
    expect(result).toBeNull();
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
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    const result = await client.getPerson('user');
    expect(result).not.toBeNull();
    expect(result?.uuid).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(result?.role).toBe('волонтёр');
    expect(result?.volunteer).toEqual(['HR_SERVICE']);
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
    };
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(apiResponse) });
    await client.getPerson('test_user');
    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[0]).toContain('test_user');
    expect(fetchCall[1]?.headers.Authorization).toBeDefined();
    expect(fetchCall[1]?.headers.Authorization).toContain('Basic');
  });

  it('обрабатывает volunteer/organize не-массивы', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        uuid: '550e8400-e29b-41d4-a716-446655440000',
        nickname: 'test',
        lastname: '',
        name: 'Test',
        telegram: null,
        email: null,
        second_email: null,
        phone_number: null,
        role: 'волонтёр',
        volunteer: null,
        organize: undefined,
      }),
    });
    const result = await client.getPerson('user');
    expect(result?.volunteer).toEqual([]);
    expect(result?.organize).toEqual([]);
  });

  it('возвращает null при undefined-ответе', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(undefined) });
    const result = await client.getPerson('user');
    expect(result).toBeNull();
  });
});
