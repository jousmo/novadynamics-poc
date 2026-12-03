import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/config.ts';

const validKey = randomBytes(32).toString('base64');
const base = { AUDIT_ENCRYPTION_KEY: validKey };

const captureConfigError = (env: Record<string, string | undefined>): ConfigError => {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected loadConfig to throw ConfigError');
};

describe('loadConfig', () => {
  it('applies documented defaults', () => {
    const config = loadConfig(base);
    expect(config).toMatchObject({
      port: 3000,
      auditLogPath: 'data/audit-log.json',
      mockAi: { delayMs: 2000, failureRate: 0 },
      aiTimeoutMs: 5000,
      circuitResetTimeoutMs: 30_000,
      demoMode: false,
    });
    expect(config.encryptionKey.symmetricKeySize).toBe(32);
  });

  it('reads overrides from the environment', () => {
    const config = loadConfig({
      ...base,
      PORT: '8080',
      AUDIT_LOG_PATH: '/tmp/audit.json',
      MOCK_AI_DELAY_MS: '10',
      MOCK_AI_FAILURE_RATE: '0.25',
      AI_TIMEOUT_MS: '1500',
      CIRCUIT_RESET_TIMEOUT_MS: '10000',
      DEMO_MODE: 'true',
    });
    expect(config).toMatchObject({
      port: 8080,
      auditLogPath: '/tmp/audit.json',
      mockAi: { delayMs: 10, failureRate: 0.25 },
      aiTimeoutMs: 1500,
      circuitResetTimeoutMs: 10_000,
      demoMode: true,
    });
  });

  it('treats empty or blank values as unset', () => {
    const config = loadConfig({ ...base, PORT: '', MOCK_AI_DELAY_MS: '  ', DEMO_MODE: '' });
    expect(config.port).toBe(3000);
    expect(config.mockAi.delayMs).toBe(2000);
    expect(config.demoMode).toBe(false);
  });

  it.each([
    ['MOCK_AI_FAILURE_RATE', '1.5'],
    ['MOCK_AI_FAILURE_RATE', '-0.1'],
    ['MOCK_AI_FAILURE_RATE', 'abc'],
    ['PORT', '0'],
    ['PORT', '70000'],
    ['MOCK_AI_DELAY_MS', '-1'],
    ['MOCK_AI_DELAY_MS', '2.5'],
    ['AI_TIMEOUT_MS', '0'],
    ['CIRCUIT_RESET_TIMEOUT_MS', 'soon'],
    ['DEMO_MODE', 'yes'],
  ])('rejects %s=%j and names the variable', (name, value) => {
    const error = captureConfigError({ ...base, [name]: value });
    expect(error.issues.some((issue) => issue.startsWith(name))).toBe(true);
  });

  it('requires AUDIT_ENCRYPTION_KEY', () => {
    const error = captureConfigError({});
    expect(error.issues.join(' ')).toContain('AUDIT_ENCRYPTION_KEY is required');
  });

  it('rejects an invalid key without leaking its value', () => {
    const shortKey = randomBytes(16).toString('base64');
    const error = captureConfigError({ AUDIT_ENCRYPTION_KEY: shortKey });
    expect(error.issues.join(' ')).toContain('AUDIT_ENCRYPTION_KEY');
    expect(`${error.message} ${error.issues.join(' ')}`).not.toContain(shortKey);
  });

  it('reports every problem at once', () => {
    const error = captureConfigError({ MOCK_AI_FAILURE_RATE: '7', DEMO_MODE: 'maybe' });
    expect(error.issues.length).toBeGreaterThanOrEqual(3);
  });
});
