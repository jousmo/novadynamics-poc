import type { KeyObject } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileAuditLog, type AuditEntry } from '../audit/audit-log.ts';
import { decrypt, parseEncryptionKey } from '../security/encryption.ts';

/**
 * Operator tool for authorized audits (FR-030): decrypts the original message of ONE audit entry.
 *
 *   node dist/cli/decrypt-audit.js <entry-id> [--file data/audit-log.json]
 *
 * Reads the key from AUDIT_ENCRYPTION_KEY. It prints personal data by design, so it only works
 * for a single, explicitly named entry and warns on stderr.
 */

export class AuditEntryNotFoundError extends Error {
  override readonly name = 'AuditEntryNotFoundError';
}

export interface DecryptedAuditEntry {
  readonly entry: AuditEntry;
  readonly originalMessage: string;
}

export function decryptAuditEntry(entries: readonly AuditEntry[], id: string, key: KeyObject): DecryptedAuditEntry {
  const entry = entries.find((candidate) => candidate.id === id);
  if (!entry) throw new AuditEntryNotFoundError(`No audit entry with id ${id}`);
  return { entry, originalMessage: decrypt(entry.encryptedOriginal, key, entry.id) };
}

const USAGE = 'Usage: decrypt-audit <entry-id> [--file <path>]  (key from AUDIT_ENCRYPTION_KEY)';

async function main(argv: readonly string[]): Promise<number> {
  const [id, flag, fileArgument] = argv;
  if (id === undefined || id.startsWith('-') || (flag !== undefined && flag !== '--file')) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }

  const key = parseEncryptionKey(process.env['AUDIT_ENCRYPTION_KEY']);
  const filePath = fileArgument ?? process.env['AUDIT_LOG_PATH'] ?? 'data/audit-log.json';
  const entries = await new FileAuditLog(filePath).readAll();
  const { entry, originalMessage } = decryptAuditEntry(entries, id, key);

  process.stderr.write('WARNING: output contains decrypted personal data. Authorized audit use only.\n');
  process.stdout.write(
    `${JSON.stringify(
      {
        id: entry.id,
        userId: entry.userId,
        timestamp: entry.timestamp,
        outcome: entry.outcome,
        redactedMessage: entry.redactedMessage,
        originalMessage,
      },
      null,
      2,
    )}\n`,
  );
  return 0;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error';
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    },
  );
}
