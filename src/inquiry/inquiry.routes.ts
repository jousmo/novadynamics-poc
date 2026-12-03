import { Router } from 'express';
import { getRequestId } from '../http/request-id.ts';
import type { Logger } from '../observability/logger.ts';
import { InquiryRequestSchema, formatValidationIssues } from './inquiry.schema.ts';
import type { InquiryService } from './inquiry.service.ts';

export interface InquiryRouterDependencies {
  readonly inquiryService: InquiryService;
  readonly logger: Logger;
  /** DEMO_MODE: only then is the x-simulate-failure header honored (Constitution, FR-015). */
  readonly demoMode: boolean;
}

const SIMULATE_FAILURE_HEADER = 'x-simulate-failure';

export function createInquiryRouter({ inquiryService, logger, demoMode }: InquiryRouterDependencies): Router {
  const router = Router();

  router.post('/secure-inquiry', async (req, res) => {
    const requestId = getRequestId(res);
    const parsed = InquiryRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      logger.warn('request_rejected', { requestId, status: 400, reason: 'validation_failed' });
      res.status(400).json({ message: 'Invalid request body', errors: formatValidationIssues(parsed.error) });
      return;
    }

    const simulateFailure = demoMode && req.get(SIMULATE_FAILURE_HEADER)?.trim().toLowerCase() === 'true';
    const result = await inquiryService.process({
      requestId,
      userId: parsed.data.userId,
      message: parsed.data.message,
      simulateFailure,
    });

    switch (result.outcome) {
      case 'success':
        res.status(200).json({ answer: result.answer, redactedMessage: result.redactedMessage });
        return;
      case 'ai_failure':
        res.status(502).json({ message: 'AI service error' });
        return;
      case 'circuit_open':
        res.status(503).set('Retry-After', String(result.retryAfterSeconds)).json({ message: 'Service Busy' });
        return;
    }
  });

  return router;
}
