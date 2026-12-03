import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../../src/audit/audit-log.ts';
import { AuditEntryNotFoundError, decryptAuditEntry } from '../../src/cli/decrypt-audit.ts';
import { DecryptionError, encrypt } from '../../src/security/encryption.ts';
import { TEST_KEY } from '../helpers/test-app.ts';

const original = 'My SSN is 123-45-6789 and my email is jane@x.io';

const entryFor = (id: string): AuditEntry => ({
  id,
  userId: 'user-1',
  timestamp: '2026-12-03T18:00:00.000Z',
  outcome: 'success',
  redactedMessage: 'My SSN is <REDACTED: SSN> and my email is <REDACTED: EMAIL>',
  encryptedOriginal: encrypt(original, TEST_KEY, id),
});

describe('decryptAuditEntry', () => {
  it('finds the entry by id and returns the exact original message', () => {
    const entries = [entryFor('a'), entryFor('b')];

    const result = decryptAuditEntry(entries, 'b', TEST_KEY);

    expect(result.entry.id).toBe('b');
    expect(result.originalMessage).toBe(original);
  });

  it('throws when the id does not exist', () => {
    expect(() => decryptAuditEntry([entryFor('a')], 'missing', TEST_KEY)).toThrow(AuditEntryNotFoundError);
  });

  it('refuses a tampered ciphertext', () => {
    const entry = entryFor('a');
    const bytes = Buffer.from(entry.encryptedOriginal.ciphertext, 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    const tampered: AuditEntry = {
      ...entry,
      encryptedOriginal: { ...entry.encryptedOriginal, ciphertext: bytes.toString('base64') },
    };

    expect(() => decryptAuditEntry([tampered], 'a', TEST_KEY)).toThrow(DecryptionError);
  });

  it('refuses a ciphertext copied into another entry (AAD = entry id)', () => {
    const moved: AuditEntry = { ...entryFor('b'), encryptedOriginal: entryFor('a').encryptedOriginal };

    expect(() => decryptAuditEntry([moved], 'b', TEST_KEY)).toThrow(DecryptionError);
  });
});
