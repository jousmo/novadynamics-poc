import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockAiClient } from '../../src/ai/mock-ai-client.ts';
import { UUID_PATTERN, buildTestApp, createSpyAiClient } from '../helpers/test-app.ts';

const ENDPOINT = '/secure-inquiry';

/** A spy around the real mock AI, so simulated failures really fail. */
const realMockSpy = (failureRate = 0) => {
  const mock = createMockAiClient({ delayMs: 0, failureRate });
  return createSpyAiClient((prompt, options) => mock.generateAnswer(prompt, options));
};

describe('GET /health (FR-006)', () => {
  it('returns 200 with the circuit breaker state', async () => {
    const { app } = buildTestApp();

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', circuitBreaker: 'CLOSED' });
    expect(response.headers['x-request-id']).toMatch(UUID_PATTERN);
  });

  it('stays 200 (liveness) while the breaker is OPEN and reports it', async () => {
    const { app } = buildTestApp({ aiClient: createSpyAiClient('fail') });
    for (let index = 0; index < 3; index += 1) await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'x' });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', circuitBreaker: 'OPEN' });
  });

  it('does not flood the logs with successful health checks', async () => {
    const { app, logger } = buildTestApp();

    await request(app).get('/health').expect(200);

    expect(logger.entries().filter((entry) => entry['event'] === 'request_completed')).toHaveLength(0);
  });
});

describe('x-simulate-failure header (FR-015)', () => {
  it('is ignored when DEMO_MODE is off', async () => {
    const aiClient = realMockSpy();
    const { app } = buildTestApp({ aiClient, config: { demoMode: false } });

    await request(app).post(ENDPOINT).set('x-simulate-failure', 'true').send({ userId: 'u1', message: 'hi' }).expect(200);

    expect(aiClient.options[0]?.simulateFailure).toBe(false);
  });

  it.each(['true', 'TRUE', ' true '])('forces an AI failure (502) when DEMO_MODE is on and the header is %j', async (value) => {
    const { app } = buildTestApp({ aiClient: realMockSpy(), config: { demoMode: true } });

    await request(app).post(ENDPOINT).set('x-simulate-failure', value).send({ userId: 'u1', message: 'hi' }).expect(502);
  });

  it.each(['false', '1', 'yes', ''])('does nothing in DEMO_MODE when the header is %j', async (value) => {
    const { app } = buildTestApp({ aiClient: realMockSpy(), config: { demoMode: true } });

    await request(app).post(ENDPOINT).set('x-simulate-failure', value).send({ userId: 'u1', message: 'hi' }).expect(200);
  });

  it('opens the breaker after three simulated failures, as a real outage would', async () => {
    const { app } = buildTestApp({ aiClient: realMockSpy(), config: { demoMode: true } });
    const failing = () =>
      request(app).post(ENDPOINT).set('x-simulate-failure', 'true').send({ userId: 'u1', message: 'hi' });

    for (let index = 0; index < 3; index += 1) await failing().expect(502);

    await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' }).expect(503);
  });
});

describe('MOCK_AI_FAILURE_RATE', () => {
  it('fails every AI call with a rate of 1', async () => {
    const { app } = buildTestApp({ aiClient: realMockSpy(1) });

    await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' }).expect(502);
  });
});
