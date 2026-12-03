/**
 * Mock of the external AI provider (FR-014, FR-015, research.md R13).
 *
 * It waits `delayMs` with setTimeout (default 2 s), then fails if a failure was requested or
 * `random() < failureRate`, otherwise answers "Generated Answer.". Failing after the delay mimics
 * a slow, failing upstream, which is exactly what the circuit breaker protects callers from.
 */

export const GENERATED_ANSWER = 'Generated Answer.';

export interface GenerateOptions {
  /** Aborts the call (used for the AI_TIMEOUT_MS timeout). */
  readonly signal?: AbortSignal;
  /** Forces a failure (demo mode only, decided by the HTTP layer). */
  readonly simulateFailure?: boolean;
}

export interface AiClient {
  /** `prompt` must already be sanitized: raw PII never reaches this boundary. */
  generateAnswer(prompt: string, options?: GenerateOptions): Promise<string>;
}

export class AiServiceError extends Error {
  override readonly name = 'AiServiceError';
}

export interface MockAiOptions {
  readonly delayMs: number;
  readonly failureRate: number;
  /** Injectable for deterministic tests. */
  readonly random?: () => number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createMockAiClient({ delayMs, failureRate, random = Math.random }: MockAiOptions): AiClient {
  return {
    async generateAnswer(_prompt, options = {}) {
      await sleep(delayMs, options.signal);
      if (options.simulateFailure === true || random() < failureRate) {
        throw new AiServiceError('Mock AI provider failed');
      }
      return GENERATED_ANSWER;
    },
  };
}
