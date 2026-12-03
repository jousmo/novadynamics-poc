import { createMockAiClient } from './ai/mock-ai-client.ts';
import { createApp } from './app.ts';
import { FileAuditLog } from './audit/audit-log.ts';
import { ConfigError, loadConfig, type AppConfig } from './config/config.ts';
import { createLogger } from './observability/logger.ts';
import { CircuitBreaker } from './resilience/circuit-breaker.ts';

const SHUTDOWN_GRACE_MS = 10_000;
/** FR-019: the breaker opens after 3 consecutive AI failures. */
const CIRCUIT_FAILURE_THRESHOLD = 3;

async function main(): Promise<void> {
  const logger = createLogger();

  let config: AppConfig;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // Refuse to start (FR-026, FR-033). Issues name the variable, never its value.
    logger.error('invalid_configuration', { issues: error.issues.join('; ') });
    process.exitCode = 1;
    return;
  }

  // Fail fast: an unusable audit store means every request would fail closed anyway.
  const auditLog = new FileAuditLog(config.auditLogPath);
  try {
    await auditLog.init();
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    logger.error('audit_log_unavailable', {
      path: config.auditLogPath,
      errorName: error instanceof Error ? error.name : 'unknown',
      errorCode: typeof code === 'string' ? code : undefined,
    });
    process.exitCode = 1;
    return;
  }

  const breaker = new CircuitBreaker({
    failureThreshold: CIRCUIT_FAILURE_THRESHOLD,
    resetTimeoutMs: config.circuitResetTimeoutMs,
    onStateChange: ({ from, to }) => logger.warn('circuit_state_change', { from, to }),
  });
  const aiClient = createMockAiClient(config.mockAi);
  const app = createApp({ config, aiClient, auditLog, breaker, logger });

  const server = app.listen(config.port, (error?: Error) => {
    if (error) {
      logger.error('listen_failed', { errorName: error.name });
      process.exit(1);
    }
    logger.info('server_started', {
      port: config.port,
      demoMode: config.demoMode,
      mockAiDelayMs: config.mockAi.delayMs,
      mockAiFailureRate: config.mockAi.failureRate,
      aiTimeoutMs: config.aiTimeoutMs,
      circuitResetTimeoutMs: config.circuitResetTimeoutMs,
      auditLogPath: config.auditLogPath,
    });
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info('shutdown_started', { signal });
    server.close(() => {
      logger.info('shutdown_complete');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch((error: unknown) => {
  const errorName = error instanceof Error ? error.name : typeof error;
  process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), level: 'error', event: 'startup_failed', errorName })}\n`);
  process.exit(1);
});
