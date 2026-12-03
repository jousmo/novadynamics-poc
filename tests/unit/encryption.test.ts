import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DecryptionError,
  EncryptionKeyError,
  decrypt,
  encrypt,
  parseEncryptionKey,
  type EncryptedPayload,
} from '../../src/security/encryption.ts';

const keyB64 = randomBytes(32).toString('base64');
const key = parseEncryptionKey(keyB64);

const flipFirstBit = (base64: string): string => {
  const bytes = Buffer.from(base64, 'base64');
  bytes[0] = (bytes[0] ?? 0) ^ 0x01;
  return bytes.toString('base64');
};

describe('encrypt / decrypt (AES-256-GCM)', () => {
  it('round-trips the exact original, including unicode and empty strings', () => {
    for (const original of ['My card is 4111 1111 1111 1111', 'ñandú 🚀 日本', '']) {
      const payload = encrypt(original, key, 'entry-1');
      expect(decrypt(payload, key, 'entry-1')).toBe(original);
    }
  });

  it('uses a fresh 12-byte IV and a 16-byte tag for every encryption', () => {
    const a = encrypt('same text', key, 'id');
    const b = encrypt('same text', key, 'id');
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(Buffer.from(a.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(a.authTag, 'base64')).toHaveLength(16);
  });

  it('does not leak the plaintext in the stored payload', () => {
    const payload = encrypt('secret 123-45-6789', key, 'id');
    expect(JSON.stringify(payload)).not.toContain('123-45-6789');
    expect(Buffer.from(payload.ciphertext, 'base64').toString('utf8')).not.toContain('secret');
  });

  it.each(['iv', 'authTag', 'ciphertext'] as const)('rejects a tampered %s', (field) => {
    const payload = encrypt('original', key, 'id');
    const tampered: EncryptedPayload = { ...payload, [field]: flipFirstBit(payload[field]) };
    expect(() => decrypt(tampered, key, 'id')).toThrow(DecryptionError);
  });

  it('rejects a ciphertext moved to another audit entry (AAD mismatch)', () => {
    const payload = encrypt('original', key, 'entry-A');
    expect(() => decrypt(payload, key, 'entry-B')).toThrow(DecryptionError);
  });

  it('rejects decryption with a different key', () => {
    const payload = encrypt('original', key, 'id');
    const otherKey = parseEncryptionKey(randomBytes(32).toString('base64'));
    expect(() => decrypt(payload, otherKey, 'id')).toThrow(DecryptionError);
  });

  it('rejects malformed fields (wrong IV length, non-base64)', () => {
    const payload = encrypt('original', key, 'id');
    expect(() => decrypt({ ...payload, iv: randomBytes(8).toString('base64') }, key, 'id')).toThrow(
      DecryptionError,
    );
    expect(() => decrypt({ ...payload, ciphertext: '***' }, key, 'id')).toThrow(DecryptionError);
  });
});

describe('parseEncryptionKey', () => {
  it('returns a 32-byte secret KeyObject for a valid base64 key', () => {
    const parsed = parseEncryptionKey(keyB64);
    expect(parsed.type).toBe('secret');
    expect(parsed.symmetricKeySize).toBe(32);
  });

  it('accepts surrounding whitespace (for example a trailing newline)', () => {
    expect(parseEncryptionKey(`  ${keyB64}\n`).symmetricKeySize).toBe(32);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('rejects a %s key', (_label, value) => {
    expect(() => parseEncryptionKey(value)).toThrow(EncryptionKeyError);
  });

  const badKeys: Array<[label: string, value: string]> = [
    ['non-base64', '!!!this-is-not-base64-at-all!!!!!!!!!!!!!!!!'],
    ['non-canonical (missing padding)', keyB64.replaceAll('=', '')],
    ['16-byte', randomBytes(16).toString('base64')],
    ['64-byte', randomBytes(64).toString('base64')],
    ['hex instead of base64', randomBytes(32).toString('hex')],
  ];

  it.each(badKeys)('rejects a %s key without echoing it', (_label, value) => {
    let caught: unknown;
    try {
      parseEncryptionKey(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptionKeyError);
    expect((caught as Error).message).not.toContain(value);
  });
});
