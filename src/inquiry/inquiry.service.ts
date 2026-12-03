import type { AiClient } from '../ai/mock-ai-client.ts';
import type { Logger } from '../observability/logger.ts';
import { sanitize, type RedactionCounts } from '../security/sanitizer.ts';

export interface InquiryInput {
  readonly requestId: string;
  readonly userId: string;
  readonly message: string;
  readonly simulateFailure: boolean;
}

interface ProcessedInquiry {
  readonly redactedMessage: string;
  readonly redactions: RedactionCounts;
}

export type InquiryResult =
  | (ProcessedInquiry & { readonly outcome: 'success'; readonly answer: string })
  | (ProcessedInquiry & { readonly outcome: 'ai_failure' });

export interface InquiryService {
  process(input: InquiryInput): Promise<InquiryResult>;
}

export interface InquiryServiceDependencies {
  readonly aiClient: AiClient;
  readonly aiTimeoutMs: number;
  readonly logger: Logger;
}

/**
 * The processing pipeline (spec.md › User Story 1):
 * 1. sanitize the message (emails → cards → SSNs);
 * 2. call the AI with the redacted text only, bounded by AI_TIMEOUT_MS.
 */
export function createInquiryService({ aiClient, aiTimeoutMs, logger }: InquiryServiceDependencies): InquiryService {
  return {
    async process(input) {
      const started = performance.now();
      const { redacted, counts } = sanitize(input.message);

      let result: InquiryResult;
      try {
        const answer = await aiClient.generateAnswer(redacted, {
          signal: AbortSignal.timeout(aiTimeoutMs),
          simulateFailure: input.simulateFailure,
        });
        result = { outcome: 'success', answer, redactedMessage: redacted, redactions: counts };
      } catch (error) {
        logger.warn('ai_call_failed', {
          requestId: input.requestId,
          errorName: error instanceof Error ? error.name : 'unknown',
        });
        result = { outcome: 'ai_failure', redactedMessage: redacted, redactions: counts };
      }

      logger.info('inquiry_processed', {
        requestId: input.requestId,
        outcome: result.outcome,
        durationMs: Math.round(performance.now() - started),
        redactions: counts,
      });
      return result;
    },
  };
}
