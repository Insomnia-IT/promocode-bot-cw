/**
 * @vitest-environment node
 * @see src/handlers.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    requestLimitSeconds: 0.5,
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
    logActivity: vi.fn().mockResolvedValue(undefined),
    getTotalClaimed: vi.fn().mockResolvedValue(0),
    getClaimedByType: vi.fn().mockResolvedValue(0),
    claimAndGetCode: vi.fn().mockResolvedValue(null),
    archiveUnusedCodes: vi.fn().mockResolvedValue(undefined),
    loadPromocodes: vi.fn().mockResolvedValue(undefined),
    getClaimStats: vi.fn().mockResolvedValue([]),
    getSummaryStats: vi.fn().mockResolvedValue([]),
    getTopUsers: vi.fn().mockResolvedValue([]),
    getTopClaimers: vi.fn().mockResolvedValue([]),
    getUniqueUsersLastHours: vi.fn().mockResolvedValue(0),
    getClaimsLastHours: vi.fn().mockResolvedValue(0),
    getArchivedCount: vi.fn().mockResolvedValue(0),
  };
}

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    from: { id: 12345, username: 'testuser', first_name: 'Test', last_name: 'User' },
    reply: vi.fn().mockResolvedValue(undefined),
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
  const agreemod = { getPerson: vi.fn() };
  const metrics = makeMetrics();
  registerHandlers(bot as never, cfg, db, agreemod as unknown as AgreemodClient, metrics as never);
  return { bot, cfg, db, agreemod, metrics };
}

function setupWithDb(db: ReturnType<typeof makeDb>, config?: Record<string, unknown>) {
  middlewares.length = 0;
  const bot = new (BotMock as unknown as new (...args: unknown[]) => Record<string, unknown>)();
  const cfg = makeConfig(config);
  const agreemod = { getPerson: vi.fn() };
  const metrics = makeMetrics();
  registerHandlers(bot as never, cfg, db, agreemod as unknown as AgreemodClient, metrics as never);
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
        { username: 'alice', user_id: 1, claim_count: 3, code_type: 'PERCENTAGE' },
      ]);
    db.getSummaryStats.mockResolvedValue([{ title: 'PERCENTAGE', used: 10, free: 50 }]);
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
      expect.stringContaining('Business Metrics'),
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
    });

    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx();
    // Auth middleware — второй use (индекс 1), пропускаем антиспам (0)
    await middlewares[1]?.fn(ctx, next);
    expect(db.upsertUser).toHaveBeenCalledWith(12345, 'testuser', '[волонтёр] Test User');
    expect(db.logActivity).toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
    expect(metrics.auth).toHaveBeenCalledWith(12345, 'agreemod', 'success', 'volunteer');
  });

  it('отвечает ошибкой и НЕ вызывает next при неудачной аутентификации', async () => {
    const { agreemod } = setup();
    agreemod.getPerson.mockRejectedValue(new Error('fail'));

    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx();
    await middlewares[1]?.fn(ctx, next);
    expect(ctx.reply).toHaveBeenCalled();
    // fallback на hardcoded, но testuser не в списках — userNotFound
    expect(next).not.toHaveBeenCalled();
  });

  it('ничего не делает если нет ctx.from', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx({ from: undefined });
    await middlewares[1]?.fn(ctx, next);
    expect(next).not.toHaveBeenCalled();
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
  it('отвечает инструкцией', async () => {
    setup();
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    await findMw('command', 'help')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.help('Test'));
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
        org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
        hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
        volunteer: { total: 0, percentage: 0, first_wave_price: 0, minimal_price: 0 },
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
    ctx.match = ['claim:percentage', 'percentage'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.answerCallbackQuery).toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.codeIssued('TESTCODE'));
    expect(metrics.claim).toHaveBeenCalledWith(1, 'volunteer', 'percentage', 'success', 'test');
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
    ctx.match = ['claim:percentage', 'percentage'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.limitExceeded);
    expect(metrics.claim).toHaveBeenCalledWith(
      1,
      'volunteer',
      'percentage',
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
    ctx.match = ['claim:percentage', 'percentage'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.noCodesLeft);
    expect(metrics.claim).toHaveBeenCalledWith(1, 'volunteer', 'percentage', 'no_codes', 'test');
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
    ctx.match = ['claim:percentage', 'percentage'];

    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(db.getTotalClaimed).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.codeIssued('ADMINCODE'));
    expect(metrics.claim).toHaveBeenCalledWith(1, 'org', 'percentage', 'success', 'admin');
  });

  it('отвечает unknownDiscountType при ARCHIVED', async () => {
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

describe('callback query claim — edge cases', () => {
  it('отвечает unknownDiscountType при пустом typeKey', async () => {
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

  it('отвечает unknownDiscountType если нет текста кнопки для типа', async () => {
    setup({ discountNames: { first_wave_price: 'FP', minimal_price: 'MP' } });
    const ctx = makeCtx();
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    ctx.match = ['claim:percentage', 'percentage'];
    await findMw('callbackQuery', /^claim:(.+)$/)?.fn(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(TEXTS.unknownDiscountType);
  });
});

// ------------------------------------------------------------------
// Загрузка файлов (CSV/XLSX)
// ------------------------------------------------------------------
describe('file upload', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('не-админ не может загрузить файл', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx({
      message: {
        document: { file_id: 'f1', mime_type: 'text/csv', file_name: 'codes.csv' },
      },
    });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'test',
      name: 'Test',
      role: 'volunteer',
    };
    await findMw('on', ':file')?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  it('пропускает файл с неподдерживаемым типом', async () => {
    setup();
    const next = vi.fn().mockResolvedValue(undefined);
    const ctx = makeCtx({
      from: { id: 1, username: 'admin', first_name: 'Admin' },
      message: {
        document: { file_id: 'f1', mime_type: 'text/plain', file_name: 'test.txt' },
      },
    });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    await findMw('on', ':file')?.fn(ctx, next);
    expect(next).toHaveBeenCalled();
  });

  it('загружает промокоды из CSV файла и логирует метрику', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        text: () =>
          Promise.resolve(
            'code,value,type\nCODE1,20,percentage\nCODE2,800,first_wave_price\nCODE3,1500,minimal_price'
          ),
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      })
    );

    const db = makeDb();
    const { metrics } = setupWithDb(db, { admins: ['admin'], botToken: 'test-token' });
    const ctx = makeCtx({
      from: { id: 1, username: 'admin', first_name: 'Admin' },
      message: {
        document: { file_id: 'f1', mime_type: 'text/csv', file_name: 'codes.csv' },
      },
      api: { getFile: vi.fn().mockResolvedValue({ file_path: 'test/codes.csv' }) },
    });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    await findMw('on', ':file')?.fn(ctx, vi.fn());
    expect(db.loadPromocodes).toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('Загружено'));
    expect(metrics.fileUpload).toHaveBeenCalledWith(1, 'csv', 'success', 3);
  }, 15000);

  it('сообщает об ошибке при скачивании файла', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));

    const db = makeDb();
    setupWithDb(db, { admins: ['admin'], botToken: 'test-token' });
    const ctx = makeCtx({
      from: { id: 1, username: 'admin', first_name: 'Admin' },
      message: {
        document: { file_id: 'f1', mime_type: 'text/csv', file_name: 'codes.csv' },
      },
      api: { getFile: vi.fn().mockResolvedValue({ file_path: 'test/codes.csv' }) },
    });
    (ctx as unknown as { person: unknown }).person = {
      userId: 1,
      username: 'admin',
      name: 'Admin',
      role: 'org',
    };
    await findMw('on', ':file')?.fn(ctx, vi.fn());
    expect(ctx.reply).toHaveBeenCalledWith(TEXTS.fileDownloadError(404));
  });
});

// ------------------------------------------------------------------
// /stat
// ------------------------------------------------------------------
describe('/stat', () => {
  it('админ получает статистику', async () => {
    const db = makeDb();
    db.getClaimStats.mockResolvedValue([
      { username: 'alice', user_id: 1, claim_count: 3, code_type: 'PERCENTAGE' },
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

    await findMw('command', 'stat')?.fn(ctx);
    expect(ctx.reply).toHaveBeenCalled();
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
