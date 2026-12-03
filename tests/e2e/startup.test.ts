import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../helpers/test-app.ts';

/**
 * Starts the real entrypoint (Node 24 runs src/server.ts natively) with a clean environment.
 * FR-026 / FR-033 / SC-008: invalid configuration must stop the process, without printing secrets.
 */
interface RunResult {
  readonly code: number | null;
  readonly output: string;
}

const SERVER_ENTRY = fileURLToPath(new URL('../../src/server.ts', import.meta.url));

function runServer(env: Record<string, string>, onOutput?: (output: string, kill: () => void) => void): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: { PATH: process.env['PATH'] ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let killed = false;
    const kill = (): void => {
      if (killed) return;
      killed = true;
      child.kill('SIGTERM');
    };
    const collect = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      onOutput?.(output, kill);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe('process startup', () => {
  let dir: Awaited<ReturnType<typeof createTempDir>>;

  beforeEach(async () => {
    dir = await createTempDir();
  });

  afterEach(async () => {
    await dir.cleanup();
  });

  const validKey = randomBytes(32).toString('base64');

  it.each([
    ['missing key', {}, 'AUDIT_ENCRYPTION_KEY is required'],
    ['16-byte key', { AUDIT_ENCRYPTION_KEY: randomBytes(16).toString('base64') }, 'exactly 32 bytes'],
    ['non-base64 key', { AUDIT_ENCRYPTION_KEY: 'not-a-valid-key!' }, 'valid base64'],
    ['failure rate out of range', { AUDIT_ENCRYPTION_KEY: validKey, MOCK_AI_FAILURE_RATE: '2' }, 'MOCK_AI_FAILURE_RATE'],
  ])('refuses to start with a %s, without printing the key', async (_label, env, expected) => {
    const result = await runServer({ ...env, AUDIT_LOG_PATH: join(dir.path, 'audit.json') });

    expect(result.code).toBe(1);
    expect(result.output).toContain('invalid_configuration');
    expect(result.output).toContain(expected);
    const key = (env as Record<string, string>)['AUDIT_ENCRYPTION_KEY'];
    if (key) expect(result.output).not.toContain(key);
  }, 15_000);

  it('refuses to start when the audit log cannot be created', async () => {
    const blocker = join(dir.path, 'plain-file');
    await writeFile(blocker, 'not a directory');

    const result = await runServer({
      AUDIT_ENCRYPTION_KEY: validKey,
      AUDIT_LOG_PATH: join(blocker, 'audit-log.json'),
    });

    expect(result.code).toBe(1);
    expect(result.output).toContain('audit_log_unavailable');
  }, 15_000);

  it('starts with valid configuration and shuts down gracefully on SIGTERM', async () => {
    const port = await freePort();

    const result = await runServer(
      { AUDIT_ENCRYPTION_KEY: validKey, PORT: String(port), AUDIT_LOG_PATH: join(dir.path, 'audit.json') },
      (output, kill) => {
        if (output.includes('server_started')) kill();
      },
    );

    expect(result.output).toContain('"event":"server_started"');
    expect(result.output).toContain('"event":"shutdown_complete"');
    expect(result.output).not.toContain(validKey);
    expect(result.code).toBe(0);
  }, 15_000);
});
