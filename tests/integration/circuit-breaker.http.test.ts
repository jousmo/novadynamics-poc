import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockAiClient } from '../../src/ai/mock-ai-client.ts';
import { CircuitBreaker } from '../../src/resilience/circuit-breaker.ts';
import { buildTestApp, createMemoryAuditLog, createSpyAiClient, type SpyAiClient } from '../helpers/test-app.ts';

const ENDPOINT = '/secure-inquiry';
const RESET_MS = 30_000;

function setup(aiClient: SpyAiClient = createSpyAiClient('fail'), aiTimeoutMs = 1000) {
  const clock = { now: 0 };
  const breaker = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: RESET_MS, now: () => clock.now });
  const auditLog = createMemoryAuditLog();
  const { app, logger } = buildTestApp({ aiClient, breaker, auditLog, config: { aiTimeoutMs } });
  const send = (message = 'hi') => request(app).post(ENDPOINT).send({ userId: 'u1', message });
  return { app, breaker, clock, auditLog, aiClient, logger, send };
}

describe('circuit breaker over HTTP (US3)', () => {
  it('after 3 consecutive AI failures answers 503 "Service Busy" instantly without calling the AI', async () => {
    const { send, aiClient, auditLog } = setup();

    for (let index = 0; index < 3; index += 1) await send().expect(502);

    const started = performance.now();
    const response = await send();
    const elapsed = performance.now() - started;

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ message: 'Service Busy' });
    expect(response.headers['retry-after']).toBe('30');
    expect(elapsed).toBeLessThan(50);
    expect(aiClient.prompts).toHaveLength(3);
    expect(auditLog.entries.map((entry) => entry.outcome)).toEqual([
      'ai_failure',
      'ai_failure',
      'ai_failure',
      'circuit_open',
    ]);
    expect(auditLog.entries.at(-1)?.id).toBe(response.headers['x-request-id']);
  });

  it('reports the remaining open time in Retry-After (whole seconds, rounded up)', async () => {
    const { send, clock } = setup();
    for (let index = 0; index < 3; index += 1) await send().expect(502);

    clock.now += 12_500;
    const response = await send().expect(503);

    expect(response.headers['retry-after']).toBe('18');
  });

  it('recovers through a successful HALF_OPEN trial', async () => {
    const { send, clock, aiClient, breaker } = setup();
    for (let index = 0; index < 3; index += 1) await send().expect(502);
    await send().expect(503);

    clock.now += RESET_MS;
    aiClient.behaviour = 'succeed';

    await send().expect(200);
    expect(breaker.getState()).toBe('CLOSED');
    await send().expect(200);
  });

  it('re-opens when the HALF_OPEN trial fails', async () => {
    const { send, clock, breaker } = setup();
    for (let index = 0; index < 3; index += 1) await send().expect(502);

    clock.now += RESET_MS;
    await send().expect(502);

    expect(breaker.getState()).toBe('OPEN');
    await send().expect(503);
  });

  it('stays CLOSED when a success interrupts the failure streak', async () => {
    const { send, aiClient, breaker } = setup();

    await send().expect(502);
    await send().expect(502);
    aiClient.behaviour = 'succeed';
    await send().expect(200);
    aiClient.behaviour = 'fail';
    await send().expect(502);
    await send().expect(502);

    expect(breaker.getState()).toBe('CLOSED');
    expect(aiClient.prompts).toHaveLength(5);
  });

  it('counts AI timeouts as failures (FR-016)', async () => {
    const slowAi = createMockAiClient({ delayMs: 500, failureRate: 0 });
    const spy = createSpyAiClient((prompt, options) => slowAi.generateAnswer(prompt, options));
    const { send } = setup(spy, 20);

    for (let index = 0; index < 3; index += 1) await send().expect(502);

    await send().expect(503);
    expect(spy.prompts).toHaveLength(3);
  });

  it('logs every state change', async () => {
    const clock = { now: 0 };
    const changes: string[] = [];
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      resetTimeoutMs: RESET_MS,
      now: () => clock.now,
      onStateChange: ({ from, to }) => changes.push(`${from}->${to}`),
    });
    const aiClient = createSpyAiClient('fail');
    const { app } = buildTestApp({ aiClient, breaker });

    for (let index = 0; index < 3; index += 1) await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'x' });
    clock.now += RESET_MS;
    aiClient.behaviour = 'succeed';
    await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'x' });

    expect(changes).toEqual(['CLOSED->OPEN', 'OPEN->HALF_OPEN', 'HALF_OPEN->CLOSED']);
  });
});
