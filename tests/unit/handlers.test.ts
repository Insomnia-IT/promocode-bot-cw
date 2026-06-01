/**
 * @vitest-environment node
 * @see src/handlers.ts — extractType, detectUploadMime, registerHandlers
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extractType, detectUploadMime, registerHandlers } from '../../src/handlers';
import { mockConfig, mockDb } from '../helpers';

const discountTypes = [
  { id: 'percentage', buttonText: '20%', category: 'percentage' as const },
  { id: 'first_wave_price', buttonText: 'FP', category: 'fixed' as const },
  { id: 'minimal_price', buttonText: 'MP', category: 'fixed' as const },
];

describe('extractType', () => {
  it('находит тип по первому слову caption', () => {
    expect(extractType('20%', 'file.xlsx', discountTypes)).toBe('percentage');
  });

  it('находит тип по caption с дополнительным текстом', () => {
    expect(
      extractType('20% скидка для волонтёров', 'file.xlsx', discountTypes)
    ).toBe('percentage');
  });

  it('игнорирует регистр в caption', () => {
    expect(extractType('fp', 'file.xlsx', discountTypes)).toBe('first_wave_price');
  });

  it('находит тип по имени файла если caption пустой', () => {
    expect(extractType(undefined, 'FP_codes.xlsx', discountTypes)).toBe(
      'first_wave_price'
    );
  });

  it('caption имеет приоритет над filename', () => {
    expect(extractType('MP', '20%_codes.xlsx', discountTypes)).toBe(
      'minimal_price'
    );
  });

  it('возвращает null если тип не найден', () => {
    expect(extractType('unknown', 'file.xlsx', discountTypes)).toBeNull();
  });

  it('возвращает null если caption и filename пусты', () => {
    expect(extractType(undefined, undefined, discountTypes)).toBeNull();
  });

  it('возвращает null для пустых строк', () => {
    expect(extractType('', '', discountTypes)).toBeNull();
  });
});

describe('detectUploadMime', () => {
  it('определяет csv по mime_type', () => {
    expect(
      detectUploadMime({
        mime_type: 'text/csv',
        file_name: 'codes.csv',
      })
    ).toBe('csv');
  });

  it('определяет xlsx по mime_type', () => {
    expect(
      detectUploadMime({
        mime_type:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        file_name: 'codes.xlsx',
      })
    ).toBe('xlsx');
  });

  it('определяет xls по mime_type', () => {
    expect(
      detectUploadMime({
        mime_type: 'application/vnd.ms-excel',
        file_name: 'codes.xls',
      })
    ).toBe('xlsx');
  });

  it('определяет csv по расширению если mime_type пустой', () => {
    expect(detectUploadMime({ mime_type: '', file_name: 'data.csv' })).toBe(
      'csv'
    );
  });

  it('определяет xlsx по расширению если mime_type пустой', () => {
    expect(detectUploadMime({ mime_type: '', file_name: 'data.xlsx' })).toBe(
      'xlsx'
    );
  });

  it('определяет xls по расширению если mime_type пустой', () => {
    expect(detectUploadMime({ mime_type: '', file_name: 'data.xls' })).toBe(
      'xlsx'
    );
  });

  it('возвращает null для неизвестного формата', () => {
    expect(
      detectUploadMime({ mime_type: 'image/png', file_name: 'image.png' })
    ).toBeNull();
  });

  it('возвращает null если нет mime_type и расширение не подходит', () => {
    expect(detectUploadMime({ mime_type: '', file_name: 'readme.txt' })).toBeNull();
  });

  it('возвращает null для пустого объекта', () => {
    expect(detectUploadMime({})).toBeNull();
  });
});

// ============================================================================
// registerHandlers
// ============================================================================

function mockBot() {
  return {
    use: vi.fn().mockReturnThis(),
    command: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    callbackQuery: vi.fn().mockReturnThis(),
  };
}

function captureHandlers(bot: ReturnType<typeof mockBot>) {
  const handlers: Record<string, Function> = {};
  let useIdx = 0;
  bot.command = vi.fn((cmd: string, fn: Function) => {
    handlers[`cmd:${cmd}`] = fn;
    return bot;
  }) as never;
  bot.use = vi.fn((fn: Function) => {
    handlers[`use:${useIdx++}`] = fn;
    return bot;
  }) as never;
  bot.on = vi.fn((evt: string, fn: Function) => {
    handlers[`on:${evt}`] = fn;
    return bot;
  }) as never;
  bot.callbackQuery = vi.fn((pattern: RegExp, fn: Function) => {
    handlers[`cq:${pattern.source}`] = fn;
    return bot;
  }) as never;
  return handlers;
}

function mockCtx(overrides: Record<string, unknown> = {}) {
  return {
    from: { id: 123, username: 'testuser', first_name: 'Test', last_name: 'User' },
    reply: vi.fn(),
    answerCallbackQuery: vi.fn(),
    editMessageText: vi.fn(),
    message: { document: null, caption: '' },
    api: { getFile: vi.fn() },
    match: '',
    ...overrides,
    person: { userId: 123, username: 'testuser', name: 'Test User', role: 'org' as const, ...(overrides.person as Record<string, unknown> || {}) },
  };
}

describe('registerHandlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('регистрирует middleware и команды на боте', () => {
    const bot = mockBot();
    const config = mockConfig();
    const db = mockDb();
    const agreemod: never = { getPerson: vi.fn() } as never;

    registerHandlers(bot as never, config, db, agreemod);

    expect(bot.use).toHaveBeenCalledTimes(2);
    expect(bot.command).toHaveBeenCalledWith('start', expect.any(Function));
    expect(bot.command).toHaveBeenCalledWith('help', expect.any(Function));
    expect(bot.command).toHaveBeenCalledWith('claim', expect.any(Function));
    expect(bot.command).toHaveBeenCalledWith('archive', expect.any(Function));
    expect(bot.command).toHaveBeenCalledWith('stat', expect.any(Function));
    expect(bot.on).toHaveBeenNthCalledWith(1, ':file', expect.any(Function));
    expect(bot.on).toHaveBeenNthCalledWith(2, 'callback_query', expect.any(Function));
    expect(bot.callbackQuery).toHaveBeenCalledWith(/^claim:(.+)$/, expect.any(Function));
    expect(bot.callbackQuery).toHaveBeenCalledWith(/^archive_type:(.+)$/, expect.any(Function));
  });

  it('/start вызывает reply с приветствием', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const startFn = handlers['cmd:start'];
    await startFn({ reply, person: { name: 'Test', userId: 1, username: 'test', role: 'volunteer' } });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Test'));
  });

  it('/start без person возвращает без reply', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const startFn = handlers['cmd:start'];
    await startFn({ reply });
    expect(reply).not.toHaveBeenCalled();
  });

  it('/help без person возвращает без reply', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const helpFn = handlers['cmd:help'];
    await helpFn({ reply });
    expect(reply).not.toHaveBeenCalled();
  });

  it('/help вызывает reply с инструкцией', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const helpFn = handlers['cmd:help'];
    await helpFn({ reply, person: { name: 'Test', userId: 1, username: 'test', role: 'volunteer' } });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('/claim'));
  });

  it('/claim без админа показывает кнопки', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const claimFn = handlers['cmd:claim'];
    await claimFn({ reply, person: { name: 'Test', userId: 1, username: 'test', role: 'org' } });
    expect(reply).toHaveBeenCalledWith(
      expect.stringContaining('Выберите тип скидки'),
      expect.objectContaining({ reply_markup: expect.anything() })
    );
  });

  it('/claim для волонтёра без доступных типов', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: 0, percentage: 0, first_wave_price: 0, minimal_price: 0 } },
    });
    registerHandlers(bot as never, cfg, mockDb(), {} as never);

    const claimFn = handlers['cmd:claim'];
    await claimFn({ reply, person: { name: 'Test', userId: 1, username: 'test', role: 'volunteer' } });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('нет доступа'));
  });

  it('/stat не-админа возвращает notAllowed', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), mockDb(), {} as never);

    const statFn = handlers['cmd:stat'];
    await statFn({ reply, person: { name: 'Test', userId: 1, username: 'test', role: 'volunteer' } });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('не позволена'));
  });

  it('/archive не-админа возвращает notAllowed', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), mockDb(), {} as never);

    const archiveFn = handlers['cmd:archive'];
    await archiveFn({ reply, person: { name: 'Test', userId: 1, username: 'test', role: 'volunteer' }, match: '' });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('не позволена'));
  });

  it('anti-spam пропускает если userId нет', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const next = vi.fn();
    registerHandlers(bot as never, mockConfig({ requestLimitSeconds: 0.5 }), mockDb(), {} as never);

    const antiSpam = handlers['use:0'];
    await antiSpam({ from: null, reply: vi.fn() }, next);
    expect(next).toHaveBeenCalled();
  });

  it('anti-spam блокирует при повторном запросе', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const reply = vi.fn();
    const next = vi.fn();
    registerHandlers(bot as never, mockConfig({ requestLimitSeconds: 10 }), mockDb(), {} as never);

    const antiSpam = handlers['use:0'];
    const ctx = { from: { id: 999 }, reply };
    await antiSpam(ctx, vi.fn());
    await antiSpam(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Do not spam'));
  });

  it('callbackQuery claim возвращает код', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue({ code: 'PROMO', id: 1 }) });
    const cfg = mockConfig({ admins: ['admin'] });
    registerHandlers(bot as never, cfg, db, {} as never);

    const cq = handlers['cq:^claim:(.+)$'];
    const ctx = mockCtx({ match: ['claim:percentage', 'percentage'] });
    await cq(ctx);
    expect(ctx.answerCallbackQuery).toHaveBeenCalled();
    expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining('Выбран тип промокода'));
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('PROMO'));
  });

  it('callbackQuery claim с неизвестным typeId', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const cfg = mockConfig({ discountTypes: [{ id: 'percentage', buttonText: '20%', category: 'percentage' as const }] });
    registerHandlers(bot as never, cfg, mockDb(), {} as never);

    const cq = handlers['cq:^claim:(.+)$'];
    const ctx = mockCtx({ match: ['claim:unknown', 'unknown'] });
    await cq(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining('неизвестный'));
  });

  it('callbackQuery claim с пустым match[1]', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const cq = handlers['cq:^claim:(.+)$'];
    const ctx = mockCtx({ match: ['claim:', ''] });
    await cq(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining('неизвестный'));
  });

  it('archive через inline callback с нулём свободных', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({
      getTypeStats: vi.fn().mockResolvedValue([{ type_id: 'first_wave_price', total: 10, free: 0, used: 10 }]),
    });
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), db, {} as never);

    const cq = handlers['cq:^archive_type:(.+)$'];
    const ctx = mockCtx({ match: ['archive_type:first_wave_price', 'first_wave_price'] });
    await cq(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining('Нет неиспользованных'));
  });

  it('/archive с аргументом типа', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({
      getTypeStats: vi.fn().mockResolvedValue([{ type_id: 'percentage', total: 10, free: 3, used: 7 }]),
      archiveUnusedCodes: vi.fn().mockResolvedValue(undefined),
    });
    registerHandlers(bot as never, mockConfig({ admins: ['admin'], discountTypes: [{ id: 'percentage', buttonText: '20%', category: 'fixed' as const }] }), db, {} as never);

    const archiveFn = handlers['cmd:archive'];
    const reply = vi.fn();
    await archiveFn({ reply, person: { userId: 1, username: 'admin', name: 'Admin', role: 'org' }, match: 'percentage' });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Архивировано'));
    expect(db.archiveUnusedCodes).toHaveBeenCalledWith('percentage');
  });

  it('/archive без аргументов показывает таблицу', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({
      getTypeStats: vi.fn().mockResolvedValue([{ type_id: 'percentage', total: 10, free: 5, used: 5 }]),
    });
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), db, {} as never);

    const archiveFn = handlers['cmd:archive'];
    const reply = vi.fn();
    await archiveFn({ reply, person: { userId: 1, username: 'admin', name: 'Admin', role: 'org' }, match: '' });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Тип'), expect.objectContaining({ reply_markup: expect.anything() }));
  });

  it('/stat для админа', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue([{ username: 'alice', user_id: 1, claim_count: 3, code_type: 'percentage' }]),
      getTypeStats: vi.fn().mockResolvedValue([{ type_id: 'percentage', total: 10, free: 7, used: 3 }]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), db, {} as never);

    const statFn = handlers['cmd:stat'];
    const reply = vi.fn();
    await statFn({ reply, person: { userId: 1, username: 'admin', name: 'Admin', role: 'org' } });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Статистика'), expect.anything());
  });

  it('stale callback query', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    registerHandlers(bot as never, mockConfig(), mockDb(), {} as never);

    const stale = handlers['on:callback_query'];
    const answerCallbackQuery = vi.fn();
    await stale({ answerCallbackQuery });
    expect(answerCallbackQuery).toHaveBeenCalledWith({ text: expect.stringContaining('устарела') });
  });

  it('/archive с неизвестным типом', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), mockDb(), {} as never);

    const archiveFn = handlers['cmd:archive'];
    const reply = vi.fn();
    await archiveFn({ reply, person: { userId: 1, username: 'admin', name: 'Admin', role: 'org' }, match: 'nonexistent' });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Неизвестный тип'));
  });

  it('archive inline callback с неизвестным типом', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), mockDb(), {} as never);

    const cq = handlers['cq:^archive_type:(.+)$'];
    const ctx = mockCtx({ match: ['archive_type:unknown', 'unknown'] });
    await cq(ctx);
    expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining('неизвестный'));
  });

  it('/archive с нулём свободных кодов', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({
      getTypeStats: vi.fn().mockResolvedValue([{ type_id: 'first_wave_price', total: 10, free: 0, used: 10 }]),
    });
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), db, {} as never);

    const archiveFn = handlers['cmd:archive'];
    const reply = vi.fn();
    await archiveFn({ reply, person: { userId: 1, username: 'admin', name: 'Admin', role: 'org' }, match: 'first_wave_price' });
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Нет неиспользованных'));
  });

  it('callbackQuery claim лимит превышен', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({ getTotalClaimed: vi.fn().mockResolvedValue(99) });
    registerHandlers(bot as never, mockConfig({ admins: [], limits: { ...mockConfig().limits, volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 } } }), db, {} as never);

    const cq = handlers['cq:^claim:(.+)$'];
    const ctx = mockCtx({ match: ['claim:percentage', 'percentage'], person: { userId: 1, username: 'user', name: 'User', role: 'volunteer' } });
    await cq(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('лимит'));
  });

  it('callbackQuery claim нет свободных кодов', async () => {
    const bot = mockBot();
    const handlers = captureHandlers(bot);
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue(null) });
    registerHandlers(bot as never, mockConfig({ admins: ['admin'] }), db, {} as never);

    const cq = handlers['cq:^claim:(.+)$'];
    const ctx = mockCtx({ match: ['claim:percentage', 'percentage'] });
    await cq(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('закончились'));
  });
});
