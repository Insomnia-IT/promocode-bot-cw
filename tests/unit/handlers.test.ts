/**
 * @vitest-environment node
 * @see src/handlers.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Мок grammY — перехватываем middleware для ручного вызова
interface MiddlewareEntry {
  type: 'use' | 'command' | 'callbackQuery' | 'on';
  fn: (ctx: unknown, next?: () => Promise<void>) => Promise<void>;
  command?: string;
  pattern?: RegExp;
  filter?: string;
}
const middlewares: MiddlewareEntry[] = [];

function makeMockBot() {
  return {
    use: vi.fn().mockImplementation((fn: unknown) => {
      middlewares.push({ type: 'use', fn: fn as (ctx: unknown) => Promise<void> });
    }),
    command: vi.fn().mockImplementation((cmd: string, fn: unknown) => {
      middlewares.push({
        type: 'command',
        command: cmd,
        fn: fn as (ctx: unknown) => Promise<void>,
      });
    }),
    callbackQuery: vi.fn().mockImplementation((pattern: RegExp, fn: unknown) => {
      middlewares.push({
        type: 'callbackQuery',
        pattern,
        fn: fn as (ctx: unknown) => Promise<void>,
      });
    }),
    on: vi.fn().mockImplementation((filter: string, fn: unknown) => {
      middlewares.push({ type: 'on', filter, fn: fn as (ctx: unknown) => Promise<void> });
    }),
    catch: vi.fn(),
    api: { getFile: vi.fn() },
  };
}

vi.mock('grammy', () => {
  return {
    Bot: vi.fn(() => makeMockBot()),
    Context: vi.fn(),
    InlineKeyboard: vi.fn(() => ({
      text: vi.fn().mockReturnThis(),
      row: vi.fn().mockReturnThis(),
    })),
    InputFile: vi.fn((data, name) => ({ data, name })),
  };
});

import { Bot as BotMock } from 'grammy';
import type { AgreemodClient } from '../../src/agreemod';
import { registerHandlers } from '../../src/handlers';
import { TEXTS } from '../../src/texts';

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    botToken: 'test-token',
    webhookSecret: '',
    admins: ['admin'],
    useAgreemod: true,
    requestLimitSeconds: 0.5,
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
      { id: 'first_wave_price', discountName: 'FP', category: 'fixed' },
      { id: 'minimal_price', discountName: 'MP', category: 'fixed' },
    ],
    limits: {
      org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
    },
    orgList: [],
    hrList: [],
    volunteerList: [],
    ...overrides,
  };
}

function makeMetrics() {
  return {
    track: vi.fn(),
    claim: vi.fn(),
    auth: vi.fn(),
    fileUpload: vi.fn(),
    command: vi.fn(),
    spam: vi.fn(),
  };
}

function makeDb() {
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
    confirmPendingCodes: vi.fn().mockResolvedValue({ added: 5, archived: 0 }),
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
  };
}

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    from: { id: 12345, username: 'testuser', first_name: 'Test', last_name: 'User' },
    reply: vi.fn().mockResolvedValue(undefined),
    replyWithDocument: vi.fn().mockResolvedValue(undefined),
    editMessageText: vi.fn().mockResolvedValue(undefined),
    answerCallbackQuery: vi.fn().mockResolvedValue(undefined),
    api: { getFile: vi.fn() },
    ...overrides,
  };
}

function findMw(type: 'command', command: string): MiddlewareEntry | undefined;
function findMw(type: 'use'): MiddlewareEntry | undefined;
function findMw(type: 'callbackQuery', pattern: RegExp): MiddlewareEntry | undefined;
function findMw(type: 'on', filter: string): MiddlewareEntry | undefined;
function findMw(type: string, matcher?: string | RegExp): MiddlewareEntry | undefined {
  return middlewares.find((m) => {
    if (m.type !== type) return false;
    if (matcher instanceof RegExp && m.pattern) return m.pattern.source === matcher.source;
    if (typeof matcher === 'string') return m.command === matcher || m.filter === matcher;
    return true;
  });
}

function setup(config?: Record<string, unknown>) {
  middlewares.length = 0;
  const bot = new (BotMock as unknown as new (...args: unknown[]) => Record<string, unknown>)();
  const cfg = makeConfig(config);
  const db = makeDb();
  const agreemod = {
    getPerson: vi.fn(),
    checkConnection: vi.fn().mockResolvedValue({ ok: true, status: 'Доступен' }),
  };
  const metrics = makeMetrics();
  registerHandlers(
    bot as never,
    cfg as never,
    db,
    agreemod as unknown as AgreemodClient,
    metrics as never
  );
  return { bot, cfg, db, agreemod, metrics };
}

function setupWithDb(db: ReturnType<typeof makeDb>, config?: Record<string, unknown>) {
  middlewares.length = 0;
  const bot = new (BotMock as unknown as new (...args: unknown[]) => Record<string, unknown>)();
  const cfg = makeConfig(config);
  const agreemod = {
    getPerson: vi.fn(),
    checkConnection: vi.fn().mockResolvedValue({ ok: true, status: 'Доступен' }),
  };
  const metrics = makeMetrics();
  registerHandlers(
    bot as never,
    cfg as never,
    db,
    agreemod as unknown as AgreemodClient,
    metrics as never
  );
  return { bot, cfg, db, agreemod, metrics };
}

beforeEach(() => {
  middlewares.length = 0;
});

// ------------------------------------------------------------------
// /metrics
// ------------------------------------------------------------------
describe('/metrics', () => {
  it('админ получает бизнес-метрики', async () => {
    const db = makeDb();
    db.getClaimsLastHours.mockResolvedValue(10);
    db.getUniqueUsersLastHours.mockResolvedValue(5);
    db.getTopClaimers.mockResolvedValue([{ username: 'alice', user_id: 1, claims: 3 }]);
    db.getClaimStats = vi
      .fn()
      .mockResolvedValue([
        { username: 'alice', user_id: 1, claim_count: 3, code_type: 'percent20' },
      ]);
    db.getSummaryStats.mockResolvedValue([{ title: 'percent20', used: 10, free: 50 }]);
    db.getTopUsers = vi.fn().mockResolvedValue([]);

    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'metrics')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining('Бизнес\\-метрики'),
      expect.objectContaining({ parse_mode: 'MarkdownV2' })
    );
    expect(db.getClaimsLastHours).toHaveBeenCalledWith(24);
    expect(db.getTopClaimers).toHaveBeenCalledWith(5);
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findMw('command', 'metrics')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.notAllowed);
  });
});

// ------------------------------------------------------------------
// /archive
// ------------------------------------------------------------------
describe('/archive', () => {
  it('админ архивирует fixed-типы', async () => {
    const db = makeDb();
    db.archiveFixedTypes.mockResolvedValue(5);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'archive')?.fn(ctx);
    expect(db.archiveFixedTypes).toHaveBeenCalledWith(['first_wave_price', 'minimal_price']);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.archiveComplete(5));
  });

  it('сообщает если нечего архивировать', async () => {
    const db = makeDb();
    db.archiveFixedTypes.mockResolvedValue(0);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'archive')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.archiveNothing);
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findMw('command', 'archive')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.notAllowed);
  });

  it('ничего не делает если нет fixed-типов в конфиге', async () => {
    setup({
      discountTypes: [{ id: 'percent20', discountName: '20%', category: 'percentage' as const }],
      limits: {
        org: { total: -1, percent20: -1 },
        hr: { total: -1, percent20: -1 },
        volunteer: { total: 5, percent20: 3 },
      },
    });
    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'archive')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.archiveNothing);
  });
});

// ------------------------------------------------------------------
// /showconfig
// ------------------------------------------------------------------
describe('/showconfig', () => {
  it('админу показывает конфигурацию с режимом Agreemod', async () => {
    setup({ admins: ['admin'] });
    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'showconfig')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledTimes(1);
    const text: string = ctx.reply.mock.calls[0][0];
    expect(text).toContain('Режим: Agreemod');
    expect(text).toContain('Доступен');
    expect(text).toContain('2026');
    expect(text).toContain('организатор');
    expect(text).toContain('волонтёр');
    expect(text).toContain('20%');
    expect(text).toContain('limits');
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findMw('command', 'showconfig')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.notAllowed);
  });

  it('ничего не делает если person не установлен', async () => {
    setup();
    const ctx = makeCtx();
    await findMw('command', 'showconfig')?.fn(ctx);
    expect(ctx.reply).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------
// Антиспам middleware (bot.use #1)
// ------------------------------------------------------------------
describe('anti-spam middleware', () => {
  it('пропускает первый запрос', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx();
    await findMw('use')?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  it('блокирует повторный запрос в пределах лимита и логирует метрику', async () => {
    const { metrics } = setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx({ from: { id: 999 } });

    await findMw('use')?.fn(ctx, next);
    expect(next).toHaveBeenCalledTimes(1);
    next.mockClear();

    await findMw('use')?.fn(ctx, next);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.doNotSpam);
    expect(next).not.toHaveBeenCalled();
    expect(metrics.spam).toHaveBeenCalledWith(999);
  });

  it('пропускает запрос если нет ctx.from', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx({ from: undefined });
    await findMw('use')?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------
// Auth middleware (bot.use #2)
// ------------------------------------------------------------------
describe('auth middleware', () => {
  it('аутентифицирует пользователя через Agreemod и вызывает next', async () => {
    const { db, agreemod, metrics } = setup();
    agreemod.getPerson.mockResolvedValue({
      uuid: 'test-uuid',
      nickname: 'testuser',
      lastname: 'User',
      name: 'Test User',
      telegram: null,
      email: null,
      second_email: null,
      phone_number: null,
      role: 'волонтёр',
      volunteer: [],
      organize: [],
      participations: [{ year: 2026, direction_uuid: '', role: 'волонтёр' }],
    });

    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx();
    // Auth middleware — второй use (индекс 1), пропускаем антиспам (0)
    await middlewares[1]?.fn(ctx, next);
    expect(db.upsertUser).toHaveBeenCalledWith(
      12345,
      'testuser',
      '[волонтёр] Test User',
      'volunteer'
    );
    expect(next).toHaveBeenCalled();
    expect(metrics.auth).toHaveBeenCalledWith(
      12345,
      'agreemod',
      'success',
      'volunteer',
      'testuser'
    );
  });

  it('отвечает системной ошибкой при недоступности Agreemod (без fallback)', async () => {
    const { agreemod } = setup();
    agreemod.getPerson.mockRejectedValue(new Error('fail'));

    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx();
    await middlewares[1]?.fn(ctx, next);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.systemError);
    expect(next).not.toHaveBeenCalled();
  });

  it('ничего не делает если нет ctx.from', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx({ from: undefined });
    await middlewares[1]?.fn(ctx, next);
    expect(next).not.toHaveBeenCalled();
  });

  it('cleanup counter не ломает антиспам после 100+ запросов', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);

    for (let i = 0; i < 101; i++) {
      const ctx = makeCtx({ from: { id: 2000 + i, username: `u${i}`, first_name: 'U' } });
      await findMw('use')?.fn(ctx, next);
    }
    expect(next).toHaveBeenCalledTimes(101);

    next.mockClear();
    const ctx = makeCtx({ from: { id: 9999, username: 'fresh', first_name: 'F' } });
    await findMw('use')?.fn(ctx, next);
    expect(next).toHaveBeenCalledTimes(1);
    next.mockClear();
    await findMw('use')?.fn(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.doNotSpam);
  });
});

// ------------------------------------------------------------------
// /start
// ------------------------------------------------------------------
describe('/start', () => {
  it('отвечает приветствием', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    await findMw('command', 'start')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.start('Test'));
  });

  it('ничего не делает если person не установлен', async () => {
    setup();
    const ctx = makeCtx();
    await findMw('command', 'start')?.fn(ctx);
    expect(ctx.reply).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------
// /help
// ------------------------------------------------------------------
describe('/help', () => {
  it('отвечает инструкцией для обычного пользователя', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    await findMw('command', 'help')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.help('Test', false));
  });

  it('админу показывает админские команды', async () => {
    setup({ admins: ['admin'] });
    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    await findMw('command', 'help')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.help('Admin', true));
  });
});

// ------------------------------------------------------------------
// /claim
// ------------------------------------------------------------------
describe('/claim', () => {
  it('показывает кнопки типов скидок', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    await findMw('command', 'claim')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      TEXTS.chooseDiscountType,
      expect.objectContaining({ reply_markup: expect.anything() })
    );
  });

  it('сообщает если нет доступных типов', async () => {
    setup({
      limits: {
        org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
        hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
        volunteer: { total: 0, percent20: 0, first_wave_price: 0, minimal_price: 0 },
      },
    });
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    await findMw('command', 'claim')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.noAvailableTypes);
  });
});

// ------------------------------------------------------------------
// Callback query — выбор типа скидки
// ------------------------------------------------------------------
describe('callback query claim', () => {
  it('выдаёт промокод при успешной проверке', async () => {
    const db = makeDb();
    db.claimAndGetCode.mockResolvedValue({ code: 'TESTCODE', id: 1 });
    const { metrics } = setupWithDb(db);
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:percent20', 'percent20'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.answerCallbackQuery).toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.codeIssued('TESTCODE'));
    expect(metrics.claim).toHaveBeenCalledWith(1, 'volunteer', 'percent20', 'success', 'test');
  });

  it('отклоняет при превышении лимита', async () => {
    const db = makeDb();
    db.getTotalClaimed.mockResolvedValue(5);
    const { metrics } = setupWithDb(db);
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:percent20', 'percent20'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.limitExceeded);
    expect(metrics.claim).toHaveBeenCalledWith(
      1,
      'volunteer',
      'percent20',
      'limit_exceeded',
      'test'
    );
  });

  it('сообщает если коды закончились', async () => {
    const { metrics } = setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:percent20', 'percent20'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.noCodesLeft);
    expect(metrics.claim).toHaveBeenCalledWith(1, 'volunteer', 'percent20', 'no_codes', 'test');
  });

  it('админ может получить промокод без лимита', async () => {
    const db = makeDb();
    db.claimAndGetCode.mockResolvedValue({ code: 'ADMINCODE', id: 1 });
    const { metrics } = setupWithDb(db, { admins: ['admin'] });
    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    ctx.match = ['claim:percent20', 'percent20'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(db.getTotalClaimed).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.codeIssued('ADMINCODE'));
    expect(metrics.claim).toHaveBeenCalledWith(1, 'org', 'percent20', 'success', 'admin');
  });

  it('отвечает unknownDiscountType при неизвестном типе', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:nonexistent', 'nonexistent'];
    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.unknownDiscountType);
  });
});

describe('callback query claim — edge cases', () => {
  it('отвечает unknownDiscountType при пустом typeId', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:', ''];
    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.unknownDiscountType);
  });

  it('отвечает unknownDiscountType для типа не из config.discountTypes', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:archived', 'archived'];
    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.unknownDiscountType);
  });
});

// ------------------------------------------------------------------
// /stat (CSV-выгрузка)
// ------------------------------------------------------------------
describe('/stat', () => {
  it('админ получает CSV-файл', async () => {
    const db = makeDb();
    db.getClaimStats.mockResolvedValue([
      { username: 'alice', user_id: 1, claim_count: 3, code_type: 'percent20', role: 'volunteer' },
    ]);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'stat')?.fn(ctx);
    expect(ctx.replyWithDocument).toHaveBeenCalledTimes(1);
  });

  it('пустая статистика — без файла, текстовый ответ', async () => {
    const db = makeDb();
    db.getClaimStats.mockResolvedValue([]);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'stat')?.fn(ctx);
    expect(ctx.replyWithDocument).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.statCsvEmpty);
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findMw('command', 'stat')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.notAllowed);
    expect(ctx.replyWithDocument).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------
// /stat_text (текстовая статистика)
// ------------------------------------------------------------------
describe('/stat_text', () => {
  it('админ получает текстовую статистику', async () => {
    const db = makeDb();
    db.getClaimStats.mockResolvedValue([
      { username: 'alice', user_id: 1, claim_count: 3, code_type: 'percent20', role: 'volunteer' },
    ]);
    db.getSummaryStats.mockResolvedValue([]);
    db.getTopUsers.mockResolvedValue([]);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findMw('command', 'stat_text')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalled();
    expect(ctx.replyWithDocument).not.toHaveBeenCalled();
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findMw('command', 'stat_text')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.notAllowed);
  });
});

// ------------------------------------------------------------------
// Устаревшие callback query
// ------------------------------------------------------------------
describe('stale callback query', () => {
  it('отвечает staleCallback на необработанный callback', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findMw('on', 'callback_query')?.fn(ctx);
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: TEXTS.staleCallback });
  });
});

// ------------------------------------------------------------------
// confirm_type — подтверждение типа из pending
// ------------------------------------------------------------------
describe('confirm_type', () => {
  it('админ подтверждает тип из pending', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(5);
    db.confirmPendingCodes.mockResolvedValue({ added: 5, archived: 2 });
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    ctx.match = ['confirm_type:percent20', 'percent20'];

    await findMw('callbackQuery', /^confirm_type:(.+)/)?.fn(ctx);
    expect(db.confirmPendingCodes).toHaveBeenCalledWith('percent20', 1, false);
    expect(ctx.editMessageText).toHaveBeenCalledWith(
      'Добавлено 5 промокодов типа 20%. Архивировано старых: 2.'
    );
  });

  it('админ подтверждает fixed-тип — isFixed=true', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(3);
    db.confirmPendingCodes.mockResolvedValue({ added: 3, archived: 0 });
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    ctx.match = ['confirm_type:first_wave_price', 'first_wave_price'];

    await findMw('callbackQuery', /^confirm_type:(.+)/)?.fn(ctx);
    expect(db.confirmPendingCodes).toHaveBeenCalledWith('first_wave_price', 1, true);
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['confirm_type:percent20', 'percent20'];

    await findMw('callbackQuery', /^confirm_type:(.+)/)?.fn(ctx);
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: TEXTS.notAllowed });
  });

  it('пустой pending — сообщает об этом', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(0);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    ctx.match = ['confirm_type:percent20', 'percent20'];

    await findMw('callbackQuery', /^confirm_type:(.+)/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith('Нет ожидающих загрузки промокодов.');
  });

  it('неизвестный тип — unknownDiscountType', async () => {
    setup({ admins: ['admin'] });
    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    ctx.match = ['confirm_type:nonexistent', 'nonexistent'];

    await findMw('callbackQuery', /^confirm_type:(.+)/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.unknownDiscountType);
  });

  it('пустой typeId — unknownDiscountType', async () => {
    setup({ admins: ['admin'] });
    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    ctx.match = ['confirm_type:', ''];

    await findMw('callbackQuery', /^confirm_type:(.+)/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.unknownDiscountType);
  });
});

// ------------------------------------------------------------------
// cancel_pending — отмена загрузки
// ------------------------------------------------------------------
describe('cancel_pending', () => {
  function findCancelPending(): MiddlewareEntry | undefined {
    return middlewares.find(
      (m) => m.type === 'callbackQuery' && (m.pattern as unknown as string) === 'cancel_pending'
    );
  }

  it('админ отменяет pending', async () => {
    const db = makeDb();
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };

    await findCancelPending()?.fn(ctx);
    expect(db.clearPendingCodes).toHaveBeenCalled();
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.uploadCancelled);
  });

  it('не-админ получает отказ', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };

    await findCancelPending()?.fn(ctx);
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: TEXTS.notAllowed });
  });
});

// ------------------------------------------------------------------
// Pending guard middleware
// ------------------------------------------------------------------
describe('pending guard middleware', () => {
  it('блокирует команду если есть pending', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(3);
    db.getPendingMetadata.mockResolvedValue({ count: 3, rawValue: '10200', category: 'fixed' });
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    const next = vi.fn().mockResolvedValue(undefined);

    // pending guard — 4-й middleware (индекс 4, после anti-spam, auth, confirm_type, cancel_pending)
    await middlewares[4]?.fn(ctx, next);
    expect(ctx.reply).toHaveBeenCalled();
    expect(ctx.reply.mock.calls[0]?.[0]).toContain('незавершённая загрузка');
    expect(next).not.toHaveBeenCalled();
  });

  it('пропускает если нет pending', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(0);
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({ from: { id: 1, username: 'admin', first_name: 'Admin' } });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    const next = vi.fn().mockResolvedValue(undefined);

    await middlewares[4]?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  it('пропускает если пользователь не админ', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(3);
    setupWithDb(db);

    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    const next = vi.fn().mockResolvedValue(undefined);

    await middlewares[4]?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  it('пропускает confirm_type callback через pending guard', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(3);
    db.getPendingMetadata.mockResolvedValue({ count: 3, rawValue: '10200', category: 'fixed' });
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({
      from: { id: 1, username: 'admin', first_name: 'Admin' },
      callbackQuery: { data: 'confirm_type:percent20' },
    });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    const next = vi.fn().mockResolvedValue(undefined);

    await middlewares[4]?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  it('пропускает cancel_pending callback через pending guard', async () => {
    const db = makeDb();
    db.getPendingCount.mockResolvedValue(3);
    db.getPendingMetadata.mockResolvedValue({ count: 3, rawValue: '10200', category: 'fixed' });
    setupWithDb(db, { admins: ['admin'] });

    const ctx = makeCtx({
      from: { id: 1, username: 'admin', first_name: 'Admin' },
      callbackQuery: { data: 'cancel_pending' },
    });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    const next = vi.fn().mockResolvedValue(undefined);

    await middlewares[4]?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  describe('bot.catch', () => {
    function findCatchHandler(
      bot: Record<string, unknown>
    ): (err: { ctx: Record<string, unknown>; message: string }) => Promise<void> {
      return (bot.catch as ReturnType<typeof vi.fn>).mock.calls[0][0];
    }

    it('логирует SYSTEM_ERROR и отвечает пользователю при ошибке', async () => {
      const { bot, metrics } = setup();
      const handler = findCatchHandler(bot);

      const ctx = makeCtx();
      const err = { ctx, message: 'Test error', stack: 'Error: Test error\n  at ...' };

      await handler(err as never);

      expect(metrics.track).toHaveBeenCalledWith(
        'system_error',
        expect.objectContaining({
          userId: 12345,
          username: 'testuser',
          detail: 'unknown',
          result: 'error',
        })
      );
      expect(ctx.reply).toHaveBeenCalledWith(TEXTS.systemError);
    });

    it('не вызывает track и reply при отсутствии ctx.from', async () => {
      const { bot, metrics } = setup();
      const handler = findCatchHandler(bot);

      const ctx = makeCtx({ from: undefined });
      const err = { ctx, message: 'No user' };

      await handler(err as never);

      expect(metrics.track).not.toHaveBeenCalled();
      expect(ctx.reply).not.toHaveBeenCalled();
    });

    it('использует role из person если доступна', async () => {
      const { bot, metrics } = setup();
      const handler = findCatchHandler(bot);

      const ctx = makeCtx();
      (ctx as unknown as { person: unknown }).person = { role: 'admin' };
      const err = { ctx, message: 'Test' };

      await handler(err as never);

      expect(metrics.track).toHaveBeenCalledWith(
        'system_error',
        expect.objectContaining({ role: 'admin' })
      );
    });
  });
});
