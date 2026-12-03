import { createMockAiClient } from './ai/mock-ai-client.ts';
import { createApp } from './app.ts';
import { ConfigError, loadConfig, type AppConfig } from './config/config.ts';
import { createLogger } from './observability/logger.ts';

const SHUTDOWN_GRACE_MS = 10_000;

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

  const aiClient = createMockAiClient(config.mockAi);
  const app = createApp({ config, aiClient, logger });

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
