import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from '../observability/logger.ts';
import { getRequestId } from './request-id.ts';

/**
 * Errors raised by express.json() (body-parser) carry `type` and `status`.
 * Their `message` can quote the raw body (V8: `Unexpected token … "{"message":"4111…" is not valid
 * JSON`) and `body` holds it verbatim, so neither is ever logged nor returned (Constitution I).
 */
interface BodyParserError {
  readonly type: string;
  readonly status: number;
}

function asBodyParserError(error: unknown): BodyParserError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { type, status, statusCode } = error as { type?: unknown; status?: unknown; statusCode?: unknown };
  const code = typeof status === 'number' ? status : statusCode;
  if (typeof type !== 'string' || typeof code !== 'number' || code < 400 || code > 499) return undefined;
  return { type, status: code };
}

const CLIENT_ERROR_MESSAGES: Readonly<Record<number, string>> = {
  400: 'Invalid JSON body',
  403: 'Forbidden',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
};

function errorDetails(error: unknown): { errorName: string; errorCode: string | undefined } {
  const errorName = error instanceof Error ? error.name : typeof error;
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return { errorName, errorCode: typeof code === 'string' ? code : undefined };
}

export function notFoundHandler(): RequestHandler {
  return (_req, res) => {
    res.status(404).json({ message: 'Not Found' });
  };
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const requestId = getRequestId(res);

    if (res.headersSent) {
      logger.error('response_aborted', { requestId, ...errorDetails(error) });
      req.socket.destroy();
      return;
    }

    const clientError = asBodyParserError(error);
    if (clientError) {
      logger.warn('request_rejected', { requestId, status: clientError.status, reason: clientError.type });
      res
        .status(clientError.status)
        .json({ message: CLIENT_ERROR_MESSAGES[clientError.status] ?? 'Bad Request' });
      return;
    }

    // Fail closed: anything unexpected (including audit write failures) is a 500 without details.
    logger.error('unhandled_error', { requestId, ...errorDetails(error) });
    res.status(500).json({ message: 'Internal Server Error' });
  };
}
