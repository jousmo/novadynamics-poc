import { Router } from 'express';
import type { CircuitBreaker } from '../resilience/circuit-breaker.ts';

/**
 * Liveness probe for the Docker HEALTHCHECK (FR-006, research.md R18).
 * Always 200 while the process serves requests: a degraded upstream (breaker OPEN) must not make
 * the orchestrator restart a healthy gateway, so the breaker state is informational only.
 */
export function createHealthRouter({ breaker }: { readonly breaker: CircuitBreaker }): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', circuitBreaker: breaker.getState() });
  });
  return router;
}
