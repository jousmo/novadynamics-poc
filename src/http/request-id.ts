import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response } from 'express';

/**
 * Server-generated correlation id (FR-005, research.md R15). Client-supplied ids are ignored.
 * For audited inquiries the same id becomes the audit entry id.
 */
export function requestId(): RequestHandler {
  return (_req, res, next) => {
    const id = randomUUID();
    res.locals['requestId'] = id;
    res.setHeader('X-Request-Id', id);
    next();
  };
}

export function getRequestId(res: Response): string {
  const id: unknown = res.locals['requestId'];
  return typeof id === 'string' ? id : 'unknown';
}
