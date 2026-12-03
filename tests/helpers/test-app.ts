import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { AuditEntry, AuditLog } from '../../src/audit/audit-log.ts';
import { AiServiceError, GENERATED_ANSWER, type AiClient, type GenerateOptions } from '../../src/ai/mock-ai-client.ts';
import { createApp, type AppDependencies } from '../../src/app.ts';
import type { AppConfig } from '../../src/config/config.ts';
import { createLogger, type Logger } from '../../src/observability/logger.ts';
import { CircuitBreaker } from '../../src/resilience/circuit-breaker.ts';
import { parseEncryptionKey } from '../../src/security/encryption.ts';

export const TEST_KEY_BASE64 = randomBytes(32).toString('base64');
export const TEST_KEY = parseEncryptionKey(TEST_KEY_BASE64);

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    auditLogPath: join(tmpdir(), 'guardian-unused-audit.json'),
    encryptionKey: TEST_KEY,
    mockAi: { delayMs: 0, failureRate: 0 },
    aiTimeoutMs: 1000,
    circuitResetTimeoutMs: 30_000,
    demoMode: false,
    ...overrides,
  };
}

export interface CapturingLogger extends Logger {
  readonly lines: string[];
  entries(): Array<Record<string, unknown>>;
}

export function createCapturingLogger(): CapturingLogger {
  const lines: string[] = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  return {
    ...logger,
    lines,
    entries: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

export type SpyBehaviour = 'succeed' | 'fail' | ((prompt: string, options: GenerateOptions) => Promise<string>);

export interface SpyAiClient extends AiClient {
  readonly prompts: string[];
  readonly options: GenerateOptions[];
  behaviour: SpyBehaviour;
}

/** Records every prompt the "external AI" receives, so tests can prove it never sees raw PII. */
export function createSpyAiClient(behaviour: SpyBehaviour = 'succeed'): SpyAiClient {
  const spy: SpyAiClient = {
    prompts: [],
    options: [],
    behaviour,
    async generateAnswer(prompt, options = {}) {
      spy.prompts.push(prompt);
      spy.options.push(options);
      if (spy.behaviour === 'succeed') return GENERATED_ANSWER;
      if (spy.behaviour === 'fail') throw new AiServiceError('spy failure');
      return spy.behaviour(prompt, options);
    },
  };
  return spy;
}

export interface MemoryAuditLog extends AuditLog {
  readonly entries: AuditEntry[];
}

export function createMemoryAuditLog(): MemoryAuditLog {
  const entries: AuditEntry[] = [];
  return {
    entries,
    append: async (entry) => {
      entries.push(entry);
    },
  };
}

export interface TestApp {
  readonly app: Express;
  readonly logger: CapturingLogger;
  readonly aiClient: SpyAiClient;
  readonly auditLog: AuditLog;
  readonly breaker: CircuitBreaker;
  readonly config: AppConfig;
}

export interface TestAppOverrides {
  readonly config?: Partial<AppConfig>;
  readonly aiClient?: SpyAiClient;
  readonly auditLog?: AuditLog;
  readonly breaker?: CircuitBreaker;
}

export function buildTestApp(overrides: TestAppOverrides = {}): TestApp {
  const config = testConfig(overrides.config);
  const logger = createCapturingLogger();
  const aiClient = overrides.aiClient ?? createSpyAiClient();
  const auditLog = overrides.auditLog ?? createMemoryAuditLog();
  const breaker =
    overrides.breaker ?? new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: config.circuitResetTimeoutMs });
  const deps: AppDependencies = { config, logger, aiClient, auditLog, breaker };
  return { app: createApp(deps), logger, aiClient, auditLog, breaker, config };
}

export async function createTempDir(): Promise<{ readonly path: string; cleanup(): Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), 'guardian-test-'));
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

export const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

/** Raw PII samples used across integration tests. */
export const PII = {
  email: 'jane.doe@example.com',
  card: '4111 1111 1111 1111',
  cardDigits: '4111111111111111',
  ssn: '123-45-6789',
} as const;

export const PII_MESSAGE = `Email ${PII.email}, card ${PII.card}, SSN ${PII.ssn}`;
