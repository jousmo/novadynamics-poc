import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { PII, PII_MESSAGE, buildTestApp, createSpyAiClient } from '../helpers/test-app.ts';

/**
 * Constitution I / FR-031: the original message (or any PII inside it) must never reach the logs
 * or error responses, whatever path the request takes.
 */
const RAW_PII = [PII.email, PII.card, PII.cardDigits, PII.ssn];

const expectNoPii = (text: string): void => {
  for (const value of RAW_PII) expect(text).not.toContain(value);
};

describe('privacy of logs and error responses', () => {
  it('keeps PII out of logs and responses on every request path', async () => {
    const { app, logger, aiClient } = buildTestApp();
    const responses: string[] = [];
    const capture = (response: request.Response): void => {
      responses.push(JSON.stringify(response.body));
    };

    // success
    capture(await request(app).post('/secure-inquiry').send({ userId: 'u1', message: PII_MESSAGE }));
    // malformed JSON (V8 parse errors quote the raw input)
    capture(
      await request(app)
        .post('/secure-inquiry')
        .set('content-type', 'application/json')
        .send(`{"userId":"u1","message":"${PII_MESSAGE}`),
    );
    // payload too large
    capture(
      await request(app)
        .post('/secure-inquiry')
        .send({ userId: 'u1', message: `${PII_MESSAGE} ${'x'.repeat(11 * 1024)}` }),
    );
    // unknown field whose name is PII
    capture(await request(app).post('/secure-inquiry').send({ userId: 'u1', message: 'hi', [PII.email]: 1 }));
    // userId containing PII
    capture(await request(app).post('/secure-inquiry').send({ userId: PII.ssn, message: PII_MESSAGE }));
    // PII in the URL path of an unknown route
    capture(await request(app).get(`/users/${PII.email}`));
    // AI failure
    aiClient.behaviour = 'fail';
    capture(await request(app).post('/secure-inquiry').send({ userId: 'u1', message: PII_MESSAGE }));

    expect(logger.lines.length).toBeGreaterThan(0);
    expectNoPii(logger.lines.join('\n'));
    expectNoPii(responses.join('\n'));
  });

  it('logs ids, outcomes and redaction counts instead of content', async () => {
    const { app, logger } = buildTestApp({ aiClient: createSpyAiClient('succeed') });

    const response = await request(app).post('/secure-inquiry').send({ userId: 'u1', message: PII_MESSAGE });

    const processed = logger.entries().find((entry) => entry['event'] === 'inquiry_processed');
    expect(processed).toMatchObject({
      requestId: response.headers['x-request-id'],
      outcome: 'success',
      redactions: { EMAIL: 1, CREDIT_CARD: 1, SSN: 1 },
    });
    const completed = logger.entries().find((entry) => entry['event'] === 'request_completed');
    expect(completed).toMatchObject({ method: 'POST', path: '/secure-inquiry', status: 200 });
  });
});
