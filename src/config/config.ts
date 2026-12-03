import type { KeyObject } from 'node:crypto';
import { z } from 'zod';
import { EncryptionKeyError, parseEncryptionKey } from '../security/encryption.ts';

/** Validated runtime configuration (research.md R16). */
export interface AppConfig {
  readonly port: number;
  readonly auditLogPath: string;
  readonly encryptionKey: KeyObject;
  readonly mockAi: {
    readonly delayMs: number;
    readonly failureRate: number;
  };
  readonly aiTimeoutMs: number;
  readonly circuitResetTimeoutMs: number;
  readonly demoMode: boolean;
}

/** Lists every invalid variable with the rule it broke, never the value (Constitution IV). */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid configuration: ${issues.join('; ')}`);
    this.issues = issues;
  }
}

const integerBetween = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const EnvironmentSchema = z.object({
  PORT: integerBetween(1, 65_535, 3000),
  AUDIT_LOG_PATH: z.string().default('data/audit-log.json'),
  MOCK_AI_DELAY_MS: integerBetween(0, 60_000, 2000),
  MOCK_AI_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  AI_TIMEOUT_MS: integerBetween(1, 120_000, 5000),
  CIRCUIT_RESET_TIMEOUT_MS: integerBetween(1, 3_600_000, 30_000),
  DEMO_MODE: z.enum(['true', 'false']).default('false'),
});

type Environment = Readonly<Record<string, string | undefined>>;

/** Empty or blank variables count as unset, so defaults apply. */
function withoutBlankValues(env: Environment): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.trim() !== '') cleaned[name] = value.trim();
  }
  return cleaned;
}

export function loadConfig(env: Environment): AppConfig {
  const cleaned = withoutBlankValues(env);
  const issues: string[] = [];

  const parsed = EnvironmentSchema.safeParse(cleaned);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) issues.push(`${issue.path.join('.')}: ${issue.message}`);
  }

  let encryptionKey: KeyObject | undefined;
  try {
    encryptionKey = parseEncryptionKey(cleaned['AUDIT_ENCRYPTION_KEY']);
  } catch (error) {
    if (!(error instanceof EncryptionKeyError)) throw error;
    issues.push(error.message);
  }

  if (!parsed.success || encryptionKey === undefined) throw new ConfigError(issues);

  const values = parsed.data;
  return {
    port: values.PORT,
    auditLogPath: values.AUDIT_LOG_PATH,
    encryptionKey,
    mockAi: {
      delayMs: values.MOCK_AI_DELAY_MS,
      failureRate: values.MOCK_AI_FAILURE_RATE,
    },
    aiTimeoutMs: values.AI_TIMEOUT_MS,
    circuitResetTimeoutMs: values.CIRCUIT_RESET_TIMEOUT_MS,
    demoMode: values.DEMO_MODE === 'true',
  };
}
