/**
 * In-house circuit breaker (FR-018..FR-023, research.md R12). No third-party library.
 *
 *   CLOSED ──(N consecutive failures)──▶ OPEN ──(resetTimeoutMs elapsed)──▶ HALF_OPEN
 *     ▲                                    ▲                                   │
 *     └──────────(trial succeeds)──────────┼───────────(trial fails)───────────┘
 *
 * - While OPEN every call is rejected immediately with CircuitOpenError (no upstream wait).
 * - OPEN → HALF_OPEN is evaluated lazily on access, so no timers are needed.
 * - HALF_OPEN lets exactly one trial through; concurrent calls are rejected.
 * - Every transition bumps an epoch; results of calls started under an older epoch are ignored,
 *   so a late answer cannot close an OPEN breaker or count against a fresh CLOSED one.
 * - Operations MUST be time-bounded (the gateway uses AbortSignal.timeout), otherwise a hung
 *   trial would keep the breaker HALF_OPEN.
 */

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitStateChange {
  readonly from: CircuitState;
  readonly to: CircuitState;
}

export interface CircuitBreakerOptions {
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
  /** Injectable clock (ms) for deterministic tests. */
  readonly now?: () => number;
  readonly onStateChange?: (change: CircuitStateChange) => void;
}

export class CircuitOpenError extends Error {
  override readonly name = 'CircuitOpenError';
  /** How long the caller should wait before retrying. */
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super('Circuit breaker is open');
    this.retryAfterMs = retryAfterMs;
  }
}

/** Hint returned while the single HALF_OPEN trial is still running. */
const TRIAL_IN_FLIGHT_RETRY_AFTER_MS = 1000;

export class CircuitBreaker {
  readonly #failureThreshold: number;
  readonly #resetTimeoutMs: number;
  readonly #now: () => number;
  readonly #onStateChange: ((change: CircuitStateChange) => void) | undefined;

  #state: CircuitState = 'CLOSED';
  #consecutiveFailures = 0;
  #openedAt = 0;
  #trialInFlight = false;
  #epoch = 0;

  constructor(options: CircuitBreakerOptions) {
    if (!Number.isInteger(options.failureThreshold) || options.failureThreshold < 1) {
      throw new RangeError('failureThreshold must be a positive integer');
    }
    if (!Number.isFinite(options.resetTimeoutMs) || options.resetTimeoutMs < 1) {
      throw new RangeError('resetTimeoutMs must be at least 1 ms');
    }
    this.#failureThreshold = options.failureThreshold;
    this.#resetTimeoutMs = options.resetTimeoutMs;
    this.#now = options.now ?? Date.now;
    this.#onStateChange = options.onStateChange;
  }

  getState(): CircuitState {
    this.#refresh();
    return this.#state;
  }

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    this.#refresh();

    if (this.#state === 'OPEN') {
      throw new CircuitOpenError(this.#openedAt + this.#resetTimeoutMs - this.#now());
    }
    if (this.#state === 'HALF_OPEN') {
      if (this.#trialInFlight) throw new CircuitOpenError(TRIAL_IN_FLIGHT_RETRY_AFTER_MS);
      this.#trialInFlight = true;
    }

    const epoch = this.#epoch;
    let result: T;
    try {
      result = await operation();
    } catch (error) {
      this.#recordFailure(epoch);
      throw error;
    }
    this.#recordSuccess(epoch);
    return result;
  }

  #refresh(): void {
    if (this.#state === 'OPEN' && this.#now() - this.#openedAt >= this.#resetTimeoutMs) {
      this.#transition('HALF_OPEN');
    }
  }

  #recordSuccess(epoch: number): void {
    if (epoch !== this.#epoch) return;
    this.#consecutiveFailures = 0;
    if (this.#state === 'HALF_OPEN') this.#transition('CLOSED');
  }

  #recordFailure(epoch: number): void {
    if (epoch !== this.#epoch) return;
    if (this.#state === 'HALF_OPEN') {
      this.#open();
      return;
    }
    this.#consecutiveFailures += 1;
    if (this.#consecutiveFailures >= this.#failureThreshold) this.#open();
  }

  #open(): void {
    this.#openedAt = this.#now();
    this.#transition('OPEN');
  }

  #transition(to: CircuitState): void {
    const from = this.#state;
    this.#state = to;
    this.#epoch += 1;
    this.#trialInFlight = false;
    this.#consecutiveFailures = 0;
    this.#onStateChange?.({ from, to });
  }
}
