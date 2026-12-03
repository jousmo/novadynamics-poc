import type { KeyObject } from 'node:crypto';
import type { AiClient } from '../ai/mock-ai-client.ts';
import type { AuditLog } from '../audit/audit-log.ts';
import type { Logger } from '../observability/logger.ts';
import { CircuitOpenError, type CircuitBreaker } from '../resilience/circuit-breaker.ts';
import { encrypt } from '../security/encryption.ts';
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
  | (ProcessedInquiry & { readonly outcome: 'ai_failure' })
  | (ProcessedInquiry & { readonly outcome: 'circuit_open'; readonly retryAfterSeconds: number });

export interface InquiryService {
  process(input: InquiryInput): Promise<InquiryResult>;
}

export interface InquiryServiceDependencies {
  readonly aiClient: AiClient;
  readonly aiTimeoutMs: number;
  readonly auditLog: AuditLog;
  readonly breaker: CircuitBreaker;
  readonly encryptionKey: KeyObject;
  readonly logger: Logger;
  readonly now?: () => Date;
}

const errorDetails = (error: unknown): { errorName: string; errorCode: string | undefined } => {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return { errorName: error instanceof Error ? error.name : 'unknown', errorCode: typeof code === 'string' ? code : undefined };
};

/**
 * The processing pipeline (spec.md › User Stories 1–3):
 * 1. sanitize the message (emails → cards → SSNs);
 * 2. call the AI with the redacted text only, through the circuit breaker and bounded by
 *    AI_TIMEOUT_MS; while the breaker is OPEN the AI is not called at all;
 * 3. append the audit entry (redacted plaintext + AES-256-GCM original, AAD = request id) and
 *    only then return. If the audit write fails the error propagates → HTTP 500 (fail closed).
 */
export function createInquiryService({
  aiClient,
  aiTimeoutMs,
  auditLog,
  breaker,
  encryptionKey,
  logger,
  now = () => new Date(),
}: InquiryServiceDependencies): InquiryService {
  return {
    async process(input) {
      const started = performance.now();
      const receivedAt = now();
      const { redacted, counts } = sanitize(input.message);
      const encryptedOriginal = encrypt(input.message, encryptionKey, input.requestId);

      let result: InquiryResult;
      try {
        const answer = await breaker.execute(() =>
          aiClient.generateAnswer(redacted, {
            signal: AbortSignal.timeout(aiTimeoutMs),
            simulateFailure: input.simulateFailure,
          }),
        );
        result = { outcome: 'success', answer, redactedMessage: redacted, redactions: counts };
      } catch (error) {
        if (error instanceof CircuitOpenError) {
          const retryAfterSeconds = Math.max(1, Math.ceil(error.retryAfterMs / 1000));
          result = { outcome: 'circuit_open', retryAfterSeconds, redactedMessage: redacted, redactions: counts };
        } else {
          logger.warn('ai_call_failed', { requestId: input.requestId, errorName: errorDetails(error).errorName });
          result = { outcome: 'ai_failure', redactedMessage: redacted, redactions: counts };
        }
      }

      try {
        await auditLog.append({
          id: input.requestId,
          userId: input.userId,
          timestamp: receivedAt.toISOString(),
          outcome: result.outcome,
          redactedMessage: redacted,
          encryptedOriginal,
        });
      } catch (error) {
        logger.error('audit_write_failed', { requestId: input.requestId, ...errorDetails(error) });
        throw error;
      }

      logger.info('inquiry_processed', {
        requestId: input.requestId,
        outcome: result.outcome,
        durationMs: Math.round(performance.now() - started),
        redactions: counts,
        simulatedFailure: input.simulateFailure,
      });
      return result;
    },
  };
}
