import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockAiClient } from '../../src/ai/mock-ai-client.ts';
import { PII, PII_MESSAGE, UUID_PATTERN, buildTestApp, createSpyAiClient } from '../helpers/test-app.ts';

const ENDPOINT = '/secure-inquiry';

describe('POST /secure-inquiry: happy path (US1)', () => {
  it('returns 200 with the answer and the redacted message', async () => {
    const { app } = buildTestApp();

    const response = await request(app).post(ENDPOINT).send({ userId: 'user-42', message: PII_MESSAGE });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      answer: 'Generated Answer.',
      redactedMessage:
        'Email <REDACTED: EMAIL>, card <REDACTED: CREDIT_CARD>, SSN <REDACTED: SSN>',
    });
  });

  it('sends ONLY the redacted message to the AI provider (FR-013)', async () => {
    const { app, aiClient } = buildTestApp();

    await request(app).post(ENDPOINT).send({ userId: 'user-42', message: PII_MESSAGE }).expect(200);

    expect(aiClient.prompts).toEqual([
      'Email <REDACTED: EMAIL>, card <REDACTED: CREDIT_CARD>, SSN <REDACTED: SSN>',
    ]);
    for (const value of Object.values(PII)) expect(aiClient.prompts.join(' ')).not.toContain(value);
  });

  it('passes a message without PII through unchanged', async () => {
    const { app, aiClient } = buildTestApp();
    const message = 'What is the status of order 12345?';

    const response = await request(app).post(ENDPOINT).send({ userId: 'u1', message }).expect(200);

    expect(response.body.redactedMessage).toBe(message);
    expect(aiClient.prompts).toEqual([message]);
  });

  it('does not label an invalid-checksum number as a credit card', async () => {
    const { app } = buildTestApp();

    const response = await request(app)
      .post(ENDPOINT)
      .send({ userId: 'u1', message: 'try 4111 1111 1111 1112' })
      .expect(200);

    expect(response.body.redactedMessage).toBe('try 4111 1111 1111 1112');
  });

  it('sets X-Request-Id and secure headers', async () => {
    const { app } = buildTestApp();

    const response = await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' }).expect(200);

    expect(response.headers['x-request-id']).toMatch(UUID_PATTERN);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });
});

describe('POST /secure-inquiry: validation (FR-002, FR-003, FR-004)', () => {
  it.each([
    ['missing userId', { message: 'hi' }, 'userId'],
    ['missing message', { userId: 'u1' }, 'message'],
    ['numeric userId', { userId: 42, message: 'hi' }, 'userId'],
    ['array message', { userId: 'u1', message: ['hi'] }, 'message'],
    ['blank message', { userId: 'u1', message: '   ' }, 'message'],
    ['empty userId', { userId: '', message: 'hi' }, 'userId'],
    ['userId with spaces', { userId: 'john doe', message: 'hi' }, 'userId'],
    ['userId longer than 64', { userId: 'a'.repeat(65), message: 'hi' }, 'userId'],
    ['userId that is an SSN', { userId: '123456789', message: 'hi' }, 'userId'],
    ['userId that is a card number', { userId: '4111-1111-1111-1111', message: 'hi' }, 'userId'],
  ])('rejects %s with 400 and names the field', async (_label, body, field) => {
    const { app, aiClient } = buildTestApp();

    const response = await request(app).post(ENDPOINT).send(body);

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid request body');
    expect(response.body.errors.map((error: { field: string }) => error.field)).toContain(field);
    expect(aiClient.prompts).toHaveLength(0);
  });

  it('explains that a userId must not contain personal data', async () => {
    const { app } = buildTestApp();

    const response = await request(app).post(ENDPOINT).send({ userId: '123456789', message: 'hi' }).expect(400);

    expect(response.body.errors).toContainEqual({
      field: 'userId',
      message: 'userId must not contain personal data',
    });
    expect(JSON.stringify(response.body)).not.toContain('123456789');
  });

  it('rejects unknown fields without echoing their names', async () => {
    const { app } = buildTestApp();

    const response = await request(app)
      .post(ENDPOINT)
      .send({ userId: 'u1', message: 'hi', [PII.email]: 'x' })
      .expect(400);

    expect(response.body.errors).toContainEqual({ field: '(body)', message: 'Unknown fields are not allowed' });
    expect(JSON.stringify(response.body)).not.toContain(PII.email);
  });

  it('rejects malformed JSON with 400 without echoing the body', async () => {
    const { app, aiClient } = buildTestApp();

    const response = await request(app)
      .post(ENDPOINT)
      .set('content-type', 'application/json')
      .send(`{"userId":"u1","message":"${PII.email} ${PII.card}`);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: 'Invalid JSON body' });
    expect(aiClient.prompts).toHaveLength(0);
  });

  it.each([
    ['text/plain', 'userId=u1&message=hi'],
    ['application/x-www-form-urlencoded', 'userId=u1&message=hi'],
  ])('rejects %s bodies with 400', async (contentType, body) => {
    const { app } = buildTestApp();

    const response = await request(app).post(ENDPOINT).set('content-type', contentType).send(body);

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid request body');
  });

  it('rejects a JSON array body with 400', async () => {
    const { app } = buildTestApp();

    const response = await request(app).post(ENDPOINT).send([{ userId: 'u1', message: 'hi' }]);

    expect(response.status).toBe(400);
    expect(response.body.errors).toContainEqual({ field: '(body)', message: 'Request body must be a JSON object' });
  });

  it('rejects bodies larger than 10 kb with 413', async () => {
    const { app, aiClient } = buildTestApp();

    const response = await request(app)
      .post(ENDPOINT)
      .send({ userId: 'u1', message: `${PII.ssn} ${'a'.repeat(11 * 1024)}` });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ message: 'Payload Too Large' });
    expect(response.headers['x-request-id']).toMatch(UUID_PATTERN);
    expect(aiClient.prompts).toHaveLength(0);
  });

  it('accepts a body just under the limit', async () => {
    const { app } = buildTestApp();

    await request(app)
      .post(ENDPOINT)
      .send({ userId: 'u1', message: 'a'.repeat(9 * 1024) })
      .expect(200);
  });
});

describe('POST /secure-inquiry: AI failures (FR-016, FR-017)', () => {
  it('returns 502 when the AI provider fails', async () => {
    const { app } = buildTestApp({ aiClient: createSpyAiClient('fail') });

    const response = await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' });

    expect(response.status).toBe(502);
    expect(response.body).toEqual({ message: 'AI service error' });
  });

  it('returns 502 when the AI is slower than AI_TIMEOUT_MS (timeout counts as a failure)', async () => {
    const slowAi = createMockAiClient({ delayMs: 2000, failureRate: 0 });
    const spy = createSpyAiClient((prompt, options) => slowAi.generateAnswer(prompt, options));
    const { app } = buildTestApp({ aiClient: spy, config: { aiTimeoutMs: 50 } });

    const started = performance.now();
    const response = await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' });
    const elapsed = performance.now() - started;

    expect(response.status).toBe(502);
    expect(elapsed).toBeLessThan(1000);
    expect(spy.options[0]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('unknown routes', () => {
  it('returns 404 JSON with a request id', async () => {
    const { app } = buildTestApp();

    const response = await request(app).get('/nope');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ message: 'Not Found' });
    expect(response.headers['x-request-id']).toMatch(UUID_PATTERN);
  });
});
