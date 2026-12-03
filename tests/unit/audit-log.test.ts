import { randomUUID } from 'node:crypto';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogCorruptedError, FileAuditLog, type AuditEntry } from '../../src/audit/audit-log.ts';
import { createTempDir } from '../helpers/test-app.ts';

const makeEntry = (overrides: Partial<AuditEntry> = {}): AuditEntry => ({
  id: randomUUID(),
  userId: 'user-1',
  timestamp: new Date().toISOString(),
  outcome: 'success',
  redactedMessage: 'hello <REDACTED: EMAIL>',
  encryptedOriginal: { iv: 'aXY=', authTag: 'dGFn', ciphertext: 'Y3Q=' },
  ...overrides,
});

describe('FileAuditLog', () => {
  let dir: Awaited<ReturnType<typeof createTempDir>>;
  let filePath: string;

  beforeEach(async () => {
    dir = await createTempDir();
    filePath = join(dir.path, 'nested', 'audit-log.json');
  });

  afterEach(async () => {
    await dir.cleanup();
  });

  it('init creates the directory and an empty JSON array with owner-only permissions', async () => {
    await new FileAuditLog(filePath).init();

    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual([]);
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it('init keeps an existing valid log', async () => {
    const log = new FileAuditLog(filePath);
    await log.init();
    await log.append(makeEntry({ id: 'kept' }));

    await new FileAuditLog(filePath).init();

    expect((await log.readAll()).map((entry) => entry.id)).toEqual(['kept']);
  });

  it('appends entries in order and persists them as pretty JSON', async () => {
    const log = new FileAuditLog(filePath);
    await log.init();

    await log.append(makeEntry({ id: 'first' }));
    await log.append(makeEntry({ id: 'second', outcome: 'ai_failure' }));

    const onDisk = JSON.parse(await readFile(filePath, 'utf8')) as AuditEntry[];
    expect(onDisk.map((entry) => [entry.id, entry.outcome])).toEqual([
      ['first', 'success'],
      ['second', 'ai_failure'],
    ]);
    expect(await readFile(filePath, 'utf8')).toContain('\n  {');
  });

  it('serializes 50 concurrent appends without losing or corrupting entries (SC-004)', async () => {
    const log = new FileAuditLog(filePath);
    await log.init();
    const entries = Array.from({ length: 50 }, (_, index) => makeEntry({ id: `entry-${index}` }));

    await Promise.all(entries.map((entry) => log.append(entry)));

    const onDisk = JSON.parse(await readFile(filePath, 'utf8')) as AuditEntry[];
    expect(onDisk).toHaveLength(50);
    expect(new Set(onDisk.map((entry) => entry.id)).size).toBe(50);
  });

  it('leaves no temporary files behind', async () => {
    const log = new FileAuditLog(filePath);
    await log.init();
    await Promise.all([log.append(makeEntry()), log.append(makeEntry()), log.append(makeEntry())]);

    expect(await readdir(join(dir.path, 'nested'))).toEqual(['audit-log.json']);
  });

  it.each([
    ['not JSON', 'definitely not json'],
    ['a JSON object instead of an array', '{"entries": []}'],
  ])('rejects a corrupted file (%s) on init and on append', async (_label, content) => {
    const log = new FileAuditLog(filePath);
    await log.init();
    await writeFile(filePath, content);

    await expect(new FileAuditLog(filePath).init()).rejects.toBeInstanceOf(AuditLogCorruptedError);
    await expect(log.append(makeEntry())).rejects.toBeInstanceOf(AuditLogCorruptedError);
    expect(await readFile(filePath, 'utf8')).toBe(content);
  });

  it('rejects append when the file cannot be written (fail closed)', async () => {
    const blocker = join(dir.path, 'not-a-directory');
    await writeFile(blocker, 'plain file');
    const log = new FileAuditLog(join(blocker, 'audit-log.json'));

    await expect(log.append(makeEntry())).rejects.toThrow();
  });
});
