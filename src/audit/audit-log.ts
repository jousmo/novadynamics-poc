import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { EncryptedPayload } from '../security/encryption.ts';
import { SerialQueue } from './serial-queue.ts';

export type AuditOutcome = 'success' | 'ai_failure' | 'circuit_open';

/** One audited inquiry (data-model.md › AuditEntry, FR-024). */
export interface AuditEntry {
  readonly id: string;
  readonly userId: string;
  readonly timestamp: string;
  readonly outcome: AuditOutcome;
  readonly redactedMessage: string;
  readonly encryptedOriginal: EncryptedPayload;
}

export interface AuditLog {
  append(entry: AuditEntry): Promise<void>;
}

export class AuditLogCorruptedError extends Error {
  override readonly name = 'AuditLogCorruptedError';
}

const isErrnoException = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'code' in error;

/**
 * JSON-array audit store (mock database), research.md R11:
 * - every append runs inside a SerialQueue, so concurrent requests never interleave writes;
 * - writes go to a temp file in the same directory (mode 0600), are fsync'ed, then renamed over
 *   the log: on POSIX the rename is atomic, so the file is always a complete JSON array;
 * - any failure rejects, and the caller fails closed (HTTP 500).
 */
export class FileAuditLog implements AuditLog {
  readonly #filePath: string;
  readonly #queue = new SerialQueue();

  constructor(filePath: string) {
    this.#filePath = filePath;
  }

  /** Creates the directory and an empty log, or validates the existing one (fail fast at startup). */
  async init(): Promise<void> {
    await mkdir(dirname(this.#filePath), { recursive: true, mode: 0o700 });
    await this.#queue.run(async () => {
      const entries = await this.#readEntries();
      if (entries === null) await this.#writeAtomically([]);
    });
  }

  append(entry: AuditEntry): Promise<void> {
    return this.#queue.run(async () => {
      const entries = (await this.#readEntries()) ?? [];
      entries.push(entry);
      await this.#writeAtomically(entries);
    });
  }

  /** Consistent snapshot of all entries (queued behind pending writes). */
  readAll(): Promise<AuditEntry[]> {
    return this.#queue.run(async () => (await this.#readEntries()) ?? []);
  }

  async #readEntries(): Promise<AuditEntry[] | null> {
    let raw: string;
    try {
      raw = await readFile(this.#filePath, 'utf8');
    } catch (error) {
      if (isErrnoException(error) && error.code === 'ENOENT') return null;
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // The parser message would quote file content; report the condition only.
      throw new AuditLogCorruptedError('Audit log is not valid JSON');
    }
    if (!Array.isArray(parsed)) throw new AuditLogCorruptedError('Audit log must contain a JSON array');
    return parsed as AuditEntry[];
  }

  async #writeAtomically(entries: readonly AuditEntry[]): Promise<void> {
    const directory = dirname(this.#filePath);
    const tempPath = join(directory, `.${basename(this.#filePath)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      const handle = await open(tempPath, 'wx', 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(entries, null, 2)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tempPath, this.#filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
