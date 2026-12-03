import { describe, expect, it, vi } from 'vitest';
import {
  CircuitBreaker,
  CircuitOpenError,
  type CircuitStateChange,
} from '../../src/resilience/circuit-breaker.ts';

const RESET_MS = 30_000;

function setup() {
  const clock = { now: 1_000_000 };
  const changes: CircuitStateChange[] = [];
  const breaker = new CircuitBreaker({
    failureThreshold: 3,
    resetTimeoutMs: RESET_MS,
    now: () => clock.now,
    onStateChange: (change) => changes.push(change),
  });
  return { breaker, clock, changes };
}

const succeed = (): Promise<string> => Promise.resolve('ok');
const fail = (): Promise<string> => Promise.reject(new Error('upstream down'));

async function failTimes(breaker: CircuitBreaker, times: number): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await expect(breaker.execute(fail)).rejects.toThrow('upstream down');
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('CircuitBreaker: CLOSED', () => {
  it('starts CLOSED and passes results and errors through unchanged', async () => {
    const { breaker } = setup();
    const error = new Error('specific');

    expect(breaker.getState()).toBe('CLOSED');
    await expect(breaker.execute(succeed)).resolves.toBe('ok');
    await expect(breaker.execute(() => Promise.reject(error))).rejects.toBe(error);
  });

  it('opens after 3 consecutive failures (FR-019)', async () => {
    const { breaker, changes } = setup();

    await failTimes(breaker, 2);
    expect(breaker.getState()).toBe('CLOSED');

    await failTimes(breaker, 1);
    expect(breaker.getState()).toBe('OPEN');
    expect(changes).toEqual([{ from: 'CLOSED', to: 'OPEN' }]);
  });

  it('resets the failure count on any success (FR-022)', async () => {
    const { breaker } = setup();

    await failTimes(breaker, 2);
    await breaker.execute(succeed);
    await failTimes(breaker, 2);
    expect(breaker.getState()).toBe('CLOSED');

    await failTimes(breaker, 1);
    expect(breaker.getState()).toBe('OPEN');
  });

  it('counts a synchronous throw as a failure', async () => {
    const { breaker } = setup();
    const throwsSync = (): Promise<string> => {
      throw new Error('sync');
    };

    for (let index = 0; index < 3; index += 1) await expect(breaker.execute(throwsSync)).rejects.toThrow('sync');
    expect(breaker.getState()).toBe('OPEN');
  });
});

describe('CircuitBreaker: OPEN', () => {
  it('rejects immediately without calling the operation, reporting the remaining time (FR-020)', async () => {
    const { breaker, clock } = setup();
    await failTimes(breaker, 3);
    clock.now += 12_500;
    const operation = vi.fn(succeed);

    const error = await breaker.execute(operation).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CircuitOpenError);
    expect((error as CircuitOpenError).retryAfterMs).toBe(17_500);
    expect(operation).not.toHaveBeenCalled();
  });

  it('moves to HALF_OPEN once the reset timeout has elapsed (FR-021)', async () => {
    const { breaker, clock, changes } = setup();
    await failTimes(breaker, 3);

    clock.now += RESET_MS - 1;
    expect(breaker.getState()).toBe('OPEN');

    clock.now += 1;
    expect(breaker.getState()).toBe('HALF_OPEN');
    expect(changes.at(-1)).toEqual({ from: 'OPEN', to: 'HALF_OPEN' });
  });
});

describe('CircuitBreaker: HALF_OPEN', () => {
  it('allows exactly one trial call; others are rejected while it runs', async () => {
    const { breaker, clock } = setup();
    await failTimes(breaker, 3);
    clock.now += RESET_MS;
    const trial = deferred<string>();
    const trialOperation = vi.fn(() => trial.promise);
    const otherOperation = vi.fn(succeed);

    const trialResult = breaker.execute(trialOperation);
    const otherError = await breaker.execute(otherOperation).catch((caught: unknown) => caught);

    expect(trialOperation).toHaveBeenCalledTimes(1);
    expect(otherOperation).not.toHaveBeenCalled();
    expect(otherError).toBeInstanceOf(CircuitOpenError);
    expect((otherError as CircuitOpenError).retryAfterMs).toBe(1000);

    trial.resolve('recovered');
    await expect(trialResult).resolves.toBe('recovered');
  });

  it('closes after a successful trial, with a fresh failure count', async () => {
    const { breaker, clock, changes } = setup();
    await failTimes(breaker, 3);
    clock.now += RESET_MS;

    await breaker.execute(succeed);

    expect(breaker.getState()).toBe('CLOSED');
    expect(changes.map(({ to }) => to)).toEqual(['OPEN', 'HALF_OPEN', 'CLOSED']);
    await failTimes(breaker, 2);
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('re-opens after a failed trial and restarts the reset timer', async () => {
    const { breaker, clock } = setup();
    await failTimes(breaker, 3);
    clock.now += RESET_MS;

    await failTimes(breaker, 1);
    expect(breaker.getState()).toBe('OPEN');

    clock.now += RESET_MS - 1;
    expect(breaker.getState()).toBe('OPEN');
    clock.now += 1;
    expect(breaker.getState()).toBe('HALF_OPEN');
  });
});

describe('CircuitBreaker: stale results (FR-023)', () => {
  it('ignores a late success from a call started before the breaker opened', async () => {
    const { breaker } = setup();
    const slow = deferred<string>();
    const slowResult = breaker.execute(() => slow.promise);

    await failTimes(breaker, 3);
    expect(breaker.getState()).toBe('OPEN');

    slow.resolve('late');
    await expect(slowResult).resolves.toBe('late');
    expect(breaker.getState()).toBe('OPEN');
  });

  it('ignores a late failure from a call started before the breaker closed again', async () => {
    const { breaker, clock } = setup();
    const slow = deferred<string>();
    const slowResult = breaker.execute(() => slow.promise);
    await failTimes(breaker, 3);
    clock.now += RESET_MS;
    await breaker.execute(succeed);
    expect(breaker.getState()).toBe('CLOSED');

    slow.reject(new Error('late failure'));
    await expect(slowResult).rejects.toThrow('late failure');
    await failTimes(breaker, 2);

    expect(breaker.getState()).toBe('CLOSED');
  });
});

describe('CircuitBreaker: options', () => {
  it.each([
    [{ failureThreshold: 0, resetTimeoutMs: 1000 }],
    [{ failureThreshold: 3, resetTimeoutMs: 0 }],
    [{ failureThreshold: 1.5, resetTimeoutMs: 1000 }],
  ])('rejects invalid options %j', (options) => {
    expect(() => new CircuitBreaker(options)).toThrow(RangeError);
  });
});
