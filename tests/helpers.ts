/**
 * Общие хелперы для тестов.
 */
import { vi } from 'vitest';
import type { AppConfig } from '../src/config';
import type { Database } from '../src/db';
import type { MetricsService } from '../src/metrics';

export function mockConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    botToken: '',
    webhookSecret: '',
    admins: [],
    requestLimitSeconds: 0.1,
    agreemodUrl: 'http://test',
    agreemodLogin: '',
    agreemodPassword: '',
    cfAccountId: '',
    cfAnalyticsToken: '',
    hrDirectionUuid: '',
    limits: {
      org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
    },
    discountNames: { percentage: '20%', first_wave_price: 'FP', minimal_price: 'MP' },
    orgList: [],
    hrList: [],
    volunteerList: [],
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
    archiveUnusedCodes: vi.fn().mockResolvedValue(undefined),
    archiveAndLoad: vi.fn().mockResolvedValue(undefined),
    loadPromocodes: vi.fn().mockResolvedValue(undefined),
    getClaimStats: vi.fn().mockResolvedValue([]),
    getSummaryStats: vi.fn().mockResolvedValue([]),
    getTopUsers: vi.fn().mockResolvedValue([]),
    getTopClaimers: vi.fn().mockResolvedValue([]),
    getUniqueUsersLastHours: vi.fn().mockResolvedValue(0),
    getClaimsLastHours: vi.fn().mockResolvedValue(0),
    getArchivedCount: vi.fn().mockResolvedValue(0),
    ...overrides,
  } as unknown as Database;
}

export function mockPerson(role: 'org' | 'hr' | 'volunteer' = 'volunteer') {
  return { userId: 123456, username: 'testuser', name: 'Test User', role };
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
