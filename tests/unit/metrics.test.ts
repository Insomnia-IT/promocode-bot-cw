/**
 * @vitest-environment node
 * @see src/metrics.ts
 */
import { describe, expect, it, vi } from 'vitest';
import { MetricEvent, MetricsService } from '../../src/metrics';

function makeAnalyticsMock() {
  return {
    writeDataPoint: vi.fn(),
  };
}

describe('MetricsService', () => {
  it('пишет data point при вызове track', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.track(MetricEvent.CLAIM, {
      userId: 123,
      role: 'volunteer',
      detail: 'percentage',
      result: 'success',
    });

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['123'],
      blobs: ['claim', 'volunteer', 'percentage', 'success', '123'],
      doubles: [1, 0],
    });
  });

  it('не пишет если disabled', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine, false);

    svc.track(MetricEvent.CLAIM);
    expect(ae.writeDataPoint).not.toHaveBeenCalled();
  });

  it('не пишет если нет binding', () => {
    const svc = new MetricsService(undefined);

    svc.track(MetricEvent.CLAIM);
    // no error
  });

  it('helper claim() вызывает track с правильными аргументами', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.claim(456, 'org', 'first_wave_price', 'success', 'testuser');

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['testuser'],
      blobs: ['claim', 'org', 'first_wave_price', 'success', '456'],
      doubles: [1, 0],
    });
  });

  it('helper auth() вызывает track с правильными аргументами', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.auth(789, 'agreemod', 'success', 'hr');

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['789'],
      blobs: ['auth', 'hr', 'agreemod', 'success', '789'],
      doubles: [1, 0],
    });
  });

  it('helper fileUpload() вызывает track с правильными аргументами', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.fileUpload(111, 'csv', 'success', 42);

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['111'],
      blobs: ['file_upload', 'admin', 'csv', 'success', '111'],
      doubles: [1, 42],
    });
  });

  it('helper command() вызывает track с правильными аргументами', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.command(222, 'volunteer', '/claim');

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['222'],
      blobs: ['command', 'volunteer', '/claim', '', '222'],
      doubles: [1, 0],
    });
  });

  it('helper spam() вызывает track с правильными аргументами', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.spam(333);

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['333'],
      blobs: ['spam', '', '', '', '333'],
      doubles: [1, 0],
    });
  });

  it('helper timing() вызывает writeDataPoint с правильными аргументами', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.timing('parse', 500);

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['0'],
      blobs: ['timing', 'file_processing', 'parse', '', ''],
      doubles: [1, 500],
    });
  });

  it('helper timing() использует 0 по умолчанию', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine);

    svc.timing('init');

    expect(ae.writeDataPoint).toHaveBeenCalledWith({
      indexes: ['0'],
      blobs: ['timing', 'file_processing', 'init', '', ''],
      doubles: [1, 0],
    });
  });

  it('helper timing() ничего не делает если disabled', () => {
    const ae = makeAnalyticsMock();
    const svc = new MetricsService(ae as unknown as AnalyticsEngine, false);

    svc.timing('step', 100);

    expect(ae.writeDataPoint).not.toHaveBeenCalled();
  });
});
