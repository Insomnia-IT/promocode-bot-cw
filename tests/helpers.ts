/**
 * Общие хелперы для тестов.
 */
import { vi } from 'vitest';
import type { AgreemodClient, AgreemodHealth } from '../src/agreemod';
import type { AppConfig } from '../src/config';
import type { Database } from '../src/db';
import type { MetricsService } from '../src/metrics';

export function mockConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    botToken: '',
    webhookSecret: '',
    admins: [],
    useAgreemod: true,
    requestLimitSeconds: 0.1,
    agreemodUrl: 'http://test',
    agreemodLogin: '',
    agreemodPassword: '',
    cfAccountId: '',
    cfAnalyticsToken: '',
    hrDirectionUuid: '',
    currentYear: 2026,
    orgStatuses: ['организатор', 'бригадир', 'зам. руководителя'],
    volunteerStatuses: [
      'волонтёр',
      'волонтёр нефед. локации',
      'медик',
      'лектор',
      'лидер нефед. локации',
    ],
    discountTypes: [
      { id: 'percent20', discountName: '20%', category: 'percentage' },
      { id: 'first_wave_price', discountName: 'Цена первой волны', category: 'fixed' },
      { id: 'minimal_price', discountName: 'Минимальная цена', category: 'fixed' },
    ],
    limits: {
      org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
    },
    orgList: [],
    hrList: [],
    volunteerList: [],
    analyticsDataset: 'test_metrics',
    ...overrides,
  } as AppConfig;
}

export function mockDb(overrides: Partial<Database> = {}): Database {
  return {
    init: vi.fn().mockResolvedValue(undefined),
    upsertUser: vi.fn().mockResolvedValue(undefined),
    getTotalClaimed: vi.fn().mockResolvedValue(0),
    getClaimedByType: vi.fn().mockResolvedValue(0),
    claimAndGetCode: vi.fn().mockResolvedValue(null),
    archiveFixedTypes: vi.fn().mockResolvedValue(0),
    clearPendingCodes: vi.fn().mockResolvedValue(undefined),
    insertPendingCodes: vi.fn().mockResolvedValue(undefined),
    getPendingCodes: vi.fn().mockResolvedValue([]),
    getPendingCount: vi.fn().mockResolvedValue(0),
    getPendingMetadata: vi.fn().mockResolvedValue(null),
    confirmPendingCodes: vi.fn().mockResolvedValue({ added: 0, archived: 0 }),
    getUsedTypeIds: vi.fn().mockResolvedValue([]),
    getClaimStats: vi.fn().mockResolvedValue([]),
    getSummaryStats: vi.fn().mockResolvedValue([]),
    getTopUsers: vi.fn().mockResolvedValue([]),
    getTopClaimers: vi.fn().mockResolvedValue([]),
    getUniqueUsersLastHours: vi.fn().mockResolvedValue(0),
    getClaimsLastHours: vi.fn().mockResolvedValue(0),
    getTotalClaims: vi.fn().mockResolvedValue(0),
    getTotalUniqueUsers: vi.fn().mockResolvedValue(0),
    getArchivedCount: vi.fn().mockResolvedValue(0),
    ...overrides,
  } as unknown as Database;
}

export function mockPerson(role: 'org' | 'hr' | 'volunteer' = 'volunteer') {
  return { userId: 123456, username: 'testuser', name: 'Test User', role };
}

/**
 * Создаёт мок AgreemodClient с указанным поведением getPerson.
 */
export function mockAgreemod(behavior?: {
  getPerson?: () => Promise<unknown>;
  checkConnection?: () => Promise<AgreemodHealth>;
}): AgreemodClient {
  return {
    getPerson: behavior?.getPerson ?? vi.fn().mockResolvedValue(null),
    checkConnection:
      behavior?.checkConnection ?? vi.fn().mockResolvedValue({ ok: true, status: 'Доступен' }),
  } as unknown as AgreemodClient;
}

export function mockMetrics(): MetricsService {
  return {
    track: vi.fn(),
    claim: vi.fn(),
    auth: vi.fn(),
    fileUpload: vi.fn(),
    command: vi.fn(),
    spam: vi.fn(),
  } as unknown as MetricsService;
}
