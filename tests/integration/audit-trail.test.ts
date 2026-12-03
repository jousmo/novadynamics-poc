import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileAuditLog, type AuditEntry, type AuditLog } from '../../src/audit/audit-log.ts';
import { decrypt } from '../../src/security/encryption.ts';
import {
  PII,
  PII_MESSAGE,
  TEST_KEY,
  buildTestApp,
  createSpyAiClient,
  createTempDir,
} from '../helpers/test-app.ts';

const ENDPOINT = '/secure-inquiry';
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('audit trail (US2)', () => {
  let dir: Awaited<ReturnType<typeof createTempDir>>;
  let auditLog: FileAuditLog;

  beforeEach(async () => {
    dir = await createTempDir();
    auditLog = new FileAuditLog(join(dir.path, 'audit-log.json'));
    await auditLog.init();
  });

  afterEach(async () => {
    await dir.cleanup();
  });

  it('writes one complete entry per inquiry, keyed by X-Request-Id (FR-005, FR-024)', async () => {
    const { app } = buildTestApp({ auditLog });

    const response = await request(app).post(ENDPOINT).send({ userId: 'user-42', message: PII_MESSAGE }).expect(200);

    const entries = await auditLog.readAll();
    expect(entries).toHaveLength(1);
    const [entry] = entries as [AuditEntry];
    expect(entry).toMatchObject({
      id: response.headers['x-request-id'],
      userId: 'user-42',
      outcome: 'success',
      redactedMessage: 'Email <REDACTED: EMAIL>, card <REDACTED: CREDIT_CARD>, SSN <REDACTED: SSN>',
    });
    expect(new Date(entry.timestamp).toISOString()).toBe(entry.timestamp);
    expect(Object.keys(entry.encryptedOriginal).sort()).toEqual(['authTag', 'ciphertext', 'iv']);
  });

  it('stores the original only encrypted, recoverable exactly with the key (FR-025, SC-005)', async () => {
    const { app } = buildTestApp({ auditLog });

    await request(app).post(ENDPOINT).send({ userId: 'user-42', message: PII_MESSAGE }).expect(200);

    const [entry] = (await auditLog.readAll()) as [AuditEntry];
    expect(decrypt(entry.encryptedOriginal, TEST_KEY, entry.id)).toBe(PII_MESSAGE);
    const plaintextOnDisk = JSON.stringify(await auditLog.readAll());
    for (const value of Object.values(PII)) expect(plaintextOnDisk).not.toContain(value);
  });

  it('audits AI failures with outcome ai_failure', async () => {
    const { app } = buildTestApp({ auditLog, aiClient: createSpyAiClient('fail') });

    const response = await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' }).expect(502);

    const [entry] = (await auditLog.readAll()) as [AuditEntry];
    expect(entry).toMatchObject({ id: response.headers['x-request-id'], outcome: 'ai_failure' });
  });

  it('does not audit requests rejected by validation or size (FR-029)', async () => {
    const { app } = buildTestApp({ auditLog });

    await request(app).post(ENDPOINT).send({ userId: '123456789', message: 'hi' }).expect(400);
    await request(app).post(ENDPOINT).set('content-type', 'application/json').send('{"broken"').expect(400);
    await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'x'.repeat(11 * 1024) }).expect(413);

    expect(await auditLog.readAll()).toEqual([]);
  });

  it('keeps 50 simultaneous inquiries intact (SC-004)', async () => {
    const aiClient = createSpyAiClient(async () => {
      await delay(10);
      return 'Generated Answer.';
    });
    const { app } = buildTestApp({ auditLog, aiClient });

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        request(app).post(ENDPOINT).send({ userId: `user-${index}`, message: `hello ${index}` }),
      ),
    );

    expect(responses.every((response) => response.status === 200)).toBe(true);
    const entries = await auditLog.readAll();
    expect(entries).toHaveLength(50);
    expect(new Set(entries.map((entry) => entry.id))).toEqual(
      new Set(responses.map((response) => response.headers['x-request-id'])),
    );
  });

  it('fails closed with 500 and no AI answer when the audit write fails (FR-028)', async () => {
    const brokenLog: AuditLog = {
      append: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    };
    const { app, logger, aiClient } = buildTestApp({ auditLog: brokenLog });

    const response = await request(app).post(ENDPOINT).send({ userId: 'u1', message: PII_MESSAGE });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: 'Internal Server Error' });
    expect(JSON.stringify(response.body)).not.toContain('Generated Answer.');
    expect(aiClient.prompts).toHaveLength(1);
    expect(logger.entries()).toContainEqual(
      expect.objectContaining({ event: 'audit_write_failed', errorCode: 'ENOSPC' }),
    );
  });

  it('fails closed with 500 when the real audit file is unwritable', async () => {
    const blocker = join(dir.path, 'plain-file');
    await writeFile(blocker, 'not a directory');
    const { app } = buildTestApp({ auditLog: new FileAuditLog(join(blocker, 'audit-log.json')) });

    await request(app).post(ENDPOINT).send({ userId: 'u1', message: 'hi' }).expect(500);
  });
});
