import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiServiceError, GENERATED_ANSWER, createMockAiClient } from '../../src/ai/mock-ai-client.ts';

describe('createMockAiClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers "Generated Answer." only after the configured delay', async () => {
    const client = createMockAiClient({ delayMs: 2000, failureRate: 0 });
    let settled = false;
    const answer = client.generateAnswer('hello').finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(1999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toBe(GENERATED_ANSWER);
    expect(GENERATED_ANSWER).toBe('Generated Answer.');
  });

  it('fails after the delay when the failure rate is 1', async () => {
    const client = createMockAiClient({ delayMs: 2000, failureRate: 1 });
    let settled = false;
    const answer = client.generateAnswer('hello').finally(() => {
      settled = true;
    });
    answer.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(1999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).rejects.toBeInstanceOf(AiServiceError);
  });

  it.each([
    [0.49, 'fails'],
    [0.5, 'succeeds'],
  ])('with failureRate 0.5 and random() = %s it %s', async (roll, outcome) => {
    const client = createMockAiClient({ delayMs: 0, failureRate: 0.5, random: () => roll });
    const answer = client.generateAnswer('hello');
    answer.catch(() => undefined);
    await vi.runAllTimersAsync();

    if (outcome === 'fails') await expect(answer).rejects.toBeInstanceOf(AiServiceError);
    else await expect(answer).resolves.toBe(GENERATED_ANSWER);
  });

  it('never fails with failureRate 0', async () => {
    const client = createMockAiClient({ delayMs: 0, failureRate: 0, random: () => 0 });
    const answer = client.generateAnswer('hello');
    await vi.runAllTimersAsync();
    await expect(answer).resolves.toBe(GENERATED_ANSWER);
  });

  it('fails when simulateFailure is requested', async () => {
    const client = createMockAiClient({ delayMs: 10, failureRate: 0 });
    const answer = client.generateAnswer('hello', { simulateFailure: true });
    answer.catch(() => undefined);
    await vi.runAllTimersAsync();
    await expect(answer).rejects.toBeInstanceOf(AiServiceError);
  });

  it('rejects with the abort reason and clears its timer when aborted', async () => {
    const client = createMockAiClient({ delayMs: 2000, failureRate: 0 });
    const controller = new AbortController();
    const answer = client.generateAnswer('hello', { signal: controller.signal });
    answer.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(500);
    const reason = new Error('timed out');
    controller.abort(reason);

    await expect(answer).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const client = createMockAiClient({ delayMs: 2000, failureRate: 0 });
    const reason = new Error('already aborted');
    await expect(client.generateAnswer('hello', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });
});
