import type { RequestHandler } from 'express';
import type { Logger } from '../observability/logger.ts';
import { getRequestId } from './request-id.ts';

/** Only known routes are logged verbatim: an arbitrary URL path could itself carry PII. */
const KNOWN_PATHS = new Set(['/secure-inquiry', '/health']);

export function accessLog(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const started = performance.now();
    res.on('finish', () => {
      // Successful Docker health checks (every few seconds) would drown the useful lines.
      if (req.path === '/health' && res.statusCode === 200) return;
      logger.info('request_completed', {
        requestId: getRequestId(res),
        method: req.method,
        path: KNOWN_PATHS.has(req.path) ? req.path : '(other)',
        status: res.statusCode,
        durationMs: Math.round(performance.now() - started),
      });
    });
    next();
  };
}
