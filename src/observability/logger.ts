/**
 * Structured JSON-lines logger (research.md R14).
 *
 * Field values are restricted to primitives and count records on purpose: request bodies,
 * messages and error objects (whose messages can quote raw input) cannot be passed by accident.
 */

export type LogLevel = 'info' | 'warn' | 'error';
export type LogValue = string | number | boolean | null | undefined | Readonly<Record<string, number>>;
export type LogFields = Readonly<Record<string, LogValue>>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  readonly sink?: (line: string) => void;
  readonly now?: () => Date;
}

const RESERVED_KEYS = new Set(['time', 'level', 'event']);

export function createLogger(options: LoggerOptions = {}): Logger {
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());

  const write = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    const entry: Record<string, LogValue> = { time: now().toISOString(), level, event };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && !RESERVED_KEYS.has(key)) entry[key] = value;
    }
    sink(JSON.stringify(entry));
  };

  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}

export function createSilentLogger(): Logger {
  const ignore = (): void => undefined;
  return { info: ignore, warn: ignore, error: ignore };
}
