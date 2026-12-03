import { describe, expect, it } from 'vitest';
import { createLogger, createSilentLogger } from '../../src/observability/logger.ts';

const fixedNow = (): Date => new Date('2026-12-03T00:00:00.000Z');

describe('createLogger', () => {
  it('writes one JSON line per event with time, level, event and fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line), now: fixedNow });

    logger.info('inquiry_processed', {
      requestId: 'r-1',
      status: 200,
      redactions: { EMAIL: 1, CREDIT_CARD: 0, SSN: 2 },
    });

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      time: '2026-12-03T00:00:00.000Z',
      level: 'info',
      event: 'inquiry_processed',
      requestId: 'r-1',
      status: 200,
      redactions: { EMAIL: 1, CREDIT_CARD: 0, SSN: 2 },
    });
  });

  it('supports warn and error levels and drops undefined fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line), now: fixedNow });

    logger.warn('circuit_state_change', { from: 'CLOSED', to: 'OPEN', extra: undefined });
    logger.error('unhandled_error');

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { time: '2026-12-03T00:00:00.000Z', level: 'warn', event: 'circuit_state_change', from: 'CLOSED', to: 'OPEN' },
      { time: '2026-12-03T00:00:00.000Z', level: 'error', event: 'unhandled_error' },
    ]);
  });

  it('does not let fields override reserved keys', () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line), now: fixedNow });

    logger.info('real_event', { level: 'error', event: 'spoofed', time: 'never' });

    expect(JSON.parse(lines[0] ?? '')).toEqual({
      time: '2026-12-03T00:00:00.000Z',
      level: 'info',
      event: 'real_event',
    });
  });

  it('keeps each entry on a single line even if a value contains newlines', () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line), now: fixedNow });

    logger.info('x', { reason: 'line1\nline2' });

    expect(lines[0]).not.toContain('\n');
  });
});

describe('createSilentLogger', () => {
  it('accepts calls and writes nothing', () => {
    const logger = createSilentLogger();
    expect(() => {
      logger.info('a');
      logger.warn('b');
      logger.error('c');
    }).not.toThrow();
  });
});
