/**
 * @vitest-environment node
 * @see src/metrics.ts
 */
import { describe, expect, it, vi } from 'vitest';
import { MetricEvent, MetricsService } from '../../src/metrics';

function makeD1Mock() {
  const run = vi.fn().mockResolvedValue({ success: true });
  const bind = vi.fn(() => ({ run }));
  const prepare = vi.fn(() => ({ bind }));
  return { prepare, bind, run };
}

function makeCtxMock() {
  return { waitUntil: vi.fn() };
}

describe('MetricsService', () => {
  it('пишет в D1 при вызове track', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never);

    svc.track(MetricEvent.CLAIM, {
      userId: 123,
      role: 'volunteer',
      detail: 'percentage',
      result: 'success',
    });

    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO log_event'));
    expect(db.bind).toHaveBeenCalledWith(123, 'claim', 'volunteer', 'percentage', 'success', '');
    expect(ctx.waitUntil).toHaveBeenCalled();
  });

  it('не пишет если disabled', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never, false);

    svc.track(MetricEvent.CLAIM);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it('не пишет если нет binding (undefined db)', () => {
    const svc = new MetricsService(undefined as never, undefined as never);
    svc.track(MetricEvent.CLAIM);
    // no error
  });

  it('helper claim() вызывает track с правильными аргументами', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never);

    svc.claim(456, 'org', 'first_wave_price', 'success', 'testuser');

    expect(db.prepare).toHaveBeenCalled();
    expect(db.bind).toHaveBeenCalledWith(
      456,
      'claim',
      'org',
      'first_wave_price',
      'success',
      'testuser'
    );
  });

  it('helper auth() вызывает track с правильными аргументами', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never);

    svc.auth(789, 'agreemod', 'success', 'hr');

    expect(db.bind).toHaveBeenCalledWith(789, 'auth', 'hr', 'agreemod', 'success', '');
  });

  it('helper fileUpload() вызывает track с правильными аргументами', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never);

    svc.fileUpload(111, 'csv', 'success');

    expect(db.bind).toHaveBeenCalledWith(111, 'file_upload', 'admin', 'csv', 'success', '');
  });

  it('helper command() вызывает track с правильными аргументами', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never);

    svc.command(222, 'volunteer', '/claim');

    expect(db.bind).toHaveBeenCalledWith(222, 'command', 'volunteer', '/claim', '', '');
  });

  it('helper spam() вызывает track с правильными аргументами', () => {
    const db = makeD1Mock();
    const ctx = makeCtxMock();
    const svc = new MetricsService(db as never, ctx as never);

    svc.spam(333);

    expect(db.bind).toHaveBeenCalledWith(333, 'spam', '', '', '', '');
  });

  it('setCtx обновляет ExecutionContext', () => {
    const db = makeD1Mock();
    const ctx1 = makeCtxMock();
    const ctx2 = makeCtxMock();
    const svc = new MetricsService(db as never, ctx1 as never);

    svc.track(MetricEvent.CLAIM, { userId: 1 });
    expect(ctx1.waitUntil).toHaveBeenCalledTimes(1);
    expect(ctx2.waitUntil).not.toHaveBeenCalled();

    svc.setCtx(ctx2 as never);
    svc.track(MetricEvent.CLAIM, { userId: 2 });

    expect(ctx2.waitUntil).toHaveBeenCalledTimes(1);
    expect(ctx1.waitUntil).toHaveBeenCalledTimes(1);
  });
});
