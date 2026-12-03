import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AiClient } from './ai/mock-ai-client.ts';
import type { AuditLog } from './audit/audit-log.ts';
import type { AppConfig } from './config/config.ts';
import { accessLog } from './http/access-log.ts';
import { errorHandler, notFoundHandler } from './http/error-handler.ts';
import { createHealthRouter } from './http/health.routes.ts';
import { requestId } from './http/request-id.ts';
import { createInquiryRouter } from './inquiry/inquiry.routes.ts';
import { createInquiryService } from './inquiry/inquiry.service.ts';
import type { Logger } from './observability/logger.ts';
import type { CircuitBreaker } from './resilience/circuit-breaker.ts';

export interface AppDependencies {
  readonly config: AppConfig;
  readonly aiClient: AiClient;
  readonly auditLog: AuditLog;
  readonly breaker: CircuitBreaker;
  readonly logger: Logger;
}

/** Composition root: middleware order matters (request id first, error handler last). */
export function createApp(deps: AppDependencies): Express {
  const { config, aiClient, auditLog, breaker, logger } = deps;
  const app = express();

  app.disable('x-powered-by');
  app.use(requestId());
  app.use(accessLog(logger));
  app.use(helmet());
  app.use(express.json({ limit: '10kb', type: 'application/json' }));

  const inquiryService = createInquiryService({
    aiClient,
    aiTimeoutMs: config.aiTimeoutMs,
    auditLog,
    breaker,
    encryptionKey: config.encryptionKey,
    logger,
  });
  app.use(createHealthRouter({ breaker }));
  app.use(createInquiryRouter({ inquiryService, logger, demoMode: config.demoMode }));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
